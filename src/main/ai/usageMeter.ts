/**
 * Counts what each language model is used for and keeps cloud spending under the user's monthly limit.
 * Only numbers are kept: how many requests, how many tokens, and an estimate in dollars from the prices
 * the user entered. The limit is a hard stop for new requests: once the estimate reaches it, no cloud
 * model is used until the next month or a higher limit. A request that is being answered counts before it is over: it
 * promises what its input is expected to cost, from the moment it is let in until what it used is counted, so that
 * requests that run together are not all let in just under the limit. A request that is alone may still finish and go a
 * little over, because its length is not known in advance. A count that cannot be written because a program has the file
 * open is not lost: it is kept, counts in the limit at once, and is written when the file can be.
 */
import { estimateCost, type ProviderInfo } from '@shared/ai/providers';
import {
  addUsage,
  emptyUsage,
  emptyUsageFile,
  hasStoredUsage,
  monthKeyOf,
  pruneMonths,
  remainingUnderLimit,
  totalUsage,
  type UsageCounts,
  type UsageFile,
  type UsageSummary,
} from '@shared/ai/usage';
import { failureForLog } from '@shared/failure';
import { silentLogger, type Logger } from '@shared/logger';
import { StoreLockedError } from '@shared/storeLocked';
import { Backoff } from '../services/backoff';
import type { ClearTimer, SetTimer } from '../services/timers';
import type { ChatEvent, ChatRequest } from './chat';
import { AiError, failureMessage } from './errors';
import { requestForProvider, type RunEvent } from './fallback';

/** The persistent document: a `JsonStore<UsageFile>` is one. */
export interface UsageStore {
  get(): UsageFile;
  update(mutate: (current: UsageFile) => UsageFile | void): UsageFile;
  /** False while the file of the count cannot be read (a program has it open): what is counted is not known then. A store that has no such state is always ready. */
  isReady?(): boolean;
  /** Writes what was changed, and says whether it is on the disk. A store that has no such state has a change on the disk as soon as it takes it. */
  flush?(): Promise<boolean>;
}

export interface UsageMeterDeps {
  store: UsageStore;
  /**
   * A file of its own for what the file of the count does not have on the disk (see `UsageMeter.record`), kept as the file of the count is kept: it holds what is owed or still being written, and nothing else. The end of
   * the program cannot write to a file that a program holds, so what is kept only in memory is lost with it, and the next start would spend what was spent again; what is in this file is counted again at the next start (it
   * is written to the file of the count then, and taken away). A meter that is not given one loses it at the end, as it did.
   */
  leftover?: UsageStore;
  now?: () => number;
  /** Monthly limit in US dollars, or null for none. Read each time, so a change counts at once. */
  limitUsd: () => number | null;
  logger?: Logger;
  /** How a count that could not be kept is looked at again (see `UsageMeter.record`): timers that never keep the process alive, unless others are given. */
  setTimer?: SetTimer;
  clearTimer?: ClearTimer;
}

/** About four characters to a token: good enough to count when a provider does not say. */
const CHARS_PER_TOKEN = 4;
/** What a picture costs in input tokens, roughly, for the providers that do not report it. */
const IMAGE_TOKENS = 800;
/** More tokens than any one request can hold, by a wide margin: a count above it is never kept as it is. */
const MAX_TOKENS = 100_000_000;

export function estimateTokens(characters: number): number {
  return Math.ceil(characters / CHARS_PER_TOKEN);
}

/**
 * A rough count of what a request sends: its text, the tool descriptions and its pictures. The memories of a request
 * (`memory`) are not counted here: they are sent only to a provider that is given them, as a message of its own, so what
 * is counted for an attempt is the request that attempt was sent (`requestForProvider`).
 */
export function estimateInputTokens(request: ChatRequest): number {
  let characters = 0;
  let images = 0;
  for (const message of request.messages) {
    if (typeof message.content === 'string') {
      characters += message.content.length;
    } else {
      for (const part of message.content) {
        if (part.type === 'text') characters += part.text.length;
        else images += 1;
      }
    }
    if (message.role === 'assistant') {
      for (const call of message.toolCalls ?? []) {
        characters += call.name.length + call.arguments.length;
      }
    }
  }
  for (const tool of request.tools ?? []) {
    characters +=
      tool.name.length + tool.description.length + JSON.stringify(tool.parameters).length;
  }
  return estimateTokens(characters) + images * IMAGE_TOKENS;
}

function wholeTokens(value: number): number {
  return Number.isFinite(value) ? Math.min(MAX_TOKENS, Math.max(0, Math.floor(value))) : 0;
}

/**
 * A count that a provider reported and that can be believed. Zero is not one (no request is sent, or answered, in no
 * tokens, and a server that does not count says so with zeros), and neither is a number no request could reach: it is
 * a mistake or a trick, and a file that holds it would no longer be read. Anything else is estimated.
 */
function believable(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  const whole = Math.floor(value);
  return whole >= 1 && whole <= MAX_TOKENS ? whole : undefined;
}

/** What a cloud model is not used for while the count of what was spent cannot be read. */
const UNKNOWN_SPENDING =
  'What was spent this month cannot be read right now (its file is in use by another program), so no model in the cloud is used until it can be. A model on this PC still works.';

/**
 * What one provider was counted for in a run, as the meter wrote it (so what a task used is the very figure that the page of spending shows): the tokens, and the cost in dollars, which is 0 for a
 * model on this PC and null for one in the cloud that has no price.
 */
export interface CountedUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
}

/** What a request that is being answered is expected to cost, in dollars, until what it used is counted. */
export interface Reservation {
  readonly usd: number;
}

/** A count that was made and could not be kept (see `UsageMeter.record`): what it adds to the counts of a provider for a month. */
interface Unsaved {
  readonly month: string;
  readonly id: string;
  readonly counts: UsageCounts;
}

/** Adds a count to those kept of the same month and provider. */
function addTo(sums: Map<string, Unsaved>, entry: Unsaved): void {
  const key = JSON.stringify([entry.month, entry.id]);
  const before = sums.get(key);
  sums.set(
    key,
    before === undefined ? entry : { ...entry, counts: addUsage(before.counts, entry.counts) },
  );
}

/** What could not be kept, as a file of the count: the months, and in each of them what each provider is owed. An id is the user's own word, and `__proto__` is one: it is made a key of its own. */
function fileOf(entries: Iterable<Unsaved>): UsageFile {
  const sums = new Map<string, Unsaved>();
  for (const entry of entries) addTo(sums, entry);
  const months = new Map<string, Array<[string, UsageCounts]>>();
  for (const { month, id, counts } of sums.values()) {
    const providers = months.get(month) ?? [];
    providers.push([id, counts]);
    months.set(month, providers);
  }
  return {
    version: 1,
    months: Object.fromEntries(
      [...months].map(([month, providers]) => [month, Object.fromEntries(providers)]),
    ),
  };
}

export class UsageMeter {
  private readonly now: () => number;
  private readonly logger: Logger;
  /** What the requests that are being answered right now are expected to cost: promised, and not spent yet. */
  private readonly promised = new Set<Reservation>();
  /** What was counted and could not be kept because the file was held by a program, by month and provider: it is in the summary and in the limit, and it is written, once, as soon as the file can be written. */
  private readonly unsaved = new Map<string, Unsaved>();
  /** What is in the document of the count (new counts, and what was owed) but is not known to be on the disk: the file of its own keeps it until it is, as a program that holds the file at the rename would otherwise lose it. */
  private readonly moving = new Set<readonly Unsaved[]>();
  /** Looks again, by itself, at whether what could not be kept can be written now. */
  private readonly retry: Backoff;
  /** What an earlier run left in the file of its own has been taken into `unsaved`: it is taken once, when that file can be read, and until then nothing is written to that file. */
  private absorbed = false;

  constructor(private readonly deps: UsageMeterDeps) {
    this.now = deps.now ?? Date.now;
    this.logger = deps.logger ?? silentLogger;
    this.retry = new Backoff({
      look: () => this.settleQuietly(),
      setTimer: deps.setTimer,
      clearTimer: deps.clearTimer,
    });
    this.absorb();
    if (this.unsaved.size > 0) this.retry.arm();
  }

  /**
   * Adds one request to this month's counts for a provider. A count that cannot be kept because the file is held by a program (`StoreLockedError`) is not lost: it is kept here (and in a file of its own, `leftover`, so that
   * the end of the program, which cannot write to the file that is held, does not lose it: the next start counts it; the file of its own keeps it until the file of the count has it on the disk), it counts at once in
   * what the summary says and in the limit, and it is written as soon as the file can be written (by the next use of the meter, or by a look of its own: after a second, then as late again each time,
   * to half a minute), and written once. A count that the store takes is in the file of its own as well until it is on the disk: a program may let the file be read and not be replaced, and then only the
   * write fails, later. The reservation of the request that is counted is let go as usual: this count stands in its place, and keeping both would count the request twice (c-sec 5551e57 F3).
   * A model in the cloud is not let in meanwhile when a limit is set (`assertRoom`). A failure of the store that is not the lock is not kept, and is told.
   */
  record(info: ProviderInfo, tokens: { inputTokens: number; outputTokens: number }): void {
    const inputTokens = wholeTokens(tokens.inputTokens);
    const outputTokens = wholeTokens(tokens.outputTokens);
    const cost = estimateCost(info, inputTokens, outputTokens);
    const entry: Unsaved = {
      month: monthKeyOf(this.now()),
      id: info.id,
      counts: {
        requests: 1,
        inputTokens,
        outputTokens,
        costUsd: cost ?? 0,
        unpricedRequests: cost === null ? 1 : 0,
      },
    };
    // What an earlier run left is taken before anything is written to the file of its own, which would otherwise lose it.
    this.absorb();
    const batch = [...this.unsaved.values(), entry];
    try {
      this.write(batch);
    } catch (error) {
      if (!(error instanceof StoreLockedError)) throw error;
      this.keep(entry);
      this.mirror();
      this.logger.warn(
        'A request could not be counted yet: the file of the count is in use, so it is kept and written when it can be',
      );
      this.retry.arm();
      return;
    }
    this.move(batch);
  }

  /**
   * Deletes the months that are older than thirteen calendar months, whether or not anything is recorded: called at
   * start-up and once a day, so that old usage does not stay in the file for as long as nothing new is counted. The file
   * is not written when there is nothing to delete, nor while it cannot be read. Returns how many months went.
   */
  prune(): number {
    this.settleQuietly();
    const { months } = this.deps.store.get();
    const kept = pruneMonths(months, this.now());
    const dropped = Object.keys(months).length - Object.keys(kept).length;
    if (dropped <= 0) return 0;
    try {
      this.deps.store.update(() => ({ version: 1, months: kept }));
    } catch (error) {
      if (!(error instanceof StoreLockedError)) throw error;
      return 0;
    }
    return dropped;
  }

  /**
   * Throws an `AiError` when a cloud model may not be used now: of kind `budget` when the limit is reached, what is
   * promised by the requests that are being answered counted as spent, and of kind `unpriced` when it has no price. A
   * model on this PC is free and always allowed; with a limit set, a cloud model with no price cannot be counted, so it
   * is not allowed either (better a clear message than a limit that does not hold).
   */
  assertAllowed(info: ProviderInfo): void {
    this.assertRoom(info, 0);
  }

  /**
   * What `assertAllowed` asks, for a request that is about to be sent to `info`, and keeps back what its input is
   * expected to cost until `release`. When other requests are in flight, it also has to fit in what is left: a request
   * that is alone may go over by its own length, which is not known in advance, but requests that join each other may
   * not go over by one each. Returns null when nothing is kept back: a model on this PC, or no limit. What is kept back
   * is for the request that is given, as it is counted (`estimateInputTokens`): the memories of a request are no part of it
   * but when they are sent as a message of their own, so a run gives the request that the provider is sent, the memories
   * as well when it is given them, once the filter has answered for it, and the question alone before that.
   */
  reserve(info: ProviderInfo, request: ChatRequest): Reservation | null {
    const limit = this.deps.limitUsd();
    if (limit === null || info.local) return null;
    const expected = estimateCost(info, estimateInputTokens(request), 0) ?? 0;
    this.assertRoom(info, expected);
    const reservation: Reservation = { usd: expected };
    this.promised.add(reservation);
    return reservation;
  }

  /** What a request promised is not promised any more: it was counted, or it was not made. */
  release(reservation: Reservation): void {
    this.promised.delete(reservation);
  }

  private assertRoom(info: ProviderInfo, expected: number): void {
    const limit = this.deps.limitUsd();
    if (limit === null || info.local) return;
    // What was spent this month is in a file that cannot be read now: nothing is known of it, and a limit that does not hold is no limit. A model on this PC is free, and still works.
    if (this.deps.store.isReady?.() === false) {
      throw new AiError('budget', UNKNOWN_SPENDING);
    }
    // The file can be read: what could not be written to it before is written now, and in any case it counts below.
    this.settleQuietly();
    // What an earlier run could not write is spent too, and nothing is known of it while the file that holds it cannot be read.
    if (this.unread()) throw new AiError('budget', UNKNOWN_SPENDING);
    if (info.price === null) {
      throw new AiError('unpriced', failureMessage('unpriced', info.label));
    }
    let promised = 0;
    for (const reservation of this.promised) promised += reservation.usd;
    const spent = this.currentTotal().costUsd + promised;
    const joining = this.promised.size > 0;
    if (spent >= limit || (joining && spent + expected > limit)) {
      throw new AiError('budget', failureMessage('budget', info.label));
    }
  }

  summary(): UsageSummary {
    this.settleQuietly();
    const month = monthKeyOf(this.now());
    const file = this.deps.store.get();
    const providers = this.withUnsaved(month, file.months[month] ?? {});
    const total = totalUsage(providers);
    const limit = this.deps.limitUsd();
    return {
      month,
      total,
      byProvider: Object.entries(providers)
        .map(([id, counts]) => ({ id, counts }))
        .sort(
          (a, b) =>
            b.counts.costUsd - a.counts.costUsd ||
            b.counts.requests - a.counts.requests ||
            a.id.localeCompare(b.id),
        ),
      limitUsd: limit,
      remainingUsd: remainingUnderLimit(limit, total.costUsd),
      stored: hasStoredUsage(file) || this.unsaved.size > 0,
    };
  }

  /**
   * Forgets everything that was counted, and what could not be written yet with it. A file that cannot be written refuses it (`StoreLockedError`), and nothing is forgotten; so does a file of its own that cannot be read,
   * which holds what would come back when it can be.
   */
  clear(): void {
    this.absorb();
    if (this.unread()) throw new StoreLockedError();
    this.deps.store.update(() => emptyUsageFile());
    this.unsaved.clear();
    this.moving.clear();
    this.mirror();
    this.retry.cancel();
  }

  /**
   * What one run is let in and counted by: `admit` for each provider it is about to ask, and `observe` for the events of
   * the run, which counts what each provider used. The run is made once and used once.
   */
  tally(request: ChatRequest, counted?: (counted: CountedUsage) => void): Tally {
    return new Tally(this, request, this.logger, counted);
  }

  /**
   * Passes the events of a run through unchanged and counts what each provider used: what it reported or,
   * failing that, an estimate. A run that is cancelled, or fails after part of the answer, still counts
   * what was used. A provider that failed before saying anything counts for nothing, unless its request had been sent and it
   * did not refuse it (see `AiError.billable`): it may have taken the request and bill for its input, so that is counted, as
   * an estimate of the input alone.
   */
  observe(events: AsyncIterable<RunEvent>, request: ChatRequest): AsyncGenerator<RunEvent> {
    return this.tally(request).observe(events);
  }

  private currentTotal(): UsageCounts {
    const month = monthKeyOf(this.now());
    return totalUsage(this.withUnsaved(month, this.deps.store.get().months[month] ?? {}));
  }

  /** The counts of a month as the file has them, and what could not be written to it yet for that month. */
  private withUnsaved(
    month: string,
    providers: Readonly<Record<string, UsageCounts>>,
  ): Record<string, UsageCounts> {
    const merged: Record<string, UsageCounts> = { ...providers };
    for (const entry of this.unsaved.values()) {
      if (entry.month !== month) continue;
      // An id is the user's own word, and "constructor" is one: only what was stored under the id itself is read.
      const before = Object.hasOwn(merged, entry.id) ? merged[entry.id] : undefined;
      merged[entry.id] = addUsage(before ?? emptyUsage(), entry.counts);
    }
    return merged;
  }

  /** Adds counts to the file in one change: all of them are in it when this returns, and none is when it throws. */
  private write(entries: readonly Unsaved[]): void {
    const now = this.now();
    this.deps.store.update((file) => {
      const months = { ...file.months };
      for (const { month, id, counts } of entries) {
        const providers = { ...(months[month] ?? {}) };
        // An id is the user's own word, and "constructor" is one: an object has a "constructor" of its own that is not a
        // count, so only what was stored under the id itself is read.
        const before = Object.hasOwn(providers, id) ? providers[id] : undefined;
        providers[id] = addUsage(before ?? emptyUsage(), counts);
        months[month] = providers;
      }
      return { version: 1, months: pruneMonths(months, now) };
    });
  }

  /** Keeps a count that could not be written, with the ones of the same month and provider that were kept before it. */
  private keep(entry: Unsaved): void {
    addTo(this.unsaved, entry);
  }

  /** Writes what could not be written before, if the file can be written now. Says whether nothing is owed any more. */
  private settle(): boolean {
    this.absorb();
    if (this.unsaved.size > 0) {
      if (this.deps.store.isReady?.() === false) return false;
      const batch = [...this.unsaved.values()];
      try {
        this.write(batch);
      } catch (error) {
        if (error instanceof StoreLockedError) return false;
        throw error;
      }
      this.move(batch);
    } else if (this.moving.size > 0) {
      this.confirm();
    }
    return this.unsaved.size === 0 && this.moving.size === 0;
  }

  /**
   * What was written (what was owed, and the request that was just counted) is in the document of the count now. The file of its own keeps it until the document is on the disk (`confirm`), so that a write that does
   * not reach the disk does not lose it: the next start counts it, and counts it twice if the document did reach the disk after all, which holds the limit the more.
   */
  private move(written: readonly Unsaved[]): void {
    this.moving.add(written);
    this.unsaved.clear();
    this.confirm();
  }

  /** Takes out of the file of its own what the document of the count has on the disk; a write that did not reach it is looked at again. */
  private confirm(): void {
    const batches = [...this.moving];
    // With no file of its own there is nothing to take out of it.
    const saved =
      batches.length === 0 || this.deps.leftover === undefined
        ? undefined
        : this.deps.store.flush?.();
    if (saved === undefined) {
      this.paid(batches);
      return;
    }
    // Until then they are in memory only, and the end of the program cannot write to a file that a program holds.
    this.mirror();
    void saved.then(
      (onDisk) => {
        if (onDisk) this.paid(batches);
        else this.retry.arm();
      },
      () => this.retry.arm(),
    );
  }

  private paid(batches: ReadonlyArray<readonly Unsaved[]>): void {
    for (const batch of batches) this.moving.delete(batch);
    this.mirror();
    if (this.unsaved.size === 0 && this.moving.size === 0) this.retry.cancel();
  }

  /**
   * Takes what an earlier run left in the file of its own into what could not be written yet, as if it had been kept now: it counts at once, and is written to the file of the count, once, as soon as that can be
   * written. It is taken once, when the file of its own can be read.
   */
  private absorb(): void {
    const { leftover } = this.deps;
    if (leftover === undefined || this.absorbed || leftover.isReady?.() === false) return;
    this.absorbed = true;
    for (const [month, providers] of Object.entries(leftover.get().months)) {
      for (const [id, counts] of Object.entries(providers)) this.keep({ month, id, counts });
    }
  }

  /** Whether the file of its own holds what an earlier run could not write and cannot be read now, so that what was spent is not known. */
  private unread(): boolean {
    return this.deps.leftover !== undefined && !this.absorbed;
  }

  /**
   * What could not be written is kept in the file of its own as well, as it is now, with what is not known to be on the disk (`moving`): the end of the program cannot write to a file that a program holds, and what is only
   * in memory goes with it. A file that was never made is not made for nothing, and one that could not be read yet is not written: it holds what is owed by an earlier run. When it is the file of its own that cannot be
   * written, the count is in memory only, as it was. It is emptied once the file of the count is on the disk, so that a program that ends between the two counts the same request twice at the next start: the limit holds the more.
   */
  private mirror(): void {
    const { leftover } = this.deps;
    if (leftover === undefined || !this.absorbed) return;
    try {
      const owed = [...[...this.moving].flat(), ...this.unsaved.values()];
      if (owed.length === 0 && !hasStoredUsage(leftover.get())) return;
      leftover.update(() => fileOf(owed));
    } catch (error) {
      if (error instanceof StoreLockedError) return;
      this.logger.warn(
        'What could not be counted yet could not be kept in a file of its own either',
        failureForLog(error),
      );
    }
  }

  /** `settle`, for a caller that is not to be made to fail by it: what cannot be written yet is looked at again, and a failure that is not the lock is told. */
  private settleQuietly(): boolean {
    try {
      return this.settle();
    } catch (error) {
      this.logger.warn(
        'The usage that could not be counted before could not be counted yet',
        failureForLog(error),
      );
      return false;
    }
  }
}

/**
 * What one run is let in and counted by. It holds what its request is expected to cost for the provider that is asked
 * now, from `admit` until that provider's use is counted or the run is over, and it counts what each provider used.
 */
export class Tally {
  private info: ProviderInfo | null = null;
  private characters = 0;
  private spoke = false;
  /** The request of the provider that is asked now was sent and not refused: it may bill for its input, whatever else is seen. */
  private billable = false;
  /** The provider that is asked now was given the memories of the request, so what it is charged for holds them. */
  private memorySent = false;
  private reported: { inputTokens?: number; outputTokens?: number } = {};
  private held: { info: ProviderInfo; reservation: Reservation } | null = null;

  constructor(
    private readonly meter: UsageMeter,
    private readonly request: ChatRequest,
    private readonly logger: Logger,
    /** Told what each provider was counted for, as it is counted; what it does, or throws, is of no concern to the counting. */
    private readonly counted?: (counted: CountedUsage) => void,
  ) {}

  /**
   * Lets a provider in, or throws what `assertAllowed` throws (and a budget error when the request does not fit among
   * the ones in flight). It holds what a request is expected to cost: the one that was given to the tally, which is the question
   * alone since the memories go only to a provider that is given them, or the request that the provider is going to be sent,
   * when the run knows it (the memories as well when it is given them). A run holds what it asks of one provider at a time: what
   * it held for the one before, or for the same one before, is let go.
   */
  admit(info: ProviderInfo, request: ChatRequest = this.request): void {
    this.letGo();
    const reservation = this.meter.reserve(info, request);
    if (reservation !== null) this.held = { info, reservation };
  }

  /** Passes the events of the run through, counting as it goes; whatever way it ends, nothing is held any more. */
  async *observe(events: AsyncIterable<RunEvent>): AsyncGenerator<RunEvent> {
    try {
      for await (const event of events) {
        this.note(event);
        yield event;
      }
    } catch (error) {
      // The run ended in a failure that the provider under way may bill for: `finish` counts it with that attempt. There is
      // none to count when the failure came after the last attempt was counted, as it failed.
      if (error instanceof AiError && error.billable) this.billable = true;
      throw error;
    } finally {
      this.finish();
      this.letGo();
    }
  }

  private note(event: RunEvent): void {
    if (event.type === 'provider') {
      this.finish();
      this.info = event.info;
    } else if (event.type === 'attempt-failed') {
      // Counted now, before the next provider is let in.
      if (event.billable === true) this.billable = true;
      this.finish();
    } else if (event.type === 'memory') {
      this.memorySent = event.included;
    } else if (event.type === 'fallback') {
      return;
    } else {
      this.count(event);
    }
  }

  private count(event: ChatEvent): void {
    switch (event.type) {
      case 'text':
        this.characters += event.delta.length;
        this.spoke = true;
        break;
      case 'tool-call':
        this.characters += event.call.name.length + event.call.arguments.length;
        this.spoke = true;
        break;
      case 'withheld':
        // Written and not handed over: still produced, so still counted.
        this.characters += Number.isFinite(event.characters) ? Math.max(0, event.characters) : 0;
        this.spoke = true;
        break;
      case 'usage':
        if (event.inputTokens !== undefined) this.reported.inputTokens = event.inputTokens;
        if (event.outputTokens !== undefined) this.reported.outputTokens = event.outputTokens;
        break;
      case 'done':
        // The provider took the request and answered it, even with nothing to show.
        this.spoke = true;
        break;
    }
  }

  /** Counts what the provider that was asked used, and lets go of what was held for it: it is not both at once. */
  private finish(): void {
    const { info, spoke, billable, memorySent, reported, characters } = this;
    this.info = null;
    this.characters = 0;
    this.spoke = false;
    this.billable = false;
    this.memorySent = false;
    this.reported = {};
    if (info === null) return;
    const said = reported.inputTokens !== undefined || reported.outputTokens !== undefined;
    // An attempt that has nothing to show for it was still sent, when its failure says so: the provider may bill for its input,
    // and the input is what is counted of it. A model on this PC has no bill.
    if (spoke || said || (billable && !info.local)) {
      const tokens = {
        inputTokens:
          believable(reported.inputTokens) ??
          estimateInputTokens(requestForProvider(this.request, memorySent)),
        outputTokens: believable(reported.outputTokens) ?? estimateTokens(characters),
      };
      try {
        this.meter.record(info, tokens);
      } catch (error) {
        // Counting must never take the answer down with it.
        this.logger.warn(
          'The usage of a language model could not be counted',
          failureForLog(error),
        );
      }
      this.tell(info, tokens);
    }
    if (this.held?.info === info) this.letGo();
  }

  /** Tells what a provider was counted for, to whoever asked to be told. A count that could not be kept is told all the same (it counts in the limit), and what the listener does is its own. */
  private tell(info: ProviderInfo, tokens: { inputTokens: number; outputTokens: number }): void {
    if (this.counted === undefined) return;
    try {
      this.counted({
        inputTokens: tokens.inputTokens,
        outputTokens: tokens.outputTokens,
        costUsd: estimateCost(info, tokens.inputTokens, tokens.outputTokens),
      });
    } catch (error) {
      this.logger.warn(
        'What a language model was counted for could not be told',
        failureForLog(error),
      );
    }
  }

  private letGo(): void {
    if (this.held !== null) this.meter.release(this.held.reservation);
    this.held = null;
  }
}

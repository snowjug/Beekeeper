/**
 * Counts what each language model is used for and keeps cloud spending under the user's monthly limit.
 * Only numbers are kept: how many requests, how many tokens, and an estimate in dollars from the prices
 * the user entered. The limit is a hard stop for new requests: once the estimate reaches it, no cloud
 * model is used until the next month or a higher limit. A request that is being answered counts before it is over: it
 * promises what its input is expected to cost, from the moment it is let in until what it used is counted, so that
 * requests that run together are not all let in just under the limit. A request that is alone may still finish and go a
 * little over, because its length is not known in advance.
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
import type { ChatEvent, ChatRequest } from './chat';
import { AiError, failureMessage } from './errors';
import { requestForProvider, type RunEvent } from './fallback';

/** The persistent document: a `JsonStore<UsageFile>` is one. */
export interface UsageStore {
  get(): UsageFile;
  update(mutate: (current: UsageFile) => UsageFile | void): UsageFile;
  /** False while the file of the count cannot be read (a program has it open): what is counted is not known then. A store that has no such state is always ready. */
  isReady?(): boolean;
}

export interface UsageMeterDeps {
  store: UsageStore;
  now?: () => number;
  /** Monthly limit in US dollars, or null for none. Read each time, so a change counts at once. */
  limitUsd: () => number | null;
  logger?: Logger;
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

/** What a request that is being answered is expected to cost, in dollars, until what it used is counted. */
export interface Reservation {
  readonly usd: number;
}

export class UsageMeter {
  private readonly now: () => number;
  private readonly logger: Logger;
  /** What the requests that are being answered right now are expected to cost: promised, and not spent yet. */
  private readonly promised = new Set<Reservation>();

  constructor(private readonly deps: UsageMeterDeps) {
    this.now = deps.now ?? Date.now;
    this.logger = deps.logger ?? silentLogger;
  }

  /** Adds one request to this month's counts for a provider. A count that cannot be kept (its file is in use) is dropped: a model in the cloud is not let in then (`assertRoom`), and one on this PC is free. */
  record(info: ProviderInfo, tokens: { inputTokens: number; outputTokens: number }): void {
    const now = this.now();
    const month = monthKeyOf(now);
    const inputTokens = wholeTokens(tokens.inputTokens);
    const outputTokens = wholeTokens(tokens.outputTokens);
    const cost = estimateCost(info, inputTokens, outputTokens);
    const delta: UsageCounts = {
      requests: 1,
      inputTokens,
      outputTokens,
      costUsd: cost ?? 0,
      unpricedRequests: cost === null ? 1 : 0,
    };
    try {
      this.deps.store.update((file) => {
        const months = { ...file.months };
        const providers = { ...(months[month] ?? {}) };
        // An id is the user's own word, and "constructor" is one: an object has a "constructor" of its own that is not a
        // count, so only what was stored under the id itself is read.
        const before = Object.hasOwn(providers, info.id) ? providers[info.id] : undefined;
        providers[info.id] = addUsage(before ?? emptyUsage(), delta);
        months[month] = providers;
        return { version: 1, months: pruneMonths(months, now) };
      });
    } catch (error) {
      if (!(error instanceof StoreLockedError)) throw error;
      this.logger.warn('A request could not be counted: the file of the count is in use');
    }
  }

  /**
   * Deletes the months that are older than thirteen calendar months, whether or not anything is recorded: called at
   * start-up and once a day, so that old usage does not stay in the file for as long as nothing new is counted. The file
   * is not written when there is nothing to delete, nor while it cannot be read. Returns how many months went.
   */
  prune(): number {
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
    const month = monthKeyOf(this.now());
    const file = this.deps.store.get();
    const providers = file.months[month] ?? {};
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
      stored: hasStoredUsage(file),
    };
  }

  /** Forgets everything that was counted. */
  clear(): void {
    this.deps.store.update(() => emptyUsageFile());
  }

  /**
   * What one run is let in and counted by: `admit` for each provider it is about to ask, and `observe` for the events of
   * the run, which counts what each provider used. The run is made once and used once.
   */
  tally(request: ChatRequest): Tally {
    return new Tally(this, request, this.logger);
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
    return totalUsage(this.deps.store.get().months[monthKeyOf(this.now())] ?? {});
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
      try {
        this.meter.record(info, {
          inputTokens:
            believable(reported.inputTokens) ??
            estimateInputTokens(requestForProvider(this.request, memorySent)),
          outputTokens: believable(reported.outputTokens) ?? estimateTokens(characters),
        });
      } catch (error) {
        // Counting must never take the answer down with it.
        this.logger.warn(
          'The usage of a language model could not be counted',
          failureForLog(error),
        );
      }
    }
    if (this.held?.info === info) this.letGo();
  }

  private letGo(): void {
    if (this.held !== null) this.meter.release(this.held.reservation);
    this.held = null;
  }
}

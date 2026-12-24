/**
 * The last conversation, kept across a restart while the user has that switched on (LV-14). What is kept is made anew from the
 * turns in memory after every change of them, and erased as soon as nothing of them may be kept: a private session, a clear of
 * the history, a switch turned off. At the start it is brought back only when the newest saved request is the newest that was
 * kept; the words come from the History, so a request that was deleted there cannot come back.
 */
import { randomUUID } from 'node:crypto';
import type { ConversationTurn, HistoryEntry } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import { holdsSecret } from '@shared/guardian/secret';
import { keptFromModels } from '../../../ai/prompt';
import {
  CONTEXT_FILE_VERSION,
  CONTEXT_KEEP_MS,
  CONTEXT_LIMITS,
  KeptTurnSchema,
  WeatherCueSchema,
  type ContextFile,
  type KeptTurn,
  type WeatherCue,
} from '@shared/hive/extras/context';
import type { Logger } from '@shared/logger';
import type { SealedRefusal, SealedResult, SealedStore, SealedView } from '../sealed/store';

/** The commands whose follow-up means the same after a restart without what they kept in their context (the weather is kept with what it was asked about). Not the window arrangements: what would be put back is gone with the program. */
const CUES: ReadonlySet<string> = new Set(['organize-files', 'rename-files', 'undo-file-changes']);

/** A write that was refused for what the user did, which is no failure: nothing is to be kept then. */
const REFUSED: ReadonlySet<SealedRefusal> = new Set(['off', 'private', 'stale']);

function weatherOf(turn: ConversationTurn): WeatherCue | null {
  const slots = (turn.slots ?? {}) as Record<string, unknown>;
  const place = turn.context?.['place'];
  const focusDate = turn.context?.['focusDate'];
  const read = WeatherCueSchema.safeParse({
    question: slots['question'],
    ...(place === undefined ? {} : { place }),
    focusDay: turn.context?.['focusDay'],
    ...(focusDate === undefined ? {} : { focusDate }),
  });
  return read.success ? read.data : null;
}

function toKept(turn: ConversationTurn): KeptTurn | null {
  if (turn.keep !== true || turn.historyId === undefined) return null;
  const weather = turn.commandId === 'weather' ? weatherOf(turn) : null;
  // Judged here, while the slots are there; a turn brought back without its words was judged before.
  const local = turn.text === '' || keptFromModels(turn);
  const read = KeptTurnSchema.safeParse({
    id: turn.historyId,
    at: turn.at,
    commandId: turn.commandId,
    ...(weather === null ? {} : { weather }),
    ...(local || turn.commandId === 'timer' ? { local } : {}),
  });
  return read.success ? read.data : null;
}

/** What is kept of these turns, oldest first: nothing unless the newest of them is kept, or an older request would stand for the last one. */
export function keptOf(turns: readonly ConversationTurn[]): KeptTurn[] {
  const kept = turns.map(toKept);
  if (kept.at(-1) === null) return [];
  return kept.filter((turn) => turn !== null).slice(-CONTEXT_LIMITS.turns);
}

function toTurn(kept: KeptTurn, row: HistoryEntry): ConversationTurn {
  const weather = kept.commandId === 'weather' ? kept.weather : undefined;
  const cue =
    weather !== undefined || (kept.commandId !== null && CUES.has(kept.commandId))
      ? kept.commandId
      : null;
  return {
    id: `restored-${kept.id}`,
    at: kept.at,
    // Words that look like a secret are left out of what a model is given, and so are those kept from models that come back without their command (which would keep them out).
    text:
      holdsSecret(row.text) ||
      (cue === null &&
        (kept.local === true ||
          // A timer's name may be in its words: they are given only when it was judged to have none, which an older build never did.
          (row.commandId === 'timer' && kept.local !== false) ||
          keptFromModels({ commandId: row.commandId, text: row.text })))
        ? ''
        : row.text,
    commandId: cue,
    ...(weather === undefined
      ? {}
      : {
          slots: { question: weather.question },
          context: {
            ...(weather.place === undefined ? {} : { place: weather.place }),
            focusDay: weather.focusDay,
            ...(weather.focusDate === undefined ? {} : { focusDate: weather.focusDate }),
          },
        }),
    historyId: kept.id,
    keep: true,
    restored: true,
  };
}

/**
 * The turns to bring back, oldest first, from what was kept and the saved requests (newest first), or null when what was kept
 * does not say what came last (or all of it is too old): it is to be erased.
 */
export function restoredFrom(
  file: ContextFile,
  rows: readonly HistoryEntry[],
  now: number,
): ConversationTurn[] | null {
  if (file.turns.length === 0) return [];
  const places = new Map(rows.map((row, index) => [row.id, index]));
  const found = file.turns.flatMap((kept) => {
    const place = places.get(kept.id);
    const row = place === undefined ? undefined : rows[place];
    if (place === undefined || row === undefined || row.text === '') return [];
    const same =
      row.at === kept.at && (kept.commandId === null || row.commandId === kept.commandId);
    const age = now - kept.at;
    return same && age >= 0 && age <= CONTEXT_KEEP_MS ? [{ kept, row, place }] : [];
  });
  if (!found.some((one) => one.place === 0)) return null;
  return found.sort((a, b) => b.place - a.place).map(({ kept, row }) => toTurn(kept, row));
}

/** What outlives the program of the erases that are owed: marks beside the folder of the document, which a program that holds its files does not hold. */
export interface OwedMark {
  /** Owes the erase of the document that there is now, in a mark of its own: what is written from now on names it. */
  set(token: string): void;
  /** Takes away every mark that can be taken away, and throws when one cannot. */
  clear(): void;
  /** The tokens of the marks ('' for one that names none), or null when no erase is owed. */
  read(): readonly string[] | null;
}

export interface ContextKeeperDeps {
  store: SealedStore<ContextFile>;
  /** Deletes the files of the document, the key first, and throws when it cannot. */
  remove: () => void;
  mark: OwedMark;
  /** "Save conversation history" and "Keep the last conversation" are both on. */
  enabled: () => boolean;
  isPrivate: () => boolean;
  /** The turns of the conversation, as they are now. */
  turns: () => readonly ConversationTurn[];
  logger: Logger;
}

export class ContextKeeper {
  /** The end of the changes that were asked for: each begins when the one before it is over. */
  private last: Promise<void> = Promise.resolve();
  private pending = 0;
  /** A document may be there: true until an erase has succeeded, so that a user who never switched this on costs one look. */
  private mayExist = true;
  /** Both ways of erasing failed: it is tried again at the next change, and at the end of the program. */
  private owed = false;
  /** What was to be kept was not: the last write did not happen. */
  private missed = false;

  constructor(private readonly deps: ContextKeeperDeps) {}

  /** Keeps what may be kept of the turns as they are when it is written, or erases what was kept when nothing may be. */
  sync(): Promise<void> {
    return this.queue(() => this.apply());
  }

  /** The turns to begin with, at the start of the program, from the saved requests (newest first). */
  restore(rows: readonly HistoryEntry[], now: number): ConversationTurn[] {
    if (this.deps.enabled()) {
      const view = this.deps.store.view();
      // An erase that was owed when the program ended is done first: nothing of its document is brought back.
      if (!this.owedFor(view)) {
        if (view.state === 'absent') {
          this.mayExist = false;
          return [];
        }
        // A document that cannot be read now is left as it is: it may be readable later, and nothing of it is used now.
        if (view.state === 'unavailable') return [];
        const turns = view.state === 'ready' ? restoredFrom(view.value, rows, now) : null;
        if (turns !== null) return turns;
      }
    }
    // Nothing is in memory yet, so this erases.
    void this.sync();
    return [];
  }

  /**
   * Whether an erase that is marked is of this document. One that names every mark there is was written after each of those
   * erases was asked for: the marks could not be taken away then, and are taken away now.
   */
  private owedFor(view: SealedView<ContextFile>): boolean {
    const tokens = this.deps.mark.read();
    if (tokens === null) return false;
    const newer =
      view.state === 'ready' &&
      tokens.every((token) => token !== '' && view.value.after?.includes(token) === true);
    if (newer) this.forgetOwed();
    return !newer;
  }

  /** At the end of the program: an erase that failed, or that fails while the program waits for it, is tried once more. */
  settle(): void {
    if (this.pending === 0 && !this.owed) return;
    void this.queue(async () => {
      if (this.owed) await this.apply();
    });
  }

  /** Whether a change that was asked for is not over yet. */
  busy(): boolean {
    return this.pending > 0;
  }

  idle(): Promise<void> {
    return this.last;
  }

  /** Whether the last conversation could not be kept, once the changes that were asked for are over. */
  unkept(): Promise<boolean> {
    return this.last.then(() => this.missed);
  }

  private queue(change: () => Promise<void>): Promise<void> {
    this.pending += 1;
    this.last = this.last
      .then(change)
      .catch((error: unknown) => {
        this.deps.logger.warn('The kept conversation could not be changed', failureForLog(error));
      })
      .finally(() => {
        this.pending -= 1;
      });
    return this.last;
  }

  private async apply(): Promise<void> {
    if (!this.deps.enabled() || this.deps.isPrivate() || keptOf(this.deps.turns()).length === 0) {
      this.missed = false;
      await this.erase();
      return;
    }
    this.mayExist = true;
    let written = await this.write();
    if (!written.ok && (written.reason === 'locked' || written.reason === 'damaged')) {
      // Left by an erase that went half way, or damaged: it goes, and the conversation is kept in its place.
      await this.erase();
      this.mayExist = true;
      written = await this.write();
    }
    if (!written.ok) {
      // A switch or a private session that came while it was written is no failure.
      this.missed = !REFUSED.has(written.reason);
      // A write that did not happen leaves an older conversation, which may hold what was forgotten since: it goes.
      await this.erase();
      return;
    }
    this.forgetOwed();
    let named = written.result;
    // A mark that stays and is not named would have it erased at the next start: it is written again, naming what stayed.
    const stayed = this.marks().filter((token) => token !== '');
    if (stayed.some((token) => !named.includes(token))) {
      const again = await this.write(stayed);
      if (again.ok) named = again.result;
      else if (REFUSED.has(again.reason)) {
        this.missed = false;
        await this.erase();
        return;
      }
      // Otherwise what was written first stays: it is this conversation, and only misses a mark.
    }
    // A mark that is not named, or that cannot be read, has it erased at the next start: it is not kept.
    this.missed = this.marks().some((token) => !named.includes(token));
  }

  private marks(): readonly string[] {
    return this.deps.mark.read() ?? [];
  }

  /** A write that resolves to the marks that it named: those that `stayed` first, then those that there are. */
  private write(stayed: readonly string[] = []): Promise<SealedResult<readonly string[]>> {
    return this.deps.store.record(() => {
      const after = [...new Set([...stayed, ...this.marks()])]
        .filter((token) => token !== '')
        .slice(0, CONTEXT_LIMITS.marks);
      return {
        kind: 'write',
        next: {
          version: CONTEXT_FILE_VERSION,
          turns: keptOf(this.deps.turns()),
          ...(after.length === 0 ? {} : { after }),
        },
        result: after,
      };
    });
  }

  private forgetOwed(): void {
    this.owed = false;
    this.marking(() => this.deps.mark.clear());
  }

  /** A mark that cannot be written or taken away does not hold up the erase or the write itself. */
  private marking(change: () => void): void {
    try {
      change();
    } catch (error) {
      this.deps.logger.warn(
        'The mark of an erase that is owed could not be changed',
        failureForLog(error),
      );
    }
  }

  private async erase(): Promise<void> {
    if (!this.mayExist) return;
    // Said before it is tried: the program may end while it is, or before an erase that failed is tried again.
    if (this.deps.store.view().state !== 'absent') {
      this.marking(() => this.deps.mark.set(randomUUID()));
    }
    const removed = await this.deps.store.destroy(this.deps.remove);
    if (removed.ok) {
      this.mayExist = false;
      this.forgetOwed();
      return;
    }
    // The next best: a document with nothing in it in place of the one that could not be removed.
    const emptied = await this.deps.store.purge();
    if (emptied.ok) {
      this.forgetOwed();
      return;
    }
    this.owed = true;
    this.deps.logger.warn('The kept conversation could not be erased: it is tried again');
  }
}

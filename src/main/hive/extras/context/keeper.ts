/**
 * The last conversation, kept across a restart while the user has that switched on (LV-14). What is kept is made anew from the
 * turns in memory after every change of them, and erased as soon as nothing of them may be kept: a private session, a clear of
 * the history, a switch turned off. At the start it is brought back only when the newest saved request is the newest that was
 * kept; the words come from the History, so a request that was deleted there cannot come back.
 */
import type { ConversationTurn, HistoryEntry } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import { holdsSecret } from '@shared/guardian/secret';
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
import type { SealedStore } from '../sealed/store';

/** The commands whose follow-up means the same after a restart without what they kept in their context (the weather is kept with what it was asked about). */
const CUES: ReadonlySet<string> = new Set([
  'organize-files',
  'rename-files',
  'undo-file-changes',
  'arrange-windows',
]);

function weatherOf(turn: ConversationTurn): WeatherCue | null {
  const slots = (turn.slots ?? {}) as Record<string, unknown>;
  const place = turn.context?.['place'];
  const read = WeatherCueSchema.safeParse({
    question: slots['question'],
    ...(place === undefined ? {} : { place }),
    focusDay: turn.context?.['focusDay'],
  });
  return read.success ? read.data : null;
}

function toKept(turn: ConversationTurn): KeptTurn | null {
  if (turn.keep !== true || turn.historyId === undefined) return null;
  const weather = turn.commandId === 'weather' ? weatherOf(turn) : null;
  const read = KeptTurnSchema.safeParse({
    id: turn.historyId,
    at: turn.at,
    commandId: turn.commandId,
    ...(weather === null ? {} : { weather }),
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
    // Words that look like a secret are left out of what a model is given.
    text: holdsSecret(row.text) ? '' : row.text,
    commandId: cue,
    ...(weather === undefined
      ? {}
      : {
          slots: { question: weather.question },
          context: {
            ...(weather.place === undefined ? {} : { place: weather.place }),
            focusDay: weather.focusDay,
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

export interface ContextKeeperDeps {
  store: SealedStore<ContextFile>;
  /** Deletes the files of the document, the key first, and throws when it cannot. */
  remove: () => void;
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

  constructor(private readonly deps: ContextKeeperDeps) {}

  /** Keeps what may be kept of the turns as they are when it is written, or erases what was kept when nothing may be. */
  sync(): Promise<void> {
    this.pending += 1;
    this.last = this.last
      .then(() => this.apply())
      .catch((error: unknown) => {
        this.deps.logger.warn('The kept conversation could not be changed', failureForLog(error));
      })
      .finally(() => {
        this.pending -= 1;
      });
    return this.last;
  }

  /** The turns to begin with, at the start of the program, from the saved requests (newest first). */
  restore(rows: readonly HistoryEntry[], now: number): ConversationTurn[] {
    if (this.deps.enabled()) {
      const view = this.deps.store.view();
      if (view.state === 'absent') {
        this.mayExist = false;
        return [];
      }
      // A document that cannot be read now is left as it is: it may be readable later, and nothing of it is used now.
      if (view.state === 'unavailable') return [];
      const turns = view.state === 'ready' ? restoredFrom(view.value, rows, now) : null;
      if (turns !== null) return turns;
    }
    // Nothing is in memory yet, so this erases.
    void this.sync();
    return [];
  }

  /** At the end of the program: an erase that failed is tried once more. */
  settle(): void {
    if (this.owed) void this.sync();
  }

  /** Whether a change that was asked for is not over yet. */
  busy(): boolean {
    return this.pending > 0;
  }

  idle(): Promise<void> {
    return this.last;
  }

  private async apply(): Promise<void> {
    if (!this.deps.enabled() || this.deps.isPrivate() || keptOf(this.deps.turns()).length === 0) {
      await this.erase();
      return;
    }
    this.mayExist = true;
    const written = await this.deps.store.record(() => ({
      kind: 'write',
      next: { version: CONTEXT_FILE_VERSION, turns: keptOf(this.deps.turns()) },
      result: undefined,
    }));
    // A write that did not happen leaves an older conversation, which may hold what was forgotten since: it goes.
    if (!written.ok) await this.erase();
    else this.owed = false;
  }

  private async erase(): Promise<void> {
    if (!this.mayExist) return;
    const removed = await this.deps.store.destroy(this.deps.remove);
    if (removed.ok) {
      this.mayExist = false;
      this.owed = false;
      return;
    }
    // The next best: a document with nothing in it in place of the one that could not be removed.
    const emptied = await this.deps.store.purge();
    this.owed = !emptied.ok;
    if (this.owed) {
      this.deps.logger.warn('The kept conversation could not be erased: it is tried again');
    }
  }
}

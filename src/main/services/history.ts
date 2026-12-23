import { randomUUID } from 'node:crypto';
import type { HistoryEntry, HistoryTask } from '@shared/cards';
import type { Logger } from '@shared/logger';
import { StoreLockedError } from '@shared/storeLocked';
import type { HistoryService } from '../commands/types';
import { JsonStore } from './jsonStore';

/** Spec 4.9: the last 200 interactions are kept. */
export const MAX_HISTORY_ENTRIES = 200;
const MAX_TEXT_LENGTH = 1000;
const MAX_SUMMARY_LENGTH = 300;

export interface HistoryFile {
  version: 1;
  /** Newest first. */
  entries: HistoryEntry[];
}

export function emptyHistoryFile(): HistoryFile {
  return { version: 1, entries: [] };
}

const SOURCES: ReadonlySet<unknown> = new Set(['text', 'voice', 'circle']);
const TASK_ENDS: ReadonlySet<unknown> = new Set(['done', 'failed', 'stopped']);
const MAX_TASK_STEPS = 1000;

/** The note of a task in a file that was read. A task that was still running when the file was written did not get to its end: it counts as stopped. */
function toTask(value: unknown): HistoryTask | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { state, steps } = value as Record<string, unknown>;
  if (state !== 'running' && !TASK_ENDS.has(state)) return undefined;
  if (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 0) return undefined;
  return {
    state: state === 'running' ? 'stopped' : (state as HistoryTask['state']),
    steps: Math.min(steps, MAX_TASK_STEPS),
  };
}

/** A row that whoever is given it can change without changing what is kept. */
function copyOf(entry: HistoryEntry): HistoryEntry {
  return entry.task === undefined ? { ...entry } : { ...entry, task: { ...entry.task } };
}

function toEntry(value: unknown): HistoryEntry | null {
  if (typeof value !== 'object' || value === null) return null;
  const item = value as Record<string, unknown>;
  if (
    typeof item.id !== 'string' ||
    item.id === '' ||
    typeof item.text !== 'string' ||
    typeof item.summary !== 'string' ||
    typeof item.at !== 'number' ||
    !Number.isFinite(item.at) ||
    (item.commandId !== null && typeof item.commandId !== 'string') ||
    !SOURCES.has(item.source)
  ) {
    return null;
  }
  const task = toTask(item.task);
  return {
    id: item.id,
    at: item.at,
    text: item.text.slice(0, MAX_TEXT_LENGTH),
    source: item.source as HistoryEntry['source'],
    commandId: item.commandId,
    summary: item.summary.slice(0, MAX_SUMMARY_LENGTH),
    ...(task === undefined ? {} : { task }),
  };
}

/** Validator for JsonStore: keeps readable entries, drops damaged ones, rejects foreign files. */
export function parseHistoryFile(raw: unknown): HistoryFile {
  if (typeof raw !== 'object' || raw === null) throw new Error('History file is not an object');
  const file = raw as { version?: unknown; entries?: unknown };
  if (file.version !== 1 || !Array.isArray(file.entries))
    throw new Error('Unsupported history file');
  const entries: HistoryEntry[] = [];
  for (const candidate of file.entries as unknown[]) {
    const entry = toEntry(candidate);
    if (entry !== null) entries.push(entry);
  }
  return { version: 1, entries: entries.slice(0, MAX_HISTORY_ENTRIES) };
}

/** Opens (or creates) the persistent history document at `filePath`. */
export function openHistoryStore(filePath: string, logger?: Logger): JsonStore<HistoryFile> {
  return new JsonStore<HistoryFile>({
    filePath,
    defaults: emptyHistoryFile,
    parse: parseHistoryFile,
    logger,
  });
}

export interface HistoryServiceOptions {
  store: JsonStore<HistoryFile>;
  now?: () => number;
  newId?: () => string;
}

/** Conversation history (spec 4.9) plus the Up-arrow recall used by the text input. */
export class HistoryServiceImpl implements HistoryService {
  private readonly store: JsonStore<HistoryFile>;
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(options: HistoryServiceOptions) {
    this.store = options.store;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomUUID;
  }

  add(entry: Omit<HistoryEntry, 'id'>): HistoryEntry {
    const created: HistoryEntry = {
      id: this.newId(),
      at: Number.isFinite(entry.at) ? entry.at : this.now(),
      text: entry.text.trim().slice(0, MAX_TEXT_LENGTH),
      source: entry.source,
      commandId: entry.commandId,
      summary: entry.summary.trim().slice(0, MAX_SUMMARY_LENGTH),
      ...(entry.task === undefined ? {} : { task: { ...entry.task } }),
    };
    try {
      this.store.update((file) => ({
        ...file,
        entries: [created, ...file.entries].slice(0, MAX_HISTORY_ENTRIES),
      }));
    } catch (error) {
      // A history that cannot be kept now (its file is in use) is dropped: it is no reason for the request that it is of to fail.
      if (!(error instanceof StoreLockedError)) throw error;
    }
    return copyOf(created);
  }

  /**
   * Writes how the task that a request started went beside that request, or takes away what was written of it (`null`). Says whether it was written: not when the request is not there any more (it was
   * deleted or cleared) or its file cannot be written now.
   */
  noteTask(id: string, task: HistoryTask | null): boolean {
    if (!this.store.get().entries.some((entry) => entry.id === id)) return false;
    try {
      this.store.update((file) => ({
        ...file,
        entries: file.entries.map((entry) => {
          if (entry.id !== id) return entry;
          const changed = { ...entry };
          delete changed.task;
          if (task !== null) changed.task = { ...task };
          return changed;
        }),
      }));
    } catch (error) {
      if (!(error instanceof StoreLockedError)) throw error;
      return false;
    }
    return true;
  }

  /** Newest first. Every word of `query` must appear in the text or the summary. */
  list(query?: string, limit?: number): HistoryEntry[] {
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const matches = this.store.get().entries.filter((entry) => {
      const haystack = `${entry.text}\n${entry.summary}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
    const shown = limit === undefined ? matches : matches.slice(0, Math.max(0, limit));
    return shown.map(copyOf);
  }

  assertReadable(): void {
    this.store.assertReadable();
  }

  clear(): number {
    // What stands for a file that cannot be read holds no entry: it is not "nothing to clear" (see `JsonStore.assertReadable`).
    this.store.assertReadable();
    const count = this.store.get().entries.length;
    if (count > 0) this.store.update((file) => ({ ...file, entries: [] }));
    // And nothing that was cleared is left in the copy that the end of the program could not put in place: it is told when it is (c-win 43b1c0d F2).
    this.store.assertNoExitSnapshot('saved conversations');
    return count;
  }

  /**
   * Takes these requests out of the history, for a request that the user deletes or the requests of a conversation (ME-03): how many of them there were. A name that is not there is none, and one that
   * is given twice is one. Like a clear it needs a file that can be read (what stands for a file that cannot be read holds nothing, and nothing would be removed), and nothing that was removed
   * is left in the copy that the end of the program could not put in place.
   */
  remove(ids: readonly string[]): number {
    this.store.assertReadable();
    const going = new Set(ids);
    const count = this.store.get().entries.filter((entry) => going.has(entry.id)).length;
    if (count > 0) {
      this.store.update((file) => ({
        ...file,
        entries: file.entries.filter((entry) => !going.has(entry.id)),
      }));
    }
    this.store.assertNoExitSnapshot('requests', 'delete');
    return count;
  }

  /** Writes what was changed now, and says whether it is on the disk (false when the write failed: the store tries again by itself). A delete is told to the user as done when this says so. */
  flush(): Promise<boolean> {
    return this.store.flush();
  }

  /**
   * Up-arrow recall: the user text `offset` steps back (0 = most recent). Consecutive repeats
   * count once, so pressing Up never shows the same line twice in a row.
   */
  recall(offset: number): string | null {
    if (!Number.isInteger(offset) || offset < 0) return null;
    let seen = -1;
    let previous: string | null = null;
    for (const entry of this.store.get().entries) {
      const text = entry.text.trim();
      if (text === '' || text === previous) continue;
      previous = text;
      seen += 1;
      if (seen === offset) return text;
    }
    return null;
  }
}

export function createHistoryService(options: HistoryServiceOptions): HistoryServiceImpl {
  return new HistoryServiceImpl(options);
}

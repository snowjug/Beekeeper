/**
 * The record that lets a change of files be taken back. A batch is written whole, with every move that is about to be made, before the first one is made: when it cannot be
 * written nothing is moved. What each move came to is written at the end (and now and then on the way), and what was done is found out from the disk when it is read back, so
 * that a batch that was cut off (the PC lost power) can still be undone. In a private session nothing is written: the record is kept in memory and goes with the session.
 */
import { win32 } from 'node:path';
import { z } from 'zod';
import { samePath } from './guard';
import type { JournalFile, RecordedMove, UndoBatch } from './types';

/** The most that is kept, and for how long. */
export const MAX_BATCHES = 20;
export const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

const identity = z.object({
  id: z.string().max(200),
  sizeBytes: z.number(),
  modifiedAt: z.number(),
});
const batch = z.object({
  id: z.string().max(100),
  at: z.number(),
  kind: z.enum(['organize', 'rename']),
  root: z.string().max(1000),
  rootReal: z.string().max(1000),
  madeFolders: z.array(z.string().max(1000)).max(2000),
  folderIds: z.record(z.string().max(1000), z.string().max(200)).optional(),
  asked: z.object({ request: z.string().max(100), next: z.number(), more: z.boolean() }).optional(),
  moves: z
    .array(
      z.object({
        from: z.string().max(1000),
        to: z.string().max(1000),
        was: identity,
        state: z.enum(['planned', 'moved', 'skipped', 'failed', 'undone']),
      }),
    )
    .max(5000),
  state: z.enum(['applying', 'done', 'undone', 'partly-undone']),
});
const journalFile = z.object({ version: z.literal(1), batches: z.array(batch).max(200) });

export function emptyJournal(): JournalFile {
  return { version: 1, batches: [] };
}

/** The document as it is read from its file: it throws for one that is not a record of this kind, which a store takes for a file that is bad. */
export function parseJournalFile(raw: unknown): JournalFile {
  return journalFile.parse(raw);
}

/** What holds the document: a store that keeps it in a file. */
export interface JournalStorage {
  get(): JournalFile;
  update(mutate: (current: JournalFile) => JournalFile | void): JournalFile;
  /** Whether what was changed is on the disk when it returns. */
  flush(): Promise<boolean>;
}

export interface UndoJournalDeps {
  storage: JournalStorage;
  /** A private session keeps nothing on the disk. */
  isPrivate: () => boolean;
  now: () => number;
}

/** Where a change was admitted: whether in a private session, and which one. A session that ended since is known by it, whatever the change has come to. */
export interface JournalOrigin {
  private: boolean;
  /** How many private sessions had ended when the change was admitted. */
  ended: number;
}

/** What the earlier parts of a renaming did, which a later one goes on after. */
export interface DoneBefore {
  /** The files that they renamed, by identity and by the name that each was given. */
  ids: ReadonlySet<string>;
  names: ReadonlySet<string>;
  /** The number that their numbering got to. */
  next: number;
}

export interface UndoJournal {
  /** Where a change that is being admitted now comes from: taken before the first thing is awaited, and given to `begin` with the batch. */
  origin(): JournalOrigin;
  /**
   * Writes the batch, whole. False when it could not be (and then nothing may be moved), and for a change that was admitted in a private session that has ended since: it is a record
   * of no session that is, and nothing of it is written or kept. A change without an origin is taken as admitted now.
   */
  begin(batch: UndoBatch, origin?: JournalOrigin): Promise<boolean>;
  /** Writes what the batch has come to. */
  save(batch: UndoBatch): Promise<boolean>;
  /** The newest batch that has something to take back (a file that was moved, or may have been) and is not older than the time that a record is kept, or null. */
  latest(): UndoBatch | null;
  /**
   * What the renamings of this folder that asked for the same thing did, while each of them left some of it to do (there were more files than one change takes, it was cut off, or part of it was
   * taken back). Once one has done all of it there is nothing: asking again then is asking for the change to be made once more.
   */
  doneBefore(rootReal: string, request: string): DoneBefore;
  /** Whether the record of a batch that was begun is kept: it is not for a change of a private session that ended while it was made, whose record was dropped, and nothing can take that back. */
  kept(batchId: string): boolean;
  /**
   * Forgets what is older than the time that a record is kept (and what is more than the most that is kept), and writes that to the disk, so that a record does not wait for the next change to
   * go. False when it could not be written; what is not written is written the next time.
   */
  expire(): Promise<boolean>;
  /** Ends a private session: what it kept in memory is gone. */
  endPrivateSession(): void;
}

/** Whether the file of a move may be where the change put it. */
const standing = (move: RecordedMove): boolean =>
  move.state === 'moved' || move.state === 'planned';

/**
 * Whether a batch has anything left to undo: a file that was moved, or one that may have been (a batch that was cut off), and that is not put back yet, or a folder that an undo that was cut off has
 * not taken away yet. A batch whose every file was refused by the disk, or left out, has nothing to take back, and does not stand in front of the one before it.
 */
const undoable = (candidate: UndoBatch): boolean =>
  candidate.state !== 'undone' &&
  (candidate.moves.some(standing) ||
    (candidate.state === 'partly-undone' && candidate.madeFolders.length > 0));

export function createUndoJournal(deps: UndoJournalDeps): UndoJournal {
  const inMemory = new Map<string, UndoBatch>();
  /** The batches that were begun in a private session, whatever came after. */
  const privateIds = new Set<string>();
  /**
   * The batches of private sessions that have ended. A change that was under way when its session ended goes on to say what it comes to, and what it says is nobody's record: it is
   * dropped, and is never written to the disk (where the names of the files that a private session moved would stay) nor kept in memory for an undo that nobody was promised.
   */
  const endedIds = new Set<string>();
  /** How many private sessions have ended: what tells a change that was admitted in one of them. */
  let ended = 0;

  const originNow = (): JournalOrigin => ({ private: deps.isPrivate(), ended });
  const copy = (value: UndoBatch): UndoBatch => structuredClone(value);
  /** Whether what was forgotten is not on the disk yet, because the write failed: the next call writes it, though there is nothing more to forget. */
  let unsaved = false;
  /**
   * The changes that this program began and that have not said what they came to: each is a change under way, whose moves are all `planned` until the disk says otherwise, and which is kept
   * whatever it comes to (a cut-off change is a record to put back from). It does not count against the most that is kept until it is done: a try at a locked file begins as a change that
   * may have moved everything, and must not push the last real change out of the places that it has before it is known to have moved nothing.
   */
  const underWay = new Set<string>();

  /**
   * What is worth keeping of a record: nothing that is older than it is kept, the last twenty changes that have something to take back, and the last twenty that have none (a change that moved
   * nothing says what its folders were, and that is all): they are counted apart, so that twenty tries at a locked file do not push the last real change out of the places that it has.
   */
  const keeping = (entries: readonly UndoBatch[]): UndoBatch[] => {
    const limit = deps.now() - KEEP_MS;
    const fresh = entries.filter((entry) => entry.at >= limit);
    const settled = fresh.filter((entry) => !underWay.has(entry.id));
    const keep = new Set([
      ...fresh.filter((entry) => underWay.has(entry.id)),
      ...settled.filter(undoable).slice(-MAX_BATCHES),
      ...settled.filter((entry) => !undoable(entry)).slice(-MAX_BATCHES),
    ]);
    return fresh.filter((entry) => keep.has(entry));
  };
  const prune = (file: JournalFile): void => {
    file.batches = keeping(file.batches);
  };

  const write = async (value: UndoBatch): Promise<boolean> => {
    if (endedIds.has(value.id)) return true;
    if (privateIds.has(value.id)) {
      inMemory.set(value.id, copy(value));
      return true;
    }
    // A change that says that it is done is counted from here on (before it is written, so that what it comes to is what is made room for).
    if (value.state !== 'applying') underWay.delete(value.id);
    try {
      deps.storage.update((file) => {
        const at = file.batches.findIndex((entry) => entry.id === value.id);
        if (at === -1) file.batches.push(copy(value));
        else file.batches[at] = copy(value);
        prune(file);
      });
      const flushed = await deps.storage.flush();
      // The file that was written is the whole document: what was forgotten before is on the disk with it.
      if (flushed) unsaved = false;
      return flushed;
    } catch {
      return false;
    }
  };

  /** Every record that is on the disk or in memory and is not older than the time that a record is kept: an older one counts for nothing, whether or not it is off the disk yet. */
  const records = (): UndoBatch[] => {
    let stored: UndoBatch[] = [];
    try {
      stored = deps.storage.get().batches;
    } catch {
      stored = [];
    }
    const limit = deps.now() - KEEP_MS;
    return [...stored, ...inMemory.values()].filter((candidate) => candidate.at >= limit);
  };

  return {
    origin: originNow,

    async begin(value, origin = originNow()) {
      // A change that was admitted in a private session that has ended since, and was only now begun, is no record of any session that there is: it is not begun, and nothing of it is kept.
      if (origin.private && origin.ended !== ended) return false;
      if (origin.private || deps.isPrivate()) privateIds.add(value.id);
      else underWay.add(value.id);
      const written = await write(value);
      if (!written) {
        // Nothing is moved for a change that could not be begun: it is not under way, and what the store holds of it in memory is taken out of it, so that no later write puts it on the disk
        // as a change to put back, and "undo" does not offer it.
        underWay.delete(value.id);
        try {
          deps.storage.update((file) => {
            file.batches = file.batches.filter((entry) => entry.id !== value.id);
          });
        } catch {
          // The store cannot be written at all, so that there is nothing in it to take out.
        }
      }
      return written;
    },

    save: write,

    latest() {
      let found: UndoBatch | null = null;
      for (const candidate of records()) {
        if (undoable(candidate) && (found === null || candidate.at >= found.at)) found = candidate;
      }
      return found === null ? null : copy(found);
    },

    doneBefore(rootReal, request) {
      const ids = new Set<string>();
      const names = new Set<string>();
      let next = 0;
      // The newest first (reversed first, so that of two of the same time the later one comes first). One whose every file was put back says nothing of the files.
      const parts = records()
        .filter(
          (part) =>
            part.asked?.request === request &&
            samePath(part.rootReal, rootReal) &&
            part.moves.some(standing),
        )
        .reverse()
        .sort((a, b) => b.at - a.at);
      for (const { asked, moves } of parts) {
        if (asked === undefined) continue;
        if (!asked.more && !moves.some((move) => move.state === 'undone')) break;
        next = Math.max(next, asked.next);
        for (const move of moves.filter(standing)) {
          // A move that was only planned may not have been made: its file is known only by the name that it would have been given.
          if (move.state === 'moved') ids.add(move.was.id);
          names.add(win32.basename(move.to));
        }
      }
      return { ids, names, next };
    },

    kept: (batchId) => !endedIds.has(batchId),

    async expire() {
      try {
        // Looked at before anything is given to the store, which writes whatever it is given, though nothing has changed: a record that is not there (the switch has never been on) is not made by it.
        const stored = deps.storage.get().batches;
        const forgets = keeping(stored).length !== stored.length;
        if (!forgets && !unsaved) return true;
        if (forgets) deps.storage.update(prune);
        unsaved = !(await deps.storage.flush());
        return !unsaved;
      } catch {
        return false;
      }
    },

    endPrivateSession() {
      ended += 1;
      for (const id of privateIds) endedIds.add(id);
      inMemory.clear();
      privateIds.clear();
    },
  };
}

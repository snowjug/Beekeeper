/**
 * The ports of the memory: what it asks of the machine, so that everything of it is tested against fakes that can fail at every
 * step. The real ones are made in `app.ts` over Electron's `safeStorage` (the key is sealed by Windows, for this user of Windows) and
 * over the files of the user-data folder.
 */
import type {
  MemoryItem,
  MemoryKind,
  MemoryRefusal,
  MemoryRemoval,
  MemoryResult,
  MemoryView,
} from '@shared/memory/types';

/**
 * Seals and opens a text for this user of Windows. The real one is `safeStorage` (DPAPI) and works on text, so the key that it
 * seals is written as base64: see `MemoryFile`. Both throw when the machine cannot do it (no sealing is available; the text was
 * sealed by another user, or is not a sealed text).
 */
export interface MemoryCipher {
  seal(text: string): string;
  open(sealed: string): string;
}

export type MemoryFileName = 'memory.key' | 'memory.bin';

/** The file system as the memory needs it. Every call may throw (a sharing violation, a refusal, a full disk). */
export interface MemoryFiles {
  /** The bytes of the file, or null when there is none. */
  read(name: MemoryFileName): Uint8Array | null;
  /**
   * Replaces the file with these bytes, so that a reader sees either the old file or the new one and never a part: a temporary
   * file is written and flushed, and then put in place; the old file is never deleted first. It is bounded in time.
   * `mayReplace` is asked right before each try to put the file in place (the first, and every one that follows a wait for a program that has the old file open,
   * which can take more than a second): when it says no, nothing is put in place, the temporary file is removed and the write ends with a `MemoryWriteError`
   * of the kind `refused`.
   */
  write(name: MemoryFileName, data: Uint8Array, mayReplace?: () => boolean): Promise<void>;
  /** Puts the whole folder of the memory aside under a name that holds the time, in one step. Nothing is deleted. */
  moveAside(): void;
  /** Removes the temporary files that a write that was cut off left behind. The temporary file of a write that is under way, which may be waiting for a program that has a file open, is not one of them. */
  removeStale(): void;
}

/** Why the sealed file cannot be opened as what it should be. */
export type MemoryDamage = 'key' | 'size' | 'tag' | 'parse' | 'schema';

/** What opening the memory finds. */
export type MemoryLoad =
  | { state: 'absent' }
  | { state: 'ready'; items: MemoryItem[] }
  | { state: 'locked' }
  | { state: 'damaged'; reason: MemoryDamage }
  | { state: 'unavailable' };

/**
 * A write that failed, or whose outcome is not known (it failed after the file was put in place), or that the one who changes the memory refused before the file was
 * put in place (`refused`: a private session began meanwhile; nothing was put in place).
 */
export class MemoryWriteError extends Error {
  constructor(
    readonly kind: 'sealing' | 'io' | 'unknown-outcome' | 'refused',
    message: string,
  ) {
    super(message);
    this.name = 'MemoryWriteError';
  }
}

/**
 * The sealed file, as the store of the memory sees it. `load` never throws; `commit` and `startFresh` throw a `MemoryWriteError`.
 * One operation at a time is the store's to ensure; the file also serialises its own writes.
 */
export interface MemoryFileApi {
  load(): MemoryLoad;
  /**
   * Seals these items and puts them in place of the file, after the key if there was none. `mayReplace` is asked right before each file is put in place (see
   * `MemoryFiles.write`): a no puts nothing in place, the key included, and the write throws a `MemoryWriteError` of the kind `refused`.
   */
  commit(items: readonly MemoryItem[], mayReplace?: () => boolean): Promise<void>;
  /** Puts the files aside (never deletes them); the next `load` finds nothing. */
  startFresh(): void;
  /**
   * Whether an older copy of the file (a temporary file that a write which was cut off left behind) could not be removed at the last try. It holds an older
   * memory sealed with the key that is still in place, so a change that takes something out of the memory says that it stands (`MemoryRemoval`). A file that
   * cannot tell leaves it out, and it is as if there were none.
   */
  leftover?(): boolean;
  /**
   * Tries again to remove what a write that was cut off left behind, when that is still to do, and does nothing else: it reads no file, and what the file knows of the
   * memory stays. The store asks it at every look at a memory that it already holds (a look that reads the file is the file's to clean at), so that a temporary file that
   * a program had open and let go of since does not stay, with what was forgotten in it, until the next write or the next start.
   */
  retryCleanup?(): void;
}

/**
 * Asked when the turn of a change comes, inside the lock, with the refusal that stands in its way or null. It is for a change that someone besides the user
 * asks for (the assistant): what was so when it was asked for may not be so when it is made, and read-only mode may have been turned on while it waited.
 */
export type MemoryGuard = () => MemoryRefusal | null;

/**
 * The memory as what answers the user (the bar) and what shows it (the page of the settings) see it. `MemoryStore` is the real one, over a
 * `MemoryFileApi`; the answers of the assistant are tested against a fake. Every change is made whole under one lock, from reading the
 * memory to putting the new file in place, and is answered only after that: a thing that was said to be forgotten is gone from the file.
 */
export interface MemoryStorePort {
  /** Where the memory stands and what it holds (`items` is empty unless it is `ready`). It writes nothing, and counts no use. */
  view(): MemoryView;
  /**
   * What the switch of the settings and the private session say, as they are now, and nothing else: the files are not opened, no stale file is
   * removed and nothing is decrypted. What does not need the memory (that it is off, that a session is private) is asked this way.
   */
  mode(): { enabled: boolean; private: boolean };
  /**
   * Keeps one thing that the user said. Refused with `off` (the switch is off), `private` (a private session), `locked`, `damaged`,
   * `unavailable`, `full` (500 memories), `invalid` (the text is not one line of 300 characters at most, with nothing at its ends, or the
   * key and the value of a typed memory are not what a key and a value are), or `write-failed`; `unknown-outcome` when the file may or
   * may not have been replaced (look at the memory again). `typed` is the key that the code reads and its value: only code that read the
   * words gives it. `guard` is asked first of all when the turn of the change comes, and what it says is the refusal.
   */
  remember(
    text: string,
    kind?: MemoryKind,
    typed?: { key: string; value: string },
    guard?: MemoryGuard,
  ): Promise<MemoryResult<{ item: MemoryItem }>>;
  /**
   * Forgets one memory, named by its id and the version that was seen. `stale` when it was edited since, `not-found` when it is gone, and
   * `private` in a private session. Not refused when the switch is off: the page may delete what the assistant no longer uses. `guard` is
   * asked first of all when the turn of the change comes, and what it says is the refusal. When it was made while an older copy of the file could
   * not be removed, the answer carries `leftover` (`MemoryRemoval`), as that of an edit and of forgetting all does: it is never refused for it.
   */
  forget(id: string, version: number, guard?: MemoryGuard): Promise<MemoryResult<MemoryRemoval>>;
  /**
   * Puts new words in place of the words of one memory, named by its id and the version that was seen: the version goes up by one and the time of
   * the edit is put on it, and its id, its kind and the time that it was made stay. The words are taken as what is said to remember is (what is not
   * seen is taken out, a letter that is a form of another is written plainly, runs of blanks are one), and are then one line of 300 characters at
   * most: `invalid` when they are not, or are nothing; `secret` when they name a credential or look like one (said in words of its own, and never
   * repeated); `full` when the file would be larger than it may be. Words that are the words that the memory has change nothing: it answers with the
   * memory as it is, writes nothing, moves no version and tells nobody, so that the page may save twice. A typed memory (a key that code reads, and
   * its value) keeps its key and gets the value of its new words when they still state it, and has neither when they do not, in the same write: it is
   * never read as what its words no longer say. A memory that was not typed is not made one by its new words: that is for what the user says to
   * remember. Also refused with `private` (a private session changes nothing), `locked`, `damaged`, `unavailable`, `not-found` (it is gone), `stale`
   * (it was edited since it was seen), `write-failed`, and `unknown-outcome` when the file may or may not have been replaced. It is not refused when
   * the switch is off, as a forget is not: the page is the user, and may correct what the assistant no longer uses. It goes up in `generation` before
   * the file is changed, and the page is told once, after. From the moment that an edit is asked for, and not from its turn, the memory is not
   * used (given to a planner, read for the browser) until the edit is over, as one whose forget waits is not: its old words are what the user
   * asked to change, and its new ones are not kept yet. It is used again with its new words when the edit was made, and with its old ones when it
   * was refused or could not be written; the page, which shows what the memory holds, is not changed by it.
   *
   * It has no guard and is no stop operation: the assistant has no edit (an edit by words has no stable target, and is the way in that no
   * model-callable write was left to be), so nothing that stops what the assistant changes (read-only mode of Guardian, the stop of what it is
   * doing) is asked of it, and none of them cancels an edit that the page asked for.
   */
  edit(
    id: string,
    version: number,
    text: string,
  ): Promise<MemoryResult<{ item: MemoryItem } & MemoryRemoval>>;
  /**
   * Forgets all of them in one write, which is the only way that is not done one by one. Same refusals as `forget`. Given the snapshot of the list
   * that the user confirmed (`MemoryView.snapshot`), it forgets them only while the memory is that list, and is refused as `stale` when something
   * was kept, forgotten or edited since: it is asked when the turn of the change comes. Without one it forgets whatever is there, for the code that
   * has no list that anyone confirmed.
   */
  forgetAll(snapshot?: string): Promise<MemoryResult<MemoryRemoval>>;
  /** For a memory that is locked or damaged: its files are put aside (never deleted) and it begins again. Refused in a private session. */
  startFresh(): Promise<MemoryResult>;
  /**
   * Goes up at every edit that changes words, forget, forget-all, start-fresh, and at every change of the switch or of the private session: what
   * was begun under an older number (a recall that was being made, a write that was waiting) is dropped.
   */
  readonly generation: number;
}

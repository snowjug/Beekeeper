import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open, rename, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { failureForLog } from '@shared/failure';
import { silentLogger, type Logger } from '@shared/logger';
import { StoreLockedError } from '@shared/storeLocked';
import { MovedButNotFlushed, type DurableMoveSource } from '../system/win32Move';

export interface JsonStoreOptions<T> {
  filePath: string;
  /** Value used when the file is missing or unreadable. */
  defaults: () => T;
  /**
   * The value that stands for the document while its file is there and cannot be read (a program has it open): it should be the safe one (the document with its restrictions on, with no
   * spending to be had), for the defaults are the document of a user who has kept nothing. Without it the defaults. A change is refused while it stands (`StoreLockedError`).
   */
  locked?: () => T;
  /** Optional validator/migrator. Throw to reject the stored value. */
  parse?: (raw: unknown) => T;
  /** Delay before a change is written to disk. Default 200 ms. */
  debounceMs?: number;
  /** Delay before a write that failed is tried again, with nothing changed since. Default 5 s. */
  retryMs?: number;
  logger?: Logger;
  /**
   * For a document that must be on the disk when `flush` says so (the record that is written ahead of a change of files): its bytes are flushed before it is put in place, and it is put in place by the
   * move that is on the disk when it returns (`createDurableMove`), or, where there is none, by a rename and a flush of the folder (of the file on Windows). A flush that fails is a write that failed.
   */
  durable?: { move: DurableMoveSource | undefined };
}

/**
 * A clear of private data, or a delete of some of it, was made, and a copy of it that the end of the process left (`<file>.exit.tmp`, see `JsonStore.assertNoExitSnapshot`) is still on the disk, because a program has it open.
 * The words are the ones that the page shows for an error, and they say what is left and where, in no more than the page shows of one. After a delete there is no list left to delete from again, so they say when the copy goes.
 */
export class ExitCopyLeftError extends Error {
  constructor(what: string, file: string, change: 'clear' | 'delete' = 'clear') {
    super(
      change === 'delete'
        ? `The ${what} that you deleted are gone, but a copy of them that Beekeeper made when it last closed is still on your disk: ${file} is in use by another program. Close that program: the copy goes at the next save.`
        : `Your ${what} were cleared, but a copy of them that Beekeeper made when it last closed is still on your disk: ${file} is in use by another program. Close that program, and clear again.`,
    );
    this.name = 'ExitCopyLeftError';
  }
}

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** What a read is tried again for at the start, a moment later: a program has the file open, or the user may not read it. Any other failure but a missing file leaves the file as it is as well, but is not waited for (`read`). */
const INACCESSIBLE = new Set([...RETRYABLE, 'EAGAIN', 'EMFILE', 'ENFILE']);
/** The longest wait between two tries of a write that keeps failing. */
const MAX_RETRY_MS = 60_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A wait that holds the process: for the end of it, where nothing else is left to run. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Puts a file in place by renaming it over the old one, trying again a few times while a program (antivirus, OneDrive) has the old one open. */
function renameSyncWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!RETRYABLE.has(code) || attempt >= 5) throw error;
      sleepSync(20 * (attempt + 1));
    }
  }
}

/** Writes the text to the file and flushes it: the bytes are on the disk when this returns. */
async function writeFlushed(path: string, data: string): Promise<void> {
  const handle = await open(path, 'w');
  try {
    await handle.writeFile(data, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Flushes the name of a file that was renamed into place, as far as Node alone can: its folder, or, since Windows cannot open one, the file. */
async function flushPlaced(path: string): Promise<void> {
  const windows = process.platform === 'win32';
  const handle = await open(windows ? path : dirname(path), windows ? 'r+' : 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Removes a file that is of no use, and does not mind when it cannot be (it is a temporary file: a program has it). Says why it could not, and null when it is gone. What says that a file is
 * gone is the removal itself, and not a look at it: a file that a program has open exclusively is refused a look as well, and `existsSync` takes it for a file that is not there (see `read`). So the
 * file is gone when the removal did not fail, or failed because it is not there (`ENOENT`, and `ENOTDIR` when a folder on its path is a file), and it is there when it failed for any other reason.
 */
function discard(path: string): unknown {
  try {
    rmSync(path, { force: true });
    return null;
  } catch (error) {
    // Left where it is: it is replaced the next time that a write is made.
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : error;
  }
}

/** Reads a file, trying again a few times while a program has it open: the start waits for it (half a second at the most), and it never throws what a lock is. */
function readWithRetry(path: string): string {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return readFileSync(path, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!INACCESSIBLE.has(code) || attempt >= 4) throw error;
      sleepSync(50 * (attempt + 1));
    }
  }
}

/** The shortest time between two tries to read a file that could not be read: `get` is asked a great many times, and a lock lasts a moment. */
const RECOVERY_MS = 250;

/** What reading the file of the document comes to: the document, or that the file is there and cannot be read now (with why). */
type Loaded<T> =
  | { readonly state: 'value'; readonly value: T }
  | { readonly state: 'locked'; readonly error: unknown };

/**
 * Small persistent JSON document: synchronous reads, debounced atomic writes.
 * Windows (antivirus, OneDrive) can briefly lock files, so renames are retried.
 * A write that fails is told (`flush` says whether what was changed is on disk) and is not forgotten: the change stays
 * pending, is written again after a while, and at the end of the process.
 *
 * A file that cannot be read at the start (a program has it open) is not a document that is empty: until it can be read the document is `locked` (what stands for it is
 * `options.locked`, which should be the safe value, and a change throws `StoreLockedError`), and it is read again when it is asked for, at most every quarter of a second, so that a
 * lock that lasts a moment is a moment of a safe document and not a session of one that has lost what the user kept (c-adv 095539 F1).
 */
export class JsonStore<T> {
  private value: T;
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve();
  /** Goes up at every change. The file holds `persisted` of it; what is above that is waiting to be written. */
  private version = 0;
  private persisted = 0;
  /** The file was there and could not be read (a program had it open): it is left as it is, nothing is written to it, and it is read again when it is needed. */
  private locked = false;
  private lastTry = 0;
  private readonly recoveredListeners = new Set<(value: T, previous: T) => void>();
  /** How many writes failed one after the other. */
  private failures = 0;
  /** The copy that the end of the process left could not be taken away the last time that it was tried: that is told once, and so is that it is gone. */
  private exitCopyStuck = false;
  private readonly debounceMs: number;
  private readonly retryMs: number;
  private readonly logger: Logger;

  constructor(private readonly options: JsonStoreOptions<T>) {
    this.debounceMs = options.debounceMs ?? 200;
    this.retryMs = options.retryMs ?? 5_000;
    this.logger = options.logger ?? silentLogger;
    const loaded = this.read(true);
    if (loaded.state === 'value') {
      this.value = loaded.value;
    } else {
      this.locked = true;
      this.value = this.safe();
      this.logger.error(
        'JsonStore: the file cannot be read, so it is left as it is and nothing is saved to it until it can be',
        basename(options.filePath),
        failureForLog(loaded.error),
      );
    }
    this.dropExitSnapshot();
  }

  get(): T {
    this.recover();
    return this.value;
  }

  /** Whether the document is the file's: false while the file cannot be read, when the document is the safe value and cannot be changed. */
  isReady(): boolean {
    this.recover();
    return !this.locked;
  }

  /**
   * Tells what holds the document, when the file that could not be read has been read: the document that it holds, and the safe value that stood for it (what was begun on that, a
   * timer that was not armed, a setting that was applied, is to be done again). It is told from the call that found the file readable.
   */
  onRecovered(listener: (value: T, previous: T) => void): () => void {
    this.recoveredListeners.add(listener);
    return () => {
      this.recoveredListeners.delete(listener);
    };
  }

  /**
   * Replaces the value and schedules a write. Throws `StoreLockedError` while the file cannot be read. The file is not read again here: `next` was made from the document as it was when it was last asked
   * for, and when that was the safe value it must not be put over what the file holds, which a try that finds the file readable now would do (`update` reads it again first, and mutates what it holds).
   */
  set(next: T): void {
    if (this.locked) throw new StoreLockedError();
    this.value = next;
    this.changed();
  }

  /** Mutates in place (or returns a replacement) and schedules a write. Throws `StoreLockedError` while the file cannot be read. */
  update(mutate: (current: T) => T | void): T {
    this.assertReadable();
    const result = mutate(this.value);
    if (result !== undefined) this.value = result;
    this.changed();
    return this.value;
  }

  /**
   * Throws `StoreLockedError` while the file cannot be read, when it has been read again if it was not tried a moment ago. For what answers "there is nothing to do" from what the document holds (a clear, a delete, a
   * cancel): what stands for a file that cannot be read holds nothing, and nothing is known of what the file holds, so "nothing" is no answer to give then, and it is no success to report.
   */
  assertReadable(): void {
    this.recover();
    if (this.locked) throw new StoreLockedError();
  }

  /**
   * Writes pending changes now, and says whether what was changed before this call is on disk when it returns: false when the write
   * failed (the failure is in the log, the change is still pending, and it is written again after a while). Never throws.
   */
  async flush(): Promise<boolean> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    // What cannot be changed has nothing to write: a file that cannot be read is not written over, and it is not read here (the changes that need it do that).
    if (this.locked) return false;
    const target = this.version;
    this.writing = this.writing
      .then(() => this.write())
      .catch((error: unknown) => {
        this.logger.error(
          'JsonStore write failed',
          basename(this.options.filePath),
          failureForLog(error),
        );
        // Nothing may be changed to make the write go: it is tried again on its own, so that a change that could not be written is not
        // left for the end of the process, and each try is later than the one before (to a minute at most) so that a disk that stays
        // out of reach does not fill the log.
        this.failures += 1;
        this.schedule(Math.min(this.retryMs * 2 ** (this.failures - 1), MAX_RETRY_MS));
      });
    await this.writing;
    return this.persisted >= target;
  }

  /**
   * Synchronous best-effort flush for process exit. The document is written whole to a file of its own and put in place by a rename, so that a write that
   * fails half way (the disk is full) leaves the file that was there as it was: it is the one copy of the notes, the settings and the history. A write that
   * is under way (`flush`) is for an older value, and the end of the process does not wait for it: what it would put in place is taken away first, so that it
   * cannot replace the newer one after it (see `write`).
   */
  flushSync(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.locked || this.persisted >= this.version) return;
    const version = this.version;
    const { filePath } = this.options;
    const temp = `${filePath}.exit.tmp`;
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(temp, this.serialize(), 'utf8');
      discard(`${filePath}.tmp`);
      renameSyncWithRetry(temp, filePath);
      this.persisted = version;
    } catch (error) {
      this.logger.error('JsonStore sync write failed', basename(filePath), failureForLog(error));
      this.dropExitSnapshot();
    }
  }

  private serialize(): string {
    return `${JSON.stringify(this.value, null, 2)}\n`;
  }

  /**
   * For what clears private data (the notes, the history): takes away the copy that the end of the process left, and throws `ExitCopyLeftError` when it cannot be taken away (a program has it
   * open), so that a clear does not say that the text of the user is gone while a copy of it is on the disk (c-win 43b1c0d F2).
   */
  assertNoExitSnapshot(what: string, change: 'clear' | 'delete' = 'clear'): void {
    if (!this.dropExitSnapshot()) {
      throw new ExitCopyLeftError(what, `${basename(this.options.filePath)}.exit.tmp`, change);
    }
  }

  /**
   * Takes away the copy of the document that the end of the process made and could not put in place (`<file>.exit.tmp`: a program had the file or the copy open, and the copy could not be removed
   * either). It holds the document as it was at that end, which is the plaintext of what the user may have cleared since, and nothing reads it (it is not known to be newer than the file, and
   * what is read from it could bring back what was cleared). It is taken away when the process starts and after every write that puts the document in place, and when a clear asks.
   * Says whether none is left.
   */
  private dropExitSnapshot(): boolean {
    const stuck = discard(`${this.options.filePath}.exit.tmp`);
    if (stuck !== null && !this.exitCopyStuck) {
      this.logger.warn(
        'JsonStore: the copy made at the end of the program could not be taken away, and is tried again',
        basename(this.options.filePath),
        failureForLog(stuck),
      );
    } else if (stuck === null && this.exitCopyStuck) {
      this.logger.info(
        'JsonStore: the copy made at the end of the program is gone',
        basename(this.options.filePath),
      );
    }
    this.exitCopyStuck = stuck !== null;
    return stuck === null;
  }

  private changed(): void {
    this.version += 1;
    this.schedule(this.debounceMs);
  }

  private schedule(delayMs: number): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delayMs);
    this.timer.unref();
  }

  /** What stands for the document while its file cannot be read. */
  private safe(): T {
    return (this.options.locked ?? this.options.defaults)();
  }

  /** The file is read again when it could not be, if it was not tried a moment ago: what was read is the document, the safe value is no more, and who holds it is told. */
  private recover(): void {
    if (!this.locked) return;
    const now = Date.now();
    if (now - this.lastTry < RECOVERY_MS) return;
    this.lastTry = now;
    const loaded = this.read(false);
    if (loaded.state === 'locked') return;
    const previous = this.value;
    this.value = loaded.value;
    this.locked = false;
    this.version = 0;
    this.persisted = 0;
    this.failures = 0;
    this.logger.info('JsonStore: the file can be read again', basename(this.options.filePath));
    for (const listener of [...this.recoveredListeners]) {
      try {
        listener(loaded.value, previous);
      } catch (error) {
        this.logger.error(
          'JsonStore: what was told that the file was read failed',
          failureForLog(error),
        );
      }
    }
  }

  /**
   * Reads the file: the document (the defaults when there is none, and when the file is bad and is put aside), or that the file is there and cannot be read now (a program has it
   * open, or the user may not read it): it is not known to be bad, so it is left where it is and is not written over while it cannot be read. `retry` is for the start, which waits for a
   * program to let go of it (half a second at the most); a later try is made once.
   */
  private read(retry: boolean): Loaded<T> {
    const { filePath, defaults, parse } = this.options;
    let text: string;
    try {
      text = retry ? readWithRetry(filePath) : readFileSync(filePath, 'utf8');
    } catch (error) {
      // The only things that say that a file is not there are `ENOENT` and `ENOTDIR` (a folder on its path is a file: Windows says `ENOENT` for it). Every other failure says that it is there and that it cannot
      // be read now: a program has it open so that even a look at it is refused (`stat` fails with `EBUSY`, which `existsSync` takes for a file that is not there), the user may not read it, or a disk or a
      // filter fails with a code that the system has no name for (`UNKNOWN`, `EIO`). It is not known to be bad, so it is left where it is, and it is not put aside, removed or written over, whatever the code is.
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { state: 'value', value: defaults() };
      return { state: 'locked', error };
    }
    try {
      const raw: unknown = JSON.parse(text);
      return { state: 'value', value: parse ? parse(raw) : (raw as T) };
    } catch (error) {
      return { state: 'value', value: this.startedAgain(error) };
    }
  }

  /** A file that cannot be taken for the document is put aside (or removed, when it cannot be), and what the document starts with is the defaults. It never ends the start. */
  private startedAgain(error: unknown): T {
    const { filePath, defaults } = this.options;
    this.logger.warn(
      'JsonStore: unreadable file, starting fresh',
      basename(filePath),
      failureForLog(error),
    );
    try {
      renameSync(filePath, `${filePath}.corrupt-${Date.now()}`);
    } catch {
      try {
        rmSync(filePath, { force: true });
      } catch (stuck) {
        // A program has it open: it stays, and the first write replaces it, as a bad file is meant to be replaced.
        this.logger.error(
          'JsonStore: the unreadable file could not be put aside',
          basename(filePath),
          failureForLog(stuck),
        );
      }
    }
    return defaults();
  }

  private async write(): Promise<void> {
    if (this.persisted >= this.version) return;
    const { filePath } = this.options;
    const temp = `${filePath}.tmp`;
    // What is written is what the value is now, and it is the file's only when the file has been replaced: a change that comes in while
    // this is written is above `version` and waits for its own write.
    const version = this.version;
    const data = this.serialize();
    mkdirSync(dirname(filePath), { recursive: true });
    const { durable } = this.options;
    if (durable === undefined) await writeFile(temp, data, 'utf8');
    else await writeFlushed(temp, data);
    const move = await durable?.move?.();
    for (let attempt = 0; ; attempt += 1) {
      // The end of the process wrote a newer value while this one was written or waited (`flushSync`): this one is of no use, and it must not replace that.
      if (this.persisted >= version) {
        discard(temp);
        this.failures = 0;
        return;
      }
      try {
        if (move === undefined) await rename(temp, filePath);
        else move(temp, filePath);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? '';
        // The end of the process took the temporary file away to keep this older value from replacing its own, and the file is its.
        if (code === 'ENOENT' && this.persisted >= version) {
          this.failures = 0;
          return;
        }
        // A move that was made, and could not be flushed, is not made again: there is nothing left to move.
        if (error instanceof MovedButNotFlushed || !RETRYABLE.has(code) || attempt >= 5)
          throw error;
        await sleep(40 * (attempt + 1));
        continue;
      }
      if (durable !== undefined && move === undefined) await flushPlaced(filePath);
      // The file holds this value now, whatever the end of the process wrote while the rename was under way: a rename that was submitted cannot be taken back, and the temporary file
      // that the end of the process tried to take away may have stayed (a program has it open). When that wrote a newer value, this older one may have been put over it, and the
      // newer one is written again; when the rename took place before it, that is the same value once more.
      const newer = this.persisted > version;
      this.persisted = version;
      this.failures = 0;
      // The document is in place: a copy of it that the end of the process left beside it is of no use, and holds what may have been cleared since.
      this.dropExitSnapshot();
      if (newer) this.flushSync();
      return;
    }
  }
}

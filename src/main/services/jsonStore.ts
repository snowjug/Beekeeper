import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { failureForLog } from '@shared/failure';
import { silentLogger, type Logger } from '@shared/logger';

export interface JsonStoreOptions<T> {
  filePath: string;
  /** Value used when the file is missing or unreadable. */
  defaults: () => T;
  /** Optional validator/migrator. Throw to reject the stored value. */
  parse?: (raw: unknown) => T;
  /** Delay before a change is written to disk. Default 200 ms. */
  debounceMs?: number;
  /** Delay before a write that failed is tried again, with nothing changed since. Default 5 s. */
  retryMs?: number;
  logger?: Logger;
}

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** What says that a file that is there cannot be read now, as against one that is bad: a program has it open, or the user may not read it. */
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

/** Removes a file that is of no use, and does not mind when it cannot be (it is a temporary file: it is not there, or a program has it). */
function discard(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Left where it is: it is replaced the next time that a write is made.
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

/**
 * Small persistent JSON document: synchronous reads, debounced atomic writes.
 * Windows (antivirus, OneDrive) can briefly lock files, so renames are retried.
 * A write that fails is told (`flush` says whether what was changed is on disk) and is not forgotten: the change stays
 * pending, is written again after a while, and at the end of the process.
 */
export class JsonStore<T> {
  private value: T;
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve();
  /** Goes up at every change. The file holds `persisted` of it; what is above that is waiting to be written. */
  private version = 0;
  private persisted = 0;
  /** The file was there and could not be read at the start (a program had it open): it is left as it is, and nothing is written to it by this run. */
  private unreadable = false;
  /** How many writes failed one after the other. */
  private failures = 0;
  private readonly debounceMs: number;
  private readonly retryMs: number;
  private readonly logger: Logger;

  constructor(private readonly options: JsonStoreOptions<T>) {
    this.debounceMs = options.debounceMs ?? 200;
    this.retryMs = options.retryMs ?? 5_000;
    this.logger = options.logger ?? silentLogger;
    this.value = this.load();
  }

  get(): T {
    return this.value;
  }

  /** Replaces the value and schedules a write. */
  set(next: T): void {
    this.value = next;
    this.changed();
  }

  /** Mutates in place (or returns a replacement) and schedules a write. */
  update(mutate: (current: T) => T | void): T {
    const result = mutate(this.value);
    if (result !== undefined) this.value = result;
    this.changed();
    return this.value;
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
    if (this.unreadable) return false;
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
    if (this.unreadable || this.persisted >= this.version) return;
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
      discard(temp);
    }
  }

  private serialize(): string {
    return `${JSON.stringify(this.value, null, 2)}\n`;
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

  private load(): T {
    const { filePath, defaults, parse } = this.options;
    if (!existsSync(filePath)) return defaults();
    let text: string;
    try {
      text = readWithRetry(filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (code === 'ENOENT') return defaults();
      if (INACCESSIBLE.has(code)) {
        // The file is there and cannot be read now (a program has it open, or the user may not read it): it is not known to be bad, so it is left where it
        // is and is not written over while it cannot be read. This run goes on with the defaults and saves nothing to it; the next start reads the file.
        this.unreadable = true;
        this.logger.error(
          'JsonStore: the file cannot be read, so it is left as it is and nothing is saved to it',
          basename(filePath),
          failureForLog(error),
        );
        return defaults();
      }
      return this.startedAgain(error);
    }
    try {
      const raw: unknown = JSON.parse(text);
      return parse ? parse(raw) : (raw as T);
    } catch (error) {
      return this.startedAgain(error);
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
    await writeFile(temp, data, 'utf8');
    for (let attempt = 0; ; attempt += 1) {
      // The end of the process wrote a newer value while this one was written or waited (`flushSync`): this one is of no use, and it must not replace that.
      if (this.persisted >= version) {
        discard(temp);
        this.failures = 0;
        return;
      }
      try {
        await rename(temp, filePath);
        // The file holds this value now, whatever the end of the process wrote while the rename was under way: a rename that was submitted cannot be taken back, and the temporary file
        // that the end of the process tried to take away may have stayed (a program has it open). When that wrote a newer value, this older one may have been put over it, and the
        // newer one is written again; when the rename took place before it, that is the same value once more.
        const newer = this.persisted > version;
        this.persisted = version;
        this.failures = 0;
        if (newer) this.flushSync();
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? '';
        // The end of the process took the temporary file away to keep this older value from replacing its own, and the file is its.
        if (code === 'ENOENT' && this.persisted >= version) {
          this.failures = 0;
          return;
        }
        if (!RETRYABLE.has(code) || attempt >= 5) throw error;
        await sleep(40 * (attempt + 1));
      }
    }
  }
}

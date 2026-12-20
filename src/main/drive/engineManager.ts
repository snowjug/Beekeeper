/**
 * Downloads, checks and keeps the screen engine (DeskDive). The archive is checked against its pinned SHA-256 as it
 * comes in, unpacked by the Windows that is running, and what came out must be exactly the one program that is
 * pinned (its name, its size and its own SHA-256): anything else is thrown away. The program is checked against its
 * sum again every time it is asked for to be started, so a file that was changed afterwards is never run.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DESKDIVE_WINDOWS_X64,
  type EngineInstallState,
  type EngineSpec,
  type EngineStatus,
} from '@shared/hive/engine';
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import { describeDownloadError, DownloadError, downloadVerified } from '../speech/download';

export type ArchiveExtractor = (
  archivePath: string,
  destination: string,
  signal: AbortSignal,
) => Promise<void>;

const MARKER = 'engine.json';
const WORK = '.downloads';
const PROGRESS_INTERVAL_MS = 150;
const SPEED_SMOOTHING = 0.3;

const CHANGED =
  'The engine file was changed after it was downloaded, so it will not be started. Remove it and download it again.';

const REMOVE_FAILED =
  'The engine could not be removed completely: a program still holds one of its files. Close it, or restart Windows, and remove the engine again.';
/**
 * How often a folder that something still holds is tried again, and how long is waited, a little longer each time. Windows
 * keeps the file of a program that was ended a moment ago for as long as anything holds it (what the program started, a
 * scan of a file that was downloaded), and says so when it is asked to delete it.
 */
const REMOVE_ATTEMPTS = 5;
const REMOVE_RETRY_MS = 150;
const HELD_CODES: ReadonlySet<string> = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY']);

const isHeld = (error: unknown): boolean =>
  error instanceof Error && HELD_CODES.has((error as { code?: unknown }).code as string);

/** What was seen of a file: its size and the time of its last change, which a file that is written again does not keep. */
interface FileSeen {
  readonly size: number;
  readonly mtimeMs: number;
}

/** What a look at the program's file found: the program that is pinned, another file, or a file that could not be read. */
type Verdict = 'pinned' | 'other' | 'unreadable';

/** Whether a file is still as it was seen: both its size and the time of its last change are, and both could be told. */
const isAsSeen = (now: FileSeen | null, before: FileSeen | null): boolean =>
  now !== null && before !== null && now.size === before.size && now.mtimeMs === before.mtimeMs;

/** Unpacks a .zip with the bsdtar that ships with Windows 10 and later (System32\tar.exe). */
export const extractZipWithWindowsTar: ArchiveExtractor = (archivePath, destination, signal) =>
  new Promise((resolve, reject) => {
    const tar = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');
    execFile(
      tar,
      ['-xf', archivePath, '-C', destination],
      { windowsHide: true, timeout: 120_000, signal },
      (error) => {
        if (error) reject(new Error(`tar failed: ${error.message}`, { cause: error }));
        else resolve();
      },
    );
  });

/** A download that was not what was pinned, or could not be unpacked: told in words, never with a path. */
class EngineInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngineInstallError';
  }
}

/** A cancel ends the install where it stands: what a step went on to do after it would be an install that nobody asked for. */
function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new DownloadError('The download was cancelled.', 'cancelled', false);
}

function sha256OfFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

export interface EngineManagerOptions {
  /** Folder that holds one sub-folder per version. */
  rootDir: string;
  fetch: typeof fetch;
  logger: Logger;
  /** What is pinned for this computer, or null where there is nothing (nothing is downloaded then). */
  spec: EngineSpec | null;
  extract?: ArchiveExtractor;
  now?: () => number;
  backoffMs?: (attempt: number) => number;
  /** Deletes a folder with all that is in it. Default: `rm`. */
  removeFolder?: (path: string) => Promise<void>;
  /** Waits. Default: a timer. */
  wait?: (ms: number) => Promise<void>;
  /** Reads the program's file whole, to check its sum. Default: `readFileSync`. */
  readFile?: (path: string) => Buffer;
  /** The size and the time of the last change of the program's file; throws when they cannot be told. Default: `statSync`. */
  statFile?: (path: string) => { size: number; mtimeMs: number };
}

export class EngineManager {
  private state: EngineInstallState;
  private receivedBytes = 0;
  private bytesPerSecond = 0;
  private etaSeconds: number | null = null;
  private message: string | undefined;
  private run: { abort: AbortController; promise: Promise<void> } | null = null;
  private lastSample: { at: number; bytes: number } | null = null;
  private lastEmit = 0;
  /** The program's file is being deleted: it is not handed out to be started. */
  private removing = false;
  /** The removal that is under way: another request to remove joins it, and an install waits for it. */
  private removal: Promise<void> | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly readFile: (path: string) => Buffer;
  private readonly statFile: (path: string) => FileSeen;
  /**
   * What was seen of the program's file when it was read and was not the program. A look at the file as it still is finds
   * the same, and is not made again: the engine is asked about for every window of a survey, and the file is megabytes.
   */
  private notTheProgram: FileSeen | null = null;

  constructor(private readonly options: EngineManagerOptions) {
    this.now = options.now ?? Date.now;
    this.readFile = options.readFile ?? ((path) => readFileSync(path));
    this.statFile = options.statFile ?? ((path) => statSync(path));
    this.state = this.verifiedOnDisk() ? 'ready' : 'missing';
  }

  private get spec(): EngineSpec | null {
    return this.options.spec;
  }

  /** Where the engine is kept: one folder for the pinned version. */
  private dir(): string {
    return join(this.options.rootDir, this.spec?.version ?? 'none');
  }

  status(): EngineStatus {
    this.recover();
    const shown = this.spec ?? DESKDIVE_WINDOWS_X64;
    const total = this.spec?.artifact.archiveBytes ?? 0;
    return {
      state: this.state,
      supported: this.spec !== null,
      version: shown.version,
      name: shown.name,
      license: shown.license,
      homepage: shown.homepage,
      totalBytes: total,
      receivedBytes: this.state === 'ready' ? total : this.receivedBytes,
      bytesPerSecond: this.bytesPerSecond,
      etaSeconds: this.etaSeconds,
      ...(this.message === undefined ? {} : { message: this.message }),
    };
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Where the program is, to start it, or null when there is none to start. The file is checked against its pinned
   * sum now, every time: one that was changed since is not handed out.
   */
  binaryPath(): string | null {
    this.recover();
    const spec = this.spec;
    if (spec === null || this.state !== 'ready' || this.removing) return null;
    const path = join(this.dir(), spec.artifact.file);
    // What is seen of the file comes before it is read: a file that is changed after that is not taken for the one read.
    const seen = this.seenOf(path);
    const verdict = this.verdictOn(path, spec);
    if (verdict !== 'pinned') {
      this.state = 'error';
      this.message = CHANGED;
      this.remember(verdict, seen);
      this.options.logger.warn('The screen engine file does not match its pinned checksum');
      this.emit(true);
      return null;
    }
    return path;
  }

  /**
   * A file that was found changed, or gone, keeps the engine from starting, and is looked at again whenever the state of the
   * engine, its path to start, or an install is asked for (not its path for telling its windows by: see `imagePath`): put back
   * as it was pinned (renamed and named again, or restored), it is the program again, and the engine
   * is ready without anyone having to press anything. What decides is the file and its sum, as at every start. The sum is
   * read only for a file that is not the one that was read and found not to be the program: one that is still as it was
   * seen, in its size and in the time of its last change, is not read again. A file that could not be read, or whose size
   * and time cannot be told, is looked at each time.
   */
  private recover(): void {
    const spec = this.spec;
    if (spec === null || this.removing || this.state !== 'error' || this.message !== CHANGED) {
      return;
    }
    const path = join(this.dir(), spec.artifact.file);
    const seen = this.seenOf(path);
    if (isAsSeen(seen, this.notTheProgram)) return;
    const verdict = this.verdictOn(path, spec);
    if (verdict !== 'pinned') {
      this.remember(verdict, seen);
      return;
    }
    this.notTheProgram = null;
    this.state = 'ready';
    this.message = undefined;
    this.options.logger.info('The screen engine file is the pinned program again');
    this.emit(true);
  }

  /** The size and the time of the last change of the program's file, or null when they cannot be told. */
  private seenOf(path: string): FileSeen | null {
    try {
      const { size, mtimeMs } = this.statFile(path);
      return { size, mtimeMs };
    } catch {
      return null;
    }
  }

  /** Whether the file at `path` is the program that is pinned: its sum is read now. A file that cannot be read is told from another file. */
  private verdictOn(path: string, spec: EngineSpec): Verdict {
    try {
      const sum = createHash('sha256').update(this.readFile(path)).digest('hex');
      return sum === spec.artifact.fileSha256 ? 'pinned' : 'other';
    } catch {
      return 'unreadable';
    }
  }

  /** What is kept of a look that found the file not to be the program: what was seen of it if it was read, and nothing if it could not be read, so that it is looked at again. */
  private remember(verdict: Verdict, seen: FileSeen | null): void {
    this.notTheProgram = verdict === 'other' ? seen : null;
  }

  /**
   * Where the program is, for telling its windows from other windows, and for nothing else: the file is not read, and not looked
   * at. It is asked about by every survey of the windows, which is made on the thread that also runs the emergency stop, and the
   * file is megabytes that `binaryPath` reads and sums each time; a disk that is slow (a file that a scanner holds, one that was
   * just replaced) would keep the survey waiting. Whether it is the program that was pinned is checked where it is started, and
   * a file that was found not to be the program is looked at again by `status`, `binaryPath` and `install` (see `recover`), and
   * not from here: until one of them has found it back, there is no path to tell.
   */
  imagePath(): string | null {
    const spec = this.spec;
    if (spec === null || this.state !== 'ready' || this.removing) return null;
    return join(this.dir(), spec.artifact.file);
  }

  /** Downloads and installs the engine, or joins the install that runs. Never rejects: a failure is in the state. */
  install(): Promise<void> {
    // Not beside a removal: the two would work in the same folder. It is done when the removal is, if it is still due.
    if (this.removal !== null) {
      return this.removal.then(
        () => this.install(),
        () => this.install(),
      );
    }
    // The file that was found changed may have been put back: then there is nothing to download.
    this.recover();
    if (this.spec === null || this.state === 'ready') return Promise.resolve();
    if (this.run !== null) return this.run.promise;

    const abort = new AbortController();
    this.state = 'downloading';
    this.receivedBytes = 0;
    this.bytesPerSecond = 0;
    this.etaSeconds = null;
    this.message = undefined;
    this.lastSample = null;

    const promise = this.download(this.spec, abort.signal)
      .then(() => {
        this.state = 'ready';
        this.message = undefined;
      })
      .catch(async (error: unknown) => {
        const cancelled = error instanceof DownloadError && error.kind === 'cancelled';
        this.state = cancelled ? 'missing' : 'error';
        this.message = cancelled ? undefined : this.describe(error);
        if (!cancelled) {
          this.options.logger.warn(
            'The screen engine could not be installed',
            failureForLog(error),
          );
        }
        // What is not a network failure will not get better by resuming: nothing of it is kept.
        if (!(error instanceof DownloadError)) {
          await rm(join(this.options.rootDir, WORK), { recursive: true, force: true });
        }
      })
      .finally(() => {
        this.run = null;
        this.bytesPerSecond = 0;
        this.etaSeconds = null;
        this.emit(true);
      });
    this.run = { abort, promise };
    this.emit(true);
    return promise;
  }

  cancel(): void {
    this.run?.abort.abort();
  }

  /**
   * Deletes the engine (after ending an install that runs). The program must not be running: `beforeDelete` ends it and
   * resolves when it is gone. The barrier goes up before that, so that nothing starts a program in the meantime, and
   * stays up until the file is gone. A program that could not be ended leaves everything as it was. A file that something
   * still holds after the program was ended is tried again a few times; if it is held still, the engine is in the `error`
   * state (never `ready` with part of its files gone), the failure is thrown, and removing or installing again is allowed.
   */
  async remove(beforeDelete?: () => Promise<void>): Promise<void> {
    // A second request joins the removal that is under way.
    if (this.removal !== null) return this.removal;
    // From now on nothing starts the program: its file is about to go.
    this.removing = true;
    const removal = this.removeNow(beforeDelete).finally(() => {
      this.removing = false;
      this.removal = null;
    });
    this.removal = removal;
    return removal;
  }

  private async removeNow(beforeDelete?: () => Promise<void>): Promise<void> {
    if (this.run !== null) {
      this.run.abort.abort();
      await this.run.promise;
    }
    await beforeDelete?.();
    try {
      await this.deleteFolder(this.dir());
      await this.deleteFolder(join(this.options.rootDir, WORK));
    } catch (error) {
      // Part of the engine may be gone and the rest held: what is left is no engine to start, and it is not said to be one.
      // Removing it again, or fetching it again, is what is left to do.
      this.state = 'error';
      this.receivedBytes = 0;
      this.message = REMOVE_FAILED;
      this.options.logger.warn(
        'The screen engine could not be removed completely',
        failureForLog(error),
      );
      this.emit(true);
      throw error;
    }
    this.state = 'missing';
    this.receivedBytes = 0;
    this.message = undefined;
    this.emit(true);
  }

  /**
   * Deletes a folder. A file that something still holds is tried again a few times, a little longer apart each time, and
   * then the failure is told: the end of a program is not the file being free.
   */
  private async deleteFolder(path: string): Promise<void> {
    const remove =
      this.options.removeFolder ??
      ((target: string) => rm(target, { recursive: true, force: true }));
    const wait =
      this.options.wait ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    for (let attempt = 1; ; attempt += 1) {
      try {
        await remove(path);
        return;
      } catch (error) {
        if (!isHeld(error) || attempt >= REMOVE_ATTEMPTS) throw error;
        await wait(REMOVE_RETRY_MS * attempt);
      }
    }
  }

  /** Aborts an install that runs (the quit of the app). */
  dispose(): void {
    this.cancel();
    this.listeners.clear();
  }

  // -------------------------------------------------------------------------------------------------------------------

  private describe(error: unknown): string {
    if (error instanceof EngineInstallError) return error.message;
    if (error instanceof DownloadError) return describeDownloadError(error);
    return 'The engine could not be installed. Please try again.';
  }

  /** True when the note is there, says the pinned version and the program is there at the pinned size. */
  private verifiedOnDisk(): boolean {
    const spec = this.spec;
    if (spec === null) return false;
    const dir = this.dir();
    const note = join(dir, MARKER);
    if (!existsSync(note)) return false;
    try {
      const parsed = JSON.parse(readFileSync(note, 'utf8')) as {
        version?: unknown;
        file?: unknown;
      };
      if (parsed.version !== spec.version || parsed.file !== spec.artifact.file) return false;
      return statSync(join(dir, spec.artifact.file)).size === spec.artifact.fileBytes;
    } catch {
      return false;
    }
  }

  private async download(spec: EngineSpec, signal: AbortSignal): Promise<void> {
    const { artifact } = spec;
    const root = this.options.rootDir;
    const work = join(root, WORK);
    const archivePath = join(work, 'engine.zip');
    await mkdir(work, { recursive: true });

    await downloadVerified({
      url: artifact.url,
      target: archivePath,
      bytes: artifact.archiveBytes,
      sha256: artifact.archiveSha256,
      fetch: this.options.fetch,
      signal,
      logger: this.options.logger,
      ...(this.options.backoffMs ? { backoffMs: this.options.backoffMs } : {}),
      onProgress: (received) => this.progress(received),
    });

    this.state = 'extracting';
    this.emit(true);
    const unpacked = join(work, 'unpacked');
    await rm(unpacked, { recursive: true, force: true });
    await mkdir(unpacked, { recursive: true });
    try {
      await (this.options.extract ?? extractZipWithWindowsTar)(archivePath, unpacked, signal);
    } catch (error) {
      throwIfCancelled(signal);
      this.options.logger.warn('The engine archive could not be unpacked', failureForLog(error));
      throw new EngineInstallError('The download could not be unpacked. Please try again.');
    }

    // The extraction may have ended in the very moment of a cancel: nothing is read, checked or put in place after it.
    throwIfCancelled(signal);
    // Exactly the one program that is pinned: no other file, no folder, no other name.
    const entries = await readdir(unpacked, { withFileTypes: true });
    throwIfCancelled(signal);
    const [only] = entries;
    if (
      entries.length !== 1 ||
      only === undefined ||
      !only.isFile() ||
      only.name !== artifact.file
    ) {
      throw new EngineInstallError(
        'The download did not hold the program that was expected, so it was discarded.',
      );
    }
    const file = join(unpacked, artifact.file);
    const size = (await stat(file)).size;
    throwIfCancelled(signal);
    const sum = size === artifact.fileBytes ? await sha256OfFile(file) : '';
    throwIfCancelled(signal);
    if (size !== artifact.fileBytes || sum !== artifact.fileSha256) {
      throw new EngineInstallError(
        'The program in the download did not match its checksum, so it was discarded.',
      );
    }

    // From here the program is put in its place. A cancel that came before this is heeded and leaves what was there as it
    // was; one that comes while it is put in place takes away what was put there, so that no half of an install is kept;
    // and one that comes after the note is written finds an install that is done, which is what it says.
    const target = this.dir();
    await rm(target, { recursive: true, force: true });
    try {
      throwIfCancelled(signal);
      await mkdir(target, { recursive: true });
      throwIfCancelled(signal);
      await rename(file, join(target, artifact.file));
      throwIfCancelled(signal);
      await writeFile(
        join(target, MARKER),
        JSON.stringify(
          {
            version: spec.version,
            file: artifact.file,
            fileBytes: artifact.fileBytes,
            fileSha256: artifact.fileSha256,
          },
          null,
          2,
        ),
      );
    } catch (error) {
      if (error instanceof DownloadError && error.kind === 'cancelled') {
        await rm(target, { recursive: true, force: true });
      }
      throw error;
    }
    await rm(work, { recursive: true, force: true });
    if (!this.verifiedOnDisk())
      throw new EngineInstallError('The engine is incomplete after installing.');
  }

  private progress(received: number): void {
    const total = this.spec?.artifact.archiveBytes ?? 0;
    const at = this.now();
    if (this.lastSample !== null && at > this.lastSample.at) {
      const speed = ((received - this.lastSample.bytes) * 1000) / (at - this.lastSample.at);
      this.bytesPerSecond =
        this.bytesPerSecond === 0
          ? speed
          : this.bytesPerSecond * (1 - SPEED_SMOOTHING) + speed * SPEED_SMOOTHING;
    }
    this.lastSample = { at, bytes: received };
    this.receivedBytes = received;
    this.etaSeconds =
      this.bytesPerSecond > 0
        ? Math.max(0, Math.round((total - received) / this.bytesPerSecond))
        : null;
    this.emit(received >= total);
  }

  private emit(force: boolean): void {
    const at = this.now();
    if (!force && at - this.lastEmit < PROGRESS_INTERVAL_MS) return;
    this.lastEmit = at;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        this.options.logger.warn('A listener of the engine status failed', failureForLog(error));
      }
    }
  }
}

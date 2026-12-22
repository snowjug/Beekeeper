import { randomBytes } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  linkSync,
  openSync as openFile,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createDurableMove, MovedButNotFlushed, type DurableMove } from '../system/win32Move';
import { WorkflowWriteError, type WorkflowFileName, type WorkflowFiles } from './ports';

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** Windows holds a file while an antivirus or the indexer reads it and lets go within a moment: the waits grow, to 1.26 s in all. */
const RETRY_DELAYS_MS = [20, 40, 80, 160, 320, 320, 320] as const;
const FOLDER_MODE = 0o700;
const FILE_MODE = 0o600;
/** How many numbers are tried for the name of a copy, or of a file that is put aside, before it is given up. */
const NAME_TRIES = 1000;
/** The temporary files that this module makes, and no other file: it deletes nothing that is not its own. A copy (`.bak`) and a file that was put aside (`.old`) are never one of them. */
const STALE = /^(?:workflows|workflow-history)\.json\.[0-9a-f]{12}\.tmp$/;

/** A file that is open for writing: as much of `FileHandle` as is used. */
export interface DiskHandle {
  writeFile(data: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** A file that is open for writing, for a caller that cannot wait: `DiskHandle`, whose calls are done when they return. */
export interface DiskHandleSync {
  writeFile(data: Uint8Array): void;
  sync(): void;
  close(): void;
}

/** The file system as these files use it. It is given in, so that what Windows does (and what it refuses) can be made in a test. */
export interface DiskFs {
  readFileSync(path: string): Uint8Array;
  readdirSync(path: string): string[];
  unlinkSync(path: string): void;
  mkdir(path: string, options: { recursive: true; mode: number }): Promise<unknown>;
  open(path: string, flags: 'wx', mode: number): Promise<DiskHandle>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  /** Flushes a folder, so that what was put in place in it is kept when the power goes. */
  syncFolder(path: string): Promise<void>;
  /**
   * Flushes a file that was put in place, with its name. Where a folder cannot be opened to be flushed (Windows), this is what makes the volume write its log up to the rename, as
   * the flush of the file makes it write the log up to the change of the file: without it a power loss soon after can bring back the file that was there before.
   */
  syncFile(path: string): Promise<void>;
  /**
   * `open`, for a caller that cannot wait: `moveAside`, which the stores of workflows and of runs ask for without waiting. The file is made with the exclusive flag, so that a file that has the name is never written
   * over (it fails with `EEXIST`). Optional, so that a file system that has none (the memory's) can still be given for the writes: without it a file cannot be put aside, and `moveAside` fails.
   */
  openSync?(path: string, flags: 'wx', mode: number): DiskHandleSync;
  /** `rename`, for a caller that cannot wait: the file is put over any file that has the new name (`moveAside` moves a file over the empty file that it made for the purpose). Optional as `openSync` is. */
  renameSync?(from: string, to: string): void;
  /** Makes `path` another name of the file `existing`, and writes over nothing: it fails with `EEXIST` when a file has `path` (`moveAside` gives a file back its name with it). Optional as `openSync` is. */
  linkSync?(existing: string, path: string): void;
}

/** The file system, when it can do what `moveAside` needs: a file is moved, and given back, without waiting. */
type Moving = DiskFs & Required<Pick<DiskFs, 'openSync' | 'renameSync' | 'linkSync'>>;

export interface DiskDeps {
  fs: DiskFs;
  /** What the retries of a rename, or of the move, wait with. */
  sleep: (ms: number) => Promise<void>;
  /** Bytes for the names of the temporary files. */
  random: (bytes: number) => Uint8Array;
  now: () => number;
  platform: NodeJS.Platform;
  /**
   * What gives the move of the platform that is on the disk when it returns (Windows' `MoveFileExW` with write-through and a flush of the folder, see `createDurableMove`), asked when a file comes to be put in place and not before.
   * It gives nothing where there is no such move, and what fails to give it is as good as what gives none. A file is put in place by the move that it gives and not by `fs.rename`, with the same tries,
   * and nothing is flushed after it (a move that was made and whose folder could not be flushed is a `MovedButNotFlushed`: an outcome that is not known). Without one the file is renamed and then flushed, as far as Node alone can do it, which is no promise that the rename itself is on the disk.
   */
  durableMove?: () => Promise<DurableMove | undefined>;
}

const noop = (): void => undefined;

/** Does `action`, and goes on whether or not it works: for what is cleaned up after a failure, which must not hide the failure. */
function attempt(action: () => void): void {
  try {
    action();
  } catch {
    // The failure that is being told is the one that matters.
  }
}

/** What `replace` throws when the one who writes says no right before the file would be put in place: it is not a failure of the disk. */
class NotReplaced extends Error {}

/** Whether the file system can do what `moveAside` needs: a file is made, moved and given back, without waiting. */
function canMove(fs: DiskFs): fs is Moving {
  return fs.openSync !== undefined && fs.renameSync !== undefined && fs.linkSync !== undefined;
}

/** Makes the file with these bytes, with the exclusive flag, and flushes it. It is false, and nothing was made, when a file has the name. A file that is not complete is not left behind. */
function createdSync(fs: Moving, path: string, bytes: Uint8Array): boolean {
  let handle: DiskHandleSync;
  try {
    handle = fs.openSync(path, 'wx', FILE_MODE);
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return false;
    throw error;
  }
  try {
    handle.writeFile(bytes);
    handle.sync();
    handle.close();
  } catch (error) {
    attempt(() => handle.close());
    attempt(() => fs.unlinkSync(path));
    throw error;
  }
  return true;
}

/**
 * Gives a file that was put aside its name back, when no file has the name by now: a link fails when one has, and writes over nothing. The name that it was put aside under goes only after the link was made.
 * Says whether it was given back: a file that could not be stays where it is, whole.
 */
function givenBack(fs: Moving, aside: string, path: string): boolean {
  try {
    fs.linkSync(aside, path);
  } catch {
    return false;
  }
  attempt(() => fs.unlinkSync(aside));
  return true;
}

function codeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    if (typeof code === 'string') return code;
  }
  return '';
}

/** The time as a part of a name: UTC, with no colon, which Windows does not allow in a name, and no dot: `2026-12-20T15-24-27-123Z`. */
function stampOf(at: number): string {
  return new Date(at).toISOString().replace(/[:.]/g, '-');
}

const realFs: DiskFs = {
  readFileSync: (path) => readFileSync(path),
  readdirSync: (path) => readdirSync(path),
  unlinkSync: (path) => unlinkSync(path),
  mkdir: (path, options) => mkdir(path, options),
  open: (path, flags, mode) => open(path, flags, mode),
  rename: (from, to) => rename(from, to),
  unlink: (path) => unlink(path),
  syncFolder: async (path) => {
    const folder = await open(path, 'r');
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
  },
  syncFile: async (path) => {
    const file = await open(path, 'r+');
    try {
      await file.sync();
    } finally {
      await file.close();
    }
  },
  openSync: (path, flags, mode) => {
    const fd = openFile(path, flags, mode);
    return {
      writeFile: (data) => writeFileSync(fd, data),
      sync: () => fsyncSync(fd),
      close: () => closeSync(fd),
    };
  },
  renameSync: (from, to) => renameSync(from, to),
  linkSync: (existing, path) => linkSync(existing, path),
};

/** Holds the process for this many milliseconds: for the tries that a synchronous look makes while a program has the file open. The wait does not spin. */
export function pauseSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Does `operation`, and does it again while Windows says that a program has the file open, with the waits that grow; any other failure is the end. */
export async function whileBusy<T>(
  operation: () => Promise<T>,
  sleep: (ms: number) => Promise<void>,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const wait = RETRY_DELAYS_MS[attempt];
      // A move that was made is not made again, whatever its folder said.
      const again = !(error instanceof MovedButNotFlushed) && RETRYABLE.has(codeOf(error));
      if (wait === undefined || !again) throw error;
      await sleep(wait);
    }
  }
}

/**
 * Flushes the name of a file that was put in place, as far as Node alone can: the folder is flushed, so that the name is kept; Windows cannot open a folder, and there the file is flushed, which
 * makes the volume write its log up to the rename and is no promise that the rename itself is on the disk.
 */
export async function flushName(
  path: string,
  platform: NodeJS.Platform,
  sleep: (ms: number) => Promise<void>,
  fs: Pick<DiskFs, 'syncFile' | 'syncFolder'> = realFs,
): Promise<void> {
  if (platform === 'win32') {
    await whileBusy(() => fs.syncFile(path), sleep);
  } else {
    await fs.syncFolder(dirname(path));
  }
}

/**
 * The files of the workflows in a folder of the user-data folder. A write is made so that a reader sees the old file or the new one and never a part: the bytes go to a temporary
 * file of the same folder (which is flushed), and that file is renamed over the old one, which is never deleted first. Windows refuses a rename while a program holds either file
 * open (an antivirus, the indexer, a backup), and lets go soon after: the rename is tried again a few times and then given up, with the temporary file removed. When the file is in
 * place it is the name that has to be kept as well as the bytes: the folder is flushed, and on Windows, which cannot open a folder, the file is flushed, which makes the volume write
 * its log up to the rename; a flush that fails is an outcome that is not known.
 *
 * The temporary file of a write that is under way is claimed until the write is over, and the cleanup of what a write that was cut off left behind passes it over: a look at the
 * folder (it is made at looks, and a write that waits for a program that has the old file open can last more than a second) must never delete what a write has staged.
 *
 * A copy of a file (`copyAside`, `<name>.<time>-<n>.bak`) and a file that is put aside (`moveAside`, `<name>.<time>-<n>.old`, by a rename over a name that was taken first) are made with the
 * exclusive flag: the name is not looked at and then used, it is taken or it is not, and a file that has it is never written over (the next number is tried). Neither is ever read as a file
 * of the workflows, and the cleanup of temporary files never removes one.
 */
class DiskWorkflowFiles implements WorkflowFiles {
  private readonly folder: string;
  /** The temporary files of the writes of this process that are not over. */
  private readonly active = new Set<string>();

  constructor(
    dir: string,
    private readonly deps: DiskDeps,
  ) {
    this.folder = resolve(dir);
  }

  read(name: WorkflowFileName): Uint8Array | null {
    try {
      return this.deps.fs.readFileSync(join(this.folder, name));
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return null;
      throw error;
    }
  }

  async write(name: WorkflowFileName, data: Uint8Array, mayReplace?: () => boolean): Promise<void> {
    const temp = join(
      this.folder,
      `${name}.${Buffer.from(this.deps.random(6)).toString('hex')}.tmp`,
    );
    // Claimed before the file is made, and let go of only when the write is over: there is no moment at which the file is there and not claimed.
    this.active.add(temp);
    try {
      await this.put(name, temp, data, mayReplace);
    } finally {
      this.active.delete(temp);
    }
  }

  /**
   * Puts the file aside by moving it, and removes nothing by the name that it had. A file that is compared with a copy and then removed by its name is removed by what the name is when it is removed, and a
   * file that was put in place between the two was lost, with no copy of it. The name that the file is to have is taken first, with the exclusive flag (an empty file, and the next number is tried when a file
   * has the name, so that nothing is written over), and the file is renamed over that: one step, which moves the file that has the name at that moment, whole, and either name holds it at every moment.
   * `isThis` is asked about the bytes of the file that was moved, and of no other: when it says no (a file came in the place of the one that was meant after that one was looked at), the file is given its
   * name back by a link, which fails when a file has the name by then and writes over nothing, and the name that it was put aside under is removed only after the link was made. A file that could not be given
   * back stays where it was put aside, whole. It fails with a `WorkflowWriteError` of the kind `refused` either way. A file that is gone by the time that it is moved is no failure. When it fails before the file
   * was moved, the name that was taken is removed: the file is as it was, and nothing is put aside.
   */
  moveAside(name: WorkflowFileName, isThis?: (bytes: Uint8Array) => boolean): void {
    if (this.read(name) === null) return;
    const { fs } = this.deps;
    if (!canMove(fs)) throw new Error('a file cannot be put aside with this file system');
    const path = join(this.folder, name);
    const stamp = stampOf(this.deps.now());
    for (let n = 1; n <= NAME_TRIES; n += 1) {
      const aside = join(this.folder, `${name}.${stamp}-${n}.old`);
      if (!createdSync(fs, aside, new Uint8Array())) continue;
      this.moved(fs, name, path, aside, isThis);
      return;
    }
    throw new Error(`no name was free to put ${name} aside`);
  }

  /** The file is moved over the name that was taken, and then asked about. */
  private moved(
    fs: Moving,
    name: WorkflowFileName,
    path: string,
    aside: string,
    isThis: ((bytes: Uint8Array) => boolean) | undefined,
  ): void {
    try {
      fs.renameSync(path, aside);
    } catch (error) {
      // Nothing was moved: the name that was taken is an empty file of this call, and goes. A file that is gone is as good as put aside.
      attempt(() => fs.unlinkSync(aside));
      if (codeOf(error) === 'ENOENT') return;
      throw error;
    }
    if (isThis === undefined) return;
    let meant: boolean;
    try {
      meant = isThis(fs.readFileSync(aside));
    } catch (error) {
      givenBack(fs, aside, path);
      throw error;
    }
    if (meant) return;
    const back = givenBack(fs, aside, path);
    throw new WorkflowWriteError(
      'refused',
      `${name} is not the file that was to be put aside${back ? '' : ', and it is kept under another name'}`,
    );
  }

  async copyAside(name: WorkflowFileName): Promise<void> {
    const bytes = this.read(name);
    if (bytes === null) return;
    // To the second: the number after it tells two copies of the same second apart.
    const second = stampOf(this.deps.now()).replace(/-\d{3}Z$/, 'Z');
    for (let n = 1; n <= NAME_TRIES; n += 1) {
      const copy = join(this.folder, `${name}.${second}-${n}.bak`);
      try {
        await this.stage(copy, bytes);
      } catch (error) {
        // `wx` does not write over a file: a name that is taken, also one that was taken since the last try, is passed over.
        if (codeOf(error) === 'EEXIST') continue;
        throw error;
      }
      await flushName(copy, this.deps.platform, this.deps.sleep, this.deps.fs);
      return;
    }
    throw new Error(`no name was free for a copy of ${name}`);
  }

  removeStale(): void {
    let names: string[];
    try {
      names = this.deps.fs.readdirSync(this.folder);
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return;
      throw error;
    }
    let failure: { error: unknown } | null = null;
    for (const name of names.filter((one) => STALE.test(one))) {
      const path = join(this.folder, name);
      if (this.active.has(path)) continue;
      try {
        this.deps.fs.unlinkSync(path);
      } catch (error) {
        if (codeOf(error) !== 'ENOENT') failure ??= { error };
      }
    }
    if (failure !== null) throw failure.error;
  }

  private async put(
    name: WorkflowFileName,
    temp: string,
    data: Uint8Array,
    mayReplace?: () => boolean,
  ): Promise<void> {
    const target = join(this.folder, name);
    let move: DurableMove | undefined;
    try {
      await this.deps.fs.mkdir(this.folder, { recursive: true, mode: FOLDER_MODE });
      await this.stage(temp, data);
      move = await this.durable();
      await this.replace(temp, target, move, mayReplace);
    } catch (error) {
      if (error instanceof NotReplaced) {
        throw new WorkflowWriteError('refused', `${name} was not put in place: it was refused`);
      }
      // The move was made and its folder could not be flushed: the file is in place, and it is not known that it is kept.
      if (error instanceof MovedButNotFlushed) {
        throw new WorkflowWriteError(
          'unknown-outcome',
          `${name} was put in place, and it is not known that it is kept (${codeOf(error) || 'no code'})`,
        );
      }
      throw new WorkflowWriteError(
        'io',
        `${name} could not be written (${codeOf(error) || 'no code'})`,
      );
    }
    try {
      // A move that is on the disk when it returns leaves nothing to flush. Otherwise the name of the file is kept by a flush too (see `flushName`); what could not be flushed is not known to be kept.
      if (move !== undefined) return;
      await flushName(target, this.deps.platform, this.deps.sleep, this.deps.fs);
    } catch (error) {
      throw new WorkflowWriteError(
        'unknown-outcome',
        `${name} was put in place, and it is not known that it is kept (${codeOf(error) || 'no code'})`,
      );
    }
  }

  /** The move of the platform that is on the disk when it returns, when there is one: what fails to give it is as good as what gives none. */
  private async durable(): Promise<DurableMove | undefined> {
    try {
      return await this.deps.durableMove?.();
    } catch {
      return undefined;
    }
  }

  /** Writes the bytes to a new file and flushes it. A file that is not complete is not left behind. */
  private async stage(temp: string, data: Uint8Array): Promise<void> {
    const { fs } = this.deps;
    const handle = await fs.open(temp, 'wx', FILE_MODE);
    try {
      await handle.writeFile(data);
      await handle.sync();
      await handle.close();
    } catch (error) {
      await handle.close().catch(noop);
      await fs.unlink(temp).catch(noop);
      throw error;
    }
  }

  /**
   * Puts the file in place over the old one, by the move that is on the disk when it returns when there is one and by the rename when there is not, trying again while Windows says that a program has it
   * open. The one who writes is asked right before each try, the first included: a private session can begin during the waits (they come to 1.26 s), and nothing is put in place after it. A no ends the
   * write, and the temporary file goes with it.
   */
  private async replace(
    temp: string,
    target: string,
    move: DurableMove | undefined,
    mayReplace?: () => boolean,
  ): Promise<void> {
    const { fs, sleep } = this.deps;
    try {
      await whileBusy(() => {
        if (mayReplace?.() === false) throw new NotReplaced();
        if (move === undefined) return fs.rename(temp, target);
        move(temp, target);
        return Promise.resolve();
      }, sleep);
    } catch (error) {
      await fs.unlink(temp).catch(noop);
      throw error;
    }
  }
}

/**
 * The files of the workflows in the folder `dir`. `deps` is for tests; the real ones are the defaults, and the move that is on the disk when it returns (Windows' `MoveFileExW` with write-through,
 * `createDurableMove`) is one of them: without it an acknowledged write could be undone by a power loss soon after (c-cor 083709 F2). The move works on the real file system, so it is a default only
 * for the real one: a file system that a test gives is not moved in by a call that does not know of it, and a test that wants a move gives its own.
 */
export function createDiskWorkflowFiles(dir: string, deps: Partial<DiskDeps> = {}): WorkflowFiles {
  const durableMove = deps.fs === undefined ? createDurableMove() : undefined;
  return new DiskWorkflowFiles(dir, {
    fs: realFs,
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    random: (bytes) => randomBytes(bytes),
    now: () => Date.now(),
    platform: process.platform,
    ...(durableMove === undefined ? {} : { durableMove }),
    ...deps,
  });
}

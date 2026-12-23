import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createDurableMove, MovedButNotFlushed } from '../system/win32Move';
import { MemoryWriteError, type MemoryFileName, type MemoryFiles } from './ports';

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** Windows holds a file while an antivirus or the indexer reads it and lets go within a moment: the waits grow, to 1.26 s in all. */
const RETRY_DELAYS_MS = [20, 40, 80, 160, 320, 320, 320] as const;
const FOLDER_MODE = 0o700;
const FILE_MODE = 0o600;
/** The temporary files that this module makes, and no other file: it deletes nothing that is not its own. */
const STALE = /^memory\.(?:key|bin)\.[0-9a-f]{12}\.tmp$/;

/** A file that is open for writing: as much of `FileHandle` as is used. */
export interface DiskHandle {
  writeFile(data: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** The file system as these files use it. It is given in, so that what Windows does (and what it refuses) can be made in a test. */
export interface DiskFs {
  readFileSync(path: string): Uint8Array;
  readdirSync(path: string): string[];
  renameSync(from: string, to: string): void;
  unlinkSync(path: string): void;
  mkdir(path: string, options: { recursive: true; mode: number }): Promise<unknown>;
  open(path: string, flags: 'wx', mode: number): Promise<DiskHandle>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  /** Flushes a folder, so that what was put in place in it is kept when the power goes. */
  syncFolder(path: string): Promise<void>;
  /**
   * Flushes a file that was put in place. Where a folder cannot be opened to be flushed (Windows) this is what is left to flush a rename with, and it is the best that Node alone can do: it puts the data of
   * the file, and what Windows keeps of the file itself, on the disk, and it is not a promise that the entry of the folder that records the rename is there, so that a power loss soon after may still bring back
   * the file that was there before. The move that is on the disk when it returns (`DiskDeps.durableMove`) is what promises that.
   */
  syncFile(path: string): Promise<void>;
}

/**
 * Puts the file `from` in place over the file `to`, and returns when that is on the disk: the move is the flush, and nothing is flushed after it (Windows: `MoveFileExW` with `MOVEFILE_WRITE_THROUGH`, and then the
 * folder is flushed, see `createDurableMove`). It throws an error that carries a `code`, and the codes that a rename is tried again for are tried again for it too; a `MovedButNotFlushed` is the exception: the
 * file is in place already, and it is not known that the move is on the disk.
 */
export type MoveThrough = (from: string, to: string) => void;

export interface DiskDeps {
  fs: DiskFs;
  /** What the tries of the rename, or of the move, wait with. */
  sleep: (ms: number) => Promise<void>;
  /** Bytes for the names of the temporary files. */
  random: (bytes: number) => Uint8Array;
  now: () => number;
  platform: NodeJS.Platform;
  /**
   * What gives the move of the platform that is on the disk when it returns (`MoveThrough`), asked when a file comes to be put in place and not before: loading what it needs (on Windows, a native module) is
   * not done for a user who never writes. It gives nothing where there is no such move, and what fails to give it is as good as what gives none. A file is put in place by the move that it gives and not by
   * `fs.rename`, with the same tries and the same question to the one who writes, and nothing is flushed after it. Without one the file is renamed and then flushed, as far as Node alone can do it.
   */
  durableMove?: () => Promise<MoveThrough | undefined>;
}

const noop = (): void => undefined;

/** What `replace` throws when the one who writes says no right before the file would be put in place: it is not a failure of the disk. */
class NotReplaced extends Error {}

function codeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    if (typeof code === 'string') return code;
  }
  return '';
}

const realFs: DiskFs = {
  readFileSync: (path) => readFileSync(path),
  readdirSync: (path) => readdirSync(path),
  renameSync: (from, to) => renameSync(from, to),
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
};

/**
 * The two files of the memory in a folder of the user-data folder. A write is made so that a reader sees the old file or the new one
 * and never a part: the bytes go to a temporary file of the same folder (which is flushed), and that file is put in place over the old
 * one, which is never deleted first. Windows refuses a rename while a program holds either file open (an antivirus, the indexer, a
 * backup), and lets go soon after: the move is tried again a few times and then given up, with the temporary file removed. When the
 * file is in place it is the name that has to be kept as well as the bytes. Where there is a move that is on the disk when it returns
 * (`durableMove`: Windows has one that Node has not) the file is put in place by it and nothing is flushed after it. Otherwise it is
 * renamed and the folder is flushed; Windows cannot open a folder from Node, and there the file is flushed, which is the best that Node
 * alone can do and is not a promise that the rename itself is on the disk. A flush that fails is an outcome that is not known.
 */
class DiskMemoryFiles implements MemoryFiles {
  private readonly folder: string;
  /** The names of the temporary files of the writes that are under way: the clean-up of leftovers does not take them for what a write that was cut off left behind. */
  private readonly writing = new Set<string>();

  constructor(
    dir: string,
    private readonly deps: DiskDeps,
  ) {
    this.folder = resolve(dir);
  }

  read(name: MemoryFileName): Uint8Array | null {
    try {
      return this.deps.fs.readFileSync(join(this.folder, name));
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return null;
      throw error;
    }
  }

  async write(name: MemoryFileName, data: Uint8Array, mayReplace?: () => boolean): Promise<void> {
    const tempName = `${name}.${Buffer.from(this.deps.random(6)).toString('hex')}.tmp`;
    // The name is kept from before the file is made to the end of the write, however it ends: a look at the memory that cleans up (`removeStale`) while the write waits, for a
    // program that has a file open or for the next try of the rename, must not take its file for what a write that was cut off left behind.
    this.writing.add(tempName);
    try {
      await this.putInPlace(name, tempName, data, mayReplace);
    } finally {
      this.writing.delete(tempName);
    }
  }

  /** Writes the bytes to the temporary file, puts it in place over the file `name`, and keeps what was put in place. */
  private async putInPlace(
    name: MemoryFileName,
    tempName: string,
    data: Uint8Array,
    mayReplace?: () => boolean,
  ): Promise<void> {
    const temp = join(this.folder, tempName);
    const target = join(this.folder, name);
    let move: MoveThrough | undefined;
    try {
      await this.deps.fs.mkdir(this.folder, { recursive: true, mode: FOLDER_MODE });
      await this.stage(temp, data);
      move = await this.durable();
      await this.replace(temp, target, move, mayReplace);
    } catch (error) {
      if (error instanceof NotReplaced) {
        throw new MemoryWriteError('refused', `${name} was not put in place: it was refused`);
      }
      // The move was made and its folder could not be flushed: the file is in place, and it is not known that it is kept.
      if (error instanceof MovedButNotFlushed) {
        throw new MemoryWriteError(
          'unknown-outcome',
          `${name} was put in place, and it is not known that it is kept (${codeOf(error) || 'no code'})`,
        );
      }
      throw new MemoryWriteError(
        'io',
        `${name} could not be written (${codeOf(error) || 'no code'})`,
      );
    }
    try {
      // A move that is on the disk when it returns leaves nothing to flush. Otherwise a folder is flushed so that the name of the file is kept; Windows cannot open one from Node, and
      // there the file is flushed, which is the most that Node alone can do and does not promise that the rename itself is on the disk. Either way, what could not be flushed is not
      // known to be kept.
      if (move !== undefined) return;
      if (this.deps.platform === 'win32') {
        await this.whileBusy(() => this.deps.fs.syncFile(target));
      } else {
        await this.deps.fs.syncFolder(this.folder);
      }
    } catch (error) {
      throw new MemoryWriteError(
        'unknown-outcome',
        `${name} was put in place, and it is not known that it is kept (${codeOf(error) || 'no code'})`,
      );
    }
  }

  /** The move of the platform that is on the disk when it returns, when there is one: what fails to give it is as good as what gives none. */
  private async durable(): Promise<MoveThrough | undefined> {
    try {
      return await this.deps.durableMove?.();
    } catch {
      return undefined;
    }
  }

  moveAside(): void {
    const stamp = new Date(this.deps.now()).toISOString().replace(/[:.]/g, '-');
    try {
      this.deps.fs.renameSync(this.folder, `${this.folder}.${stamp}.old`);
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error;
    }
  }

  /**
   * Removes the temporary files that a write that was cut off left behind (by another process, or by an earlier run), and not the ones of the writes that are under way here:
   * the look at the memory that cleans up can come while a write waits for a program that has a file open. A file that cannot be removed does not keep the others from being
   * tried, and the first failure is thrown after them, so that it is tried again at the next look.
   */
  removeStale(): void {
    let names: string[];
    try {
      names = this.deps.fs.readdirSync(this.folder);
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return;
      throw error;
    }
    let failure: { error: unknown } | null = null;
    for (const name of names.filter((one) => STALE.test(one) && !this.writing.has(one))) {
      try {
        this.deps.fs.unlinkSync(join(this.folder, name));
      } catch (error) {
        if (codeOf(error) !== 'ENOENT') failure ??= { error };
      }
    }
    if (failure !== null) throw failure.error;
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

  /** Does `operation`, and does it again while Windows says that a program has the file open, with the waits that grow; any other failure is the end. */
  private async whileBusy<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        const wait = RETRY_DELAYS_MS[attempt];
        // A move that was made is not made again, whatever its folder said.
        const again = !(error instanceof MovedButNotFlushed) && RETRYABLE.has(codeOf(error));
        if (wait === undefined || !again) throw error;
        await this.deps.sleep(wait);
      }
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
    move: MoveThrough | undefined,
    mayReplace?: () => boolean,
  ): Promise<void> {
    const { fs } = this.deps;
    try {
      await this.whileBusy(() => {
        if (mayReplace?.() === false) throw new NotReplaced();
        if (move === undefined) return fs.rename(temp, target);
        move(temp, target);
        return Promise.resolve();
      });
    } catch (error) {
      await fs.unlink(temp).catch(noop);
      throw error;
    }
  }
}

/**
 * The files of the memory in the folder `dir`. `deps` is for tests; the real ones are the defaults, and the move that is on the disk when it returns (Windows' `MoveFileExW` with write-through, `createDurableMove`) is one of them: without it
 * an acknowledged write, or forget, could be undone by a power loss soon after (c-sec 082655 F3, c-wire 094311 F2, c-cor 083709 F2). The move works on the real file system, so it is a default only for the real one: a file system
 * that a test gives is not moved in by a call that does not know of it, and a test that wants a move gives its own.
 */
export function createDiskMemoryFiles(dir: string, deps: Partial<DiskDeps> = {}): MemoryFiles {
  const durableMove = deps.fs === undefined ? createDurableMove() : undefined;
  return new DiskMemoryFiles(dir, {
    fs: realFs,
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    random: (bytes) => randomBytes(bytes),
    now: () => Date.now(),
    platform: process.platform,
    ...(durableMove === undefined ? {} : { durableMove }),
    ...deps,
  });
}

import { randomBytes } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleepFor } from 'node:timers/promises';
import type { SealedFiles, SealedName } from '../hive/tools/clipboard/sealed';

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** Windows holds a file while an antivirus or the indexer reads it and lets go within a moment: the waits grow, to 1.26 s in all. */
const RETRY_DELAYS_MS = [20, 40, 80, 160, 320, 320, 320] as const;
const FOLDER_MODE = 0o700;
const FILE_MODE = 0o600;
/** The temporary files that this module makes, and no other file: it deletes nothing that is not its own. */
const LEFTOVER = /^clipboard\.(?:key|bin)\.[0-9a-f]{12}\.tmp$/;

/** A file that is open for writing: as much of `FileHandle` as is used. */
export interface SealedHandle {
  writeFile(data: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** The file system as these files use it. It is given in, so that what Windows does (and what it refuses) can be made in a test. */
export interface SealedFs {
  readFile(path: string): Promise<Uint8Array>;
  readdir(path: string): Promise<string[]>;
  mkdir(path: string, options: { recursive: true; mode: number }): Promise<unknown>;
  open(path: string, flags: 'wx', mode: number): Promise<SealedHandle>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

const realFs: SealedFs = {
  readFile: (path) => readFile(path),
  readdir: (path) => readdir(path),
  mkdir: (path, options) => mkdir(path, options),
  open: (path, flags, mode) => open(path, flags, mode),
  rename: (from, to) => rename(from, to),
  unlink: (path) => unlink(path),
};

export interface DiskSealedFilesOptions {
  /** The folder of the two files. It is made when the first file is written. */
  folder: string;
  fs?: SealedFs;
  /** What the tries of a rename or a removal wait with. */
  sleep?: (ms: number) => Promise<void>;
  /** Bytes for the names of the temporary files. */
  random?: (bytes: number) => Uint8Array;
}

function codeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    if (typeof code === 'string') return code;
  }
  return '';
}

/**
 * The two files of the clipboard history in a folder of the user-data folder. A write is made so that a reader sees the old file or the new one and never a part: the bytes go to a
 * temporary file of the same folder (which is flushed), and that file is put in place over the old one, which is never deleted first. Windows refuses a rename or a removal while a
 * program holds the file open (an antivirus, the indexer, a backup) and lets go soon after: it is tried again a few times and then given up, with the temporary file removed.
 */
export function createDiskSealedFiles(options: DiskSealedFilesOptions): SealedFiles {
  const fs = options.fs ?? realFs;
  const sleep = options.sleep ?? ((ms: number) => sleepFor(ms, undefined, { ref: false }));
  const random = options.random ?? randomBytes;
  const { folder } = options;

  /** Does `operation`, and does it again after a wait when a program holds the file; throws what the last try threw. */
  async function retrying(operation: () => Promise<void>): Promise<void> {
    for (let tries = 0; ; tries += 1) {
      try {
        await operation();
        return;
      } catch (error) {
        const wait = RETRY_DELAYS_MS[tries];
        if (!RETRYABLE.has(codeOf(error)) || wait === undefined) throw error;
        await sleep(wait);
      }
    }
  }

  /** Removes a file: true when it is gone, and false when it is still there after the tries. */
  async function removeFile(path: string): Promise<boolean> {
    try {
      await retrying(() => fs.unlink(path));
      return true;
    } catch (error) {
      return codeOf(error) === 'ENOENT';
    }
  }

  return {
    async read(name: SealedName) {
      try {
        return await fs.readFile(join(folder, name));
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return null;
        throw error;
      }
    },

    async write(name: SealedName, data: Uint8Array) {
      await fs.mkdir(folder, { recursive: true, mode: FOLDER_MODE });
      const temporary = join(folder, `${name}.${Buffer.from(random(6)).toString('hex')}.tmp`);
      const handle = await fs.open(temporary, 'wx', FILE_MODE);
      try {
        try {
          await handle.writeFile(data);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await retrying(() => fs.rename(temporary, join(folder, name)));
      } catch (error) {
        await removeFile(temporary);
        throw error;
      }
    },

    remove: (name: SealedName) => removeFile(join(folder, name)),

    async removeLeftovers() {
      let names: string[];
      try {
        names = await fs.readdir(folder);
      } catch (error) {
        return codeOf(error) === 'ENOENT';
      }
      let none = true;
      for (const name of names.filter((entry) => LEFTOVER.test(entry))) {
        if (!(await removeFile(join(folder, name)))) none = false;
      }
      return none;
    },
  };
}

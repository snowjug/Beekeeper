import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { access, lstat, mkdir, open, readdir, rm, type FileHandle } from 'node:fs/promises';
import { createLazyDrivePort, type DriveKind } from './drives';

export interface DirEntry {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
}

/** What a path is, without following it: a link is a symbolic link or a junction. */
export type PathKind = 'file' | 'folder' | 'link' | 'other';

/** What a file holds, as short text: the same bytes always give the same text, and other bytes another. */
export function fingerprintOf(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** What `fingerprint` says of what it does not read: neither is the text of any file. */
export const NOT_A_FILE = 'not-a-file';
export const TOO_LARGE_TO_READ = 'too-large-to-read';

/** The few filesystem operations the system layer needs, so tests can run on an in-memory fake. */
export interface SystemFs {
  /**
   * What a path is, as `lstat` tells it: nothing is followed, so a link is a link and where it leads is not touched.
   * Null when nothing is there, or when it cannot be told.
   */
  kind(path: string): Promise<PathKind | null>;
  /**
   * What the drive of a root ("C:\") is, as Windows says it without reading anything from the drive: a drive that is a
   * share, or the mapping of one, is remote, and reaching what is on it makes Windows contact that server.
   */
  driveKind(root: string): Promise<DriveKind>;
  readdir(path: string): Promise<DirEntry[]>;
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  /**
   * Fails with EEXIST when the file already exists, and then touches nothing. A write that fails in any other way takes
   * away what it made, but only while what is there is still the beginning of what it was writing (the half that it
   * left): a file that somebody put in its place meanwhile is not taken. When it cannot take the half away (it is held),
   * the half stays, and a caller that wants it gone looks at it with `fingerprintPartOf` and takes it away with
   * `removeWhileHolding`.
   */
  writeNewFile(path: string, data: Uint8Array): Promise<void>;
  /** Takes a file away again; a file that is not there is no failure. */
  remove(path: string): Promise<void>;
  /**
   * Takes a file away only while it holds what `held` says it held when it was written (see `fingerprintOf`). It is looked
   * at before the first try and again after each wait before the next, so that a file that was changed, or put in the place
   * of it, while a deletion that Windows refused was waited out is not taken. 'gone': there was no file; 'changed': there
   * is another (or not a file at all), and it is left as it is. A file that stays held fails as `remove` does. Between the
   * last look and the deletion itself no deletion can be made to wait for the content of a file, so that moment remains.
   */
  removeWhileHolding(path: string, held: string): Promise<'removed' | 'gone' | 'changed'>;
  /**
   * What the file holds (see `fingerprintOf`), for telling whether it is still what was written there: null when nothing is
   * there; for a link, a folder, or a file too long to be worth reading, text that is none of a file's. A file that cannot
   * be opened is a failure.
   */
  fingerprint(path: string): Promise<string | null>;
  /**
   * What the file holds (see `fingerprintOf`), but only when that is the beginning of `whole`: all of it, a part of it or
   * nothing yet, which is what a write of `whole` that failed leaves. Null when nothing is there, and when what is there
   * is not that (another file, longer than `whole`, a link, a folder): it is not what was written, and nobody may take it
   * away for that. A file that cannot be opened is a failure.
   */
  fingerprintPartOf(path: string, whole: Uint8Array): Promise<string | null>;
}

const drives = createLazyDrivePort();

/**
 * A file that another program holds open without letting it be deleted (an antivirus scanner, a synchronisation client)
 * is usually free a moment later: Windows then refuses the deletion with EBUSY or EPERM, which are tried again, each
 * time a little later, for about a second.
 */
const REMOVE_RETRIES = 4;
const REMOVE_FIRST_WAIT_MS = 100;
const REMOVE_RETRIED_CODES: ReadonlySet<string> = new Set(['EBUSY', 'EPERM']);

/** What the real thing needs that a test replaces: the deletion, and the wait between two tries of it. */
export interface NodeFsDeps {
  rm?: (path: string, options: { force: true }) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  /** A file longer than this is not read for its fingerprint. Default 64 MiB: a picture is a few. */
  fingerprintLimit?: number;
  /** Makes the file for `writeNewFile`: the real one is `open(path, 'wx')`. */
  open?: (path: string, flags: 'wx') => Promise<FileHandle>;
}

const FINGERPRINT_LIMIT_BYTES = 64 * 1024 * 1024;

/** Whether `held` is the beginning of `whole`: all of it, a part of it, or nothing (a longer file is never equal to the part). */
function beginsWith(whole: Uint8Array, held: Uint8Array): boolean {
  return Buffer.compare(held, whole.subarray(0, held.length)) === 0;
}

/**
 * Tries again, each time a little later (100, 200, 300 and 400 ms), when Windows refuses with EBUSY or EPERM what the task
 * does (a deletion, or the look at a file that is held). Node's own `maxRetries` of `rm` is ignored unless the deletion is
 * recursive, which a file is not to be. The task is run again from its start, so that whatever it looks at is looked at
 * again after the wait.
 */
async function retrying<T>(
  task: () => Promise<T>,
  sleep: NonNullable<NodeFsDeps['sleep']>,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= REMOVE_RETRIES || code === undefined || !REMOVE_RETRIED_CODES.has(code)) {
        throw error;
      }
      await sleep(REMOVE_FIRST_WAIT_MS * (attempt + 1));
    }
  }
}

/** What a look at a file found: nothing, something that is not a file, a file too long to be read, or what it holds. */
type Sight =
  | { kind: 'gone' }
  | { kind: 'not-a-file' }
  | { kind: 'too-large' }
  | { kind: 'bytes'; bytes: Buffer };

async function look(path: string, limit: number): Promise<Sight> {
  let info: Stats;
  try {
    info = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'gone' };
    throw error;
  }
  // A link (or a junction) is not the file that it leads to, and a folder is no file: neither is read.
  if (!info.isFile()) return { kind: 'not-a-file' };
  const handle = await open(path, 'r');
  try {
    // The size is asked of the file that is open, so that it is the one that is read.
    if ((await handle.stat()).size > limit) return { kind: 'too-large' };
    return { kind: 'bytes', bytes: await handle.readFile() };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export function createNodeFs(deps: NodeFsDeps = {}): SystemFs {
  const rmFile = deps.rm ?? ((path, options) => rm(path, options));
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const removeFileAt = (path: string): Promise<void> =>
    retrying(() => rmFile(path, { force: true }), sleep);
  const fingerprintLimit = deps.fingerprintLimit ?? FINGERPRINT_LIMIT_BYTES;
  const openNew = deps.open ?? ((path: string, flags: 'wx') => open(path, flags));
  /**
   * Takes away what a write that failed left, and only while it is the beginning of what the write was writing. Looked at
   * again at each try, after each wait: the half may be gone, or something else put in its place while Windows held the
   * deletion back, and that is not to be taken for what this write made. What is as long as what was to be written is read
   * whatever the limit for a fingerprint is: it is the half of that.
   */
  const removeHalf = (path: string, whole: Uint8Array): Promise<'removed' | 'gone' | 'changed'> =>
    retrying(async () => {
      const sight = await look(path, Math.max(fingerprintLimit, whole.length));
      if (sight.kind === 'gone') return 'gone';
      if (sight.kind !== 'bytes' || !beginsWith(whole, sight.bytes)) return 'changed';
      await rmFile(path, { force: true });
      return 'removed';
    }, sleep);
  return {
    async kind(path) {
      try {
        const info = await lstat(path);
        // Node reports a junction as a symbolic link on Windows, so both are `link`.
        if (info.isSymbolicLink()) return 'link';
        if (info.isDirectory()) return 'folder';
        return info.isFile() ? 'file' : 'other';
      } catch {
        return null;
      }
    },
    driveKind: (root) => drives.kindOf(root),
    async readdir(path) {
      const entries = await readdir(path, { withFileTypes: true });
      return entries.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
        isFile: entry.isFile(),
      }));
    },
    async exists(path) {
      try {
        await access(path);
        return true;
      } catch {
        return false;
      }
    },
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async writeNewFile(path, data) {
      // 'wx' makes the file here, so that it is ours; one that is there is never opened (EEXIST), let alone touched.
      const handle = await openNew(path, 'wx');
      try {
        await handle.writeFile(data);
        await handle.close();
      } catch (error) {
        // What was made for this call goes with it, whether the write or the closing failed: no half file is left. Only
        // while it is the half of this write: a file that somebody put in its place while the deletion waited is theirs.
        await handle.close().catch(() => undefined);
        await removeHalf(path, data).catch(() => undefined);
        throw error;
      }
    },
    async remove(path) {
      await removeFileAt(path);
    },
    removeWhileHolding: (path, held) =>
      retrying(async () => {
        // Looked at again at each try, after each wait: the file may have been changed or replaced while it was waited for.
        const sight = await look(path, fingerprintLimit);
        if (sight.kind === 'gone') return 'gone';
        if (sight.kind !== 'bytes' || fingerprintOf(sight.bytes) !== held) return 'changed';
        await rmFile(path, { force: true });
        return 'removed';
      }, sleep),
    async fingerprint(path) {
      const sight = await look(path, fingerprintLimit);
      switch (sight.kind) {
        case 'gone':
          return null;
        case 'not-a-file':
          return NOT_A_FILE;
        case 'too-large':
          return TOO_LARGE_TO_READ;
        case 'bytes':
          return fingerprintOf(sight.bytes);
      }
    },
    async fingerprintPartOf(path, whole) {
      const sight = await look(path, Math.max(fingerprintLimit, whole.length));
      return sight.kind === 'bytes' && beginsWith(whole, sight.bytes)
        ? fingerprintOf(sight.bytes)
        : null;
    },
  };
}

export const nodeFs: SystemFs = createNodeFs();

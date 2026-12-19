import { access, lstat, mkdir, open, readdir, rm } from 'node:fs/promises';
import { createLazyDrivePort, type DriveKind } from './drives';

export interface DirEntry {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
}

/** What a path is, without following it: a link is a symbolic link or a junction. */
export type PathKind = 'file' | 'folder' | 'link' | 'other';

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
   * Fails with EEXIST when the file already exists, and then touches nothing. A write that fails in any other way leaves
   * nothing of it behind in the real thing; a caller that cannot be sure of that takes the file away itself (`remove`).
   */
  writeNewFile(path: string, data: Uint8Array): Promise<void>;
  /** Takes a file away again; a file that is not there is no failure. */
  remove(path: string): Promise<void>;
}

const drives = createLazyDrivePort();

/**
 * A file that another program holds open without letting it be deleted (an antivirus scanner, a synchronisation client)
 * is usually free a moment later: Windows then refuses the deletion with EBUSY or EPERM, which are tried again, each
 * time a little later, for about a second.
 */
const REMOVE_RETRIES = { maxRetries: 4, retryDelay: 100 } as const;

export const nodeFs: SystemFs = {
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
    const handle = await open(path, 'wx');
    try {
      await handle.writeFile(data);
      await handle.close();
    } catch (error) {
      // What was made for this call goes with it, whether the write or the closing failed: no half file is left.
      await handle.close().catch(() => undefined);
      await rm(path, { force: true, ...REMOVE_RETRIES }).catch(() => undefined);
      throw error;
    }
  },
  async remove(path) {
    await rm(path, { force: true, ...REMOVE_RETRIES });
  },
};

/**
 * The files of a folder of the doctor: kept as the memory's are, except that what cannot be opened is removed and never put aside. A copy that is kept would outlive what is promised of these folders (a
 * history of the figures that is deleted when it is turned off, times of notices that are emptied, what the user forgets), and nothing of it could be read (c-docs 143413 F1).
 */
import { rmSync, statSync, writeFileSync } from 'node:fs';
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import { createDiskMemoryFiles } from '../memory/diskFiles';
import type { MemoryFiles } from '../memory/ports';

export function createDoctorFiles(dir: string): MemoryFiles {
  const files = createDiskMemoryFiles(dir);
  return {
    read: (name) => files.read(name),
    write: (name, data, mayReplace) => files.write(name, data, mayReplace),
    removeStale: () => files.removeStale(),
    moveAside: () => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }),
  };
}

/** Whether a file is there. Windows says EBUSY or EPERM of a file that is there and held: only a file that is not found is not there (c-win 175519 F3). */
export function isThere(path: string, stat: (path: string) => unknown = statSync): boolean {
  try {
    stat(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
}

/** Says, across a restart too, that a folder was to be removed and may still be there: an empty file beside it. */
export interface RemovalMarker {
  exists(): boolean;
  /** False when the mark could not be made. */
  set(): boolean;
  /** False when the mark could not be taken away. */
  clear(): boolean;
}

export function createRemovalMarker(
  dir: string,
  logger: Logger,
  stat: (path: string) => unknown = statSync,
): RemovalMarker {
  const path = `${dir}.delete`;
  const attempt = (change: () => void): boolean => {
    try {
      change();
      return true;
    } catch (error) {
      logger.warn('The mark of a removal could not be changed', failureForLog(error));
      return false;
    }
  };
  return {
    exists: () => isThere(path, stat),
    set: () => attempt(() => writeFileSync(path, '')),
    // Windows holds a new file for a moment while it is read by an antivirus: it is tried again a few times (which `rm` does only with `recursive`).
    clear: () =>
      attempt(() => rmSync(path, { force: true, recursive: true, maxRetries: 3, retryDelay: 100 })),
  };
}

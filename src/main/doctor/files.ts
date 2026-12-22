/**
 * The files of a folder of the doctor: kept as the memory's are, except that what cannot be opened is removed and never put aside. A copy that is kept would outlive what is promised of these folders (a
 * history of the figures that is deleted when it is turned off, times of notices that are emptied, what the user forgets), and nothing of it could be read (c-docs 143413 F1).
 */
import { rmSync } from 'node:fs';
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

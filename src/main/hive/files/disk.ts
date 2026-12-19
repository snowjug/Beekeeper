import { readdir, realpath, stat } from 'node:fs/promises';
import type { DirEntry, FileSystemPort } from './port';

/** What Windows says of a file that Node does not: handed in, since the native call is no part of the logic of tasks. */
export interface DiskAttributes {
  /** True when Windows keeps the path out of sight, and when that cannot be told. */
  isHidden(path: string): Promise<boolean>;
}

/** The disk, as the file port asks for it: links and junctions are `other`, so that they are never followed. */
export function createDiskFileSystem(attributes: DiskAttributes): FileSystemPort {
  return {
    readdir: async (path) => {
      const entries = await readdir(path, { withFileTypes: true });
      return entries.map((entry): DirEntry => {
        if (entry.isSymbolicLink()) return { name: entry.name, kind: 'other' };
        if (entry.isDirectory()) return { name: entry.name, kind: 'directory' };
        return { name: entry.name, kind: entry.isFile() ? 'file' : 'other' };
      });
    },

    stat: async (path) => {
      try {
        const info = await stat(path);
        return { isFile: info.isFile(), sizeBytes: info.size, modifiedAt: info.mtimeMs };
      } catch {
        return null;
      }
    },

    realpath: async (path) => {
      try {
        return await realpath(path);
      } catch {
        return null;
      }
    },

    isHidden: (path) => attributes.isHidden(path),
  };
}

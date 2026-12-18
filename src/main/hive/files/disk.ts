import { readdir, realpath, stat } from 'node:fs/promises';
import type { DirEntry, FileSystemPort } from './port';

/** The disk, as the file port asks for it: links and junctions are `other`, so that they are never followed. */
export const diskFileSystem: FileSystemPort = {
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
};

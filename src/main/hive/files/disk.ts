import { readdir, readlink, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { DirEntry, FileSystemPort } from './port';

/** What Windows says of a file that Node does not: handed in, since the native call is no part of the logic of tasks. */
export interface DiskAttributes {
  /** True when Windows keeps the path out of sight, and when that cannot be told. */
  isHidden(path: string): Promise<boolean>;
}

/**
 * Whether a folder is a link: `readlink` answers for a symbolic link and for a junction, and fails with EINVAL for what is
 * neither. Anything else it fails with (the folder is gone, or refused) leaves it unknown, which is a link: a folder that
 * is not known to be a plain one is never entered.
 */
async function isLink(path: string, read: (path: string) => Promise<unknown>): Promise<boolean> {
  try {
    await read(path);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'EINVAL';
  }
}

/**
 * The disk, as the file port asks for it: links and junctions are `other`, so that they are never followed. A junction is
 * a folder that Windows follows and that Node need not call a link, so each folder is asked of `readLink` too.
 */
export function createDiskFileSystem(
  attributes: DiskAttributes,
  readLink: (path: string) => Promise<unknown> = readlink,
): FileSystemPort {
  return {
    readdir: async (path) => {
      const entries = await readdir(path, { withFileTypes: true });
      return Promise.all(
        entries.map(async (entry): Promise<DirEntry> => {
          if (entry.isSymbolicLink()) return { name: entry.name, kind: 'other' };
          if (entry.isDirectory()) {
            const link = await isLink(join(path, entry.name), readLink);
            return { name: entry.name, kind: link ? 'other' : 'directory' };
          }
          return { name: entry.name, kind: entry.isFile() ? 'file' : 'other' };
        }),
      );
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

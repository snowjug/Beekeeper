import { readdir, readlink, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import type { DirEntry, FileSystemPort } from './port';

/** What Windows says of a file that Node does not: handed in, since the native call is no part of the logic of tasks. */
export interface DiskAttributes {
  /** True when Windows keeps the path out of sight, and when that cannot be told. */
  isHidden(path: string): Promise<boolean>;
}

type ReadLink = (path: string) => Promise<unknown>;

/**
 * Whether a folder is a link: `readlink` answers for a symbolic link and for a junction, and fails with EINVAL for what is
 * neither. Anything else it fails with (the folder is gone, or refused) leaves it unknown, which is a link: a folder that
 * is not known to be a plain one is never entered.
 */
async function isLink(path: string, read: ReadLink): Promise<boolean> {
  try {
    await read(path);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'EINVAL';
  }
}

const MAX_LINK_HOPS = 40;
const NOT_KNOWN = Symbol('not known');

/** A path on another PC: a share (`\\server\share`), also written in the long form (`\\?\UNC\...`, `\??\UNC\...`). */
function isNetworkPath(path: string): boolean {
  const written = path.replaceAll('/', '\\');
  // The long form of a path on a drive of this PC.
  if (/^\\\\[?.]\\[a-z]:/i.test(written)) return false;
  return written.startsWith('\\\\') || /^\\\?\?\\UNC\\/i.test(written);
}

/** Where a link leads, null for what is no link (or is not there), and not known when that cannot be told. */
async function linkTarget(path: string, read: ReadLink): Promise<string | null | typeof NOT_KNOWN> {
  try {
    const target = await read(path);
    return typeof target === 'string' ? target : NOT_KNOWN;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === 'EINVAL' || code === 'ENOENT' || code === 'ENOTDIR' ? null : NOT_KNOWN;
  }
}

const partsOf = (path: string): string[] => path.split(sep).filter((part) => part !== '');

/**
 * Whether resolving a path could take Windows to another PC. Resolving a link that leads to a share makes Windows contact
 * that server and sign in to it, so every link on the way is read first (which asks only the folder that holds it), and
 * where it leads is followed from what was read, without asking the place it leads to. A link to a share, a link that
 * cannot be read, and links that go round are all taken to lead there. The place where the path starts is not asked: a
 * folder of documents may be a share of the user's own.
 */
async function leadsAway(start: string, read: ReadLink): Promise<boolean> {
  const { root } = parse(start);
  const todo = partsOf(start.slice(root.length));
  let current = root;
  let hops = 0;
  for (let part = todo.shift(); part !== undefined; part = todo.shift()) {
    if (part === '.') continue;
    if (part === '..') {
      current = dirname(current);
      continue;
    }
    const next = join(current, part);
    const target = await linkTarget(next, read);
    if (target === null) {
      current = next;
      continue;
    }
    hops += 1;
    if (target === NOT_KNOWN || hops > MAX_LINK_HOPS || isNetworkPath(target)) return true;
    const absolute = isAbsolute(target) ? target : resolve(current, target);
    const where = parse(absolute);
    current = where.root;
    todo.unshift(...partsOf(absolute.slice(where.root.length)));
  }
  return false;
}

/**
 * The disk, as the file port asks for it: links and junctions are `other`, so that they are never followed. A junction is
 * a folder that Windows follows and that Node need not call a link, so each folder is asked of `readLink` too.
 */
export function createDiskFileSystem(
  attributes: DiskAttributes,
  readLink: ReadLink = readlink,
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
      // Before anything is resolved, where the links on the way lead is read: a link to a share would be signed in to.
      if (await leadsAway(path, readLink)) return null;
      try {
        return await realpath(path);
      } catch {
        return null;
      }
    },

    isHidden: (path) => attributes.isHidden(path),
  };
}

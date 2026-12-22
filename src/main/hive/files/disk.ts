import { readdir, readlink, realpath, stat } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import type { DirEntry, FileSystemPort } from './port';

/** What Windows says of a file that Node does not: handed in, since the native call is no part of the logic of tasks. */
export interface DiskAttributes {
  /** True when Windows keeps the path out of sight, and when that cannot be told. */
  isHidden(path: string): Promise<boolean>;
}

/** What a drive is: one of this PC, one that is a share (or the mapping of one), or one that Windows can say nothing of. */
export type DiskDriveKind = 'local' | 'remote' | 'unknown';

/** What Windows says of a drive, without reading anything from it (`GetDriveTypeW`): handed in for the same reason. */
export interface DiskDrives {
  /** What the drive of a root (`C:\`) is. Never rejects: what cannot be told is unknown. */
  kindOf(root: string): Promise<DiskDriveKind>;
}

/** No drive is known to be one of this PC: a disk that was given nothing that says what a drive is follows no link to a drive. */
const NO_DRIVES: DiskDrives = { kindOf: () => Promise.resolve('unknown') };

type ReadLink = (path: string) => Promise<unknown>;
type ResolvePath = (path: string) => Promise<string>;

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

/** The parts of a Windows path below its root, which may be written with `\`, with `/` or with both. */
const partsOf = (path: string): string[] => path.split(/[\\/]/).filter((part) => part !== '');

/** A link that leads to a drive and not to a folder on it (`C:docs`): it is where the process is on that drive, which is not known here. */
const isDriveRelative = (path: string): boolean => /^[a-z]:(?![\\/])/i.test(path);

/** A path with the prefix that the system gives its own namespace (`\??\C:\docs`), written with `\` or with `/`. */
const NT_PREFIX = /^[\\/]\?\?[\\/]/;
/** What follows that prefix when it names a drive: `C:\docs`, or `C:`, which is the volume of the drive and no folder on it. */
const NT_DRIVE = /^[\\/]\?\?[\\/]([a-z]:(?:[\\/].*)?)$/i;

/**
 * Where a link leads, as a program writes it. The system writes it with the prefix of its own namespace (`\??\C:\docs`), which is
 * the path `C:\docs` once the prefix is taken away, and which would be a folder `??` of the drive that a path starts from if it were
 * read part by part as it stands. A name with that prefix that is no drive (a volume by its identifier, a device) is a place that cannot
 * be told: null.
 */
function asWindowsPath(target: string): string | null {
  if (!NT_PREFIX.test(target)) return target;
  return NT_DRIVE.exec(target)?.[1] ?? null;
}

/** The root of the drive that a path names (`C:\` for `C:\docs`, `\\?\C:\docs` and `\\.\C:\docs`), null for a path that names none. */
function driveRootOf(path: string): string | null {
  const match = /^(?:[\\/]{2}[?.][\\/])?([a-z]:)(?:[\\/]|$)/i.exec(path);
  return match === null ? null : `${match[1] ?? ''}\\`;
}

/** What the check of one path may follow, over every way that it is read: the links, all together, so that the work is bounded. */
interface Budget {
  hops: number;
  /** The paths that were gone through, each as a path of its own (a target read with its `..` applied first): each is gone through once. */
  walked: Set<string>;
}

/**
 * Whether resolving a path could take Windows to another PC. Resolving a link that leads to a share makes Windows contact
 * that server and sign in to it, so every link on the way is read first (which asks only the folder that holds it), and
 * where it leads is followed from what was read, without asking the place it leads to. A link to a share, a link to a drive
 * that is not known to be one of this PC (a drive that is mapped to a share looks like any other drive to a path, and Windows
 * says what a drive is without reading anything from it), a link that cannot be read, and links that go round are all taken
 * to lead there. The place where the path starts is not asked, and nor is its drive: a folder of documents may be a share of
 * the user's own, or be on a drive that is mapped to one.
 *
 * The path is read as Windows reads it, on any PC: written with `/`, with `\` or with both, with a trailing separator, as
 * `//server/share/...` or with the drive, each of its parts is asked about as a part of its own, and so is each part of
 * where a link leads, which the system may write with the prefix of its own namespace (`\??\C:\docs`). A path that is not
 * absolute (one that names a drive and not the folder on it, `C:docs`, is not) is where the process is, which is not known:
 * it leads away.
 */
export async function leadsAway(
  start: string,
  read: ReadLink,
  drives: DiskDrives,
): Promise<boolean> {
  const written = win32.normalize(start);
  if (!win32.isAbsolute(written)) return true;
  return walk(written, read, drives, { hops: 0, walked: new Set([written]) });
}

/**
 * Goes through an absolute path part by part, asking about each. A `..` takes away the part that was gone through before it,
 * and it is applied only then: the folder that it takes away was asked about, which a `win32.normalize` of the path would
 * not have done. That holds for where a link leads as well, which may hold a `..` too, and Windows is not known to apply it in
 * the same way to the path as it stands once the link is replaced by where it leads, and to the path as it was written: a
 * target that holds one is walked both ways, with what follows the link, and each is gone through to the end.
 */
async function walk(
  path: string,
  read: ReadLink,
  drives: DiskDrives,
  budget: Budget,
): Promise<boolean> {
  const { root } = win32.parse(path);
  const todo = partsOf(path.slice(root.length));
  let current = win32.normalize(root);
  for (let part = todo.shift(); part !== undefined; part = todo.shift()) {
    if (part === '.') continue;
    if (part === '..') {
      current = win32.dirname(current);
      continue;
    }
    const next = win32.join(current, part);
    const target = await linkTarget(next, read);
    if (target === null) {
      current = next;
      continue;
    }
    budget.hops += 1;
    if (target === NOT_KNOWN || budget.hops > MAX_LINK_HOPS) return true;
    const where = asWindowsPath(target);
    if (where === null || isNetworkPath(where) || isDriveRelative(where)) return true;
    // What a drive is is asked before anything on it is: reading a link on a drive that is mapped to a share, or resolving a path through
    // it, is what makes Windows contact that server. A drive that is not known to be one of this PC is not followed to.
    const drive = driveRootOf(where);
    if (drive !== null && (await drives.kindOf(drive)) !== 'local') return true;
    const absolute = win32.isAbsolute(where);
    const base = absolute ? win32.parse(where).root : '';
    const parts = partsOf(where.slice(base.length));
    if (parts.includes('..')) {
      // A chain of links that all have a `..` is read two ways at each link, and the two ways meet at the next one with the same path:
      // each path is gone through once, or the work would double with every link and a chain of six would be taken to lead away.
      const applied = win32.resolve(current, where, ...todo);
      if (!budget.walked.has(applied)) {
        budget.walked.add(applied);
        if (await walk(applied, read, drives, budget)) return true;
      }
    }
    if (absolute) current = win32.normalize(base);
    todo.unshift(...parts);
  }
  return false;
}

/**
 * The disk, as the file port asks for it: links and junctions are `other`, so that they are never followed. A junction is
 * a folder that Windows follows and that Node need not call a link, so each folder is asked of `readLink` too. What a drive
 * is comes from `drives`: a path is resolved only when every link on the way leads to a drive that is known to be one of
 * this PC, and a disk that was given none follows no link to a drive.
 */
export function createDiskFileSystem(
  attributes: DiskAttributes,
  readLink: ReadLink = readlink,
  resolvePath: ResolvePath = realpath,
  drives: DiskDrives = NO_DRIVES,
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
      if (await leadsAway(path, readLink, drives)) return null;
      try {
        return await resolvePath(path);
      } catch {
        return null;
      }
    },

    isHidden: (path) => attributes.isHidden(path),
  };
}

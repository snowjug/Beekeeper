/**
 * The disk, as the engine that changes files asks for it: Node's file system where Node can say or do what is asked, and what Windows says or does that Node does not, handed in (the
 * attributes of a file, a move that never replaces, what a drive is). A link or a junction is `other`, and is never followed; what cannot be told is taken the careful way:
 * a thing that is there and cannot be read is `other` and a file of which Windows cannot say whether it is in sight is hidden, so that the engine leaves it alone.
 */
import type { BigIntStats } from 'node:fs';
import { lstat, mkdir, readlink, rmdir } from 'node:fs/promises';
import { win32 } from 'node:path';
import type { DiskDrives } from '../../../files/disk';
import type { FileSystemPort } from '../../../files/port';
import type { FileOpsPort, MoveResult } from './ports';
import type { FileFacts } from './types';

/** What Windows says of a file that Node does not. */
export interface DiskFlags {
  /** Whether it is out of sight and whether all of it is on this PC, or null when that cannot be told. Never rejects. */
  flags(path: string): Promise<{ hidden: boolean; placeholder: boolean } | null>;
}

/** The move that never replaces and never copies. `not-found` is that the old place is gone or a folder on the way is; `held` is that the last word (`proceed`) said no and nothing was done; `stranded` is that the file is left under the name that it waits under. Never rejects. */
export interface DiskMove {
  move(
    from: string,
    to: string,
    proceed?: () => boolean,
  ): Promise<'moved' | 'exists' | 'not-found' | 'busy' | 'held' | 'failed' | 'stranded'>;
}

/** The calls of Node's file system that the engine makes, so that a test can say what they answer. */
export interface NodeFs {
  lstat(path: string, options: { bigint: true }): Promise<BigIntStats>;
  readlink(path: string): Promise<unknown>;
  mkdir(path: string): Promise<unknown>;
  rmdir(path: string): Promise<void>;
}

export interface DiskOpsDeps {
  /** The disk as the file port reads it: the same care about links and drives in listing a folder and in finding where a path really is. */
  fs: Pick<FileSystemPort, 'readdir' | 'realpath'>;
  flags: DiskFlags;
  move: DiskMove;
  drives: DiskDrives;
  /** Default: Node's. */
  node?: Partial<NodeFs>;
}

const absent = (error: unknown): boolean => {
  const { code } = error as NodeJS.ErrnoException;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

/** What is there but cannot be told: it is left alone. */
const UNKNOWN: FileFacts = {
  kind: 'other',
  id: '',
  sizeBytes: 0,
  modifiedAt: 0,
  links: 1,
  hidden: true,
  placeholder: true,
};

/** Whether a folder is a link: `readlink` answers for a symbolic link and for a junction, and fails with EINVAL for neither. Anything else it fails with leaves it unknown, which is a link. */
async function isLink(node: NodeFs, path: string): Promise<boolean> {
  try {
    await node.readlink(path);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'EINVAL';
  }
}

export function createDiskFileOps(deps: DiskOpsDeps): FileOpsPort {
  const node: NodeFs = { lstat, readlink, mkdir, rmdir, ...deps.node };
  const facts = async (path: string): Promise<FileFacts | null> => {
    try {
      // Exact numbers: the index of a file on NTFS does not fit in a number that has no more than 53 bits.
      const info = await node.lstat(path, { bigint: true });
      const id = `${info.dev.toString()}:${info.ino.toString()}`;
      // A file system that gives no index (FAT): the file cannot be told from another, and so it cannot be told again.
      if (info.ino === 0n) return UNKNOWN;
      const common = {
        id,
        sizeBytes: Number(info.size),
        modifiedAt: Number(info.mtimeMs),
        links: Number(info.nlink),
      };
      if (info.isSymbolicLink())
        return { ...common, kind: 'other', hidden: false, placeholder: false };
      if (info.isDirectory()) {
        if (await isLink(node, path))
          return { ...common, kind: 'other', hidden: false, placeholder: false };
        // What Windows keeps out of sight, or only in the cloud, is what a search for copies leaves alone; a folder whose attributes cannot be read is taken for such a one.
        const flags = await deps.flags.flags(path);
        return {
          ...common,
          kind: 'folder',
          hidden: flags?.hidden ?? true,
          placeholder: flags?.placeholder ?? true,
        };
      }
      if (!info.isFile()) return { ...common, kind: 'other', hidden: false, placeholder: false };
      const flags = await deps.flags.flags(path);
      if (flags === null) return { ...common, kind: 'file', hidden: true, placeholder: true };
      return { ...common, kind: 'file', ...flags };
    } catch (error) {
      return absent(error) ? null : UNKNOWN;
    }
  };

  return {
    facts,

    async names(path) {
      try {
        return (await deps.fs.readdir(path)).map((entry) => entry.name);
      } catch {
        return null;
      }
    },

    realpath: (path) => deps.fs.realpath(path),

    async makeFolder(path) {
      try {
        await node.mkdir(path);
        return 'made';
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return 'failed';
        // Something is there: it is a folder that can be used only when it is a plain one.
        return (await facts(path))?.kind === 'folder' ? 'there' : 'failed';
      }
    },

    async removeFolderIfEmpty(path, proceed) {
      // Only what is a plain folder: `rmdir` of a junction takes the junction away.
      const found = await facts(path);
      if (found === null) return 'missing';
      if (found.kind !== 'folder') return 'failed';
      try {
        // The last word, and the call right after it: what was looked at above was awaited, and a stop or a hold may have come meanwhile.
        if (proceed !== undefined && !proceed()) return 'held';
        await node.rmdir(path);
        return 'removed';
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (code === 'ENOTEMPTY' || code === 'EEXIST') return 'not-empty';
        return code === 'ENOENT' ? 'missing' : 'failed';
      }
    },

    async move(from, to, proceed): Promise<MoveResult> {
      const result = await deps.move.move(from, to, proceed);
      if (result !== 'not-found') return result;
      // The old place is gone, or a folder on the way is: it is told by looking.
      return (await facts(from)) === null ? 'missing' : 'failed';
    },

    async isLocal(path) {
      const root = win32.parse(win32.normalize(path)).root;
      if (root === '') return false;
      return (await deps.drives.kindOf(root)) === 'local';
    },
  };
}

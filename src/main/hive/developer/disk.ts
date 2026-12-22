/**
 * The disk as the reader of the project folder (AG-07) sees it: a narrow port, and the adapter over Node. It never follows a link to say what is at a path (a junction that Node reads as a folder is told
 * apart by asking for its target), it says which files and folders Windows keeps out of sight or keeps somewhere else (a placeholder of a cloud folder is read by fetching it), and it reads a file through
 * the handle that was opened. The reader (`project.ts`) is what decides what is read.
 */
import { lstat, open, opendir, readlink, realpath } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';

/**
 * What Windows says of a file or a folder that Node does not: whether it is kept out of sight and whether all of its bytes are on this PC. Handed in by `app.ts` from the adapter of the system
 * layer, which the Hive does not import. Null when Windows cannot say. Never rejects.
 */
export interface ProjectFlags {
  flags(path: string): Promise<{ hidden: boolean; placeholder: boolean } | null>;
}

export interface Facts {
  kind: 'file' | 'folder' | 'link' | 'other';
  /**
   * The index of the file on its volume, or '' where the file system gives none (the file cannot be told from another). The device number is left out: on Windows Node gives none by name (0) and
   * the volume's serial number by handle, so that the two would never agree; a project is on one local volume, and a link out of it is refused.
   */
  id: string;
  /** How many names the file has. */
  links: number;
  size: number;
  /** Windows keeps it out of sight. */
  hidden: boolean;
  /** Its bytes are not on this PC. */
  placeholder: boolean;
}

export interface ProjectFile {
  /** What is open, as the open file says. */
  facts(): Promise<Facts>;
  /** Reads from `position` into the buffer; resolves with how many bytes were read, 0 at the end. */
  read(buffer: Uint8Array, position: number): Promise<number>;
  close(): Promise<void>;
}

export interface ProjectDisk {
  /** What is at the path, without following a link there; null when nothing is. A failure to ask rejects. */
  facts(path: string): Promise<Facts | null>;
  /** The path with every link followed. It opens what the links lead to: only for a path that was looked at and found to have none. */
  realpath(path: string): Promise<string>;
  /** Where the link at the path leads, as it is written, read and never opened; null when it is no link, undefined when nothing is there. A failure to ask rejects. */
  linkTarget(path: string): Promise<string | null | undefined>;
  /** The names in a folder, one at a time, as they are read: whoever stops asking reads no more. */
  entries(path: string): AsyncIterable<string>;
  open(path: string): Promise<ProjectFile>;
}

export interface NodeProjectFs {
  lstat: (path: string, options: { bigint: true }) => Promise<BigIntStats>;
  readlink: (path: string) => Promise<string>;
  realpath: (path: string) => Promise<string>;
  opendir: (path: string) => Promise<AsyncIterable<{ name: string }>>;
  open: (
    path: string,
    flags: 'r',
  ) => Promise<{
    stat: (options: { bigint: true }) => Promise<BigIntStats>;
    read: (
      buffer: Uint8Array,
      offset: number,
      length: number,
      position: number,
    ) => Promise<{ bytesRead: number }>;
    close: () => Promise<void>;
  }>;
}

const NODE: NodeProjectFs = { lstat, readlink, realpath, opendir, open };

const factsOf = (
  info: BigIntStats,
  kind: Facts['kind'],
  marks: { hidden: boolean; placeholder: boolean },
): Facts => ({
  kind,
  id: info.ino === 0n ? '' : info.ino.toString(),
  links: Number(info.nlink),
  size: Number(info.size),
  ...marks,
});

const PLAIN = { hidden: false, placeholder: false };
/** What is not known of a file or of a folder is taken for what is not read. */
const UNKNOWN_MARKS = { hidden: true, placeholder: true };

export function createNodeProjectDisk(
  flags: ProjectFlags,
  node: NodeProjectFs = NODE,
): ProjectDisk {
  /** Whether what Node calls a folder is a link all the same: `readlink` answers for a symbolic link and a junction, and says EINVAL for a folder. What else it says is taken for a link. */
  const isLink = async (path: string): Promise<boolean> => {
    try {
      await node.readlink(path);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'EINVAL';
    }
  };

  return {
    async facts(path) {
      let info: BigIntStats;
      try {
        info = await node.lstat(path, { bigint: true });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return null;
        throw error;
      }
      if (info.isSymbolicLink()) return factsOf(info, 'link', PLAIN);
      if (info.isDirectory() && (await isLink(path))) return factsOf(info, 'link', PLAIN);
      if (!info.isDirectory() && !info.isFile()) return factsOf(info, 'other', PLAIN);
      const marks = (await flags.flags(path)) ?? UNKNOWN_MARKS;
      return factsOf(info, info.isDirectory() ? 'folder' : 'file', marks);
    },

    realpath: (path) => node.realpath(path),

    async linkTarget(path) {
      try {
        return await node.readlink(path);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // EINVAL: what is there is no link (also a reparse point of another kind, as a cloud folder has).
        if (code === 'EINVAL') return null;
        if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
        throw error;
      }
    },

    async *entries(path) {
      for await (const entry of await node.opendir(path)) yield entry.name;
    },

    async open(path) {
      const handle = await node.open(path, 'r');
      return {
        facts: async () => {
          const info = await handle.stat({ bigint: true });
          const kind = info.isFile() ? 'file' : info.isDirectory() ? 'folder' : 'other';
          return factsOf(info, kind, PLAIN);
        },
        read: async (buffer, position) =>
          (await handle.read(buffer, 0, buffer.length, position)).bytesRead,
        close: () => handle.close(),
      };
    },
  };
}

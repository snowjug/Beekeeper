/**
 * The disk as the reader of the project folder (AG-07) sees it: a narrow port, and the adapter over Node. It never follows a link to say what is at a path (a junction that Node reads as a folder is told
 * apart by asking for its target), it says which files and folders Windows keeps out of sight or keeps somewhere else (a placeholder of a cloud folder is read by fetching it), and it reads a file through
 * the handle that was opened. A change is written only to a new file, which is then put in place with one call (`ProjectMoves`). The reader (`project.ts`) is what decides what is read and changed.
 */
import { lstat, open, opendir, readlink, realpath, unlink } from 'node:fs/promises';
import { realpathSync, type BigIntStats } from 'node:fs';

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
   * The index of the file on its volume, or '' where the file system gives none (the file cannot be told from another). The volume is left out: on Windows Node gives none by name (0) and the
   * volume's serial number by handle, so that the two would never agree; an opened file is held to the volume of the project (`volume`).
   */
  id: string;
  /** The volume that an opened file or folder is on, where its handle tells it; a file found by its name has none. */
  volume?: string;
  /** How many names the file has. */
  links: number;
  size: number;
  /** Windows keeps it out of sight. */
  hidden: boolean;
  /** Its bytes are not on this PC. */
  placeholder: boolean;
  /** A file that Windows keeps from being written (the read-only attribute). */
  readonly: boolean;
}

export interface ProjectFile {
  /** What is open, as the open file says. */
  facts(): Promise<Facts>;
  /** Reads from `position` into the buffer; resolves with how many bytes were read, 0 at the end. */
  read(buffer: Uint8Array, position: number): Promise<number>;
  /** Writes the bytes into a file that was just made, and returns when they are on the disk. */
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

/** `exists`: something is where the file was to go. `held`: the last word said no and nothing was done. `stranded`: it was not done, and the file that was there is under another name. */
export type PlaceResult = 'moved' | 'exists' | 'held' | 'stranded' | 'failed';

/** `changed`: it holds something else than was expected. `busy`: another program has it open to write, or it could not be removed. In both it is left where it is. */
export type RemoveResult = 'removed' | 'changed' | 'busy';

/** What puts the file of a change in its place, handed in by `app.ts` from the adapter of the system layer. Never rejects; `proceed` is asked right before the call of Windows. */
export interface ProjectMoves {
  /**
   * Puts the file at `from` in the place of the one at `to`, which keeps its permissions and attributes; the file that was at `to` is left at `backup`, which the caller looks at before it takes it
   * away.
   */
  replace(from: string, to: string, backup: string, proceed: () => boolean): Promise<PlaceResult>;
  /** Moves the file at `from` to `to` only where nothing is. */
  createOnly(from: string, to: string, proceed: () => boolean): Promise<PlaceResult>;
  /**
   * Removes the file at `path` when it holds exactly `expected`, read and removed through one handle that no program can write through meanwhile, so that nothing that a program saves into it
   * is lost.
   */
  removeSame(path: string, expected: Uint8Array): Promise<RemoveResult>;
}

export interface ProjectDisk extends ProjectMoves {
  /** What is at the path, without following a link there; null when nothing is. A failure to ask rejects. */
  facts(path: string): Promise<Facts | null>;
  /** The path with every link followed. It opens what the links lead to: only for a path that was looked at and found to have none. */
  realpath(path: string): Promise<string>;
  /** The same, answered at once: nothing else happens between the answer and what is done with it. Throws where it cannot be told. */
  realpathNow(path: string): string;
  /** Where the link at the path leads, as it is written, read and never opened; null when it is no link, undefined when nothing is there. A failure to ask rejects. */
  linkTarget(path: string): Promise<string | null | undefined>;
  /** The volume of a folder, as the handle of an opened one tells it (`Facts.volume`). Rejects where it cannot be opened. */
  volumeOf(path: string): Promise<string>;
  /** The names in a folder, one at a time, as they are read: whoever stops asking reads no more. */
  entries(path: string): AsyncIterable<string>;
  /** Opens a file to be read. */
  open(path: string): Promise<ProjectFile>;
  /** Makes a file that is not there and opens it to be written; rejects with the code `EEXIST` when something is there. */
  create(path: string): Promise<ProjectFile>;
  /** Removes a file that a change was written to and that was not put in place. */
  unlink(path: string): Promise<void>;
}

export interface NodeProjectHandle {
  stat: (options: { bigint: true }) => Promise<BigIntStats>;
  read: (
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ) => Promise<{ bytesRead: number }>;
  write: (
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ) => Promise<{ bytesWritten: number }>;
  sync: () => Promise<void>;
  close: () => Promise<void>;
}

export interface NodeProjectFs {
  lstat: (path: string, options: { bigint: true }) => Promise<BigIntStats>;
  readlink: (path: string) => Promise<string>;
  realpath: (path: string) => Promise<string>;
  realpathSync: (path: string) => string;
  opendir: (path: string) => Promise<AsyncIterable<{ name: string }>>;
  open: (path: string, flags: 'r' | 'wx+') => Promise<NodeProjectHandle>;
  unlink: (path: string) => Promise<void>;
}

const NODE: NodeProjectFs = {
  lstat,
  readlink,
  realpath,
  realpathSync: (path) => realpathSync.native(path),
  opendir,
  open,
  unlink,
};

/** A disk that changes nothing: what is read by it (a document that is summarized) has no move to make. */
const NO_MOVES: ProjectMoves = {
  replace: () => Promise.resolve('failed'),
  createOnly: () => Promise.resolve('failed'),
  removeSame: () => Promise.resolve('busy'),
};

const factsOf = (
  info: BigIntStats,
  kind: Facts['kind'],
  marks: { hidden: boolean; placeholder: boolean },
): Facts => ({
  kind,
  id: info.ino === 0n ? '' : info.ino.toString(),
  links: Number(info.nlink),
  size: Number(info.size),
  // Node gives a file whose read-only attribute is set no right to be written.
  readonly: kind === 'file' && (info.mode & 0o200n) === 0n,
  ...marks,
});

const volumeId = (info: BigIntStats): string => (info.dev === 0n ? '' : info.dev.toString());

const PLAIN = { hidden: false, placeholder: false };
/** What is not known of a file or of a folder is taken for what is not read. */
const UNKNOWN_MARKS = { hidden: true, placeholder: true };

export function createNodeProjectDisk(
  flags: ProjectFlags,
  node: NodeProjectFs = NODE,
  moves: ProjectMoves = NO_MOVES,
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
    realpathNow: (path) => node.realpathSync(path),

    async volumeOf(path) {
      const handle = await node.open(path, 'r');
      try {
        return volumeId(await handle.stat({ bigint: true }));
      } finally {
        await handle.close().catch(() => undefined);
      }
    },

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

    open: async (path) => fileOf(await node.open(path, 'r')),
    create: async (path) => fileOf(await node.open(path, 'wx+')),
    unlink: (path) => node.unlink(path),
    replace: (from, to, backup, proceed) => moves.replace(from, to, backup, proceed),
    createOnly: (from, to, proceed) => moves.createOnly(from, to, proceed),
    removeSame: (path, expected) => moves.removeSame(path, expected),
  };
}

function fileOf(handle: NodeProjectHandle): ProjectFile {
  return {
    facts: async () => {
      const info = await handle.stat({ bigint: true });
      const kind = info.isFile() ? 'file' : info.isDirectory() ? 'folder' : 'other';
      return { ...factsOf(info, kind, PLAIN), volume: volumeId(info) };
    },
    read: async (buffer, position) =>
      (await handle.read(buffer, 0, buffer.length, position)).bytesRead,
    async write(data) {
      for (let written = 0; written < data.length;) {
        const { bytesWritten } = await handle.write(data, written, data.length - written, written);
        if (bytesWritten === 0) throw new Error('The file could not be written');
        written += bytesWritten;
      }
      await handle.sync();
    },
    close: () => handle.close(),
  };
}

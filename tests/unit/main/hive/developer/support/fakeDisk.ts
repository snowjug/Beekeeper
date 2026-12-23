/**
 * A disk as Windows has it, in memory, for the reader of the project: names without regard to capitals, links that are followed on the way (and not at the end) as lstat and open do, hard links, files
 * that Windows keeps out of sight or that are not on this PC, and hooks to change it while it is read.
 */
import { win32 } from 'node:path';
import type { DriveKind, DrivePort } from '@main/system/drives';
import type {
  Facts,
  PlaceResult,
  ProjectDisk,
  ProjectFile,
  RemoveResult,
} from '@main/hive/developer/disk';

export interface Marks {
  hidden?: boolean;
  placeholder?: boolean;
  readonly?: boolean;
}

type Node =
  | {
      kind: 'folder';
      marks: Marks;
      id: string;
      /** The drive it is on, told only by an opened handle, as Node does on Windows. */
      volume: string;
      children: Map<string, { name: string; node: Node }>;
    }
  | { kind: 'file'; marks: Marks; id: string; volume: string; data: Buffer; links: number }
  | { kind: 'link'; id: string; volume: string; target: string };

export class FakeDisk implements ProjectDisk {
  private readonly drives = new Map<string, Extract<Node, { kind: 'folder' }>>();
  private serial = 0;
  /** Every call, for what a test counts: `facts C:\a`, `open C:\a\b`, ... */
  readonly calls: string[] = [];
  /** Run before each call that is made, so that a test can change the disk at the moment that it wants. */
  before: (op: string, path: string) => void = () => undefined;

  private nextId(): string {
    this.serial += 1;
    return `1:${this.serial}`;
  }

  private drive(letter: string): Extract<Node, { kind: 'folder' }> {
    const key = letter.toUpperCase();
    let root = this.drives.get(key);
    if (root === undefined) {
      root = { kind: 'folder', marks: {}, id: this.nextId(), volume: key, children: new Map() };
      this.drives.set(key, root);
    }
    return root;
  }

  private names(path: string): { root: Extract<Node, { kind: 'folder' }>; names: string[] } {
    const parsed = win32.parse(win32.normalize(path));
    const rest = win32.normalize(path).slice(parsed.root.length);
    return { root: this.drive(parsed.root), names: rest.split('\\').filter((name) => name !== '') };
  }

  /** The folder at a path, made with the folders on the way. */
  mkdir(path: string, marks: Marks = {}): void {
    const { root, names } = this.names(path);
    let at = root;
    for (const name of names) {
      let entry = at.children.get(name.toLowerCase());
      if (entry === undefined) {
        entry = {
          name,
          node: {
            kind: 'folder',
            marks: {},
            id: this.nextId(),
            volume: at.volume,
            children: new Map(),
          },
        };
        at.children.set(name.toLowerCase(), entry);
      }
      if (entry.node.kind !== 'folder') throw new Error(`${path} is not a folder`);
      at = entry.node;
    }
    Object.assign(at.marks, marks);
  }

  private put(path: string, node: Node): void {
    this.mkdir(win32.dirname(path));
    const parent = this.follow(win32.dirname(path), true);
    if (parent?.kind !== 'folder') throw new Error(`${path} has no folder`);
    const name = win32.basename(path);
    node.volume = parent.volume;
    parent.children.set(name.toLowerCase(), { name, node });
  }

  file(path: string, data: string | Buffer, marks: Marks = {}): void {
    const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    this.put(path, {
      kind: 'file',
      marks,
      id: this.nextId(),
      volume: '',
      data: buffer,
      links: 1,
    });
  }

  /** A junction or a symbolic link at `path` that leads to `target`. */
  link(path: string, target: string): void {
    this.put(path, { kind: 'link', id: this.nextId(), volume: '', target });
  }

  /** Another name for the file at `target`: both count two names. */
  hardLink(path: string, target: string): void {
    const node = this.follow(target, true);
    if (node?.kind !== 'file') throw new Error('only a file has two names');
    node.links += 1;
    this.put(path, node);
  }

  remove(path: string): void {
    const parent = this.follow(win32.dirname(path), true);
    if (parent?.kind === 'folder') parent.children.delete(win32.basename(path).toLowerCase());
  }

  unlink(path: string): Promise<void> {
    this.trace('unlink', path);
    this.remove(path);
    return Promise.resolve();
  }

  /** What a file holds now. */
  text(path: string): string {
    const node = this.follow(path, true);
    if (node?.kind !== 'file') throw new Error(`${path} is not a file`);
    return node.data.toString('utf8');
  }

  create(path: string): Promise<ProjectFile> {
    this.trace('create', path);
    if (this.follow(path, false) !== null) {
      return Promise.reject(Object.assign(new Error('EEXIST'), { code: 'EEXIST' }));
    }
    // Made where the way leads, through its links, as Windows makes it.
    const parent = this.follow(win32.dirname(path), true);
    if (parent?.kind !== 'folder') {
      return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    }
    const name = win32.basename(path);
    parent.children.set(name.toLowerCase(), {
      name,
      node: {
        kind: 'file',
        marks: {},
        id: this.nextId(),
        volume: parent.volume,
        data: Buffer.alloc(0),
        links: 1,
      },
    });
    return this.open(path);
  }

  /** As the handle of Windows: removed only where it holds what is expected; no program of the fake has it open to write. */
  removeSame(path: string, expected: Uint8Array): Promise<RemoveResult> {
    this.trace('removeSame', path);
    const node = this.follow(path, false);
    if (node?.kind !== 'file' || !node.data.equals(Buffer.from(expected))) {
      return Promise.resolve('changed');
    }
    this.remove(path);
    return Promise.resolve('removed');
  }

  /** As ReplaceFileW: the file at `from` takes the place of the one at `to`, which must be there and is left at `backup`. */
  replace(from: string, to: string, backup: string, proceed: () => boolean): Promise<PlaceResult> {
    this.trace('replace', to);
    return Promise.resolve(this.place(from, to, proceed, backup));
  }

  /** As MoveFileExW with no flag: only where nothing is. */
  createOnly(from: string, to: string, proceed: () => boolean): Promise<PlaceResult> {
    this.trace('createOnly', to);
    return Promise.resolve(this.place(from, to, proceed));
  }

  private place(from: string, to: string, proceed: () => boolean, backup?: string): PlaceResult {
    if (!proceed()) return 'held';
    const source = this.follow(win32.dirname(from), true);
    const target = this.follow(win32.dirname(to), true);
    if (source?.kind !== 'folder' || target?.kind !== 'folder') return 'failed';
    const moved = source.children.get(win32.basename(from).toLowerCase());
    if (moved === undefined) return 'failed';
    const there = target.children.get(win32.basename(to).toLowerCase());
    if (backup === undefined && there !== undefined) return 'exists';
    if (backup !== undefined) {
      const beside = this.follow(win32.dirname(backup), true);
      if (there?.node.kind !== 'file' || beside?.kind !== 'folder') return 'failed';
      const name = win32.basename(backup);
      beside.children.set(name.toLowerCase(), { name, node: there.node });
    }
    source.children.delete(win32.basename(from).toLowerCase());
    const name = there?.name ?? win32.basename(to);
    target.children.set(name.toLowerCase(), { name, node: moved.node });
    return 'moved';
  }

  /** What is at the path; `followLast` says whether a link that is the last name is followed. */
  private follow(path: string, followLast: boolean, depth = 0): Node | null {
    if (depth > 8) return null;
    const { root, names } = this.names(path);
    let at: Node = root;
    let done = win32.parse(win32.normalize(path)).root;
    for (let index = 0; index < names.length; index += 1) {
      if (at.kind !== 'folder') return null;
      const entry = at.children.get((names[index] ?? '').toLowerCase());
      if (entry === undefined) return null;
      const last = index === names.length - 1;
      done = win32.join(done, entry.name);
      if (entry.node.kind === 'link' && (!last || followLast)) {
        const through = this.follow(entry.node.target, true, depth + 1);
        if (through === null) return null;
        at = through;
      } else {
        at = entry.node;
      }
    }
    return at;
  }

  /** Appends to a file, as a program that is writing to it does: the same file, longer. */
  grow(path: string, data: string): void {
    const node = this.follow(path, true);
    if (node?.kind !== 'file') throw new Error(`${path} is not a file`);
    node.data = Buffer.concat([node.data, Buffer.from(data, 'utf8')]);
  }

  private trace(op: string, path: string): void {
    this.before(op, path);
    this.calls.push(`${op} ${path}`);
  }

  private factsOf(node: Node): Facts {
    if (node.kind === 'link') {
      return {
        kind: 'link',
        id: node.id,
        links: 1,
        size: 0,
        hidden: false,
        placeholder: false,
        readonly: false,
      };
    }
    const size = node.kind === 'file' ? node.data.length : 0;
    return {
      kind: node.kind,
      id: node.id,
      links: node.kind === 'file' ? node.links : 1,
      size,
      hidden: node.marks.hidden === true,
      placeholder: node.marks.placeholder === true,
      readonly: node.kind === 'file' && node.marks.readonly === true,
    };
  }

  facts(path: string): Promise<Facts | null> {
    this.trace('facts', path);
    const node = this.follow(path, false);
    return Promise.resolve(node === null ? null : this.factsOf(node));
  }

  volumeOf(path: string): Promise<string> {
    this.trace('volume', path);
    const node = this.follow(path, true);
    return node === null
      ? Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
      : Promise.resolve(node.volume);
  }

  linkTarget(path: string): Promise<string | null | undefined> {
    this.trace('readlink', path);
    const node = this.follow(path, false);
    if (node === null) return Promise.resolve(undefined);
    return Promise.resolve(node.kind === 'link' ? node.target : null);
  }

  realpath(path: string): Promise<string> {
    this.trace('realpath', path);
    return Promise.resolve().then(() => this.resolved(path));
  }

  realpathNow(path: string): string {
    this.trace('realpath', path);
    return this.resolved(path);
  }

  private resolved(path: string): string {
    const resolve = (at: string, depth: number): string => {
      const { names } = this.names(at);
      let done = win32.parse(win32.normalize(at)).root;
      for (const name of names) {
        const parent = this.follow(done, true);
        const entry =
          parent?.kind === 'folder' ? parent.children.get(name.toLowerCase()) : undefined;
        if (entry === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        done =
          entry.node.kind === 'link' && depth < 8
            ? resolve(entry.node.target, depth + 1)
            : win32.join(done, entry.name);
      }
      return done;
    };
    return resolve(path, 0);
  }

  async *entries(path: string): AsyncIterable<string> {
    this.trace('entries', path);
    const node = this.follow(path, true);
    if (node?.kind !== 'folder') throw Object.assign(new Error('ENOTDIR'), { code: 'ENOTDIR' });
    for (const entry of [...node.children.values()]) {
      this.trace('entry', win32.join(path, entry.name));
      await Promise.resolve();
      yield entry.name;
    }
  }

  open(path: string): Promise<ProjectFile> {
    this.trace('open', path);
    const node = this.follow(path, true);
    if (node === null)
      return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    const facts = this.factsOf(node);
    return Promise.resolve({
      facts: () => Promise.resolve({ ...this.factsOf(node), volume: node.volume }),
      read: (buffer: Uint8Array, position: number) => {
        this.trace('read', path);
        if (node.kind !== 'file') return Promise.reject(new Error(`${facts.kind} is not a file`));
        const piece = node.data.subarray(position, position + buffer.length);
        buffer.set(piece);
        return Promise.resolve(piece.length);
      },
      write: (data: Uint8Array) => {
        this.trace('write', path);
        if (node.kind !== 'file') {
          return Promise.reject(Object.assign(new Error('EBADF'), { code: 'EBADF' }));
        }
        node.data = Buffer.from(data);
        return Promise.resolve();
      },
      close: () => {
        this.trace('close', path);
        return Promise.resolve();
      },
    });
  }
}

/** The drives of this PC: every one is local, but for those that a test says are not. */
export const fakeDrives = (
  kinds: Record<string, DriveKind> = {},
): DrivePort & { asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    kindOf: (root) => {
      asked.push(root);
      return Promise.resolve(kinds[root.slice(0, 1).toUpperCase()] ?? 'local');
    },
  };
};

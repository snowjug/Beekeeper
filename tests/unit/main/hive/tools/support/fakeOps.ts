import { win32 } from 'node:path';
import type { FileOpsPort, MoveResult } from '@main/hive/tools/files/changes/ports';
import type { FileFacts } from '@main/hive/tools/files/changes/types';

type Node =
  | { kind: 'folder'; id: string; modifiedAt: number }
  | {
      kind: 'file';
      id: string;
      sizeBytes: number;
      modifiedAt: number;
      links: number;
      hidden: boolean;
      placeholder: boolean;
    }
  | { kind: 'link'; id: string; target: string };

export interface FileOptions {
  links?: number;
  hidden?: boolean;
  placeholder?: boolean;
}

/** A disk in memory that changes: the files keep their identity when they are moved, nothing is replaced, and every change is written to `log`. */
export class FakeOps implements FileOpsPort {
  private readonly nodes = new Map<string, Node>();
  /** Each path as it was written, since the keys are in lower case. */
  private readonly display = new Map<string, string>();
  private counter = 0;
  /** What was changed, in order: `move from > to`, `mkdir path`, `rmdir path`. */
  readonly log: string[] = [];
  /** Files that a program holds: a move of one of them is `busy`. */
  readonly held = new Set<string>();
  /** Moves that fail for no reason that can be told. */
  readonly failing = new Set<string>();
  /** Folders that cannot be listed. */
  readonly unreadable = new Set<string>();
  /** Folders that Windows keeps out of sight. */
  readonly hiddenFolders = new Set<string>();
  /** Folders that are only in the cloud: listing one would fetch it. */
  readonly cloudFolders = new Set<string>();
  /** Paths that are there but cannot be read for a moment (no access, in use): they are said to be something that cannot be told, which is not a thing that is not there. */
  readonly unknown = new Set<string>();
  /** Folders that cannot be made. */
  readonly noMkdir = new Set<string>();
  /** Drives that are not of this PC, as `e:`. */
  readonly remote = new Set<string>();
  /** Called as each call begins, with its name and its path: where a test stops the task in the middle of one. */
  onCall: ((call: string, path: string) => void) | null = null;
  /** Called after a move that was made, with the paths: where a test changes the disk between two moves. */
  afterMove: ((from: string, to: string) => void) | null = null;

  /** The key of a path: Windows does not tell case, a slash from a backslash, or a path from the same one with a slash at its end. */
  key(path: string): string {
    return win32
      .normalize(path)
      .replace(/[\\/]+$/, '')
      .toLowerCase();
  }

  private nextId(): string {
    this.counter += 1;
    return `vol1:${String(1000 + this.counter)}`;
  }

  private put(path: string, node: Node): void {
    this.display.set(this.key(path), win32.normalize(path).replace(/[\\/]+$/, ''));
    this.nodes.set(this.key(path), node);
  }

  private parents(path: string): void {
    const parent = win32.dirname(path);
    if (parent === path || this.nodes.has(this.key(parent))) return;
    this.parents(parent);
    this.put(parent, { kind: 'folder', id: this.nextId(), modifiedAt: 0 });
  }

  /** A file, and every folder above it that is not there yet. Returns the identity that the file keeps through moves. */
  file(path: string, sizeBytes: number, modifiedAt: number, options: FileOptions = {}): string {
    this.parents(path);
    const id = this.nextId();
    this.put(path, {
      kind: 'file',
      id,
      sizeBytes,
      modifiedAt,
      links: options.links ?? 1,
      hidden: options.hidden ?? false,
      placeholder: options.placeholder ?? false,
    });
    return id;
  }

  folder(path: string, modifiedAt = 0): this {
    this.parents(path);
    this.put(path, { kind: 'folder', id: this.nextId(), modifiedAt });
    return this;
  }

  link(path: string, target: string): this {
    this.parents(path);
    this.put(path, { kind: 'link', id: this.nextId(), target });
    return this;
  }

  /** Changes a file that is there, as a program would: its bytes and its date. */
  edit(path: string, sizeBytes: number, modifiedAt: number): this {
    const node = this.nodes.get(this.key(path));
    if (node?.kind === 'file') {
      node.sizeBytes = sizeBytes;
      node.modifiedAt = modifiedAt;
    }
    return this;
  }

  /** Changes what a file that is there is known to be, as a program or the user would: another name for it (a hard link), hidden, or only in the cloud. */
  mark(path: string, flags: FileOptions): this {
    const node = this.nodes.get(this.key(path));
    if (node?.kind === 'file') {
      if (flags.links !== undefined) node.links = flags.links;
      if (flags.hidden !== undefined) node.hidden = flags.hidden;
      if (flags.placeholder !== undefined) node.placeholder = flags.placeholder;
    }
    return this;
  }

  remove(path: string): this {
    this.nodes.delete(this.key(path));
    this.display.delete(this.key(path));
    return this;
  }

  /** Where the thing with this identity is now, as it was written, or null. */
  pathOf(id: string): string | null {
    for (const [key, node] of this.nodes) {
      if (node.id === id) return this.display.get(key) ?? key;
    }
    return null;
  }

  idOf(path: string): string | null {
    return this.nodes.get(this.key(path))?.id ?? null;
  }

  has(path: string): boolean {
    return this.nodes.has(this.key(path));
  }

  /** Every path, as it was written, sorted: the disk as a list. */
  paths(): string[] {
    return [...this.display.values()].sort();
  }

  private resolve(path: string): string | null {
    let current = win32.normalize(path);
    for (let hops = 0; hops < 8; hops += 1) {
      const here = this.key(current);
      let found: { length: number; target: string } | null = null;
      for (const [key, node] of this.nodes) {
        if (node.kind !== 'link') continue;
        if (here !== key && !here.startsWith(`${key}\\`)) continue;
        if (found === null || key.length > found.length) {
          found = { length: key.length, target: node.target };
        }
      }
      if (found === null) return this.nodes.has(here) ? current : null;
      current = win32.join(found.target, current.slice(found.length));
    }
    return null;
  }

  facts(path: string): Promise<FileFacts | null> {
    this.onCall?.('facts', path);
    // What cannot be told: the disk adapter's answer for a read that failed.
    if (this.unknown.has(this.key(path))) {
      return Promise.resolve({
        kind: 'other',
        id: '',
        sizeBytes: 0,
        modifiedAt: 0,
        links: 1,
        hidden: true,
        placeholder: true,
      });
    }
    const node = this.nodes.get(this.key(path));
    if (node === undefined) return Promise.resolve(null);
    const common = { id: node.id, links: 1, hidden: false, placeholder: false } as const;
    switch (node.kind) {
      case 'folder':
        return Promise.resolve({
          ...common,
          kind: 'folder',
          sizeBytes: 0,
          modifiedAt: node.modifiedAt,
          hidden: this.hiddenFolders.has(this.key(path)),
          placeholder: this.cloudFolders.has(this.key(path)),
        });
      case 'link':
        return Promise.resolve({ ...common, kind: 'other', sizeBytes: 0, modifiedAt: 0 });
      case 'file':
        return Promise.resolve({
          kind: 'file',
          id: node.id,
          sizeBytes: node.sizeBytes,
          modifiedAt: node.modifiedAt,
          links: node.links,
          hidden: node.hidden,
          placeholder: node.placeholder,
        });
    }
  }

  names(path: string): Promise<readonly string[] | null> {
    this.onCall?.('names', path);
    if (this.unreadable.has(this.key(path))) return Promise.resolve(null);
    const real = this.resolve(path);
    if (real === null || this.nodes.get(this.key(real))?.kind !== 'folder') {
      return Promise.resolve(null);
    }
    const prefix = `${this.key(real)}\\`;
    const found: string[] = [];
    for (const [key, shown] of this.display) {
      if (key.startsWith(prefix) && !key.slice(prefix.length).includes('\\')) {
        found.push(win32.basename(shown));
      }
    }
    return Promise.resolve(found);
  }

  realpath(path: string): Promise<string | null> {
    this.onCall?.('realpath', path);
    return Promise.resolve(this.resolve(path));
  }

  makeFolder(path: string): Promise<'made' | 'there' | 'failed'> {
    this.onCall?.('makeFolder', path);
    const node = this.nodes.get(this.key(path));
    if (node?.kind === 'folder') return Promise.resolve('there');
    if (node !== undefined || this.noMkdir.has(this.key(path))) return Promise.resolve('failed');
    if (this.nodes.get(this.key(win32.dirname(path)))?.kind !== 'folder') {
      return Promise.resolve('failed');
    }
    this.log.push(`mkdir ${path}`);
    this.put(path, { kind: 'folder', id: this.nextId(), modifiedAt: 0 });
    return Promise.resolve('made');
  }

  removeFolderIfEmpty(
    path: string,
    proceed?: () => boolean,
  ): Promise<'removed' | 'not-empty' | 'missing' | 'held' | 'failed'> {
    this.onCall?.('removeFolderIfEmpty', path);
    const node = this.nodes.get(this.key(path));
    if (node === undefined) return Promise.resolve('missing');
    if (node.kind !== 'folder') return Promise.resolve('failed');
    const prefix = `${this.key(path)}\\`;
    for (const key of this.nodes.keys()) {
      if (key.startsWith(prefix)) return Promise.resolve('not-empty');
    }
    if (proceed !== undefined && !proceed()) return Promise.resolve('held');
    this.log.push(`rmdir ${path}`);
    this.remove(path);
    return Promise.resolve('removed');
  }

  move(from: string, to: string, proceed?: () => boolean): Promise<MoveResult> {
    this.onCall?.('move', from);
    if (proceed !== undefined && !proceed()) return Promise.resolve('held');
    const node = this.nodes.get(this.key(from));
    if (node?.kind !== 'file') return Promise.resolve('missing');
    // The same name in another case is the file itself: it is given the letters of its new name, as Windows does for a rename that changes only the case.
    if (this.nodes.has(this.key(to)) && this.key(to) !== this.key(from)) {
      return Promise.resolve('exists');
    }
    if (this.nodes.get(this.key(win32.dirname(to)))?.kind !== 'folder') {
      return Promise.resolve('failed');
    }
    if (this.held.has(this.key(from))) return Promise.resolve('busy');
    if (this.failing.has(this.key(from))) return Promise.resolve('failed');
    this.log.push(`move ${from} > ${to}`);
    this.remove(from);
    this.put(to, node);
    this.afterMove?.(from, to);
    return Promise.resolve('moved');
  }

  isLocal(path: string): Promise<boolean> {
    return Promise.resolve(!this.remote.has(this.key(path).slice(0, 2)));
  }
}

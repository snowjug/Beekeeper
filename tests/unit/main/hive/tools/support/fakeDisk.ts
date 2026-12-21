import { win32 } from 'node:path';
import type { DirEntry, FileSystemPort } from '@main/hive/files/port';

export type FakeNode =
  | { kind: 'directory'; modifiedAt: number }
  | { kind: 'file'; sizeBytes: number; modifiedAt: number }
  | { kind: 'link'; target: string };

/** A small disk in memory, in the Windows way: paths keep their case and are never compared by it, and links are not followed. */
export class FakeDisk implements FileSystemPort {
  private readonly nodes = new Map<string, FakeNode>();
  /** The names as they were written, since the keys are lower case. */
  private readonly names = new Map<string, string>();
  private readonly hiddenPaths = new Set<string>();
  readonly unreadable = new Set<string>();
  readdirCalls: string[] = [];
  /** Every path that was asked about, by any call: a path that is not a place to look at is not here. */
  readonly touched: string[] = [];
  readonly hiddenAsked: string[] = [];
  /** Called as each call begins, with its name and its path: where a test stops the task in the middle of one. */
  onCall: ((call: 'readdir' | 'stat' | 'realpath' | 'isHidden', path: string) => void) | null =
    null;

  protected key(path: string): string {
    return win32.normalize(path).toLowerCase();
  }

  add(path: string, node: FakeNode): this {
    this.names.set(this.key(path), win32.basename(path));
    this.nodes.set(this.key(path), node);
    return this;
  }

  /** A file, and every folder above it that is not there yet. */
  file(path: string, sizeBytes: number, modifiedAt: number): this {
    this.folders(win32.dirname(path));
    return this.add(path, { kind: 'file', sizeBytes, modifiedAt });
  }

  folder(path: string, modifiedAt = 0): this {
    this.folders(win32.dirname(path));
    return this.add(path, { kind: 'directory', modifiedAt });
  }

  link(path: string, target: string): this {
    this.folders(win32.dirname(path));
    return this.add(path, { kind: 'link', target });
  }

  private folders(path: string): void {
    const parent = win32.dirname(path);
    if (parent === path) return;
    if (!this.nodes.has(this.key(path))) {
      this.folders(parent);
      this.add(path, { kind: 'directory', modifiedAt: 0 });
    }
  }

  hide(path: string): this {
    this.hiddenPaths.add(this.key(path));
    return this;
  }

  /** Where a path really leads: the first link on the way is replaced by its target, again and again. */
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

  readdir(path: string): Promise<readonly DirEntry[]> {
    this.readdirCalls.push(path);
    this.touched.push(path);
    this.onCall?.('readdir', path);
    if (this.unreadable.has(this.key(path))) return Promise.reject(new Error('EACCES'));
    const prefix = `${this.key(this.resolve(path) ?? path)}\\`;
    const entries: DirEntry[] = [];
    for (const [key, node] of this.nodes) {
      if (!key.startsWith(prefix) || key.slice(prefix.length).includes('\\')) continue;
      entries.push({
        name: this.names.get(key) ?? key.slice(prefix.length),
        kind: node.kind === 'link' ? 'other' : node.kind,
      });
    }
    return Promise.resolve(entries);
  }

  stat(path: string) {
    this.touched.push(path);
    this.onCall?.('stat', path);
    const real = this.resolve(path);
    const node = real === null ? undefined : this.nodes.get(this.key(real));
    if (node === undefined || node.kind === 'link') return Promise.resolve(null);
    return Promise.resolve(
      node.kind === 'file'
        ? { isFile: true, sizeBytes: node.sizeBytes, modifiedAt: node.modifiedAt }
        : { isFile: false, sizeBytes: 0, modifiedAt: node.modifiedAt },
    );
  }

  realpath(path: string): Promise<string | null> {
    this.touched.push(path);
    this.onCall?.('realpath', path);
    return Promise.resolve(this.resolve(path));
  }

  isHidden(path: string): Promise<boolean> {
    this.touched.push(path);
    this.hiddenAsked.push(path);
    this.onCall?.('isHidden', path);
    return Promise.resolve(this.hiddenPaths.has(this.key(path)));
  }
}

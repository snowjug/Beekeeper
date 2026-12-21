import { basename, dirname, join, resolve } from 'node:path';
import type { DiskFs, DiskHandle } from '@main/workflows/diskFiles';
import type { WorkflowFileName } from '@main/workflows/ports';
import { asText, errno, gate, raise, utf8 } from './support';

export const DIR = resolve('workflows-folder');

export type Op =
  | 'readFileSync'
  | 'readdirSync'
  | 'renameSync'
  | 'unlinkSync'
  | 'mkdir'
  | 'open'
  | 'writeFile'
  | 'sync'
  | 'close'
  | 'rename'
  | 'unlink'
  | 'syncFolder'
  | 'syncFile'
  | 'moveThrough';

export const short = (path: string): string => (path === DIR ? '.' : basename(path));

/** The name of the temporary file of the n-th write: the fake source of random bytes gives the byte n six times. */
export const temp = (name: WorkflowFileName, n = 1): string =>
  `${name}.${n.toString(16).padStart(2, '0').repeat(6)}.tmp`;

interface Hold {
  op: Op;
  on: string | null;
  reached: ReturnType<typeof gate>;
  release: ReturnType<typeof gate>;
  used: boolean;
}

/** A file system in memory that records what it is asked, that fails where it is told to, and that makes a call wait where it is told to. */
export class FakeFs implements DiskFs {
  readonly files = new Map<string, Uint8Array>();
  readonly folders = new Set<string>();
  readonly log: string[] = [];
  readonly made: Array<{ path: string; recursive: boolean; mode: number }> = [];
  /** The names of the files that a rename or a move put another file over, in the order that it happened: a file that was there is gone. */
  readonly replaced: string[] = [];
  private readonly failures: Array<{ op: Op; error: unknown; on: string | null; left: number }> =
    [];
  private readonly holds: Hold[] = [];

  fail(op: Op, error: unknown, options: { on?: string; times?: number } = {}): void {
    this.failures.push({ op, error, on: options.on ?? null, left: options.times ?? Infinity });
  }

  /**
   * Makes the next call of `op` (on a path that holds `on`) wait, at the moment that it is about to do its work, until `release` is called. `reached` is settled when a call is
   * waiting there: what runs meanwhile sees the file system as the call left it before its work.
   */
  hold(op: Op, on?: string): { reached: Promise<void>; release: () => void } {
    const hold: Hold = { op, on: on ?? null, reached: gate(), release: gate(), used: false };
    this.holds.push(hold);
    return { reached: hold.reached.promise, release: hold.release.open };
  }

  seed(name: string, value: string): void {
    this.folders.add(DIR);
    this.files.set(join(DIR, name), utf8(value));
  }

  /** What was asked of the move that is on the disk when it returns: every try, with the whole paths. */
  readonly moves: Array<{ from: string; to: string }> = [];

  /** That move (MoveFileExW with write-through on Windows): the file is put over the target in one step, and it throws where it is told to. */
  readonly moveThrough = (from: string, to: string): void => {
    this.moves.push({ from, to });
    this.act('moveThrough', from, `moveThrough ${short(from)} -> ${short(to)}`);
    const bytes = this.files.get(from);
    if (bytes === undefined) throw errno('ENOENT');
    this.place(to, bytes);
    this.files.delete(from);
  };

  /** The files that a rename or a move wrote over and that are a copy or a file that was put aside: there must be none, ever. */
  replacedBackups(): string[] {
    return this.replaced.filter((name) => /\.(?:bak|old)$/i.test(name));
  }

  names(): string[] {
    return [...this.files.keys()]
      .filter((path) => dirname(path) === DIR)
      .map((one) => basename(one))
      .sort();
  }

  content(name: string): string {
    return asText(this.files.get(join(DIR, name)) ?? null);
  }

  /** Puts the bytes at the path, as a rename does: what was there is gone, and that is counted. */
  private place(path: string, bytes: Uint8Array): void {
    if (this.files.has(path)) this.replaced.push(short(path));
    this.files.set(path, bytes);
  }

  private act(op: Op, path: string, line: string): void {
    this.log.push(line);
    const hit = this.failures.find(
      (one) => one.op === op && one.left > 0 && (one.on === null || path.includes(one.on)),
    );
    if (hit === undefined) return;
    hit.left -= 1;
    raise(hit.error);
  }

  readFileSync(path: string): Uint8Array {
    this.act('readFileSync', path, `readFileSync ${short(path)}`);
    const bytes = this.files.get(path);
    if (bytes === undefined) throw errno('ENOENT');
    return new Uint8Array(bytes);
  }

  readdirSync(path: string): string[] {
    this.act('readdirSync', path, `readdirSync ${short(path)}`);
    if (!this.folders.has(path)) throw errno('ENOENT');
    return [...this.files.keys()]
      .filter((one) => dirname(one) === path)
      .map((one) => basename(one));
  }

  renameSync(from: string, to: string): void {
    this.act('renameSync', from, `renameSync ${short(from)} -> ${short(to)}`);
    const bytes = this.files.get(from);
    if (bytes === undefined) throw errno('ENOENT');
    this.files.delete(from);
    this.place(to, bytes);
  }

  unlinkSync(path: string): void {
    this.act('unlinkSync', path, `unlinkSync ${short(path)}`);
    if (!this.files.delete(path)) throw errno('ENOENT');
  }

  mkdir(path: string, options: { recursive: true; mode: number }): Promise<unknown> {
    return this.later('mkdir', path, () => {
      this.act('mkdir', path, `mkdir ${short(path)} ${options.mode.toString(8)}`);
      this.made.push({ path, recursive: options.recursive, mode: options.mode });
      this.folders.add(path);
      return undefined;
    });
  }

  open(path: string, flags: 'wx', mode: number): Promise<DiskHandle> {
    return this.later('open', path, () => {
      this.act('open', path, `open ${short(path)} ${flags} ${mode.toString(8)}`);
      if (!this.folders.has(dirname(path))) throw errno('ENOENT');
      if (this.files.has(path)) throw errno('EEXIST');
      this.files.set(path, new Uint8Array());
      return {
        writeFile: (data: Uint8Array) =>
          this.later('writeFile', path, () => {
            this.act('writeFile', path, `writeFile ${short(path)} ${data.length}`);
            this.files.set(path, new Uint8Array(data));
          }),
        sync: () => this.later('sync', path, () => this.act('sync', path, `sync ${short(path)}`)),
        close: () =>
          this.later('close', path, () => this.act('close', path, `close ${short(path)}`)),
      };
    });
  }

  rename(from: string, to: string): Promise<void> {
    return this.later('rename', from, () => {
      this.act('rename', from, `rename ${short(from)} -> ${short(to)}`);
      const bytes = this.files.get(from);
      if (bytes === undefined) throw errno('ENOENT');
      this.place(to, bytes);
      this.files.delete(from);
    });
  }

  unlink(path: string): Promise<void> {
    return this.later('unlink', path, () => {
      this.act('unlink', path, `unlink ${short(path)}`);
      if (!this.files.delete(path)) throw errno('ENOENT');
    });
  }

  syncFolder(path: string): Promise<void> {
    return this.later('syncFolder', path, () =>
      this.act('syncFolder', path, `syncFolder ${short(path)}`),
    );
  }

  syncFile(path: string): Promise<void> {
    return this.later('syncFile', path, () => {
      this.act('syncFile', path, `syncFile ${short(path)}`);
      if (!this.files.has(path)) throw errno('ENOENT');
    });
  }

  /** What a real call is: it is done when it is awaited, and its failure is a rejection and not a throw. */
  private async later<T>(op: Op, path: string, action: () => T): Promise<T> {
    await Promise.resolve();
    const hold = this.holds.find(
      (one) => !one.used && one.op === op && (one.on === null || path.includes(one.on)),
    );
    if (hold !== undefined) {
      hold.used = true;
      hold.reached.open();
      await hold.release.promise;
    }
    return action();
  }
}

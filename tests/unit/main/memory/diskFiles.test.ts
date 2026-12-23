import { randomBytes } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMemoryCipher } from '@main/memory/cipher';
import {
  createDiskMemoryFiles,
  type DiskDeps,
  type DiskFs,
  type DiskHandle,
} from '@main/memory/diskFiles';
import { MemoryFile } from '@main/memory/memoryFile';
import { MemoryWriteError, type MemoryFileName } from '@main/memory/ports';
import { MemoryStore } from '@main/memory/store';
import type { SecretCipher } from '@main/services/secureKeys';
import { MovedButNotFlushed } from '@main/system/win32Move';
import type { MemoryItem } from '@shared/memory/types';

const NOW = Date.UTC(2026, 11, 20, 15, 24, 27, 123);
const STAMP = '2026-12-20T15-24-27-123Z';
const DIR = resolve('memory-folder');

const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);
const asText = (bytes: Uint8Array | null): string => Buffer.from(bytes ?? []).toString('utf8');

function raise(reason: unknown): never {
  throw reason;
}

function raised(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('It did not throw.');
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('It was not refused.');
}

/** An error as Node gives one: a code, and a message that holds a path, which must never be passed on. */
function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: open 'C:\\Users\\someone\\memory.bin'`), { code });
}

type Op =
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

const short = (path: string): string => (path === DIR ? '.' : basename(path));

const noop = (): void => undefined;

/** A call that waits when it is reached, until the test lets it go on: what a rename that a program that has the file open has not answered yet is. */
interface Hold {
  op: Op;
  on: string | null;
  reached: () => void;
  gate: Promise<void>;
  used: boolean;
}

/** A file system in memory that records what it is asked, and that fails (or waits) where it is told to. */
class FakeFs implements DiskFs {
  readonly files = new Map<string, Uint8Array>();
  readonly folders = new Set<string>();
  readonly log: string[] = [];
  readonly made: Array<{ path: string; recursive: boolean; mode: number }> = [];
  private readonly failures: Array<{ op: Op; error: unknown; on: string | null; left: number }> =
    [];
  private readonly holds: Hold[] = [];

  fail(op: Op, error: unknown, options: { on?: string; times?: number } = {}): void {
    this.failures.push({ op, error, on: options.on ?? null, left: options.times ?? Infinity });
  }

  /**
   * The next call of `op` (on a path that holds `on`, when that is given) waits, once it was made and logged, until `release` is called; `reached` is settled
   * when it waits. Only `writeFile`, `sync` and `rename` can wait.
   */
  hold(op: Op, on?: string): { reached: Promise<void>; release: () => void } {
    let reach = noop;
    let release = noop;
    const reached = new Promise<void>((done) => {
      reach = done;
    });
    const gate = new Promise<void>((done) => {
      release = done;
    });
    this.holds.push({ op, on: on ?? null, reached: reach, gate, used: false });
    return { reached, release };
  }

  private async waitIfHeld(op: Op, path: string): Promise<void> {
    const hold = this.holds.find(
      (one) => !one.used && one.op === op && (one.on === null || path.includes(one.on)),
    );
    if (hold === undefined) return;
    hold.used = true;
    hold.reached();
    await hold.gate;
  }

  /** What was asked of the move that is on the disk when it returns: every try, with the whole paths. */
  readonly moves: Array<{ from: string; to: string }> = [];

  /** That move (MoveFileExW with write-through on Windows): the file is put over the target in one step, and it throws where it is told to. */
  readonly moveThrough = (from: string, to: string): void => {
    this.moves.push({ from, to });
    this.act('moveThrough', from, `moveThrough ${short(from)} -> ${short(to)}`);
    const bytes = this.files.get(from);
    if (bytes === undefined) throw errno('ENOENT');
    this.files.set(to, bytes);
    this.files.delete(from);
  };

  seed(name: string, value: string): void {
    this.folders.add(DIR);
    this.files.set(join(DIR, name), utf8(value));
  }

  names(): string[] {
    return [...this.files.keys()]
      .filter((path) => dirname(path) === DIR)
      .map((p) => basename(p))
      .sort();
  }

  content(name: string): string {
    return asText(this.files.get(join(DIR, name)) ?? null);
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
    if (!this.folders.has(from)) throw errno('ENOENT');
    this.folders.delete(from);
    this.folders.add(to);
    for (const [path, bytes] of [...this.files]) {
      if (dirname(path) !== from) continue;
      this.files.delete(path);
      this.files.set(join(to, basename(path)), bytes);
    }
  }

  unlinkSync(path: string): void {
    this.act('unlinkSync', path, `unlinkSync ${short(path)}`);
    if (!this.files.delete(path)) throw errno('ENOENT');
  }

  mkdir(path: string, options: { recursive: true; mode: number }): Promise<unknown> {
    return this.later(() => {
      this.act('mkdir', path, `mkdir ${short(path)} ${options.mode.toString(8)}`);
      this.made.push({ path, recursive: options.recursive, mode: options.mode });
      this.folders.add(path);
      return undefined;
    });
  }

  open(path: string, flags: 'wx', mode: number): Promise<DiskHandle> {
    return this.later(() => {
      this.act('open', path, `open ${short(path)} ${flags} ${mode.toString(8)}`);
      if (!this.folders.has(dirname(path))) throw errno('ENOENT');
      if (this.files.has(path)) throw errno('EEXIST');
      this.files.set(path, new Uint8Array());
      return {
        // As a file that was removed while it is open: the bytes go where nobody finds them, and the name that is not there any more is the rename's to say.
        writeFile: (data: Uint8Array) =>
          this.later(async () => {
            this.act('writeFile', path, `writeFile ${short(path)} ${data.length}`);
            await this.waitIfHeld('writeFile', path);
            if (this.files.has(path)) this.files.set(path, new Uint8Array(data));
          }),
        sync: () =>
          this.later(async () => {
            this.act('sync', path, `sync ${short(path)}`);
            await this.waitIfHeld('sync', path);
          }),
        close: () => this.later(() => this.act('close', path, `close ${short(path)}`)),
      };
    });
  }

  rename(from: string, to: string): Promise<void> {
    return this.later(async () => {
      this.act('rename', from, `rename ${short(from)} -> ${short(to)}`);
      await this.waitIfHeld('rename', from);
      const bytes = this.files.get(from);
      if (bytes === undefined) throw errno('ENOENT');
      this.files.set(to, bytes);
      this.files.delete(from);
    });
  }

  unlink(path: string): Promise<void> {
    return this.later(() => {
      this.act('unlink', path, `unlink ${short(path)}`);
      if (!this.files.delete(path)) throw errno('ENOENT');
    });
  }

  syncFolder(path: string): Promise<void> {
    return this.later(() => this.act('syncFolder', path, `syncFolder ${short(path)}`));
  }

  syncFile(path: string): Promise<void> {
    return this.later(() => {
      this.act('syncFile', path, `syncFile ${short(path)}`);
      if (!this.files.has(path)) throw errno('ENOENT');
    });
  }

  /** What a real call is: it is done when it is awaited, and its failure is a rejection and not a throw. */
  private async later<T>(action: () => T | Promise<T>): Promise<T> {
    await Promise.resolve();
    return action();
  }
}

/** A `safeStorage` whose sealed texts only the same user can open. */
class XorSafeStorage implements SecretCipher {
  otherUser = false;

  isEncryptionAvailable(): boolean {
    return true;
  }

  encryptString(plain: string): Buffer {
    return Buffer.concat([
      Buffer.from('v10'),
      Buffer.from(plain, 'utf8').map((byte) => byte ^ 0x2a),
    ]);
  }

  decryptString(encrypted: Buffer): string {
    if (this.otherUser || !encrypted.subarray(0, 3).equals(Buffer.from('v10'))) {
      throw new Error('Error while decrypting the ciphertext');
    }
    return Buffer.from(encrypted.subarray(3).map((byte) => byte ^ 0x2a)).toString('utf8');
  }
}

type Durable = (fs: FakeFs) => DiskDeps['durableMove'];

/** The move of Windows that is on the disk when it returns, as the fake file system makes it. */
const withMove: Durable = (fs) => () => Promise.resolve(fs.moveThrough);

function make(
  platform: NodeJS.Platform = 'linux',
  options: { onSleep?: () => void; durableMove?: Durable } = {},
) {
  const fs = new FakeFs();
  const sleeps: number[] = [];
  let draws = 0;
  const files = createDiskMemoryFiles(DIR, {
    fs,
    sleep: (ms) => {
      sleeps.push(ms);
      options.onSleep?.();
      return Promise.resolve();
    },
    random: (bytes) => {
      draws += 1;
      return new Uint8Array(bytes).fill(draws);
    },
    now: () => NOW,
    platform,
    durableMove: options.durableMove?.(fs),
  });
  return { fs, files, sleeps };
}

/** The name of the temporary file of the n-th write of the file `name`. */
const temp = (name: MemoryFileName, n = 1): string =>
  `${name}.${n.toString(16).padStart(2, '0').repeat(6)}.tmp`;

describe('createDiskMemoryFiles', () => {
  describe('read', () => {
    it('gives the bytes of the file', () => {
      const { fs, files } = make();
      fs.seed('memory.bin', 'the bytes');
      expect(asText(files.read('memory.bin'))).toBe('the bytes');
      expect(fs.log).toEqual(['readFileSync memory.bin']);
    });

    it('gives null, and not an error, when there is no file or no folder', () => {
      const { files } = make();
      expect(files.read('memory.bin')).toBeNull();
      expect(files.read('memory.key')).toBeNull();
    });

    it.each(['EACCES', 'EPERM', 'EBUSY', 'EISDIR', 'ENOTDIR', 'EIO', 'EMFILE'])(
      'throws the error as it is when the read says %s, and does not say that there is nothing',
      (code) => {
        const { fs, files } = make();
        fs.seed('memory.bin', 'x');
        const failure = errno(code);
        fs.fail('readFileSync', failure);
        expect(raised(() => files.read('memory.bin'))).toBe(failure);
      },
    );

    it('reads the file of the folder that it was given, whatever the way that the folder is written', () => {
      const fs = new FakeFs();
      fs.seed('memory.key', 'key');
      const files = createDiskMemoryFiles('memory-folder/', { fs });
      expect(asText(files.read('memory.key'))).toBe('key');
    });
  });

  describe('write', () => {
    it('makes the folder, writes a temporary file in it, flushes and closes it, puts it in place over the file, and flushes the folder', async () => {
      const { fs, files } = make();
      await files.write('memory.bin', utf8('abc'));
      expect(fs.log).toEqual([
        'mkdir . 700',
        `open ${temp('memory.bin')} wx 600`,
        `writeFile ${temp('memory.bin')} 3`,
        `sync ${temp('memory.bin')}`,
        `close ${temp('memory.bin')}`,
        `rename ${temp('memory.bin')} -> memory.bin`,
        'syncFolder .',
      ]);
      expect(fs.names()).toEqual(['memory.bin']);
      expect(fs.content('memory.bin')).toBe('abc');
    });

    it('does not flush the folder on Windows, where a folder cannot be opened', async () => {
      const { fs, files } = make('win32');
      fs.fail('syncFolder', errno('EISDIR'));
      await files.write('memory.key', utf8('abc'));
      expect(fs.log).not.toContain('syncFolder .');
      expect(fs.content('memory.key')).toBe('abc');
    });

    // p5-code-review P0 #6: Windows has no way to flush a folder from Node, and the rename that puts a file in place is a change of the name of the file in the log of the volume. Said "Forgotten"
    // with the old file still the one that a power loss brings back is the worst of it, so the file that was put in place is flushed after the rename. That is the best that Node alone can do, and
    // it is no promise that the rename itself is on the disk (c-win 055945 F1): where Windows has the move that is on the disk when it returns (`durableMove`), that move is what is used.
    it('flushes the file that it put in place on Windows, after the rename and before it says that it wrote, as it flushes the folder elsewhere', async () => {
      const { fs, files } = make('win32');
      await files.write('memory.bin', utf8('abc'));
      expect(fs.log).toEqual([
        'mkdir . 700',
        `open ${temp('memory.bin')} wx 600`,
        `writeFile ${temp('memory.bin')} 3`,
        `sync ${temp('memory.bin')}`,
        `close ${temp('memory.bin')}`,
        `rename ${temp('memory.bin')} -> memory.bin`,
        'syncFile memory.bin',
      ]);
    });

    it('does not flush the file where the folder is flushed', async () => {
      const { fs, files } = make();
      await files.write('memory.bin', utf8('abc'));
      expect(fs.log.filter((line) => line.startsWith('syncFile'))).toEqual([]);
    });

    it('makes the folder, and the folders above it, private to the user', async () => {
      const { fs, files } = make();
      await files.write('memory.key', utf8('abc'));
      expect(fs.made).toEqual([{ path: DIR, recursive: true, mode: 0o700 }]);
    });

    it('replaces the file that is there, and never deletes it first', async () => {
      const { fs, files } = make();
      fs.seed('memory.bin', 'the old');
      await files.write('memory.bin', utf8('the new'));
      expect(fs.content('memory.bin')).toBe('the new');
      expect(fs.log.filter((line) => line.startsWith('unlink'))).toEqual([]);
      expect(fs.names()).toEqual(['memory.bin']);
    });

    it('writes each of the two files under its own name, and leaves the other as it is', async () => {
      const { fs, files } = make();
      await files.write('memory.key', utf8('the key'));
      await files.write('memory.bin', utf8('the memory'));
      expect(fs.content('memory.key')).toBe('the key');
      expect(fs.content('memory.bin')).toBe('the memory');
      expect(fs.names()).toEqual(['memory.bin', 'memory.key']);
    });

    it('uses a new name for the temporary file at every write', async () => {
      const { fs, files } = make();
      await files.write('memory.bin', utf8('1'));
      await files.write('memory.bin', utf8('2'));
      const opened = fs.log.filter((line) => line.startsWith('open '));
      expect(opened).toHaveLength(2);
      expect(new Set(opened.map((line) => line.split(' ')[1])).size).toBe(2);
      expect(
        opened.every((line) => /^open memory\.bin\.[0-9a-f]{12}\.tmp wx 600$/.test(line)),
      ).toBe(true);
    });

    it('writes into the folder that it was given, whatever the way that the folder is written', async () => {
      const fs = new FakeFs();
      const files = createDiskMemoryFiles('memory-folder/', { fs, platform: 'win32' });
      await files.write('memory.key', utf8('key'));
      expect(fs.content('memory.key')).toBe('key');
    });

    describe('when it fails before the file is put in place', () => {
      const stages: Array<[string, Op, string[]]> = [
        ['the folder cannot be made', 'mkdir', ['mkdir . 700']],
        [
          'the temporary file cannot be created',
          'open',
          ['mkdir . 700', `open ${temp('memory.bin')} wx 600`],
        ],
        [
          'the bytes cannot be written',
          'writeFile',
          [
            'mkdir . 700',
            `open ${temp('memory.bin')} wx 600`,
            `writeFile ${temp('memory.bin')} 7`,
            `close ${temp('memory.bin')}`,
            `unlink ${temp('memory.bin')}`,
          ],
        ],
        [
          'the file cannot be flushed',
          'sync',
          [
            'mkdir . 700',
            `open ${temp('memory.bin')} wx 600`,
            `writeFile ${temp('memory.bin')} 7`,
            `sync ${temp('memory.bin')}`,
            `close ${temp('memory.bin')}`,
            `unlink ${temp('memory.bin')}`,
          ],
        ],
        [
          'the file cannot be closed',
          'close',
          [
            'mkdir . 700',
            `open ${temp('memory.bin')} wx 600`,
            `writeFile ${temp('memory.bin')} 7`,
            `sync ${temp('memory.bin')}`,
            `close ${temp('memory.bin')}`,
            `close ${temp('memory.bin')}`,
            `unlink ${temp('memory.bin')}`,
          ],
        ],
      ];

      it.each(stages)(
        'says that it could not, with the code and not the path, and leaves no file and the old file, when %s',
        async (_what, op, expected) => {
          const { fs, files } = make();
          fs.seed('memory.bin', 'the old');
          fs.fail(op, errno('ENOSPC'));
          const error = await rejection(files.write('memory.bin', utf8('the new')));
          expect(error).toBeInstanceOf(MemoryWriteError);
          expect(error).toMatchObject({ kind: 'io' });
          expect((error as Error).message).toContain('memory.bin');
          expect((error as Error).message).toContain('ENOSPC');
          expect((error as Error).message).not.toMatch(/someone|Users/);
          expect(fs.log).toEqual(expected);
          expect(fs.names()).toEqual(['memory.bin']);
          expect(fs.content('memory.bin')).toBe('the old');
        },
      );

      it('does not delete a file that it did not make, when the name of the temporary file is taken', async () => {
        const { fs, files } = make();
        fs.seed(temp('memory.bin'), 'a file of someone else');
        const error = await rejection(files.write('memory.bin', utf8('x')));
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain('EEXIST');
        expect(fs.log.filter((line) => line.startsWith('unlink'))).toEqual([]);
        expect(fs.content(temp('memory.bin'))).toBe('a file of someone else');
      });

      it('says the first thing that went wrong, when removing the temporary file fails too', async () => {
        const { fs, files } = make();
        fs.fail('writeFile', errno('ENOSPC'));
        fs.fail('unlink', errno('EBUSY'));
        const error = await rejection(files.write('memory.bin', utf8('x')));
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain('ENOSPC');
        expect((error as Error).message).not.toContain('EBUSY');
      });

      it('says that it could not, with no code, when the failure has none', async () => {
        const { fs, files } = make();
        fs.fail('mkdir', new Error('no code at all'));
        const error = await rejection(files.write('memory.bin', utf8('x')));
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain('no code');
        expect((error as Error).message).not.toContain('no code at all');
      });

      it('does not try again when the folder cannot be made, even with a code that is also the one of a file in use', async () => {
        const { fs, files, sleeps } = make();
        fs.fail('mkdir', errno('EPERM'));
        await rejection(files.write('memory.bin', utf8('x')));
        expect(sleeps).toEqual([]);
        expect(fs.log).toEqual(['mkdir . 700']);
      });
    });

    describe('when Windows says that a program has the file open', () => {
      const attempts = (fs: FakeFs): number =>
        fs.log.filter((line) => line.startsWith('rename ')).length;

      it.each(['EPERM', 'EBUSY', 'EACCES'])(
        'tries the rename again after %s, with waits that grow, and puts the file in place',
        async (code) => {
          const { fs, files, sleeps } = make();
          fs.seed('memory.bin', 'the old');
          fs.fail('rename', errno(code), { times: 2 });
          await files.write('memory.bin', utf8('the new'));
          expect(attempts(fs)).toBe(3);
          expect(sleeps).toEqual([20, 40]);
          expect(fs.content('memory.bin')).toBe('the new');
          expect(fs.names()).toEqual(['memory.bin']);
          expect(fs.log.filter((line) => line.startsWith('unlink'))).toEqual([]);
        },
      );

      it('writes the temporary file once, and not again at every try', async () => {
        const { fs, files } = make();
        fs.fail('rename', errno('EBUSY'), { times: 3 });
        await files.write('memory.bin', utf8('x'));
        for (const op of ['mkdir', 'open', 'writeFile', 'sync', 'close']) {
          expect(
            fs.log.filter((line) => line.startsWith(`${op} `)),
            op,
          ).toHaveLength(1);
        }
      });

      it('puts the file in place at the last try that it makes', async () => {
        const { fs, files, sleeps } = make();
        fs.fail('rename', errno('EPERM'), { times: 7 });
        await files.write('memory.bin', utf8('the new'));
        expect(attempts(fs)).toBe(8);
        expect(sleeps).toEqual([20, 40, 80, 160, 320, 320, 320]);
        expect(fs.content('memory.bin')).toBe('the new');
      });

      it('gives up after eight tries, removes the temporary file, and leaves the old file as it was', async () => {
        const { fs, files, sleeps } = make();
        fs.seed('memory.bin', 'the old');
        fs.fail('rename', errno('EPERM'));
        const error = await rejection(files.write('memory.bin', utf8('the new')));
        expect(error).toBeInstanceOf(MemoryWriteError);
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain('EPERM');
        expect(attempts(fs)).toBe(8);
        expect(sleeps).toEqual([20, 40, 80, 160, 320, 320, 320]);
        expect(fs.log.filter((line) => line.startsWith('unlink'))).toEqual([
          `unlink ${temp('memory.bin')}`,
        ]);
        expect(fs.names()).toEqual(['memory.bin']);
        expect(fs.content('memory.bin')).toBe('the old');
        expect(fs.log).not.toContain('syncFolder .');
      });

      it('gives up at once, and does not wait, when the failure is not of the kinds that pass', async () => {
        for (const code of ['ENOSPC', 'EIO', 'ENOENT', 'EXDEV', 'EISDIR', 'ENOTEMPTY', 'EROFS']) {
          const { fs, files, sleeps } = make();
          fs.fail('rename', errno(code));
          const error = await rejection(files.write('memory.bin', utf8('x')));
          expect(error, code).toMatchObject({ kind: 'io' });
          expect(attempts(fs), code).toBe(1);
          expect(sleeps, code).toEqual([]);
          expect(fs.names(), code).toEqual([]);
        }
      });

      it('gives up at once when the failure has no code', async () => {
        const { fs, files, sleeps } = make();
        fs.fail('rename', 'a text, and no error');
        expect(await rejection(files.write('memory.bin', utf8('x')))).toMatchObject({ kind: 'io' });
        expect(attempts(fs)).toBe(1);
        expect(sleeps).toEqual([]);
      });

      it('says the last failure, when it ends with another than the one that it began with', async () => {
        const { fs, files } = make();
        fs.fail('rename', errno('EBUSY'), { times: 2 });
        fs.fail('rename', errno('ENOSPC'));
        const error = await rejection(files.write('memory.bin', utf8('x')));
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain('ENOSPC');
        expect(attempts(fs)).toBe(3);
      });
    });

    // p5 delta code review, #6 (P1): a private session keeps nothing and forgets nothing, but the check was made before the file was staged, and a
    // rename that is tried again while a program has the old file open can take more than a second: a private session that began meanwhile
    // saw the file replaced. The one who writes is asked right before each try to put the file in place.
    describe('when the one who writes says no before the file is put in place', () => {
      const attempts = (fs: FakeFs): number =>
        fs.log.filter((line) => line.startsWith('rename ')).length;

      it('asks before the first try, puts nothing in place, removes the temporary file and leaves the old file as it was', async () => {
        const { fs, files, sleeps } = make();
        fs.seed('memory.bin', 'the old');
        const error = await rejection(files.write('memory.bin', utf8('the new'), () => false));
        expect(error).toBeInstanceOf(MemoryWriteError);
        expect(error).toMatchObject({ kind: 'refused' });
        expect(attempts(fs)).toBe(0);
        expect(sleeps).toEqual([]);
        expect(fs.log.filter((line) => line.startsWith('unlink'))).toEqual([
          `unlink ${temp('memory.bin')}`,
        ]);
        expect(fs.names()).toEqual(['memory.bin']);
        expect(fs.content('memory.bin')).toBe('the old');
        expect(fs.log).not.toContain('syncFolder .');
      });

      it('asks again before every try that follows a wait, and does not try again once it said no', async () => {
        const { fs, files, sleeps } = make();
        fs.seed('memory.bin', 'the old');
        fs.fail('rename', errno('EBUSY'), { times: 5 });
        let asked = 0;
        const error = await rejection(
          files.write('memory.bin', utf8('the new'), () => {
            asked += 1;
            return asked < 3;
          }),
        );
        expect(error).toMatchObject({ kind: 'refused' });
        expect(asked).toBe(3);
        expect(attempts(fs)).toBe(2);
        expect(sleeps).toEqual([20, 40]);
        expect(fs.names()).toEqual(['memory.bin']);
        expect(fs.content('memory.bin')).toBe('the old');
        expect(fs.log.filter((line) => line.startsWith('unlink'))).toEqual([
          `unlink ${temp('memory.bin')}`,
        ]);
      });

      it('is asked once for every try, and puts the file in place when it keeps saying yes', async () => {
        const { fs, files } = make();
        fs.seed('memory.bin', 'the old');
        fs.fail('rename', errno('EBUSY'), { times: 2 });
        let asked = 0;
        await files.write('memory.bin', utf8('the new'), () => {
          asked += 1;
          return true;
        });
        expect(asked).toBe(3);
        expect(attempts(fs)).toBe(3);
        expect(fs.content('memory.bin')).toBe('the new');
        expect(fs.names()).toEqual(['memory.bin']);
      });
    });

    describe('when it fails after the file is put in place', () => {
      it('says that it is not known whether it is kept, when the folder cannot be flushed, and the file is in place', async () => {
        const { fs, files } = make();
        fs.seed('memory.bin', 'the old');
        fs.fail('syncFolder', errno('EIO'));
        const error = await rejection(files.write('memory.bin', utf8('the new')));
        expect(error).toBeInstanceOf(MemoryWriteError);
        expect(error).toMatchObject({ kind: 'unknown-outcome' });
        expect((error as Error).message).toContain('EIO');
        expect((error as Error).message).not.toMatch(/someone|Users/);
        expect(fs.content('memory.bin')).toBe('the new');
        expect(fs.names()).toEqual(['memory.bin']);
      });

      it('does not say that it is not known, nor flush the folder, when the file could not be put in place', async () => {
        const { fs, files } = make();
        fs.fail('rename', errno('ENOSPC'));
        fs.fail('syncFolder', errno('EIO'));
        expect(await rejection(files.write('memory.bin', utf8('x')))).toMatchObject({ kind: 'io' });
        expect(fs.log).not.toContain('syncFolder .');
      });

      it('says that it is not known whether it is kept, on Windows, when the file that was put in place cannot be flushed, and the file is in place', async () => {
        const { fs, files } = make('win32');
        fs.seed('memory.bin', 'the old');
        fs.fail('syncFile', errno('EIO'));
        const error = await rejection(files.write('memory.bin', utf8('the new')));
        expect(error).toBeInstanceOf(MemoryWriteError);
        expect(error).toMatchObject({ kind: 'unknown-outcome' });
        expect((error as Error).message).toContain('EIO');
        expect((error as Error).message).not.toMatch(/someone|Users/);
        expect(fs.content('memory.bin')).toBe('the new');
        expect(fs.names()).toEqual(['memory.bin']);
      });

      it('flushes the file again, on Windows, while a program has it open, with the waits that the rename has, and goes on when it is flushed', async () => {
        const { fs, files, sleeps } = make('win32');
        fs.fail('syncFile', errno('EBUSY'), { times: 2 });
        await files.write('memory.bin', utf8('abc'));
        expect(fs.log.filter((line) => line.startsWith('syncFile'))).toHaveLength(3);
        expect(sleeps).toEqual([20, 40]);
        expect(fs.content('memory.bin')).toBe('abc');
      });

      it('says that it is not known, on Windows, when the file stays open for the whole of the waits, and does not wait for any other failure', async () => {
        const busy = make('win32');
        busy.fs.fail('syncFile', errno('EBUSY'));
        expect(await rejection(busy.files.write('memory.bin', utf8('x')))).toMatchObject({
          kind: 'unknown-outcome',
        });
        expect(busy.fs.log.filter((line) => line.startsWith('syncFile'))).toHaveLength(8);
        expect(busy.sleeps).toEqual([20, 40, 80, 160, 320, 320, 320]);

        const other = make('win32');
        other.fs.fail('syncFile', errno('ENOSPC'));
        expect(await rejection(other.files.write('memory.bin', utf8('x')))).toMatchObject({
          kind: 'unknown-outcome',
        });
        expect(other.fs.log.filter((line) => line.startsWith('syncFile'))).toHaveLength(1);
        expect(other.sleeps).toEqual([]);
      });

      it('does not flush the file on Windows when it could not be put in place', async () => {
        const { fs, files } = make('win32');
        fs.fail('rename', errno('ENOSPC'));
        expect(await rejection(files.write('memory.bin', utf8('x')))).toMatchObject({ kind: 'io' });
        expect(fs.log.filter((line) => line.startsWith('syncFile'))).toEqual([]);
      });
    });
  });

  describe('moveAside', () => {
    it('renames the whole folder, in one step, to a name with the time, and deletes nothing', async () => {
      const { fs, files } = make();
      await files.write('memory.key', utf8('key'));
      await files.write('memory.bin', utf8('memory'));
      fs.log.length = 0;
      files.moveAside();
      expect(fs.log).toEqual([`renameSync . -> ${basename(DIR)}.${STAMP}.old`]);
      expect(fs.folders.has(`${DIR}.${STAMP}.old`)).toBe(true);
      expect(fs.folders.has(DIR)).toBe(false);
      expect(asText(fs.files.get(join(`${DIR}.${STAMP}.old`, 'memory.bin')) ?? null)).toBe(
        'memory',
      );
      expect(asText(fs.files.get(join(`${DIR}.${STAMP}.old`, 'memory.key')) ?? null)).toBe('key');
      expect(fs.names()).toEqual([]);
    });

    it('makes a name without a colon, which Windows does not allow in one', () => {
      const { fs, files } = make();
      fs.seed('memory.bin', 'x');
      files.moveAside();
      const name = basename([...fs.folders].find((folder) => folder !== DIR) ?? '');
      expect(name).toBe(`${basename(DIR)}.${STAMP}.old`);
      expect(name).not.toMatch(/[:]/);
    });

    it('finds nothing at the next read, and makes the folder again at the next write', async () => {
      const { fs, files } = make();
      await files.write('memory.bin', utf8('x'));
      files.moveAside();
      expect(files.read('memory.bin')).toBeNull();
      await files.write('memory.bin', utf8('y'));
      expect(fs.content('memory.bin')).toBe('y');
      expect(fs.log.filter((line) => line.startsWith('mkdir'))).toHaveLength(2);
    });

    it('does nothing, and does not fail, when there is no folder', () => {
      const { fs, files } = make();
      expect(() => files.moveAside()).not.toThrow();
      expect(fs.log).toEqual([`renameSync . -> ${basename(DIR)}.${STAMP}.old`]);
      expect(fs.folders.size).toBe(0);
    });

    it.each(['EPERM', 'EBUSY', 'EACCES', 'EIO'])(
      'throws the error as it is, and does not try again, when the rename says %s',
      (code) => {
        const { fs, files } = make();
        fs.seed('memory.bin', 'x');
        const failure = errno(code);
        fs.fail('renameSync', failure);
        expect(raised(() => files.moveAside())).toBe(failure);
        expect(fs.log.filter((line) => line.startsWith('renameSync'))).toHaveLength(1);
        expect(fs.content('memory.bin')).toBe('x');
      },
    );
  });

  describe('removeStale', () => {
    it('removes the temporary files that it made, of both files, and nothing else', () => {
      const { fs, files } = make();
      for (const name of [
        temp('memory.bin', 3),
        temp('memory.key', 200),
        'memory.bin',
        'memory.key',
        'notes.tmp',
        'memory.bin.tmp',
        'memory.bin.0123456789a.tmp',
        'memory.bin.0123456789abc.tmp',
        'memory.bin.0123456789AB.tmp',
        'memory.bin.zzzzzzzzzzzz.tmp',
        'memory.old.0123456789ab.tmp',
        'xmemory.bin.0123456789ab.tmp',
        'memory.bin.0123456789ab.tmp.bak',
      ]) {
        fs.seed(name, 'x');
      }
      files.removeStale();
      expect(fs.names()).toEqual(
        [
          'memory.bin',
          'memory.key',
          'notes.tmp',
          'memory.bin.tmp',
          'memory.bin.0123456789a.tmp',
          'memory.bin.0123456789abc.tmp',
          'memory.bin.0123456789AB.tmp',
          'memory.bin.zzzzzzzzzzzz.tmp',
          'memory.old.0123456789ab.tmp',
          'xmemory.bin.0123456789ab.tmp',
          'memory.bin.0123456789ab.tmp.bak',
        ].sort(),
      );
    });

    it('removes the temporary file that a write that was cut off left behind', async () => {
      const { fs, files } = make();
      fs.fail('rename', errno('ENOSPC'), { times: 1 });
      fs.fail('unlink', errno('EBUSY'), { times: 1 });
      await rejection(files.write('memory.bin', utf8('x')));
      expect(fs.names()).toEqual([temp('memory.bin')]);
      files.removeStale();
      expect(fs.names()).toEqual([]);
    });

    it('does nothing, and does not fail, when there is no folder', () => {
      const { fs, files } = make();
      expect(() => files.removeStale()).not.toThrow();
      expect(fs.log).toEqual(['readdirSync .']);
    });

    it.each(['EACCES', 'EPERM', 'ENOTDIR'])(
      'throws the error as it is when the folder cannot be listed: %s',
      (code) => {
        const { fs, files } = make();
        fs.seed(temp('memory.bin'), 'x');
        const failure = errno(code);
        fs.fail('readdirSync', failure);
        expect(raised(() => files.removeStale())).toBe(failure);
        expect(fs.names()).toEqual([temp('memory.bin')]);
      },
    );

    it('removes the rest, and then throws the first error, when one file cannot be removed', () => {
      const { fs, files } = make();
      for (const name of [temp('memory.bin', 1), temp('memory.bin', 2), temp('memory.key', 3)]) {
        fs.seed(name, 'x');
      }
      const first = errno('EBUSY');
      fs.fail('unlinkSync', first, { on: temp('memory.bin', 1) });
      fs.fail('unlinkSync', errno('EPERM'), { on: temp('memory.key', 3) });
      expect(raised(() => files.removeStale())).toBe(first);
      expect(fs.names()).toEqual([temp('memory.bin', 1), temp('memory.key', 3)]);
    });

    it('does not fail when a file is gone by the time that it is removed', () => {
      const { fs, files } = make();
      fs.seed(temp('memory.bin'), 'x');
      fs.fail('unlinkSync', errno('ENOENT'));
      expect(() => files.removeStale()).not.toThrow();
    });
  });

  // c-cor 042713 F2 (P1): the look at the memory that cleans up (`store.view()` comes to `removeStale`) took every file that is named like a temporary file of the memory for
  // what a write that was cut off left behind, the file of a write that waits for a program that has the old file open among them: the rename that came next found no file, and
  // a write that was answered lost its bytes.
  describe('while a write is under way', () => {
    it('does not remove its temporary file, removes what a write that was cut off left behind, and the write puts its file in place when the rename goes on', async () => {
      const { fs, files } = make();
      fs.seed('memory.bin', 'the old');
      fs.seed(temp('memory.bin', 255), 'what a write that was cut off left');
      const held = fs.hold('rename');
      const writing = files.write('memory.bin', utf8('the new'));
      await held.reached;
      files.removeStale();
      expect(fs.names()).toEqual(['memory.bin', temp('memory.bin')].sort());
      held.release();
      await writing;
      expect(fs.content('memory.bin')).toBe('the new');
      expect(fs.names()).toEqual(['memory.bin']);
    });

    it('keeps the temporary files of two writes that are under way at once, and the end of one does not give back the name of the other', async () => {
      const { fs, files } = make();
      const keyHeld = fs.hold('rename', 'memory.key');
      const binHeld = fs.hold('rename', 'memory.bin');
      const writingKey = files.write('memory.key', utf8('the key'));
      const writingBin = files.write('memory.bin', utf8('the memory'));
      await Promise.all([keyHeld.reached, binHeld.reached]);
      files.removeStale();
      expect(fs.names()).toEqual([temp('memory.key', 1), temp('memory.bin', 2)].sort());

      keyHeld.release();
      await writingKey;
      files.removeStale();
      expect(fs.names()).toEqual(['memory.key', temp('memory.bin', 2)].sort());

      binHeld.release();
      await writingBin;
      expect(fs.names()).toEqual(['memory.bin', 'memory.key']);
      expect(fs.content('memory.key')).toBe('the key');
      expect(fs.content('memory.bin')).toBe('the memory');

      // Both writes are over: a file that has their names is a leftover now.
      fs.seed(temp('memory.key', 1), 'a leftover');
      fs.seed(temp('memory.bin', 2), 'a leftover');
      files.removeStale();
      expect(fs.names()).toEqual(['memory.bin', 'memory.key']);
    });

    it('does not remove the temporary file while the write waits to try the rename again, however often the memory is looked at', async () => {
      let look = noop;
      const { fs, files, sleeps } = make('linux', { onSleep: () => look() });
      look = () => files.removeStale();
      fs.seed('memory.bin', 'the old');
      fs.fail('rename', errno('EBUSY'), { times: 3 });
      await files.write('memory.bin', utf8('the new'));
      expect(sleeps).toEqual([20, 40, 80]);
      expect(fs.content('memory.bin')).toBe('the new');
      expect(fs.names()).toEqual(['memory.bin']);
    });

    it.each(['writeFile', 'sync'] as const)(
      'does not remove the temporary file while the write is at %s, before it comes to put the file in place',
      async (op) => {
        const { fs, files } = make();
        const held = fs.hold(op);
        const writing = files.write('memory.bin', utf8('the new'));
        await held.reached;
        files.removeStale();
        expect(fs.names()).toEqual([temp('memory.bin')]);
        held.release();
        await writing;
        expect(fs.content('memory.bin')).toBe('the new');
        expect(fs.names()).toEqual(['memory.bin']);
      },
    );

    it('does not try to remove the file of a write that is under way, and throws the first failure of the others after it tried them all', async () => {
      const { fs, files } = make();
      const stuck = temp('memory.bin', 250);
      const gone = temp('memory.key', 251);
      fs.seed(stuck, 'x');
      fs.seed(gone, 'x');
      const failure = errno('EBUSY');
      fs.fail('unlinkSync', failure, { on: stuck });
      const held = fs.hold('rename');
      const writing = files.write('memory.bin', utf8('the new'));
      await held.reached;
      expect(raised(() => files.removeStale())).toBe(failure);
      expect(fs.log.filter((line) => line.startsWith('unlinkSync'))).toEqual([
        `unlinkSync ${stuck}`,
        `unlinkSync ${gone}`,
      ]);
      expect(fs.names()).toEqual([stuck, temp('memory.bin')].sort());
      held.release();
      await writing;
      expect(fs.names()).toEqual(['memory.bin', stuck].sort());
    });

    describe('gives the name of its temporary file back when it ends, however it ends, so that the next look removes what is left of the file', () => {
      const ends: Array<[string, (fs: FakeFs) => void, string]> = [
        ['the bytes cannot be written', (fs) => fs.fail('writeFile', errno('ENOSPC')), 'io'],
        ['the file cannot be put in place', (fs) => fs.fail('rename', errno('ENOSPC')), 'io'],
        [
          'the file stays in use for all of the waits',
          (fs) => fs.fail('rename', errno('EPERM')),
          'io',
        ],
      ];

      it.each(ends)('when %s', async (_what, setUp, kind) => {
        const { fs, files } = make();
        setUp(fs);
        fs.fail('unlink', errno('EBUSY'));
        expect(await rejection(files.write('memory.bin', utf8('x')))).toMatchObject({ kind });
        expect(fs.names()).toEqual([temp('memory.bin')]);
        files.removeStale();
        expect(fs.names()).toEqual([]);
      });

      it('when the one who writes says no', async () => {
        const { fs, files } = make();
        fs.fail('unlink', errno('EBUSY'));
        expect(await rejection(files.write('memory.bin', utf8('x'), () => false))).toMatchObject({
          kind: 'refused',
        });
        expect(fs.names()).toEqual([temp('memory.bin')]);
        files.removeStale();
        expect(fs.names()).toEqual([]);
      });
    });

    it('lets a write that waits for its rename end as it was answered when the memory is looked at meanwhile, and goes on trying a leftover that cannot be removed at every look', async () => {
      const fs = new FakeFs();
      const leftover = temp('memory.bin', 255);
      fs.seed(leftover, 'an older memory, sealed with the key that is still in place');
      fs.fail('unlinkSync', errno('EBUSY'), { on: leftover, times: 4 });
      let draws = 0;
      const file = new MemoryFile({
        files: createDiskMemoryFiles(DIR, {
          fs,
          sleep: () => Promise.resolve(),
          random: (bytes) => {
            draws += 1;
            return new Uint8Array(bytes).fill(draws);
          },
          now: () => NOW,
          platform: 'linux',
        }),
        cipher: createMemoryCipher(new XorSafeStorage()),
        random: (bytes) => randomBytes(bytes),
      });
      const store = new MemoryStore({
        file,
        newId: () => 'item-000001',
        now: () => NOW,
        enabled: () => true,
        isPrivate: () => false,
      });
      const tried = (): number => fs.log.filter((line) => line === `unlinkSync ${leftover}`).length;

      // The first look cannot remove the leftover (a program has it open), and says so.
      expect(store.view()).toMatchObject({ state: 'absent' });
      expect(tried()).toBe(1);
      expect(file.leftover()).toBe(true);

      // A write waits for the rename of its key, and the page looks at the memory.
      const held = fs.hold('rename', 'memory.key');
      const remembering = store.remember('I like tea');
      await held.reached;
      expect(store.view()).toMatchObject({ state: 'absent' });
      held.release();

      expect(await remembering).toMatchObject({ ok: true });
      expect(fs.names()).toEqual(['memory.bin', 'memory.key', leftover].sort());
      expect(tried()).toBe(4);
      expect(file.leftover()).toBe(true);

      // The next look finds the leftover let go of, and removes it.
      expect(store.view().items.map((item) => item.text)).toEqual(['I like tea']);
      expect(tried()).toBe(5);
      expect(file.leftover()).toBe(false);
      expect(fs.names()).toEqual(['memory.bin', 'memory.key']);
    });
  });

  // c-win 055945 F1 (P1): Node's rename is MoveFileExW with MOVEFILE_REPLACE_EXISTING and without MOVEFILE_WRITE_THROUGH, and the flush of the file that follows it does not flush the entry of the folder
  // that records the rename, so a power loss soon after "Forgotten" could bring the old file back. Where the platform has a move that is on the disk when it returns (`durableMove`: Windows binds
  // MoveFileExW with write-through, see `createDurableMove`), the file is put in place by it and not by the rename, with the tries and the question that the rename has, and nothing is flushed after it.
  describe('when the platform has a move that is on the disk when it returns', () => {
    const moved = (fs: FakeFs): number => fs.moves.length;
    const flushes = (fs: FakeFs): string[] =>
      fs.log.filter((line) => line.startsWith('syncFile') || line.startsWith('syncFolder'));
    const removals = (fs: FakeFs): string[] => fs.log.filter((line) => line.startsWith('unlink'));

    it('puts the file in place with the move and not with the rename, and flushes nothing after it', async () => {
      const { fs, files } = make('win32', { durableMove: withMove });
      fs.seed('memory.bin', 'the old');
      await files.write('memory.bin', utf8('the new'));
      expect(fs.log).toEqual([
        'mkdir . 700',
        `open ${temp('memory.bin')} wx 600`,
        `writeFile ${temp('memory.bin')} 7`,
        `sync ${temp('memory.bin')}`,
        `close ${temp('memory.bin')}`,
        `moveThrough ${temp('memory.bin')} -> memory.bin`,
      ]);
      expect(fs.content('memory.bin')).toBe('the new');
      expect(fs.names()).toEqual(['memory.bin']);
    });

    it('gives the move the temporary file and the file, each by its whole path', async () => {
      const { fs, files } = make('win32', { durableMove: withMove });
      await files.write('memory.key', utf8('the key'));
      expect(fs.moves).toEqual([
        { from: join(DIR, temp('memory.key')), to: join(DIR, 'memory.key') },
      ]);
    });

    it.each(['win32', 'linux', 'darwin'] as const)(
      'flushes neither the folder nor the file after the move, on %s: the move is the flush',
      async (platform) => {
        const { fs, files } = make(platform, { durableMove: withMove });
        await files.write('memory.bin', utf8('x'));
        expect(moved(fs)).toBe(1);
        expect(flushes(fs)).toEqual([]);
      },
    );

    it.each(['EPERM', 'EBUSY', 'EACCES'])(
      'tries the move again after %s, with the waits that the rename has, and the temporary file is where it was meanwhile',
      async (code) => {
        const seen: string[][] = [];
        let look = noop;
        const { fs, files, sleeps } = make('win32', {
          durableMove: withMove,
          onSleep: () => look(),
        });
        look = () => seen.push(fs.names());
        fs.seed('memory.bin', 'the old');
        fs.fail('moveThrough', errno(code), { times: 2 });
        await files.write('memory.bin', utf8('the new'));
        expect(moved(fs)).toBe(3);
        expect(sleeps).toEqual([20, 40]);
        expect(seen).toEqual([
          ['memory.bin', temp('memory.bin')],
          ['memory.bin', temp('memory.bin')],
        ]);
        expect(fs.content('memory.bin')).toBe('the new');
        expect(fs.names()).toEqual(['memory.bin']);
        expect(removals(fs)).toEqual([]);
        expect(flushes(fs)).toEqual([]);
      },
    );

    it('puts the file in place at the last of its eight tries', async () => {
      const { fs, files, sleeps } = make('win32', { durableMove: withMove });
      fs.fail('moveThrough', errno('EBUSY'), { times: 7 });
      await files.write('memory.bin', utf8('the new'));
      expect(moved(fs)).toBe(8);
      expect(sleeps).toEqual([20, 40, 80, 160, 320, 320, 320]);
      expect(fs.content('memory.bin')).toBe('the new');
    });

    it('gives up after eight tries, removes the temporary file, and leaves the old file as it was', async () => {
      const { fs, files, sleeps } = make('win32', { durableMove: withMove });
      fs.seed('memory.bin', 'the old');
      fs.fail('moveThrough', errno('EBUSY'));
      const error = await rejection(files.write('memory.bin', utf8('the new')));
      expect(error).toBeInstanceOf(MemoryWriteError);
      expect(error).toMatchObject({ kind: 'io' });
      expect((error as Error).message).toContain('EBUSY');
      expect(moved(fs)).toBe(8);
      expect(sleeps).toEqual([20, 40, 80, 160, 320, 320, 320]);
      expect(removals(fs)).toEqual([`unlink ${temp('memory.bin')}`]);
      expect(fs.names()).toEqual(['memory.bin']);
      expect(fs.content('memory.bin')).toBe('the old');
      expect(flushes(fs)).toEqual([]);
    });

    it.each(['ENOSPC', 'EIO', 'ENOENT', 'EXDEV', 'EINVAL'])(
      'ends the write as an I/O failure at once, and removes the temporary file, when the move fails with %s',
      async (code) => {
        const { fs, files, sleeps } = make('win32', { durableMove: withMove });
        fs.seed('memory.bin', 'the old');
        fs.fail('moveThrough', errno(code));
        const error = await rejection(files.write('memory.bin', utf8('the new')));
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain(code);
        expect((error as Error).message).not.toMatch(/someone|Users/);
        expect(moved(fs)).toBe(1);
        expect(sleeps).toEqual([]);
        expect(removals(fs)).toEqual([`unlink ${temp('memory.bin')}`]);
        expect(fs.names()).toEqual(['memory.bin']);
        expect(fs.content('memory.bin')).toBe('the old');
      },
    );

    // c-win 144533 F2 [P1]: the flag of the move promises the disk only for a move that is made as a copy and a delete, so the folder is flushed after it, and what goes wrong there is not a failure of the move.
    it.each(['EBUSY', 'EPERM', 'EIO'])(
      'says that it is not known that the file is kept, at once and without making the move again, when the move was made and its folder could not be flushed (%s): the file is in place',
      async (code) => {
        const { fs, files, sleeps } = make('win32', {
          durableMove: (own) => () =>
            Promise.resolve((from: string, to: string) => {
              own.moveThrough(from, to);
              throw new MovedButNotFlushed(code, 'the folder could not be flushed');
            }),
        });
        fs.seed('memory.bin', 'the old');
        const error = await rejection(files.write('memory.bin', utf8('the new')));
        expect(error).toBeInstanceOf(MemoryWriteError);
        expect(error).toMatchObject({ kind: 'unknown-outcome' });
        expect((error as Error).message).toContain(code);
        expect(moved(fs)).toBe(1);
        expect(sleeps).toEqual([]);
        expect(fs.content('memory.bin')).toBe('the new');
        expect(fs.names()).toEqual(['memory.bin']);
        expect(flushes(fs)).toEqual([]);
      },
    );

    it('ends the write as an I/O failure at once when the move fails with no code', async () => {
      const { fs, files, sleeps } = make('win32', { durableMove: withMove });
      fs.fail('moveThrough', 'a text, and no error');
      expect(await rejection(files.write('memory.bin', utf8('x')))).toMatchObject({ kind: 'io' });
      expect(moved(fs)).toBe(1);
      expect(sleeps).toEqual([]);
    });

    it('asks the one who writes before the first try, and moves nothing and removes the temporary file when it says no', async () => {
      const { fs, files, sleeps } = make('win32', { durableMove: withMove });
      fs.seed('memory.bin', 'the old');
      const error = await rejection(files.write('memory.bin', utf8('the new'), () => false));
      expect(error).toMatchObject({ kind: 'refused' });
      expect(moved(fs)).toBe(0);
      expect(sleeps).toEqual([]);
      expect(removals(fs)).toEqual([`unlink ${temp('memory.bin')}`]);
      expect(fs.names()).toEqual(['memory.bin']);
      expect(fs.content('memory.bin')).toBe('the old');
    });

    it('asks again before every try that follows a wait, and does not try again once a private session began meanwhile', async () => {
      const { fs, files, sleeps } = make('win32', { durableMove: withMove });
      fs.seed('memory.bin', 'the old');
      fs.fail('moveThrough', errno('EBUSY'), { times: 5 });
      let asked = 0;
      const error = await rejection(
        files.write('memory.bin', utf8('the new'), () => {
          asked += 1;
          return asked < 3;
        }),
      );
      expect(error).toMatchObject({ kind: 'refused' });
      expect(asked).toBe(3);
      expect(moved(fs)).toBe(2);
      expect(sleeps).toEqual([20, 40]);
      expect(fs.names()).toEqual(['memory.bin']);
      expect(fs.content('memory.bin')).toBe('the old');
      expect(removals(fs)).toEqual([`unlink ${temp('memory.bin')}`]);
    });

    it('is asked once for every try, and puts the file in place when it keeps saying yes', async () => {
      const { fs, files } = make('win32', { durableMove: withMove });
      fs.seed('memory.bin', 'the old');
      fs.fail('moveThrough', errno('EBUSY'), { times: 2 });
      let asked = 0;
      await files.write('memory.bin', utf8('the new'), () => {
        asked += 1;
        return true;
      });
      expect(asked).toBe(3);
      expect(moved(fs)).toBe(3);
      expect(fs.content('memory.bin')).toBe('the new');
    });

    it('is asked for the move when a file comes to be put in place, and not before: not by the making of the files, a read, a look through the folder, nor a write that fails first', async () => {
      let asked = 0;
      const { fs, files } = make('win32', {
        durableMove: (own) => () => {
          asked += 1;
          return Promise.resolve(own.moveThrough);
        },
      });
      expect(asked).toBe(0);
      files.read('memory.bin');
      files.removeStale();
      files.moveAside();
      expect(asked).toBe(0);
      fs.fail('mkdir', errno('ENOSPC'), { times: 1 });
      await rejection(files.write('memory.bin', utf8('x')));
      expect(asked).toBe(0);
      await files.write('memory.bin', utf8('x'));
      expect(asked).toBe(1);
    });

    it.each([
      ['win32', 'syncFile memory.bin'],
      ['linux', 'syncFolder .'],
    ] as const)(
      'renames the file and flushes it as it does without a move, on %s, when what gives the move gives none (%s)',
      async (platform, flush) => {
        const { fs, files } = make(platform, {
          durableMove: () => () => Promise.resolve(undefined),
        });
        await files.write('memory.bin', utf8('abc'));
        expect(fs.log).toEqual([
          'mkdir . 700',
          `open ${temp('memory.bin')} wx 600`,
          `writeFile ${temp('memory.bin')} 3`,
          `sync ${temp('memory.bin')}`,
          `close ${temp('memory.bin')}`,
          `rename ${temp('memory.bin')} -> memory.bin`,
          flush,
        ]);
        expect(moved(fs)).toBe(0);
      },
    );

    it.each([
      ['fails', () => Promise.reject(new Error('the native module cannot be loaded'))],
      [
        'throws',
        () => {
          throw new Error('the native module cannot be loaded');
        },
      ],
    ] as const)(
      'renames the file and flushes it, and the write does not fail, when what gives the move %s',
      async (_how, give) => {
        const { fs, files } = make('win32', { durableMove: () => give });
        await files.write('memory.bin', utf8('abc'));
        expect(fs.log).toContain(`rename ${temp('memory.bin')} -> memory.bin`);
        expect(fs.log).toContain('syncFile memory.bin');
        expect(moved(fs)).toBe(0);
        expect(fs.content('memory.bin')).toBe('abc');
      },
    );

    it('says that it is not known whether the file is kept, when what gives the move gives none and the file that was put in place cannot be flushed', async () => {
      const { fs, files } = make('win32', { durableMove: () => () => Promise.resolve(undefined) });
      fs.fail('syncFile', errno('EIO'));
      const error = await rejection(files.write('memory.bin', utf8('the new')));
      expect(error).toMatchObject({ kind: 'unknown-outcome' });
      expect(fs.content('memory.bin')).toBe('the new');
    });

    it('puts the key and then the memory in place through the move when the memory is kept, and reads them back', async () => {
      const { fs, files } = make('win32', { durableMove: withMove });
      const file = new MemoryFile({
        files,
        cipher: createMemoryCipher(new XorSafeStorage()),
        random: (bytes) => randomBytes(bytes),
      });
      const items: MemoryItem[] = [
        {
          id: 'item-000001',
          version: 1,
          kind: 'fact',
          text: 'I like tea',
          createdAt: NOW,
          updatedAt: NOW,
        },
      ];
      await file.commit(items);
      expect(fs.moves.map((move) => basename(move.to))).toEqual(['memory.key', 'memory.bin']);
      expect(flushes(fs)).toEqual([]);
      expect(file.load()).toEqual({ state: 'ready', items });
    });
  });

  describe('on the real file system', () => {
    let scratch: string;

    beforeEach(() => {
      const root = join(process.cwd(), 'test-results');
      mkdirSync(root, { recursive: true });
      scratch = mkdtempSync(join(root, 'memory-disk-'));
    });

    afterEach(() => {
      rmSync(scratch, { recursive: true, force: true });
    });

    it('writes, reads, replaces, removes what was left behind, and puts the folder aside', async () => {
      const parent = join(scratch, 'user-data');
      const dir = join(parent, 'memory');
      const files = createDiskMemoryFiles(dir);
      expect(files.read('memory.bin')).toBeNull();
      await files.write('memory.key', utf8('the key'));
      await files.write('memory.bin', utf8('one'));
      expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key']);
      expect(asText(files.read('memory.bin'))).toBe('one');
      expect(asText(files.read('memory.key'))).toBe('the key');
      if (process.platform !== 'win32') {
        expect(statSync(join(dir, 'memory.bin')).mode & 0o077).toBe(0);
        expect(statSync(dir).mode & 0o077).toBe(0);
      }

      await files.write('memory.bin', utf8('two'));
      expect(asText(files.read('memory.bin'))).toBe('two');
      expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key']);

      writeFileSync(join(dir, 'memory.bin.0123456789ab.tmp'), 'left behind');
      writeFileSync(join(dir, 'notes.tmp'), 'not of the memory');
      files.removeStale();
      expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key', 'notes.tmp']);

      files.moveAside();
      expect(readdirSync(parent).filter((name) => name === 'memory')).toEqual([]);
      const aside = readdirSync(parent).filter((name) => /^memory\..+\.old$/.test(name));
      expect(aside).toHaveLength(1);
      expect(readdirSync(join(parent, aside[0] ?? '')).sort()).toEqual([
        'memory.bin',
        'memory.key',
        'notes.tmp',
      ]);
      expect(readFileSync(join(parent, aside[0] ?? '', 'memory.bin'), 'utf8')).toBe('two');
      expect(files.read('memory.bin')).toBeNull();
      expect(() => files.moveAside()).not.toThrow();

      await files.write('memory.bin', utf8('three'));
      expect(asText(files.read('memory.bin'))).toBe('three');
    });

    it('does not mistake a folder for a file: it is not absent, and it is not read', () => {
      const dir = join(scratch, 'memory');
      mkdirSync(join(dir, 'memory.bin'), { recursive: true });
      expect(() => createDiskMemoryFiles(dir).read('memory.bin')).toThrow();
    });

    it('flushes a file that it put in place, as it does on Windows, with the real file system: the file is opened to be flushed and closed, and holds what was written', async () => {
      const dir = join(scratch, 'memory');
      const files = createDiskMemoryFiles(dir, { platform: 'win32' });
      await files.write('memory.bin', utf8('one'));
      await files.write('memory.bin', utf8('two'));
      expect(asText(files.read('memory.bin'))).toBe('two');
      expect(readdirSync(dir)).toEqual(['memory.bin']);
    });

    it('puts the files in place through a move that it is given, over the real file system, with no rename and no flush of its own, and leaves nothing behind', async () => {
      const dir = join(scratch, 'memory');
      const moved: string[] = [];
      const files = createDiskMemoryFiles(dir, {
        platform: 'win32',
        durableMove: () =>
          Promise.resolve((from: string, to: string) => {
            moved.push(`${basename(from)} -> ${basename(to)}`);
            renameSync(from, to);
          }),
      });
      await files.write('memory.bin', utf8('one'));
      await files.write('memory.bin', utf8('two'));
      expect(asText(files.read('memory.bin'))).toBe('two');
      expect(readdirSync(dir)).toEqual(['memory.bin']);
      expect(moved).toHaveLength(2);
      for (const line of moved) {
        expect(line).toMatch(/^memory\.bin\.[0-9a-f]{12}\.tmp -> memory\.bin$/);
      }
    });

    it('keeps a memory through a restart over the real files, and shows a file that was changed as damaged', async () => {
      const dir = join(scratch, 'memory');
      const safe = new XorSafeStorage();
      const open = (): MemoryFile =>
        new MemoryFile({
          files: createDiskMemoryFiles(dir),
          cipher: createMemoryCipher(safe),
          random: (bytes) => randomBytes(bytes),
        });
      const items: MemoryItem[] = [
        {
          id: 'item-000001',
          version: 1,
          kind: 'preference',
          text: 'I like tea, é, \u{1f41d}',
          key: 'default_browser',
          value: 'Edge',
          createdAt: NOW,
          updatedAt: NOW,
        },
      ];
      const first = open();
      expect(first.load()).toEqual({ state: 'absent' });
      await first.commit(items);
      await first.commit(items);
      expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key']);
      expect(open().load()).toEqual({ state: 'ready', items });

      safe.otherUser = true;
      expect(open().load()).toEqual({ state: 'locked' });
      safe.otherUser = false;

      const bin = readFileSync(join(dir, 'memory.bin'));
      bin[bin.length - 1] = (bin[bin.length - 1] ?? 0) ^ 1;
      writeFileSync(join(dir, 'memory.bin'), bin);
      expect(open().load()).toEqual({ state: 'damaged', reason: 'tag' });
    });
  });
});

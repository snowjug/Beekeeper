import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDiskSealedFiles,
  type SealedFs,
  type SealedHandle,
} from '@main/system/clipboardFiles';

// Built as the adapter builds it, so that the paths of the two agree on Windows and elsewhere.
const FOLDER = join('/data', 'clipboard');

const errorWith = (code: string): Error => Object.assign(new Error(code), { code });

/** A step of the fake disk, which throws what Windows would, as a promise that is rejected with it. */
function settle<T>(step: () => T): Promise<T> {
  try {
    return Promise.resolve(step());
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

/** The file system of a PC in a map, which a test can make refuse, as Windows does while a program holds a file. */
class FakeFs implements SealedFs {
  readonly files = new Map<string, Uint8Array>();
  folderMade = false;
  /** Calls that refuse, by operation and path: each is used up by a call. */
  readonly refusals: { op: string; match: RegExp; error: Error; times: number }[] = [];
  /** What was done, in order. */
  readonly log: string[] = [];
  opened: string[] = [];

  refuse(op: string, match: RegExp, code: string, times = Infinity): void {
    this.refusals.push({ op, match, error: errorWith(code), times });
  }

  private check(op: string, path: string): void {
    this.log.push(`${op} ${path}`);
    const refusal = this.refusals.find(
      (entry) => entry.op === op && entry.match.test(path) && entry.times > 0,
    );
    if (refusal !== undefined) {
      refusal.times -= 1;
      throw refusal.error;
    }
  }

  readFile(path: string): Promise<Uint8Array> {
    return settle(() => {
      this.check('read', path);
      const bytes = this.files.get(path);
      if (bytes === undefined) throw errorWith('ENOENT');
      return bytes;
    });
  }

  readdir(path: string): Promise<string[]> {
    return settle(() => {
      this.check('readdir', path);
      if (!this.folderMade && ![...this.files.keys()].some((name) => name.startsWith(path))) {
        throw errorWith('ENOENT');
      }
      return [...this.files.keys()]
        .filter((name) => name.startsWith(`${path}${sep}`))
        .map((name) => name.slice(path.length + 1));
    });
  }

  mkdir(path: string): Promise<unknown> {
    this.log.push(`mkdir ${path}`);
    this.folderMade = true;
    return Promise.resolve();
  }

  open(path: string): Promise<SealedHandle> {
    return settle(() => {
      this.check('open', path);
      this.opened.push(path);
      this.files.set(path, new Uint8Array());
      const handle: SealedHandle = {
        writeFile: (data) =>
          settle(() => {
            this.check('writeFile', path);
            this.files.set(path, Uint8Array.from(data));
          }),
        sync: () => {
          this.log.push(`sync ${path}`);
          return Promise.resolve();
        },
        close: () => {
          this.log.push(`close ${path}`);
          return Promise.resolve();
        },
      };
      return handle;
    });
  }

  rename(from: string, to: string): Promise<void> {
    return settle(() => {
      this.check('rename', to);
      const bytes = this.files.get(from);
      if (bytes === undefined) throw errorWith('ENOENT');
      this.files.delete(from);
      this.files.set(to, bytes);
    });
  }

  unlink(path: string): Promise<void> {
    return settle(() => {
      this.check('unlink', path);
      if (!this.files.delete(path)) throw errorWith('ENOENT');
    });
  }
}

function made() {
  const fs = new FakeFs();
  const waits: number[] = [];
  let serial = 0;
  const files = createDiskSealedFiles({
    folder: FOLDER,
    fs,
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    random: (bytes) => {
      serial += 1;
      return Uint8Array.from({ length: bytes }, (_unused, index) => serial * 16 + index);
    },
  });
  return { fs, files, waits };
}

const bytes = (text: string): Uint8Array => Buffer.from(text, 'utf8');
const text = (data: Uint8Array | null): string | null =>
  data === null ? null : Buffer.from(data).toString('utf8');

describe('the files of the clipboard history, over a disk that can refuse', () => {
  it('writes a file and reads it back, making the folder first, and flushes before it puts the file in place', async () => {
    const { fs, files } = made();
    await files.write('clipboard.bin', bytes('sealed bytes'));
    expect(text(await files.read('clipboard.bin'))).toBe('sealed bytes');
    expect(fs.log[0]).toBe(`mkdir ${FOLDER}`);
    const order = fs.log
      .filter((line) => /^(sync|close|rename)/.test(line))
      .map((line) => line.split(' ')[0]);
    expect(order).toEqual(['sync', 'close', 'rename']);
    // Nothing is left in the folder but the file.
    expect([...fs.files.keys()]).toEqual([join(FOLDER, 'clipboard.bin')]);
  });

  it('writes through a temporary file of its own name, so that a reader sees the old file or the new one', async () => {
    const { fs, files } = made();
    await files.write('clipboard.key', bytes('old'));
    fs.opened = [];
    await files.write('clipboard.key', bytes('new'));
    expect(fs.opened).toHaveLength(1);
    const [opened = ''] = fs.opened;
    expect(dirname(opened)).toBe(FOLDER);
    expect(basename(opened)).toMatch(/^clipboard\.key\.[0-9a-f]{12}\.tmp$/);
    expect(text(await files.read('clipboard.key'))).toBe('new');
  });

  it('keeps the old file and removes the temporary one when the new one cannot be put in place', async () => {
    const { fs, files } = made();
    await files.write('clipboard.bin', bytes('old'));
    fs.refuse('rename', /clipboard\.bin$/, 'EIO');
    await expect(files.write('clipboard.bin', bytes('new'))).rejects.toThrow('EIO');
    expect(text(await files.read('clipboard.bin'))).toBe('old');
    expect([...fs.files.keys()]).toEqual([join(FOLDER, 'clipboard.bin')]);
  });

  it('removes the temporary file when the bytes cannot be written', async () => {
    const { fs, files } = made();
    fs.refuse('writeFile', /\.tmp$/, 'ENOSPC');
    await expect(files.write('clipboard.bin', bytes('x'))).rejects.toThrow('ENOSPC');
    expect(fs.log.filter((line) => line.startsWith('close'))).toHaveLength(1);
    expect([...fs.files.keys()]).toEqual([]);
  });

  it('waits and tries again while a program holds the file, and gives up after the last wait', async () => {
    const { fs, files, waits } = made();
    fs.refuse('rename', /clipboard\.bin$/, 'EBUSY', 3);
    await files.write('clipboard.bin', bytes('x'));
    expect(waits).toEqual([20, 40, 80]);
    expect(text(await files.read('clipboard.bin'))).toBe('x');

    waits.length = 0;
    fs.refuse('rename', /clipboard\.key$/, 'EPERM');
    await expect(files.write('clipboard.key', bytes('y'))).rejects.toThrow('EPERM');
    expect(waits).toEqual([20, 40, 80, 160, 320, 320, 320]);
    expect(await files.read('clipboard.key')).toBeNull();
    expect([...fs.files.keys()]).toEqual([join(FOLDER, 'clipboard.bin')]);
  });

  it('does not wait for an error that waiting does not mend', async () => {
    const { fs, files, waits } = made();
    fs.refuse('rename', /clipboard\.bin$/, 'ENOSPC');
    await expect(files.write('clipboard.bin', bytes('x'))).rejects.toThrow('ENOSPC');
    expect(waits).toEqual([]);
  });

  it('says that there is no file when there is none, and fails for a file that cannot be read', async () => {
    const { fs, files } = made();
    expect(await files.read('clipboard.bin')).toBeNull();
    await files.write('clipboard.bin', bytes('x'));
    fs.refuse('read', /clipboard\.bin$/, 'EACCES');
    await expect(files.read('clipboard.bin')).rejects.toThrow('EACCES');
  });

  describe('removing', () => {
    it('says that a file is gone when it is removed, and when it was never there', async () => {
      const { files } = made();
      await files.write('clipboard.bin', bytes('x'));
      expect(await files.remove('clipboard.bin')).toBe(true);
      expect(await files.read('clipboard.bin')).toBeNull();
      expect(await files.remove('clipboard.bin')).toBe(true);
    });

    it('tries again while a program holds the file, and says that it is still there when it never lets go', async () => {
      const { fs, files, waits } = made();
      await files.write('clipboard.bin', bytes('x'));
      fs.refuse('unlink', /clipboard\.bin$/, 'EBUSY', 2);
      expect(await files.remove('clipboard.bin')).toBe(true);
      expect(waits).toEqual([20, 40]);

      await files.write('clipboard.bin', bytes('y'));
      fs.refuse('unlink', /clipboard\.bin$/, 'EPERM');
      expect(await files.remove('clipboard.bin')).toBe(false);
      expect(text(await files.read('clipboard.bin'))).toBe('y');
    });

    it('removes the temporary files that a cut-off write left, and no other file', async () => {
      const { fs, files } = made();
      fs.folderMade = true;
      for (const name of [
        'clipboard.bin',
        'clipboard.key',
        'clipboard.bin.0123456789ab.tmp',
        'clipboard.key.fedcba987654.tmp',
        'notes.tmp',
        'clipboard.bin.0123456789ab.tmp.bak',
        'clipboard.other.0123456789ab.tmp',
      ]) {
        fs.files.set(join(FOLDER, name), bytes('x'));
      }
      expect(await files.removeLeftovers()).toBe(true);
      expect([...fs.files.keys()].map((path) => basename(path)).sort()).toEqual([
        'clipboard.bin',
        'clipboard.bin.0123456789ab.tmp.bak',
        'clipboard.key',
        'clipboard.other.0123456789ab.tmp',
        'notes.tmp',
      ]);
    });

    it('says that something is left when a leftover cannot be removed, and removes the others all the same', async () => {
      const { fs, files } = made();
      fs.folderMade = true;
      fs.files.set(join(FOLDER, 'clipboard.bin.0123456789ab.tmp'), bytes('x'));
      fs.files.set(join(FOLDER, 'clipboard.key.fedcba987654.tmp'), bytes('y'));
      fs.refuse('unlink', /clipboard\.bin\.0123456789ab\.tmp$/, 'EBUSY');
      expect(await files.removeLeftovers()).toBe(false);
      expect([...fs.files.keys()]).toEqual([join(FOLDER, 'clipboard.bin.0123456789ab.tmp')]);
    });

    it('has nothing to remove when the folder is not there, and says that something is left when it cannot be looked through', async () => {
      const { fs, files } = made();
      expect(await files.removeLeftovers()).toBe(true);
      fs.refuse('readdir', /clipboard$/, 'EACCES');
      expect(await files.removeLeftovers()).toBe(false);
    });
  });
});

describe('the files of the clipboard history, on the disk of this machine', () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  it('writes, reads and removes the files, and leaves nothing behind', async () => {
    const root = mkdtempSync(join(tmpdir(), 'beekeeper-clipboard-'));
    folders.push(root);
    const folder = join(root, 'clipboard');
    const files = createDiskSealedFiles({ folder });
    expect(await files.read('clipboard.bin')).toBeNull();
    await files.write('clipboard.key', bytes('key'));
    await files.write('clipboard.bin', bytes('first'));
    await files.write('clipboard.bin', bytes('second'));
    expect(readFileSync(join(folder, 'clipboard.bin'), 'utf8')).toBe('second');
    expect(text(await files.read('clipboard.key'))).toBe('key');
    expect(readdirSync(folder).sort()).toEqual(['clipboard.bin', 'clipboard.key']);

    writeFileSync(join(folder, 'clipboard.bin.0123456789ab.tmp'), 'older');
    expect(await files.removeLeftovers()).toBe(true);
    expect(await files.remove('clipboard.bin')).toBe(true);
    expect(await files.remove('clipboard.key')).toBe(true);
    expect(readdirSync(folder)).toEqual([]);
  });
});

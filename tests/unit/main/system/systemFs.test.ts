import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { open, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createNodeFs, fingerprintOf, nodeFs, type NodeFsDeps } from '@main/system/systemFs';

// Scratch folder inside the repository, removed again when the tests finish.
const SCRATCH = join(process.cwd(), 'tests', 'unit', 'main', 'system', '.scratch-systemfs');

describe('nodeFs', () => {
  afterAll(() => {
    rmSync(SCRATCH, { recursive: true, force: true });
  });

  it('lists folder entries with their types', async () => {
    const entries = await nodeFs.readdir(join(process.cwd(), 'src', 'main'));
    expect(entries).toContainEqual({ name: 'system', isDirectory: true, isFile: false });
    const system = await nodeFs.readdir(join(process.cwd(), 'src', 'main', 'system'));
    expect(system).toContainEqual({ name: 'apps.ts', isDirectory: false, isFile: true });
  });

  it('rejects when a folder cannot be read', async () => {
    await expect(nodeFs.readdir(join(SCRATCH, 'missing'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('tells existing from missing paths without throwing', async () => {
    expect(await nodeFs.exists(join(process.cwd(), 'package.json'))).toBe(true);
    expect(await nodeFs.exists(join(process.cwd(), 'src'))).toBe(true);
    expect(await nodeFs.exists(join(SCRATCH, 'nothing-here.txt'))).toBe(false);
  });

  it('creates nested folders and writes a new file only once', async () => {
    const folder = join(SCRATCH, 'a', 'b');
    await nodeFs.mkdir(folder);
    await nodeFs.mkdir(folder);
    const file = join(folder, 'shot.png');

    await nodeFs.writeNewFile(file, Uint8Array.from([1, 2, 3]));
    expect([...readFileSync(file)]).toEqual([1, 2, 3]);

    await expect(nodeFs.writeNewFile(file, Uint8Array.from([9]))).rejects.toMatchObject({
      code: 'EEXIST',
    });
    expect([...readFileSync(file)]).toEqual([1, 2, 3]);
  });

  it('fails to write into a folder that does not exist', async () => {
    mkdirSync(SCRATCH, { recursive: true });
    await expect(
      nodeFs.writeNewFile(join(SCRATCH, 'no', 'such', 'folder', 'x.png'), new Uint8Array()),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  /**
   * The real open, with a write that puts the first `bytes` bytes in the file and then fails, as a disk that fills up in the
   * middle of a write does: the file is there, with the beginning of what was to be written.
   */
  function failingAfter(bytes: number, error = new Error('the disk is full')): NodeFsDeps['open'] {
    return async (path, flags) => {
      const handle = await open(path, flags);
      return {
        writeFile: async (data: Uint8Array) => {
          await handle.write(data.subarray(0, bytes));
          throw error;
        },
        close: () => handle.close(),
      } as unknown as FileHandle;
    };
  }

  it('leaves nothing behind when a write fails after the file was made, and leaves a file that was there alone', async () => {
    const folder = join(SCRATCH, 'half');
    await nodeFs.mkdir(folder);
    const file = join(folder, 'shot.png');
    const data = Uint8Array.from([1, 2, 3, 4]);
    const failing = createNodeFs({ open: failingAfter(3) });

    await expect(failing.writeNewFile(file, data)).rejects.toThrow('the disk is full');
    expect(await nodeFs.exists(file)).toBe(false);

    // A file that was there is no part of this call: it is neither written nor taken away when this one fails.
    writeFileSync(file, 'mine');
    await expect(failing.writeNewFile(file, data)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(file, 'utf8')).toBe('mine');
  });

  it('takes a file away again, and a file that is not there is no failure', async () => {
    mkdirSync(SCRATCH, { recursive: true });
    const file = join(SCRATCH, 'to-remove.txt');
    writeFileSync(file, 'x');
    await nodeFs.remove(file);
    expect(await nodeFs.exists(file)).toBe(false);
    await expect(nodeFs.remove(file)).resolves.toBeUndefined();
  });

  describe('a file that another program holds for a moment', () => {
    const busy = (code = 'EBUSY'): Error => Object.assign(new Error(code), { code });

    /** The deletion that Windows refuses `refusals` times, and then allows, with the waits that were asked for. */
    function holding(refusals: readonly Error[]) {
      const queue = [...refusals];
      const removed: string[] = [];
      const rmFile = vi.fn((path: string, _options: { force: true }) => {
        const refusal = queue.shift();
        if (refusal !== undefined) return Promise.reject(refusal);
        removed.push(path);
        return Promise.resolve();
      });
      const waits: number[] = [];
      const sleep = (ms: number): Promise<void> => {
        waits.push(ms);
        return Promise.resolve();
      };
      return { fs: createNodeFs({ rm: rmFile, sleep }), rmFile, removed, waits, sleep };
    }

    it.each(['EBUSY', 'EPERM'])(
      'is tried again, each time a little later, when Windows refuses it with %s, and goes when the file is free',
      async (code) => {
        const { fs, rmFile, removed, waits } = holding([busy(code), busy(code)]);
        await expect(fs.remove('C:\\Pictures\\shot.png')).resolves.toBeUndefined();
        expect(rmFile).toHaveBeenCalledTimes(3);
        expect(removed).toEqual(['C:\\Pictures\\shot.png']);
        expect(waits).toEqual([100, 200]);
      },
    );

    it('gives up after about a second and fails as Windows did, when the file is never free', async () => {
      const { fs, rmFile, waits } = holding(Array.from({ length: 9 }, () => busy()));
      await expect(fs.remove('C:\\Pictures\\shot.png')).rejects.toMatchObject({ code: 'EBUSY' });
      expect(rmFile).toHaveBeenCalledTimes(5);
      expect(waits).toEqual([100, 200, 300, 400]);
    });

    it('does not try again for a failure that waiting does not change', async () => {
      const { fs, rmFile, waits } = holding([busy('EACCES')]);
      await expect(fs.remove('C:\\Pictures\\shot.png')).rejects.toMatchObject({ code: 'EACCES' });
      expect(rmFile).toHaveBeenCalledTimes(1);
      expect(waits).toEqual([]);
    });

    it('is tried again when the cleanup of a write that failed meets the same hold, so that no half file stays', async () => {
      mkdirSync(SCRATCH, { recursive: true });
      const file = join(SCRATCH, 'half-held.png');
      const { rmFile, waits, sleep } = holding([busy()]);
      const fs = createNodeFs({ rm: rmFile, sleep, open: failingAfter(3) });
      await expect(fs.writeNewFile(file, Uint8Array.from([1, 2, 3, 4]))).rejects.toThrow(
        'the disk is full',
      );
      expect(rmFile).toHaveBeenCalledTimes(2);
      expect(waits).toEqual([100]);
      // The fake deletion took nothing away: the half file is still there, and the real one is removed here.
      rmSync(file, { force: true });
    });

    it('leaves a file that somebody put in the place of the half while the deletion waited for the hold to end', async () => {
      mkdirSync(SCRATCH, { recursive: true });
      const file = join(SCRATCH, 'half-replaced.png');
      rmSync(file, { force: true });
      const { rmFile, waits } = holding([busy()]);
      const theirs = 'somebody else wrote this';
      const fs = createNodeFs({
        rm: rmFile,
        sleep: (ms) => {
          waits.push(ms);
          // The half is taken away by somebody, and a file of theirs is put there, while the cleanup waits.
          writeFileSync(file, theirs);
          return Promise.resolve();
        },
        open: failingAfter(3),
      });
      // The call still fails as the write did, and what it did not make is not taken away.
      await expect(fs.writeNewFile(file, Uint8Array.from([1, 2, 3, 4]))).rejects.toThrow(
        'the disk is full',
      );
      expect(rmFile).toHaveBeenCalledTimes(1);
      expect(readFileSync(file, 'utf8')).toBe(theirs);
      rmSync(file, { force: true });
    });

    it('does not take away what is there when the half is gone by the second try, and does not make it again', async () => {
      mkdirSync(SCRATCH, { recursive: true });
      const file = join(SCRATCH, 'half-gone.png');
      rmSync(file, { force: true });
      const { rmFile } = holding([busy()]);
      const fs = createNodeFs({
        rm: rmFile,
        sleep: () => {
          rmSync(file, { force: true });
          return Promise.resolve();
        },
        open: failingAfter(3),
      });
      await expect(fs.writeNewFile(file, Uint8Array.from([1, 2, 3, 4]))).rejects.toThrow(
        'the disk is full',
      );
      expect(rmFile).toHaveBeenCalledTimes(1);
      expect(existsSync(file)).toBe(false);
    });

    it('takes a half away that is longer than what is read for a fingerprint: it is the half of what was written', async () => {
      mkdirSync(SCRATCH, { recursive: true });
      const file = join(SCRATCH, 'half-long.png');
      rmSync(file, { force: true });
      const fs = createNodeFs({ fingerprintLimit: 2, open: failingAfter(3) });
      await expect(fs.writeNewFile(file, Uint8Array.from([1, 2, 3, 4]))).rejects.toThrow(
        'the disk is full',
      );
      expect(existsSync(file)).toBe(false);
    });
  });

  it('tells what a path is without following it: a link is a link, whatever it leads to', async () => {
    const root = join(SCRATCH, 'kinds');
    mkdirSync(join(root, 'folder'), { recursive: true });
    writeFileSync(join(root, 'file.txt'), 'x');
    // A junction on Windows, a symbolic link elsewhere: both are what a path that leads somewhere else is.
    symlinkSync(join(root, 'folder'), join(root, 'link'), 'junction');
    expect(await nodeFs.kind(join(root, 'file.txt'))).toBe('file');
    expect(await nodeFs.kind(join(root, 'folder'))).toBe('folder');
    expect(await nodeFs.kind(join(root, 'link'))).toBe('link');
    expect(await nodeFs.kind(join(root, 'missing'))).toBeNull();
  });

  describe('taking a file away only while it holds what was written there', () => {
    const root = join(SCRATCH, 'while-holding');
    const refused = (code = 'EBUSY'): Error => Object.assign(new Error(code), { code });
    const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);
    const made = (name: string, content: Uint8Array): string => {
      mkdirSync(root, { recursive: true });
      const path = join(root, name);
      writeFileSync(path, content);
      return path;
    };

    /**
     * The real files and the real deletion, except that Windows refuses the first `refusals` deletions, and what happens
     * to the file during each wait is whatever `meanwhile` does.
     */
    function waiting(refusals: number, meanwhile: (waits: number) => void = () => undefined) {
      let refusing = refusals;
      const tries: string[] = [];
      const waits: number[] = [];
      const fs = createNodeFs({
        rm: (path, options) => {
          tries.push('rm');
          if (refusing > 0) {
            refusing -= 1;
            return Promise.reject(refused());
          }
          return rm(path, options);
        },
        sleep: (ms) => {
          waits.push(ms);
          meanwhile(waits.length);
          return Promise.resolve();
        },
      });
      return { fs, tries, waits };
    }

    it('takes it away at once when it holds that, and says so', async () => {
      const file = made('a.png', bytes(1, 2, 3));
      expect(await nodeFs.removeWhileHolding(file, fingerprintOf(bytes(1, 2, 3)))).toBe('removed');
      expect(existsSync(file)).toBe(false);
    });

    it('leaves alone a file that holds something else, and a link or a folder, and says so', async () => {
      const file = made('b.png', bytes(9, 9, 9));
      const held = fingerprintOf(bytes(1, 2, 3));
      expect(await nodeFs.removeWhileHolding(file, held)).toBe('changed');
      expect([...readFileSync(file)]).toEqual([9, 9, 9]);
      mkdirSync(join(root, 'folder'), { recursive: true });
      expect(await nodeFs.removeWhileHolding(join(root, 'folder'), held)).toBe('changed');
      expect(existsSync(join(root, 'folder'))).toBe(true);
    });

    it('has nothing to take away from a file that is not there', async () => {
      expect(await nodeFs.removeWhileHolding(join(root, 'none.png'), fingerprintOf(bytes(1)))).toBe(
        'gone',
      );
    });

    it('looks again after each wait, before it tries again, so that a file that was replaced while the deletion was refused is left alone', async () => {
      const file = made('c.png', bytes(1, 2, 3));
      // An editor, or a synchronisation client, writes its own file in the place of it while Windows holds the deletion.
      const { fs, tries, waits } = waiting(1, () => writeFileSync(file, bytes(7, 7, 7)));
      expect(await fs.removeWhileHolding(file, fingerprintOf(bytes(1, 2, 3)))).toBe('changed');
      // The deletion was refused once, and was not tried again: what is there is not what was written.
      expect(tries).toEqual(['rm']);
      expect(waits).toEqual([100]);
      expect([...readFileSync(file)]).toEqual([7, 7, 7]);
    });

    it('takes it away at the next try when it still holds what was written after the wait', async () => {
      const file = made('d.png', bytes(1, 2, 3));
      const { fs, tries, waits } = waiting(2);
      expect(await fs.removeWhileHolding(file, fingerprintOf(bytes(1, 2, 3)))).toBe('removed');
      expect(tries).toEqual(['rm', 'rm', 'rm']);
      expect(waits).toEqual([100, 200]);
      expect(existsSync(file)).toBe(false);
    });

    it('is gone when the file goes while the deletion is waited for', async () => {
      const file = made('e.png', bytes(1, 2, 3));
      const { fs, tries } = waiting(1, () => rmSync(file));
      expect(await fs.removeWhileHolding(file, fingerprintOf(bytes(1, 2, 3)))).toBe('gone');
      expect(tries).toEqual(['rm']);
    });

    it('gives up after about a second and fails as Windows did, with the file still there, when it is never free', async () => {
      const file = made('f.png', bytes(1, 2, 3));
      const { fs, tries, waits } = waiting(9);
      await expect(
        fs.removeWhileHolding(file, fingerprintOf(bytes(1, 2, 3))),
      ).rejects.toMatchObject({ code: 'EBUSY' });
      expect(tries).toHaveLength(5);
      expect(waits).toEqual([100, 200, 300, 400]);
      expect(existsSync(file)).toBe(true);
    });
  });

  describe('what a file holds, as text', () => {
    const root = join(SCRATCH, 'fingerprints');
    const write = (name: string, bytes: number[]): string => {
      mkdirSync(root, { recursive: true });
      const path = join(root, name);
      writeFileSync(path, Uint8Array.from(bytes));
      return path;
    };

    it('is the same for the same bytes, and not for others', async () => {
      const a = write('a.png', [1, 2, 3]);
      const b = write('b.png', [1, 2, 3]);
      const c = write('c.png', [1, 2, 4]);
      expect(await nodeFs.fingerprint(a)).toBe(fingerprintOf(Uint8Array.from([1, 2, 3])));
      expect(await nodeFs.fingerprint(b)).toBe(await nodeFs.fingerprint(a));
      expect(await nodeFs.fingerprint(c)).not.toBe(await nodeFs.fingerprint(a));
    });

    it('is nothing for a file that is not there, and is never the text of a file for what is not one', async () => {
      const file = write('d.png', [1, 2, 3]);
      expect(await nodeFs.fingerprint(join(root, 'none.png'))).toBeNull();
      mkdirSync(join(root, 'folder'), { recursive: true });
      // A link that leads to a file, or a folder, is not the file that it leads to: it is not read through.
      symlinkSync(join(root, 'folder'), join(root, 'link'), 'junction');
      for (const other of [join(root, 'folder'), join(root, 'link')]) {
        const text = await nodeFs.fingerprint(other);
        expect(text).not.toBeNull();
        expect(text).not.toBe(await nodeFs.fingerprint(file));
        expect(text).not.toMatch(/^[0-9a-f]{64}$/);
      }
    });

    it('does not read a file that is longer than it is asked to read, and says only that it is', async () => {
      const file = write('e.png', [1, 2, 3, 4]);
      const text = await createNodeFs({ fingerprintLimit: 3 }).fingerprint(file);
      expect(text).not.toBeNull();
      expect(text).not.toMatch(/^[0-9a-f]{64}$/);
      expect(await createNodeFs({ fingerprintLimit: 4 }).fingerprint(file)).toBe(
        fingerprintOf(Uint8Array.from([1, 2, 3, 4])),
      );
    });

    describe('only when it is the beginning of what was to be written there', () => {
      const whole = Uint8Array.from([1, 2, 3, 4]);

      it.each([
        ['all of it', [1, 2, 3, 4]],
        ['a part of it', [1, 2]],
        ['nothing of it yet', []],
      ])('says what the file holds when it holds %s', async (_what, held) => {
        const file = write(`part-${held.length}.png`, held);
        expect(await nodeFs.fingerprintPartOf(file, whole)).toBe(
          fingerprintOf(Uint8Array.from(held)),
        );
      });

      it.each([
        ['other bytes of the same length', [1, 2, 3, 9]],
        ['other bytes at the start', [9, 2]],
        ['more than was to be written', [1, 2, 3, 4, 5]],
        ['text that somebody wrote', Array.from(Buffer.from('theirs'))],
      ])(
        'says nothing of a file that holds %s: it is not what was written',
        async (_what, held) => {
          const file = write(`other-${_what.length}.png`, held);
          expect(await nodeFs.fingerprintPartOf(file, whole)).toBeNull();
        },
      );

      it('says nothing of a file that is not there, a folder, or a link: none of them is a half of the file', async () => {
        const file = write('there.png', [1, 2]);
        expect(await nodeFs.fingerprintPartOf(join(root, 'not-there.png'), whole)).toBeNull();
        mkdirSync(join(root, 'folder-part'), { recursive: true });
        symlinkSync(file, join(root, 'link-part'), 'file');
        expect(await nodeFs.fingerprintPartOf(join(root, 'folder-part'), whole)).toBeNull();
        expect(await nodeFs.fingerprintPartOf(join(root, 'link-part'), whole)).toBeNull();
      });

      it('reads a file that is longer than it is asked to read for a fingerprint when what was to be written is as long', async () => {
        const file = write('long-part.png', [1, 2, 3]);
        const text = await createNodeFs({ fingerprintLimit: 2 }).fingerprintPartOf(file, whole);
        expect(text).toBe(fingerprintOf(Uint8Array.from([1, 2, 3])));
      });
    });
  });

  it('knows nothing of a drive where it cannot ask Windows, so that nothing is looked at on it', async () => {
    // These tests do not run on Windows (and a Windows run has no such drive as "Q:\" with a type Windows cannot tell).
    if (process.platform === 'win32') return;
    expect(await nodeFs.driveKind('C:\\')).toBe('unknown');
  });
});

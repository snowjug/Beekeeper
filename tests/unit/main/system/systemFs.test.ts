import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { nodeFs } from '@main/system/systemFs';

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

  it('leaves nothing behind when a write fails after the file was made, and leaves a file that was there alone', async () => {
    const folder = join(SCRATCH, 'half');
    await nodeFs.mkdir(folder);
    const file = join(folder, 'shot.png');
    // The data fail after the first chunk, as a disk does that fills up in the middle of a write.
    async function* failing(): AsyncGenerator<Buffer> {
      yield Buffer.from([1, 2, 3]);
      await Promise.resolve();
      throw new Error('the disk is full');
    }
    // The signature takes bytes; a source that fails half way is the way to make the write fail after the file exists.
    const broken = (): Uint8Array => failing() as unknown as Uint8Array;

    await expect(nodeFs.writeNewFile(file, broken())).rejects.toThrow('the disk is full');
    expect(await nodeFs.exists(file)).toBe(false);

    // A file that was there is no part of this call: it is neither written nor taken away when this one fails.
    writeFileSync(file, 'mine');
    await expect(nodeFs.writeNewFile(file, broken())).rejects.toMatchObject({ code: 'EEXIST' });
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

  it('knows nothing of a drive where it cannot ask Windows, so that nothing is looked at on it', async () => {
    // These tests do not run on Windows (and a Windows run has no such drive as "Q:\" with a type Windows cannot tell).
    if (process.platform === 'win32') return;
    expect(await nodeFs.driveKind('C:\\')).toBe('unknown');
  });
});

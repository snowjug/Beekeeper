/**
 * The adapter of the disk over Node (AG-07), as Node behaves on Windows: by name (`lstat`) it gives no device number (0), and by handle (`fstat`) the serial number of the volume, for the same file.
 * The reader holds the file that it opened to the one that it found by name, so the two have to agree; the reader over this adapter is the one of `app.ts`.
 */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createNodeProjectDisk, type NodeProjectFs } from '@main/hive/developer/disk';
import { createProjectReader } from '@main/hive/developer/project';
import { fakeDrives } from './support/fakeDisk';

const ROOT = 'C:\\code\\app';
const FILE = `${ROOT}\\price.ts`;
const TEXT = 'export const price = 1;\n';
const VOLUME = 752_017_921n;

function stats(
  kind: 'file' | 'folder',
  ino: bigint,
  dev: bigint,
  size = 0,
  mode = 0o100666n,
): BigIntStats {
  return {
    ino,
    dev,
    nlink: 1n,
    size: BigInt(size),
    mode,
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'folder',
    isSymbolicLink: () => false,
  } as unknown as BigIntStats;
}

/** One folder with one file, as libuv tells it on Windows. */
function windows(ino: { byName: bigint; byHandle: bigint }): NodeProjectFs {
  const found = new Map<string, ['file' | 'folder', bigint]>([
    ['C:\\code', ['folder', 2n]],
    [ROOT, ['folder', 3n]],
    [FILE, ['file', ino.byName]],
  ]);
  return {
    lstat: (path) => {
      const entry = found.get(win32.normalize(path));
      if (entry === undefined)
        return Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' }));
      return Promise.resolve(stats(entry[0], entry[1], 0n, entry[0] === 'file' ? TEXT.length : 0));
    },
    readlink: () => Promise.reject(Object.assign(new Error('not a link'), { code: 'EINVAL' })),
    realpath: (path) => Promise.resolve(path),
    realpathSync: (path) => path,
    opendir: () => Promise.reject(new Error('not listed here')),
    unlink: () => Promise.reject(new Error('nothing is removed here')),
    open: () =>
      Promise.resolve({
        stat: () => Promise.resolve(stats('file', ino.byHandle, VOLUME, TEXT.length)),
        read: (buffer, offset, length, position) => {
          const piece = Buffer.from(TEXT).subarray(position, position + length);
          buffer.set(piece, offset);
          return Promise.resolve({ bytesRead: piece.length });
        },
        write: () => Promise.reject(new Error('nothing is written here')),
        sync: () => Promise.reject(new Error('nothing is written here')),
        close: () => Promise.resolve(),
      }),
  };
}

const read = (node: NodeProjectFs) =>
  createProjectReader({
    disk: createNodeProjectDisk(
      { flags: () => Promise.resolve({ hidden: false, placeholder: false }) },
      node,
    ),
    drives: fakeDrives(),
    protectedRoots: () => [],
    profile: () => undefined,
  }).read(ROOT, ['price.ts'], 1, 10, new AbortController().signal, (text) => text);

describe('a file of the project on Windows', () => {
  it('is read, though Node gives its volume by handle only', async () => {
    await expect(read(windows({ byName: 41n, byHandle: 41n }))).resolves.toMatchObject({
      ok: true,
      lines: ['export const price = 1;'],
    });
  });

  it('is refused when the file that was opened is another one', async () => {
    await expect(read(windows({ byName: 41n, byHandle: 42n }))).resolves.toEqual({
      ok: false,
      reason: 'changed',
    });
  });

  it.each([
    [
      'without the right to be written, which Node gives for the read-only attribute',
      0o100444n,
      true,
    ],
    ['with it', 0o100666n, false],
  ])('is told apart when it comes %s', async (_what, mode, readonly) => {
    const disk = createNodeProjectDisk(
      { flags: () => Promise.resolve({ hidden: false, placeholder: false }) },
      {
        ...windows({ byName: 41n, byHandle: 41n }),
        lstat: () => Promise.resolve(stats('file', 41n, 0n, 1, mode)),
      },
    );

    await expect(disk.facts(FILE)).resolves.toMatchObject({ kind: 'file', readonly });
  });
});

// AG-07b: the adapter over Node makes a file only where nothing is and writes what it is given, whole; what puts it in place is handed in from the system layer.
describe('a file that is written', () => {
  let folder = '';
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('is made only where nothing is, written whole, and removed, and is put nowhere without the calls of Windows', async () => {
    folder = mkdtempSync(join(tmpdir(), 'bk-project-'));
    const path = join(folder, 'a.txt');
    writeFileSync(path, 'kept\n');
    const disk = createNodeProjectDisk({
      flags: () => Promise.resolve({ hidden: false, placeholder: false }),
    });

    await expect(disk.create(path)).rejects.toMatchObject({ code: 'EEXIST' });
    const made = await disk.create(join(folder, 'b.txt'));
    await made.write(Buffer.from('made\n'));
    await made.close();
    expect(readFileSync(join(folder, 'b.txt'), 'utf8')).toBe('made\n');

    await expect(disk.replace(join(folder, 'b.txt'), path, `${path}.bk`, () => true)).resolves.toBe(
      'failed',
    );
    await expect(disk.createOnly(join(folder, 'b.txt'), `${path}x`, () => true)).resolves.toBe(
      'failed',
    );
    expect(readFileSync(path, 'utf8')).toBe('kept\n');

    await disk.unlink(join(folder, 'b.txt'));
    expect(existsSync(join(folder, 'b.txt'))).toBe(false);
  });
});

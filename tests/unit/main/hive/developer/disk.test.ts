/**
 * The adapter of the disk over Node (AG-07), as Node behaves on Windows: by name (`lstat`) it gives no device number (0), and by handle (`fstat`) the serial number of the volume, for the same file.
 * The reader holds the file that it opened to the one that it found by name, so the two have to agree; the reader over this adapter is the one of `app.ts`.
 */
import type { BigIntStats } from 'node:fs';
import { win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createNodeProjectDisk, type NodeProjectFs } from '@main/hive/developer/disk';
import { createProjectReader } from '@main/hive/developer/project';
import { fakeDrives } from './support/fakeDisk';

const ROOT = 'C:\\code\\app';
const FILE = `${ROOT}\\price.ts`;
const TEXT = 'export const price = 1;\n';
const VOLUME = 752_017_921n;

function stats(kind: 'file' | 'folder', ino: bigint, dev: bigint, size = 0): BigIntStats {
  return {
    ino,
    dev,
    nlink: 1n,
    size: BigInt(size),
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
    opendir: () => Promise.reject(new Error('not listed here')),
    open: () =>
      Promise.resolve({
        stat: () => Promise.resolve(stats('file', ino.byHandle, VOLUME, TEXT.length)),
        read: (buffer, offset, length, position) => {
          const piece = Buffer.from(TEXT).subarray(position, position + length);
          buffer.set(piece, offset);
          return Promise.resolve({ bytesRead: piece.length });
        },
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
});

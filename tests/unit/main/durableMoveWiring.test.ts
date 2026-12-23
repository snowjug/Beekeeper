/**
 * The move that is on the disk when it returns is what the memory and the workflows (and a workflow that is exported, c-win 074035 F1) are put in place with, as the application makes their files (c-sec 082655 F3, c-wire 094311 F2, c-cor
 * 083709 F2): `createDurableMove` was written, tested and never asked for by the factories, so every write was a rename and a flush that is no promise that the rename is on the disk, and a forget
 * that was said to be done could be undone by a power loss. Here the files are the real ones over a real folder, on the platform that Windows is, with only the native module (koffi) faked: the
 * move that is asked of it is the call that the application makes, `MoveFileExW` with the write-through flag, and nothing is given to the factories to use it.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiskFs } from '@main/memory/diskFiles';
import type * as Win32 from '@main/system/win32';
import type { SecretCipher } from '@main/services/secureKeys';

const native = vi.hoisted(() => ({
  /** What was asked of `MoveFileExW`: the two paths and the flags. */
  calls: [] as Array<{ from: string; to: string; flags: number }>,
  /** The folders that were opened to be flushed after a move, how many handles were flushed, and how many were closed. */
  folders: [] as string[],
  flushes: 0,
  closes: 0,
  /** How many times the native module was loaded. */
  loads: 0,
  /** Whether the machine that runs the tests is Windows: the platform is made Windows below, and its paths are not. */
  host: process.platform === 'win32',
}));

/** A path as Windows is given it (long form, with backslashes), as the file system of the machine that runs the tests takes it. */
const local = (path: string): string => {
  const plain = path.replace(/^\\\\\?\\/, '');
  return native.host ? plain : plain.replaceAll('\\', '/');
};

// The ports of a transfer of a workflow also show windows of Windows, which are not looked at here.
vi.mock('electron', () => ({ dialog: {} }));

vi.mock('@main/system/win32', async (original) => {
  const real = await original<typeof Win32>();
  return {
    ...real,
    loadKoffi: () => {
      native.loads += 1;
      return Promise.resolve({
        load: () => ({
          func: (definition: string) => {
            if (definition.includes('MoveFileExW')) {
              return (from: string, to: string, flags: number) => {
                native.calls.push({ from: local(from), to: local(to), flags });
                renameSync(local(from), local(to));
                return 1;
              };
            }
            if (definition.includes('CreateFileW')) {
              return (path: string) => {
                native.folders.push(local(path));
                return 7;
              };
            }
            if (definition.includes('FlushFileBuffers')) {
              return () => {
                native.flushes += 1;
                return 1;
              };
            }
            if (definition.includes('CloseHandle')) {
              return () => {
                native.closes += 1;
                return 1;
              };
            }
            return () => 0;
          },
        }),
      });
    },
  };
});

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof FsPromises>();
  return {
    ...real,
    // Windows gives Node no flush of a folder (EPERM). Where these tests run on Windows and say that the platform is another, the flush of a folder does nothing, as that platform would make it.
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      if (native.host && process.platform !== 'win32' && statSync(args[0]).isDirectory()) {
        handle.sync = () => Promise.resolve();
      }
      return handle;
    },
  };
});

const { createDiskMemoryFiles } = await import('@main/memory/diskFiles');
const { createDiskWorkflowFiles } = await import('@main/workflows/diskFiles');
const { createElectronTransferPorts } = await import('@main/workflows/electronFiles');
const { createMemory } = await import('@main/memory/compose');

/** MOVEFILE_REPLACE_EXISTING and MOVEFILE_WRITE_THROUGH: put the file over the one that is there, and do not return before the move is on the disk. */
const REPLACE_AND_WRITE_THROUGH = 0x1 | 0x8;

const realPlatform = process.platform;
const platformIs = (platform: string): void => {
  Object.defineProperty(process, 'platform', { value: platform });
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-move-'));
  native.calls.length = 0;
  native.folders.length = 0;
  native.flushes = 0;
  native.closes = 0;
  native.loads = 0;
  platformIs('win32');
});

afterEach(() => {
  platformIs(realPlatform);
  rmSync(dir, { recursive: true, force: true });
});

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** The real file system, with the renames that were made through it written down, and nothing flushed (a flush is not what is looked at). */
function spied(): { fs: DiskFs; renamed: string[] } {
  const renamed: string[] = [];
  const fs: DiskFs = {
    readFileSync: (path) => readFileSync(path),
    readdirSync: (path) => readdirSync(path),
    renameSync: (from, to) => renameSync(from, to),
    unlinkSync: () => undefined,
    mkdir: (path, options) => mkdir(path, options),
    open: (path, flags, mode) => open(path, flags, mode),
    rename: (from, to) => {
      renamed.push(basename(to));
      return rename(from, to);
    },
    unlink: (path) => unlink(path),
    syncFolder: () => Promise.resolve(),
    syncFile: () => Promise.resolve(),
  };
  return { fs, renamed };
}

describe('the files of the memory, as the factory makes them', () => {
  it('are put in place by MoveFileExW with write-through, followed by the flush of their folder, and nothing is loaded before the first write', async () => {
    const files = createDiskMemoryFiles(dir);
    expect(native.loads).toBe(0);

    await files.write('memory.bin', bytes('sealed'));
    await files.write('memory.bin', bytes('sealed again'));

    expect(native.loads).toBe(1);
    expect(native.calls).toHaveLength(2);
    expect(native.calls.map((call) => call.flags)).toEqual([
      REPLACE_AND_WRITE_THROUGH,
      REPLACE_AND_WRITE_THROUGH,
    ]);
    expect(native.calls.map((call) => call.to)).toEqual([
      join(dir, 'memory.bin'),
      join(dir, 'memory.bin'),
    ]);
    // c-win 144533 F2 [P1]: the flag promises the disk only for a move made as a copy and a delete, so the folder that holds the new name is flushed after each move.
    expect(native.folders).toEqual([dir, dir]);
    expect([native.flushes, native.closes]).toEqual([2, 2]);
    expect(basename(native.calls[0]?.from ?? '')).toMatch(/^memory\.bin\.[0-9a-f]{12}\.tmp$/);
    expect(readFileSync(join(dir, 'memory.bin'), 'utf8')).toBe('sealed again');
  });

  it('are renamed as before off Windows, and the native module is not loaded', async () => {
    platformIs('linux');
    const files = createDiskMemoryFiles(dir);

    await files.write('memory.bin', bytes('sealed'));

    expect(native.calls).toEqual([]);
    expect(native.loads).toBe(0);
    expect(readFileSync(join(dir, 'memory.bin'), 'utf8')).toBe('sealed');
  });

  it('are put in place by the rename of the file system that was given, and not by a move that does not know of it', async () => {
    const { fs, renamed } = spied();
    const files = createDiskMemoryFiles(dir, { fs });

    await files.write('memory.bin', bytes('sealed'));

    expect(renamed).toEqual(['memory.bin']);
    expect(native.calls).toEqual([]);
    expect(native.loads).toBe(0);
  });
});

describe('the files of the workflows, as the factory makes them', () => {
  it('are put in place by MoveFileExW with write-through, followed by the flush of their folder, and nothing is loaded before the first write', async () => {
    mkdirSync(dir, { recursive: true });
    const files = createDiskWorkflowFiles(dir);
    expect(native.loads).toBe(0);

    await files.write('workflows.json', bytes('the workflows'));
    await files.write('workflow-history.json', bytes('the history'));

    expect(native.loads).toBe(1);
    expect(native.calls.map((call) => call.flags)).toEqual([
      REPLACE_AND_WRITE_THROUGH,
      REPLACE_AND_WRITE_THROUGH,
    ]);
    expect(native.calls.map((call) => call.to)).toEqual([
      join(dir, 'workflows.json'),
      join(dir, 'workflow-history.json'),
    ]);
    expect(native.folders).toEqual([dir, dir]);
    expect([native.flushes, native.closes]).toEqual([2, 2]);
    expect(readFileSync(join(dir, 'workflows.json'), 'utf8')).toBe('the workflows');
    expect(readFileSync(join(dir, 'workflow-history.json'), 'utf8')).toBe('the history');
  });

  it('are renamed as before off Windows, and by the rename of a file system that was given', async () => {
    platformIs('linux');
    await createDiskWorkflowFiles(dir).write('workflows.json', bytes('the workflows'));
    expect(readFileSync(join(dir, 'workflows.json'), 'utf8')).toBe('the workflows');
    platformIs('win32');

    const { fs, renamed } = spied();
    await createDiskWorkflowFiles(join(dir, 'other'), { fs }).write(
      'workflows.json',
      bytes('the workflows'),
    );

    expect(renamed).toEqual(['workflows.json']);
    expect(native.calls).toEqual([]);
    expect(native.loads).toBe(0);
  });
});

describe('the file that a workflow is exported to, by the ports that the application makes', () => {
  it('is put in place by MoveFileExW with write-through, followed by the flush of its folder', async () => {
    const path = join(dir, 'day.workflow.json');
    const ports = createElectronTransferPorts(() => undefined);
    expect(native.loads).toBe(0);

    await expect(ports.write(path, 'the workflow')).resolves.toBe(true);

    expect(native.calls.map((call) => [call.to, call.flags])).toEqual([
      [path, REPLACE_AND_WRITE_THROUGH],
    ]);
    expect(native.folders).toEqual([dir]);
    expect([native.flushes, native.closes]).toEqual([1, 1]);
    expect(readFileSync(path, 'utf8')).toBe('the workflow');
  });
});

describe('the memory, as the application makes it', () => {
  const secret: SecretCipher = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from([...text].reverse().join(''), 'utf8'),
    decryptString: (sealed) => [...sealed.toString('utf8')].reverse().join(''),
  };

  it('writes the key and the memory, and a forget, through the move that is on the disk when it returns, with no file given to it', async () => {
    let counter = 0;
    const memory = createMemory({
      dir,
      secret,
      enabled: () => true,
      readOnly: () => false,
      isPrivate: () => false,
      changed: () => undefined,
      newId: () => `id-${String((counter += 1)).padStart(5, '0')}`,
      now: () => 1_000,
    });

    const kept = await memory.store.remember('my dog is Bo');
    expect(kept.ok).toBe(true);
    expect(native.calls.map((call) => basename(call.to)).sort()).toEqual([
      'memory.bin',
      'memory.key',
    ]);

    const item = memory.store.view().items[0];
    const forgotten = await memory.store.forget(item?.id ?? '', item?.version ?? 0);
    expect(forgotten.ok).toBe(true);

    expect(native.calls.map((call) => basename(call.to)).slice(2)).toEqual(['memory.bin']);
    expect(native.calls).toHaveLength(3);
    expect(native.calls.every((call) => call.flags === REPLACE_AND_WRITE_THROUGH)).toBe(true);
    expect(native.loads).toBe(1);
  });
});

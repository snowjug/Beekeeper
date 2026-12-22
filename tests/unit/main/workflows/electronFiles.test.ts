import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { open, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type * as FsPromises from 'node:fs/promises';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MovedButNotFlushed, type DurableMove } from '@main/system/win32Move';
import {
  createElectronTransferPorts,
  createNodeTransferFs,
  type TransferFs,
} from '@main/workflows/electronFiles';

// Phase 6, LE-12: the windows of Windows in which the user names a file for a workflow, and the file read and written as far as a workflow needs.

const world = vi.hoisted(() => ({
  shown: [] as Array<{ kind: 'save' | 'open'; parent: unknown; options: Record<string, unknown> }>,
  next: (): Promise<Record<string, unknown>> => Promise.resolve({ canceled: true }),
}));

vi.mock('electron', () => {
  const show =
    (kind: 'save' | 'open') =>
    (...args: unknown[]) => {
      const options = (args.length === 2 ? args[1] : args[0]) as Record<string, unknown>;
      world.shown.push({ kind, parent: args.length === 2 ? args[0] : undefined, options });
      return world.next();
    };
  return { dialog: { showSaveDialog: show('save'), showOpenDialog: show('open') } };
});

// The rename that puts a file in place is the one call of the disk that a test makes fail or refuse, on its way to the real one; what is opened is seen.
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof FsPromises>();
  return { ...original, rename: vi.fn(original.rename), open: vi.fn(original.open) };
});

const parent = (destroyed = false): BrowserWindow =>
  ({ isDestroyed: () => destroyed }) as unknown as BrowserWindow;

beforeEach(() => {
  world.shown.length = 0;
  world.next = () => Promise.resolve({ canceled: true });
});

describe('the window in which the user names the file to write', () => {
  it('is the save window of Windows over the window that asked, with the name proposed, the json files, and the question before a file is replaced', async () => {
    const owner = parent();
    const ports = createElectronTransferPorts(() => owner);
    world.next = () =>
      Promise.resolve({ canceled: false, filePath: 'C:\\Users\\me\\day.workflow.json' });
    const controller = new AbortController();
    await expect(ports.chooseToSave('Start my day.workflow.json', controller.signal)).resolves.toBe(
      'C:\\Users\\me\\day.workflow.json',
    );
    expect(world.shown).toHaveLength(1);
    expect(world.shown[0]?.kind).toBe('save');
    expect(world.shown[0]?.parent).toBe(owner);
    expect(world.shown[0]?.options).toMatchObject({
      title: 'Export a workflow',
      defaultPath: 'Start my day.workflow.json',
      filters: [{ name: 'Beekeeper workflow', extensions: ['json'] }],
      properties: ['showOverwriteConfirmation'],
    });
  });

  it('answers null when the user closes it and when no path comes back, and throws when the window fails: that is no Cancel (c-wire 073434 F3)', async () => {
    const ports = createElectronTransferPorts(() => parent());
    const signal = new AbortController().signal;
    world.next = () => Promise.resolve({ canceled: true, filePath: 'C:\\x.json' });
    await expect(ports.chooseToSave('a.workflow.json', signal)).resolves.toBeNull();
    world.next = () => Promise.resolve({ canceled: false });
    await expect(ports.chooseToSave('a.workflow.json', signal)).resolves.toBeNull();
    world.next = () => Promise.reject(new Error('the window failed'));
    await expect(ports.chooseToSave('a.workflow.json', signal)).rejects.toThrow(
      'the window failed',
    );
    world.next = () => Promise.resolve({ canceled: false, filePath: 'C:\\x.json' });
    await expect(ports.chooseToSave('a.workflow.json', signal)).resolves.toBe('C:\\x.json');
  });

  it('shows no window for a signal that ended, and uses no path that was chosen after the signal ended (a window of this kind cannot be closed from outside)', async () => {
    const ports = createElectronTransferPorts(() => parent());
    const ended = new AbortController();
    ended.abort();
    await expect(ports.chooseToSave('a.workflow.json', ended.signal)).resolves.toBeNull();
    expect(world.shown).toHaveLength(0);
    const later = new AbortController();
    world.next = () => {
      later.abort();
      return Promise.resolve({ canceled: false, filePath: 'C:\\x.json' });
    };
    await expect(ports.chooseToSave('a.workflow.json', later.signal)).resolves.toBeNull();
  });

  it('is shown with no owner when the window that asked is gone', async () => {
    const signal = new AbortController().signal;
    await createElectronTransferPorts(() => parent(true)).chooseToSave('a.workflow.json', signal);
    await createElectronTransferPorts(() => undefined).chooseToSave('a.workflow.json', signal);
    expect(world.shown.map((one) => one.parent)).toEqual([undefined, undefined]);
  });
});

describe('the window in which the user names the file to read', () => {
  it('is the open window of Windows over the window that asked, for one file, with the json files, and gives the first path', async () => {
    const owner = parent();
    const ports = createElectronTransferPorts(() => owner);
    world.next = () =>
      Promise.resolve({
        canceled: false,
        filePaths: ['C:\\Users\\me\\a.json', 'C:\\Users\\me\\b.json'],
      });
    await expect(ports.chooseToOpen(new AbortController().signal)).resolves.toBe(
      'C:\\Users\\me\\a.json',
    );
    expect(world.shown[0]?.kind).toBe('open');
    expect(world.shown[0]?.parent).toBe(owner);
    expect(world.shown[0]?.options).toMatchObject({
      title: 'Import a workflow',
      filters: [{ name: 'Beekeeper workflow', extensions: ['json'] }],
      properties: ['openFile'],
    });
  });

  it('answers null when the user closes it, when no path comes back, and for a signal that ended before or after, and throws when the window fails', async () => {
    const ports = createElectronTransferPorts(() => parent());
    const signal = new AbortController().signal;
    world.next = () => Promise.resolve({ canceled: true, filePaths: ['C:\\x.json'] });
    await expect(ports.chooseToOpen(signal)).resolves.toBeNull();
    world.next = () => Promise.resolve({ canceled: false, filePaths: [] });
    await expect(ports.chooseToOpen(signal)).resolves.toBeNull();
    world.next = () => Promise.reject(new Error('the window failed'));
    await expect(ports.chooseToOpen(signal)).rejects.toThrow('the window failed');
    const ended = new AbortController();
    ended.abort();
    world.shown.length = 0;
    await expect(ports.chooseToOpen(ended.signal)).resolves.toBeNull();
    expect(world.shown).toHaveLength(0);
    const later = new AbortController();
    world.next = () => {
      later.abort();
      return Promise.resolve({ canceled: false, filePaths: ['C:\\x.json'] });
    };
    await expect(ports.chooseToOpen(later.signal)).resolves.toBeNull();
  });

  it('is shown with no owner when the window that asked is gone', async () => {
    const signal = new AbortController().signal;
    await createElectronTransferPorts(() => parent(true)).chooseToOpen(signal);
    await createElectronTransferPorts(() => undefined).chooseToOpen(signal);
    expect(world.shown.map((one) => one.parent)).toEqual([undefined, undefined]);
  });
});

describe('the file that is read, and the file that is written, through a file system of a test', () => {
  const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

  function fake(options: Partial<TransferFs> = {}) {
    const calls: string[] = [];
    const fs: TransferFs = {
      isFile: (path) => {
        calls.push(`isFile ${path}`);
        return Promise.resolve(true);
      },
      readUpTo: (path, max) => {
        calls.push(`readUpTo ${path} ${max}`);
        return Promise.resolve({ bytes: encode('{"a":1}'), more: false });
      },
      write: (path, text) => {
        calls.push(`write ${path} ${text}`);
        return Promise.resolve();
      },
      ...options,
    };
    return { fs, calls, ports: createElectronTransferPorts(() => undefined, fs) };
  }

  it('reads a regular file as far as the limit that is asked for, and gives its text', async () => {
    const { ports, calls } = fake();
    await expect(ports.read('C:\\x.json', 1000)).resolves.toEqual({ ok: true, text: '{"a":1}' });
    expect(calls).toEqual(['isFile C:\\x.json', 'readUpTo C:\\x.json 1000']);
  });

  it('answers too-large for a file that has more than the limit, and reads no more of it', async () => {
    const { ports } = fake({
      readUpTo: () => Promise.resolve({ bytes: encode('{"a"'), more: true }),
    });
    await expect(ports.read('C:\\x.json', 4)).resolves.toEqual({ ok: false, reason: 'too-large' });
  });

  it('takes the byte order mark that an editor puts first out of the text', async () => {
    const { ports } = fake({
      readUpTo: () =>
        Promise.resolve({ bytes: new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]), more: false }),
    });
    await expect(ports.read('C:\\x.json', 100)).resolves.toEqual({ ok: true, text: '{}' });
  });

  it('answers unreadable for something that is not a regular file, for bytes that are not text, and for any failure', async () => {
    const not = fake({ isFile: () => Promise.resolve(false) });
    await expect(not.ports.read('C:\\dir', 100)).resolves.toEqual({
      ok: false,
      reason: 'unreadable',
    });
    expect(not.calls).toEqual([]);
    const bytes = fake({
      readUpTo: () =>
        Promise.resolve({ bytes: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), more: false }),
    });
    await expect(bytes.ports.read('C:\\x.json', 100)).resolves.toEqual({
      ok: false,
      reason: 'unreadable',
    });
    const missing = fake({
      isFile: () => Promise.reject(new Error('ENOENT: C:\\Users\\Priya\\x.json')),
    });
    await expect(missing.ports.read('C:\\x.json', 100)).resolves.toEqual({
      ok: false,
      reason: 'unreadable',
    });
    const failing = fake({ readUpTo: () => Promise.reject(new Error('EBUSY')) });
    await expect(failing.ports.read('C:\\x.json', 100)).resolves.toEqual({
      ok: false,
      reason: 'unreadable',
    });
  });

  it('writes the text, in one piece, to the path, and says false when it could not', async () => {
    const { ports, calls } = fake();
    await expect(ports.write('C:\\out.json', '{"a":1}\n')).resolves.toBe(true);
    expect(calls).toEqual(['write C:\\out.json {"a":1}\n']);
    const failing = fake({ write: () => Promise.reject(new Error('EACCES')) });
    await expect(failing.ports.write('C:\\out.json', 'x')).resolves.toBe(false);
  });
});

describe('the file that is read and written on the disk', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bk-transfer-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // The checks of the disk here are of the rename, which puts a file in place where there is no move of Windows (off Windows); the move has checks of its own below.
  const ports = () =>
    createElectronTransferPorts(() => undefined, createNodeTransferFs({ durableMove: undefined }));

  it('writes a file whose name is as long as a name may be, for the file of its own has a short name (c-adv 074652 F3)', async () => {
    const path = join(dir, `${'a'.repeat(240)}.json`);
    writeFileSync(path, 'old');
    await expect(ports().write(path, 'new')).resolves.toBe(true);
    expect(readFileSync(path, 'utf8')).toBe('new');
    expect(readdirSync(dir)).toEqual([basename(path)]);
  });

  it('flushes, after the rename, what keeps the name of the file: its folder, and on Windows, which cannot open one so, the file itself', async () => {
    const path = join(dir, 'kept.json');
    vi.mocked(open).mockClear();
    vi.mocked(rename).mockClear();
    await expect(ports().write(path, 'new')).resolves.toBe(true);
    const flushed = process.platform === 'win32' ? path : dir;
    const last = vi.mocked(open).mock.calls.length - 1;
    expect(vi.mocked(open).mock.calls[last]?.[0]).toBe(flushed);
    expect(vi.mocked(open).mock.invocationCallOrder[last]).toBeGreaterThan(
      vi.mocked(rename).mock.invocationCallOrder[0] as number,
    );
  });

  it('reads a file of exactly the limit, and calls a file of one byte more too large, without reading it whole', async () => {
    writeFileSync(join(dir, 'exact.json'), 'a'.repeat(100));
    writeFileSync(join(dir, 'over.json'), 'a'.repeat(101));
    writeFileSync(join(dir, 'empty.json'), '');
    await expect(ports().read(join(dir, 'exact.json'), 100)).resolves.toEqual({
      ok: true,
      text: 'a'.repeat(100),
    });
    await expect(ports().read(join(dir, 'over.json'), 100)).resolves.toEqual({
      ok: false,
      reason: 'too-large',
    });
    await expect(ports().read(join(dir, 'empty.json'), 100)).resolves.toEqual({
      ok: true,
      text: '',
    });
  });

  it('asks the disk for no more than one byte past the limit, however large the file is', async () => {
    writeFileSync(join(dir, 'big.json'), 'a'.repeat(1_000_000));
    const probe = await open(join(dir, 'big.json'), 'r');
    const prototype = Object.getPrototypeOf(probe) as { read: (...args: unknown[]) => unknown };
    await probe.close();
    const spy = vi.spyOn(prototype, 'read');
    try {
      await expect(ports().read(join(dir, 'big.json'), 100)).resolves.toEqual({
        ok: false,
        reason: 'too-large',
      });
      expect(spy.mock.calls.map((call) => call[2])).toEqual([101]);
    } finally {
      spy.mockRestore();
    }
  });

  it('reads UTF-8 text with the byte order mark taken off, and a file that is not UTF-8 is unreadable', async () => {
    writeFileSync(
      join(dir, 'bom.json'),
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"é":1}')]),
    );
    writeFileSync(join(dir, 'latin1.json'), Buffer.from([0x7b, 0xe9, 0x7d]));
    await expect(ports().read(join(dir, 'bom.json'), 100)).resolves.toEqual({
      ok: true,
      text: '{"é":1}',
    });
    await expect(ports().read(join(dir, 'latin1.json'), 100)).resolves.toEqual({
      ok: false,
      reason: 'unreadable',
    });
  });

  it('calls a folder and a file that is not there unreadable', async () => {
    mkdirSync(join(dir, 'folder.json'));
    await expect(ports().read(join(dir, 'folder.json'), 100)).resolves.toEqual({
      ok: false,
      reason: 'unreadable',
    });
    await expect(ports().read(join(dir, 'none.json'), 100)).resolves.toEqual({
      ok: false,
      reason: 'unreadable',
    });
  });

  it('writes the text as UTF-8, replacing what was there, and says false for a path that cannot be written', async () => {
    const path = join(dir, 'out.json');
    writeFileSync(path, 'old and longer than the new text');
    await expect(ports().write(path, '{"é":1}\n')).resolves.toBe(true);
    expect(readFileSync(path, 'utf8')).toBe('{"é":1}\n');
    expect(readFileSync(path).length).toBe(Buffer.byteLength('{"é":1}\n'));
    await expect(ports().write(join(dir, 'no', 'such', 'folder.json'), 'x')).resolves.toBe(false);
  });

  it('puts the text in place by a rename of a file of its own, so that nothing is left beside the file', async () => {
    const path = join(dir, 'out.json');
    writeFileSync(path, 'old');
    await expect(ports().write(path, 'new')).resolves.toBe(true);
    expect(readFileSync(path, 'utf8')).toBe('new');
    expect(readdirSync(dir)).toEqual(['out.json']);
    await expect(ports().write(join(dir, 'fresh.json'), 'first')).resolves.toBe(true);
    expect(readdirSync(dir).sort()).toEqual(['fresh.json', 'out.json']);
  });

  it('leaves the file that was there as it was, whole, and nothing beside it, when the rename that puts the new text in place fails', async () => {
    const path = join(dir, 'out.json');
    writeFileSync(path, 'old');
    vi.mocked(rename).mockRejectedValueOnce(
      Object.assign(new Error('There is no room on the disk.'), { code: 'ENOSPC' }),
    );
    await expect(ports().write(path, 'new')).resolves.toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['out.json']);
  });

  it('tries the rename again when Windows refuses it for a moment, and puts the text in place', async () => {
    const path = join(dir, 'out.json');
    writeFileSync(path, 'old');
    const calls = vi.mocked(rename).mock.calls.length;
    for (const code of ['EBUSY', 'EPERM']) {
      vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error('refused'), { code }));
    }
    await expect(ports().write(path, 'new')).resolves.toBe(true);
    expect(readFileSync(path, 'utf8')).toBe('new');
    expect(vi.mocked(rename).mock.calls.length - calls).toBe(3);
    expect(readdirSync(dir)).toEqual(['out.json']);
  });

  it('does not try again a rename that fails for another reason, and leaves nothing beside the file', async () => {
    const path = join(dir, 'out.json');
    writeFileSync(path, 'old');
    const calls = vi.mocked(rename).mock.calls.length;
    vi.mocked(rename).mockRejectedValueOnce(
      Object.assign(new Error('There is no room on the disk.'), { code: 'ENOSPC' }),
    );
    await expect(ports().write(path, 'new')).resolves.toBe(false);
    expect(vi.mocked(rename).mock.calls.length - calls).toBe(1);
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['out.json']);
  });

  it('leaves what was there as it was, and nothing beside it, when the text cannot be put in place', async () => {
    const target = join(dir, 'out.json');
    mkdirSync(target);
    writeFileSync(join(target, 'inside.txt'), 'kept');
    await expect(ports().write(target, 'new')).resolves.toBe(false);
    expect(readFileSync(join(target, 'inside.txt'), 'utf8')).toBe('kept');
    expect(readdirSync(dir)).toEqual(['out.json']);
  });
});

describe('the file that is put in place by the move that is on the disk when it returns (c-win 074035 F1 and F2)', () => {
  const refused = (code: string): Error => Object.assign(new Error('refused'), { code });
  /** As Windows moves a file over another: a read-only one is not replaced. */
  const windowsMove: DurableMove = (from, to) => {
    if (existsSync(to) && (statSync(to).mode & 0o200) === 0) throw refused('EPERM');
    renameSync(from, to);
  };

  let dir = '';
  let path = '';
  let waits: number[] = [];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bk-export-'));
    path = join(dir, 'day.workflow.json');
    writeFileSync(path, 'old');
    waits = [];
  });
  afterEach(() => {
    if (existsSync(path)) chmodSync(path, 0o644);
    rmSync(dir, { recursive: true, force: true });
  });

  const portsOver = (move: DurableMove | undefined) =>
    createElectronTransferPorts(
      () => undefined,
      createNodeTransferFs({
        durableMove: () => Promise.resolve(move),
        sleep: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      }),
    );

  async function syncSpy() {
    const probe = await open(path, 'r');
    const prototype = Object.getPrototypeOf(probe) as { sync: () => Promise<void> };
    await probe.close();
    return vi.spyOn(prototype, 'sync');
  }

  it('does not replace the file when a stop comes while a held file is waited for (c-adv 153753 F1, c-cor 142657 F1, c-wire 143523 F1, c-win 153329 F1)', async () => {
    let stopped = false;
    let tries = 0;
    const port = createElectronTransferPorts(
      () => undefined,
      createNodeTransferFs({
        durableMove: () =>
          Promise.resolve((from: string, to: string) => {
            tries += 1;
            if (tries === 1) throw refused('EBUSY');
            renameSync(from, to);
          }),
        // The other program lets the file go while the stop comes.
        sleep: () => {
          stopped = true;
          return Promise.resolve();
        },
      }),
    );
    await expect(port.write(path, 'new', () => stopped)).resolves.toBe(false);
    expect(tries).toBe(1);
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['day.workflow.json']);
  });

  it('moves nothing over the file when it was stopped before the first try', async () => {
    const moved = vi.fn(windowsMove);
    await expect(portsOver(moved).write(path, 'new', () => true)).resolves.toBe(false);
    expect(moved).not.toHaveBeenCalled();
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['day.workflow.json']);
  });

  it('flushes the text to a file of a short name of its own, then moves that over the file by the durable move and renames nothing', async () => {
    const sync = await syncSpy();
    let syncedBeforeTheMove = 0;
    const move = vi.fn<DurableMove>((from, to) => {
      syncedBeforeTheMove = sync.mock.calls.length;
      windowsMove(from, to);
    });
    const renames = vi.mocked(rename).mock.calls.length;
    try {
      await expect(portsOver(move).write(path, 'new')).resolves.toBe(true);
    } finally {
      sync.mockRestore();
    }
    expect(syncedBeforeTheMove).toBe(1);
    expect(move).toHaveBeenCalledTimes(1);
    const [from = '', to] = move.mock.calls[0] ?? [];
    expect(to).toBe(path);
    expect(dirname(from)).toBe(dir);
    expect(basename(from)).toMatch(/^beekeeper-[0-9a-f]{12}\.tmp$/);
    expect(vi.mocked(rename).mock.calls.length).toBe(renames);
    expect(readFileSync(path, 'utf8')).toBe('new');
    expect(readdirSync(dir)).toEqual(['day.workflow.json']);
  });

  it('says false, and moves nothing over the file, when the text could not be flushed', async () => {
    const sync = await syncSpy();
    sync.mockRejectedValueOnce(refused('EIO'));
    const move = vi.fn(windowsMove);
    try {
      await expect(portsOver(move).write(path, 'new')).resolves.toBe(false);
    } finally {
      sync.mockRestore();
    }
    expect(move).not.toHaveBeenCalled();
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['day.workflow.json']);
  });

  it('says false for a move that was made but is not known to be on the disk, and does not make it again', async () => {
    const move = vi.fn<DurableMove>((from, to) => {
      renameSync(from, to);
      throw new MovedButNotFlushed('EBUSY', 'the folder could not be flushed');
    });
    await expect(portsOver(move).write(path, 'new')).resolves.toBe(false);
    expect(move).toHaveBeenCalledTimes(1);
    expect(readFileSync(path, 'utf8')).toBe('new');
    expect(readdirSync(dir)).toEqual(['day.workflow.json']);
  });

  it('tries the move again as long as the store does: six refusals for a file that is held, within a second, still succeed', async () => {
    const move = vi.fn(windowsMove);
    for (let n = 0; n < 6; n += 1) {
      move.mockImplementationOnce(() => {
        throw refused('EBUSY');
      });
    }
    await expect(portsOver(move).write(path, 'new')).resolves.toBe(true);
    expect(waits).toHaveLength(6);
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeLessThan(1000);
    expect(readFileSync(path, 'utf8')).toBe('new');
  });

  it('writes nothing, and says false, on Windows when the durable move cannot be had', async () => {
    const renames = vi.mocked(rename).mock.calls.length;
    await expect(portsOver(undefined).write(path, 'new')).resolves.toBe(false);
    expect(vi.mocked(rename).mock.calls.length).toBe(renames);
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['day.workflow.json']);
  });

  it('replaces a read-only file that the user said yes to replace, once its attribute is cleared', async () => {
    chmodSync(path, 0o444);
    const move = vi.fn(windowsMove);
    await expect(portsOver(move).write(path, 'new')).resolves.toBe(true);
    expect(move).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([]);
    expect(readFileSync(path, 'utf8')).toBe('new');
    expect(readdirSync(dir)).toEqual(['day.workflow.json']);
  });

  it('gives a read-only file its attribute back when it still cannot be replaced, and leaves it as it was', async () => {
    chmodSync(path, 0o444);
    const move = vi.fn<DurableMove>(() => {
      throw refused('EPERM');
    });
    await expect(portsOver(move).write(path, 'new')).resolves.toBe(false);
    expect(statSync(path).mode & 0o200).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['day.workflow.json']);
  });
});

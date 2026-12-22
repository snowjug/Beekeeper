import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as FsPromises from 'node:fs/promises';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElectronTransferPorts, type TransferFs } from '@main/workflows/electronFiles';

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

// The rename that puts a file in place is the one call of the disk that a test makes fail or refuse, on its way to the real one.
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof FsPromises>();
  return { ...original, rename: vi.fn(original.rename) };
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

  const ports = () => createElectronTransferPorts(() => undefined);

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

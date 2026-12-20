import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DESKDIVE_WINDOWS_X64, engineSpecFor, type EngineSpec } from '@shared/hive/engine';
import { EngineManager, type ArchiveExtractor } from '@main/drive/engineManager';
import { DeskDiveEngine } from '@main/hive/drive/engine';
import { createFakeLogger } from '../commands/helpers';
import { FakeDeskDive, FakeLauncher } from '../hive/drive/fakeDeskDive';

const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const PROGRAM = Buffer.from('MZ-this-is-the-program'.repeat(40));
const ARCHIVE = Buffer.from('PK-fake-archive-bytes'.repeat(100));

const SPEC: EngineSpec = {
  ...DESKDIVE_WINDOWS_X64,
  artifact: {
    url: 'https://example.test/releases/deskdive.zip',
    archiveBytes: ARCHIVE.length,
    archiveSha256: sha(ARCHIVE),
    file: 'deskdive.exe',
    fileBytes: PROGRAM.length,
    fileSha256: sha(PROGRAM),
  },
};

let root: string;
let served: Buffer | null;
const fetchSpy = vi.fn();

const fakeFetch = ((url: string) => {
  fetchSpy(url);
  if (served === null) return Promise.resolve(new Response(null, { status: 404 }));
  return Promise.resolve(new Response(new Uint8Array(served), { status: 200 }));
}) as unknown as typeof fetch;

/** Unpacks the way the real archive does: the program, and nothing else. */
const goodExtractor: ArchiveExtractor = async (_archive, destination) => {
  await writeFile(join(destination, 'deskdive.exe'), PROGRAM);
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'beekeeper-engine-'));
  served = ARCHIVE;
  fetchSpy.mockClear();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function manager(extra: Partial<ConstructorParameters<typeof EngineManager>[0]> = {}) {
  return new EngineManager({
    rootDir: root,
    fetch: fakeFetch,
    logger: createFakeLogger(),
    extract: goodExtractor,
    spec: SPEC,
    backoffMs: () => 1,
    ...extra,
  });
}

async function installed() {
  const engines = manager();
  await engines.install();
  return engines;
}

describe('the program that is pinned', () => {
  it('is DeskDive 0.3.0 for Windows on an x64 PC, with the sums that were measured, and for nothing else', () => {
    const spec = engineSpecFor('win32', 'x64');
    expect(spec).toBe(DESKDIVE_WINDOWS_X64);
    expect(spec?.version).toBe('0.3.0');
    expect(spec?.artifact).toEqual({
      url: 'https://github.com/lymvista/DeskDive/releases/download/v0.3.0/deskdive-x86_64-pc-windows-msvc.zip',
      archiveBytes: 5_742_948,
      archiveSha256: 'b5cc60c79c134f44f46b2bf4dd5660092c7e0c5d501e1eed46d59fa72b4c2926',
      file: 'deskdive.exe',
      fileBytes: 13_872_128,
      fileSha256: 'ec4be660b61f09675adb0bf3c495591b9e35792ae4e61966b9d656b787faca6e',
    });
    expect(engineSpecFor('linux', 'x64')).toBeNull();
    expect(engineSpecFor('darwin', 'arm64')).toBeNull();
    expect(engineSpecFor('win32', 'arm64')).toBeNull();
  });
});

describe('a computer with no engine yet', () => {
  it('says it is missing, what it would download, and has no program to start', () => {
    const engines = manager();
    expect(engines.status()).toMatchObject({
      state: 'missing',
      supported: true,
      version: '0.3.0',
      name: 'DeskDive',
      totalBytes: ARCHIVE.length,
      receivedBytes: 0,
    });
    expect(engines.binaryPath()).toBeNull();
  });

  it('has nothing to download on a computer the program is not pinned for, and downloads nothing', async () => {
    const engines = manager({ spec: null });
    expect(engines.status()).toMatchObject({ state: 'missing', supported: false });
    await engines.install();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(engines.binaryPath()).toBeNull();
  });
});

describe('installing', () => {
  it('downloads, checks the archive, unpacks, checks the program, and keeps only the program', async () => {
    const engines = manager();
    const states: string[] = [];
    engines.onChange(() => states.push(engines.status().state));
    await engines.install();

    expect(fetchSpy).toHaveBeenCalledWith(SPEC.artifact.url);
    expect(states).toContain('downloading');
    expect(states).toContain('extracting');
    expect(states.at(-1)).toBe('ready');
    expect(engines.status()).toMatchObject({ state: 'ready', receivedBytes: ARCHIVE.length });

    const path = engines.binaryPath();
    expect(path).toBe(join(root, '0.3.0', 'deskdive.exe'));
    expect(await readFile(path ?? '')).toEqual(PROGRAM);
    // The archive and the place it was unpacked in are gone; the version folder holds the program and its note.
    expect((await readdir(root)).sort()).toEqual(['0.3.0']);
    expect((await readdir(join(root, '0.3.0'))).sort()).toEqual(['deskdive.exe', 'engine.json']);
  });

  it('reports progress as it downloads', async () => {
    const engines = manager();
    const seen: number[] = [];
    engines.onChange(() => seen.push(engines.status().receivedBytes));
    await engines.install();
    expect(Math.max(...seen)).toBe(ARCHIVE.length);
  });

  it('installs once for calls that come together', async () => {
    const engines = manager();
    await Promise.all([engines.install(), engines.install()]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the engine is there', async () => {
    const engines = await installed();
    fetchSpy.mockClear();
    await engines.install();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(engines.status().state).toBe('ready');
  });

  it('refuses an archive that is not the pinned one, and keeps nothing of it', async () => {
    served = Buffer.from('X'.repeat(ARCHIVE.length));
    const engines = manager();
    await engines.install();
    expect(engines.status()).toMatchObject({ state: 'error' });
    expect(engines.status().message).toMatch(/checksum/i);
    expect(engines.binaryPath()).toBeNull();
    expect(await readdir(root)).not.toContain('0.3.0');
  });

  it('refuses a program that is not the pinned one, though the archive was, and keeps nothing of it', async () => {
    const engines = manager({
      extract: async (_archive, destination) => {
        await writeFile(join(destination, 'deskdive.exe'), Buffer.from('E'.repeat(PROGRAM.length)));
      },
    });
    await engines.install();
    expect(engines.status()).toMatchObject({ state: 'error' });
    expect(engines.status().message).toMatch(/program/i);
    expect(engines.binaryPath()).toBeNull();
    expect(await readdir(root)).toEqual([]);
  });

  it.each([
    ['another file next to it', ['deskdive.exe', 'extra.dll']],
    ['a folder', ['deskdive.exe', 'sub/']],
    ['no program', ['readme.txt']],
  ])('refuses an archive with %s', async (_name, entries) => {
    const engines = manager({
      extract: async (_archive, destination) => {
        for (const entry of entries) {
          if (entry.endsWith('/')) await mkdir(join(destination, entry), { recursive: true });
          else await writeFile(join(destination, entry), entry === 'deskdive.exe' ? PROGRAM : 'x');
        }
      },
    });
    await engines.install();
    expect(engines.status().state).toBe('error');
    expect(engines.binaryPath()).toBeNull();
    expect(await readdir(root)).toEqual([]);
  });

  it('says so in words when the archive cannot be unpacked, and can be tried again', async () => {
    let fails = true;
    const engines = manager({
      extract: async (archive, destination, signal) => {
        if (fails) throw new Error('tar failed: C:\\secret\\path');
        await goodExtractor(archive, destination, signal);
      },
    });
    await engines.install();
    expect(engines.status().state).toBe('error');
    expect(engines.status().message).toMatch(/unpack/i);
    expect(engines.status().message).not.toContain('secret');
    fails = false;
    await engines.install();
    expect(engines.status().state).toBe('ready');
  });

  it('says so in words when the download fails, and can be tried again', async () => {
    served = null;
    const engines = manager();
    await engines.install();
    expect(engines.status().state).toBe('error');
    expect(engines.status().message).toMatch(/HTTP 404/);
    served = ARCHIVE;
    await engines.install();
    expect(engines.status().state).toBe('ready');
  });

  it('can be cancelled while it downloads, and then there is nothing wrong, only nothing there', async () => {
    // Like a real fetch, aborting the request breaks the body that is being read.
    const slow = ((url: string, init?: { signal?: AbortSignal }) => {
      fetchSpy(url);
      const held: { stream: ReadableStreamDefaultController<Uint8Array> | null } = { stream: null };
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          held.stream = controller;
        },
      });
      init?.signal?.addEventListener('abort', () => {
        held.stream?.error(new DOMException('aborted', 'AbortError'));
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    }) as unknown as typeof fetch;
    const engines = manager({ fetch: slow });
    const running = engines.install();
    await vi.waitFor(() => expect(engines.status().state).toBe('downloading'));
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    engines.cancel();
    await running;
    expect(engines.status().state).toBe('missing');
    expect(engines.status().message).toBeUndefined();
  });
});

describe('an engine that is there', () => {
  it('is found again by the next start of the app, with no download', async () => {
    await installed();
    fetchSpy.mockClear();
    const again = manager();
    expect(again.status().state).toBe('ready');
    expect(again.binaryPath()).toBe(join(root, '0.3.0', 'deskdive.exe'));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('is not started when the file was changed, even to one of the same size', async () => {
    await installed();
    await writeFile(join(root, '0.3.0', 'deskdive.exe'), Buffer.from('E'.repeat(PROGRAM.length)));
    const again = manager();
    expect(again.binaryPath()).toBeNull();
    expect(again.status().state).toBe('error');
    expect(again.status().message).toMatch(/changed/i);
  });

  it('says where its program is for telling its windows from others, without reading the file, so that a survey of many windows does not hash it again and again', async () => {
    const engines = await installed();
    const place = join(root, '0.3.0', 'deskdive.exe');
    // Not read at all: a file that is not the program any more is where it was, and is still the program's window.
    await writeFile(place, Buffer.from('E'.repeat(PROGRAM.length)));
    expect(engines.imagePath()).toBe(place);
    expect(engines.status().state).toBe('ready');
    // Starting it is another matter: that is checked, and the state says so.
    expect(engines.binaryPath()).toBeNull();
    expect(engines.status().state).toBe('error');
  });

  it('has no place to tell its windows by when there is no program, or while it is being removed', async () => {
    const missing = manager();
    expect(missing.imagePath()).toBeNull();
    const engines = await installed();
    expect(engines.imagePath()).not.toBeNull();
    const removing = engines.remove();
    expect(engines.imagePath()).toBeNull();
    await removing;
  });

  it('is missing when the file is gone or is a different size', async () => {
    await installed();
    await writeFile(join(root, '0.3.0', 'deskdive.exe'), 'short');
    expect(manager().status().state).toBe('missing');
    await rm(join(root, '0.3.0', 'deskdive.exe'));
    expect(manager().status().state).toBe('missing');
  });

  it('is not trusted when its note says another version than the one that is pinned', async () => {
    await installed();
    const note = join(root, '0.3.0', 'engine.json');
    await writeFile(note, JSON.stringify({ version: '0.2.0', file: 'deskdive.exe' }));
    expect(manager().status().state).toBe('missing');
  });

  it('is removed, and then the app can fetch it again', async () => {
    const engines = await installed();
    await engines.remove();
    expect(engines.status().state).toBe('missing');
    expect(engines.binaryPath()).toBeNull();
    expect(await readdir(root)).toEqual([]);
    await engines.install();
    expect(engines.status().state).toBe('ready');
  });

  it('hands out no path to start from the moment its removal begins, so that nothing starts the program that is being deleted', async () => {
    const engines = await installed();
    expect(engines.binaryPath()).not.toBeNull();
    const removing = engines.remove();
    expect(engines.binaryPath()).toBeNull();
    await removing;
    expect(engines.binaryPath()).toBeNull();
  });

  it('keeps nothing from starting while the program is waited for to end, and deletes the file only after that', async () => {
    const engines = await installed();
    let open: () => void = () => undefined;
    const ending = new Promise<void>((resolve) => {
      open = resolve;
    });
    let seen: string | null | undefined;
    const removing = engines.remove(async () => {
      // The program is ending: a call that starts it again, in this moment, finds no file to start.
      seen = engines.binaryPath();
      await ending;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(seen).toBeNull();
    expect(await readdir(root)).not.toEqual([]);
    open();
    await removing;
    expect(await readdir(root)).toEqual([]);
  });

  it('deletes nothing, and hands out the path again, when ending the program failed', async () => {
    const engines = await installed();
    await expect(
      engines.remove(() => Promise.reject(new Error('it would not end'))),
    ).rejects.toThrow('it would not end');
    expect(engines.binaryPath()).toBe(join(root, '0.3.0', 'deskdive.exe'));
    expect(await readdir(root)).not.toEqual([]);
  });

  it('deletes nothing when the real engine has not gone by the deadline: a program that still runs holds its file', async () => {
    const engines = await installed();
    const deskdive = new FakeDeskDive();
    const launcher = new FakeLauncher(deskdive);
    launcher.slowToGo = true;
    const engine = new DeskDiveEngine({
      launcher,
      binary: () => engines.binaryPath(),
      logger: createFakeLogger(),
      version: '0.3.0',
      timeouts: { handshakeMs: 1000, observeMs: 2000, actMs: 3000, stopMs: 500 },
    });
    await engine.state(new AbortController().signal);
    await expect(engines.remove(() => engine.terminate(30))).rejects.toThrow('did not end');
    expect(launcher.last.killed).toBe(true);
    expect(await readdir(root)).not.toEqual([]);
    expect((await stat(join(root, '0.3.0', 'deskdive.exe'))).size).toBe(PROGRAM.length);
    expect(engines.status().state).toBe('ready');
    expect(engines.binaryPath()).toBe(join(root, '0.3.0', 'deskdive.exe'));
  });

  describe('a request to install while it is being removed', () => {
    it('does not start a download beside the deletion: it waits for the removal, and then fetches the engine again', async () => {
      const engines = await installed();
      fetchSpy.mockClear();
      let open: () => void = () => undefined;
      const ending = new Promise<void>((resolve) => {
        open = resolve;
      });
      const removing = engines.remove(() => ending);
      await new Promise((resolve) => setImmediate(resolve));
      const installing = engines.install();
      await new Promise((resolve) => setImmediate(resolve));
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(engines.status().state).toBe('ready');
      open();
      await removing;
      await installing;
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(engines.status().state).toBe('ready');
    });

    it('has nothing to fetch when the removal failed: the engine is still there', async () => {
      const engines = await installed();
      fetchSpy.mockClear();
      const removing = engines.remove(() => Promise.reject(new Error('it would not end')));
      const installing = engines.install();
      await expect(removing).rejects.toThrow('it would not end');
      await installing;
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(engines.status().state).toBe('ready');
    });
  });

  it('is checked against its pinned sum every time it is asked for to be started, not only once', async () => {
    const engines = await installed();
    expect(engines.binaryPath()).toBe(join(root, '0.3.0', 'deskdive.exe'));
    await writeFile(join(root, '0.3.0', 'deskdive.exe'), Buffer.from('E'.repeat(PROGRAM.length)));
    expect(engines.binaryPath()).toBeNull();
    expect(engines.status()).toMatchObject({ state: 'error' });
    expect(engines.status().message).toMatch(/changed/i);
    // Removing it clears the error, and it can be fetched again.
    await engines.remove();
    await engines.install();
    expect(engines.binaryPath()).toBe(join(root, '0.3.0', 'deskdive.exe'));
    expect((await stat(join(root, '0.3.0', 'deskdive.exe'))).size).toBe(PROGRAM.length);
  });
});

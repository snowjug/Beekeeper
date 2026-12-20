import { createHash } from 'node:crypto';
import { readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DESKDIVE_WINDOWS_X64, engineSpecFor, type EngineSpec } from '@shared/hive/engine';
import { EngineManager, type ArchiveExtractor } from '@main/drive/engineManager';
import { DeskDiveEngine } from '@main/hive/drive/engine';
import { createFakeLogger, loggedText } from '../commands/helpers';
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

  it('writes what kind of failure the unpacking, the install and a listener had, and not their words, which can hold a path', async () => {
    const logger = createFakeLogger();
    const engines = manager({
      logger,
      extract: () => Promise.reject(new RangeError('tar failed: C:\\Users\\Priya\\quietly\\tango')),
    });
    engines.onChange(() => {
      throw new TypeError('Priya quietly tango');
    });
    await engines.install();

    expect(logger.warn).toHaveBeenCalledWith(
      'The engine archive could not be unpacked',
      expect.stringMatching(/^RangeError(?: \||$)/),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'The screen engine could not be installed',
      expect.stringMatching(/^EngineInstallError(?: \||$)/),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'A listener of the engine status failed',
      expect.stringMatching(/^TypeError(?: \||$)/),
    );
    expect(loggedText(logger)).not.toMatch(/Priya|quietly|tango/);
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

  it('deletes nothing when what the program started could not be ended, and at no request after that either: it goes on when that is gone', async () => {
    const engines = await installed();
    const launcher = new FakeLauncher(new FakeDeskDive());
    const engine = new DeskDiveEngine({
      launcher,
      binary: () => engines.binaryPath(),
      logger: createFakeLogger(),
      version: '0.3.0',
      timeouts: { handshakeMs: 1000, observeMs: 2000, actMs: 3000, stopMs: 500 },
    });
    await engine.state(new AbortController().signal);
    launcher.last.treeHolds = true;

    // The request that is made again finds the program that was ended, and not a program that is forgotten: what it started may
    // run still, and holds what the engine is made of.
    for (let request = 1; request <= 2; request += 1) {
      await expect(engines.remove(() => engine.terminate())).rejects.toThrow(
        'could not end everything',
      );
      expect(await readdir(root)).not.toEqual([]);
      expect(engines.status().state).toBe('ready');
    }

    launcher.last.treeHolds = false;
    await engines.remove(() => engine.terminate());
    expect(await readdir(root)).toEqual([]);
    expect(engines.status().state).toBe('missing');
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

describe('a removal that cannot delete a file that something still holds', () => {
  const held = (code: string): Error =>
    Object.assign(new Error(`${code}: resource busy or locked`), { code });

  /**
   * An installed engine whose folder cannot be deleted for `times` tries, as Windows says while a file is held: a try that
   * fails has deleted the note of the engine first, so that what is left is half of it.
   */
  async function installedWithHeldFile(code: string, times: number) {
    const state = { held: 0 };
    const waits: number[] = [];
    const removeFolder = vi.fn(async (path: string) => {
      if (state.held > 0 && path.endsWith('0.3.0')) {
        state.held -= 1;
        await rm(join(path, 'engine.json'), { force: true });
        throw held(code);
      }
      await rm(path, { recursive: true, force: true });
    });
    const engines = manager({
      removeFolder,
      wait: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    await engines.install();
    state.held = times;
    const triesOfTheEngineFolder = (): number =>
      removeFolder.mock.calls.filter(([path]) => path.endsWith('0.3.0')).length;
    return { engines, state, waits, triesOfTheEngineFolder };
  }

  it.each(['EBUSY', 'EPERM', 'ENOTEMPTY'])(
    'is tried again, a little longer apart each time, when the error is %s, and goes through when the file is let go of',
    async (code) => {
      const { engines, waits, triesOfTheEngineFolder } = await installedWithHeldFile(code, 2);
      await engines.remove();
      expect(engines.status().state).toBe('missing');
      expect(waits).toEqual([150, 300]);
      expect(triesOfTheEngineFolder()).toBe(3);
      expect(await readdir(root)).toEqual([]);
    },
  );

  it('gives up after a few tries, and the engine is then an error with part of its files gone, and never a ready one', async () => {
    const { engines, waits, triesOfTheEngineFolder } = await installedWithHeldFile('EBUSY', 99);
    await expect(engines.remove()).rejects.toMatchObject({ code: 'EBUSY' });
    expect(triesOfTheEngineFolder()).toBe(5);
    expect(waits).toEqual([150, 300, 450, 600]);
    expect(engines.status().state).toBe('error');
    expect(engines.status().message).toMatch(/could not be removed completely/);
    expect(engines.binaryPath()).toBeNull();
    // Half of it is gone, which is what the state says.
    expect(await readdir(join(root, '0.3.0'))).toEqual(['deskdive.exe']);
  });

  it('can be asked again once the file is let go of, and the error is gone with the engine', async () => {
    const { engines, state } = await installedWithHeldFile('EBUSY', 99);
    await expect(engines.remove()).rejects.toMatchObject({ code: 'EBUSY' });
    state.held = 0;
    await engines.remove();
    expect(engines.status().state).toBe('missing');
    expect(engines.status().message).toBeUndefined();
    expect(await readdir(root)).toEqual([]);
  });

  it('is not tried again for a failure that is none of a file that is held, and is an error all the same', async () => {
    const { engines, waits, triesOfTheEngineFolder } = await installedWithHeldFile('EIO', 99);
    await expect(engines.remove()).rejects.toMatchObject({ code: 'EIO' });
    expect(triesOfTheEngineFolder()).toBe(1);
    expect(waits).toEqual([]);
    expect(engines.status().state).toBe('error');
  });

  it('does not leave an install that joined it with nothing to do: it fetches the engine again, and repairs it', async () => {
    const { engines } = await installedWithHeldFile('EBUSY', 5);
    fetchSpy.mockClear();
    const removing = engines.remove();
    const installing = engines.install();
    await expect(removing).rejects.toMatchObject({ code: 'EBUSY' });
    await installing;
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(engines.status().state).toBe('ready');
    expect(engines.binaryPath()).toBe(join(root, '0.3.0', 'deskdive.exe'));
  });
});

/** Times to give a file, so that two files that a test writes in the same moment do not look alike. */
const LONG_AGO = new Date('2024-01-01T00:00:00Z');
const LATER = new Date('2025-01-01T00:00:00Z');
const LATEST = new Date('2026-01-01T00:00:00Z');

describe('an engine whose file was found changed, or gone, and is put back', () => {
  const place = (): string => join(root, '0.3.0', 'deskdive.exe');

  /** An installed engine whose file was renamed, and found gone when something asked to start it. */
  async function renamed() {
    const engines = await installed();
    await rename(place(), `${place()}.off`);
    expect(engines.binaryPath()).toBeNull();
    expect(engines.status().state).toBe('error');
    return engines;
  }

  it('is the engine again when the file has its name back: nobody has to press anything', async () => {
    const engines = await renamed();
    const told = vi.fn();
    engines.onChange(told);
    await rename(`${place()}.off`, place());
    expect(engines.status()).toMatchObject({
      state: 'ready',
      receivedBytes: SPEC.artifact.archiveBytes,
    });
    expect(engines.status().message).toBeUndefined();
    expect(told).toHaveBeenCalledTimes(1);
    expect(engines.binaryPath()).toBe(place());
  });

  it('hands out its path again at the very next start, without anything having asked for its status before', async () => {
    const engines = await renamed();
    await rename(`${place()}.off`, place());
    expect(engines.binaryPath()).toBe(place());
    expect(engines.status().state).toBe('ready');
  });

  it('says where its program is again to tell its windows by once something that looks at the file has found it back, and not before: asking for that path reads and looks at nothing', async () => {
    const engines = await renamed();
    expect(engines.imagePath()).toBeNull();
    await rename(`${place()}.off`, place());
    expect(engines.imagePath()).toBeNull();
    expect(engines.status().state).toBe('ready');
    expect(engines.imagePath()).toBe(place());
  });

  it('downloads nothing for a request to install when the file is back: it is the engine already', async () => {
    const engines = await renamed();
    await rename(`${place()}.off`, place());
    fetchSpy.mockClear();
    await engines.install();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(engines.status().state).toBe('ready');
  });

  /** A file that is another file, as written some time ago: one written a moment ago by the test would share its time. */
  const putOther = async (content: Buffer | string): Promise<void> => {
    await writeFile(place(), content);
    await utimes(place(), LONG_AGO, LONG_AGO);
  };

  it.each([
    ['is not there', () => Promise.resolve()],
    ['is another file of the same size', () => putOther(Buffer.from('E'.repeat(PROGRAM.length)))],
    ['is another file of another size', () => putOther('short')],
  ])('stays an error while the file %s, and says that it was changed', async (_what, put) => {
    const engines = await renamed();
    await put();
    expect(engines.status().state).toBe('error');
    expect(engines.status().message).toMatch(/changed/i);
    expect(engines.binaryPath()).toBeNull();
    // And is the engine again as soon as the file is the program again.
    await writeFile(place(), PROGRAM);
    await utimes(place(), LATER, LATER);
    expect(engines.status().state).toBe('ready');
  });

  it('is no engine to go back to when it was not the file that was the matter: an install that failed stays failed', async () => {
    served = null;
    const engines = manager();
    await engines.install();
    expect(engines.status().state).toBe('error');
    await mkdir(join(root, '0.3.0'), { recursive: true });
    await writeFile(place(), PROGRAM);
    expect(engines.status().state).toBe('error');
    expect(engines.status().message).not.toMatch(/was changed after it was downloaded/);
  });

  it('is not made ready again while it is being removed', async () => {
    const engines = await renamed();
    await rename(`${place()}.off`, place());
    const removing = engines.remove();
    expect(engines.status().state).toBe('error');
    expect(engines.binaryPath()).toBeNull();
    await removing;
    expect(engines.status().state).toBe('missing');
  });
});

describe('an engine whose file is not the program, asked about by every window of a survey', () => {
  const place = (): string => join(root, '0.3.0', 'deskdive.exe');
  const OTHER = Buffer.from('E'.repeat(PROGRAM.length));

  /** A manager that counts each time it reads the program's file. */
  function counting(extra: Partial<ConstructorParameters<typeof EngineManager>[0]> = {}) {
    const reads: string[] = [];
    const engines = manager({
      readFile: (path) => {
        reads.push(path);
        return readFileSync(path);
      },
      ...extra,
    });
    return { engines, reads };
  }

  /** An installed engine whose file was swapped for another file, and found to be so when something asked to start it. */
  async function swapped(extra: Partial<ConstructorParameters<typeof EngineManager>[0]> = {}) {
    const { engines, reads } = counting(extra);
    await engines.install();
    await writeFile(place(), OTHER);
    await utimes(place(), LONG_AGO, LONG_AGO);
    expect(engines.binaryPath()).toBeNull();
    return { engines, reads };
  }

  it('reads the file once, however often it is asked about: a survey of thirty windows is not thirty sums of the whole program', async () => {
    const { engines, reads } = await swapped();
    expect(reads).toHaveLength(1);
    for (let asked = 0; asked < 50; asked += 1) {
      expect(engines.imagePath()).toBeNull();
      expect(engines.status().state).toBe('error');
      expect(engines.binaryPath()).toBeNull();
    }
    expect(reads).toHaveLength(1);
  });

  it.each([
    [
      'its size',
      async () => {
        await writeFile(place(), 'another, and shorter');
        await utimes(place(), LONG_AGO, LONG_AGO);
      },
    ],
    [
      'the time of its last change',
      async () => {
        await writeFile(place(), Buffer.from('F'.repeat(PROGRAM.length)));
        await utimes(place(), LATER, LATER);
      },
    ],
  ])('reads the file again when %s is not what it was, and not before', async (_what, change) => {
    const { engines, reads } = await swapped();
    for (let asked = 0; asked < 50; asked += 1) engines.status();
    expect(reads).toHaveLength(1);
    await change();
    expect(engines.status().state).toBe('error');
    expect(reads).toHaveLength(2);
    for (let asked = 0; asked < 50; asked += 1) engines.status();
    expect(reads).toHaveLength(2);
    // The program put in its place is a file that is not as it was either: the engine is ready again.
    await writeFile(place(), PROGRAM);
    await utimes(place(), LATEST, LATEST);
    expect(engines.status().state).toBe('ready');
    expect(reads).toHaveLength(3);
  });

  it('reads the file each time its size and its time cannot be told: nothing is known of it then', async () => {
    let told = true;
    const { engines, reads } = await swapped({
      statFile: (path) => {
        if (!told) throw new Error('EPERM');
        return statSync(path);
      },
    });
    expect(reads).toHaveLength(1);
    told = false;
    for (let asked = 0; asked < 3; asked += 1) expect(engines.status().state).toBe('error');
    expect(reads).toHaveLength(4);
    // And it is the engine again when it is the program, though nothing of it can be told.
    await writeFile(place(), PROGRAM);
    expect(engines.status().state).toBe('ready');
  });

  it('is not kept waiting by a survey: the path to tell its windows by is given with no read of the file and no look at it, whatever has become of the file', async () => {
    let told = true;
    let looks = 0;
    const { engines, reads } = await swapped({
      statFile: (path) => {
        if (!told) {
          looks += 1;
          throw new Error('EPERM');
        }
        return statSync(path);
      },
    });
    told = false;
    const read = reads.length;
    for (let asked = 0; asked < 50; asked += 1) expect(engines.imagePath()).toBeNull();
    expect(reads).toHaveLength(read);
    expect(looks).toBe(0);
  });

  it('looks again at a file that could not be read, though it is as it was: it may only have been held for a moment', async () => {
    let held = true;
    const engines = manager({
      readFile: (path) => {
        if (held) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        return readFileSync(path);
      },
    });
    await engines.install();
    expect(engines.binaryPath()).toBeNull();
    expect(engines.status().state).toBe('error');
    held = false;
    expect(engines.status().state).toBe('ready');
    expect(engines.binaryPath()).toBe(place());
  });

  it('looks again at a file that was changed while it was read: what was seen of it came before the read', async () => {
    let swap = false;
    const engines = manager({
      readFile: (path) => {
        const bytes = readFileSync(path);
        if (swap) {
          swap = false;
          writeFileSync(path, PROGRAM);
          utimesSync(path, LATER, LATER);
        }
        return bytes;
      },
    });
    await engines.install();
    await writeFile(place(), OTHER);
    await utimes(place(), LONG_AGO, LONG_AGO);
    swap = true;
    // The other file is what was read, and the program is what is there by the time that it is looked at again.
    expect(engines.binaryPath()).toBeNull();
    expect(engines.status().state).toBe('ready');
  });
});

import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProbedWindow } from '@main/hive/drive/windows';
import { createTriggerPorts } from '@main/system/triggerPorts';

// LE-08: what watches for the triggers on this PC, over a real folder and a fake window probe.

const window = (id: string, app: string | null, own = false): ProbedWindow =>
  ({ id, app, own }) as ProbedWindow;

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const tempFolder = async (): Promise<string> => {
  const folder = await mkdtemp(join(tmpdir(), 'bk-trigger-'));
  folders.push(folder);
  return folder;
};

describe('the folder of a trigger', () => {
  const ports = createTriggerPorts({ visible: () => Promise.resolve([]) });

  it('says when something happens in it, until the watch is ended, and lists its files and not its folders', async () => {
    const folder = await tempFolder();
    await mkdir(join(folder, 'sub'));
    const happened = vi.fn();
    const close = ports.watchFolder(folder, happened, () => undefined);
    try {
      await writeFile(join(folder, 'report.pdf'), 'x');
      await vi.waitFor(() => expect(happened).toHaveBeenCalled(), { timeout: 10_000 });
      await expect(ports.filesIn(folder)).resolves.toEqual(['report.pdf']);
    } finally {
      close();
    }
    happened.mockClear();
    await writeFile(join(folder, 'later.txt'), 'x');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(happened).not.toHaveBeenCalled();
  });

  it('watches a folder that is given by a short name of Windows by its long one, for libuv aborts on a change under the short one (libuv 5010)', async () => {
    // A runner of CI gives the temporary folder by a short name itself; its long one is what stands for the resolved folder.
    const long = realpathSync.native(await tempFolder());
    const short = join(tmpdir(), 'BEEKEE~1');
    const asked: string[] = [];
    const resolving = createTriggerPorts(
      { visible: () => Promise.resolve([]) },
      {
        readdir: () => Promise.resolve([]),
        lstat: () => Promise.reject(new Error('none')),
        stat: () => Promise.reject(new Error('none')),
        realpath: (path) => {
          asked.push(path);
          return long;
        },
      },
    );
    const happened = vi.fn();
    const close = resolving.watchFolder(short, happened, () => undefined);
    try {
      await writeFile(join(long, 'report.pdf'), 'x');
      await vi.waitFor(() => expect(happened).toHaveBeenCalled(), { timeout: 10_000 });
    } finally {
      close();
    }
    resolving.watchFolder(long, happened, () => undefined)();
    expect(asked).toEqual([short]);
  });

  it('cannot be watched or listed when it is not there', async () => {
    const folder = join(await tempFolder(), 'gone');
    expect(() =>
      ports.watchFolder(
        folder,
        () => undefined,
        () => undefined,
      ),
    ).toThrow();
    await expect(ports.filesIn(folder)).rejects.toThrow();
  });

  it('is told apart from another folder that takes its place, and is said to be gone when there is none', async () => {
    const root = await tempFolder();
    const folder = join(root, 'in');
    await mkdir(folder);
    const first = await ports.folderAt(folder);
    await expect(ports.folderAt(folder)).resolves.toBe(first);
    await rename(folder, join(root, 'moved'));
    await expect(ports.folderAt(folder)).resolves.toBeNull();
    await mkdir(folder);
    const second = await ports.folderAt(folder);
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  it('is told apart by the time it was made where the drive numbers no file, and as another at each asking where it keeps neither (c-win 072343 F1)', async () => {
    let made = 5n;
    const ports = createTriggerPorts(
      { visible: () => Promise.resolve([]) },
      {
        readdir: () => Promise.resolve([]),
        lstat: () => Promise.reject(new Error('none')),
        stat: () => Promise.resolve({ dev: 1n, ino: 0n, birthtimeNs: made }),
        realpath: (path) => path,
      },
    );
    const first = await ports.folderAt('E:\\in');
    await expect(ports.folderAt('E:\\in')).resolves.toBe(first);
    made = 6n;
    await expect(ports.folderAt('E:\\in')).resolves.not.toBe(first);
    made = 0n;
    const untimed = await ports.folderAt('E:\\in');
    await expect(ports.folderAt('E:\\in')).resolves.not.toBe(untimed);
  });
});

describe('the files of the folder of a trigger', () => {
  it('counts a file that Node calls a link, as a file of OneDrive is, and no folder and no real link (c-win 181814 F1)', async () => {
    const entry = (name: string, kind: 'file' | 'link' | 'folder') => ({
      name,
      isFile: () => kind === 'file',
      isSymbolicLink: () => kind === 'link',
    });
    const asked: string[] = [];
    const ports = createTriggerPorts(
      { visible: () => Promise.resolve([]) },
      {
        readdir: () =>
          Promise.resolve([
            entry('a.txt', 'file'),
            entry('cloud.docx', 'link'),
            entry('junction', 'link'),
            entry('gone', 'link'),
            entry('held.docx', 'link'),
            entry('sub', 'folder'),
          ]),
        lstat: (path) => {
          asked.push(basename(path));
          const failure = path.endsWith('gone')
            ? 'ENOENT'
            : path.endsWith('held.docx')
              ? 'EPERM'
              : null;
          if (failure !== null) {
            return Promise.reject(Object.assign(new Error(failure), { code: failure }));
          }
          return Promise.resolve({ isFile: () => path.endsWith('cloud.docx') });
        },
        stat: () => Promise.reject(new Error('none')),
        realpath: (path) => path,
      },
    );
    // One that cannot be asked about now is neither: it is told apart, so that the watch keeps it as it was (c-cor 201503 F3, c-cor 211131 F1).
    const unsure: string[] = [];
    await expect(ports.filesIn('/d', (name) => unsure.push(name))).resolves.toEqual([
      'a.txt',
      'cloud.docx',
    ]);
    expect(unsure).toEqual(['held.docx']);
    expect(asked.sort()).toEqual(['cloud.docx', 'gone', 'held.docx', 'junction']);
  });
});

describe('the windows of a trigger', () => {
  it('say which shows a folder, and are not told when those out of sight cannot be (c-win 181814 F2, F4)', async () => {
    const folderWindow = { ...window('3', 'explorer.exe'), folder: true as const };
    const ports = createTriggerPorts({
      visible: () => Promise.resolve([folderWindow]),
      notShown: () => Promise.resolve(null),
    });
    await expect(ports.windows(new Set())).resolves.toEqual([
      { id: '3', app: 'explorer.exe', folder: true },
    ]);
    await expect(ports.windows(new Set(['winword.exe']))).resolves.toBeNull();
  });

  it('are those on the screen, without Beekeeper’s own, and those of the programs asked for that are out of sight', async () => {
    const notShown = vi.fn((_signal: AbortSignal, wanted: (app: string) => boolean) =>
      Promise.resolve(wanted('winword.exe') ? [window('9', 'winword.exe')] : []),
    );
    const ports = createTriggerPorts({
      visible: () =>
        Promise.resolve([window('1', 'explorer.exe'), window('2', 'beekeeper.exe', true)]),
      notShown,
    });
    await expect(ports.windows(new Set(['winword.exe']))).resolves.toEqual([
      { id: '1', app: 'explorer.exe' },
      { id: '9', app: 'winword.exe' },
    ]);
    await expect(ports.windows(new Set())).resolves.toEqual([{ id: '1', app: 'explorer.exe' }]);
    expect(notShown).toHaveBeenCalledTimes(1);
  });

  it('are not told when the list of those on the screen cannot be', async () => {
    const ports = createTriggerPorts({ visible: () => Promise.resolve(null) });
    await expect(ports.windows(new Set())).resolves.toBeNull();
  });
});

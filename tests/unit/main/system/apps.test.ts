import { inspect } from 'node:util';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { createPalette } from '@main/hive/tools/palette/service';
import { createAppsApi } from '@main/system/apps';
import type { DriveKind } from '@main/system/drives';
import { resolveSystemPaths, LauncherFailed, type SpawnDetachedFn } from '@main/system/exec';
import type { InstalledApp } from '@main/system/types';
import { silentLogger, type Logger } from '@shared/logger';
import { SettingsSchema } from '@shared/settings';
import {
  childProcessError,
  createMemoryFs,
  fakeExec,
  fakeRunner,
  REMOVABLE_PROGRAMS,
  type ExecCall,
  type RunnerCall,
} from './support';

const APPDATA = 'C:\\Users\\me\\AppData\\Roaming';
const MENU = `${APPDATA}\\Microsoft\\Windows\\Start Menu\\Programs`;
const ENV = { APPDATA, SystemRoot: 'C:\\Windows' };
const PATHS = resolveSystemPaths(ENV);
const SELF = 4242;
const SYSTEM32 = 'C:\\Windows\\System32';

const WINDOWS = [
  { pid: 100, name: 'notepad', title: 'Untitled - Notepad' },
  { pid: 200, name: 'chrome', title: 'New Tab - Google Chrome' },
  { pid: 900, name: 'explorer', title: 'Documents' },
  { pid: SELF, name: 'electron', title: 'Beekeeper' },
  { pid: 4, name: 'svchost', title: 'Windows Service Host' },
];

/** The pid that a call of taskkill is about: the `PID eq 100` of its filters. */
const pidOf = (call: { args: readonly string[] }): string =>
  call.args.find((arg) => arg.startsWith('PID eq '))?.slice(7) ?? '';

interface Options {
  files?: readonly string[];
  /** The programs of Windows that are on the disk (the three that can be removed, by default). */
  programs?: readonly string[];
  uwp?: unknown;
  windows?: unknown;
  /** The windows as they are at the moment each helper call is made, when they change meanwhile. */
  windowsNow?: () => unknown;
  closeReply?: unknown;
  /** What the helper that closes windows does when it is started: the call is given, and its answer is waited for. */
  closeWindows?: (call: RunnerCall) => unknown;
  taskkill?: (pid: string) => void;
  /** Replaces the default (successful) answer of taskkill. */
  execHandler?: (call: ExecCall) => Promise<{ stdout: string; stderr: string }>;
  spawnDetached?: Mock<SpawnDetachedFn>;
  sleep?: (ms: number) => Promise<void>;
  logger?: Logger;
  /** Where a shortcut leads, as Windows says it: the path of its target, or null for one that cannot be read. */
  readShortcut?: (path: string) => string | null;
  /** The arguments of a shortcut, as Windows says them; none when left out. */
  shortcutArgs?: (path: string) => string;
  /** The program that Windows opens a file in, as it says for that kind of file; null when that cannot be told. */
  programForFile?: (path: string) => Promise<string | null>;
  /** Paths on the disk that are links (a symbolic link or a junction), which can lead anywhere. */
  links?: readonly string[];
  /** The time, in milliseconds; it stands still unless the test gives it. */
  now?: () => number;
  /** What a drive is, when it is not a drive of this PC ("X:": "remote", a share that is mapped to a letter). */
  drives?: Readonly<Record<string, DriveKind>>;
  /** The environment of the process, where it is not the plain one (the folder of the aliases of Store apps, for one). */
  env?: NodeJS.ProcessEnv;
}

function setup(options: Options = {}) {
  const files = options.files ?? [
    `${MENU}\\Spotify.lnk`,
    `${MENU}\\Visual Studio Code\\Visual Studio Code.lnk`,
    `${MENU}\\Visual Studio Installer.lnk`,
  ];
  const { runner, calls } = fakeRunner((call: RunnerCall) => {
    switch (call.script) {
      case 'uwp-apps':
        return (
          options.uwp ?? [{ name: 'Photos', appId: 'Microsoft.Windows.Photos_8wekyb3d8bbwe!App' }]
        );
      case 'windows':
        return options.windowsNow?.() ?? options.windows ?? WINDOWS;
      case 'close-windows':
        return options.closeWindows?.(call) ?? options.closeReply ?? { remaining: [] };
      default:
        throw new Error(`unexpected script ${call.script}`);
    }
  });
  const { exec, calls: execCalls } = fakeExec((call) => {
    options.taskkill?.(call.args.find((arg) => arg.startsWith('PID eq '))?.slice(7) ?? '');
    return options.execHandler?.(call) ?? { stdout: '', stderr: '' };
  });
  const spawnDetached = options.spawnDetached ?? vi.fn<SpawnDetachedFn>(() => Promise.resolve());
  const fs = createMemoryFs([...files, ...(options.programs ?? REMOVABLE_PROGRAMS)], {
    ...(options.links === undefined ? {} : { links: options.links }),
    ...(options.drives === undefined ? {} : { drives: options.drives }),
  });
  const read = options.readShortcut;
  const api = createAppsApi({
    runner,
    exec,
    spawnDetached,
    fs,
    env: options.env ?? ENV,
    paths: PATHS,
    logger: options.logger ?? silentLogger,
    now: options.now ?? (() => 0),
    sleep: options.sleep ?? (() => Promise.resolve()),
    selfPid: SELF,
    ...(read === undefined
      ? {}
      : {
          readShortcut: (path: string) => {
            const target = read(path);
            return target === null ? null : { target, args: options.shortcutArgs?.(path) ?? '' };
          },
        }),
    ...(options.programForFile === undefined ? {} : { programForFile: options.programForFile }),
  });
  return { api, calls, execCalls, spawnDetached, fs };
}

describe('findApps', () => {
  it('returns strong matches without waiting for the slow packaged-app list', async () => {
    const never = new Promise<unknown>(() => undefined);
    const sleep = vi.fn(() => new Promise<void>(() => undefined));
    const { api } = setup({ uwp: never, sleep });

    const matches = await api.findApps('notepad');
    expect(matches[0]).toMatchObject({ app: { name: 'Notepad', kind: 'builtin' }, score: 1 });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('waits for the packaged apps when the fast index has no strong match', async () => {
    const sleep = vi.fn(() => new Promise<void>(() => undefined));
    const { api, calls } = setup({ sleep });
    const matches = await api.findApps('photos');
    expect(matches[0]).toMatchObject({
      app: { name: 'Photos', kind: 'uwp', target: 'Microsoft.Windows.Photos_8wekyb3d8bbwe!App' },
      score: 1,
    });
    expect(calls.filter((call) => call.script === 'uwp-apps')).toHaveLength(1);
  });

  it('gives up on a packaged-app list that never arrives', async () => {
    const never = new Promise<unknown>(() => undefined);
    const sleep = vi.fn(() => Promise.resolve());
    const { api } = setup({ uwp: never, sleep });
    const matches = await api.findApps('photos');
    expect(matches).toEqual([]);
    // Nothing matches at all, so the list is waited for to its end.
    expect(sleep).toHaveBeenCalledWith(30_000);
  });

  it('answers from what is listed by now, without waiting, when asked for that', async () => {
    const never = new Promise<unknown>(() => undefined);
    const sleep = vi.fn(() => new Promise<void>(() => undefined));
    const { api } = setup({ uwp: never, sleep });
    const matches = await api.findApps('notep', 5, { indexedOnly: true });
    expect(matches[0]).toMatchObject({ app: { name: 'Notepad', kind: 'builtin' } });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('lets the palette show a packaged app without another key, however long Windows takes to list them', async () => {
    vi.useFakeTimers();
    try {
      let list: (value: unknown) => void = () => undefined;
      const late = new Promise<unknown>((resolve) => (list = resolve));
      const { api } = setup({
        uwp: late,
        sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      });
      setTimeout(
        () => list([{ name: 'Photos', appId: 'Microsoft.Windows.Photos_8wekyb3d8bbwe!App' }]),
        9_000,
      );
      const palette = createPalette({
        settings: () => SettingsSchema.parse({ tools: { palette: true } }),
        isPrivate: () => false,
        commands: () => [],
        routes: (text) => ({ commandId: 'open-app', slots: { query: text.replace('open ', '') } }),
        files: {
          unavailable: () => 'off',
          search: () => Promise.reject(new Error('not used')),
          open: () => Promise.reject(new Error('not used')),
          reveal: () => Promise.reject(new Error('not used')),
        },
        apps: api,
        newId: () => 'r1',
      });
      const first = palette.query('photos', 'slow');
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(first).resolves.toEqual({ items: [], again: true });
      // The first follow-up ends before Windows has listed them, and says to ask again.
      const second = palette.query('photos', 'apps');
      await vi.advanceTimersByTimeAsync(7_500);
      await expect(second).resolves.toMatchObject({ again: true });
      const third = palette.query('photos', 'apps');
      await vi.advanceTimersByTimeAsync(7_000);
      await expect(third).resolves.toEqual({
        items: [{ id: 'app:Photos', kind: 'app', title: 'Photos', text: 'open photos' }],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('understands aliases and returns several candidates best first', async () => {
    const { api } = setup();
    expect((await api.findApps('vs code'))[0]?.app.name).toBe('Visual Studio Code');
    const candidates = await api.findApps('visual studio', 2);
    expect(candidates.map((match) => match.app.name)).toEqual([
      'Visual Studio Code',
      'Visual Studio Installer',
    ]);
  });

  it('returns nothing for an empty or unknown name', async () => {
    const { api } = setup();
    expect(await api.findApps('')).toEqual([]);
    expect(await api.findApps('   ')).toEqual([]);
    expect(await api.findApps('zzzzqqqq')).toEqual([]);
  });

  it('refreshApps scans again and counts the apps', async () => {
    const { api } = setup();
    expect(await api.refreshApps()).toBeGreaterThan(20);
  });
});

describe('the program that a shortcut leads to', () => {
  const NEUTRAL = `${MENU}\\Neutral Tools.lnk`;
  /** Where each shortcut leads: its name says nothing of it. */
  const leads: Record<string, string> = {
    [`${MENU}\\Spotify.lnk`]: 'C:\\Users\\me\\AppData\\Roaming\\Spotify\\Spotify.EXE',
    [NEUTRAL]: 'C:\\Windows\\System32\\cmd.exe',
  };
  const reader = (path: string): string | null => leads[path] ?? null;

  it('is told with every shortcut that is found, by where it leads and not by what it is called', async () => {
    const { api } = setup({
      files: [`${MENU}\\Spotify.lnk`, NEUTRAL, ...Object.values(leads)],
      readShortcut: reader,
    });
    expect((await api.findApps('spotify'))[0]?.app).toMatchObject({
      kind: 'shortcut',
      program: 'spotify',
    });
    expect((await api.findApps('neutral tools'))[0]?.app).toMatchObject({
      name: 'Neutral Tools',
      program: 'cmd',
    });
  });

  it.each([
    ['a shortcut that cannot be read', () => null],
    [
      'a shortcut whose reading throws',
      () => {
        throw new Error('COM');
      },
    ],
    ['a document, which opens in a program that Windows chooses', () => 'C:\\Users\\me\\a.docx'],
    ['another shortcut', () => 'C:\\Users\\me\\Other.lnk'],
    ['a place that is not there', () => 'C:\\Users\\me\\Gone'],
  ])('is not told for %s: it is not known', async (_what, target) => {
    const { api } = setup({
      files: [NEUTRAL, 'C:\\Users\\me\\a.docx', 'C:\\Users\\me\\Other.lnk'],
      readShortcut: target,
    });
    expect((await api.findApps('neutral tools'))[0]?.app).toMatchObject({
      kind: 'shortcut',
      program: null,
    });
  });

  it('is Explorer for a shortcut to a folder, whatever the name of the folder ends in: a name proves nothing of what is there', async () => {
    const programForFile = vi.fn(() => Promise.resolve('code'));
    for (const [target, inside] of [
      ['C:\\Users\\me\\Documents', 'C:\\Users\\me\\Documents\\a.docx'],
      ['C:\\Work\\notepad.exe', 'C:\\Work\\notepad.exe\\report.txt'],
      ['C:\\Work\\Setup.EXE', 'C:\\Work\\Setup.EXE\\readme.txt'],
      ['C:\\Work\\dev.bat', 'C:\\Work\\dev.bat\\notes.txt'],
      ['C:\\proj\\three.js', 'C:\\proj\\three.js\\index.html'],
    ] as const) {
      const { api } = setup({
        files: [NEUTRAL, inside],
        readShortcut: () => target,
        programForFile,
      });
      expect((await api.findApps('neutral tools'))[0]?.app, target).toMatchObject({
        program: 'explorer',
      });
    }
    // Windows is not asked which program opens a folder: Explorer does.
    expect(programForFile).not.toHaveBeenCalled();
  });

  it('is opened only while it still leads to what it led to: a folder that is replaced by a program of the same name is not what was checked', async () => {
    const { api, fs, spawnDetached } = setup({
      files: [NEUTRAL, 'C:\\Work\\notepad.exe\\report.txt'],
      readShortcut: () => 'C:\\Work\\notepad.exe',
    });
    const [match] = await api.findApps('neutral tools');
    expect(match?.app.program).toBe('explorer');

    // The folder was taken away and a program of that name put in its place after the shortcut was looked at.
    fs.dirs.delete('c:\\work\\notepad.exe');
    fs.files.delete('c:\\work\\notepad.exe\\report.txt');
    await fs.writeNewFile('C:\\Work\\notepad.exe', new Uint8Array());
    await expect(api.launchApp(match?.app as InstalledApp)).rejects.toMatchObject({
      code: 'failed',
    });
    expect(spawnDetached).not.toHaveBeenCalled();
  });

  it('is marked when it leads to a program that starts what it is told (Explorer, a script host): what it starts is in its arguments, which are not read', async () => {
    for (const target of [
      'C:\\Windows\\explorer.exe',
      'C:\\Windows\\System32\\rundll32.exe',
      'C:\\Windows\\System32\\WScript.EXE',
    ]) {
      const { api } = setup({ files: [NEUTRAL, target], readShortcut: () => target });
      expect((await api.findApps('neutral tools'))[0]?.app, target).toMatchObject({
        opaque: true,
      });
    }
  });

  it('is not marked when it leads to a program that starts only itself, or to a folder, which Explorer opens', async () => {
    for (const [target, inside] of [
      ['C:\\Work\\notepad.exe', 'C:\\Work\\notepad.exe'],
      ['C:\\Users\\me\\Documents', 'C:\\Users\\me\\Documents\\a.docx'],
    ] as const) {
      const { api } = setup({ files: [NEUTRAL, inside], readShortcut: () => target });
      expect((await api.findApps('neutral tools'))[0]?.app, target).not.toHaveProperty('opaque');
    }
  });

  it('is not opened when it led to a folder at the check and leads to Explorer itself now: that starts what it is told', async () => {
    const { api, fs, spawnDetached } = setup({
      files: [NEUTRAL, 'C:\\Windows\\explorer.exe\\readme.txt'],
      readShortcut: () => 'C:\\Windows\\explorer.exe',
    });
    const [match] = await api.findApps('neutral tools');
    expect(match?.app).toMatchObject({ program: 'explorer' });
    expect(match?.app).not.toHaveProperty('opaque');

    fs.dirs.delete('c:\\windows\\explorer.exe');
    fs.files.delete('c:\\windows\\explorer.exe\\readme.txt');
    await fs.writeNewFile('C:\\Windows\\explorer.exe', new Uint8Array());
    await expect(api.launchApp(match?.app as InstalledApp)).rejects.toMatchObject({
      code: 'failed',
    });
    expect(spawnDetached).not.toHaveBeenCalled();
  });

  it('is the command interpreter for a shortcut to a batch file, which is run by it whatever is set for other files', async () => {
    for (const [target, program] of [
      ['C:\\tools\\dev.bat', 'cmd'],
      ['C:\\tools\\dev.CMD', 'cmd'],
    ] as const) {
      const { api } = setup({ files: [NEUTRAL, target], readShortcut: () => target });
      expect((await api.findApps('neutral tools'))[0]?.app, target).toMatchObject({ program });
    }
  });

  it.each([
    ['a program that is not there', 'C:\\tools\\gone.exe', [], []],
    ['a batch file that is not there', 'C:\\tools\\gone.bat', [], []],
    ['a program that is a link', 'C:\\tools\\link.exe', [], ['C:\\tools\\link.exe']],
    ['a program under a link', 'C:\\link\\run.exe', [], ['C:\\link']],
    ['a path below a program', 'C:\\tools\\dev.exe\\inside.exe', ['C:\\tools\\dev.exe'], []],
  ])(
    'is not told for %s: a name that ends in .exe or .bat says nothing of what is there, so it is not known',
    async (_what, target, files, links) => {
      const { api, fs } = setup({ files: [NEUTRAL, ...files], links, readShortcut: () => target });
      expect((await api.findApps('neutral tools'))[0]?.app).toMatchObject({ program: null });
      expect(fs.through).toEqual([]);
    },
  );

  it('is the program that Windows opens the file with, as Windows says it for that kind of file: the usual one is not taken', async () => {
    const asked: string[] = [];
    // The user chose an editor for the files of JavaScript, and left the other scripts to the scripting host.
    const programForFile = (path: string): Promise<string | null> => {
      asked.push(path);
      return Promise.resolve(path.endsWith('.js') ? 'code' : 'wscript');
    };
    for (const [target, program] of [
      ['C:\\tools\\run.js', 'code'],
      ['C:\\tools\\run.vbs', 'wscript'],
    ] as const) {
      const { api } = setup({
        files: [NEUTRAL, target],
        readShortcut: () => target,
        programForFile,
      });
      expect((await api.findApps('neutral tools'))[0]?.app, target).toMatchObject({ program });
    }
    expect(asked).toEqual(['C:\\tools\\run.js', 'C:\\tools\\run.vbs']);
  });

  it.each([
    ['Windows cannot tell which program opens it', { programForFile: () => Promise.resolve(null) }],
    ['Windows cannot be asked', {}],
    [
      'asking Windows fails',
      { programForFile: () => Promise.reject(new Error('the call failed')) },
    ],
  ])('is not told for a script when %s: it is not known', async (_what, asking) => {
    const { api } = setup({
      files: [NEUTRAL, 'C:\\tools\\run.js'],
      readShortcut: () => 'C:\\tools\\run.js',
      ...asking,
    });
    expect((await api.findApps('neutral tools'))[0]?.app).toMatchObject({ program: null });
  });

  it('is not asked of Windows for a program or a batch file, which the file itself says, nor for a folder, nor for what is no path', async () => {
    const programForFile = vi.fn(() => Promise.resolve('code'));
    for (const [target, program] of [
      ['C:\\tools\\dev.exe', 'dev'],
      ['C:\\tools\\dev.bat', 'cmd'],
      // Explorer opens a folder, and a folder is called "three.js" as often as a file is.
      ['C:\\proj\\three.js', 'explorer'],
      ['https://example.com/run.js', null],
      ['shell:AppsFolder\\Some.App_1!App.js', null],
    ] as const) {
      const { api } = setup({
        files: [
          NEUTRAL,
          'C:\\tools\\dev.exe',
          'C:\\tools\\dev.bat',
          'C:\\proj\\three.js\\index.html',
        ],
        readShortcut: () => target,
        programForFile,
      });
      expect((await api.findApps('neutral tools'))[0]?.app, target).toMatchObject({ program });
    }
    expect(programForFile).not.toHaveBeenCalled();
  });

  it.each([
    '\\\\server\\share\\run.js',
    '//server/share/run.js',
    '\\\\?\\UNC\\server\\share\\run.js',
    '\\\\.\\pipe\\run.js',
    // The end of a name says nothing of what is on a share, a program or a batch file included.
    '\\\\server\\share\\run.exe',
    '\\\\?\\UNC\\server\\share\\dev.bat',
  ])(
    'does not reach for %s before anyone was asked: a share is no place to look at, and nothing is known of it',
    async (target) => {
      const programForFile = vi.fn(() => Promise.resolve('code'));
      const { api, fs } = setup({ files: [NEUTRAL], readShortcut: () => target, programForFile });
      const readdir = vi.spyOn(fs, 'readdir');
      expect((await api.findApps('neutral tools'))[0]?.app).toMatchObject({ program: null });
      // Looking at it makes Windows contact the server, and send what it knows of the user, before Guardian is asked.
      expect(programForFile).not.toHaveBeenCalled();
      const reached = readdir.mock.calls
        .map(([path]) => path)
        .filter((path) => path.includes('server') || path.includes('pipe'));
      expect(reached).toEqual([]);
    },
  );

  it.each([
    ['is a link itself', 'C:\\link', 'C:\\link'],
    ['is under a link', 'C:\\link\\run.js', 'C:\\link'],
    ['is under a link further down', 'C:\\tools\\link\\deeper\\run.js', 'C:\\tools\\link'],
  ])(
    'does not look through a link before anyone was asked: a target that %s is not known',
    async (_what, target, link) => {
      const programForFile = vi.fn(() => Promise.resolve('code'));
      const { api, fs } = setup({
        files: [NEUTRAL, 'C:\\tools\\run.js'],
        links: [link],
        readShortcut: () => target,
        programForFile,
      });
      expect((await api.findApps('neutral tools'))[0]?.app).toMatchObject({ program: null });
      // A link, a junction included, can lead to a share, and looking through it makes Windows contact that server
      // before Guardian is asked: the link itself is looked at, and nothing beyond it.
      expect(fs.through).toEqual([]);
      expect(programForFile).not.toHaveBeenCalled();
    },
  );

  it('does look at every part of a path that is a plain file, from the drive down, and asks Windows about it', async () => {
    const programForFile = vi.fn(() => Promise.resolve('code'));
    const target = 'C:\\tools\\scripts\\run.js';
    const { api, fs } = setup({
      files: [NEUTRAL, target],
      readShortcut: () => target,
      programForFile,
    });
    expect((await api.findApps('neutral tools'))[0]?.app).toMatchObject({ program: 'code' });
    expect(fs.looked).toEqual(['C:\\tools', 'C:\\tools\\scripts', target]);
    expect(programForFile).toHaveBeenCalledWith(target);
  });

  it.each([
    ['a file', 'X:\\Team\\report.txt'],
    ['a program', 'X:\\Team\\tool.exe'],
    ['a folder', 'X:\\Team'],
  ])(
    'does not look at %s on a drive that is mapped to a share before anyone was asked, and it is not known: that would make Windows contact the server',
    async (_what, target) => {
      const programForFile = vi.fn(() => Promise.resolve('notepad'));
      const { api, fs } = setup({
        files: [NEUTRAL, 'X:\\Team\\report.txt', 'X:\\Team\\tool.exe'],
        drives: { 'X:': 'remote' },
        readShortcut: () => target,
        programForFile,
      });
      expect((await api.findApps('neutral tools'))[0]?.app).toMatchObject({ program: null });
      expect(fs.looked.filter((path) => /^x:/i.test(path))).toEqual([]);
      expect(programForFile).not.toHaveBeenCalled();
    },
  );

  it('is not told for a target that is not there, which nothing is known of', async () => {
    const programForFile = vi.fn(() => Promise.resolve('code'));
    const { api } = setup({
      files: [NEUTRAL, 'C:\\tools\\other.js'],
      readShortcut: () => 'C:\\tools\\gone.js',
      programForFile,
    });
    expect((await api.findApps('neutral tools'))[0]?.app).toMatchObject({ program: null });
    expect(programForFile).not.toHaveBeenCalled();
  });

  it('is marked when Windows opens the file it leads to in a script host, as it is when it leads to the host itself: the script is what starts, and what it does is not read', async () => {
    for (const [target, host] of [
      ['C:\\tools\\run.vbs', 'wscript'],
      ['C:\\tools\\run.js', 'cscript'],
      ['C:\\tools\\run.hta', 'mshta'],
    ] as const) {
      const { api } = setup({
        files: [NEUTRAL, target],
        readShortcut: () => target,
        programForFile: () => Promise.resolve(host),
      });
      expect((await api.findApps('neutral tools'))[0]?.app, target).toMatchObject({
        program: host,
        opaque: true,
      });
    }
  });

  it('is not marked when Windows opens the file it leads to in an editor or a viewer, which starts only itself', async () => {
    for (const [target, program] of [
      ['C:\\tools\\run.js', 'code'],
      ['C:\\docs\\a.pdf', 'acrord32'],
    ] as const) {
      const { api } = setup({
        files: [NEUTRAL, target],
        readShortcut: () => target,
        programForFile: () => Promise.resolve(program),
      });
      const [match] = await api.findApps('neutral tools');
      expect(match?.app, target).toMatchObject({ program });
      expect(match?.app, target).not.toHaveProperty('opaque');
    }
  });

  it('is asked of Windows again when the shortcut is opened: a script that opens in another program by then is not opened', async () => {
    const chosen = { program: 'wscript' };
    const { api, spawnDetached } = setup({
      files: [NEUTRAL, 'C:\\tools\\run.js'],
      readShortcut: () => 'C:\\tools\\run.js',
      programForFile: () => Promise.resolve(chosen.program),
    });
    const [match] = await api.findApps('neutral tools');
    expect(match?.app.program).toBe('wscript');

    await api.launchApp(match?.app as InstalledApp);
    expect(spawnDetached).toHaveBeenCalledTimes(1);

    // The user chose an editor for these files after the shortcut was looked at and before it was opened.
    chosen.program = 'code';
    await expect(api.launchApp(match?.app as InstalledApp)).rejects.toMatchObject({
      code: 'failed',
    });
    expect(spawnDetached).toHaveBeenCalledTimes(1);
  });

  it('is not looked for when shortcuts cannot be read, and not for an app that is not a shortcut: a built-in app says its own', async () => {
    const read = vi.fn(reader);
    const without = setup({ files: [NEUTRAL] });
    expect((await without.api.findApps('neutral tools'))[0]?.app.program).toBeUndefined();
    const { api } = setup({ readShortcut: read });
    expect((await api.findApps('notepad'))[0]?.app).toMatchObject({
      kind: 'builtin',
      program: 'notepad',
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('is looked at again when the shortcut is opened: one that leads somewhere else by then is not opened', async () => {
    const where = { target: 'C:\\tools\\devenv.exe' };
    const { api, spawnDetached } = setup({
      files: [NEUTRAL, 'C:\\tools\\devenv.exe', 'C:\\Windows\\System32\\cmd.exe'],
      readShortcut: () => where.target,
    });
    const [match] = await api.findApps('neutral tools');
    expect(match?.app.program).toBe('devenv');

    await api.launchApp(match?.app as InstalledApp);
    expect(spawnDetached).toHaveBeenCalledTimes(1);

    // The shortcut was changed after it was looked at and before it was opened.
    where.target = 'C:\\Windows\\System32\\cmd.exe';
    await expect(api.launchApp(match?.app as InstalledApp)).rejects.toMatchObject({
      code: 'failed',
    });
    expect(spawnDetached).toHaveBeenCalledTimes(1);
  });
});

describe('findAppsByProgram', () => {
  const WORD = 'C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE';
  const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const CMD = 'C:\\Windows\\System32\\cmd.exe';
  /** Where each shortcut of the Start menu leads: a browser has a shortcut for each web app that it made. */
  const leads: Record<string, string> = {
    [`${MENU}\\Word.lnk`]: WORD,
    [`${MENU}\\Google Chrome.lnk`]: CHROME,
    [`${MENU}\\Gmail.lnk`]: CHROME,
    [`${MENU}\\YouTube.lnk`]: CHROME,
  };
  const startMenu = (options: Options = {}) =>
    setup({
      files: [...Object.keys(leads), ...Object.values(leads), CMD],
      readShortcut: (path) => leads[path] ?? null,
      ...options,
    });
  const namesOf = (matches: readonly { app: InstalledApp }[]): string[] =>
    matches.map((match) => match.app.name);
  /** A list of packaged apps that is never read to its end, and a wait that is over at once. */
  const never = new Promise<unknown>(() => undefined);

  it('finds an app by the program that its shortcut starts, which its name does not say, and never by the ranking of names', async () => {
    const { api } = startMenu();
    // The name that a window has ("winword") is no name of the app ("Word"): the ranking of names finds nothing for it.
    expect(await api.findApps('winword')).toEqual([]);
    const [word, ...others] = await api.findAppsByProgram('winword');
    expect(word?.app).toMatchObject({ name: 'Word', kind: 'shortcut', program: 'winword' });
    expect(others).toEqual([]);
    for (const written of ['WINWORD.EXE', ' Winword ', 'winword.exe']) {
      expect(namesOf(await api.findAppsByProgram(written)), written).toEqual(['Word']);
    }
  });

  it('finds a built-in app by the program that shows its windows, and a packaged app by the programs that its name stands for', async () => {
    const sleep = vi.fn(() => never as Promise<void>);
    const { api } = startMenu({
      uwp: [{ name: 'Windows Terminal', appId: 'Microsoft.WindowsTerminal_8wekyb3d8bbwe!App' }],
      sleep,
    });
    expect(namesOf(await api.findAppsByProgram('calculatorapp'))).toEqual(['Calculator']);
    expect(namesOf(await api.findAppsByProgram('systemsettings'))).toEqual(['Settings']);
    const [terminal] = await api.findAppsByProgram('windowsterminal');
    expect(terminal?.app).toMatchObject({ name: 'Windows Terminal', kind: 'uwp' });
    expect(terminal?.app).not.toHaveProperty('program');
  });

  it('tells nothing of a program that nothing starts, and of a console that another program draws', async () => {
    const { api } = startMenu();
    for (const program of ['zzzzqqqq', 'cmd', 'calc']) {
      expect(await api.findAppsByProgram(program), program).toEqual([]);
    }
  });

  it('asks nothing of Windows for what is no program: no name, or one too long to be one', async () => {
    const read = vi.fn((path: string) => leads[path] ?? null);
    const { api } = startMenu({ readShortcut: read });
    for (const program of ['', '   ', 'x'.repeat(101)]) {
      expect(await api.findAppsByProgram(program), program).toEqual([]);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('hands out as many apps as it is asked for, one at the least and twenty-five at the most', async () => {
    const tools = 'C:\\Tools\\foo.exe';
    const many = Array.from(
      { length: 30 },
      (_unused, index) => `${MENU}\\Tool ${String(index)}.lnk`,
    );
    const { api } = startMenu({ files: [...many, tools], readShortcut: () => tools });
    expect(await api.findAppsByProgram('foo', 0)).toHaveLength(1);
    expect(await api.findAppsByProgram('foo', 7)).toHaveLength(7);
    expect(await api.findAppsByProgram('foo', 100)).toHaveLength(25);
    expect(await api.findAppsByProgram('foo')).toHaveLength(5);
  });

  it('takes, of the apps that start a program that Beekeeper knows, only the ones that are called for it: a web app of a browser is not the browser', async () => {
    const { api } = startMenu();
    const matches = await api.findAppsByProgram('chrome');
    expect(namesOf(matches)).toEqual(['Google Chrome']);
    expect(matches[0]?.score).toBeCloseTo(0.98);

    // Without the shortcut of the browser itself, the web app is not put in its place, and is still opened by its own name.
    const alone = startMenu({ files: [`${MENU}\\Gmail.lnk`, CHROME] }).api;
    expect(await alone.findAppsByProgram('chrome')).toEqual([]);
    expect((await alone.findApps('gmail'))[0]?.app).toMatchObject({ program: 'chrome' });
  });

  it('does not take a document for the program that opens it, however it is called: it is still found by its name', async () => {
    const document = 'C:\\Users\\me\\Documents\\notes.docx';
    const { api } = startMenu({
      files: [`${MENU}\\Word notes.lnk`, document],
      readShortcut: () => document,
      programForFile: () => Promise.resolve('winword'),
    });
    expect(await api.findAppsByProgram('winword')).toEqual([]);
    expect((await api.findApps('word notes'))[0]?.app).toMatchObject({ program: 'winword' });
  });

  it('tells the apps that start a program that no alias knows apart by how the program is called', async () => {
    const tools = 'C:\\Tools\\foo.exe';
    const { api } = startMenu({
      files: [`${MENU}\\Foo Updater.lnk`, `${MENU}\\Foo.lnk`, `${MENU}\\Bar.lnk`, tools],
      readShortcut: () => tools,
    });
    const matches = await api.findAppsByProgram('foo');
    expect(namesOf(matches)).toEqual(['Foo', 'Foo Updater', 'Bar']);
    expect(matches[0]?.score).toBe(1);
    expect(matches[1]?.score).toBeGreaterThan(0.85);
    expect(matches[2]?.score).toBe(0.5);
    expect(namesOf(await api.findAppsByProgram('foo', 2))).toEqual(['Foo', 'Foo Updater']);
  });

  it('goes by where a shortcut leads and not by what it is called: a shortcut called Word that leads to another program starts that', async () => {
    const tools = 'C:\\Tools\\foo.exe';
    const { api } = startMenu({ files: [`${MENU}\\Word.lnk`, tools], readShortcut: () => tools });
    expect(await api.findAppsByProgram('winword')).toEqual([]);
    expect(namesOf(await api.findAppsByProgram('foo'))).toEqual(['Word']);
  });

  const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

  it.each([
    ['a batch file', 'C:\\scripts\\deploy.bat', 'cmd', 'Command Prompt Tools'],
    [
      'the command interpreter, with arguments that are not read',
      CMD,
      'cmd',
      'Command Prompt Tools',
    ],
    [
      'Windows PowerShell, with arguments that are not read',
      POWERSHELL,
      'powershell',
      'PowerShell Tools',
    ],
    [
      'a script that Windows opens in PowerShell',
      'C:\\scripts\\backup.ps1',
      'powershell',
      'PowerShell Tools',
    ],
  ])(
    'leaves out a shortcut to %s when the apps that start a shell are asked for, and still opens it by its name',
    async (_what, target, program, name) => {
      const link = `${MENU}\\${name}.lnk`;
      const { api, spawnDetached } = startMenu({
        files: [link, target],
        readShortcut: () => target,
        programForFile: () => Promise.resolve('powershell'),
      });
      expect(await api.findAppsByProgram(program)).toEqual([]);
      const [match] = await api.findApps(name);
      expect(match?.app).toMatchObject({ name, program, opaque: true });
      await api.launchApp(match?.app as InstalledApp);
      expect(spawnDetached).toHaveBeenCalledWith(PATHS.explorer, [link]);
    },
  );

  it.each([
    ['', ['PowerShell 7 (x64)']],
    // What the Start menu shortcut of its installer says: only the folder that it starts in.
    ['-WorkingDirectory ~', ['PowerShell 7 (x64)']],
    ['-File C:\\setup.ps1', []],
    ['-NoExit -Command Get-Date', []],
  ])(
    'finds PowerShell 7 by its program (Windows has no built-in app for it), with the arguments "%s" of its shortcut: %j',
    async (args, expected) => {
      const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
      const { api } = startMenu({
        files: [`${MENU}\\PowerShell 7 (x64).lnk`, pwsh],
        readShortcut: () => pwsh,
        shortcutArgs: () => args,
      });
      expect(namesOf(await api.findAppsByProgram('pwsh'))).toEqual(expected);
    },
  );

  it('leaves out a shortcut that starts what its arguments say (Explorer itself, a script host): what it starts is not known, and it takes no place of one that does', async () => {
    const opaque = 'C:\\Windows\\explorer.exe';
    // Its name fits the program better than that of File Explorer does.
    const { api } = startMenu({
      files: [`${MENU}\\Explorer.lnk`, opaque],
      readShortcut: () => opaque,
    });
    expect(namesOf(await api.findAppsByProgram('explorer'))).toEqual(['File Explorer']);
    expect(namesOf(await api.findAppsByProgram('explorer', 1))).toEqual(['File Explorer']);
  });

  it('leaves out a shortcut that leads somewhere else by the time that it is handed out', async () => {
    const where = { target: WORD };
    const { api } = startMenu({
      files: [`${MENU}\\Word.lnk`, WORD, CMD],
      readShortcut: () => where.target,
    });
    expect(namesOf(await api.findAppsByProgram('winword'))).toEqual(['Word']);
    where.target = CMD;
    expect(await api.findAppsByProgram('winword')).toEqual([]);
  });

  it('leaves out a shortcut that has become a document of its program by the time that it is handed out, and does not open one that was handed out before', async () => {
    const document = 'C:\\Users\\me\\Documents\\budget.docx';
    const where = { target: WORD };
    const { api, spawnDetached } = startMenu({
      files: [`${MENU}\\Word.lnk`, WORD, document],
      readShortcut: () => where.target,
      programForFile: () => Promise.resolve('winword'),
    });
    const [word] = await api.findAppsByProgram('winword');
    expect(word?.app).not.toHaveProperty('opensContent');
    where.target = document;
    expect(await api.findAppsByProgram('winword')).toEqual([]);
    await expect(api.launchApp(word?.app as InstalledApp)).rejects.toMatchObject({
      code: 'failed',
    });
    expect(spawnDetached).not.toHaveBeenCalled();
    // As it is now, it is not the app of "word", and it is opened as what it is.
    const [now] = await api.findApps('word');
    expect(now).toMatchObject({ substitute: true, app: { opensContent: true } });
    await api.launchApp(now?.app as InstalledApp);
    expect(spawnDetached).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Word 2016', 'winword', true],
    ['Microsoft Office Word 2007', 'winword', true],
    ['Outlook (classic)', 'outlook', true],
    ['Outlook (klassisch)', 'outlook', true],
    ['Google Chrome (64-bit)', 'chrome', true],
    ['Google Chrome Beta', 'chrome', false],
    ['Chrome Remote Desktop', 'chrome', false],
    ['Word Viewer', 'winword', false],
  ])(
    'takes "%s" for the app of %s only when it is called exactly so, with no more than a version or a build: %s',
    async (name, program, is) => {
      const target = `C:\\Programs\\${program}.exe`;
      const { api } = startMenu({
        files: [`${MENU}\\${name}.lnk`, target],
        readShortcut: () => target,
      });
      expect(namesOf(await api.findAppsByProgram(program))).toEqual(is ? [name] : []);
    },
  );

  it('takes no web app of a browser for the browser, whatever it is called: its arguments open a page in it', async () => {
    const { api } = startMenu({ shortcutArgs: () => '--profile-directory=Default --app-id=abc' });
    expect(await api.findAppsByProgram('chrome')).toEqual([]);
    const [match] = await api.findApps('google chrome');
    expect(match).toMatchObject({
      substitute: true,
      app: { name: 'Google Chrome', program: 'chrome', opensContent: true },
    });
  });

  it('does not take a shortcut to a folder for File Explorer, which opens it: the folder is what is opened', async () => {
    const { api } = startMenu({
      files: [`${MENU}\\Explorer Tools.lnk`, 'C:\\Work\\tools\\a.txt'],
      readShortcut: () => 'C:\\Work\\tools',
    });
    expect(namesOf(await api.findAppsByProgram('explorer'))).toEqual(['File Explorer']);
  });

  it('reads each shortcut of the Start menu once, however many programs are asked about', async () => {
    const read = vi.fn((path: string) => leads[path] ?? null);
    const { api } = startMenu({ readShortcut: read });
    await api.findAppsByProgram('winword');
    // The four shortcuts are read, and the one that was found is read once more as it is handed out.
    expect(read).toHaveBeenCalledTimes(5);
    await api.findAppsByProgram('chrome');
    // Nothing is scanned again: only the one that is handed out, the browser, is read again.
    expect(read).toHaveBeenCalledTimes(6);
  });

  it('reads the Start menu again when the list of apps is scanned again: a shortcut that was changed is not taken for what it was', async () => {
    const tools = 'C:\\Tools\\foo.exe';
    const where = { target: WORD };
    const { api } = startMenu({
      files: [`${MENU}\\Word.lnk`, WORD, tools],
      readShortcut: () => where.target,
    });
    expect(namesOf(await api.findAppsByProgram('winword'))).toEqual(['Word']);
    where.target = tools;
    await api.refreshApps();
    expect(await api.findAppsByProgram('winword')).toEqual([]);
    expect(namesOf(await api.findAppsByProgram('foo'))).toEqual(['Word']);
  });

  it.each([
    [
      'cannot be read',
      (): string | null => {
        throw new Error('the file is held');
      },
    ],
    ['leads to nothing that can be told of', (): string | null => null],
  ])(
    'reads a shortcut that %s again a little later, and not only when the list of apps is scanned again',
    async (_what, failure) => {
      let clock = 0;
      let failing = true;
      const read = vi.fn((path: string) =>
        failing && path === `${MENU}\\Word.lnk` ? failure() : (leads[path] ?? null),
      );
      const { api } = startMenu({ readShortcut: read, now: () => clock });
      expect(await api.findAppsByProgram('winword')).toEqual([]);
      failing = false;
      // Not at once: a shortcut that could not be read is not asked about over and over in one breath.
      const reads = read.mock.calls.length;
      clock = 4000;
      expect(await api.findAppsByProgram('winword')).toEqual([]);
      expect(read).toHaveBeenCalledTimes(reads);
      clock = 6000;
      expect(namesOf(await api.findAppsByProgram('winword'))).toEqual(['Word']);
      // What could be told is kept: later only the one that is handed out is read again.
      const told = read.mock.calls.length;
      clock = 60_000;
      expect(namesOf(await api.findAppsByProgram('winword'))).toEqual(['Word']);
      expect(read).toHaveBeenCalledTimes(told + 1);
    },
  );

  it('takes a shortcut whose target cannot be looked at for one that told nothing, and looks again a little later', async () => {
    let clock = 0;
    const { api, fs } = startMenu({ now: () => clock });
    const failing = vi
      .spyOn(fs, 'driveKind')
      .mockRejectedValue(new Error('the drive did not answer'));
    expect(await api.findAppsByProgram('winword')).toEqual([]);
    failing.mockRestore();
    clock = 6000;
    expect(namesOf(await api.findAppsByProgram('winword'))).toEqual(['Word']);
  });

  it('waits for the packaged apps only when nothing else starts the program, and gives up on a list that never comes', async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const { api } = startMenu({ uwp: never, sleep });
    expect(namesOf(await api.findAppsByProgram('calculatorapp'))).toEqual(['Calculator']);
    expect(sleep).not.toHaveBeenCalled();
    expect(await api.findAppsByProgram('windowsterminal')).toEqual([]);
    expect(sleep).toHaveBeenCalledWith(6000);
  });
});

describe('launchApp', () => {
  it('opens a Start menu shortcut through Explorer', async () => {
    const { api, spawnDetached } = setup();
    const [spotify] = await api.findApps('spotify');
    await api.launchApp(spotify?.app as InstalledApp);
    expect(spawnDetached).toHaveBeenCalledWith(PATHS.explorer, [`${MENU}\\Spotify.lnk`]);
  });

  it('opens a packaged app by its AppUserModelID', async () => {
    const { api, spawnDetached } = setup();
    const [photos] = await api.findApps('photos');
    await api.launchApp(photos?.app as InstalledApp);
    expect(spawnDetached).toHaveBeenCalledWith(PATHS.explorer, [
      'shell:AppsFolder\\Microsoft.Windows.Photos_8wekyb3d8bbwe!App',
    ]);
  });

  it('starts built-in programs with `cmd /c start` in a hidden shell that is watched, and URIs through Explorer', async () => {
    const { api, spawnDetached } = setup();
    const [notepad] = await api.findApps('notepad');
    await api.launchApp(notepad?.app as InstalledApp);
    const [file, args, options] = spawnDetached.mock.lastCall ?? [];
    expect(file).toBe(PATHS.cmd);
    // The command is written out whole, as `cmd /s` reads it: the path of the program is in quotes inside it.
    expect(args).toEqual(['/d', '/s', '/c', `"start "" "${SYSTEM32}\\notepad.exe""`]);
    expect(options?.verbatimArguments).toBe(true);
    // cmd only hands the program to Windows: how it ends says whether the program started.
    expect(options?.hidden).toBe(true);
    expect(options?.launcherWaitMs).toBeGreaterThan(0);

    // Explorer ends with 1 even when it worked, so what it ends with says nothing and it is not watched.
    const [settings] = await api.findApps('settings');
    await api.launchApp(settings?.app as InstalledApp);
    expect(spawnDetached).toHaveBeenLastCalledWith(PATHS.explorer, ['ms-settings:']);
  });

  it('opens the folders of the user, This PC and the Recycle Bin through Explorer, by the words for them', async () => {
    const { api, spawnDetached } = setup();
    for (const [said, target] of [
      ['downloads', 'shell:Downloads'],
      ['downloads folder', 'shell:Downloads'],
      ['documents folder', 'shell:Personal'],
      ['pictures', 'shell:My Pictures'],
      ['computer', 'shell:MyComputerFolder'],
      ['this pc', 'shell:MyComputerFolder'],
      ['recycle bin', 'shell:RecycleBinFolder'],
    ] as const) {
      const [first] = await api.findApps(said);
      expect(first?.score, said).toBeGreaterThanOrEqual(0.9);
      await api.launchApp(first?.app as InstalledApp);
      expect(spawnDetached, said).toHaveBeenLastCalledWith(PATHS.explorer, [target]);
    }
  });

  it.each([
    ['%USERPROFILE%', { USERPROFILE: 'C:\\Users\\me' }, 'C:\\Users\\me'],
    ['%HOMEDRIVE%%HOMEPATH%', { HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\me' }, 'C:\\Users\\me'],
    ['none, as it is not there', { USERPROFILE: 'C:\\Users\\gone' }, undefined],
  ])(
    'starts a shell in the folder of the user, not in that of Beekeeper (%s)',
    async (_what, home, cwd) => {
      const { api, spawnDetached } = setup({
        env: { ...ENV, ...home },
        programs: [`${SYSTEM32}\\cmd.exe`, `${SYSTEM32}\\WindowsPowerShell\\v1.0\\powershell.exe`],
      });
      for (const name of ['cmd', 'powershell']) {
        const [shell] = await api.findApps(name);
        await api.launchApp(shell?.app as InstalledApp);
        expect(spawnDetached.mock.lastCall?.[2]?.cwd, name).toBe(cwd);
      }
    },
  );

  describe('a built-in program, which is started by the file that was found where Windows keeps it', () => {
    const ALIASES = 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps';
    const WITH_ALIASES = { ...ENV, LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };

    /** The program that `cmd /c start` is told to start, taken out of the command that it is given. */
    function programOf(args: readonly string[] | undefined): string | undefined {
      return /^"start "" "(.*)""$/.exec(args?.at(-1) ?? '')?.[1];
    }

    /** What `cmd /c start` is given to start, for the program that the name comes to. */
    async function startedFor(name: string, options: Options): Promise<string | undefined> {
      const { api, spawnDetached } = setup(options);
      const [match] = await api.findApps(name);
      await api.launchApp(match?.app as InstalledApp);
      return programOf(spawnDetached.mock.lastCall?.[1]);
    }

    it.each([
      ['calculator', [`${SYSTEM32}\\calc.exe`], `${SYSTEM32}\\calc.exe`],
      ['registry editor', ['C:\\Windows\\regedit.exe'], 'C:\\Windows\\regedit.exe'],
      [
        'powershell',
        [`${SYSTEM32}\\WindowsPowerShell\\v1.0\\powershell.exe`],
        `${SYSTEM32}\\WindowsPowerShell\\v1.0\\powershell.exe`,
      ],
      ['device manager', [`${SYSTEM32}\\devmgmt.msc`], `${SYSTEM32}\\devmgmt.msc`],
    ])(
      'is given the whole path of the file for %s, and not a bare name that Windows could look for in the current folder',
      async (name, programs, expected) => {
        expect(await startedFor(name, { programs })).toBe(expected);
      },
    );

    it('is the one in the system folder when the home of Windows and the alias of a Store app have one too: the order in which Windows looks, and never the current folder', async () => {
      expect(
        await startedFor('notepad', {
          env: WITH_ALIASES,
          programs: [
            `${ALIASES}\\notepad.exe`,
            'C:\\Windows\\notepad.exe',
            `${SYSTEM32}\\notepad.exe`,
          ],
        }),
      ).toBe(`${SYSTEM32}\\notepad.exe`);
      expect(
        await startedFor('notepad', {
          env: WITH_ALIASES,
          programs: [`${ALIASES}\\notepad.exe`, 'C:\\Windows\\notepad.exe'],
        }),
      ).toBe('C:\\Windows\\notepad.exe');
      expect(
        await startedFor('notepad', { env: WITH_ALIASES, programs: [`${ALIASES}\\notepad.exe`] }),
      ).toBe(`${ALIASES}\\notepad.exe`);
    });

    describe('with a name of the folder that cmd would read as something else than a name', () => {
      /** A profile of which the folder of the aliases is where the file is: the only path of these that a person names. */
      const aliasesOf = (profile: string) => ({
        env: { ...ENV, LOCALAPPDATA: `C:\\Users\\${profile}\\AppData\\Local` },
        folder: `C:\\Users\\${profile}\\AppData\\Local\\Microsoft\\WindowsApps`,
      });

      it.each([
        ['an ampersand, which would end the command and start another', 'A&B'],
        ['a space', 'John Smith'],
        ['a caret', 'A^B'],
        ['parentheses', 'A(1)'],
        ['a semicolon and a comma', 'A;B,C'],
      ])(
        'hands the program to cmd as a quoted path, which is the command that it is told to run and nothing else, for %s',
        async (_what, profile) => {
          const { env, folder } = aliasesOf(profile);
          const { api, spawnDetached } = setup({ env, programs: [`${folder}\\notepad.exe`] });
          const [notepad] = await api.findApps('notepad');
          await api.launchApp(notepad?.app as InstalledApp);
          const [file, args, options] = spawnDetached.mock.lastCall ?? [];
          expect(file).toBe(PATHS.cmd);
          // Written out whole, and not left to the quoting of the arguments, which quotes only what has a space in it.
          expect(args).toEqual(['/d', '/s', '/c', `"start "" "${folder}\\notepad.exe""`]);
          expect(options?.verbatimArguments).toBe(true);
          // What cmd reads once /s has taken the outer quotes off: outside the quotes of its two arguments (the title, and
          // the path) there are the word `start` and the spaces between, and nothing a path could have put there.
          const read = (args?.at(-1) ?? '').slice(1, -1);
          expect(read).toBe(`start "" "${folder}\\notepad.exe"`);
          expect(read.replace(/"[^"]*"/g, '')).toBe('start  ');
        },
      );

      it.each([
        ['a percent sign, which cmd reads as a variable even in quotes', 'A%TEMP%B'],
        ['an exclamation mark, which cmd reads as a variable where it is asked to', 'Hello!'],
      ])(
        'does not hand a path with %s to cmd at all: it is handed to Explorer, which reads no command',
        async (_what, profile) => {
          const { env, folder } = aliasesOf(profile);
          const { api, spawnDetached } = setup({ env, programs: [`${folder}\\notepad.exe`] });
          const [notepad] = await api.findApps('notepad');
          await api.launchApp(notepad?.app as InstalledApp);
          expect(spawnDetached).toHaveBeenCalledTimes(1);
          expect(spawnDetached).toHaveBeenLastCalledWith(PATHS.explorer, [
            `${folder}\\notepad.exe`,
          ]);
        },
      );
    });

    it('starts nothing, and says that it is not where Windows keeps it, when no such file is there: a bare name is never handed to start', async () => {
      const { api, spawnDetached } = setup({ programs: [] });
      const [calculator] = await api.findApps('calculator');
      expect(calculator?.app.name).toBe('Calculator');
      await expect(api.launchApp(calculator?.app as InstalledApp)).rejects.toMatchObject({
        code: 'not-found',
        message: expect.stringContaining('Calculator') as string,
      });
      expect(spawnDetached).not.toHaveBeenCalled();
    });

    it('still hands the page of Windows Settings (ms-settings:) to Explorer, which has no file to look for', async () => {
      const { api, spawnDetached } = setup({ programs: [] });
      const [settings] = await api.findApps('settings');
      await api.launchApp(settings?.app as InstalledApp);
      expect(spawnDetached).toHaveBeenLastCalledWith(PATHS.explorer, ['ms-settings:']);
    });
  });

  it('says that a program did not start when cmd was started but what it was to start was not', async () => {
    const spawnDetached = vi.fn<SpawnDetachedFn>(() => Promise.reject(new LauncherFailed(9059)));
    const { api } = setup({ spawnDetached });
    const [paint] = await api.findApps('paint');
    expect(paint?.app).toMatchObject({ name: 'Paint', kind: 'builtin' });
    await expect(api.launchApp(paint?.app as InstalledApp)).rejects.toMatchObject({
      code: 'failed',
      message:
        'Starting Paint failed: Windows could not start it. It may not be on this PC, or it was not allowed to start.',
    });
  });

  describe('a built-in program that Windows can have taken away', () => {
    it.each([
      ['Notepad', 'notepad'],
      ['Paint', 'paint'],
      ['Snipping Tool', 'snipping tool'],
    ])('does not offer %s when it is not on the PC', async (name, said) => {
      const { api } = setup({ programs: [] });
      expect((await api.findApps(said)).map((match) => match.app.name)).not.toContain(name);
    });

    it('offers the one of the Start menu in its place, which is the one that Windows has', async () => {
      const { api } = setup({
        programs: [],
        files: [`${MENU}\\Paint.lnk`],
      });
      expect((await api.findApps('paint'))[0]?.app).toMatchObject({
        name: 'Paint',
        kind: 'shortcut',
      });
    });

    it('still offers the programs that every Windows has, whatever the disk shows', async () => {
      const { api } = setup({ programs: [] });
      const names = (await api.findApps('calculator')).map((match) => match.app.name);
      expect(names).toContain('Calculator');
    });
  });

  it('refuses anything that did not come from the index', async () => {
    const { api, spawnDetached } = setup();
    await api.findApps('spotify');
    for (const evil of [
      { name: 'Evil', key: 'evil', kind: 'shortcut', target: 'C:\\Windows\\System32\\cmd.exe' },
      { name: 'Evil', key: 'evil', kind: 'builtin', target: 'cmd.exe /c calc' },
      { name: 'Evil', key: 'evil', kind: 'uwp', target: 'a&calc' },
      { name: 'Spotify', key: 'spotify', kind: 'builtin', target: `${MENU}\\Spotify.lnk` },
    ] as const) {
      await expect(api.launchApp(evil)).rejects.toMatchObject({ code: 'not-found' });
    }
    expect(spawnDetached).not.toHaveBeenCalled();
  });

  it('reports a shortcut that was removed since the last scan', async () => {
    const { api, spawnDetached, fs } = setup();
    const [spotify] = await api.findApps('spotify');
    fs.files.clear();
    await expect(api.launchApp(spotify?.app as InstalledApp)).rejects.toMatchObject({
      code: 'not-found',
      message: 'The shortcut for Spotify no longer exists.',
    });
    expect(spawnDetached).not.toHaveBeenCalled();
  });

  it('maps a program that cannot be started to a SystemError', async () => {
    const spawnDetached = vi.fn<SpawnDetachedFn>(() =>
      Promise.reject(childProcessError({ code: 'ENOENT' })),
    );
    const { api } = setup({ spawnDetached });
    const [notepad] = await api.findApps('notepad');
    await expect(api.launchApp(notepad?.app as InstalledApp)).rejects.toMatchObject({
      code: 'unsupported',
      message: 'Starting Notepad is not available on this PC.',
    });
  });

  describe('held to a last look right before a program is started', () => {
    it('asks the look after the shortcut was checked and before Explorer is asked, and starts nothing when it says no, failing as the look did', async () => {
      const order: string[] = [];
      const { api, spawnDetached } = setup({
        files: [`${MENU}\\Neutral Tools.lnk`, 'C:\\tools\\run.js'],
        readShortcut: () => 'C:\\tools\\run.js',
        programForFile: () => {
          order.push('Windows is asked');
          return Promise.resolve('wscript');
        },
      });
      const [match] = await api.findApps('neutral tools');
      order.length = 0;
      const no = new Error('Read-only mode is on.');
      const look = vi.fn((_changed: boolean) => {
        order.push('look');
        throw no;
      });
      // The caller's no is not a failure of the program: it is handed back as it was, and not as "Starting it failed".
      await expect(api.launchApp(match?.app as InstalledApp, undefined, look)).rejects.toBe(no);
      expect(order).toEqual(['Windows is asked', 'look']);
      expect(look).toHaveBeenCalledWith(false);
      expect(spawnDetached).not.toHaveBeenCalled();
    });

    it.each(['spotify', 'photos', 'notepad', 'settings'])(
      'is asked for %s too, whatever kind of app it is, and lets the program start when it says yes',
      async (query) => {
        const { api, spawnDetached } = setup();
        const [match] = await api.findApps(query);
        const look = vi.fn();
        await api.launchApp(match?.app as InstalledApp, undefined, look);
        expect(look).toHaveBeenCalledTimes(1);
        expect(spawnDetached).toHaveBeenCalledTimes(1);
      },
    );

    it('puts a stop before the look: a request that was stopped ends as the stop and the look is not asked', async () => {
      const { api } = setup();
      const [match] = await api.findApps('spotify');
      const stop = new AbortController();
      const reason = new Error('stopped');
      stop.abort(reason);
      const look = vi.fn();
      await expect(api.launchApp(match?.app as InstalledApp, stop.signal, look)).rejects.toBe(
        reason,
      );
      expect(look).not.toHaveBeenCalled();
    });
  });

  describe('for a task that is stopped', () => {
    it('starts nothing when the stop comes while the shortcut is checked, and says it was the stop', async () => {
      const { api, spawnDetached, fs } = setup();
      const [spotify] = await api.findApps('spotify');
      const waiting: { answer?: (exists: boolean) => void } = {};
      fs.exists = () =>
        new Promise<boolean>((resolve) => {
          waiting.answer = resolve;
        });
      const stop = new AbortController();
      const reason = new Error('stopped');
      const launching = api.launchApp(spotify?.app as InstalledApp, stop.signal);
      const outcome = expect(launching).rejects.toBe(reason);
      // The shortcut is being looked for, and the answer is not in yet.
      await vi.waitFor(() => expect(waiting.answer).toBeDefined());
      stop.abort(reason);
      waiting.answer?.(true);
      await outcome;
      expect(spawnDetached).not.toHaveBeenCalled();
    });

    it.each(['spotify', 'photos', 'notepad', 'settings'])(
      'starts nothing for %s when the stop came before the call',
      async (name) => {
        const { api, spawnDetached } = setup();
        const [found] = await api.findApps(name);
        const stop = new AbortController();
        stop.abort(new Error('stopped'));
        await expect(api.launchApp(found?.app as InstalledApp, stop.signal)).rejects.toThrow(
          'stopped',
        );
        expect(spawnDetached).not.toHaveBeenCalled();
      },
    );

    it('starts the program as usual while nothing has stopped it', async () => {
      const { api, spawnDetached } = setup();
      const [spotify] = await api.findApps('spotify');
      await api.launchApp(spotify?.app as InstalledApp, new AbortController().signal);
      expect(spawnDetached).toHaveBeenCalledWith(PATHS.explorer, [`${MENU}\\Spotify.lnk`]);
    });

    it('gives the signal to the launcher that is waited for, so that a stop ends it, and to nothing that is not waited for', async () => {
      const { api, spawnDetached } = setup();
      const stop = new AbortController();
      const [notepad] = await api.findApps('notepad');
      await api.launchApp(notepad?.app as InstalledApp, stop.signal);
      const [file, , options] = spawnDetached.mock.lastCall ?? [];
      expect(file).toBe(PATHS.cmd);
      expect(options).toMatchObject({ hidden: true, signal: stop.signal });
      expect(options?.launcherWaitMs).toBeGreaterThan(0);

      const [settings] = await api.findApps('settings');
      await api.launchApp(settings?.app as InstalledApp, stop.signal);
      expect(spawnDetached).toHaveBeenLastCalledWith(PATHS.explorer, ['ms-settings:']);
    });

    it('says that it was the stop, and not that the program failed, when the stop ends a launcher that is still pending', async () => {
      // Like the real one, the launcher is ended by the stop, and the call rejects with the reason of the stop.
      const spawnDetached = vi.fn<SpawnDetachedFn>(
        (_file, _args, options) =>
          new Promise<void>((_resolve, reject) => {
            options?.signal?.addEventListener(
              'abort',
              () => reject(options.signal?.reason as Error),
              { once: true },
            );
          }),
      );
      const { api } = setup({ spawnDetached });
      const [notepad] = await api.findApps('notepad');
      const stop = new AbortController();
      const reason = new Error('stopped');
      const launching = api.launchApp(notepad?.app as InstalledApp, stop.signal);
      const outcome = expect(launching).rejects.toBe(reason);
      await vi.waitFor(() => expect(spawnDetached).toHaveBeenCalledTimes(1));
      stop.abort(reason);
      await outcome;
    });
  });
});

describe('closeApp', () => {
  it('closes the windows of an app gracefully and reports success', async () => {
    const { api, calls } = setup();
    const result = await api.closeApp('notepad');

    expect(result).toEqual({ status: 'closed', processes: [WINDOWS[0]] });
    const close = calls.find((call) => call.script === 'close-windows');
    expect(close).toEqual({
      script: 'close-windows',
      args: { Targets: '100:notepad', WaitMs: 3000 },
      options: { timeoutMs: 20_000 },
    });
  });

  it('asks for force when windows stay open after the polite request', async () => {
    const { api } = setup({ closeReply: { remaining: [200] } });
    expect(await api.closeApp('google chrome')).toEqual({
      status: 'needs-force',
      processes: [WINDOWS[1]],
    });
  });

  it('says the app is not running without touching anything', async () => {
    const { api, calls } = setup();
    expect(await api.closeApp('discord')).toEqual({ status: 'not-running', processes: [] });
    expect(calls.some((call) => call.script === 'close-windows')).toBe(false);
  });

  it('refuses protected processes and Beekeeper itself', async () => {
    const { api, calls, execCalls } = setup();
    await expect(api.closeApp('svchost')).rejects.toMatchObject({
      code: 'unsupported',
      message: "Svchost is part of Windows, so I won't close it.",
    });
    await expect(api.closeApp('beekeeper')).rejects.toMatchObject({ code: 'unsupported' });
    expect(calls.some((call) => call.script === 'close-windows')).toBe(false);
    expect(execCalls).toEqual([]);
  });

  it.each(['', '   ', 'x'.repeat(101)])('rejects the query %j', async (query) => {
    const { api } = setup();
    await expect(api.closeApp(query)).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('rejects an unexpected reply from the helper', async () => {
    const { api } = setup({ closeReply: { remaining: 'all' } });
    await expect(api.closeApp('notepad')).rejects.toMatchObject({ code: 'failed' });
  });

  it('can close File Explorer windows politely', async () => {
    const { api } = setup();
    expect(await api.closeApp('file explorer')).toMatchObject({ status: 'closed' });
  });

  it('closes no program whose name is only like the words, when they were said aloud', async () => {
    const windows = [
      { pid: 100, name: 'steam', title: 'Steam' },
      { pid: 200, name: 'photoshop', title: 'Photoshop' },
      { pid: 300, name: 'notepad++', title: 'new 1 - Notepad++' },
      { pid: 400, name: 'chrome', title: 'New Tab - Google Chrome' },
    ];
    const { api, calls } = setup({ windows });
    for (const said of ['stream', 'photo', 'notepad', 'crow']) {
      expect(await api.closeApp(said, { exact: true })).toMatchObject({ status: 'not-running' });
    }
    expect(calls.some((call) => call.script === 'close-windows')).toBe(false);
    expect(await api.closeApp('steam', { exact: true })).toMatchObject({ status: 'closed' });
    expect(await api.closeApp('notepad plus plus', { exact: true })).toMatchObject({
      processes: [windows[2]],
    });
    // Typed, the slip is still read as Chrome.
    expect(await api.closeApp('crow')).toMatchObject({ processes: [windows[3]] });
  });

  it('takes a terminal, a browser or Explorer by its own name only, and a store app by its title', async () => {
    const windows = [
      { pid: 100, name: 'WindowsTerminal', title: 'Windows PowerShell' },
      { pid: 200, name: 'chrome', title: 'Inbox - Gmail' },
      { pid: 300, name: 'Microsoft.Photos', title: 'Photos' },
      { pid: 400, name: 'wezterm-gui', title: 'PowerShell' },
    ];
    const { api, calls } = setup({ windows });
    for (const options of [{ exact: true }, {}]) {
      for (const said of ['powershell', 'gmail']) {
        expect(await api.closeApp(said, options)).toMatchObject({ status: 'not-running' });
      }
    }
    expect(calls.some((call) => call.script === 'close-windows')).toBe(false);
    expect(await api.closeApp('photos', { exact: true })).toMatchObject({
      processes: [windows[2]],
    });
    expect(await api.closeApp('terminal', { exact: true })).toMatchObject({
      processes: [windows[0]],
    });
  });

  it('keeps Notepad++ apart from Notepad when both run', async () => {
    const windows = [
      { pid: 100, name: 'notepad', title: 'Untitled - Notepad' },
      { pid: 300, name: 'notepad++', title: 'new 1 - Notepad++' },
    ];
    const { api } = setup({ windows });
    for (const options of [{ exact: true }, {}]) {
      expect(await api.closeApp('notepad', options)).toMatchObject({ processes: [windows[0]] });
    }
    // Typed, with Notepad closed, the start of its name is no start of Notepad++'s.
    const alone = setup({ windows: windows.slice(1) });
    expect(await alone.api.closeApp('notepad')).toMatchObject({ status: 'not-running' });
  });

  describe('with force', () => {
    it('ends the matching processes by pid and by the name of the program, without the polite round', async () => {
      const killed: string[] = [];
      const { api, calls, execCalls } = setup({ taskkill: (pid) => killed.push(pid) });
      const result = await api.closeApp('notepad', { force: true });

      expect(result).toEqual({ status: 'closed', processes: [WINDOWS[0]] });
      // Both are asked of Windows, so that a pid that another program has taken since the list was made ends nothing.
      expect(execCalls).toEqual([
        {
          file: PATHS.taskkill,
          args: ['/F', '/FI', 'PID eq 100', '/FI', 'IMAGENAME eq notepad.exe'],
          options: { timeout: 10_000 },
        },
      ]);
      expect(killed).toEqual(['100']);
      expect(calls.some((call) => call.script === 'close-windows')).toBe(false);
    });

    it('ends nothing when the pid belongs to another program by now, as Windows reuses them: the program that was checked is the one that goes', async () => {
      // Notepad had pid 100 when the windows were listed; Chrome has it now.
      const running = new Map<number, string>([[100, 'chrome.exe']]);
      const ended: string[] = [];
      const { api } = setup({
        execHandler: (call) => {
          const valueOf = (key: string): string | undefined =>
            call.args.find((arg) => arg.startsWith(`${key} eq `))?.slice(key.length + 4);
          const pid = Number(valueOf('PID') ?? call.args[call.args.indexOf('/PID') + 1]);
          const wanted = valueOf('IMAGENAME');
          const image = running.get(pid);
          if (image === undefined || (wanted !== undefined && wanted !== image)) {
            return Promise.reject(childProcessError({ code: 128 }));
          }
          ended.push(image);
          return Promise.resolve({ stdout: '', stderr: '' });
        },
      });
      expect(await api.closeApp('notepad', { force: true })).toMatchObject({ status: 'closed' });
      expect(ended).toEqual([]);

      // The same call ends the program when it still has the pid.
      running.set(100, 'notepad.exe');
      await api.closeApp('notepad', { force: true });
      expect(ended).toEqual(['notepad.exe']);
    });

    it('treats a process that already exited as closed', async () => {
      const { api, execCalls } = setup({
        execHandler: () => Promise.reject(childProcessError({ code: 128 })),
      });
      expect(await api.closeApp('notepad', { force: true })).toMatchObject({ status: 'closed' });
      expect(execCalls).toHaveLength(1);
    });

    it('reports processes Windows refused to end', async () => {
      const warn = vi.fn();
      const { api } = setup({
        execHandler: () =>
          Promise.reject(childProcessError({ code: 1, stderr: 'Access is denied.' })),
        logger: { ...silentLogger, warn },
      });
      await expect(api.closeApp('notepad', { force: true })).rejects.toMatchObject({
        code: 'failed',
        message: 'Windows would not end notepad.',
      });
      expect(warn).toHaveBeenCalled();
    });

    it('writes nothing of what the failure said, and not the name of the program, to the log when Windows refused to end it', async () => {
      const warn = vi.fn();
      const SECRET = 'cancer-treatment-notes';
      const { api } = setup({
        execHandler: () =>
          Promise.reject(
            childProcessError(
              { code: 1, stderr: `Access is denied to ${SECRET}.` },
              `Command failed: taskkill /F /FI "IMAGENAME eq ${SECRET}.exe"`,
            ),
          ),
        windows: [{ pid: 100, name: SECRET, title: 'Notes' }],
        logger: { ...silentLogger, warn },
      });
      await expect(api.closeApp(SECRET, { force: true })).rejects.toMatchObject({ code: 'failed' });
      expect(warn).toHaveBeenCalled();
      // Everything that the log would be given, as it would be written: the message, the cause and the stack of an error too.
      expect(inspect(warn.mock.calls, { depth: 10 })).not.toContain(SECRET);
    });

    it('never terminates the shell', async () => {
      const { api, execCalls } = setup();
      await expect(api.closeApp('explorer', { force: true })).rejects.toMatchObject({
        code: 'unsupported',
        message: "File Explorer is part of Windows, so it can't be force closed.",
      });
      expect(execCalls).toEqual([]);
    });
  });

  describe('the programs that it would close, found before anything is closed', () => {
    it('lists the processes that closeApp would close, and closes and ends nothing', async () => {
      const { api, calls, execCalls } = setup();
      const found = await api.findOpenApps('notepad');
      expect(found.processes).toEqual([WINDOWS[0]]);
      expect(calls.some((call) => call.script === 'close-windows')).toBe(false);
      expect(execCalls).toEqual([]);
    });

    it.each([
      [
        'a prefix of the name of a password manager',
        'keepa',
        'KeePass',
        'Database - KeePass',
        true,
      ],
      // A terminal is never taken by a title (closing it ends every tab), so there is nothing of it to check.
      [
        'the end of the title of a window of a shell',
        'Neutral Editor',
        'windowsterminal',
        'Docs - Neutral Editor',
        false,
      ],
      [
        'the end of the title of a window of a password manager',
        'Neutral Editor',
        'bitwarden',
        'Docs - Neutral Editor',
        true,
      ],
    ])(
      'finds the process behind %s when closeApp would close it',
      async (_what, query, name, title, closed) => {
        const { api } = setup({ windows: [{ pid: 1234, name, title }] });
        const found = await api.findOpenApps(query);
        expect(found.processes).toEqual(closed ? [{ pid: 1234, name, title }] : []);
      },
    );

    it('lists nothing for an app that is not running, and for one that is part of Windows', async () => {
      const { api } = setup();
      expect((await api.findOpenApps('spotify')).processes).toEqual([]);
      expect((await api.findOpenApps('svchost')).processes).toEqual([]);
    });

    it('refuses a name that is empty or too long, as closing does', async () => {
      const { api } = setup();
      await expect(api.findOpenApps('  ')).rejects.toMatchObject({ code: 'invalid-argument' });
      await expect(api.findOpenApps('x'.repeat(101))).rejects.toMatchObject({
        code: 'invalid-argument',
      });
    });

    it('ends the lookup when the stop comes first', async () => {
      const { api, calls } = setup();
      const stop = new AbortController();
      stop.abort(new Error('stopped'));
      await expect(api.findOpenApps('notepad', stop.signal)).rejects.toThrow('stopped');
      expect(calls).toEqual([]);
    });
  });

  describe('closing only what was checked', () => {
    const checked = (...programs: Array<[number, string]>) =>
      programs.map(([pid, name]) => ({ pid, name }));

    it('closes what was checked, politely and by force', async () => {
      const { api, calls, execCalls } = setup();
      const only = checked([100, 'notepad']);
      expect(await api.closeApp('notepad', { only })).toMatchObject({ status: 'closed' });
      expect(
        calls.filter((call) => call.script === 'close-windows').map((call) => call.args),
      ).toEqual([{ Targets: '100:notepad', WaitMs: 3000 }]);
      expect(await api.closeApp('notepad', { only, force: true })).toMatchObject({
        status: 'closed',
      });
      expect(execCalls.map(pidOf)).toEqual(['100']);
    });

    it.each(['politely', 'by force'])(
      'closes nothing, %s, when another program would be closed than the ones that were checked',
      async (how) => {
        const asked = { count: 0 };
        // Between the check and the closing a window of another program comes to carry the same title.
        const { api, calls, execCalls } = setup({
          windowsNow: () => {
            asked.count += 1;
            return asked.count === 1
              ? [{ pid: 1, name: 'neutral', title: 'Docs - Neutral Editor' }]
              : [
                  { pid: 1, name: 'neutral', title: 'Docs - Neutral Editor' },
                  { pid: 2, name: 'bitwarden', title: 'Docs - Neutral Editor' },
                ];
          },
        });
        const found = await api.findOpenApps('Neutral Editor');
        expect(found.processes.map((process) => process.name)).toEqual(['neutral']);
        await expect(
          api.closeApp('Neutral Editor', {
            only: checked([1, 'neutral']),
            ...(how === 'by force' ? { force: true } : {}),
          }),
        ).rejects.toMatchObject({ code: 'failed' });
        expect(calls.some((call) => call.script === 'close-windows')).toBe(false);
        expect(execCalls).toEqual([]);
      },
    );

    it('closes nothing when the pid that was checked belongs to another program by now: a pid is no identity without its name', async () => {
      const { api, calls, execCalls } = setup({
        windows: [{ pid: 100, name: 'bitwarden', title: 'Untitled - Notepad' }],
      });
      await expect(
        api.closeApp('Notepad', { only: checked([100, 'notepad']), force: true }),
      ).rejects.toMatchObject({ code: 'failed' });
      expect(calls.some((call) => call.script === 'close-windows')).toBe(false);
      expect(execCalls).toEqual([]);
    });

    it('closes what is left when some of what was checked is gone, and says so when all of it is', async () => {
      const { api, calls } = setup();
      const only = checked([100, 'notepad'], [777, 'notepad']);
      expect(await api.closeApp('notepad', { only })).toMatchObject({ status: 'closed' });
      expect(calls.find((call) => call.script === 'close-windows')?.args).toMatchObject({
        Targets: '100:notepad',
      });
      const none = setup({ windows: [] });
      expect(await none.api.closeApp('notepad', { only })).toEqual({
        status: 'not-running',
        processes: [],
      });
    });

    it('closes nothing that was not checked when nothing was: an empty list is a check that found nothing', async () => {
      const { api, calls } = setup();
      await expect(api.closeApp('notepad', { only: [] })).rejects.toMatchObject({ code: 'failed' });
      expect(calls.some((call) => call.script === 'close-windows')).toBe(false);
    });

    it('closes as it always did when nothing was said of what was checked: the order of the user', async () => {
      const { api } = setup();
      expect(await api.closeApp('notepad')).toMatchObject({ status: 'closed' });
    });
  });

  describe('held to a last look right before anything is closed or ended', () => {
    const no = new Error('Read-only mode is on.');
    const listedLater = () => {
      const waiting: { list?: (windows: unknown) => void } = {};
      const windows = new Promise<unknown>((resolve) => {
        waiting.list = resolve;
      });
      return { waiting, windows };
    };

    it.each([
      ['politely', {}],
      ['by force', { force: true }],
    ])(
      'asks the look after the windows were listed, and closes nothing and ends nothing when it says no, %s',
      async (_how, options) => {
        const { waiting, windows } = listedLater();
        const { api, calls, execCalls } = setup({ windows });
        const looks: boolean[] = [];
        const closing = api.closeApp('notepad', {
          ...options,
          lastLook: (changed) => {
            looks.push(changed);
            throw no;
          },
        });
        const outcome = expect(closing).rejects.toBe(no);
        // The mode is switched on while the windows are being listed.
        await vi.waitFor(() => expect(calls.some((call) => call.script === 'windows')).toBe(true));
        expect(looks).toEqual([]);
        waiting.list?.(WINDOWS);
        await outcome;
        expect(looks).toEqual([false]);
        expect(calls.some((call) => call.script === 'close-windows')).toBe(false);
        expect(execCalls).toEqual([]);
      },
    );

    it('is asked before each program that is ended by force, and says that something was ended when it is asked for the second', async () => {
      const { api, execCalls } = setup({
        windows: [
          { pid: 100, name: 'notepad', title: 'One - Notepad' },
          { pid: 101, name: 'notepad', title: 'Two - Notepad' },
        ],
      });
      const looks: boolean[] = [];
      await expect(
        api.closeApp('notepad', {
          force: true,
          lastLook: (changed) => {
            looks.push(changed);
            // The mode is switched on after the first program was ended.
            if (looks.length === 2) throw no;
          },
        }),
      ).rejects.toBe(no);
      expect(looks).toEqual([false, true]);
      expect(execCalls.map(pidOf)).toEqual(['100']);
    });

    it('lets the windows close and the programs end as usual when it says yes', async () => {
      const { api, calls, execCalls } = setup();
      const look = vi.fn();
      expect(await api.closeApp('notepad', { lastLook: look })).toMatchObject({ status: 'closed' });
      expect(await api.closeApp('notepad', { force: true, lastLook: look })).toMatchObject({
        status: 'closed',
      });
      expect(calls.some((call) => call.script === 'close-windows')).toBe(true);
      expect(execCalls).toHaveLength(1);
      expect(look).toHaveBeenCalledTimes(2);
    });
  });

  describe('for a task that is stopped', () => {
    /** The windows are listed when the test says so: the stop comes while the list is awaited. */
    const listedLater = () => {
      const waiting: { list?: (windows: unknown) => void } = {};
      const windows = new Promise<unknown>((resolve) => {
        waiting.list = resolve;
      });
      return { waiting, windows };
    };

    it.each([
      ['politely', {}],
      ['by force', { force: true }],
    ])(
      'closes nothing and ends nothing when the stop comes while the windows are listed, %s',
      async (_how, options) => {
        const { waiting, windows } = listedLater();
        const { api, calls, execCalls } = setup({ windows });
        const stop = new AbortController();
        const reason = new Error('stopped');
        const closing = api.closeApp('notepad', { ...options, signal: stop.signal });
        const outcome = expect(closing).rejects.toBe(reason);
        await vi.waitFor(() => expect(calls.some((call) => call.script === 'windows')).toBe(true));
        stop.abort(reason);
        waiting.list?.(WINDOWS);
        await outcome;
        expect(calls.some((call) => call.script === 'close-windows')).toBe(false);
        expect(execCalls).toEqual([]);
      },
    );

    it('ends no more programs once the stop comes between two of them', async () => {
      const stop = new AbortController();
      const reason = new Error('stopped');
      const { api, execCalls } = setup({
        windows: [
          { pid: 100, name: 'notepad', title: 'One - Notepad' },
          { pid: 101, name: 'notepad', title: 'Two - Notepad' },
        ],
        // The first program is ended, and the user presses Esc before the second.
        taskkill: () => stop.abort(reason),
      });
      await expect(api.closeApp('notepad', { force: true, signal: stop.signal })).rejects.toBe(
        reason,
      );
      expect(execCalls.map(pidOf)).toEqual(['100']);
    });

    it('ends the helper that closes windows when the stop comes after it started and before it closed anything', async () => {
      const stop = new AbortController();
      const reason = new Error('stopped');
      const closed: number[] = [];
      const { api, calls } = setup({
        // The helper takes its time to start (PowerShell, and the compile of what it uses) and closes the windows at the
        // end of that. A process that was ended closes nothing: the runner is given the signal that ends it.
        closeWindows: (call) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              closed.push(100);
              resolve({ remaining: [] });
            }, 50);
            call.options.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(reason);
              },
              { once: true },
            );
          }),
      });
      const closing = api.closeApp('notepad', { signal: stop.signal });
      const outcome = expect(closing).rejects.toBe(reason);
      await vi.waitFor(() =>
        expect(calls.some((call) => call.script === 'close-windows')).toBe(true),
      );
      stop.abort(reason);
      await outcome;
      // Long enough for a helper that was not ended to have closed the windows.
      await new Promise<void>((resolve) => setTimeout(resolve, 120));
      expect(closed).toEqual([]);
    });

    it('ends the helper that ends a program when the stop comes after it started and before it ended anything', async () => {
      const stop = new AbortController();
      const reason = new Error('stopped');
      const ended: string[] = [];
      const { api, execCalls } = setup({
        // taskkill takes a moment and ends the program at the end of that. A process that was ended ends nothing, and
        // what is rejected is what Node rejects with for a call that was aborted, not the reason of the stop.
        execHandler: (call) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              ended.push(pidOf(call));
              resolve({ stdout: '', stderr: '' });
            }, 50);
            call.options?.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(
                  Object.assign(new Error('The operation was aborted'), {
                    name: 'AbortError',
                    code: 'ABORT_ERR',
                  }),
                );
              },
              { once: true },
            );
          }),
      });
      const closing = api.closeApp('notepad', { force: true, signal: stop.signal });
      // The caller is told that it was the stop, and not that Windows would not end the program.
      const outcome = expect(closing).rejects.toBe(reason);
      await vi.waitFor(() => expect(execCalls).toHaveLength(1));
      stop.abort(reason);
      await outcome;
      // Long enough for a helper that was not ended to have ended the program.
      await new Promise<void>((resolve) => setTimeout(resolve, 120));
      expect(ended).toEqual([]);
    });

    it('closes and ends as usual while nothing has stopped it', async () => {
      const { api, calls, execCalls } = setup();
      const signal = new AbortController().signal;
      expect(await api.closeApp('notepad', { signal })).toMatchObject({ status: 'closed' });
      expect(calls.some((call) => call.script === 'close-windows')).toBe(true);
      expect(await api.closeApp('notepad', { force: true, signal })).toMatchObject({
        status: 'closed',
      });
      expect(execCalls).toHaveLength(1);
    });
  });
});

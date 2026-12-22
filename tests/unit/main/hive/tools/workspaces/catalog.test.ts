/**
 * Workspaces over the real list of installed apps (`createAppsApi`: the index of the Start menu, the ranking of names, the program that each shortcut leads to and the programs that the built-in apps show their windows as),
 * with only what is asked of Windows faked: the folders of the Start menu, where each shortcut leads, the packaged apps and the starting of a program. The program that a window has ("winword", "calculatorapp") is no
 * name of an app ("Word", "Calculator"): what is kept of a window must come back to the same app when it is started, and the windows that it opens are found by the program that really shows them.
 */
import { describe, expect, it, vi } from 'vitest';
import { snapRect } from '@shared/hive/tools/windows/layout';
import { silentLogger } from '@shared/logger';
import type { OpenPorts } from '@main/hive/tools/workspaces/ports';
import { createAppsApi } from '@main/system/apps';
import { resolveSystemPaths, type SpawnDetachedFn } from '@main/system/exec';
import { createMemoryFs, fakeExec, fakeRunner, REMOVABLE_PROGRAMS } from '../../../system/support';
import { FULL, listed } from '../windows/support';
import { idOf, workspace, workspacesWorld } from './support';

const APPDATA = 'C:\\Users\\me\\AppData\\Roaming';
const MENU = `${APPDATA}\\Microsoft\\Windows\\Start Menu\\Programs`;
const ENV = { APPDATA, SystemRoot: 'C:\\Windows' };
const PATHS = resolveSystemPaths(ENV);
const WORD = 'C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const CALCULATOR = 'C:\\Windows\\System32\\calc.exe';

/** Where each shortcut of the Start menu leads: a browser has a shortcut for each web app that it made. */
const LEADS: Readonly<Record<string, string>> = {
  [`${MENU}\\Word.lnk`]: WORD,
  [`${MENU}\\Google Chrome.lnk`]: CHROME,
  [`${MENU}\\Gmail.lnk`]: CHROME,
  [`${MENU}\\YouTube.lnk`]: CHROME,
};

/** A PC with Word, a browser with two web apps, and the Calculator of Windows 11 (a packaged app that the built-in `calc.exe` starts). */
function installed() {
  const spawned = vi.fn<SpawnDetachedFn>(() => Promise.resolve());
  const { runner } = fakeRunner((call) => {
    if (call.script !== 'uwp-apps') throw new Error(`unexpected script ${call.script}`);
    return [{ name: 'Calculator', appId: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App' }];
  });
  const api = createAppsApi({
    runner,
    exec: fakeExec().exec,
    spawnDetached: spawned,
    fs: createMemoryFs([
      ...Object.keys(LEADS),
      ...Object.values(LEADS),
      ...REMOVABLE_PROGRAMS,
      CALCULATOR,
    ]),
    env: ENV,
    paths: PATHS,
    logger: silentLogger,
    now: () => 0,
    sleep: () => Promise.resolve(),
    selfPid: 4242,
    readShortcut: (path) => {
      const target = LEADS[path];
      return target === undefined ? null : { target, args: '' };
    },
  });
  const ports: OpenPorts = {
    findApps: (query, limit) => api.findApps(query, limit),
    findAppsByProgram: (program, limit) => api.findAppsByProgram(program, limit),
    launchApp: (app, signal, lastLook) => api.launchApp(app, signal, lastLook),
    openFile: () => Promise.resolve({ ok: true, value: true }),
    openUrl: () => Promise.resolve(true),
  };
  return { ports, spawned };
}

const SYSTEM32 = 'C:\\Windows\\System32';
const POWERSHELL = `${SYSTEM32}\\WindowsPowerShell\\v1.0\\powershell.exe`;

/** A PC whose Start menu has one shortcut, which leads to `target`; what is no program there opens in `opensWith`. */
function withShortcut(name: string, target: string, opensWith: string, args = '') {
  const spawned = vi.fn<SpawnDetachedFn>(() => Promise.resolve());
  const link = `${MENU}\\${name}.lnk`;
  const api = createAppsApi({
    runner: fakeRunner(() => []).runner,
    exec: fakeExec().exec,
    spawnDetached: spawned,
    fs: createMemoryFs([link, target, `${SYSTEM32}\\cmd.exe`, POWERSHELL]),
    env: ENV,
    paths: PATHS,
    logger: silentLogger,
    now: () => 0,
    sleep: () => Promise.resolve(),
    selfPid: 4242,
    readShortcut: (path) => (path === link ? { target, args } : null),
    programForFile: () => Promise.resolve(opensWith),
  });
  const ports: OpenPorts = {
    findApps: (query, limit) => api.findApps(query, limit),
    findAppsByProgram: (program, limit) => api.findAppsByProgram(program, limit),
    launchApp: (app, signal, lastLook) => api.launchApp(app, signal, lastLook),
    openFile: () => Promise.resolve({ ok: true, value: true }),
    openUrl: () => Promise.resolve(true),
  };
  return { ports, spawned, link };
}

/** What was started, as the launcher was told: the file that was run, and what it was given. */
const startedWith = (spawned: ReturnType<typeof installed>['spawned']) =>
  spawned.mock.calls.map(([file, args]) => ({ file, args }));

/** The ids of the windows that were moved. */
const movedIn = (world: ReturnType<typeof workspacesWorld>): string[] =>
  world.windows?.placer.placed.map((move) => move.id) ?? [];

describe('a web app of a browser that is called after the browser, over the real list of apps', () => {
  const PROXY = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome_proxy.exe';

  it.each([
    ['Chrome Remote Desktop', CHROME, ''],
    ['Chrome Gmail', CHROME, '--profile-directory=Default --app=https://mail.google.com'],
    ['Chrome Remote Desktop', PROXY, '--profile-directory=Default --app-id=abcdefgh'],
  ])(
    '"%s" (%s %s) is not opened for "chrome", nor kept for its windows, and is opened by its own name',
    async (name, target, args) => {
      const pc = withShortcut(name, target, 'chrome', args);
      const world = workspacesWorld({
        workspaces: [
          workspace('Browser', [{ kind: 'app', app: 'chrome' }], 1),
          workspace('Web', [{ kind: 'app', app: name }], 2),
        ],
        windows: [listed('1', 'chrome.exe', snapRect(FULL.work, 'left'))],
      });
      const byBrowser = await world.service.start(idOf(1), pc.ports, world.signal);
      expect(byBrowser).toMatchObject({ ok: true, items: [{ result: 'not-found' }] });
      const made = await world.service.capture('Reading', pc.ports, world.signal);
      expect(made).toMatchObject({ ok: true, workspace: { items: [{ app: 'chrome' }] } });
      expect(pc.spawned).not.toHaveBeenCalled();

      const byName = await world.service.start(idOf(2), pc.ports, world.signal);
      expect(byName).toMatchObject({ ok: true, items: [{ result: 'opened' }] });
      expect(startedWith(pc.spawned)).toEqual([{ file: PATHS.explorer, args: [pc.link] }]);
    },
  );
});

describe('a shortcut that has become a document since the Start menu was looked at, over the real list of apps', () => {
  it('is not opened for the program that it started before, not even by its own name, which is the name of that program', async () => {
    const tool = 'C:\\Tools\\foo.exe';
    const document = 'C:\\Users\\me\\Documents\\report.foo';
    const where = { target: tool };
    const spawned = vi.fn<SpawnDetachedFn>(() => Promise.resolve());
    const api = createAppsApi({
      runner: fakeRunner(() => []).runner,
      exec: fakeExec().exec,
      spawnDetached: spawned,
      fs: createMemoryFs([`${MENU}\\Foo.lnk`, tool, document]),
      env: ENV,
      paths: PATHS,
      logger: silentLogger,
      now: () => 0,
      sleep: () => Promise.resolve(),
      selfPid: 4242,
      readShortcut: () => ({ target: where.target, args: '' }),
      programForFile: () => Promise.resolve('foo'),
    });
    const ports: OpenPorts = {
      findApps: (query, limit) => api.findApps(query, limit),
      findAppsByProgram: (program, limit) => api.findAppsByProgram(program, limit),
      launchApp: (app, signal, lastLook) => api.launchApp(app, signal, lastLook),
      openFile: () => Promise.resolve({ ok: true, value: true }),
      openUrl: () => Promise.resolve(true),
    };
    expect(await ports.findAppsByProgram('foo', 8)).toHaveLength(1);
    where.target = document;
    const world = workspacesWorld({
      workspaces: [workspace('Work', [{ kind: 'app', app: 'foo' }], 1)],
    });
    const started = await world.service.start(idOf(1), ports, world.signal);
    expect(started).toMatchObject({ ok: true, items: [{ result: 'not-found' }] });
    expect(spawned).not.toHaveBeenCalled();
  });
});

describe('programs that a workspace cannot place a window of, over the real list of apps', () => {
  const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';

  it.each(['cmd', 'Command Prompt', 'powershell', 'PowerShell 7 (x64)'])(
    'opens "%s" and moves no window, whichever program draws the window of the shell',
    async (app) => {
      const pc = withShortcut('PowerShell 7 (x64)', PWSH, '', '-WorkingDirectory ~');
      const world = workspacesWorld({
        workspaces: [workspace('Shell', [{ kind: 'app', app, slot: 'left' }], 1)],
        windows: ['conhost', 'windowsterminal', 'cmd', 'powershell', 'pwsh'].map((program, at) =>
          listed(String(at + 1), `${program}.exe`),
        ),
      });
      const started = await world.service.start(idOf(1), pc.ports, world.signal);
      expect(started).toMatchObject({
        ok: true,
        items: [{ result: 'opened' }],
        slots: [{ result: 'not-arranged' }],
      });
      expect(movedIn(world)).toEqual([]);
      expect(world.sleeps).toEqual([]);
    },
  );

  it('moves no window of "tool.exe" for a shortcut to " tool.exe", which is another file', async () => {
    const pc = withShortcut('Research Tool', 'C:\\Programs\\ tool.exe', '');
    const world = workspacesWorld({
      workspaces: [workspace('Research', [{ kind: 'app', app: 'Research Tool', slot: 'left' }], 1)],
      windows: [listed('1', 'tool.exe'), listed('2', ' tool.exe')],
    });
    const started = await world.service.start(idOf(1), pc.ports, world.signal);
    expect(started).toMatchObject({
      ok: true,
      items: [{ result: 'opened' }],
      slots: [{ result: 'not-arranged' }],
    });
    expect(movedIn(world)).toEqual([]);
  });
});

describe('two programs whose files are "tool.exe" and "tool.exe.exe", over the real list of apps', () => {
  const PROGRAMS = {
    Tool: 'C:\\Tools\\tool.exe',
    'Tool Plus': 'C:\\Tools\\tool.exe.exe',
  } as const;

  function pc() {
    const links = new Map(
      Object.entries(PROGRAMS).map(([name, target]) => [`${MENU}\\${name}.lnk`, target]),
    );
    const api = createAppsApi({
      runner: fakeRunner(() => []).runner,
      exec: fakeExec().exec,
      spawnDetached: () => Promise.resolve(),
      fs: createMemoryFs([...links.keys(), ...links.values()]),
      env: ENV,
      paths: PATHS,
      logger: silentLogger,
      now: () => 0,
      sleep: () => Promise.resolve(),
      selfPid: 4242,
      readShortcut: (path) => {
        const target = links.get(path);
        return target === undefined ? null : { target, args: '' };
      },
    });
    const ports: OpenPorts = {
      findApps: (query, limit) => api.findApps(query, limit),
      findAppsByProgram: (program, limit) => api.findAppsByProgram(program, limit),
      launchApp: (app, signal, lastLook) => api.launchApp(app, signal, lastLook),
      openFile: () => Promise.resolve({ ok: true, value: true }),
      openUrl: () => Promise.resolve(true),
    };
    return ports;
  }
  const windows = () => [listed('1', 'tool.exe'), listed('2', 'tool.exe.exe')];

  it.each([
    ['Tool', '1'],
    ['Tool Plus', '2'],
  ])('moves only the window of the program that "%s" starts', async (app, id) => {
    const world = workspacesWorld({
      workspaces: [workspace('Work', [{ kind: 'app', app, slot: 'left' }], 1)],
      windows: windows(),
    });
    const started = await world.service.start(idOf(1), pc(), world.signal);
    expect(started).toMatchObject({ ok: true, slots: [{ result: 'placed' }] });
    expect(movedIn(world)).toEqual([id]);
  });

  it('keeps a window of "tool.exe.exe" as the app that starts that file, and moves its window when it is started again', async () => {
    const world = workspacesWorld({
      windows: [listed('2', 'tool.exe.exe', snapRect(FULL.work, 'left'))],
    });
    const made = await world.service.capture('Work', pc(), world.signal);
    expect(made).toMatchObject({ ok: true, workspace: { items: [{ app: 'Tool Plus' }] } });
    if (!made.ok || world.windows === undefined) throw new Error('The workspace was not made.');
    world.windows.screen.windows = windows();
    world.windows.placer.add('1', { x: 20, y: 20, width: 700, height: 500 });
    world.windows.placer.add('2', { x: 60, y: 60, width: 400, height: 500 });
    await world.service.start(made.workspace.id, pc(), world.signal);
    expect(movedIn(world)).toEqual(['2']);
  });
});

describe('a shell that a workspace names, over the real list of apps', () => {
  it.each([
    ['cmd', 'Deploy', 'C:\\scripts\\deploy.bat', `${SYSTEM32}\\cmd.exe`],
    ['cmd', 'VS Command Prompt', `${SYSTEM32}\\cmd.exe`, `${SYSTEM32}\\cmd.exe`],
    ['powershell', 'My PowerShell', POWERSHELL, POWERSHELL],
    ['powershell', 'Backup', 'C:\\scripts\\backup.ps1', POWERSHELL],
  ])(
    'opens the shell of Windows for "%s", and not the shortcut "%s" that runs what it was given in it',
    async (app, name, target, shell) => {
      const pc = withShortcut(name, target, 'powershell');
      const world = workspacesWorld({
        workspaces: [workspace('Writing', [{ kind: 'app', app }], 1)],
      });
      const started = await world.service.start(idOf(1), pc.ports, world.signal);
      expect(started).toMatchObject({ ok: true, items: [{ result: 'opened' }] });
      expect(startedWith(pc.spawned)).toEqual([
        { file: PATHS.cmd, args: ['/d', '/s', '/c', `"start "" "${shell}""`] },
      ]);
    },
  );
});

describe('a document or a web app of the Start menu that runs in a program, over the real list of apps', () => {
  it.each([
    ['chrome', 'Gmail', CHROME],
    ['winword', 'Quarterly Budget', 'C:\\Users\\me\\Documents\\budget.docx'],
    ['winword', 'Word notes', 'C:\\Users\\me\\Documents\\notes.docx'],
  ])(
    'is not taken for "%s": "%s" is opened by its own name only, and a window of the program is kept by the name of the program',
    async (program, name, target) => {
      const pc = withShortcut(name, target, 'winword');
      const world = workspacesWorld({
        workspaces: [
          workspace('Program', [{ kind: 'app', app: program }], 1),
          workspace('Shortcut', [{ kind: 'app', app: name }], 2),
        ],
        windows: [listed('1', `${program}.exe`, snapRect(FULL.work, 'left'))],
      });
      const byProgram = await world.service.start(idOf(1), pc.ports, world.signal);
      expect(byProgram).toMatchObject({ ok: true, items: [{ result: 'not-found' }] });
      const made = await world.service.capture('Reading', pc.ports, world.signal);
      expect(made).toMatchObject({ ok: true, workspace: { items: [{ app: program }] } });
      expect(pc.spawned).not.toHaveBeenCalled();

      const byName = await world.service.start(idOf(2), pc.ports, world.signal);
      expect(byName).toMatchObject({ ok: true, items: [{ result: 'opened' }] });
      expect(startedWith(pc.spawned)).toEqual([{ file: PATHS.explorer, args: [pc.link] }]);
    },
  );
});

describe('the consoles of Windows, which all run in "mmc", over the real list of apps', () => {
  const SERVICES = 'C:\\Windows\\System32\\services.msc';

  it('moves no window of mmc for Device Manager, Event Viewer or a shortcut to a console, in one workspace with different places: a window of one is not told from that of another', async () => {
    const spawned = vi.fn<SpawnDetachedFn>(() => Promise.resolve());
    const link = `${MENU}\\Services.lnk`;
    const api = createAppsApi({
      runner: fakeRunner(() => []).runner,
      exec: fakeExec().exec,
      spawnDetached: spawned,
      fs: createMemoryFs([
        link,
        SERVICES,
        'C:\\Windows\\System32\\devmgmt.msc',
        'C:\\Windows\\System32\\eventvwr.msc',
      ]),
      env: ENV,
      paths: PATHS,
      logger: silentLogger,
      now: () => 0,
      sleep: () => Promise.resolve(),
      selfPid: 4242,
      readShortcut: (path) => (path === link ? { target: SERVICES, args: '' } : null),
      programForFile: () => Promise.resolve('mmc'),
    });
    const ports: OpenPorts = {
      findApps: (query, limit) => api.findApps(query, limit),
      findAppsByProgram: (program, limit) => api.findAppsByProgram(program, limit),
      launchApp: (app, signal, lastLook) => api.launchApp(app, signal, lastLook),
      openFile: () => Promise.resolve({ ok: true, value: true }),
      openUrl: () => Promise.resolve(true),
    };
    const consoles = workspace('Admin', [
      { kind: 'app', app: 'Device Manager', slot: 'left' },
      { kind: 'app', app: 'Event Viewer', slot: 'right' },
      { kind: 'app', app: 'Services', slot: 'top' },
    ]);
    // Event Viewer is open before the workspace is started.
    const world = workspacesWorld({
      workspaces: [consoles],
      windows: [listed('1', 'mmc.exe', undefined, { title: 'Event Viewer' })],
    });
    const started = await world.service.start(idOf(1), ports, world.signal);
    expect(started).toMatchObject({
      ok: true,
      items: [{ result: 'opened' }, { result: 'opened' }, { result: 'opened' }],
      slots: [{ result: 'no-window' }, { result: 'no-window' }, { result: 'no-window' }],
    });
    expect(spawned).toHaveBeenCalledTimes(3);
    expect(world.windows?.placer.placed).toEqual([]);
  });
});

describe('the workspace that the windows on the screen make, over the real list of apps', () => {
  const left = snapRect(FULL.work, 'left');
  const right = snapRect(FULL.work, 'right');

  it('keeps Word and the Calculator by the names that the Start menu knows them by, and starts them again, each window put where it was', async () => {
    const pc = installed();
    const world = workspacesWorld({
      windows: [listed('1', 'winword.exe', left), listed('2', 'calculatorapp.exe', right)],
    });
    const made = await world.service.capture('Writing', pc.ports, world.signal);
    expect(made).toMatchObject({
      ok: true,
      workspace: {
        items: [
          { kind: 'app', app: 'Word', slot: 'left' },
          { kind: 'app', app: 'Calculator', slot: 'right' },
        ],
      },
    });
    if (!made.ok) throw new Error('The workspace was not made.');

    // Both windows are closed and opened again where the programs put them.
    world.windows?.placer.add('1', { x: 20, y: 20, width: 700, height: 500 });
    world.windows?.placer.add('2', { x: 60, y: 60, width: 400, height: 500 });
    const started = await world.service.start(made.workspace.id, pc.ports, world.signal);
    expect(started).toMatchObject({
      ok: true,
      items: [{ result: 'opened' }, { result: 'opened' }],
      slots: [
        { app: 'Word', slot: 'left', result: 'placed' },
        { app: 'Calculator', slot: 'right', result: 'placed' },
      ],
    });
    expect(startedWith(pc.spawned)).toEqual([
      { file: PATHS.explorer, args: [`${MENU}\\Word.lnk`] },
      {
        file: PATHS.cmd,
        args: ['/d', '/s', '/c', `"start "" "${CALCULATOR}""`],
      },
    ]);
    // The windows are asked for by the files that show them, which no name of an app says.
    expect(world.arranged.map((request) => request.subject)).toEqual([
      { kind: 'apps', names: ['winword'], byProgram: true },
      { kind: 'apps', names: ['calculatorapp'], byProgram: true },
    ]);
    expect(world.windows?.placer.placed).toEqual([
      { id: '1', target: { rect: left } },
      { id: '2', target: { rect: right } },
    ]);
  });

  it('does not take the web apps of a browser for the browser: the one that is called for the program is kept and started', async () => {
    const pc = installed();
    const world = workspacesWorld({ windows: [listed('1', 'chrome.exe', left)] });
    const made = await world.service.capture('Reading', pc.ports, world.signal);
    expect(made).toMatchObject({
      ok: true,
      workspace: { items: [{ kind: 'app', app: 'Google Chrome', slot: 'left' }] },
    });
    if (!made.ok) throw new Error('The workspace was not made.');
    await world.service.start(made.workspace.id, pc.ports, world.signal);
    expect(startedWith(pc.spawned)).toEqual([
      { file: PATHS.explorer, args: [`${MENU}\\Google Chrome.lnk`] },
    ]);
  });

  it('starts a workspace that holds the name of a program, as Settings takes it, and as a workspace that was made before the apps were looked for by program holds it', async () => {
    const pc = installed();
    const kept = workspace(
      'Writing',
      [
        { kind: 'app', app: 'winword.exe', slot: 'left' },
        { kind: 'app', app: 'calculatorapp', slot: 'right' },
      ],
      1,
    );
    const world = workspacesWorld({
      workspaces: [kept],
      windows: [listed('1', 'winword.exe', left), listed('2', 'calculatorapp.exe', right)],
    });
    const started = await world.service.start(idOf(1), pc.ports, world.signal);
    expect(started).toMatchObject({
      ok: true,
      items: [{ result: 'opened' }, { result: 'opened' }],
      slots: [{ result: 'placed' }, { result: 'placed' }],
    });
    expect(startedWith(pc.spawned).map(({ file }) => file)).toEqual([PATHS.explorer, PATHS.cmd]);
  });
});

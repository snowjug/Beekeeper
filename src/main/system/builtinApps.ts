import { win32 } from 'node:path';
import { normalizeAppName } from './appAliases';
import { getEnv, windowsHome } from './exec';
import type { SystemFs } from './systemFs';
import type { InstalledApp } from './types';

interface BuiltinApp {
  name: string;
  /** An executable name resolved by Windows, or a URI scheme such as "ms-settings:". */
  target: string;
  /**
   * The program whose windows the app shows, as the rules for apps name programs (the file without ".exe", in lower case): what a window of it is found by. It is the file of the target, except where the
   * target only hands over (the Calculator starts the app of the Store, the Settings are an address). Left out where it is not known (the window of a console or of the Control Panel is drawn by another program than the
   * one that was started) and where it tells the app from no other: the consoles of Windows (Device Manager, Event Viewer) all run in "mmc", and a window of one cannot be told from a window of another.
   */
  program?: string;
  /** Windows lets a person take this program away: it is offered only on a PC where Windows has it. */
  removable?: true;
}

/**
 * Programs that ship with every Windows 10/11 install, launched by these fixed names only. Apps that
 * may be missing (Windows Terminal, Photos, ...) are found in the Start menu instead. Notepad, Paint and Snipping Tool
 * are in the list, but Windows lets a person take them away (an optional feature, an app of the Store that was removed).
 */
const BUILTIN_APPS: readonly BuiltinApp[] = [
  { name: 'Notepad', target: 'notepad.exe', program: 'notepad', removable: true },
  { name: 'Calculator', target: 'calc.exe', program: 'calculatorapp' },
  { name: 'File Explorer', target: 'explorer.exe', program: 'explorer' },
  { name: 'Task Manager', target: 'taskmgr.exe', program: 'taskmgr' },
  { name: 'Settings', target: 'ms-settings:', program: 'systemsettings' },
  { name: 'Paint', target: 'mspaint.exe', program: 'mspaint', removable: true },
  { name: 'Snipping Tool', target: 'snippingtool.exe', program: 'snippingtool', removable: true },
  { name: 'Command Prompt', target: 'cmd.exe' },
  { name: 'Windows PowerShell', target: 'powershell.exe' },
  { name: 'Control Panel', target: 'control.exe' },
  { name: 'Device Manager', target: 'devmgmt.msc' },
  { name: 'Registry Editor', target: 'regedit.exe', program: 'regedit' },
  { name: 'System Information', target: 'msinfo32.exe', program: 'msinfo32' },
  { name: 'Resource Monitor', target: 'resmon.exe', program: 'resmon' },
  { name: 'Remote Desktop Connection', target: 'mstsc.exe', program: 'mstsc' },
  { name: 'Disk Cleanup', target: 'cleanmgr.exe', program: 'cleanmgr' },
  { name: 'On-Screen Keyboard', target: 'osk.exe', program: 'osk' },
  { name: 'Magnifier', target: 'magnify.exe', program: 'magnify' },
  { name: 'Character Map', target: 'charmap.exe', program: 'charmap' },
  { name: 'Event Viewer', target: 'eventvwr.msc' },
  // The user's own folders and places of Explorer, which Explorer opens by these names; their windows cannot be told apart.
  { name: 'Downloads', target: 'shell:Downloads' },
  { name: 'Documents', target: 'shell:Personal' },
  { name: 'Pictures', target: 'shell:My Pictures' },
  { name: 'Desktop', target: 'shell:Desktop' },
  { name: 'Music Folder', target: 'shell:My Music' },
  { name: 'Videos Folder', target: 'shell:My Video' },
  { name: 'This PC', target: 'shell:MyComputerFolder' },
  { name: 'Recycle Bin', target: 'shell:RecycleBinFolder' },
];

/** URI-style targets (ms-settings:, shell:Downloads) are handed to the shell, executables to `cmd /c start`. */
export function isUriTarget(target: string): boolean {
  return /^(?:[a-z][a-z0-9.+-]*:|shell:[a-z]+(?: [a-z]+)*)$/i.test(target);
}

const asInstalledApp = (app: BuiltinApp): InstalledApp => ({
  name: app.name,
  key: normalizeAppName(app.name),
  kind: 'builtin',
  target: app.target,
  ...(app.program === undefined ? {} : { program: app.program }),
});

export function builtinApps(): InstalledApp[] {
  return BUILTIN_APPS.map(asInstalledApp);
}

/**
 * The folders in which Windows keeps its programs, in the order in which it looks for one that is named without a path
 * (the current folder is not one of them: it is whatever the process happens to be in, and a program put there would be
 * started in the place of the program of Windows): the system folder, where Windows is, the folder of PowerShell, and where
 * the apps of the Store that stand for a program leave an alias of it.
 */
function programFolders(env: NodeJS.ProcessEnv): string[] {
  const home = windowsHome(env);
  const aliases = getEnv(env, 'LOCALAPPDATA');
  return [
    win32.join(home, 'System32'),
    home,
    win32.join(home, 'System32', 'WindowsPowerShell', 'v1.0'),
    ...(aliases === undefined || aliases === ''
      ? []
      : [win32.join(aliases, 'Microsoft', 'WindowsApps')]),
  ];
}

/**
 * Where a built-in program is, as the whole path of the file in the first of the folders where Windows keeps its
 * programs that has it: what is started is that file, and never the name, which Windows would look for in the current
 * folder first. Null when it is in none of them.
 */
export async function locateBuiltin(
  fs: Pick<SystemFs, 'exists'>,
  env: NodeJS.ProcessEnv,
  program: string,
): Promise<string | null> {
  for (const folder of programFolders(env)) {
    const path = win32.join(folder, program);
    if (await fs.exists(path)) return path;
  }
  return null;
}

/**
 * The built-in apps that are on this PC. The programs that every Windows has are listed as they are; the ones that
 * Windows lets a person take away are listed when Windows has them. One that is not offered is not started and never
 * starting: the Start menu has an entry under its name when the PC has the app in another form, and when it does not
 * the app is not found.
 */
export async function presentBuiltinApps(
  fs: Pick<SystemFs, 'exists'>,
  env: NodeJS.ProcessEnv,
): Promise<InstalledApp[]> {
  const present: BuiltinApp[] = [];
  for (const app of BUILTIN_APPS) {
    if (app.removable !== true || (await locateBuiltin(fs, env, app.target)) !== null) {
      present.push(app);
    }
  }
  return present.map(asInstalledApp);
}

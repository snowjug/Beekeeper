import { win32 } from 'node:path';
import { normalizeAppName } from './appAliases';
import { getEnv, windowsHome } from './exec';
import type { SystemFs } from './systemFs';
import type { InstalledApp } from './types';

interface BuiltinApp {
  name: string;
  /** An executable name resolved by Windows, or a URI scheme such as "ms-settings:". */
  target: string;
  /** Windows lets a person take this program away: it is offered only on a PC where Windows has it. */
  removable?: true;
}

/**
 * Programs that ship with every Windows 10/11 install, launched by these fixed names only. Apps that
 * may be missing (Windows Terminal, Photos, ...) are found in the Start menu instead. Notepad, Paint and Snipping Tool
 * are in the list, but Windows lets a person take them away (an optional feature, an app of the Store that was removed).
 */
const BUILTIN_APPS: readonly BuiltinApp[] = [
  { name: 'Notepad', target: 'notepad.exe', removable: true },
  { name: 'Calculator', target: 'calc.exe' },
  { name: 'File Explorer', target: 'explorer.exe' },
  { name: 'Task Manager', target: 'taskmgr.exe' },
  { name: 'Settings', target: 'ms-settings:' },
  { name: 'Paint', target: 'mspaint.exe', removable: true },
  { name: 'Snipping Tool', target: 'snippingtool.exe', removable: true },
  { name: 'Command Prompt', target: 'cmd.exe' },
  { name: 'Windows PowerShell', target: 'powershell.exe' },
  { name: 'Control Panel', target: 'control.exe' },
  { name: 'Device Manager', target: 'devmgmt.msc' },
  { name: 'Registry Editor', target: 'regedit.exe' },
  { name: 'System Information', target: 'msinfo32.exe' },
  { name: 'Resource Monitor', target: 'resmon.exe' },
  { name: 'Remote Desktop Connection', target: 'mstsc.exe' },
  { name: 'Disk Cleanup', target: 'cleanmgr.exe' },
  { name: 'On-Screen Keyboard', target: 'osk.exe' },
  { name: 'Magnifier', target: 'magnify.exe' },
  { name: 'Character Map', target: 'charmap.exe' },
  { name: 'Event Viewer', target: 'eventvwr.msc' },
];

/** URI-style targets (ms-settings:) are handed to the shell, executables to `cmd /c start`. */
export function isUriTarget(target: string): boolean {
  return /^[a-z][a-z0-9.+-]*:$/i.test(target);
}

const asInstalledApp = (app: BuiltinApp): InstalledApp => ({
  name: app.name,
  key: normalizeAppName(app.name),
  kind: 'builtin',
  target: app.target,
});

export function builtinApps(): InstalledApp[] {
  return BUILTIN_APPS.map(asInstalledApp);
}

/**
 * The folders in which Windows looks for a program that is named without a path, as far as the programs that can be
 * taken away are in them: the system folder, where Windows is, and where the apps of the Store that stand for a program
 * leave an alias of it.
 */
function programFolders(env: NodeJS.ProcessEnv): string[] {
  const home = windowsHome(env);
  const aliases = getEnv(env, 'LOCALAPPDATA');
  return [
    win32.join(home, 'System32'),
    home,
    ...(aliases === undefined || aliases === ''
      ? []
      : [win32.join(aliases, 'Microsoft', 'WindowsApps')]),
  ];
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
  const folders = programFolders(env);
  const present: BuiltinApp[] = [];
  for (const app of BUILTIN_APPS) {
    if (app.removable !== true || (await isInOneOf(fs, folders, app.target))) present.push(app);
  }
  return present.map(asInstalledApp);
}

async function isInOneOf(
  fs: Pick<SystemFs, 'exists'>,
  folders: readonly string[],
  program: string,
): Promise<boolean> {
  for (const folder of folders) {
    if (await fs.exists(win32.join(folder, program))) return true;
  }
  return false;
}

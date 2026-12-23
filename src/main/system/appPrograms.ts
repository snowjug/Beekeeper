/**
 * The programs an app name stands for, as Windows names them. A model says "Task Manager", "Command Prompt" or
 * "VS Code"; the list of programs that are never touched, and the rules a user writes, say "taskmgr", "cmd" and
 * "code". Guardian asks this for every app name it is given, so that another wording of the same program cannot get
 * around either of them. It only ever adds names: the wording itself is still checked.
 */
import { BUILTIN_BLOCKED_APPS } from '@shared/guardian/policy';
import { programNameOfFile } from '@shared/hive/tools/windows/program';
import { matchAliases, queryVariants } from './appAliases';
import { builtinApps, isUriTarget } from './builtinApps';

const BLOCKED_WORDS: ReadonlySet<string> = new Set(BUILTIN_BLOCKED_APPS);

/** `System32\\notepad.exe` is "notepad"; a console file (`devmgmt.msc`) runs inside "mmc"; an address is no program. */
function programOf(target: string): string | null {
  if (isUriTarget(target)) return null;
  const base = target.replace(/^.*[\\/]/, '').toLowerCase();
  if (base.endsWith('.msc')) return 'mmc';
  return base.endsWith('.exe') ? base.slice(0, -4) : base;
}

/**
 * What starts a file that is run by the system itself, by the ending of its name: a batch file is run by the command
 * interpreter, whatever program is set for other files (nothing can be set for it). The kinds of file that are opened in
 * a program that the user chose (a script, a console, a document) are not here: that program is asked of Windows.
 */
const INTERPRETERS: Readonly<Record<string, string>> = {
  '.bat': 'cmd',
  '.cmd': 'cmd',
};

/**
 * The program that starts when a shortcut that leads to this target is opened, named as the rules for apps name programs
 * (the file without its folder and ".exe", lower case): what is run is what the shortcut leads to, whatever it is
 * called. A batch file is run by the command interpreter. Null where that depends on what Windows is set to open the
 * file with (a script, a document, a folder, an address, another shortcut): nothing is guessed from what is usual, it is
 * asked of Windows (see `createAppsApi`).
 */
export function programOfShortcutTarget(target: string): string | null {
  const base = target
    .trim()
    .replace(/^.*[\\/]/, '')
    .toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  const ending = base.slice(dot);
  if (ending === '.exe') return programNameOfFile(base);
  return INTERPRETERS[ending] ?? null;
}

/**
 * Programs that start whatever their arguments say: File Explorer opens a program as it opens a folder, `rundll32` runs
 * a function of a library, a script host a script, `msiexec` an installer. A shortcut to one of them starts what is in
 * the arguments of the shortcut, which are not worked out, so what it starts is not told by where it leads. The shells are
 * not here: the list of programs that are never touched holds them as they are (see `hidesWhatItRuns`).
 */
const STARTS_WHAT_IT_IS_TOLD: ReadonlySet<string> = new Set([
  'explorer',
  'rundll32',
  'regsvr32',
  'mshta',
  'wscript',
  'cscript',
  'msiexec',
  'forfiles',
  'pcalua',
  'runas',
  'schtasks',
  'wmic',
  'msbuild',
  'installutil',
  'cmstp',
  'control',
]);

/** Whether a program, named as `programOfShortcutTarget` names it, starts whatever its arguments say. */
export function startsWhatItIsTold(program: string): boolean {
  return STARTS_WHAT_IT_IS_TOLD.has(program);
}

/** The shells of Windows: they run the commands of their arguments, and the scripts that they are given. */
const SHELLS: ReadonlySet<string> = new Set(['cmd', 'powershell', 'pwsh']);

/**
 * The arguments that make a shortcut to PowerShell 7 run nothing: none, or the one of the Start menu shortcut that its
 * installer makes, which only sets the folder that it starts in.
 */
const RUNS_NOTHING = /^(?:-WorkingDirectory\s+~)?$/i;

/**
 * Whether what a shortcut runs is not told by where it leads, so that the shortcut is not taken for the program: a program that starts what it is told; a shell, which runs what its arguments say ("Developer
 * Command Prompt" is not "cmd"); and a file that a shell runs (a batch file), whose words are what is done. A shortcut to PowerShell 7 itself is the exception: Windows has no built-in app for it, and its own shortcut
 * is how it is started (the workspaces take it only when its name says so), unless its arguments make it run something.
 */
export function hidesWhatItRuns(program: string, target: string, args = ''): boolean {
  if (startsWhatItIsTold(program)) return true;
  if (!SHELLS.has(program)) return false;
  return program !== 'pwsh' || !/\.exe$/i.test(target.trim()) || !RUNS_NOTHING.test(args.trim());
}

export function programsOf(app: string): string[] {
  const variants = queryVariants(app);
  const found = new Set<string>();

  for (const { alias } of matchAliases(variants)) {
    for (const process of alias.processes ?? []) found.add(process);
  }

  for (const builtin of builtinApps()) {
    if (!variants.includes(builtin.key)) continue;
    const program = programOf(builtin.target);
    if (program !== null) found.add(program);
  }

  // "Git Bash" and "PowerShell 7 (x64)" are shells whatever else is in the name.
  for (const variant of variants) {
    for (const word of variant.split(' ')) {
      if (BLOCKED_WORDS.has(word)) found.add(word);
    }
  }

  return [...found];
}

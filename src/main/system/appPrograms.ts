/**
 * The programs an app name stands for, as Windows names them. A model says "Task Manager", "Command Prompt" or
 * "VS Code"; the list of programs that are never touched, and the rules a user writes, say "taskmgr", "cmd" and
 * "code". Guardian asks this for every app name it is given, so that another wording of the same program cannot get
 * around either of them. It only ever adds names: the wording itself is still checked.
 */
import { BUILTIN_BLOCKED_APPS } from '@shared/guardian/policy';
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

/** What starts a file that is not a program, by the ending of its name: the program that interprets it. */
const INTERPRETERS: Readonly<Record<string, string>> = {
  '.bat': 'cmd',
  '.cmd': 'cmd',
  '.msc': 'mmc',
  '.vbs': 'wscript',
  '.vbe': 'wscript',
  '.js': 'wscript',
  '.jse': 'wscript',
  '.wsf': 'wscript',
};

/**
 * The program that starts when a shortcut that leads to this target is opened, named as the rules for apps name programs
 * (the file without its folder and ".exe", lower case): what is run is what the shortcut leads to, whatever it is
 * called. A script is run by its interpreter. Null where that depends on Windows (a folder, a document, an address,
 * another shortcut) or is not told: nothing is guessed.
 */
export function programOfShortcutTarget(target: string): string | null {
  const base = target
    .trim()
    .replace(/^.*[\\/]/, '')
    .toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  const ending = base.slice(dot);
  if (ending === '.exe') return base.slice(0, dot);
  return INTERPRETERS[ending] ?? null;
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

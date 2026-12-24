/**
 * Which windows what was copied may be pasted into (TO-18). Pure. A paste into a terminal or a shell runs what it holds, one into a remote desktop or a virtual machine reaches a machine that cannot be looked at,
 * one into a launcher can start programs, and one into a password manager can hand out what was copied: none of these is pasted into. An editor with a terminal of its own inside takes one line at most.
 */
import { isBuiltinBlockedApp, normalizeAppName } from '../../../guardian/policy';

/** Terminals and SSH clients. A classic console window reports the program inside it (`python`, `ssh`), so it is told by its window class as well. */
export const TERMINALS: ReadonlySet<string> = new Set([
  'cmd',
  'conhost',
  'powershell',
  'powershell_ise',
  'pwsh',
  'windowsterminal',
  'wt',
  'wsl',
  'bash',
  'git-bash',
  'mintty',
  'alacritty',
  'wezterm',
  'wezterm-gui',
  'conemu',
  'conemu64',
  'tabby',
  'hyper',
  'fluent-terminal',
  'terminus',
  'putty',
  'kitty',
  'mobaxterm',
  'securecrt',
  'xshell',
  'termius',
]);

/** The window classes of consoles and terminals, in lower case. */
const TERMINAL_CLASSES: ReadonlySet<string> = new Set([
  'consolewindowclass',
  'cascadia_hosting_window_class',
  'virtualconsoleclass',
  'mintty',
  'putty',
  'kitty',
]);

/** Remote desktops, remote help and virtual machines: what is in them is another computer, where the cursor may be in a shell. */
const REMOTE: ReadonlySet<string> = new Set([
  'mstsc',
  'msrdc',
  'msrdcw',
  'vmconnect',
  'vmware',
  'vmware-vmx',
  'vmplayer',
  'virtualbox',
  'virtualboxvm',
  'wfica32',
  'cdviewer',
  'anydesk',
  'teamviewer',
  'rustdesk',
  'parsecd',
  'vncviewer',
  'tvnviewer',
  'remotehelp',
  'quickassist',
]);

/** Where what is typed starts programs: File Explorer and its address bar, the Start menu, search and the launchers. */
const LAUNCHERS: ReadonlySet<string> = new Set([
  'explorer',
  'searchhost',
  'searchapp',
  'searchui',
  'startmenuexperiencehost',
  'shellexperiencehost',
  'powertoys.powerlauncher',
  'flow.launcher',
  'wox',
  'listary',
]);

/** Editors and IDEs that have a terminal of their own inside, where pasted line breaks run what is on each line. */
const WITH_TERMINAL: ReadonlySet<string> = new Set([
  'code',
  'code - insiders',
  'cursor',
  'windsurf',
  'devenv',
  'idea',
  'idea64',
  'pycharm64',
  'webstorm64',
  'clion64',
  'rider64',
  'goland64',
  'phpstorm64',
  'rubymine64',
  'rustrover64',
  'datagrip64',
  'studio64',
  'zed',
  'sublime_text',
]);

/** A browser's address bar offers suggestions for what is typed in it, so a paste there goes to the search service before Enter. */
export const BROWSERS: ReadonlySet<string> = new Set([
  'chrome',
  'msedge',
  'firefox',
  'brave',
  'opera',
  'vivaldi',
  'arc',
  'iexplore',
]);

export type PasteRefusal =
  /** Beekeeper's own window. */
  | 'own'
  /** The program cannot be told, or what kind of window it is cannot. */
  | 'unknown'
  | 'terminal'
  | 'remote'
  | 'launcher'
  /** A password manager or another program that Guardian never touches. */
  | 'protected'
  /** More than one line, into a program that has a terminal inside. */
  | 'multiline';

export interface PasteTarget {
  /** The file name of the program; null when it cannot be told. */
  app: string | null;
  /** The class of the window; null when it cannot be told. */
  windowClass: string | null;
  own: boolean;
}

export const holdsLineBreak = (text: string): boolean => /[\n\r\u2028\u2029]/u.test(text);

/**
 * Why Ctrl+C is not pressed in a window to take what is selected there, or null. In a terminal it stops what runs, and an editor with a terminal inside may have the keys in it; what a paste leaves alone is left
 * alone as well.
 */
export function checkCopyFrom(target: PasteTarget): 'terminal' | 'left-alone' | null {
  const why = checkPasteTarget(target, '');
  if (why === 'terminal') return 'terminal';
  if (why !== null) return 'left-alone';
  return target.app !== null && WITH_TERMINAL.has(normalizeAppName(target.app)) ? 'terminal' : null;
}

/** Why `text` is not to be pasted into the window, or null when it may be. What cannot be told is a refusal. */
export function checkPasteTarget(target: PasteTarget, text: string): PasteRefusal | null {
  if (target.own) return 'own';
  if (target.app === null || target.windowClass === null) return 'unknown';
  const app = normalizeAppName(target.app);
  if (TERMINALS.has(app) || TERMINAL_CLASSES.has(target.windowClass.toLowerCase()))
    return 'terminal';
  if (isBuiltinBlockedApp(app)) return 'protected';
  if (REMOTE.has(app)) return 'remote';
  if (LAUNCHERS.has(app)) return 'launcher';
  if (WITH_TERMINAL.has(app) && holdsLineBreak(text)) return 'multiline';
  return null;
}

export const isBrowser = (app: string): boolean => BROWSERS.has(normalizeAppName(app));

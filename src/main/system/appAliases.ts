import { levenshtein, stripArticles, typoBudget } from '../commands/text';

/**
 * Spoken names for apps, the Start menu names they resolve to and the process image names used for
 * closing. All strings are normalised (see normalizeAppName).
 */
export interface AppAlias {
  /** Name used in messages ("Visual Studio Code"). */
  display: string;
  /** What people say. */
  phrases: readonly string[];
  /** What a recognizer writes for the name ("crow" for Chrome): good for opening or typing, not for closing what was said aloud. */
  mishearings?: readonly string[];
  /** Start menu / built-in app names to look for, most specific first. */
  names: readonly string[];
  /** Process image names (no extension) of the app's windows. */
  processes?: readonly string[];
  /** A folder or a place that a window of Explorer shows: closing it never closes Explorer, which would close every folder. */
  place?: true;
}

export const APP_ALIASES: readonly AppAlias[] = [
  {
    display: 'Visual Studio Code',
    phrases: ['vs code', 'vscode', 'visual studio code', 'code', 'v s code', 'visual code'],
    names: ['visual studio code', 'code'],
    processes: ['code'],
  },
  {
    display: 'File Explorer',
    phrases: ['explorer', 'file explorer', 'files', 'file manager', 'windows explorer', 'my files'],
    names: ['file explorer', 'windows explorer', 'explorer'],
    processes: ['explorer'],
  },
  {
    display: 'Task Manager',
    phrases: ['task manager', 'taskmanager', 'task mgr', 'taskmgr'],
    names: ['task manager'],
    processes: ['taskmgr'],
  },
  {
    display: 'Settings',
    phrases: ['settings', 'windows settings', 'system settings', 'pc settings'],
    names: ['settings'],
    processes: ['systemsettings'],
  },
  {
    display: 'Calculator',
    phrases: ['calculator', 'calc', 'windows calculator'],
    names: ['calculator'],
    processes: ['calculatorapp', 'calculator', 'win32calc', 'calc'],
  },
  {
    display: 'Notepad',
    phrases: ['notepad', 'note pad', 'text editor'],
    names: ['notepad'],
    processes: ['notepad'],
  },
  {
    display: 'Microsoft Edge',
    phrases: ['edge', 'microsoft edge', 'ms edge'],
    names: ['microsoft edge'],
    processes: ['msedge'],
  },
  {
    display: 'Google Chrome',
    phrases: ['chrome', 'google chrome', 'chrome browser'],
    mishearings: ['crome', 'chrom', 'krome', 'crow'],
    names: ['google chrome', 'chrome'],
    processes: ['chrome'],
  },
  {
    display: 'Firefox',
    phrases: ['firefox', 'mozilla firefox', 'fire fox'],
    names: ['firefox', 'mozilla firefox'],
    processes: ['firefox'],
  },
  {
    display: 'Microsoft Teams',
    phrases: ['teams', 'microsoft teams', 'ms teams'],
    mishearings: ['team', 'tims'],
    names: ['microsoft teams', 'teams'],
    processes: ['ms-teams', 'teams'],
  },
  {
    display: 'Outlook',
    phrases: ['outlook', 'microsoft outlook', 'ms outlook'],
    names: ['outlook', 'microsoft outlook', 'outlook new'],
    processes: ['outlook', 'olk'],
  },
  {
    display: 'Spotify',
    phrases: ['spotify', 'spotify music'],
    mishearings: ['spotty fi', 'spot a fi', 'spotifi'],
    names: ['spotify'],
    processes: ['spotify'],
  },
  {
    display: 'Word',
    phrases: ['word', 'ms word', 'microsoft word'],
    names: ['word', 'microsoft word'],
    processes: ['winword'],
  },
  {
    display: 'Excel',
    phrases: ['excel', 'ms excel', 'microsoft excel'],
    names: ['excel', 'microsoft excel'],
    processes: ['excel'],
  },
  {
    display: 'PowerPoint',
    phrases: ['powerpoint', 'power point', 'ms powerpoint', 'microsoft powerpoint', 'ppt'],
    names: ['powerpoint', 'microsoft powerpoint'],
    processes: ['powerpnt'],
  },
  {
    display: 'OneNote',
    phrases: ['onenote', 'one note', 'microsoft onenote'],
    names: ['onenote', 'microsoft onenote', 'onenote for windows 10'],
    processes: ['onenote', 'onenotem'],
  },
  {
    display: 'Windows Terminal',
    phrases: ['terminal', 'windows terminal', 'wt'],
    names: ['windows terminal', 'terminal'],
    processes: ['windowsterminal'],
  },
  {
    display: 'Command Prompt',
    phrases: ['cmd', 'command prompt', 'command line', 'console'],
    names: ['command prompt'],
    processes: ['cmd'],
  },
  {
    display: 'Windows PowerShell',
    phrases: ['powershell', 'power shell', 'windows powershell'],
    names: ['windows powershell', 'powershell'],
    processes: ['powershell', 'pwsh'],
  },
  {
    display: 'Paint',
    phrases: ['paint', 'ms paint', 'mspaint', 'microsoft paint'],
    names: ['paint'],
    processes: ['mspaint'],
  },
  {
    display: 'Snipping Tool',
    phrases: ['snipping tool', 'snip', 'snipping', 'snip and sketch', 'screen snip'],
    names: ['snipping tool'],
    // Snip & Sketch of Windows 10 is ScreenSketch.exe (c-win 135249 F2).
    processes: ['snippingtool', 'screensketch'],
  },
  {
    display: 'Control Panel',
    phrases: ['control panel', 'control'],
    names: ['control panel'],
  },
  {
    display: 'Microsoft Store',
    phrases: ['store', 'microsoft store', 'app store', 'windows store'],
    names: ['microsoft store'],
    processes: ['winstore.app'],
  },
  {
    display: 'Registry Editor',
    phrases: ['regedit', 'registry editor'],
    names: ['registry editor'],
    processes: ['regedit'],
  },
  // Folders and places: no processes, so that "close" never takes them for Explorer.
  {
    display: 'Downloads',
    phrases: ['downloads', 'downloads folder', 'download folder', 'my downloads'],
    names: ['downloads'],
    place: true,
  },
  {
    display: 'Documents',
    phrases: ['documents', 'documents folder', 'docs folder', 'my documents'],
    names: ['documents'],
    place: true,
  },
  {
    display: 'Pictures',
    phrases: ['pictures', 'pictures folder', 'picture folder', 'photos folder', 'my pictures'],
    names: ['pictures'],
    place: true,
  },
  { display: 'Desktop', phrases: ['desktop', 'desktop folder'], names: ['desktop'], place: true },
  { display: 'Music', phrases: ['music', 'music folder'], names: ['music folder'], place: true },
  {
    display: 'Videos',
    phrases: ['videos', 'videos folder', 'video folder'],
    names: ['videos folder'],
    place: true,
  },
  {
    display: 'This PC',
    phrases: ['this pc', 'my pc', 'computer', 'my computer', 'this computer'],
    names: ['this pc'],
    place: true,
  },
  {
    display: 'Recycle Bin',
    phrases: ['recycle bin', 'trash', 'bin'],
    names: ['recycle bin'],
    place: true,
  },
];

/**
 * Lower-cases, strips Latin accents and turns everything that is not a letter, mark or digit into one
 * space. Marks of other scripts (kana voicing, Devanagari vowel signs) belong to their letters and stay.
 */
export function normalizeAppName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\+\+/g, ' plus plus ')
    .replace(/#/g, ' sharp ')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

const GENERIC_SUFFIX = /\s+(?:app|application|program|software|browser|client)$/;

/**
 * Normalises what the user said for matching: "the Calculator app" -> ["calculator app", "calculator"].
 * Variants are ordered from most to least literal.
 */
export function queryVariants(raw: string): string[] {
  const literal = stripArticles(normalizeAppName(raw));
  if (literal.length === 0) return [];
  const bare = literal.replace(GENERIC_SUFFIX, '');
  return bare.length > 0 && bare !== literal ? [literal, bare] : [literal];
}

export interface AliasHit {
  alias: AppAlias;
  /** False when the phrase was recognised through typo tolerance only. */
  exact: boolean;
}

/**
 * Aliases whose spoken phrase equals the variant (or is a typo of it, for phrases of 5+ letters). `mishearings`: also the
 * words that a recognizer writes for a name.
 */
export function matchAliases(variants: readonly string[], mishearings = true): AliasHit[] {
  const hits: AliasHit[] = [];
  for (const alias of APP_ALIASES) {
    let best: AliasHit | null = null;
    const phrases = mishearings ? [...alias.phrases, ...(alias.mishearings ?? [])] : alias.phrases;
    for (const phrase of phrases) {
      for (const variant of variants) {
        if (variant === phrase) {
          best = { alias, exact: true };
        } else if (best === null) {
          const budget = typoBudget(phrase.length);
          if (budget > 0 && levenshtein(variant, phrase, budget) <= budget) {
            best = { alias, exact: false };
          }
        }
      }
    }
    if (best !== null) hits.push(best);
  }
  return hits;
}

/**
 * The programs (names of files, without ".exe") of the app that a word is the name of in this table: "file explorer" and "files" are explorer, "word" is winword. Only the names that the table holds as they are count
 * (a name that is near one of them is no name of an app). None when the word is the name of no app of the table, or of one that has no program in it. This is what the arranging of windows is given to find the windows
 * of an app that a person named by the name that people know it by (`WindowArrangerDeps.knownPrograms`): the hive does not import the adapters.
 */
export function programsOfKnownApp(name: string): string[] {
  const programs = new Set<string>();
  for (const { alias, exact } of matchAliases(queryVariants(name))) {
    if (!exact) continue;
    for (const program of alias.processes ?? []) programs.add(program);
  }
  return [...programs];
}

/** The aliases whose apps show their windows as this program (the name of its file, without ".exe", in lower case). */
export function aliasesRunningAs(program: string): AppAlias[] {
  return APP_ALIASES.filter((alias) => alias.processes?.includes(program) === true);
}

/** What may follow the name of an app in a shortcut of the app itself: a version or the size of its build ("x64"). */
const NAME_QUALIFIERS = /(?: (?:\d+|x64|x86|arm64|bit))+$/;

/**
 * Whether a name is a name of one of these apps itself, and not of something else that starts their programs: one of the
 * names of the table, with no more than a version or a build after it, or a word in brackets that says which build it is
 * ("Word 2016", "PowerShell 7 (x64)", "Outlook (classic)"). "Chrome Remote Desktop" and "Chrome Gmail" are other apps
 * than Chrome.
 */
export function isNameOfApp(
  app: { name: string; key: string },
  aliases: readonly AppAlias[],
): boolean {
  const bare = normalizeAppName(app.name.replace(/\([^()]*\)\s*$/, ''))
    .replace(/^microsoft office /, '')
    .replace(NAME_QUALIFIERS, '');
  return aliases.some((alias) => alias.names.includes(app.key) || alias.names.includes(bare));
}

function titleCase(text: string): string {
  return text
    .split(' ')
    .map((word) => (word.length === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ');
}

/** Friendly app name for messages: "vs code" -> "Visual Studio Code", "foo bar" -> "Foo Bar". */
export function displayNameFor(query: string, mishearings = true): string {
  const variants = queryVariants(query);
  const [hit] = matchAliases(variants, mishearings);
  if (hit !== undefined) return hit.alias.display;
  const [first] = variants;
  return first === undefined ? query.trim() : titleCase(first);
}

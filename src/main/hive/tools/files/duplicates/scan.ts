/**
 * The files of one folder of the user that a search for copies may look at: the plain files of it and of its folders, each once. Left where they are, and not looked at for copies: what is
 * out of sight or a system's, a link or a junction (never followed), what is not all on this PC, a file with a second name, one that changed a moment ago or is being downloaded, an empty
 * file, a shortcut, a name that Windows would take for another (the shell drops a dot or a space at the end of a name, so that another file would be removed), a protected place, and the
 * folders whose files are used where they lie: a program or a project, saved games, saved web pages and the modules of PowerShell.
 */
import { win32 } from 'node:path';
import { kindOfFileName, type FileKindName } from '@shared/hive/tools/fileKinds';
import { folderStays, protectedFolder, samePath, type Places } from '../changes/guard';
import { nameProblem, pathFits } from '../changes/names';
import { whyLeft } from '../changes/organize';
import type { FileOpsPort } from '../changes/ports';
import type { FileFacts, SkipReason } from '../changes/types';
import type { DuplicateCandidate } from './group';

export const MAX_LOOKED = 20_000;
export const MAX_DEPTH = 8;

export type LeftAlone =
  | 'hidden'
  | 'link'
  | 'downloading'
  | 'placeholder'
  | 'linked'
  | 'recent'
  | 'name'
  | 'unreadable'
  | 'empty'
  | 'shortcut'
  | 'program'
  | 'protected'
  | 'deep';

export interface Scan {
  files: DuplicateCandidate[];
  /** What was left out, and how many of each: files and folders alike. */
  left: Partial<Record<LeftAlone, number>>;
  /** Whether every folder was looked through: not when there were too many names, or the time ran out. */
  complete: boolean;
}

export interface ScanEnv {
  ops: FileOpsPort;
  places: Places;
  now: number;
  maxLooked?: number;
  maxDepth?: number;
  /** Whether the time of the search is up. */
  expired?: () => boolean;
}

/** A folder that has one of these is a program's or a project's: its files are used where they are. */
const PROJECT_MARKS: ReadonlySet<string> = new Set([
  '.git',
  '.svn',
  '.hg',
  'package.json',
  'cargo.toml',
  'pyproject.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'cmakelists.txt',
  'makefile',
]);
const PROJECT_FILES = /\.(?:sln|csproj|vbproj|vcxproj)$/;
const LIBRARIES = /\.(?:dll|psd1|psm1)$/;
const EXECUTABLE = /\.exe$/;
const INSTALLER = /\.(?:exe|msi|msix|appx)$/;
/** The folders that sorting makes, which hold what was downloaded, installers among it: "Installers" and a month. */
const SORTED_INTO = /^(?:installers|\d{4}-\d{2})$/i;
/** Folders that are left for their name: what programs and games keep, and what PowerShell loads. */
const USED_IN_PLACE: ReadonlySet<string> = new Set([
  'node_modules',
  'venv',
  'site-packages',
  '__pycache__',
  'my games',
  'saved games',
  'powershell',
  'windowspowershell',
]);
const SHORTCUT = /\.(?:lnk|url)$/i;
/** What Windows puts into folders for itself. */
const SYSTEM_FILES: ReadonlySet<string> = new Set(['desktop.ini', 'thumbs.db']);

const LEFT: Partial<Record<SkipReason, LeftAlone>> = {
  link: 'link',
  hidden: 'hidden',
  downloading: 'downloading',
  placeholder: 'placeholder',
  linked: 'linked',
  recent: 'recent',
  name: 'name',
  unreadable: 'unreadable',
};

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Whether a folder is a program's or a project's, by the names in it (in lower case): it has a mark of a project, a project file or a library, or a program (`.exe`) next to other things,
 * which a program that needs no library has too. A folder of installers only is neither. A folder that sorting makes holds whatever was downloaded, so a lone library or program is a download
 * there; but a folder with its name may be the user's own, so a project there is a project still, and so is a program beside its libraries.
 */
const usedInPlace = (names: ReadonlySet<string>, folder: string): boolean => {
  const list = [...names];
  if (list.some((name) => PROJECT_MARKS.has(name) || PROJECT_FILES.test(name))) return true;
  const program = list.some((name) => EXECUTABLE.test(name));
  const library = list.some((name) => LIBRARIES.test(name));
  if (SORTED_INTO.test(folder)) return program && library;
  return library || (program && list.some((name) => !INSTALLER.test(name)));
};

/** Whether a folder holds the pictures and scripts of a web page that was saved next to it ("page_files" by "page.htm"). */
function savedPage(name: string, siblings: ReadonlySet<string>): boolean {
  const stem = /^(.+)[_.-]files$/i.exec(name)?.[1]?.toLowerCase();
  return stem !== undefined && (siblings.has(`${stem}.htm`) || siblings.has(`${stem}.html`));
}

export async function scanForCopies(
  env: ScanEnv,
  root: string,
  rootReal: string,
  kinds: readonly FileKindName[],
  signal: AbortSignal,
): Promise<Scan | 'stopped' | 'unreadable'> {
  const maxLooked = env.maxLooked ?? MAX_LOOKED;
  const maxDepth = env.maxDepth ?? MAX_DEPTH;
  const left: Scan['left'] = {};
  const count = (why: LeftAlone): void => {
    left[why] = (left[why] ?? 0) + 1;
  };
  const files: DuplicateCandidate[] = [];
  const seen = new Set<string>();
  let looked = 0;
  let complete = true;

  /** Why the files of a folder are not looked at, or null when they are. */
  const folderLeft = async (
    name: string,
    path: string,
    facts: FileFacts,
    siblings: ReadonlySet<string>,
    depth: number,
  ): Promise<LeftAlone | null> => {
    if (facts.hidden || name.startsWith('.')) return 'hidden';
    // A folder that is only in the cloud: listing it fetches it.
    if (facts.placeholder) return 'placeholder';
    if (nameProblem(name) !== null || !pathFits(path)) return 'name';
    if (USED_IN_PLACE.has(name.toLowerCase()) || savedPage(name, siblings)) return 'program';
    if (depth >= maxDepth) return 'deep';
    return (await protectedFolder(env.ops, env.places, root, rootReal, path)) ? 'protected' : null;
  };

  /** Whether the way from the searched folder to this one is still plain folders: a folder replaced by a link since it was seen is not listed, and nothing in it is looked at. */
  const stillPlain = async (folder: string): Promise<boolean> => {
    const real = await env.ops.realpath(root);
    if (real === null || !samePath(real, rootReal)) return false;
    let path = root;
    for (const part of win32.relative(root, folder).split('\\')) {
      if (part === '') continue;
      path = win32.join(path, part);
      if ((await env.ops.facts(path))?.kind !== 'folder') return false;
    }
    return true;
  };

  /**
   * Whether a folder between the searched one and this one is not a plain folder any more (a link put in its place, or gone), or was hidden or given up to the cloud, since this one was
   * found: nothing under it is listed then. It is the last look before the listing, so it checks all of it.
   */
  const unseenAbove = async (folder: string): Promise<LeftAlone | null> => {
    // The folder that was asked for, where it really is (it may be reached through a link): hidden or not it is looked in, but never fetched.
    if ((await env.ops.facts(rootReal))?.placeholder === true) return 'placeholder';
    let path = root;
    for (const part of win32.relative(root, win32.dirname(folder)).split('\\')) {
      if (part === '') continue;
      path = win32.join(path, part);
      const facts = await env.ops.facts(path);
      if (facts === null) return 'unreadable';
      if (facts.kind !== 'folder') return 'link';
      if (facts.placeholder) return 'placeholder';
      if (facts.hidden) return 'hidden';
    }
    return null;
  };

  // The folders are looked through level by level: a folder that is found goes to the end of the line.
  const folders = [{ path: root, depth: 0 }];
  for (const { path, depth } of folders) {
    if (signal.aborted) return 'stopped';
    if (looked >= maxLooked || env.expired?.() === true) {
      complete = false;
      break;
    }
    // The folder is looked at again as it is now: one that was replaced by a link since it was found would be listed where the link leads.
    if (!(await folderStays(env.ops, env.places, root, rootReal, path))) {
      if (depth === 0) return 'unreadable';
      count('link');
      complete = false;
      continue;
    }
    // Looked at as it is now, right before it is listed: a folder that is only in the cloud is not listed, since that fetches it, nor one that was hidden since it was found. The folder that
    // was asked for is listed hidden or not, but not fetched either.
    const here = await env.ops.facts(path);
    if (here?.placeholder === true) {
      count('placeholder');
      continue;
    }
    let listed = path;
    if (depth > 0) {
      // One that is no plain folder any more (a link put in its place since it was checked) is not listed: that would list where it leads.
      if (here?.kind !== 'folder') {
        count(here === null ? 'unreadable' : 'link');
        complete = false;
        continue;
      }
      const unseen = here.hidden ? 'hidden' : await unseenAbove(path);
      if (unseen !== null) {
        count(unseen);
        if (unseen === 'link' || unseen === 'unreadable') complete = false;
        continue;
      }
    } else if (here?.kind !== 'folder') {
      // The folder that was asked for may be a link (a folder of the user that was moved). What is listed then is the folder that it was checked to lead to, never through the link, which
      // may have been turned since; and only while it still leads there.
      const real = here === null ? null : await env.ops.realpath(path);
      if (real === null || !samePath(real, rootReal)) return 'unreadable';
      listed = rootReal;
      // The folder that is listed is looked at as the one that was asked for is: hidden or not it is listed, but not when it is only in the cloud, nor when it is a link itself by now.
      const there = await env.ops.facts(listed);
      if (there?.kind === 'other') return 'unreadable';
      if (there?.placeholder === true) {
        count('placeholder');
        continue;
      }
    }
    const names = await env.ops.names(listed);
    if (names === null) {
      if (depth === 0) return 'unreadable';
      count('unreadable');
      continue;
    }
    const siblings = new Set(names.map((name) => name.toLowerCase()));
    // The folder of the user's own choosing is looked at whatever is in it.
    if (depth > 0 && usedInPlace(siblings, win32.basename(path))) {
      count('program');
      continue;
    }
    for (const name of [...names].sort(byName)) {
      if (signal.aborted) return 'stopped';
      if (looked >= maxLooked || env.expired?.() === true) {
        complete = false;
        break;
      }
      looked += 1;
      if (!(await stillPlain(path))) {
        count('link');
        complete = false;
        break;
      }
      const child = win32.join(path, name);
      const facts = await env.ops.facts(child);
      if (facts?.kind === 'folder') {
        const why = await folderLeft(name, child, facts, siblings, depth);
        if (why === null) folders.push({ path: child, depth: depth + 1 });
        else count(why);
        if (why === 'deep') complete = false;
        continue;
      }
      const why = whyLeft(name, facts, env.now);
      if (why !== null || facts === null) {
        count((why === null ? undefined : LEFT[why]) ?? 'unreadable');
      } else if (!pathFits(child)) {
        count('name');
      } else if (SHORTCUT.test(name) || SYSTEM_FILES.has(name.toLowerCase())) {
        count('shortcut');
      } else if (facts.sizeBytes === 0) {
        count('empty');
      } else {
        const kind = kindOfFileName(name);
        const asked = kinds.length === 0 || (kind !== null && kinds.includes(kind));
        // A file that was found a second time (by another path) is the same file, and is counted once.
        if (asked && !seen.has(facts.id)) {
          seen.add(facts.id);
          files.push({
            path: child,
            was: { id: facts.id, sizeBytes: facts.sizeBytes, modifiedAt: facts.modifiedAt },
          });
        }
      }
    }
  }
  return { files, left, complete };
}

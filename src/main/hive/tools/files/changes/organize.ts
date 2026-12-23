/**
 * Sorting the files of a folder into folders of it: which folder each file goes to, and which files are left where they are. Pure: it is given what the disk said and
 * answers with a plan's pieces; the engine does the asking and the moving. Only the files that are directly in the folder are sorted (what is in a folder in it was put there on
 * purpose), and nothing leaves the folder.
 */
import type { DownloadRule } from '@shared/hive/tools/downloadRules';
import {
  extensionOfFileName,
  kindOfFileName,
  type FileKindName,
} from '@shared/hive/tools/fileKinds';
import { foldName } from '@shared/hive/tools/fileQuery';
import { isTemporaryName, nameProblem } from './names';
import type { FileFacts, PlanSkip, SkipReason } from './types';

export const STRATEGIES = ['kind', 'month', 'kind-and-month', 'rules'] as const;
export type Strategy = (typeof STRATEGIES)[number];

/** How each way of sorting is said to the user. */
export const STRATEGY_WORDS: Readonly<Record<Strategy, string>> = {
  kind: 'by kind of file',
  month: 'by month',
  'kind-and-month': 'by kind of file and month',
  rules: 'by your rules, then by kind of file',
};

/** A file that changed this recently may still be being written. */
export const RECENT_MS = 60 * 1000;

const KIND_FOLDERS: Readonly<Record<FileKindName, string>> = {
  document: 'Documents',
  spreadsheet: 'Spreadsheets',
  presentation: 'Presentations',
  image: 'Images',
  video: 'Videos',
  audio: 'Audio',
  archive: 'Archives',
  installer: 'Installers',
};
export const OTHER_FOLDER = 'Other';

/** A folder of the engine is never given the name of the folder that is being sorted (that would put `Documents` in `Documents`). */
function apartFromRoot(folder: string, rootName: string): string {
  return folder.toLowerCase() === rootName.toLowerCase() ? `${folder} (sorted)` : folder;
}

/** The folder for a kind of file, by name: the folder that is being sorted is never given a folder of its own name (that would put `Documents` in `Documents`). */
export function kindFolder(name: string, rootName: string): string {
  const kind = kindOfFileName(name);
  return apartFromRoot(kind === null ? OTHER_FOLDER : KIND_FOLDERS[kind], rootName);
}

/**
 * The folder that the first of the rules of the user that the file fits sends it to, or null when it fits none. A rule that names extensions wants the file to end with one of them, a
 * rule that names words wants one of them in the name, and a rule that names both wants both; the case of letters and an accent on a Latin letter make no difference. A rule that
 * says nothing of the files fits none (it would fit every one).
 */
export function ruleFolder(name: string, rules: readonly DownloadRule[]): string | null {
  const extension = extensionOfFileName(name)?.slice(1) ?? null;
  const folded = foldName(name);
  for (const rule of rules) {
    if (rule.extensions.length === 0 && rule.nameContains.length === 0) continue;
    const kindFits =
      rule.extensions.length === 0 || (extension !== null && rule.extensions.includes(extension));
    const nameFits =
      rule.nameContains.length === 0 ||
      rule.nameContains.some((word) => folded.includes(foldName(word)));
    if (kindFits && nameFits) return rule.folder;
  }
  return null;
}

/** `2026-11`, in the time zone of the PC: sorts as the months do, and says the same in every language. */
export function monthFolder(modifiedAt: number): string {
  const date = new Date(modifiedAt);
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/** The folders, from the folder that is sorted inwards, that a file goes into. */
export function bucketOf(
  strategy: Strategy,
  name: string,
  modifiedAt: number,
  rootName: string,
  rules: readonly DownloadRule[] = [],
): string[] {
  switch (strategy) {
    case 'kind':
      return [kindFolder(name, rootName)];
    case 'month':
      return [monthFolder(modifiedAt)];
    case 'kind-and-month':
      return [kindFolder(name, rootName), monthFolder(modifiedAt)];
    case 'rules': {
      const ruled = ruleFolder(name, rules);
      return [ruled === null ? kindFolder(name, rootName) : apartFromRoot(ruled, rootName)];
    }
  }
}

/** Why a thing in the folder is left where it is, or null when it is to be sorted. */
export function whyLeft(name: string, facts: FileFacts | null, now: number): SkipReason | null {
  if (facts === null) return 'unreadable';
  if (facts.kind === 'folder') return 'folder';
  if (facts.kind === 'other') return 'link';
  if (name.startsWith('.') || name.startsWith('~$') || facts.hidden) return 'hidden';
  if (isTemporaryName(name)) return 'downloading';
  if (facts.placeholder) return 'placeholder';
  if (facts.links > 1) return 'linked';
  if (now - facts.modifiedAt < RECENT_MS) return 'recent';
  if (nameProblem(name) !== null) return 'name';
  return null;
}

/** The most that a plan lists of what it leaves: the counts say the rest. */
export const MAX_SKIPS = 40;

/** The pieces of a plan that the left-out things come to: the first few by name, and how many of each reason. */
export function tallySkips(skips: readonly PlanSkip[]): {
  skipped: PlanSkip[];
  skippedCount: Partial<Record<SkipReason, number>>;
} {
  const skippedCount: Partial<Record<SkipReason, number>> = {};
  for (const skip of skips) skippedCount[skip.why] = (skippedCount[skip.why] ?? 0) + 1;
  return { skipped: skips.slice(0, MAX_SKIPS), skippedCount };
}

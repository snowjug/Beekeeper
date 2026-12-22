/**
 * What Beekeeper counts of how the user's apps and folders are used (ME-05): which app was opened how many times, which app was chosen when it asked "which one did you mean?",
 * and which folders of the user's documents hold the files that were opened. Local counters, kept in the learned document (see `learned.ts`), only while "Learn from how I use
 * Beekeeper" is on and never in a private session; listed in Settings > Memory, where each can be forgotten.
 *
 * What a counter holds is a name that a program, a shortcut or a folder chose, so it is text that is not to be trusted: it is made as it is shown (`asShown`), on one line, with
 * nothing hidden, no more than a bound, and nothing that `holdsSecret` flags; a name that is not that is not counted at all (a name is never cut: a cut name is another name). A folder
 * is kept RELATIVE to one of the four places that Beekeeper looks for the user's documents (never an absolute path, never the name of the user's profile), and is never opened again
 * from what is kept. Counters saturate and the lists are bounded, so that nothing grows without end.
 */
import { z } from 'zod';
import { holdsSecret } from '../../guardian/secret';
import { asShown } from '../../guardian/text';
import { stampOf, stampSchema } from './stamps';

export const USAGE_LIMITS = {
  /** How many apps are counted: when there are more, the least used, and the least recent of those, goes. */
  apps: 150,
  /** How many (words said, app chosen) pairs are counted. */
  choices: 60,
  /** How many folders are counted. */
  folders: 100,
  /** The most that a counter holds: it does not go past it. */
  count: 1_000_000,
  /** The longest name of an app, or of a folder, in characters. */
  name: 80,
  /** The longest name of one folder on a path, in characters. */
  part: 60,
  /** The most folders on the path of a counted folder, below its place: a deeper one is counted as its ancestor. */
  depth: 6,
  /** The longest words that a user said when they chose an app. */
  query: 30,
  /** How many of each a window shows at first (it can show all of them). */
  shown: 30,
} as const;

export const APP_KINDS = ['shortcut', 'uwp', 'builtin'] as const;
export type AppKind = (typeof APP_KINDS)[number];

/** The places that Beekeeper looks for the user's documents, which a folder is kept below. */
export const FOLDER_ROOTS = ['documents', 'desktop', 'downloads', 'pictures'] as const;
export type FolderRoot = (typeof FOLDER_ROOTS)[number];

/** What a place is called in words. */
export const ROOT_WORDS: Readonly<Record<FolderRoot, string>> = {
  documents: 'Documents',
  desktop: 'Desktop',
  downloads: 'Downloads',
  pictures: 'Pictures',
};

const CONTROL = /[\p{Cc}\u2028\u2029]/u;

/**
 * A name as it may be kept: as a person reads it, on one line, nothing hidden, not empty, no more than `max` characters, and nothing that names or looks like a secret; or null. A name that is
 * too long is refused and not cut, for what is left of a cut name is another name, and a cut that happens to leave an innocent name hides what was cut off from the test for a secret.
 */
export function cleanName(raw: string, max: number): string | null {
  const shown = asShown(raw).replace(/\s+/g, ' ').trim();
  if (shown === '' || CONTROL.test(shown)) return null;
  if (Array.from(shown).length > max) return null;
  if (holdsSecret(shown)) return null;
  return shown;
}

const name = (max: number) =>
  z
    .string()
    .refine((value) => cleanName(value, max) === value, { message: 'Not a name that may be kept' });
const part = (max: number) =>
  z.string().refine((value) => cleanPart(value, max) === value, {
    message: 'Not a name of a folder that may be kept',
  });
const at = stampSchema;
const count = z.number().int().min(1).max(USAGE_LIMITS.count);

/**
 * A name of one folder on a path as it may be kept: as Windows has it, and nothing of it changed. Its spaces are its own (two folders of one folder may differ by them: `Acme  Ltd` and `Acme Ltd`),
 * so they are not made one, and a name that making it as it is shown would change (hidden or look-alike characters) is refused and not mended, as one with a control character or a blank at
 * either end is, or one that is too long or looks like a secret.
 */
export function cleanPart(raw: string, max: number): string | null {
  if (raw === '' || raw !== raw.trim() || CONTROL.test(raw)) return null;
  if (asShown(raw) !== raw || Array.from(raw).length > max || holdsSecret(raw)) return null;
  return raw;
}

/** What the user said when they chose an app from a few that were offered: lower case, letters, digits, blanks and a few signs, and short. */
const QUERY = /^[a-z0-9][a-z0-9 +.#-]*$/;
export function cleanQuery(raw: string): string | null {
  const name = cleanName(raw.toLowerCase(), USAGE_LIMITS.query);
  return name !== null && QUERY.test(name) ? name : null;
}
const query = z
  .string()
  .refine((value) => cleanQuery(value) === value, { message: 'Not words that may be kept' });

/** An app that was opened: its key (the name that the apps are matched by), the name that is shown, what kind of app it is, how often and when. */
export const AppUseSchema = z
  .object({
    key: name(USAGE_LIMITS.name),
    name: name(USAGE_LIMITS.name),
    kind: z.enum(APP_KINDS),
    count,
    first: at,
    last: at,
  })
  .strict();
export type AppUse = z.infer<typeof AppUseSchema>;

/** An app that the user chose when Beekeeper asked which one they meant, and the words that they had said. */
export const ChoiceSchema = z
  .object({ query, key: name(USAGE_LIMITS.name), kind: z.enum(APP_KINDS), count, last: at })
  .strict();
export type Choice = z.infer<typeof ChoiceSchema>;

/** A folder of the user's documents that holds files that were opened or shown: where it is below its place, how often and when. */
export const FolderUseSchema = z
  .object({
    root: z.enum(FOLDER_ROOTS),
    parts: z.array(part(USAGE_LIMITS.part)).min(1).max(USAGE_LIMITS.depth),
    count,
    last: at,
  })
  .strict();
export type FolderUse = z.infer<typeof FolderUseSchema>;

export const appIdOf = (app: { kind: string; key: string }): string => `${app.kind}:${app.key}`;
export const choiceIdOf = (choice: Pick<Choice, 'query' | 'kind' | 'key'>): string =>
  `${choice.kind}:${choice.key}\u0000${choice.query}`;
/** A folder is the same folder whatever the case of its names is: Windows says so. The name that is shown is the one that was used last. */
const folderKey = (root: string, parts: readonly string[]): string =>
  `${root}\u0000${parts.map((part) => part.toLowerCase()).join('\u0000')}`;
export const folderIdOf = (folder: Pick<FolderUse, 'root' | 'parts'>): string =>
  folderKey(folder.root, folder.parts);

/** What the counters are: the part of the learned document that this file works on. */
export interface UsageParts {
  apps: AppUse[];
  choices: Choice[];
  folders: FolderUse[];
}

export function noUsage(): UsageParts {
  return { apps: [], choices: [], folders: [] };
}

export function hasUsage(parts: UsageParts): boolean {
  return parts.apps.length + parts.choices.length + parts.folders.length > 0;
}

/** Whether no two entries of a list are the same one. */
export function allDifferent<T>(list: readonly T[], idOf: (item: T) => string): boolean {
  return new Set(list.map(idOf)).size === list.length;
}

/** The list with the entry that `id` names put first (a use is the most recent), counted once more, or added; the least used goes when it is full. */
function counted<T extends { count: number; last: number }>(
  list: readonly T[],
  max: number,
  id: string,
  idOf: (item: T) => string,
  made: (earlier: T | undefined) => T,
): T[] {
  const earlier = list.find((item) => idOf(item) === id);
  const rest = list.filter((item) => idOf(item) !== id);
  const kept = [made(earlier), ...rest];
  if (kept.length <= max) return kept;
  // Full: the one that was used least goes, and of those the one that was used longest ago. The one that was just used is never it.
  const [fresh, ...others] = kept;
  if (fresh === undefined) return kept;
  const order = others
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.count - b.item.count || a.item.last - b.item.last || b.index - a.index);
  const gone = order[0]?.index;
  return [fresh, ...others.filter((_item, index) => index !== gone)];
}

const bump = (earlier: number | undefined): number =>
  Math.min(USAGE_LIMITS.count, (earlier ?? 0) + 1);

/** The counters with this app opened once more, or null when its name is not one that may be kept. */
export function withAppOpened(
  parts: UsageParts,
  app: { key: string; name: string; kind: string },
  now: number,
): UsageParts | null {
  const key = cleanName(app.key, USAGE_LIMITS.name);
  const shown = cleanName(app.name, USAGE_LIMITS.name);
  const kind = APP_KINDS.find((one) => one === app.kind);
  if (key === null || shown === null || kind === undefined || !Number.isFinite(now)) return null;
  const when = stampOf(now);
  const id = appIdOf({ kind, key });
  const apps = counted(parts.apps, USAGE_LIMITS.apps, id, appIdOf, (earlier) => ({
    key,
    name: shown,
    kind,
    count: bump(earlier?.count),
    first: earlier?.first ?? when,
    // A clock that went back does not make an app older than it was.
    last: Math.max(earlier?.last ?? 0, when),
  }));
  // The words that an app was picked for are listed with the app: when the least used app goes, so do they.
  const kept = new Set(apps.map(appIdOf));
  return { ...parts, apps, choices: parts.choices.filter((choice) => kept.has(appIdOf(choice))) };
}

/**
 * Whether every word of some words begins a word of the name of an app. The words that are kept with an app are words of its name, which is public text, and never a word of the request
 * that the name does not have ("open visual studio code therapy" keeps nothing): so that what a request happened to say besides the name of an app is not kept.
 */
export function wordsOfName(words: string, name: string): boolean {
  const named = name.toLowerCase().split(/\s+/);
  const said = inKeyWords(words)
    .split(' ')
    .filter((word) => word !== '');
  return said.length > 0 && said.every((word) => named.some((part) => part.startsWith(word)));
}

/** The words as the key of an app is made of the name of the app (the apps are indexed so): "notepad++" is "notepad plus plus", "c#" is "c sharp", and any other sign between words is a blank ("node.js" is "node js"). */
function inKeyWords(words: string): string {
  return words
    .toLowerCase()
    .replace(/\+\+/g, ' plus plus ')
    .replace(/#/g, ' sharp ')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * The counters with this choice made once more, or null when the words or the app are not ones that may be kept, or the words are not words of the name of the app. When the user answered a question,
 * the apps that it offered (`offered`, their keys) count too: the words that were said are public words if they are words of the name of any app that was offered with the one that was picked, and the
 * answer is counted for the words with the app that was picked, so that the answers for an app whose own name has not the words (the user said "code" and picked "Visual Studio" of "Visual Studio Code"
 * and "Visual Studio") are in the total that the evidence is told of.
 */
export function withChoice(
  parts: UsageParts,
  said: string,
  app: { key: string; kind: string },
  now: number,
  offered: readonly string[] = [],
): UsageParts | null {
  const words = cleanQuery(said);
  const key = cleanName(app.key, USAGE_LIMITS.name);
  const kind = APP_KINDS.find((one) => one === app.kind);
  if (words === null || key === null || kind === undefined || !Number.isFinite(now)) return null;
  if (!wordsOfName(words, key) && !offered.some((one) => wordsOfName(words, one))) return null;
  const id = choiceIdOf({ query: words, kind, key });
  return {
    ...parts,
    choices: counted(parts.choices, USAGE_LIMITS.choices, id, choiceIdOf, (earlier) => ({
      query: words,
      key,
      kind,
      count: bump(earlier?.count),
      last: Math.max(earlier?.last ?? 0, stampOf(now)),
    })),
  };
}

/** The counters with a folder used once more, or null when it is not one that may be kept. A path deeper than the bound is counted as the folder at the bound. */
export function withFolderUsed(
  parts: UsageParts,
  folder: { root: string; parts: readonly string[] },
  now: number,
): UsageParts | null {
  const root = FOLDER_ROOTS.find((one) => one === folder.root);
  if (root === undefined || folder.parts.length === 0 || !Number.isFinite(now)) return null;
  const names: string[] = [];
  for (const part of folder.parts.slice(0, USAGE_LIMITS.depth)) {
    const clean = cleanPart(part, USAGE_LIMITS.part);
    if (clean === null) return null;
    names.push(clean);
  }
  const id = folderIdOf({ root, parts: names });
  return {
    ...parts,
    folders: counted(parts.folders, USAGE_LIMITS.folders, id, folderIdOf, (earlier) => ({
      root,
      parts: names,
      count: bump(earlier?.count),
      last: Math.max(earlier?.last ?? 0, stampOf(now)),
    })),
  };
}

/** The counters without this app, and without the choices that named it; null when it was not counted. */
export function withoutApp(
  parts: UsageParts,
  app: { key: string; kind: string },
): UsageParts | null {
  const apps = parts.apps.filter((one) => !(one.key === app.key && one.kind === app.kind));
  const choices = parts.choices.filter((one) => !(one.key === app.key && one.kind === app.kind));
  if (apps.length === parts.apps.length && choices.length === parts.choices.length) return null;
  return { ...parts, apps, choices };
}

/** The counters without this folder; null when it was not counted. */
export function withoutFolder(
  parts: UsageParts,
  folder: { root: string; parts: readonly string[] },
): UsageParts | null {
  const id = folderKey(folder.root, folder.parts);
  const folders = parts.folders.filter((one) => folderIdOf(one) !== id);
  return folders.length === parts.folders.length ? null : { ...parts, folders };
}

/** What a window is shown of the counters: all of them, the most used first. A window shows `USAGE_LIMITS.shown` of each at first, and every one of them can be forgotten. */
export interface UsageView {
  apps: AppUse[];
  /** The words that the shown apps were picked for, when Beekeeper asked which one was meant. */
  choices: Choice[];
  folders: FolderUse[];
  /** How many apps and folders are counted. */
  appTotal: number;
  folderTotal: number;
}

export function usageViewOf(parts: UsageParts): UsageView {
  // All that is counted is given, the most used first: what a window shows at first is its own choice (`USAGE_LIMITS.shown`), and every counter can be forgotten.
  const most = <T extends { count: number; last: number }>(list: readonly T[]): T[] =>
    [...list].sort((a, b) => b.count - a.count || b.last - a.last);
  const apps = most(parts.apps);
  const shown = new Set(apps.map(appIdOf));
  return {
    apps,
    choices: parts.choices
      .filter((choice) => shown.has(appIdOf(choice)))
      .sort((a, b) => b.count - a.count || b.last - a.last),
    folders: most(parts.folders),
    appTotal: parts.apps.length,
    folderTotal: parts.folders.length,
  };
}

/** How often an app was opened, by its kind and key: what the choices of a question are put in order by. */
export function usesOf(parts: Pick<UsageParts, 'apps'>): ReadonlyMap<string, number> {
  return new Map(parts.apps.map((app) => [appIdOf(app), app.count]));
}

/**
 * The rules that the user writes for sorting their Downloads folder: a folder, and which files go to it (by their extension, by a word that the name holds, or both). They are
 * checked once here, where they are stored and where they are typed, and the engine that sorts files checks the name of every folder again when it makes the path: a rule can only
 * name a folder inside the folder that is sorted, never a path.
 */
import { z } from 'zod';
import { singleLine } from '../../guardian/text';
import { nameProblem, type NameProblem } from './fileNames';

export const MAX_DOWNLOAD_RULES = 20;
export const MAX_RULE_EXTENSIONS = 10;
export const MAX_RULE_WORDS = 5;
export const MAX_RULE_FOLDER_CHARS = 60;
export const MAX_RULE_WORD_CHARS = 40;

/** What the group of Settings > Tools that holds the rules is called: the page and the words that send the user to it use this one name. */
export const RULES_GROUP_TITLE = 'Rules for Downloads';

const EXTENSION = /^[a-z0-9]{1,10}$/;
// A control character is no part of a name: nothing that is typed in a line holds one, and a file system does not take it.
const hasControl = (text: string): boolean =>
  [...text].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f;
  });

const NAME_PROBLEMS: Readonly<Record<NameProblem, string>> = {
  empty: 'Give the folder a name.',
  'too-long': `A folder name can have ${String(MAX_RULE_FOLDER_CHARS)} characters at most.`,
  'illegal-character': 'A folder name cannot have any of these: \\ / : * ? " < > |',
  'ends-with-dot-or-space': 'A folder name cannot end with a dot or a space.',
  reserved: 'Windows keeps that name for itself. Choose another.',
};

/**
 * A folder name as a card shows it: what cannot be seen is left out, and every blank is one plain space. A rule names its folder only in that form, or
 * the preview of a sorting would show another name than the one of the folder that is made.
 */
const asShown = (name: string): string => singleLine(name, name.length);

/** Why a name cannot be the name of the folder of a rule, in words for the person who typed it, or null when it can. */
export function folderProblem(name: string): string | null {
  const problem = nameProblem(name);
  if (problem !== null) return NAME_PROBLEMS[problem];
  if (name.length > MAX_RULE_FOLDER_CHARS) return NAME_PROBLEMS['too-long'];
  if (asShown(name) !== name) {
    return 'A folder name can hold only what shows on the screen: no hidden characters (some emoji carry one), no special spaces and no two spaces in a row.';
  }
  // A folder that begins with a dot is one that nobody sees in a list of what was sorted.
  return name.startsWith('.') ? 'A folder name cannot start with a dot.' : null;
}

/**
 * The rules of a settings file before they are checked: a folder that was saved in another form than it is shown in gets the shown one (which every card
 * named), and its rule is left out when that is no name. Everything else is left to the schema.
 */
export function recoverDownloadRules(rules: unknown): unknown {
  if (!Array.isArray(rules)) return rules;
  return rules.flatMap((rule: unknown) => {
    const folder = typeof rule === 'object' && rule !== null && 'folder' in rule && rule.folder;
    if (typeof folder !== 'string' || asShown(folder) === folder.trim()) return [rule];
    const shown = asShown(folder);
    return folderProblem(shown) === null ? [{ ...(rule as object), folder: shown }] : [];
  });
}

const folder = z
  .string()
  .trim()
  .refine((name) => folderProblem(name) === null, { message: 'not a name for a folder' });

const extension = z.string().trim().toLowerCase().regex(EXTENSION);

const word = z
  .string()
  .trim()
  .min(1)
  .max(MAX_RULE_WORD_CHARS)
  .refine((text) => !hasControl(text), { message: 'a word has no control character' });

const unique = (items: readonly string[]): boolean =>
  new Set(items.map((item) => item.toLowerCase())).size === items.length;

export const DownloadRuleSchema = z
  .object({
    /** The folder, in the folder that is sorted, that the files go to: one name. */
    folder,
    /** The extensions, without the dot and in lower case: `pdf`, `docx`. Empty: any extension. */
    extensions: z
      .array(extension)
      .max(MAX_RULE_EXTENSIONS)
      .refine(unique, { message: 'an extension twice' })
      .default([]),
    /** Words of which one is in the name of the file, whatever the case of its letters. Empty: any name. */
    nameContains: z
      .array(word)
      .max(MAX_RULE_WORDS)
      .refine(unique, { message: 'a word twice' })
      .default([]),
  })
  .refine((rule) => rule.extensions.length > 0 || rule.nameContains.length > 0, {
    message: 'a rule that says nothing of the files would send every file',
  });

export type DownloadRule = z.infer<typeof DownloadRuleSchema>;

/** The extensions as they are typed (`pdf, .DOCX *.xlsx`): split at commas, semicolons and spaces, in lower case, without the dot or the star, each once. */
export function splitExtensions(text: string): string[] {
  const found = text
    .split(/[\s,;]+/)
    .map((part) => part.replace(/^[*.]+/, '').toLowerCase())
    .filter((part) => part !== '');
  return [...new Set(found)];
}

/** The words as they are typed: split at commas and semicolons only (a word may hold spaces), each once whatever its case. */
export function splitWords(text: string): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  for (const part of text.split(/[,;]/)) {
    const trimmed = part.trim();
    if (trimmed === '' || seen.has(trimmed.toLowerCase())) continue;
    seen.add(trimmed.toLowerCase());
    found.push(trimmed);
  }
  return found;
}

export interface RuleInput {
  folder: string;
  extensions: string;
  words: string;
}

export type RuleCheck = { ok: true; rule: DownloadRule } | { ok: false; message: string };

const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
  const left = new Set(a.map((item) => item.toLowerCase()));
  return left.size === b.length && b.every((item) => left.has(item.toLowerCase()));
};

const sameRule = (a: DownloadRule, b: DownloadRule): boolean =>
  a.folder.toLowerCase() === b.folder.toLowerCase() &&
  sameSet(a.extensions, b.extensions) &&
  sameSet(a.nameContains, b.nameContains);

/** The rule that what was typed says, or why it is not one, in words for the person who typed it. */
export function validateDownloadRule(
  input: RuleInput,
  existing: readonly DownloadRule[],
): RuleCheck {
  if (existing.length >= MAX_DOWNLOAD_RULES) {
    return {
      ok: false,
      message: `You can have ${String(MAX_DOWNLOAD_RULES)} rules at most. Remove one first.`,
    };
  }
  const name = input.folder.trim();
  const problem = folderProblem(name);
  if (problem !== null) return { ok: false, message: problem };

  const extensions = splitExtensions(input.extensions);
  const words = splitWords(input.words);
  if (extensions.length === 0 && words.length === 0) {
    return {
      ok: false,
      message: 'Say which files: an extension such as pdf, or words that the name holds.',
    };
  }
  if (extensions.length > MAX_RULE_EXTENSIONS) {
    return {
      ok: false,
      message: `A rule can have ${String(MAX_RULE_EXTENSIONS)} extensions at most.`,
    };
  }
  const odd = extensions.find((text) => !EXTENSION.test(text));
  if (odd !== undefined) {
    return {
      ok: false,
      message: `“${odd}” is not an extension. Use letters and digits, like pdf or docx.`,
    };
  }
  if (words.length > MAX_RULE_WORDS) {
    return { ok: false, message: `A rule can have ${String(MAX_RULE_WORDS)} words at most.` };
  }
  if (words.some((text) => text.length > MAX_RULE_WORD_CHARS)) {
    return {
      ok: false,
      message: `A word can have ${String(MAX_RULE_WORD_CHARS)} characters at most.`,
    };
  }
  if (words.some(hasControl)) {
    return {
      ok: false,
      message: 'A word cannot hold a tab, a line break or another control character.',
    };
  }
  const rule: DownloadRule = { folder: name, extensions, nameContains: words };
  if (existing.some((other) => sameRule(other, rule))) {
    return { ok: false, message: 'That rule is there already.' };
  }
  return { ok: true, rule };
}

const listOf = (items: readonly string[], joiner: 'and' | 'or'): string =>
  items.length <= 1
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} ${joiner} ${items.at(-1) ?? ''}`;

/** Which files a rule sends to its folder, in words: ".pdf and .docx files with invoice or receipt in the name". */
export function describeRule(rule: DownloadRule): string {
  const kinds = rule.extensions.map((text) => `.${text}`);
  const files = kinds.length === 0 ? 'Files' : `${listOf(kinds, 'and')} files`;
  return rule.nameContains.length === 0
    ? files
    : `${files} with ${listOf(rule.nameContains, 'or')} in the name`;
}

/**
 * What the new name of a file is made of, and which files of a folder are renamed. Pure: it is given the name and what the steps say and answers with the name that they make. The ending of
 * a name (its extension) is kept apart and the steps are put on what is before it; the name that comes of them is not checked here: whoever renames looks at every name again, since the steps
 * can come to a name that Windows refuses, or to one that is taken.
 */
import { extensionOfFileName, kindOfFileName } from '@shared/hive/tools/fileKinds';
import { foldName } from '@shared/hive/tools/fileQuery';
import type { CaseWay, RenameSelection, RenameStep } from '@shared/hive/tools/fileRename';
import { splitName } from './names';

/** `2026-11-10`, the day in the time zone of the PC: sorts as the days do, and says the same in every language. */
export function dayText(epoch: number): string {
  const date = new Date(epoch);
  const part = (value: number): string => String(value).padStart(2, '0');
  return `${String(date.getFullYear())}-${part(date.getMonth() + 1)}-${part(date.getDate())}`;
}

/** The text as a pattern that finds that text and nothing else, whatever its case. */
function literal(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
}

/** Each word with a capital letter at its start and small letters after it: the marks of a letter stay with it. */
function titled(text: string): string {
  return text.replace(/[\p{L}\p{M}\p{N}]+/gu, (word) => {
    const [first = '', ...rest] = Array.from(word);
    return first.toUpperCase() + rest.join('').toLowerCase();
  });
}

const SPACE_TO: Readonly<Record<'underscore' | 'hyphen' | 'none', string>> = {
  underscore: '_',
  hyphen: '-',
  none: '',
};

function inCase(text: string, to: CaseWay): string {
  switch (to) {
    case 'lower':
      return text.toLowerCase();
    case 'upper':
      return text.toUpperCase();
    case 'title':
      return titled(text);
  }
}

/** What a file is to the steps: its place in the order of the files that are renamed, and the day it was last changed. */
export interface RenameSubject {
  index: number;
  modifiedAt: number;
}

/**
 * The name that the steps make of `name`, one after the other. They are put on what is before the extension; only `lower` and `upper` reach the extension, and then only in case. A text that is
 * to be found is found in any case, and the text that takes its place is put as it was written.
 */
export function newNameOf(
  name: string,
  steps: readonly RenameStep[],
  subject: RenameSubject,
): string {
  const split = splitName(name);
  let { stem, extension } = split;
  for (const step of steps) {
    switch (step.op) {
      case 'replace':
        stem = stem.replace(literal(step.find), () => step.with);
        break;
      case 'prefix':
        stem = `${step.text}${stem}`;
        break;
      case 'suffix':
        stem = `${stem}${step.text}`;
        break;
      case 'number': {
        const number = String(step.start + subject.index).padStart(step.digits, '0');
        stem = `${step.name ?? stem} ${number}`;
        break;
      }
      case 'case':
        stem = inCase(stem, step.to);
        if (step.to !== 'title') extension = inCase(extension, step.to);
        break;
      case 'spaces':
        stem = stem.replace(/\s+/gu, SPACE_TO[step.to]);
        break;
      case 'date':
        stem =
          step.at === 'start'
            ? `${dayText(subject.modifiedAt)} ${stem}`
            : `${stem} ${dayText(subject.modifiedAt)}`;
        break;
    }
  }
  return `${stem}${extension}`;
}

/**
 * Whether the selection takes the file: it is of one of the kinds, or ends with one of the extensions (when it says any), and has one of the words in its name (when it says any). The case of
 * letters and an accent on a Latin letter make no difference.
 */
export function inSelection(name: string, selection: RenameSelection): boolean {
  if (selection.kinds.length > 0 || selection.extensions.length > 0) {
    const kind = kindOfFileName(name);
    const extension = extensionOfFileName(name);
    const byKind = kind !== null && selection.kinds.includes(kind);
    const byExtension = extension !== null && selection.extensions.includes(extension.slice(1));
    if (!byKind && !byExtension) return false;
  }
  if (selection.words.length === 0) return true;
  const folded = foldName(name);
  return selection.words.some((word) => folded.includes(foldName(word)));
}

/** Names as a person puts them in order: "IMG_2" before "IMG_10", and the same in every language of the PC. */
const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Names in order, whatever the case, and for two names that are the same in it by the letters themselves, so that the order is the same on every run. */
export function compareNames(a: string, b: string): number {
  return natural.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

/** The files in the order in which they are numbered, and in which the first of two that come to one name is the one that keeps it. */
export function inNumberOrder<T extends { name: string; modifiedAt: number }>(
  files: readonly T[],
  order: 'name' | 'date',
): T[] {
  return [...files].sort((a, b) =>
    order === 'date'
      ? a.modifiedAt - b.modifiedAt || compareNames(a.name, b.name)
      : compareNames(a.name, b.name),
  );
}

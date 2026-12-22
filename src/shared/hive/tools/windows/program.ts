/**
 * What the tools that work on windows call a program (workspaces, focus mode): the name of its file as a person says it ("slack", "Microsoft Word", "chrome"), never a path or a command line. One rule
 * for the places where it is typed (Settings), where it is kept (the files) and where it is read back, so that a name that cannot be one is refused in all of them alike; and one rule for which window
 * is the window of a program when a machine picks it (`sameProgram`).
 */
import { z } from 'zod';
import { hasUnseen, isControlCodePoint } from '@shared/guardian/text';

export const MAX_PROGRAM_NAME = 60;

const isPlain = (text: string): boolean =>
  [...text].every((character) => !isControlCodePoint(character.codePointAt(0) ?? 0));

/** One line that a reader sees whole: no control character, and nothing that is not seen (a zero-width space, a mark that turns the text round). */
export const seenAsOneLine = (text: string): boolean => isPlain(text) && !hasUnseen(text);

/** What a name of a program may not have: it would be a path, a switch or a command line, and the tools name programs and never find them by a path. */
const NOT_IN_A_PROGRAM_NAME = /[\\/:*?"<>|]/;

export const ProgramNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_PROGRAM_NAME)
  .refine(seenAsOneLine, { message: 'a program is named in one line of plain text' })
  .refine((text) => !NOT_IN_A_PROGRAM_NAME.test(text), {
    message: 'a program is named, not found by a path',
  });

const EXE_SUFFIX = '.exe';

/**
 * What a program is told by when a machine picks its windows (a workspace that places the windows of the programs that it started, focus mode that keeps the windows of some programs out of the way): the
 * name of its file, in lower case, in the Unicode form NFC and without a trailing ".exe", and with nothing else taken out of it. Letters of any alphabet, digits and punctuation are plain characters of the
 * name, so that "notepad" is not "notepad++" and not "notepad2", "code" is not "vscode" and not "Code - Insiders", "word" is not "winword" and not "1password", and "msteams" is not "ms-teams".
 */
export function programIdentity(name: string): string {
  const plain = name.trim().toLowerCase().normalize('NFC');
  return plain.endsWith(EXE_SUFFIX) ? plain.slice(0, -EXE_SUFFIX.length) : plain;
}

const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** Whether a name has a letter or a digit (of any alphabet) in it: no program is called by marks alone, and one named so would be kept for nothing. */
export function hasLetterOrDigit(name: string): boolean {
  return HAS_LETTER_OR_DIGIT.test(programIdentity(name));
}

/**
 * Whether a name is the name of the program whose file is `file` (null when it cannot be told: nothing is the program of such a window): the same identity, and no less. A name that has no letter and no
 * digit is the name of no program, whatever a file is called.
 */
export function sameProgram(name: string, file: string | null): boolean {
  return hasLetterOrDigit(name) && programIdentity(name) === programIdentity(file ?? '');
}

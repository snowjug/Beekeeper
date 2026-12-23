/** The shapes of text a tool takes from a model: nothing in it that could hide something from the person who reads it. */
import { z } from 'zod';
import { hasUnseen, isControlCodePoint } from '@shared/guardian/text';

/** What a model is told when a text has a character that no reader sees (see `hasUnseen`): the question about a step shows the text with it left out, and the step would be done with it in. */
export const UNSEEN_PROBLEM = 'Use plain text without characters that cannot be seen.';

export function isPlain(text: string): boolean {
  return [...text].every((character) => !isControlCodePoint(character.codePointAt(0) ?? 0));
}

/** One line of text: no line breaks and no control characters, so nothing can be hidden in it. */
export const line = (max: number) =>
  z.string().trim().min(1).max(max).refine(isPlain, 'Use one line of plain text.');

/**
 * One line of text that a step saves, sends or drafts as it is given (a reminder, a search, a place, a word, a subject), and that the question about the step shows: like `line`,
 * and with no character that is not seen either, since the question shows the text with such a character left out and the step would be done with it in (see `hasUnseen`).
 */
export const plainLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(isPlain, { message: 'Use one line of plain text.', abort: true })
    .refine((text) => !hasUnseen(text), UNSEEN_PROBLEM);

/** Whether a text has no control characters but line breaks and tabs, which a few lines of text may have. */
const isPlainLines = (text: string): boolean => isPlain(text.replace(/[\n\t]/g, ' '));

/**
 * A few lines of text: line breaks and tabs are fine, other control characters are not, and neither is a character that is not seen (a zero-width space,
 * a mark that turns the direction of the text, a tag, a joiner that no drawing needs): a text that a question shows with them left out is not the text that is
 * kept with them in it. The joiners of emoji and of the letters of Hindi and Persian pass where they join, and the question shows them (see `unseenPlaces`).
 */
export const paragraph = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(isPlainLines, { message: 'Use plain text without control characters.', abort: true })
    .refine((text) => !hasUnseen(text), UNSEEN_PROBLEM);

/**
 * Text that is used exactly as it is given, as what is typed is: its blanks and line breaks, at the ends too, are part
 * of it, so it is not trimmed, and they count in its length. It is a few lines of plain text, and not only blanks. A character
 * that is not seen is not refused here but by the tool that types it, after it has looked for a secret (see `hasUnseen`).
 */
export const literal = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(isPlainLines, 'Use plain text without control characters.')
    .refine((text) => text.trim() !== '', 'Use text with more in it than blanks.');

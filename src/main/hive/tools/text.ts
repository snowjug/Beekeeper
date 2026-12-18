/** The shapes of text a tool takes from a model: nothing in it that could hide something from the person who reads it. */
import { z } from 'zod';

export function isPlain(text: string): boolean {
  return [...text].every((character) => {
    const code = character.charCodeAt(0);
    return code >= 0x20 && code !== 0x7f;
  });
}

/** One line of text: no line breaks and no control characters, so nothing can be hidden in it. */
export const line = (max: number) =>
  z.string().trim().min(1).max(max).refine(isPlain, 'Use one line of plain text.');

/** A few lines of text: line breaks and tabs are fine, other control characters are not. */
export const paragraph = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (text) => isPlain(text.replace(/[\n\t]/g, ' ')),
      'Use plain text without control characters.',
    );

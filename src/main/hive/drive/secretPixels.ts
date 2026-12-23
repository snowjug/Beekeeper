/**
 * What of a picture of the screen is covered before it goes to a model, while passwords and card numbers are hidden from what tasks read (GU-07): the words that were read on it are joined line by
 * line and held to the same rules as any text that is read (`hideSensitive`), and every word of a line in which something was found is covered. A whole line, and not only the value: what was read
 * may be wrong by a letter, and a value is not told from its label when a word was read badly.
 */
import { hideSensitive, linesOfSplitValues, linesOfWrappedValues } from '../../guardian/mask';
import type { Box, ScreenReading, ScreenWord } from './ports';

/** The words of each line, in the order that they were read: by the line that the reading gave each, or by how they stand beside each other. */
function linesOfWords(words: readonly ScreenWord[]): ScreenWord[][] {
  const lines: ScreenWord[][] = [];
  let numbered: number | undefined;
  for (const word of words) {
    const current = lines[lines.length - 1];
    const same =
      current !== undefined &&
      (word.line === undefined || numbered === undefined
        ? overlapsLine(word, current)
        : word.line === numbered);
    if (same) current.push(word);
    else lines.push([word]);
    numbered = word.line;
  }
  return lines;
}

/** Whether the middle of a word is level with the line that is being gathered. */
function overlapsLine(word: ScreenWord, line: readonly ScreenWord[]): boolean {
  const middle = word.y + word.height / 2;
  const top = Math.min(...line.map((one) => one.y));
  const bottom = Math.max(...line.map((one) => one.y + one.height));
  return middle >= top && middle <= bottom;
}

/** A box around a word, a little larger than it, inside the picture. */
function around(word: ScreenWord, reading: ScreenReading): Box {
  const pad = Math.max(2, Math.ceil(word.height / 4));
  const left = Math.max(0, Math.floor(word.x - pad));
  const top = Math.max(0, Math.floor(word.y - pad));
  const right = Math.min(reading.width, Math.ceil(word.x + word.width + pad));
  const bottom = Math.min(reading.height, Math.ceil(word.y + word.height + pad));
  return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/** The words of every line in which a secret is found: what of a picture is painted over, and what is not told of a place (`hiddenReading`). */
function secretWords(reading: ScreenReading): ScreenWord[] {
  const lines = linesOfWords(reading.words);
  const texts = lines.map((line) => line.map((word) => word.text.replace(/\s+/g, ' ')).join(' '));
  // The lines stay where they were, so that a value of several lines (a private key) is found and each of its lines is told apart.
  const hidden = hideSensitive(texts.join('\n'), { keepLines: true }).text.split('\n');
  const over = linesOfSplitValues(texts);
  const wrapped = linesOfWrappedValues(texts, (at) =>
    mayContinue(lines[at - 1] ?? [], lines[at] ?? []),
  );
  return lines.flatMap((line, at) =>
    over.has(at) || wrapped.has(at) || hidden[at] !== texts[at] ? line : [],
  );
}

/** Whether a line may be the rest of the one above it that the window wrapped: it begins no further right than that one, or under the value that was broken (a hanging indent). */
function mayContinue(above: readonly ScreenWord[], below: readonly ScreenWord[]): boolean {
  const [start, value, next] = [above[0], above[above.length - 1], below[0]];
  if (start === undefined || value === undefined || next === undefined) return false;
  return next.x <= start.x + start.height || Math.abs(next.x - value.x) <= value.height;
}

export function secretBoxes(reading: ScreenReading): Box[] {
  return secretWords(reading).map((word) => around(word, reading));
}

/**
 * The reading with each word of a line in which a secret is found replaced, so that what is read at a place holds no part of one. The line is judged whole: the words at the place alone may not show
 * what they are (a password without its label, a group of the digits of a card).
 */
export function hiddenReading(reading: ScreenReading): ScreenReading {
  const secret = new Set(secretWords(reading));
  return {
    ...reading,
    words: reading.words.map((word) => (secret.has(word) ? { ...word, text: '[hidden]' } : word)),
  };
}

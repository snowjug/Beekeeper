/**
 * What of a picture of the screen is covered before it goes to a model, while passwords and card numbers are hidden from what tasks read (GU-07): the words that were read on it are joined line by
 * line and held to the same rules as any text that is read (`hideSensitive`), and every word of a line in which something was found is covered. A whole line, and not only the value: what was read
 * may be wrong by a letter, and a value is not told from its label when a word was read badly.
 */
import { hideSensitive } from '../../guardian/mask';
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

/** The most lines that a value is looked for over, as a card number whose groups were each read on a line of its own. */
const MOST_LINES = 8;

/**
 * The lines of each value that runs over lines: of every run of lines that reads differently joined than cut in two after its first line and before its last, all of them. A value on one line
 * reads the same either way.
 */
function spanned(texts: readonly string[]): Set<number> {
  const seen = new Map<string, string>();
  const hidden = (words: readonly string[]): string => {
    const text = words.join(' ');
    let told = seen.get(text);
    if (told === undefined) {
      told = hideSensitive(text).text;
      seen.set(text, told);
    }
    return told;
  };
  const found = new Set<number>();
  for (let first = 0; first < texts.length; first += 1) {
    for (let end = first + 2; end <= Math.min(texts.length, first + MOST_LINES); end += 1) {
      const run = texts.slice(first, end);
      const whole = hidden(run);
      if (
        whole !== `${hidden(run.slice(0, 1))} ${hidden(run.slice(1))}` &&
        whole !== `${hidden(run.slice(0, -1))} ${hidden(run.slice(-1))}`
      ) {
        for (let line = first; line < end; line += 1) found.add(line);
      }
    }
  }
  return found;
}

/** The words of every line in which a secret is found: what of a picture is painted over, and what is not told of a place (`hiddenReading`). */
function secretWords(reading: ScreenReading): ScreenWord[] {
  const lines = linesOfWords(reading.words);
  const texts = lines.map((line) => line.map((word) => word.text.replace(/\s+/g, ' ')).join(' '));
  // The lines stay where they were, so that a value of several lines (a private key) is found and each of its lines is told apart.
  const hidden = hideSensitive(texts.join('\n'), { keepLines: true }).text.split('\n');
  const over = spanned(texts);
  return lines.flatMap((line, at) => (over.has(at) || hidden[at] !== texts[at] ? line : []));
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

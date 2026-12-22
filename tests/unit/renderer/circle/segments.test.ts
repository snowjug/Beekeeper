/**
 * The pieces of text that a translation in place is made of (VI-01): lines split at wide gaps and wrapped lines of a paragraph
 * put together, from the boxes that the offline OCR gives.
 */
import { describe, expect, it } from 'vitest';
import { TRANSLATE_LIMITS } from '@shared/circle/translate';
import type { OcrLineDto } from '@shared/ipc/types';
import { otherTextOf, segmentsOf } from '@renderer/circle/translate/segments';

const HEIGHT = 16;
/** A line of words of `HEIGHT`, each `10` wide per letter, from `x` at `y`, with the given gap between words. */
function line(
  text: string,
  x: number,
  y: number,
  options: { gap?: number; height?: number; confidence?: number } = {},
): OcrLineDto {
  const { gap = 6, height = HEIGHT, confidence = 0.9 } = options;
  let at = x;
  const words = text.split(' ').map((word) => {
    const bbox = { x: at, y, width: word.length * 10, height };
    at += bbox.width + gap;
    return { text: word, confidence, bbox };
  });
  const last = words.at(-1);
  return {
    text,
    confidence,
    bbox: { x, y, width: (last?.bbox.x ?? x) + (last?.bbox.width ?? 0) - x, height },
    words,
  };
}

const texts = (lines: OcrLineDto[]): string[] => segmentsOf(lines).map((segment) => segment.text);

describe('the segments of a selection', () => {
  it('joins the wrapped lines of a paragraph into one, around all of them', () => {
    const found = segmentsOf([
      line('The quick brown fox jumps over', 100, 100),
      line('the lazy dog and runs away', 100, 122),
      line('into the woods.', 100, 144),
    ]);
    expect(found).toHaveLength(1);
    expect(found[0]?.text).toBe(
      'The quick brown fox jumps over the lazy dog and runs away into the woods.',
    );
    expect(found[0]?.bbox).toEqual({ x: 100, y: 100, width: 280, height: 60 });
    expect(found[0]?.textHeight).toBe(HEIGHT);
  });

  it('puts a word broken at the end of a line together', () => {
    expect(
      texts([line('this is a very long trans-', 0, 0), line('lation of a line', 0, 20)]),
    ).toEqual(['this is a very long translation of a line']);
    expect(texts([line('a range from one to 3-', 0, 0), line('4 days of work', 0, 20)])).toEqual([
      'a range from one to 3- 4 days of work',
    ]);
  });

  it('splits a line where its words are far apart, as in a toolbar or a table', () => {
    expect(texts([line('File Edit View', 0, 0, { gap: 40 })])).toEqual(['File', 'Edit', 'View']);
    expect(texts([line('Save as', 0, 0, { gap: 6 })])).toEqual(['Save as']);
  });

  it('keeps apart the short lines of a list, lines far apart, and text of another size', () => {
    expect(texts([line('Open', 0, 0), line('Save', 0, 20), line('Close', 0, 40)])).toEqual([
      'Open',
      'Save',
      'Close',
    ]);
    expect(
      texts([
        line('This is the first paragraph of text', 0, 0),
        line('and this one is far', 0, 80),
      ]),
    ).toHaveLength(2);
    expect(
      texts([
        line('A large title of this page', 0, 0, { height: 32 }),
        line('and the body under it is small', 0, 34),
      ]),
    ).toHaveLength(2);
    expect(
      texts([line('a line that is very long indeed yes', 0, 0), line('next', 200, 20)]),
    ).toHaveLength(2);
  });

  it('keeps two columns apart, though their lines come one after another', () => {
    expect(
      texts([
        line('left column has many words here', 0, 0),
        line('right column has many words too', 500, 0),
        line('and goes on below it', 0, 20),
        line('and this goes on too', 500, 20),
      ]),
    ).toEqual([
      'left column has many words here and goes on below it',
      'right column has many words too and this goes on too',
    ]);
  });

  it('leaves out what has no letters or could hardly be read', () => {
    expect(
      texts([
        line('12 / 30', 0, 0),
        line('| |', 0, 40),
        line('garbled noise', 0, 80, { confidence: 0.3 }),
        line('Settings', 0, 120),
      ]),
    ).toEqual(['Settings']);
  });

  it('names the text that no translation is made of, for none to be drawn over it', () => {
    const lines = [
      line('12 / 30', 0, 0),
      line('garbled noise', 0, 40, { confidence: 0.3 }),
      line('Settings', 0, 80),
    ];
    expect(otherTextOf(lines)).toEqual([lines[0]!.bbox]);
  });

  it('starts a new piece before a paragraph grows past what one piece takes', () => {
    const lines = Array.from({ length: 14 }, (_, index) =>
      line('word '.repeat(18).trim(), 0, index * 22),
    );
    const pieces = segmentsOf(lines);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((piece) => piece.text.length <= TRANSLATE_LIMITS.segmentChars)).toBe(true);
    expect(pieces.map((piece) => piece.text).join(' ')).toBe(
      lines.map((each) => each.text).join(' '),
    );
  });

  it('reads a line without boxes of its words as one piece', () => {
    const bare: OcrLineDto = {
      text: 'Hello there',
      confidence: 0.9,
      bbox: { x: 1, y: 2, width: 90, height: 14 },
      words: [],
    };
    expect(segmentsOf([bare])).toEqual([
      { text: 'Hello there', bbox: bare.bbox, textHeight: 14, confidence: 0.9 },
    ]);
  });
});

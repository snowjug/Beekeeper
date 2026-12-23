/**
 * The pieces of text that a translation in place is made of (VI-01). The offline OCR gives lines, but a line can hold the
 * words of a whole toolbar, and a sentence can go over many lines: a line is split where its words are far apart, and the
 * lines of a paragraph are put together, so that each piece reads as what is translated and can be drawn over it.
 */
import { TRANSLATE_LIMITS } from '@shared/circle/translate';
import type { Rect } from '@shared/geometry';
import type { OcrLineDto, OcrWordDto } from '@shared/ipc/types';

export interface Segment {
  text: string;
  /** Around all of it, in the coordinates of the lines. */
  bbox: Rect;
  /** The median height of its words, which the drawn text is sized by. */
  textHeight: number;
  confidence: number;
}

/** A gap between words wider than this many times their height ends a piece. */
const SPLIT_GAP = 1.5;
/** A line continues the one above when the space between them is at most this many heights. */
const LINE_GAP = 0.8;
const MIN_CONFIDENCE = 0.4;
/** Fewer words than this do not wrap: they are an entry of a list or a label. */
const WRAPPING_WORDS = 4;

interface Piece {
  words: number;
  text: string;
  bbox: Rect;
  height: number;
  confidence: number;
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

function around(boxes: readonly Rect[]): Rect {
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  return {
    x: left,
    y: top,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - left,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - top,
  };
}

/** Characters weigh the confidence: a long word says more of the line than a short one. */
const weighted = (parts: ReadonlyArray<{ text: string; confidence: number }>): number => {
  const total = parts.reduce((sum, part) => sum + part.text.length, 0);
  return total === 0
    ? 0
    : parts.reduce((sum, part) => sum + part.confidence * part.text.length, 0) / total;
};

function piecesOf(line: OcrLineDto): Piece[] {
  const words = line.words.filter((word) => word.text.trim() !== '');
  if (words.length === 0) {
    return [
      {
        words: line.text.trim().split(/\s+/u).length,
        text: line.text.trim(),
        bbox: line.bbox,
        height: line.bbox.height,
        confidence: line.confidence,
      },
    ];
  }
  const height = median(words.map((word) => word.bbox.height));
  const runs: OcrWordDto[][] = [];
  let right = Number.NEGATIVE_INFINITY;
  for (const word of words) {
    if (runs.length === 0 || word.bbox.x - right > SPLIT_GAP * height) runs.push([]);
    runs.at(-1)?.push(word);
    right = word.bbox.x + word.bbox.width;
  }
  return runs.map((run) => ({
    words: run.length,
    text: run.map((word) => word.text.trim()).join(' '),
    bbox: around(run.map((word) => word.bbox)),
    height: median(run.map((word) => word.bbox.height)),
    confidence: weighted(run),
  }));
}

/** Whether `next` is the line under `upper` of the same paragraph. */
function continues(upper: Piece, next: Piece): boolean {
  const gap = next.bbox.y - (upper.bbox.y + upper.bbox.height);
  const ratio = next.height / upper.height;
  return (
    upper.words >= WRAPPING_WORDS &&
    gap <= LINE_GAP * upper.height &&
    gap >= -upper.height / 2 &&
    Math.abs(next.bbox.x - upper.bbox.x) <= SPLIT_GAP * upper.height &&
    ratio >= 0.7 &&
    ratio <= 1.4 &&
    // The line above ran to the right edge of the text, or near it: a short line ends its paragraph.
    upper.bbox.x + upper.bbox.width >= next.bbox.x + next.bbox.width - 3 * upper.height
  );
}

/** A word broken over two lines with a hyphen is put together again. */
const joined = (lines: readonly string[]): string =>
  lines.reduce((text, next) =>
    /\p{L}-$/u.test(text) && /^\p{Ll}/u.test(next)
      ? `${text.slice(0, -1)}${next}`
      : `${text} ${next}`,
  );

/** The length that a paragraph would have with one more piece, its pieces put together. */
const lengthWith = (paragraph: readonly Piece[], piece: Piece): number =>
  paragraph.reduce((sum, each) => sum + each.text.length + 1, piece.text.length);

/** The lines put together into paragraphs, their words split where they are far apart. */
function paragraphsOf(lines: readonly OcrLineDto[]): Segment[] {
  const paragraphs: Piece[][] = [];
  for (const piece of lines.flatMap(piecesOf)) {
    const open = paragraphs.find((paragraph) => {
      const last = paragraph.at(-1);
      return (
        last !== undefined &&
        continues(last, piece) &&
        lengthWith(paragraph, piece) <= TRANSLATE_LIMITS.segmentChars
      );
    });
    if (open === undefined) paragraphs.push([piece]);
    else open.push(piece);
  }
  return paragraphs.map((pieces) => ({
    text: joined(pieces.map((piece) => piece.text)),
    bbox: around(pieces.map((piece) => piece.bbox)),
    textHeight: median(pieces.map((piece) => piece.height)),
    confidence: weighted(pieces),
  }));
}

const hasWords = (segment: Segment): boolean => /\p{L}/u.test(segment.text);

export function segmentsOf(lines: readonly OcrLineDto[]): Segment[] {
  return paragraphsOf(lines).filter(
    (segment) => hasWords(segment) && segment.confidence >= MIN_CONFIDENCE,
  );
}

/** The text of the screen that no translation is made of, such as numbers: none is drawn over it. */
export function otherTextOf(lines: readonly OcrLineDto[]): Rect[] {
  return paragraphsOf(lines)
    .filter((segment) => !hasWords(segment) && segment.confidence >= MIN_CONFIDENCE)
    .map((segment) => segment.bbox);
}

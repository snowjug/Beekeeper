/**
 * What is written at a place of a picture of the screen, from the words that OCR read on this PC. A model says what
 * it clicks ("the Continue button"); that is only its word for it, and it may be wrong or made up. The words that are
 * really at the place are Beekeeper's own reading, and they may only make a step more careful, never less.
 */
import type { Point } from '@shared/hive/drive';
import { asMatched } from '@shared/guardian/text';
import { RISKY_LABEL } from '@shared/guardian/policy';
import type { ScreenReading, ScreenWord } from './ports';

/** How far from a place a word may be, in pixels of the picture, for the place to count as read... */
const REACH_PX = 24;
/** ...or in heights of that word, for big writing. */
const REACH_IN_HEIGHTS = 2;
/** Words about as near as the nearest one (within this many of its heights) are read with it: none is left out. */
const TIES_IN_HEIGHTS = 0.6;
/** Words on one line are the words whose middles are no further apart than this many heights of the taller one... */
const SAME_LINE_IN_HEIGHTS = 0.6;
/** ...and that are no further from each other than this many heights, or they are not two words of one control. */
const NEXT_WORD_IN_HEIGHTS = 1.5;
/** Boxes of the reading may overlap by a pixel or two, and are still next to each other. */
const OVERLAP_PX = 2;
/** The most that is kept of what is written at the places of one step. */
export const MAX_SEEN_CHARS = 400;

export interface PlaceReading {
  /** The words nearest to the places, in reading order, each once; empty when there are none. */
  seen: string;
  /** Some place has no word within reach, or the words of the picture could not be read: nothing is known of it. */
  unread: boolean;
}

const gap = (value: number, from: number, to: number): number =>
  value < from ? from - value : value > to ? value - to : 0;

/** A word that has a place on the picture: a box with a size. */
const usable = (word: ScreenWord): boolean =>
  [word.x, word.y, word.width, word.height].every(Number.isFinite) &&
  word.width > 0 &&
  word.height > 0;

/** The indexes of the words nearest to one place: none when no word is within reach of it. */
function wordsAt(reading: ScreenReading, point: Point): number[] {
  const px = point.x * reading.width;
  const py = point.y * reading.height;
  const distances: Array<{ index: number; distance: number; height: number }> = [];
  reading.words.forEach((word, index) => {
    if (!usable(word)) return;
    const { x, y, width, height } = word;
    const distance = Math.hypot(gap(px, x, x + width), gap(py, y, y + height));
    distances.push({ index, distance, height });
  });
  let nearest: (typeof distances)[number] | undefined;
  for (const candidate of distances) {
    if (nearest === undefined || candidate.distance < nearest.distance) nearest = candidate;
  }
  if (nearest === undefined) return [];
  if (nearest.distance > Math.max(REACH_PX, REACH_IN_HEIGHTS * nearest.height)) return [];
  const limit = nearest.distance + TIES_IN_HEIGHTS * nearest.height;
  return distances.filter((candidate) => candidate.distance <= limit).map((one) => one.index);
}

interface Beside {
  at: number;
  between: number;
}

/**
 * The words that are right next to a word, on its line: the nearest one on each side. Two words of one control
 * ("Don't" "Save") are drawn close together, on one line.
 */
function wordsNextTo(words: readonly ScreenWord[], index: number): number[] {
  const word = words[index];
  if (word === undefined) return [];
  let before: Beside | null = null;
  let after: Beside | null = null;
  for (const [at, other] of words.entries()) {
    if (at === index || !usable(other)) continue;
    const taller = Math.max(word.height, other.height);
    const apart = Math.abs(word.y + word.height / 2 - (other.y + other.height / 2));
    if (apart > SAME_LINE_IN_HEIGHTS * taller) continue;
    const gapAfter = other.x - (word.x + word.width);
    const gapBefore = word.x - (other.x + other.width);
    const between = Math.max(gapAfter, gapBefore);
    if (between < -OVERLAP_PX || between > NEXT_WORD_IN_HEIGHTS * taller) continue;
    if (gapAfter >= gapBefore) {
      if (after === null || between < after.between) after = { at, between };
    } else if (before === null || between < before.between) {
      before = { at, between };
    }
  }
  return [before, after].flatMap((found) => (found === null ? [] : [found.at]));
}

/** Whether two words, one after the other, say a risky thing that neither of them says alone ("Don't" "Save"). */
function completesRiskyPhrase(first: string, second: string): boolean {
  return (
    RISKY_LABEL.test(asMatched(`${first} ${second}`)) &&
    !RISKY_LABEL.test(asMatched(first)) &&
    !RISKY_LABEL.test(asMatched(second))
  );
}

/**
 * What is written at the places of a step: one place for a click, two for a drag (where it starts and where it ends).
 * A place that no word is near is unread, and so is every place when the words could not be read at all. A control that
 * is two words ("Don't Save", "Run anyway") is read whole, whichever of the two words the place is on.
 */
export function readPlaces(reading: ScreenReading | null, points: readonly Point[]): PlaceReading {
  if (reading === null || reading.words.length === 0) return { seen: '', unread: true };
  const near = new Set<number>();
  let unread = false;
  for (const point of points) {
    const found = wordsAt(reading, point);
    if (found.length === 0) unread = true;
    for (const index of found) near.add(index);
  }
  for (const index of [...near]) {
    for (const other of wordsNextTo(reading.words, index)) {
      if (near.has(other)) continue;
      const here = reading.words[index];
      const there = reading.words[other];
      if (here === undefined || there === undefined) continue;
      const [first, second] = here.x <= there.x ? [here, there] : [there, here];
      if (completesRiskyPhrase(first.text, second.text)) near.add(other);
    }
  }
  const seen: string[] = [];
  let length = 0;
  // Words that did not fit are left out of what is said, and what is left out may be the very word that makes a step
  // risky: a reading that was cut short is one that is not known whole.
  let cut = false;
  for (const [index, word] of reading.words.entries()) {
    if (!near.has(index) || seen.includes(word.text)) continue;
    length += word.text.length + 1;
    if (length > MAX_SEEN_CHARS) {
      cut = true;
      break;
    }
    seen.push(word.text);
  }
  return { seen: seen.join(' '), unread: unread || cut };
}

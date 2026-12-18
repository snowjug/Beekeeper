/**
 * What is written at a place of a picture of the screen, from the words that OCR read on this PC. A model says what
 * it clicks ("the Continue button"); that is only its word for it, and it may be wrong or made up. The words that are
 * really at the place are Beekeeper's own reading, and they may only make a step more careful, never less.
 */
import type { Point } from '@shared/hive/drive';
import type { ScreenReading } from './ports';

/** How far from a place a word may be, in pixels of the picture, for the place to count as read... */
const REACH_PX = 24;
/** ...or in heights of that word, for big writing. */
const REACH_IN_HEIGHTS = 2;
/** Words about as near as the nearest one (within this many of its heights) are read with it: none is left out. */
const TIES_IN_HEIGHTS = 0.6;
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

/** The indexes of the words nearest to one place: none when no word is within reach of it. */
function wordsAt(reading: ScreenReading, point: Point): number[] {
  const px = point.x * reading.width;
  const py = point.y * reading.height;
  const distances: Array<{ index: number; distance: number; height: number }> = [];
  reading.words.forEach((word, index) => {
    const { x, y, width, height } = word;
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return;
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

/**
 * What is written at the places of a step: one place for a click, two for a drag (where it starts and where it ends).
 * A place that no word is near is unread, and so is every place when the words could not be read at all.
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
  const seen: string[] = [];
  let length = 0;
  for (const [index, word] of reading.words.entries()) {
    if (!near.has(index) || seen.includes(word.text)) continue;
    length += word.text.length + 1;
    if (length > MAX_SEEN_CHARS) break;
    seen.push(word.text);
  }
  return { seen: seen.join(' '), unread };
}

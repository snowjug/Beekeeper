/**
 * Where the translations are drawn (VI-01): each over its original, never on other text of the screen, on another
 * translation or off the screen. One that cannot be drawn so that it can be read is left out, and the results have it.
 */
import { clampRect, rectArea, rectIntersection, type Rect, type Size } from '@shared/geometry';

export const PAD = 3;
export const MIN_FONT = 11;
export const MAX_FONT = 40;
/** A box is at most this many times as high as what it covers: a longer text is read in the results. */
const MOST_GROWTH = 4;
/** How far from the edge of the screen the translation bar stands. */
const BAR_OFFSET = 24;
/** Room kept on each side of the bar for the words that it gains when pieces are left to the results. */
const BAR_GROWTH = 120;
const EPSILON = 0.01;

/** A translation in one of the shapes that it can be drawn in, as measured. */
export interface Measured {
  fontSize: number;
  width: number;
  height: number;
  /** A word is cut in two to fit the width. */
  broken: boolean;
}

export interface Placed extends Rect {
  fontSize: number;
}

/** The letter sizes to try: that of the original's letters first, down to the least that can be read. */
export function fontSizes(textHeight: number): number[] {
  const first = Math.min(MAX_FONT, Math.max(MIN_FONT, textHeight * 0.95));
  const sizes = [0, 1, 2, 3].map(
    (step) => Math.round(first * (MIN_FONT / first) ** (step / 3) * 10) / 10,
  );
  return [...new Set(sizes)];
}

const overlap = (a: Rect, b: Rect): number => {
  const shared = rectIntersection(a, b);
  return shared ? rectArea(shared) : 0;
};

/** Lines that the reading ran a little into each other are parted in the middle of what they share. */
function parted(originals: readonly Rect[]): Rect[] {
  const edges = originals.map((rect) => ({ top: rect.y, bottom: rect.y + rect.height }));
  originals.forEach((upper, i) => {
    originals.forEach((lower, j) => {
      const shared = upper.y + upper.height - lower.y;
      if (
        lower.y > upper.y &&
        shared > 0 &&
        shared <= 0.25 * Math.min(upper.height, lower.height) &&
        rectIntersection(upper, lower)
      ) {
        const middle = lower.y + shared / 2;
        edges[i]!.bottom = Math.min(edges[i]!.bottom, middle);
        edges[j]!.top = Math.max(edges[j]!.top, middle);
      }
    });
  });
  return originals.map((rect, index) => ({
    x: rect.x,
    y: edges[index]!.top,
    width: rect.width,
    height: edges[index]!.bottom - edges[index]!.top,
  }));
}

/** What each translation has to cover: its original, and a little around it as far as no other text is there. */
export function minimumBoxes(originals: readonly Rect[], viewport: Size): Rect[] {
  const screen = { x: 0, y: 0, ...viewport };
  const cores = parted(originals.map((rect) => clampRect(rect, screen)));
  return cores.map((core, index) => {
    const others = cores.filter((_, at) => at !== index);
    const right = core.x + core.width;
    const bottom = core.y + core.height;
    const inRows = others.filter(
      (other) => other.y < bottom + 2 * PAD && other.y + other.height > core.y - 2 * PAD,
    );
    const inColumns = others.filter(
      (other) => other.x < right + 2 * PAD && other.x + other.width > core.x - 2 * PAD,
    );
    // Half of the room to a neighbour, so that the two boxes can touch and not overlap.
    const pad = (edge: number, gaps: number[]) =>
      Math.max(0, Math.min(PAD, edge, ...gaps.filter((gap) => gap > -EPSILON).map((g) => g / 2)));
    const left = pad(
      core.x,
      inRows.map((other) => core.x - other.x - other.width),
    );
    const top = pad(
      core.y,
      inColumns.map((other) => core.y - other.y - other.height),
    );
    const east = pad(
      viewport.width - right,
      inRows.map((other) => other.x - right),
    );
    const south = pad(
      viewport.height - bottom,
      inColumns.map((other) => other.y - bottom),
    );
    return {
      x: core.x - left,
      y: core.y - top,
      width: core.width + left + east,
      height: core.height + top + south,
    };
  });
}

/** How far the free room reaches to the left and to the right of a box, in its rows. */
export function rowRoom(
  boxes: readonly Rect[],
  index: number,
  viewportWidth: number,
): { left: number; right: number } {
  const own = boxes[index]!;
  let left = 0;
  let right = viewportWidth;
  boxes.forEach((other, at) => {
    if (at === index || other.y >= own.y + own.height || other.y + other.height <= own.y) return;
    if (other.x + other.width <= own.x + EPSILON) left = Math.max(left, other.x + other.width);
    else if (other.x >= own.x + own.width - EPSILON) right = Math.min(right, other.x);
  });
  return { left, right };
}

/** Where a box of this length goes along one side of its least box: from the start, to the end, or held in the room. */
type Anchor = 'start' | 'end' | 'held';

function along(
  anchor: Anchor,
  start: number,
  size: number,
  length: number,
  low: number,
  high: number,
): number {
  if (anchor === 'start') return start;
  if (anchor === 'end') return start + size - length;
  return Math.min(Math.max(start, low), high - length);
}

const contains = (outer: Rect, inner: Rect): boolean =>
  outer.x <= inner.x + EPSILON &&
  outer.y <= inner.y + EPSILON &&
  outer.x + outer.width >= inner.x + inner.width - EPSILON &&
  outer.y + outer.height >= inner.y + inner.height - EPSILON;

/** The measured shapes in the order to try them: whole words before cut ones, the larger letter first. */
function ranked(options: readonly Measured[]): Measured[][] {
  const groups = new Map<string, Measured[]>();
  const sorted = [...options].sort(
    (a, b) => Number(a.broken) - Number(b.broken) || b.fontSize - a.fontSize,
  );
  for (const option of sorted) {
    const rank = `${option.broken}-${option.fontSize}`;
    groups.set(rank, [...(groups.get(rank) ?? []), option]);
  }
  return [...groups.values()];
}

/**
 * The box of each translation, or null where none of its measured shapes can be drawn (and for an original that has no
 * options: its text stays as it is, and nothing is drawn over it). At the same letter size a box grows down and to the
 * right first, then the other way.
 */
export function placeBoxes(
  originals: readonly Rect[],
  options: ReadonlyArray<readonly Measured[]>,
  viewport: Size,
): Array<Placed | null> {
  const least = minimumBoxes(originals, viewport);
  const screen = { x: 0, y: 0, ...viewport };
  const placed: Array<Placed | null> = originals.map(() => null);

  const free = (box: Rect, index: number): boolean => {
    const own = least[index]!;
    return (
      box.height <= MOST_GROWTH * own.height + EPSILON &&
      contains(screen, box) &&
      contains(box, own) &&
      least.every((other, at) => {
        if (at === index) return true;
        // A larger box around this one (a paragraph with a label beside its last line) holds no text there.
        const allowed = rectArea(other) > rectArea(own) ? overlap(own, other) : 0;
        return overlap(box, other) <= allowed + EPSILON;
      }) &&
      placed.every((other) => !other || overlap(box, other) <= EPSILON)
    );
  };

  const place = (index: number): Placed | null => {
    const own = least[index]!;
    const room = rowRoom(least, index, viewport.width);
    for (const group of ranked(options[index] ?? [])) {
      for (const vertical of ['start', 'end', 'held'] as const) {
        for (const horizontal of ['start', 'held', 'end'] as const) {
          for (const option of group) {
            const width = Math.max(option.width, own.width);
            const height = Math.max(option.height, own.height);
            const box = {
              x: along(horizontal, own.x, own.width, width, room.left, room.right),
              y: along(vertical, own.y, own.height, height, 0, viewport.height),
              width,
              height,
            };
            if (free(box, index)) return { ...box, fontSize: option.fontSize };
          }
        }
      }
    }
    return null;
  };

  originals.forEach((_, index) => {
    placed[index] = place(index);
  });
  return placed;
}

/** What is drawn of a translation over the screen. */
export interface Drawn {
  boxes: Rect[];
  /** Pieces that could not be drawn so that they can be read. */
  crowded: number;
  bar?: BarPlace;
}

/** How many pieces are only in the results: those that did not fit, and those that the bar must cover. */
export function onlyInResults(drawn: Drawn | undefined): number {
  if (!drawn) return 0;
  const band = drawn.bar?.band;
  const covered = band ? drawn.boxes.filter((box) => rectIntersection(box, band)).length : 0;
  return drawn.crowded + covered;
}

/** Where the translation bar stands, from the top of the screen. */
export interface BarPlace {
  top: number;
  /** When no place is free: the part of the screen that the bar takes, under which no translation is drawn. */
  band: Rect | null;
}

/**
 * Where the translation bar goes: at the bottom, else at the top, else in the room between translations, as low as it can.
 * When every place is taken it goes at the bottom, and what would be under it is left to the results.
 */
export function placeBar(bar: Size, boxes: readonly Rect[], viewport: Size): BarPlace {
  const x = (viewport.width - bar.width) / 2;
  const bottom = viewport.height - BAR_OFFSET - bar.height;
  const between = boxes
    .flatMap((box) => [box.y - bar.height - PAD, box.y + box.height + PAD])
    .filter((top) => top >= BAR_OFFSET && top <= bottom)
    .sort((a, b) => b - a);
  const free = [bottom, BAR_OFFSET, ...between].find(
    (top) =>
      !boxes.some((box) =>
        rectIntersection(box, { x, y: top, width: bar.width, height: bar.height }),
      ),
  );
  if (free !== undefined) return { top: free, band: null };
  return {
    top: bottom,
    band: { x: x - BAR_GROWTH, y: bottom, width: bar.width + 2 * BAR_GROWTH, height: bar.height },
  };
}

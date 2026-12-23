/**
 * Puts the frames of a window that scrolls down into one long picture (Capture Studio's scroll capture). A frame is matched
 * to the one before by the brightness of its rows: what stays in place (a title bar, a sticky header or footer) is left
 * out of the match, and only the rows that newly came into view are added. A part at the left or right edge that does not
 * move with the page (a side bar, the scroll bar) is drawn once, with its background below.
 */

/** Rows of BGRA pixels, the top one first. */
export interface Frame {
  width: number;
  height: number;
  data: Buffer;
}

/** The content moved up by `offset` rows; `top` and `bottom` rows stayed in place. */
export interface Movement {
  offset: number;
  top: number;
  bottom: number;
}

/** Up to this many columns are looked at in a first, rough search for the offset. */
const SAMPLES = 96;
/** A pixel whose brightness differs by more than this is another pixel. */
const CHANGED = 32;
/** Of the rows that say something, at most this share may differ at a match: a hover light, a video, a new header. */
const MISMATCH = 0.3;
/** The share of the rows that the rough search leaves out. */
const OUTLIERS = 0.15;
/** A row or column whose brightness varies by less than this says nothing about where it moved. */
const TEXTURE = 16;
/** Kept off the bottom of every frame but the last, so that a footer that appears later is not copied into the middle. */
const FOOTER_SHARE = 0.25;
/** The offsets that the rough search passes on to be looked at closely. */
const CANDIDATES = 40;

function luminance(data: Buffer, at: number): number {
  return (29 * data[at]! + 150 * data[at + 1]! + 77 * data[at + 2]!) >> 8;
}

const brightness = new WeakMap<Frame, Uint8Array>();

/** The brightness of every pixel, row after row; a frame is looked at twice, so it is kept. */
function lumaOf(frame: Frame): Uint8Array {
  const known = brightness.get(frame);
  if (known) return known;
  const pixels = frame.width * frame.height;
  const out = new Uint8Array(pixels);
  const { data } = frame;
  if (data.byteOffset % 4 === 0) {
    // A pixel is one word, blue in the lowest byte.
    const words = new Uint32Array(data.buffer, data.byteOffset, pixels);
    for (let at = 0; at < pixels; at += 1) {
      const word = words[at]!;
      out[at] =
        (29 * (word & 0xff) + 150 * ((word >>> 8) & 0xff) + 77 * ((word >>> 16) & 0xff)) >> 8;
    }
  } else {
    for (let at = 0; at < pixels; at += 1) out[at] = luminance(data, at * 4);
  }
  brightness.set(frame, out);
  return out;
}

/** Two frames as brightness, and the columns that they are compared by. */
interface Pair {
  previous: Uint8Array;
  next: Uint8Array;
  width: number;
  columns: readonly number[];
}

/** Whether row `y` of the next frame looks like row `from` of the previous one. */
function alike({ previous, next, width, columns }: Pair, y: number, from: number): boolean {
  let left = Math.max(2, Math.ceil(columns.length * 0.002));
  for (const x of columns) {
    if (Math.abs(next[y * width + x]! - previous[from * width + x]!) > CHANGED) {
      left -= 1;
      if (left < 0) return false;
    }
  }
  return true;
}

function textured(luma: Uint8Array, width: number, y: number, columns: readonly number[]): boolean {
  let low = 255;
  let high = 0;
  for (const x of columns) {
    const value = luma[y * width + x]!;
    if (value < low) low = value;
    if (value > high) high = value;
  }
  return high - low >= TEXTURE;
}

/** The mean difference of the rows that say something, without the worst of them; null when too few rows say anything. */
function roughScore(
  { previous, next, width, columns }: Pair,
  says: { previous: Uint8Array; next: Uint8Array },
  top: number,
  end: number,
  offset: number,
): number | null {
  const distances: number[] = [];
  for (let y = top; y < end - offset; y += 1) {
    if (!says.next[y] && !says.previous[y + offset]) continue;
    let sum = 0;
    for (const x of columns) {
      sum += Math.abs(next[y * width + x]! - previous[(y + offset) * width + x]!);
    }
    distances.push(sum / columns.length);
  }
  if (distances.length < Math.max(8, Math.round((end - top) * 0.03))) return null;
  distances.sort((a, b) => a - b);
  const kept = Math.ceil(distances.length * (1 - OUTLIERS));
  let total = 0;
  for (let index = 0; index < kept; index += 1) total += distances[index]!;
  return total / kept;
}

/** The share of the rows that say something which do not look alike at this offset. */
function mismatch(
  pair: Pair,
  says: { previous: Uint8Array; next: Uint8Array },
  top: number,
  end: number,
  offset: number,
): number {
  let rows = 0;
  let different = 0;
  for (let y = top; y < end - offset; y += 1) {
    if (!says.next[y] && !says.previous[y + offset]) continue;
    rows += 1;
    if (!alike(pair, y, y + offset)) different += 1;
  }
  return rows === 0 ? 1 : different / rows;
}

/** Columns that stay as they are while the rest moves (a side bar, a margin): they say nothing about the offset. */
function movingColumns(pair: Pair, top: number, end: number): number[] {
  const { previous, next, width, columns } = pair;
  const moving = columns.filter((x) => {
    let rows = 0;
    let kept = 0;
    for (let y = top; y < end; y += 2) {
      rows += 1;
      if (Math.abs(next[y * width + x]! - previous[y * width + x]!) <= 6) kept += 1;
    }
    return kept < rows * 0.98;
  });
  return moving.length >= 8 ? moving : [...columns];
}

const spread = (columns: readonly number[], count: number): number[] =>
  columns.length <= count
    ? [...columns]
    : Array.from(
        { length: count },
        (_, index) => columns[Math.floor((index * columns.length) / count)]!,
      );

/** How the content moved from one frame to the next; null when they cannot be matched. `expected` picks between equals. */
export function movement(previous: Frame, next: Frame, expected?: number): Movement | null {
  if (previous.width !== next.width || previous.height !== next.height) return null;
  const { width, height } = previous;
  // The scroll bar at the right edge moves against the page.
  const usable = width > 200 ? width - Math.min(40, Math.max(16, Math.round(width * 0.02))) : width;
  const pair: Pair = {
    previous: lumaOf(previous),
    next: lumaOf(next),
    width,
    columns: Array.from({ length: usable }, (_, x) => x),
  };

  const same = Array.from({ length: height }, (_, y) => alike(pair, y, y));
  if (same.filter(Boolean).length >= height * 0.998) return { offset: 0, top: 0, bottom: 0 };
  const limit = Math.floor(height * 0.45);
  let top = 0;
  while (top < limit && same[top]) top += 1;
  let bottom = 0;
  while (bottom < limit && same[height - 1 - bottom]) bottom += 1;

  const end = height - bottom;
  const close: Pair = { ...pair, columns: movingColumns(pair, top, end) };
  const says = { previous: new Uint8Array(height), next: new Uint8Array(height) };
  for (let y = 0; y < height; y += 1) {
    says.previous[y] = textured(close.previous, width, y, close.columns) ? 1 : 0;
    says.next[y] = textured(close.next, width, y, close.columns) ? 1 : 0;
  }
  const region = end - top;
  const last = region - Math.max(16, Math.round(region * 0.12));
  const rough: Pair = { ...close, columns: spread(close.columns, SAMPLES) };
  const found: Array<{ offset: number; score: number }> = [];
  for (let offset = 0; offset <= last; offset += 1) {
    const score = roughScore(rough, says, top, end, offset);
    if (score !== null) found.push({ offset, score });
  }
  found.sort((x, y) => x.score - y.score);
  const candidates = found
    .slice(0, CANDIDATES)
    .map(({ offset }) => ({ offset, share: mismatch(close, says, top, end, offset) }));
  const best = Math.min(1, ...candidates.map((each) => each.share));
  if (!(best <= MISMATCH)) return null;
  // Lines that repeat match at several offsets: the one nearest to what is expected is the one that happened.
  const near = candidates.filter((each) => each.share <= best + 0.05);
  const target = expected ?? 0;
  near.sort((x, y) => Math.abs(x.offset - target) - Math.abs(y.offset - target));
  return { offset: near[0]!.offset, top, bottom };
}

/** Columns at an edge that do not move with the content, from the left edge and from the right one. */
interface Bands {
  left: number;
  right: number;
}

/** A column that moves with the content, one that stays in place (or moves on its own), or one that says nothing. */
function columnKind(
  previous: Frame,
  next: Frame,
  x: number,
  rows: readonly number[],
  offset: number,
): 'moves' | 'stays' | 'plain' {
  let low = 255;
  let high = 0;
  let matched = 0;
  for (const y of rows) {
    const value = luminance(next.data, (y * next.width + x) * 4);
    low = Math.min(low, value);
    high = Math.max(high, value);
    const before = luminance(previous.data, ((y + offset) * previous.width + x) * 4);
    if (Math.abs(value - before) <= 12) matched += 1;
  }
  if (high - low < TEXTURE) return 'plain';
  return matched >= rows.length * 0.8 ? 'moves' : 'stays';
}

function edgeBands(previous: Frame, next: Frame, moved: Movement): Bands {
  const { width, height } = next;
  const end = height - moved.bottom - moved.offset;
  const step = Math.max(1, Math.floor((end - moved.top) / 200));
  const rows: number[] = [];
  for (let y = moved.top; y < end; y += step) rows.push(y);
  if (rows.length < 8) return { left: 0, right: 0 };
  const band = (from: number, direction: 1 | -1): number => {
    let count = 0;
    let stays = false;
    for (let x = from; x >= 0 && x < width; x += direction) {
      const kind = columnKind(previous, next, x, rows, moved.offset);
      if (kind === 'moves') break;
      stays ||= kind === 'stays';
      count += 1;
    }
    return stays && count >= 8 && count <= width * 0.6 ? count : 0;
  };
  return { left: band(0, 1), right: band(width - 1, -1) };
}

/** The colour of a column that shows most often in the rows given: its background. */
function backgrounds(frame: Frame, columns: readonly number[], end: number): Map<number, number> {
  const colors = new Map<number, number>();
  for (const x of columns) {
    const counts = new Map<number, number>();
    let best = 0;
    for (let y = 0; y < end; y += 2) {
      const color = frame.data.readUInt32LE((y * frame.width + x) * 4);
      const count = (counts.get(color) ?? 0) + 1;
      counts.set(color, count);
      if (count > (counts.get(best) ?? 0)) best = color;
    }
    colors.set(x, best);
  }
  return colors;
}

export class Stitcher {
  private readonly width: number;
  private readonly height: number;
  private readonly chunks: Buffer[] = [];
  private rows = 0;
  private last: Frame;
  /** Rows kept off the bottom of every frame but the last; null until the content first moves. */
  private footer: number | null = null;
  private lastBottom = 0;
  private fill = new Map<number, number>();

  constructor(first: Frame) {
    this.width = first.width;
    this.height = first.height;
    this.last = first;
  }

  /** How many rows the picture has when it is taken now. */
  get length(): number {
    return this.footer === null ? this.height : this.rows + this.footer;
  }

  /** Adds what the next frame brought into view: `moved` with the rows it moved by, `still`, or `lost` (not matched). */
  add(
    next: Frame,
    expected?: number,
  ): { status: 'moved'; offset: number } | { status: 'still' | 'lost' } {
    const moved = movement(this.last, next, expected);
    if (!moved) return { status: 'lost' };
    if (moved.offset === 0) return { status: 'still' };
    const { offset, top, bottom } = moved;
    const before = this.footer;
    // The new rows must be below what stays at the top, whatever that says of the footer.
    const room = Math.max(0, this.height - offset - top);
    const footer = Math.min(
      room,
      Math.max(before ?? Math.round(this.height * FOOTER_SHARE), bottom),
    );
    const bands = edgeBands(this.last, next, moved);
    const columns = [
      ...Array.from({ length: bands.left }, (_, x) => x),
      ...Array.from({ length: bands.right }, (_, x) => this.width - 1 - x),
    ];
    if (before === null) {
      this.append(this.last, 0, this.height - footer, []);
      this.fill = backgrounds(this.last, columns, this.height - footer);
    } else if (footer > before) {
      this.trim(footer - before);
    }
    for (const x of columns) {
      if (!this.fill.has(x)) this.fill.set(x, backgrounds(next, [x], this.height - footer).get(x)!);
    }
    // A step that leaves less than the footer to overlap: the rows that were kept off come from the frame before.
    if (before !== null && footer < before) {
      this.append(this.last, this.height - before, this.height - footer, columns);
    }
    this.append(next, this.height - footer - offset, this.height - footer, columns);
    this.footer = footer;
    this.lastBottom = bottom;
    this.last = next;
    return { status: 'moved', offset };
  }

  /** The long picture: the first frame, what came into view after it, and the bottom of the last frame. */
  result(): Frame {
    if (this.footer === null) return this.last;
    const footer = this.rowsFrom(this.last, this.height - this.footer, this.height);
    // Of the bottom, only what did not stay in place is page: its side parts are drawn as background too.
    const page = this.footer - Math.min(this.footer, this.lastBottom);
    this.paint(footer, page, [...this.fill.keys()]);
    const data = Buffer.concat([...this.chunks, footer]);
    return { width: this.width, height: data.length / (this.width * 4), data };
  }

  private rowsFrom(frame: Frame, from: number, to: number): Buffer {
    return Buffer.from(frame.data.subarray(from * this.width * 4, to * this.width * 4));
  }

  private paint(rows: Buffer, count: number, columns: readonly number[]): void {
    for (const x of columns) {
      const color = this.fill.get(x)!;
      for (let y = 0; y < count; y += 1) rows.writeUInt32LE(color, (y * this.width + x) * 4);
    }
  }

  private append(frame: Frame, from: number, to: number, columns: readonly number[]): void {
    if (to <= from) return;
    const rows = this.rowsFrom(frame, from, to);
    this.paint(rows, to - from, columns);
    this.chunks.push(rows);
    this.rows += to - from;
  }

  private trim(count: number): void {
    let left = Math.min(count, this.rows);
    this.rows -= left;
    while (left > 0) {
      const chunk = this.chunks.at(-1)!;
      const size = chunk.length / (this.width * 4);
      if (size > left) {
        this.chunks[this.chunks.length - 1] = chunk.subarray(0, (size - left) * this.width * 4);
        left = 0;
      } else {
        this.chunks.pop();
        left -= size;
      }
    }
  }
}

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
  /** For a move: the rows of the next frame (1) that go on from the one before, or hold nothing. */
  fitting?: Uint8Array;
}

/** A pixel whose brightness differs by more than this is another pixel. */
const CHANGED = 24;
/** Of the rows that say something, at most this share may differ at a match: a hover light, a video, a new header. */
const MISMATCH = 0.3;
/** Offsets whose shares differ by less are equally good (lines that repeat): the expected one is taken. */
const TIE = 0.005;
/** A match beyond a tall band, while the middle stood still, is one only where at most this share differs. */
const CLEAR_SHARE = 0.02;
/** A row or column whose brightness varies by less than this says nothing about where it moved. */
const TEXTURE = 16;
/** Kept off the bottom of every frame but the last, so that a footer that appears later is not copied into the middle. */
const FOOTER_SHARE = 0.25;
/** The rough search compares a row as the means of this many parts of it. */
const PARTS = 24;
/** A row that differs more than this (mean brightness) in the rough search counts as this much: a video, a header. */
const ROW_CAP = 24;
/** The offsets that the rough search passes on to be looked at closely. */
const CANDIDATES = 40;
/** Up to this many columns are looked at closely: every column of a wide screen is not needed. */
const FINE_COLUMNS = 1280;
/** An edge strip no wider than this that stays while the page moves is a scroll bar. */
const SCROLL_BAR = 40;
/** The thumb of a scroll bar is at least this tall (the smallest of Windows is about 17 px) and this wide. */
const MIN_THUMB = 12;
const THUMB_WIDTH = 3;

function luminance(data: Buffer, at: number): number {
  return (29 * data[at]! + 150 * data[at + 1]! + 77 * data[at + 2]!) >> 8;
}

/** The pixels of a buffer as words, blue in the lowest byte. */
export function wordsOf(data: Buffer): Uint32Array {
  const aligned = data.byteOffset % 4 === 0 ? data : Buffer.from(new Uint8Array(data).buffer);
  return new Uint32Array(aligned.buffer, aligned.byteOffset, data.length / 4);
}

const brightness = new WeakMap<Frame, Uint8Array>();

/** The brightness of every pixel, row after row; a frame is looked at twice, so it is kept. */
function lumaOf(frame: Frame): Uint8Array {
  const known = brightness.get(frame);
  if (known) return known;
  const pixels = frame.width * frame.height;
  const out = new Uint8Array(pixels);
  const words = wordsOf(frame.data);
  for (let at = 0; at < pixels; at += 1) {
    const word = words[at]!;
    out[at] = (29 * (word & 0xff) + 150 * ((word >>> 8) & 0xff) + 77 * ((word >>> 16) & 0xff)) >> 8;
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

/** Every row as the mean brightness of `PARTS` parts of it. */
function profile(
  luma: Uint8Array,
  width: number,
  columns: readonly number[],
  height: number,
): Float32Array {
  const out = new Float32Array(height * PARTS);
  for (let part = 0; part < PARTS; part += 1) {
    const from = Math.floor((part * columns.length) / PARTS);
    const to = Math.max(from + 1, Math.floor(((part + 1) * columns.length) / PARTS));
    for (let y = 0; y < height; y += 1) {
      let sum = 0;
      for (let index = from; index < to; index += 1) sum += luma[y * width + columns[index]!]!;
      out[y * PARTS + part] = sum / (to - from);
    }
  }
  return out;
}

/** Which rows of each frame say something about where the content went. */
interface Says {
  previous: Uint8Array;
  next: Uint8Array;
}

/** The mean difference of the rows that say something at this offset; null when too few rows say anything. */
function roughScore(
  previous: Float32Array,
  next: Float32Array,
  says: Says,
  top: number,
  end: number,
  offset: number,
): number | null {
  let rows = 0;
  let total = 0;
  for (let y = top; y < end - offset; y += 1) {
    if (!says.next[y] && !says.previous[y + offset]) continue;
    let sum = 0;
    for (let part = 0; part < PARTS; part += 1) {
      sum += Math.abs(next[y * PARTS + part]! - previous[(y + offset) * PARTS + part]!);
    }
    total += Math.min(ROW_CAP * PARTS, sum);
    rows += 1;
  }
  return rows < Math.max(8, Math.round((end - top) * 0.03)) ? null : total / rows;
}

/** The share of the rows that say something which do not look alike at this offset; null once it is over `most`. */
function mismatch(
  pair: Pair,
  says: Says,
  top: number,
  end: number,
  offset: number,
  most: number,
): number | null {
  const compared: number[] = [];
  for (let y = top; y < end - offset; y += 1) {
    if (says.next[y] || says.previous[y + offset]) compared.push(y);
  }
  if (compared.length === 0) return null;
  const allowed = most * compared.length;
  let different = 0;
  for (const y of compared) {
    if (!alike(pair, y, y + offset)) {
      different += 1;
      if (different > allowed) return null;
    }
  }
  return different / compared.length;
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

const spread = (columns: readonly number[], count: number): readonly number[] =>
  columns.length <= count
    ? columns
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
  /**
   * How far the rows that stay reach from an edge: to 45 % of the frame, and all the way where something stays beyond that.
   */
  const stays = (row: (at: number) => number): { near: number; far: number } => {
    let run = 0;
    while (run < height && same[row(run)]) run += 1;
    const near = Math.min(run, Math.floor(height * 0.45));
    let far = near;
    for (let at = near; at < run && far === near; at += 1) {
      if (textured(pair.previous, width, row(at), pair.columns)) far = run;
    }
    return { near, far };
  };
  const top = stays((at) => at);
  const bottom = stays((at) => height - 1 - at);
  const near = between(pair, height, top.near, bottom.near, expected);
  if (top.far === top.near && bottom.far === bottom.near) return near;
  // A band taller than that (a cookie banner, a big pane): the page may have moved between it and the other edge only.
  // Its rows taken for page would be added again and again.
  const far = between(pair, height, top.far, bottom.far, expected);
  if (!far || far.offset === 0) return near;
  // Where the middle stood still, only a page that clearly moved past the band is taken to have, not an animation. A
  // tall band leaves a small strip, of which a step leaves little to match.
  const strip = height - top.far - bottom.far;
  const clear =
    far.share <= CLEAR_SHARE && far.matched >= Math.max(16, Math.min(height * 0.1, strip * 0.25));
  return near?.offset === 0 && !clear ? near : far;
}

/** The movement of the rows between the `top` and `bottom` rows that stay, of two frames of `height` rows. */
function between(
  pair: Pair,
  height: number,
  top: number,
  bottom: number,
  expected: number | undefined,
): (Movement & { share: number; matched: number }) | null {
  const { width } = pair;
  const end = height - bottom;
  const moving = movingColumns(pair, top, end);
  const says: Says = { previous: new Uint8Array(height), next: new Uint8Array(height) };
  for (let y = 0; y < height; y += 1) {
    says.previous[y] = textured(pair.previous, width, y, moving) ? 1 : 0;
    says.next[y] = textured(pair.next, width, y, moving) ? 1 : 0;
  }
  const region = end - top;
  const last = region - Math.max(16, Math.round(region * 0.12));
  const rough = {
    previous: profile(pair.previous, width, moving, height),
    next: profile(pair.next, width, moving, height),
  };
  const found: Array<{ offset: number; score: number }> = [];
  for (let offset = 0; offset <= last; offset += 1) {
    const score = roughScore(rough.previous, rough.next, says, top, end, offset);
    if (score !== null) found.push({ offset, score });
  }
  found.sort((x, y) => x.score - y.score);
  const candidates = new Set(found.slice(0, CANDIDATES).map(({ offset }) => offset));
  const target = expected ?? 0;
  for (let near = Math.round(target) - 2; near <= Math.round(target) + 2; near += 1) {
    if (near >= 0 && near <= last) candidates.add(near);
  }

  const close: Pair = { ...pair, columns: spread(moving, FINE_COLUMNS) };
  const checked: Array<{ offset: number; share: number }> = [];
  let best = MISMATCH;
  for (const offset of candidates) {
    const share = mismatch(close, says, top, end, offset, best + TIE);
    if (share === null) continue;
    checked.push({ offset, share });
    best = Math.min(best, share);
  }
  // Lines that repeat match at several offsets: the one nearest to what is expected is the one that happened.
  const near = checked.filter((each) => each.share <= best + TIE);
  if (near.length === 0) return null;
  near.sort((x, y) => Math.abs(x.offset - target) - Math.abs(y.offset - target));
  const { offset, share } = near[0]!;
  const fitting = new Uint8Array(height);
  let matched = 0;
  for (let y = top; y < end - offset; y += 1) {
    const compared = says.next[y] || says.previous[y + offset];
    fitting[y] = !compared || alike(close, y, y + offset) ? 1 : 0;
    if (compared && fitting[y]) matched += 1;
  }
  return { offset, top, bottom, fitting, share, matched };
}

/** Columns at an edge that do not move with the content, from the left edge and from the right one. */
interface Bands {
  left: number;
  right: number;
  /** Those of a band that is only a scroll bar, at the very edge. */
  bars: number[];
}

/** A column that moves with the content, one that stays in place, one that changes otherwise, or one that says nothing. */
function columnKind(
  previous: Frame,
  next: Frame,
  x: number,
  rows: readonly number[],
  offset: number,
): 'moves' | 'stays' | 'changes' | 'plain' {
  const at = (frame: Frame, y: number): number => luminance(frame.data, (y * frame.width + x) * 4);
  const counts = new Uint16Array(256);
  let background = 0;
  for (const y of rows) {
    const value = at(next, y);
    counts[value]! += 1;
    if (counts[value]! > counts[background]!) background = value;
  }
  const blank = (value: number): boolean => Math.abs(value - background) <= 12;
  // Only rows that hold something say how the column went: blank ones are alike wherever they are.
  let held = 0;
  let moved = 0;
  let kept = 0;
  for (const y of rows) {
    const value = at(next, y);
    const shifted = at(previous, y + offset);
    const same = at(previous, y);
    if (blank(value) && blank(shifted) && blank(same)) continue;
    held += 1;
    if (Math.abs(value - shifted) <= 12) moved += 1;
    if (Math.abs(value - same) <= 12) kept += 1;
  }
  if (held < 4) return 'plain';
  if (moved >= held * 0.8) return 'moves';
  return kept >= held * 0.8 ? 'stays' : 'changes';
}

function edgeBands(previous: Frame, next: Frame, moved: Movement): Bands {
  const { width, height } = next;
  const end = height - moved.bottom - moved.offset;
  // Only rows where the content lines up: a header that appeared or a spinner says nothing about a side bar.
  const fitting: number[] = [];
  for (let y = moved.top; y < end; y += 1) if (moved.fitting?.[y] !== 0) fitting.push(y);
  const step = Math.max(1, Math.floor(fitting.length / 200));
  const rows = fitting.filter((_, index) => index % step === 0);
  const none: Bands = { left: 0, right: 0, bars: [] };
  if (rows.length < 8) return none;
  const band = (from: number, direction: 1 | -1): { count: number; bar: number[] } => {
    /** Columns from the edge to the innermost one that stays: blank ones beyond it may get words later. */
    let stays = 0;
    let count = 0;
    for (let x = from; x >= 0 && x < width; x += direction) {
      const kind = columnKind(previous, next, x, rows, moved.offset);
      // The thumb of the scroll bar, at the right edge, moves on its own; anything else must stay in place.
      const bar = direction === -1 && count < SCROLL_BAR;
      if (kind === 'moves' || (kind === 'changes' && !bar)) break;
      count += 1;
      if (kind !== 'plain') stays = count;
    }
    if (stays < 2 || stays > width * 0.6) return { count: 0, bar: [] };
    const narrow = stays <= SCROLL_BAR ? stays : 0;
    return { count: stays, bar: Array.from({ length: narrow }, (_, x) => from + x * direction) };
  };
  const left = band(0, 1);
  const right = band(width - 1, -1);
  return { left: left.count, right: right.count, bars: [...left.bar, ...right.bar] };
}

/** The runs of rows [from, to) of column `x` between `top` and `end` that differ from the column's usual brightness. */
function marks(frame: Frame, x: number, top: number, end: number): Array<[number, number]> {
  const values = new Uint8Array(end - top);
  const counts = new Uint16Array(256);
  let usual = 0;
  for (let y = top; y < end; y += 1) {
    const value = luminance(frame.data, (y * frame.width + x) * 4);
    values[y - top] = value;
    counts[value]! += 1;
    if (counts[value]! > counts[usual]!) usual = value;
  }
  const runs: Array<[number, number]> = [];
  for (let y = top; y < end; y += 1) {
    if (Math.abs(values[y - top]! - usual) <= 12) continue;
    const last = runs.at(-1);
    if (last && last[1] === y) last[1] = y + 1;
    else runs.push([y, y + 1]);
  }
  return runs;
}

/** Whether the rows [from, to) of column `x` are all of one brightness. */
function even(frame: Frame, x: number, from: number, to: number): boolean {
  let low = 255;
  let high = 0;
  for (let y = from; y < to; y += 1) {
    const value = luminance(frame.data, (y * frame.width + x) * 4);
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  return high - low <= 12;
}

/** A mark near the right edge that went down, as a scroll bar's thumb does, while the page went up. */
interface Sighting {
  /** Columns from the right edge that show it. */
  reach: number;
  /** How many rows it went down, and how long it is. */
  moved: number;
  length: number;
  /** A row of the newer frame on its track, beside it. */
  track: number;
  /** Whether part of it would still be on screen, had it moved with the page: its absence there says it did not. */
  proving: boolean;
}

/**
 * The thumb that two frames may show: one even mark near the right edge that went down while the page went up by `offset`
 * (arrows stay where they are), and by no more than its length is of the window: a mark that only left the page as
 * another came into view goes further. The rows compared above may hold none of it after a long step; null for none.
 */
function thumbOf(
  previous: Frame,
  next: Frame,
  top: number,
  end: number,
  offset: number,
): Sighting | null {
  const { width } = next;
  let found: Sighting | null = null;
  /** Columns side by side that show it: a thumb is wider than a stroke of writing. */
  let wide = 0;
  const only = (runs: Array<[number, number]>, others: Array<[number, number]>) =>
    runs.filter(([from, to]) => !others.some(([a, b]) => a === from && b === to));
  const goesDown = (x: number): Omit<Sighting, 'reach'> | null => {
    const was = marks(previous, x, top, end);
    const is = marks(next, x, top, end);
    const [before, ...gone] = only(was, is);
    const [after, ...come] = only(is, was);
    if (!before || !after || gone.length > 0 || come.length > 0) return null;
    const [from, to] = after;
    if (from <= before[0] || to - from < MIN_THUMB) return null;
    const length = Math.max(to - from, before[1] - before[0]);
    // A thumb goes down by the share of the page that the window shows, or by less when it is held at its smallest; a
    // tenth more and a few rows are allowed.
    if ((from - before[0]) * (end - top) > offset * length * 1.1 + 4 * (end - top)) return null;
    // At an end of the rows looked at, only part of it shows.
    const whole = before[0] > top && to < end;
    if (whole && Math.abs(to - from - (before[1] - before[0])) > 4) return null;
    if (!even(next, x, from + 3, to - 3)) return null;
    const track = from - 3 >= top ? from - 3 : Math.min(end - 1, to + 2);
    // A row of it, moved up with the page, would be among those looked at (and make a second new mark).
    const proving = before[1] - offset > top;
    return { moved: from - before[0], length, track, proving };
  };
  for (let back = 1; back <= Math.min(SCROLL_BAR, width); back += 1) {
    const seen = goesDown(width - back);
    wide = seen ? wide + 1 : 0;
    if (seen && wide >= THUMB_WIDTH) found = { reach: back, ...seen };
  }
  return found;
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
  private readonly bars = new Set<number>();
  /** Thumbs that steps may have shown, and how far from the right edge the one reaches that two of them agree on. */
  private readonly sightings: Array<{
    speed: number;
    length: number;
    offset: number;
    proving: boolean;
  }> = [];
  private thumb = 0;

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
    for (const x of bands.bars) this.bars.add(x);
    const sighting = thumbOf(this.last, next, top, this.height - bottom, offset);
    if (sighting) this.note(sighting, offset, next);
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
  result(maxHeight = Number.MAX_SAFE_INTEGER): Frame {
    if (this.footer === null) return this.last;
    const footer = this.rowsFrom(this.last, this.height - this.footer, this.height);
    // Of the bottom, only what did not stay in place is page: a scroll bar there is not drawn a second time. A side bar's
    // items at the bottom are kept: they are its end.
    const page = this.footer - Math.min(this.footer, this.lastBottom);
    // The thumb, told after the rows that hold it were added: it is painted out of all but the first picture.
    const thumb = Array.from({ length: this.thumb }, (_, x) => this.width - 1 - x);
    for (const chunk of this.chunks.slice(1)) {
      this.paint(chunk, chunk.length / (this.width * 4), thumb);
    }
    this.paint(footer, page, [...this.bars]);
    const data = Buffer.concat([...this.chunks, footer]).subarray(0, maxHeight * this.width * 4);
    return { width: this.width, height: data.length / (this.width * 4), data };
  }

  /**
   * A mark that went down as a thumb does is one once another step agrees on its length and on how far it goes for the
   * page's move, and one of the two shows that it is no part of the page: blocks spaced like the steps look like a thumb
   * in every frame otherwise. Its columns show their track then.
   */
  private note(
    { reach, moved, length, track, proving }: Sighting,
    offset: number,
    frame: Frame,
  ): void {
    const speed = moved / offset;
    const agrees = this.sightings.some(
      (one) =>
        (one.proving || proving) &&
        Math.abs(one.length - length) <= 4 &&
        Math.abs(one.speed - speed) <= 2 / one.offset + 2 / offset,
    );
    this.sightings.push({ speed, length, offset, proving });
    if (!agrees) return;
    this.thumb = Math.max(this.thumb, reach);
    for (let x = this.width - this.thumb; x < this.width; x += 1) {
      if (!this.fill.has(x)) {
        this.fill.set(x, frame.data.readUInt32LE((track * this.width + x) * 4));
      }
      this.bars.add(x);
    }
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

/**
 * Where windows go for one request of the arrangement of windows (TO-10): snapped to a part of a monitor, moved to the next monitor, tiled, or told to change state. The plan is worked out from the
 * windows that were looked at and from the monitors, and from nothing else: the same input always gives the same plan, and nothing that was given is changed. Every number is a whole number of
 * physical pixels of the virtual screen. A window is put inside the work area of a monitor (the part that the taskbar leaves free), as far as its size allows: one that cannot be sized and is
 * larger than the work area starts at the top-left of it.
 */
import type {
  ArrangeableWindow,
  LayoutFailure,
  LayoutPlan,
  Monitor,
  MonitorTarget,
  Move,
  Operation,
  Rect,
  Snap,
  Tile,
} from './types';

export interface LayoutInput {
  operation: Operation;
  /** The windows to arrange, the one on top of the others first: the plan keeps this order. */
  windows: readonly ArrangeableWindow[];
  monitors: readonly Monitor[];
}

/** How many windows each tiling takes. */
const TILE_LIMITS: Record<Tile, number> = {
  'side-by-side': 4,
  stacked: 4,
  grid: 9,
  cascade: 8,
};

/** The least that a tiling gives to a window: a place that is smaller than this is of no use. */
const MIN_CELL = { width: 100, height: 60 };

/** The distance between two windows of a cascade on a monitor of 96 dpi (100%). */
const CASCADE_STEP = 32;

type Monitors = readonly [Monitor, ...Monitor[]];

interface Point {
  x: number;
  y: number;
}

/**
 * The moves that carry out an operation, in the order in which the windows were given. A window that is minimized cannot be arranged, so a snap, a move to another monitor and a tiling leave
 * it out; a change of state (maximize, minimize, restore) is asked of every window that was given, and needs no monitor. There is no plan when there is no window to arrange (`no-windows`, whatever
 * is asked), when there is no monitor (`no-monitor`), when a move to another monitor has only one (`one-monitor`), when a move to the left or to the right has no monitor on that side
 * (`no-monitor-that-way`) and when a tiling cannot give each window a place of a useful size (`too-many`).
 * A move that is not a change of state asks for a place, a rectangle, and for nothing else.
 */
export function planLayout({ operation, windows, monitors }: LayoutInput): LayoutPlan {
  const arranged =
    operation.kind === 'state' ? windows : windows.filter((window) => window.state !== 'minimized');
  const [first] = arranged;
  if (first === undefined) return fail('no-windows');
  if (operation.kind === 'state') {
    const { state } = operation;
    return { ok: true, moves: arranged.map((window) => ({ window, target: { state } })) };
  }
  if (!hasMonitors(monitors)) return fail('no-monitor');
  switch (operation.kind) {
    case 'snap': {
      const { where } = operation;
      return {
        ok: true,
        moves: arranged.map((window) => {
          const { work } = locate(window.frame, monitors);
          return place(window, snapRect(work, where), work, true);
        }),
      };
    }
    case 'monitor':
      return planMonitorMove(arranged, monitors, operation.to);
    case 'tile':
      return planTile(operation.how, arranged, locate(first.frame, monitors));
  }
}

/**
 * The monitor that a frame is on: the one that holds its centre (the point at x + floor(width / 2), y + floor(height / 2); the right and bottom edges of a monitor are outside it); when none
 * does, the one that has the largest area in common with the frame; when the frame touches none, the one that is nearest to the centre, measured to the pixels of the monitor. Of two that are as
 * good the one that was given first is meant. Nothing when there are no monitors.
 */
export function monitorOf(frame: Rect, monitors: readonly Monitor[]): Monitor | undefined {
  return hasMonitors(monitors) ? locate(frame, monitors) : undefined;
}

/**
 * A part of a work area, in whole pixels. The halves, the quarters and the thirds cover the work area exactly, with no gap and no overlap: what is left over when a size cannot be divided goes
 * to the right-hand part and to the bottom one (the last third, for the thirds). `center` is 60% of the width and 70% of the height, in the middle.
 */
export function snapRect(work: Rect, where: Snap): Rect {
  const { x, y, width, height } = work;
  const halfWidth = Math.floor(width / 2);
  const halfHeight = Math.floor(height / 2);
  const third = Math.floor(width / 3);
  switch (where) {
    case 'left':
      return { x, y, width: halfWidth, height };
    case 'right':
      return { x: x + halfWidth, y, width: width - halfWidth, height };
    case 'top':
      return { x, y, width, height: halfHeight };
    case 'bottom':
      return { x, y: y + halfHeight, width, height: height - halfHeight };
    case 'top-left':
      return { x, y, width: halfWidth, height: halfHeight };
    case 'top-right':
      return { x: x + halfWidth, y, width: width - halfWidth, height: halfHeight };
    case 'bottom-left':
      return { x, y: y + halfHeight, width: halfWidth, height: height - halfHeight };
    case 'bottom-right':
      return {
        x: x + halfWidth,
        y: y + halfHeight,
        width: width - halfWidth,
        height: height - halfHeight,
      };
    case 'left-third':
      return { x, y, width: third, height };
    case 'middle-third':
      return { x: x + third, y, width: third, height };
    case 'right-third':
      return { x: x + 2 * third, y, width: width - 2 * third, height };
    case 'left-two-thirds':
      return { x, y, width: 2 * third, height };
    case 'right-two-thirds':
      return { x: x + third, y, width: width - third, height };
    case 'center': {
      const centredWidth = tenths(width, 6);
      const centredHeight = tenths(height, 7);
      return {
        x: x + Math.floor((width - centredWidth) / 2),
        y: y + Math.floor((height - centredHeight) / 2),
        width: centredWidth,
        height: centredHeight,
      };
    }
  }
}

const fail = (reason: LayoutFailure): LayoutPlan => ({ ok: false, reason });

function hasMonitors(monitors: readonly Monitor[]): monitors is Monitors {
  return monitors.length > 0;
}

function locate(frame: Rect, monitors: Monitors): Monitor {
  const centreX = frame.x + Math.floor(frame.width / 2);
  const centreY = frame.y + Math.floor(frame.height / 2);
  const holding = monitors.find(
    ({ bounds }) =>
      bounds.x <= centreX &&
      centreX < bounds.x + bounds.width &&
      bounds.y <= centreY &&
      centreY < bounds.y + bounds.height,
  );
  if (holding !== undefined) return holding;
  const overlapping = best(monitors, ({ bounds }) => overlapArea(bounds, frame));
  if (overlapArea(overlapping.bounds, frame) > 0) return overlapping;
  return best(monitors, ({ bounds }) => -distanceToPixels(bounds, centreX, centreY));
}

/** The monitor with the highest score; the first of those that have it. */
function best(monitors: Monitors, score: (monitor: Monitor) => number): Monitor {
  let chosen = monitors[0];
  let highest = score(chosen);
  for (const monitor of monitors) {
    const value = score(monitor);
    if (value > highest) {
      chosen = monitor;
      highest = value;
    }
  }
  return chosen;
}

function overlapArea(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/** The square of the distance from a point to the nearest pixel of a rectangle: 0 when the point is in it. */
function distanceToPixels(rectangle: Rect, pointX: number, pointY: number): number {
  const across = gapToSpan(pointX, rectangle.x, rectangle.width);
  const down = gapToSpan(pointY, rectangle.y, rectangle.height);
  return across * across + down * down;
}

function gapToSpan(point: number, start: number, size: number): number {
  if (point < start) return start - point;
  return Math.max(0, point - (start + size - 1));
}

/** `part` tenths of `size`, rounded down, in whole numbers: `size * 0.7` is not exact in floating point (680 * 0.7 is 475.99999999999994) and would lose a pixel. */
function tenths(size: number, part: number): number {
  return Math.floor((size * part) / 10);
}

/**
 * The move that gives a window a region. A window that can be sized takes the region. One that cannot keeps its size: it starts in the middle of the region (`centred`), or at the top-left of it
 * when it is larger than the region, and is moved so that it lies inside the work area in any case.
 */
function place(window: ArrangeableWindow, region: Rect, work: Rect, centred: boolean): Move {
  if (window.resizable) return { window, target: { rect: region } };
  const at = centred ? middleOf(window.frame, region) : region;
  return { window, target: { rect: keepSize(window.frame, at, work) } };
}

/** Where a window of this size starts to be in the middle of a region (rounded down), or at the top-left of the region when the window does not fit in it. */
function middleOf(size: Rect, region: Rect): Point {
  if (size.width > region.width || size.height > region.height) {
    return { x: region.x, y: region.y };
  }
  return {
    x: region.x + Math.floor((region.width - size.width) / 2),
    y: region.y + Math.floor((region.height - size.height) / 2),
  };
}

/** A window of this size at `at`, moved so that it lies inside the work area. */
function keepSize(size: Rect, at: Point, work: Rect): Rect {
  return clampInside({ x: at.x, y: at.y, width: size.width, height: size.height }, work);
}

/** Moves a rectangle into the work area, on each axis: back from the edge that it sticks out of, and to the start of the work area on an axis where it is longer than the work area. */
function clampInside(rectangle: Rect, work: Rect): Rect {
  return {
    x: clampStart(rectangle.x, rectangle.width, work.x, work.width),
    y: clampStart(rectangle.y, rectangle.height, work.y, work.height),
    width: rectangle.width,
    height: rectangle.height,
  };
}

function clampStart(start: number, size: number, areaStart: number, areaSize: number): number {
  return Math.max(areaStart, Math.min(start, areaStart + areaSize - size));
}

/** Monitors from the left to the right, those that are at the same distance from the left from the top to the bottom, and those that are at the same place by their ids. */
function byPosition(a: Monitor, b: Monitor): number {
  if (a.bounds.x !== b.bounds.x) return a.bounds.x - b.bounds.x;
  if (a.bounds.y !== b.bounds.y) return a.bounds.y - b.bounds.y;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * Each window goes to the monitor that is told from the one that it is on, in the order of `byPosition`: the one after it ("next") or before it ("previous"), round again at the end; the one at its side
 * ("left", "right"), and none when it is on the last one that way, which is no plan (`no-monitor-that-way`), never a round to the other end; the second or the last of all, whichever monitor it is on (a
 * window that is on that monitor already stays: it is left as it is, as giving a maximized window a place would restore it). It keeps its place and its size there.
 */
function planMonitorMove(
  windows: readonly ArrangeableWindow[],
  monitors: Monitors,
  to: MonitorTarget,
): LayoutPlan {
  if (monitors.length < 2) return fail('one-monitor');
  const order: [Monitor, ...Monitor[]] = [...monitors];
  order.sort(byPosition);
  const moves: Move[] = [];
  for (const window of windows) {
    const from = locate(window.frame, monitors);
    const destination = destinationOf(to, order, from);
    if (destination === undefined) return fail('no-monitor-that-way');
    const target = { rect: carryOver(window, from.work, destination.work) };
    moves.push(destination === from ? { window, target, stays: true } : { window, target });
  }
  return { ok: true, moves };
}

/** The monitor that a move comes to from `from`, in `order` (that of `byPosition`); nothing when there is none at that side. */
function destinationOf(to: MonitorTarget, order: Monitors, from: Monitor): Monitor | undefined {
  const at = order.indexOf(from);
  switch (to) {
    case 'next':
      return order[at + 1] ?? order[0];
    case 'previous':
      return order[at - 1] ?? order.at(-1);
    case 'second':
      return order[1];
    case 'last':
      return order.at(-1);
    case 'left':
    case 'right':
      return atSide(order, from, to);
  }
}

/**
 * The monitor on the left or on the right of another: of those whose centre is beyond that edge of it (a monitor that is above or below it, or only partly beside it, is not at its side) the one whose
 * centre is the nearest to its centre, and of two that are as near the first in the order. Nothing when none is on that side.
 */
function atSide(order: Monitors, from: Monitor, side: 'left' | 'right'): Monitor | undefined {
  const beyond = order.filter(({ bounds }) =>
    side === 'right'
      ? 2 * bounds.x + bounds.width > 2 * (from.bounds.x + from.bounds.width)
      : 2 * bounds.x + bounds.width < 2 * from.bounds.x,
  );
  return hasMonitors(beyond) ? best(beyond, (monitor) => -centresApart(monitor, from)) : undefined;
}

/** The square of the distance between the centres of two monitors, worked out in doubled numbers so that a centre that is on half a pixel is still a whole number. */
function centresApart(a: Monitor, b: Monitor): number {
  const across = 2 * (a.bounds.x - b.bounds.x) + a.bounds.width - b.bounds.width;
  const down = 2 * (a.bounds.y - b.bounds.y) + a.bounds.height - b.bounds.height;
  return across * across + down * down;
}

/**
 * The rectangle that a window has on another monitor: the same fractions of the work area there as it has of the work area that it comes from, rounded to whole pixels, then moved inside the new
 * work area (and made no larger than it). A window that is maximized fills the new work area, whatever its frame says. One that cannot be sized keeps its size, and only its place is carried over.
 */
function carryOver(window: ArrangeableWindow, from: Rect, to: Rect): Rect {
  if (window.state === 'maximized') return { ...to };
  const { frame } = window;
  const at = {
    x: to.x + scaled(frame.x - from.x, from.width, to.width),
    y: to.y + scaled(frame.y - from.y, from.height, to.height),
  };
  if (!window.resizable) return keepSize(frame, at, to);
  return clampInside(
    {
      ...at,
      width: Math.min(Math.max(1, scaled(frame.width, from.width, to.width)), to.width),
      height: Math.min(Math.max(1, scaled(frame.height, from.height, to.height)), to.height),
    },
    to,
  );
}

/** What `value` pixels of a span of `from` pixels come to on a span of `to` pixels, rounded (a half goes up). Multiplied before it is divided, so that a half is exactly a half. */
function scaled(value: number, from: number, to: number): number {
  return Math.round((value * to) / Math.max(1, from));
}

function planTile(how: Tile, windows: readonly ArrangeableWindow[], monitor: Monitor): LayoutPlan {
  const count = windows.length;
  if (count > TILE_LIMITS[how]) return fail('too-many');
  const cells = windows.map((window, index) => ({
    window,
    cell: cellOf(how, monitor, count, index),
  }));
  if (cells.some(({ cell }) => cell.width < MIN_CELL.width || cell.height < MIN_CELL.height)) {
    return fail('too-many');
  }
  return {
    ok: true,
    moves: cells.map(({ window, cell }) => place(window, cell, monitor.work, how !== 'cascade')),
  };
}

/**
 * The place of the window with this number (from 0) of `count` windows in a tiling of the work area of a monitor. Side by side, stacked and in a grid the places cover the work area exactly:
 * each is `floor(size / parts)` long and the last one also has what is left over. A grid has `ceil(sqrt(count))` columns, is filled row by row, and a last row with fewer windows shares the
 * whole width among them. A cascade gives every window 70% of the work area, each moved down and to the right by a step of the dpi of the monitor from the one before, and held back from the
 * edge that it would stick out of.
 */
function cellOf(how: Tile, monitor: Monitor, count: number, index: number): Rect {
  const { work } = monitor;
  switch (how) {
    case 'side-by-side': {
      const column = share(work.x, work.width, count, index);
      return { x: column.start, y: work.y, width: column.size, height: work.height };
    }
    case 'stacked': {
      const row = share(work.y, work.height, count, index);
      return { x: work.x, y: row.start, width: work.width, height: row.size };
    }
    case 'grid': {
      const columns = Math.ceil(Math.sqrt(count));
      const rows = Math.ceil(count / columns);
      const rowIndex = Math.floor(index / columns);
      const row = share(work.y, work.height, rows, rowIndex);
      const inRow = Math.min(columns, count - rowIndex * columns);
      const column = share(work.x, work.width, inRow, index % columns);
      return { x: column.start, y: row.start, width: column.size, height: row.size };
    }
    case 'cascade': {
      const width = tenths(work.width, 7);
      const height = tenths(work.height, 7);
      const offset = index * cascadeStep(monitor.dpi);
      return {
        x: work.x + Math.min(offset, work.width - width),
        y: work.y + Math.min(offset, work.height - height),
        width,
        height,
      };
    }
  }
}

/** The part with this number (from 0) of a span cut into `count` parts: `floor(size / count)` long, and the last one longer by what is left over, so that the parts fill the span exactly. */
function share(
  start: number,
  size: number,
  count: number,
  index: number,
): { start: number; size: number } {
  const each = Math.floor(size / count);
  return { start: start + index * each, size: index === count - 1 ? size - index * each : each };
}

/** The step of a cascade on a monitor of this dpi: 32 pixels at 96 dpi, scaled with it, and at least one. */
function cascadeStep(dpi: number): number {
  const step = Math.round((CASCADE_STEP * dpi) / 96);
  return step >= 1 ? step : 1;
}

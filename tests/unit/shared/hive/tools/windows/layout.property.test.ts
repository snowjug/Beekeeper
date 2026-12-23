import {
  monitorOf,
  planLayout,
  snapRect,
  type LayoutInput,
} from '@shared/hive/tools/windows/layout';
import {
  SNAPS,
  TILES,
  type ArrangeableWindow,
  type LayoutPlan,
  type Monitor,
  type MonitorTarget,
  type Operation,
  type Rect,
  type Snap,
  type Tile,
} from '@shared/hive/tools/windows/types';
import { property, type Random } from '../../../../support/property';

const TILE_LIMITS: Record<Tile, number> = { 'side-by-side': 4, stacked: 4, grid: 9, cascade: 8 };
const SCREENS = [
  [1001, 501],
  [1280, 720],
  [1366, 768],
  [1600, 900],
  [1920, 1080],
  [2560, 1440],
  [3840, 2160],
] as const;
const DPIS = [96, 120, 144, 192];

/** A plain check: the matchers of the runner cost more than the thing that is checked, many times over in each run. */
function holds(condition: boolean, what: string | (() => string)): asserts condition {
  if (!condition) throw new Error(typeof what === 'string' ? what : what());
}

const rect = (x: number, y: number, width: number, height: number): Rect => ({
  x,
  y,
  width,
  height,
});
const right = (area: Rect): number => area.x + area.width;
const bottom = (area: Rect): number => area.y + area.height;
const show = (area: Rect): string =>
  `(${String(area.x)}, ${String(area.y)}) ${String(area.width)}x${String(area.height)}`;
const sameRect = (a: Rect, b: Rect): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const isWhole = (value: number): boolean => Number.isInteger(value) && !Object.is(value, -0);
const within = (area: Rect, outer: Rect): boolean =>
  area.x >= outer.x &&
  area.y >= outer.y &&
  right(area) <= right(outer) &&
  bottom(area) <= bottom(outer);
const disjoint = (a: Rect, b: Rect): boolean =>
  right(a) <= b.x || right(b) <= a.x || bottom(a) <= b.y || bottom(b) <= a.y;

/** `part` tenths of `size`, rounded down, worked out with the remainder of a division so that no fraction of a pixel is ever there to be wrong. */
const tenths = (size: number, part: number): number => (size * part - ((size * part) % 10)) / 10;

function shuffled<T>(random: Random, items: readonly T[]): T[] {
  const rest = [...items];
  const result: T[] = [];
  while (rest.length > 0) {
    const [chosen] = rest.splice(random.int(0, rest.length - 1), 1);
    if (chosen !== undefined) result.push(chosen);
  }
  return result;
}

/** The part of a monitor that is left when the taskbar is on one of its edges (or nowhere). */
function withTaskbar(random: Random, bounds: Rect): Rect {
  const bar = random.pick([32, 40, 48, 60]);
  switch (random.int(0, 4)) {
    case 0:
      return { ...bounds, height: bounds.height - bar };
    case 1:
      return { ...bounds, y: bounds.y + bar, height: bounds.height - bar };
    case 2:
      return { ...bounds, x: bounds.x + bar, width: bounds.width - bar };
    case 3:
      return { ...bounds, width: bounds.width - bar };
    default:
      return { ...bounds };
  }
}

/**
 * Monitors of different sizes in a row (or in a column), apart by a few pixels or none, a little out of line with each other, with the primary one at the origin: those before it have a negative
 * origin. They never overlap, and they are given in any order.
 */
function makeMonitors(random: Random, least = 1, most = 3): Monitor[] {
  const inRow = random.chance(0.75);
  const sizes = random.list(least, most, () => random.pick(SCREENS));
  const primary = random.int(0, sizes.length - 1);
  let along = 0;
  const starts = sizes.map(([width, height]) => {
    const start = along;
    along += (inRow ? width : height) + random.int(0, 150);
    return start;
  });
  const origin = starts[primary] ?? 0;
  const monitors = sizes.map(([width, height], index): Monitor => {
    const main = (starts[index] ?? 0) - origin;
    const across = index === primary ? 0 : random.int(-300, 300);
    const bounds = inRow ? rect(main, across, width, height) : rect(across, main, width, height);
    return {
      id: `display-${String(index)}`,
      primary: index === primary,
      bounds,
      work: withTaskbar(random, bounds),
      dpi: random.pick(DPIS),
    };
  });
  return shuffled(random, monitors);
}

/** A frame anywhere around the monitors (and sometimes far from them), of a size from tiny to larger than a monitor. */
function makeFrame(random: Random, monitors: readonly Monitor[]): Rect {
  const margin = random.chance(0.3) ? 3000 : 300;
  const left = Math.min(...monitors.map((monitor) => monitor.bounds.x)) - margin;
  const top = Math.min(...monitors.map((monitor) => monitor.bounds.y)) - margin;
  const farRight = Math.max(...monitors.map((monitor) => right(monitor.bounds))) + margin;
  const farBottom = Math.max(...monitors.map((monitor) => bottom(monitor.bounds))) + margin;
  const size = (): number => (random.chance(0.1) ? random.int(1, 60) : random.int(100, 2400));
  return rect(random.int(left, farRight), random.int(top, farBottom), size(), size());
}

/** A frame whose centre is just outside a monitor (in the gap beside it, or beyond its edge), where it still overlaps the monitor more often than not. */
function makeFrameNearEdge(random: Random, monitors: readonly Monitor[]): Rect {
  const { bounds } = random.pick(monitors);
  const width = random.int(100, 2400);
  const height = random.int(100, 2400);
  const centreX = random.int(bounds.x - 250, right(bounds) + 250);
  const centreY = random.int(bounds.y - 250, bottom(bounds) + 250);
  return rect(centreX - Math.floor(width / 2), centreY - Math.floor(height / 2), width, height);
}

function makeWindow(
  random: Random,
  index: number,
  frame: Rect,
  extra: Partial<ArrangeableWindow> = {},
): ArrangeableWindow {
  const roll = random.next();
  return {
    id: `window-${String(index)}`,
    pid: random.int(1, 9000),
    app: random.chance(0.9) ? 'notepad' : null,
    title: `Window ${String(index)}`,
    frame,
    state: roll < 0.6 ? 'normal' : roll < 0.8 ? 'minimized' : 'maximized',
    resizable: random.chance(0.8),
    ...extra,
  };
}

const MONITOR_TARGETS: readonly MonitorTarget[] = [
  'next',
  'previous',
  'left',
  'right',
  'second',
  'last',
];

function makeOperation(random: Random): Operation {
  switch (random.int(0, 3)) {
    case 0:
      return { kind: 'snap', where: random.pick(SNAPS) };
    case 1:
      return { kind: 'state', state: random.pick(['maximize', 'minimize', 'restore'] as const) };
    case 2:
      return { kind: 'monitor', to: random.pick(MONITOR_TARGETS) };
    default:
      return { kind: 'tile', how: random.pick(TILES) };
  }
}

/** Windows that can be sized and are not minimized, as many as `count`, each one anywhere. */
function plainWindows(
  random: Random,
  monitors: readonly Monitor[],
  count: number,
): ArrangeableWindow[] {
  return Array.from({ length: count }, (_unused, index) =>
    makeWindow(random, index, makeFrame(random, monitors), { state: 'normal', resizable: true }),
  );
}

/** The monitors from the left, then from the top, then by id. */
const inOrder = (monitors: readonly Monitor[]): Monitor[] =>
  [...monitors].sort(
    (a, b) =>
      a.bounds.x - b.bounds.x ||
      a.bounds.y - b.bounds.y ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

/** The monitor after (or before) another, in the order from the left, then from the top, then by id, worked out as a ring with the remainder of a division. */
function neighbour(monitors: readonly Monitor[], from: Monitor, to: 'next' | 'previous'): Monitor {
  const order = inOrder(monitors);
  const found =
    order[(order.indexOf(from) + (to === 'next' ? 1 : order.length - 1)) % order.length];
  if (found === undefined) throw new Error('A ring of monitors has no gap.');
  return found;
}

const centreOf = (monitor: Monitor): { x: number; y: number } => ({
  x: monitor.bounds.x + monitor.bounds.width / 2,
  y: monitor.bounds.y + monitor.bounds.height / 2,
});

/**
 * The monitor that a window on `from` goes to, worked out again from the rules, or null when there is none. The next and the previous one come round again at the end of the order from the left;
 * the second and the last are those of that order whatever monitor the window is on; on the left or on the right is a monitor whose centre is beyond that edge of `from`, the nearest to the centre
 * of `from` of those, and the first in the order of two that are as near.
 */
function destinationOf(
  monitors: readonly Monitor[],
  from: Monitor,
  to: MonitorTarget,
): Monitor | null {
  const order = inOrder(monitors);
  switch (to) {
    case 'next':
    case 'previous':
      return neighbour(monitors, from, to);
    case 'second':
      return order[1] ?? null;
    case 'last':
      return order[order.length - 1] ?? null;
    case 'left':
    case 'right': {
      const here = centreOf(from);
      const beyond = order.filter((monitor) =>
        to === 'right'
          ? centreOf(monitor).x > right(from.bounds)
          : centreOf(monitor).x < from.bounds.x,
      );
      const distance = (monitor: Monitor): number =>
        (centreOf(monitor).x - here.x) ** 2 + (centreOf(monitor).y - here.y) ** 2;
      let nearest: Monitor | null = null;
      for (const monitor of beyond) {
        if (nearest === null || distance(monitor) < distance(nearest)) nearest = monitor;
      }
      return nearest;
    }
  }
}

const arranged = ({ operation, windows }: LayoutInput): ArrangeableWindow[] =>
  windows.filter((window) => operation.kind === 'state' || window.state !== 'minimized');

/** Why there should be no plan, and null when there should be one: the rules, worked out again from the request. */
function expectedFailure(input: LayoutInput, wanted: readonly ArrangeableWindow[]): string | null {
  const { operation, monitors } = input;
  if (wanted.length === 0) return 'no-windows';
  if (operation.kind === 'state') return null;
  if (monitors.length === 0) return 'no-monitor';
  if (operation.kind === 'monitor' && monitors.length < 2) return 'one-monitor';
  if (operation.kind === 'monitor') {
    const lost = wanted.some((window) => {
      const from = monitorOf(window.frame, monitors);
      return from === undefined || destinationOf(monitors, from, operation.to) === null;
    });
    if (lost) return 'no-monitor-that-way';
  }
  if (operation.kind === 'tile' && wanted.length > TILE_LIMITS[operation.how]) return 'too-many';
  return null;
}

/** What a place that was given to a window must be: whole numbers of a size, inside the work area, and for a window that cannot be sized the size that it has (where it fits). */
function checkPlace(window: ArrangeableWindow, placed: Rect, work: Rect): void {
  holds(
    [placed.x, placed.y, placed.width, placed.height].every(isWhole),
    () => `not whole numbers: ${show(placed)}`,
  );
  holds(placed.width >= 1 && placed.height >= 1, () => `no size: ${show(placed)}`);
  if (window.resizable) {
    holds(within(placed, work), () => `${show(placed)} is not inside the work area ${show(work)}`);
    return;
  }
  const { frame } = window;
  holds(
    placed.width === frame.width && placed.height === frame.height,
    () => `a window that cannot be sized went from ${show(frame)} to ${show(placed)}`,
  );
  holds(
    frame.width <= work.width
      ? placed.x >= work.x && right(placed) <= right(work)
      : placed.x === work.x,
    () => `${show(placed)} is not placed across the work area ${show(work)}`,
  );
  holds(
    frame.height <= work.height
      ? placed.y >= work.y && bottom(placed) <= bottom(work)
      : placed.y === work.y,
    () => `${show(placed)} is not placed down the work area ${show(work)}`,
  );
}

function rectsOf(plan: LayoutPlan): Rect[] {
  holds(plan.ok, 'there is no plan');
  return plan.moves.map((move) => {
    holds('rect' in move.target && !('state' in move.target), 'a move that is not a place alone');
    return move.target.rect;
  });
}

property(
  'a plan has one move for each window that is arranged, in order, and puts each inside the work area that is meant for it',
  (random) => {
    const shown = makeMonitors(random);
    const windows = random.list(0, 11, (index) =>
      makeWindow(random, index, makeFrame(random, shown)),
    );
    const monitors = random.chance(0.08) ? [] : shown;
    const operation = makeOperation(random);
    const input: LayoutInput = { operation, windows, monitors };
    const before = JSON.stringify(input);
    const plan = planLayout(input);
    holds(JSON.stringify(input) === before, 'the input was changed');
    holds(JSON.stringify(planLayout(input)) === JSON.stringify(plan), 'two plans for one input');

    const wanted = arranged(input);
    const reason = expectedFailure(input, wanted);
    if (!plan.ok) {
      holds(
        plan.reason === reason,
        () => `failed with "${plan.reason}", expected ${String(reason)}`,
      );
      return;
    }
    holds(reason === null, () => `a plan where "${String(reason)}" was expected`);
    holds(plan.moves.length === wanted.length, 'not one move for each window that is arranged');
    const workOf = (frame: Rect): Rect => {
      const found = monitorOf(frame, monitors);
      holds(found !== undefined, 'a monitor was expected');
      return found.work;
    };
    const [firstWanted] = wanted;
    const tileWork =
      operation.kind === 'tile' && firstWanted !== undefined ? workOf(firstWanted.frame) : null;
    plan.moves.forEach((move, index) => {
      const window = wanted[index];
      holds(window !== undefined && move.window === window, 'a window that is out of order');
      if (operation.kind === 'state') {
        holds(
          'state' in move.target &&
            !('rect' in move.target) &&
            move.target.state === operation.state,
          'not the change of state that was asked for',
        );
        return;
      }
      holds('rect' in move.target && !('state' in move.target), 'a move that is not a place alone');
      const placed = move.target.rect;
      if (operation.kind === 'snap') {
        const work = workOf(window.frame);
        checkPlace(window, placed, work);
        if (window.resizable) {
          holds(
            sameRect(placed, snapRect(work, operation.where)),
            'not the part that was asked for',
          );
        }
      } else if (operation.kind === 'monitor') {
        const from = monitorOf(window.frame, monitors);
        holds(from !== undefined, 'a monitor was expected');
        const to = destinationOf(monitors, from, operation.to);
        holds(to !== null, 'a monitor to go to was expected');
        holds(
          to !== from || operation.to === 'second' || operation.to === 'last',
          'moved to the monitor that it is on',
        );
        if (window.state === 'maximized') {
          holds(sameRect(placed, to.work), 'a window that is maximized did not get the work area');
        } else {
          checkPlace(window, placed, to.work);
        }
      } else {
        holds(tileWork !== null, 'a work area was expected');
        checkPlace(window, placed, tileWork);
      }
    });
  },
  { runs: 150 },
);

property(
  'side by side, stacked and in a grid the cells never overlap and fill the work area exactly',
  (random) => {
    const monitors = makeMonitors(random);
    const how = random.pick(['side-by-side', 'stacked', 'grid'] as const);
    const count = random.int(1, 10);
    const windows = plainWindows(random, monitors, count);
    const plan = planLayout({ operation: { kind: 'tile', how }, windows, monitors });
    if (count > TILE_LIMITS[how]) {
      holds(!plan.ok && plan.reason === 'too-many', `${String(count)} windows were not too many`);
      return;
    }
    const first = windows[0];
    holds(first !== undefined, 'a window was expected');
    const work = monitorOf(first.frame, monitors)?.work;
    holds(work !== undefined, 'a monitor was expected');
    const cells = rectsOf(plan);
    holds(cells.length === count, 'not one cell for each window');

    holds(
      cells.every((cell) => within(cell, work)),
      'a cell sticks out of the work area',
    );
    holds(
      cells.reduce((total, cell) => total + cell.width * cell.height, 0) ===
        work.width * work.height,
      'the cells do not add up to the work area',
    );
    for (let one = 0; one < cells.length; one += 1) {
      for (let other = one + 1; other < cells.length; other += 1) {
        const a = cells[one];
        const b = cells[other];
        holds(a !== undefined && b !== undefined && disjoint(a, b), 'two cells overlap');
      }
    }

    cells.forEach((cell, index) => {
      const before = cells[index - 1];
      if (before === undefined) {
        holds(cell.x === work.x && cell.y === work.y, 'the first cell is not at the top-left');
        return;
      }
      const sameRow = cell.y === before.y;
      holds(
        sameRow
          ? cell.x === right(before) && cell.height === before.height
          : cell.x === work.x && cell.y === bottom(before) && right(before) === right(work),
        () => `the cells are not row by row from the left: ${show(before)} then ${show(cell)}`,
      );
    });
    const last = cells[cells.length - 1];
    holds(
      last !== undefined && right(last) === right(work) && bottom(last) === bottom(work),
      'the last cell does not end at the corner',
    );

    if (how === 'side-by-side') {
      holds(
        cells.every((cell) => cell.y === work.y && cell.height === work.height),
        'a column is not of the full height',
      );
    } else if (how === 'stacked') {
      holds(
        cells.every((cell) => cell.x === work.x && cell.width === work.width),
        'a row is not of the full width',
      );
    } else {
      const columns = Math.ceil(Math.sqrt(count));
      const rows = Math.ceil(count / columns);
      const starts = [...new Set(cells.map((cell) => cell.y))];
      holds(starts.length === rows, 'not the number of rows of a grid');
      starts.forEach((start, row) => {
        const inRow = cells.filter((cell) => cell.y === start).length;
        const expected = row < rows - 1 ? columns : count - columns * (rows - 1);
        holds(
          inRow === expected,
          () => `row ${String(row)} holds ${String(inRow)}, not ${String(expected)}`,
        );
      });
    }
  },
  { runs: 150 },
);

property(
  'a cascade gives every window the same 70% of the work area, one step further each, and holds it back from the edge',
  (random) => {
    const monitors = makeMonitors(random);
    const count = random.int(1, 9);
    const windows = plainWindows(random, monitors, count);
    const plan = planLayout({ operation: { kind: 'tile', how: 'cascade' }, windows, monitors });
    if (count > TILE_LIMITS.cascade) {
      holds(!plan.ok && plan.reason === 'too-many', `${String(count)} windows were not too many`);
      return;
    }
    const first = windows[0];
    holds(first !== undefined, 'a window was expected');
    const monitor = monitorOf(first.frame, monitors);
    holds(monitor !== undefined, 'a monitor was expected');
    const { work } = monitor;
    const width = tenths(work.width, 7);
    const height = tenths(work.height, 7);
    const step = Math.max(1, Math.round((32 * monitor.dpi) / 96));
    rectsOf(plan).forEach((cell, index) => {
      const expected = rect(
        work.x + Math.min(index * step, work.width - width),
        work.y + Math.min(index * step, work.height - height),
        width,
        height,
      );
      holds(
        sameRect(cell, expected),
        () => `window ${String(index)} is at ${show(cell)}, not ${show(expected)}`,
      );
      holds(within(cell, work), 'a window of a cascade sticks out of the work area');
    });
  },
  { runs: 150 },
);

property(
  'the parts of a work area cover it with no gap and no overlap, and the center is in the middle',
  (random) => {
    const work = rect(
      random.int(-3000, 3000),
      random.int(-3000, 3000),
      random.int(300, 4000),
      random.int(300, 2500),
    );
    const at = (where: Snap): Rect => snapRect(work, where);
    for (const where of SNAPS) {
      const part = at(where);
      holds([part.x, part.y, part.width, part.height].every(isWhole), `${where} is not whole`);
      holds(
        part.width > 0 && part.height > 0 && within(part, work),
        `${where} is outside the work area`,
      );
    }
    const area = (...parts: Rect[]): number =>
      parts.reduce((total, part) => total + part.width * part.height, 0);
    holds(
      area(at('left'), at('right')) === area(work) &&
        at('left').x === work.x &&
        right(at('left')) === at('right').x &&
        right(at('right')) === right(work),
      'the halves do not cover the work area',
    );
    holds(
      area(at('top'), at('bottom')) === area(work) &&
        at('top').y === work.y &&
        bottom(at('top')) === at('bottom').y &&
        bottom(at('bottom')) === bottom(work),
      'the top and the bottom do not cover the work area',
    );
    holds(
      area(at('top-left'), at('top-right'), at('bottom-left'), at('bottom-right')) === area(work) &&
        at('top-left').x === work.x &&
        at('top-left').y === work.y &&
        right(at('top-left')) === at('top-right').x &&
        right(at('bottom-left')) === at('bottom-right').x &&
        bottom(at('top-left')) === at('bottom-left').y &&
        bottom(at('top-right')) === at('bottom-right').y &&
        at('top-left').width === at('bottom-left').width &&
        at('top-right').width === at('bottom-right').width &&
        at('top-left').height === at('top-right').height &&
        at('bottom-left').height === at('bottom-right').height &&
        right(at('bottom-right')) === right(work) &&
        bottom(at('bottom-right')) === bottom(work),
      'the quarters do not cover the work area',
    );
    holds(
      area(at('left-third'), at('middle-third'), at('right-third')) === area(work) &&
        right(at('left-third')) === at('middle-third').x &&
        right(at('middle-third')) === at('right-third').x &&
        right(at('right-third')) === right(work) &&
        at('left-third').width === at('middle-third').width &&
        at('right-third').width >= at('left-third').width,
      'the thirds do not cover the work area',
    );
    holds(
      sameRect(at('left-two-thirds'), {
        ...at('left-third'),
        width: at('left-third').width + at('middle-third').width,
      }) &&
        sameRect(at('right-two-thirds'), {
          ...at('middle-third'),
          width: at('middle-third').width + at('right-third').width,
        }),
      'two thirds are not two of the thirds',
    );
    const centre = at('center');
    holds(
      centre.width === tenths(work.width, 6) && centre.height === tenths(work.height, 7),
      'the center is not 60% by 70%',
    );
    const marginLeft = centre.x - work.x;
    const marginRight = right(work) - right(centre);
    const marginTop = centre.y - work.y;
    const marginBottom = bottom(work) - bottom(centre);
    holds(
      marginRight - marginLeft >= 0 &&
        marginRight - marginLeft <= 1 &&
        marginBottom - marginTop >= 0 &&
        marginBottom - marginTop <= 1,
      'the center is not in the middle',
    );
  },
  { runs: 150 },
);

property(
  'monitorOf gives the monitor that holds the centre, else the one with the largest overlap, else the nearest',
  (random) => {
    const monitors = makeMonitors(random);
    const frame = random.chance(0.6)
      ? makeFrameNearEdge(random, monitors)
      : makeFrame(random, monitors);
    holds(monitorOf(frame, []) === undefined, 'a monitor where there is none');
    const found = monitorOf(frame, monitors);
    holds(found !== undefined && monitors.includes(found), 'not one of the monitors');

    const centreX = frame.x + Math.floor(frame.width / 2);
    const centreY = frame.y + Math.floor(frame.height / 2);
    const holding = monitors.filter(
      ({ bounds }) =>
        centreX >= bounds.x &&
        centreX < right(bounds) &&
        centreY >= bounds.y &&
        centreY < bottom(bounds),
    );
    if (holding.length > 0) {
      holds(holding.includes(found), 'the monitor that holds the centre was not the one');
      return;
    }
    const overlap = (area: Rect): number =>
      Math.max(0, Math.min(right(area), right(frame)) - Math.max(area.x, frame.x)) *
      Math.max(0, Math.min(bottom(area), bottom(frame)) - Math.max(area.y, frame.y));
    const most = Math.max(...monitors.map(({ bounds }) => overlap(bounds)));
    if (most > 0) {
      holds(overlap(found.bounds) === most, 'not the monitor with the largest overlap');
      return;
    }
    const gap = (point: number, start: number, size: number): number =>
      Math.max(start - point, point - (start + size - 1), 0);
    const distance = (area: Rect): number =>
      gap(centreX, area.x, area.width) ** 2 + gap(centreY, area.y, area.height) ** 2;
    const nearest = Math.min(...monitors.map(({ bounds }) => distance(bounds)));
    holds(distance(found.bounds) === nearest, 'not the nearest monitor');
  },
  { runs: 150 },
);

property(
  'a window that is maximized goes through every monitor, once each, and comes back after a full round',
  (random) => {
    const monitors = makeMonitors(random, 2, 3);
    const to = random.pick(['next', 'previous'] as const);
    const start = random.pick(monitors);
    let current = start;
    let frame = start.work;
    const seen = new Set<Monitor>();
    for (let hop = 0; hop < monitors.length; hop += 1) {
      const window = makeWindow(random, 0, frame, { state: 'maximized' });
      const plan = planLayout({ operation: { kind: 'monitor', to }, windows: [window], monitors });
      const [placed] = rectsOf(plan);
      current = neighbour(monitors, current, to);
      holds(
        placed !== undefined && sameRect(placed, current.work),
        'not the work area of the next monitor',
      );
      seen.add(current);
      frame = placed;
    }
    holds(
      current === start && seen.size === monitors.length,
      'it did not go round all the monitors and back',
    );
  },
  { runs: 150 },
);

property(
  'a window keeps its place and its size as fractions of the work area, to a pixel or two, when it goes to another monitor',
  (random) => {
    const monitors = makeMonitors(random, 2, 3);
    const to = random.pick(['next', 'previous'] as const);
    const from = random.pick(monitors);
    const width = random.int(50, from.work.width);
    const height = random.int(50, from.work.height);
    const frame = rect(
      random.int(from.work.x, right(from.work) - width),
      random.int(from.work.y, bottom(from.work) - height),
      width,
      height,
    );
    const window = makeWindow(random, 0, frame, { state: 'normal', resizable: true });
    const plan = planLayout({ operation: { kind: 'monitor', to }, windows: [window], monitors });
    const [placed] = rectsOf(plan);
    holds(placed !== undefined, 'a place was expected');
    const destination = neighbour(monitors, from, to);
    holds(within(placed, destination.work), 'the window is not inside the new work area');
    const scaleX = destination.work.width / from.work.width;
    const scaleY = destination.work.height / from.work.height;
    holds(Math.abs(placed.width - width * scaleX) <= 1, 'the width was not scaled');
    holds(Math.abs(placed.height - height * scaleY) <= 1, 'the height was not scaled');
    holds(
      Math.abs(placed.x - (destination.work.x + (frame.x - from.work.x) * scaleX)) <= 2,
      'the place across was not scaled',
    );
    holds(
      Math.abs(placed.y - (destination.work.y + (frame.y - from.work.y) * scaleY)) <= 2,
      'the place down was not scaled',
    );
  },
  { runs: 150 },
);

import { describe, expect, it } from 'vitest';
import { monitorOf, planLayout, snapRect } from '@shared/hive/tools/windows/layout';
import {
  SNAPS,
  type ArrangeableWindow,
  type LayoutFailure,
  type LayoutPlan,
  type Monitor,
  type MonitorTarget,
  type Move,
  type Operation,
  type Rect,
  type Snap,
  type Tile,
} from '@shared/hive/tools/windows/types';

const rect = (x: number, y: number, width: number, height: number): Rect => ({
  x,
  y,
  width,
  height,
});

const monitor = (id: string, bounds: Rect, extra: Partial<Monitor> = {}): Monitor => ({
  id,
  primary: false,
  bounds,
  work: bounds,
  dpi: 96,
  ...extra,
});

const win = (
  id: string,
  frame: Rect,
  extra: Partial<ArrangeableWindow> = {},
): ArrangeableWindow => ({
  id,
  pid: 100,
  app: 'notepad',
  title: id,
  frame,
  state: 'normal',
  resizable: true,
  ...extra,
});

/** The cells of a row that starts at (x, y): the widths were worked out by hand, and each cell begins where the one before ends. */
function row(x: number, y: number, height: number, ...widths: number[]): Rect[] {
  let at = x;
  return widths.map((width) => {
    const cell = rect(at, y, width, height);
    at += width;
    return cell;
  });
}

/** The same for a column of cells under each other. */
function column(x: number, y: number, width: number, ...heights: number[]): Rect[] {
  let at = y;
  return heights.map((height) => {
    const cell = rect(x, at, width, height);
    at += height;
    return cell;
  });
}

function movesOf(plan: LayoutPlan): readonly Move[] {
  if (!plan.ok) throw new Error(`There was no plan: "${plan.reason}".`);
  return plan.moves;
}

/** The places that the moves ask for. A move that asks for a state as well, or instead, is not one that is wanted. */
function rectsOf(plan: LayoutPlan): Rect[] {
  return movesOf(plan).map((move) => {
    if (!('rect' in move.target) || 'state' in move.target) {
      throw new Error('A move has to ask for a place and for nothing else.');
    }
    return move.target.rect;
  });
}

const failure = (reason: LayoutFailure): LayoutPlan => ({ ok: false, reason });

const MAIN = monitor('main', rect(0, 0, 1920, 1080), {
  primary: true,
  work: rect(0, 0, 1920, 1040),
});
/** To the left of the main monitor (a negative origin), with its taskbar at the top. */
const LEFT = monitor('left', rect(-1920, 0, 1920, 1080), { work: rect(-1920, 40, 1920, 1000) });

const SNAPS_ON_FULL_HD: Record<Snap, Rect> = {
  left: rect(0, 0, 960, 1040),
  right: rect(960, 0, 960, 1040),
  top: rect(0, 0, 1920, 520),
  bottom: rect(0, 520, 1920, 520),
  'top-left': rect(0, 0, 960, 520),
  'top-right': rect(960, 0, 960, 520),
  'bottom-left': rect(0, 520, 960, 520),
  'bottom-right': rect(960, 520, 960, 520),
  'left-third': rect(0, 0, 640, 1040),
  'middle-third': rect(640, 0, 640, 1040),
  'right-third': rect(1280, 0, 640, 1040),
  'left-two-thirds': rect(0, 0, 1280, 1040),
  'right-two-thirds': rect(640, 0, 1280, 1040),
  center: rect(384, 156, 1152, 728),
};

const SNAPS_ON_THE_LEFT: Record<Snap, Rect> = {
  left: rect(-1920, 40, 960, 1000),
  right: rect(-960, 40, 960, 1000),
  top: rect(-1920, 40, 1920, 500),
  bottom: rect(-1920, 540, 1920, 500),
  'top-left': rect(-1920, 40, 960, 500),
  'top-right': rect(-960, 40, 960, 500),
  'bottom-left': rect(-1920, 540, 960, 500),
  'bottom-right': rect(-960, 540, 960, 500),
  'left-third': rect(-1920, 40, 640, 1000),
  'middle-third': rect(-1280, 40, 640, 1000),
  'right-third': rect(-640, 40, 640, 1000),
  'left-two-thirds': rect(-1920, 40, 1280, 1000),
  'right-two-thirds': rect(-1280, 40, 1280, 1000),
  center: rect(-1536, 190, 1152, 700),
};

/** 1366 is not a multiple of 3 (the last third is one pixel wider), the halves are exact. */
const SNAPS_ON_1366_BY_728: Record<Snap, Rect> = {
  left: rect(0, 0, 683, 728),
  right: rect(683, 0, 683, 728),
  top: rect(0, 0, 1366, 364),
  bottom: rect(0, 364, 1366, 364),
  'top-left': rect(0, 0, 683, 364),
  'top-right': rect(683, 0, 683, 364),
  'bottom-left': rect(0, 364, 683, 364),
  'bottom-right': rect(683, 364, 683, 364),
  'left-third': rect(0, 0, 455, 728),
  'middle-third': rect(455, 0, 455, 728),
  'right-third': rect(910, 0, 456, 728),
  'left-two-thirds': rect(0, 0, 910, 728),
  'right-two-thirds': rect(455, 0, 911, 728),
  center: rect(273, 109, 819, 509),
};

/** Odd in both ways: the right and the bottom half take the pixel that is left over, and the last third the two that are. */
const SNAPS_ON_1001_BY_501: Record<Snap, Rect> = {
  left: rect(0, 0, 500, 501),
  right: rect(500, 0, 501, 501),
  top: rect(0, 0, 1001, 250),
  bottom: rect(0, 250, 1001, 251),
  'top-left': rect(0, 0, 500, 250),
  'top-right': rect(500, 0, 501, 250),
  'bottom-left': rect(0, 250, 500, 251),
  'bottom-right': rect(500, 250, 501, 251),
  'left-third': rect(0, 0, 333, 501),
  'middle-third': rect(333, 0, 333, 501),
  'right-third': rect(666, 0, 335, 501),
  'left-two-thirds': rect(0, 0, 666, 501),
  'right-two-thirds': rect(333, 0, 668, 501),
  center: rect(200, 75, 600, 350),
};

describe('snapRect', () => {
  describe.each<[string, Rect, Record<Snap, Rect>]>([
    ['1920x1040 at the origin', rect(0, 0, 1920, 1040), SNAPS_ON_FULL_HD],
    ['1920x1000 with a negative origin', rect(-1920, 40, 1920, 1000), SNAPS_ON_THE_LEFT],
    ['1366x728', rect(0, 0, 1366, 728), SNAPS_ON_1366_BY_728],
    ['1001x501', rect(0, 0, 1001, 501), SNAPS_ON_1001_BY_501],
  ])('on %s', (_name, work, expected) => {
    it.each(SNAPS)('%s', (where) => {
      expect(snapRect(work, where)).toEqual(expected[where]);
    });
  });

  it('gives every part its own rectangle and leaves the work area as it is', () => {
    const work = rect(-1920, 40, 1920, 1000);
    const copy = { ...work };
    expect(snapRect(work, 'center')).not.toBe(work);
    expect(snapRect(work, 'left')).not.toBe(snapRect(work, 'left'));
    expect(work).toEqual(copy);
  });

  it('takes sixty and seventy percent in whole numbers, where multiplying by 0.7 would lose a pixel', () => {
    expect(snapRect(rect(0, 0, 1280, 680), 'center')).toEqual(rect(256, 102, 768, 476));
    expect(snapRect(rect(0, 0, 700, 90), 'center')).toEqual(rect(140, 13, 420, 63));
  });

  it('puts the halves, the quarters and the thirds together without a gap or a pixel twice', () => {
    for (const [width, height] of [
      [1001, 501],
      [1366, 728],
      [1919, 1039],
      [3, 3],
    ] as const) {
      const work = rect(-7, 11, width, height);
      const at = (where: Snap): Rect => snapRect(work, where);
      expect(at('left').x + at('left').width).toBe(at('right').x);
      expect(at('right').x + at('right').width).toBe(work.x + width);
      expect(at('top').y + at('top').height).toBe(at('bottom').y);
      expect(at('bottom').y + at('bottom').height).toBe(work.y + height);
      expect(at('top-left').x + at('top-left').width).toBe(at('top-right').x);
      expect(at('top-left').y + at('top-left').height).toBe(at('bottom-left').y);
      expect(at('left-third').x + at('left-third').width).toBe(at('middle-third').x);
      expect(at('middle-third').x + at('middle-third').width).toBe(at('right-third').x);
      expect(at('right-third').x + at('right-third').width).toBe(work.x + width);
      expect(at('left-two-thirds').width).toBe(at('left-third').width + at('middle-third').width);
      expect(at('right-two-thirds').x).toBe(at('middle-third').x);
      expect(at('right-two-thirds').width).toBe(at('middle-third').width + at('right-third').width);
    }
  });
});

describe('monitorOf', () => {
  const left = monitor('left', rect(0, 0, 1920, 1080));
  const right = monitor('right', rect(1920, 0, 2560, 1440));

  it('is the monitor that holds the centre of the frame', () => {
    expect(monitorOf(rect(100, 100, 800, 600), [left, right])).toBe(left);
    expect(monitorOf(rect(2000, 100, 800, 600), [left, right])).toBe(right);
    expect(monitorOf(rect(100, 100, 800, 600), [right, left])).toBe(left);
  });

  it('holds a frame that is partly on another monitor to the one that has its centre', () => {
    expect(monitorOf(rect(1500, 100, 600, 400), [left, right])).toBe(left);
    expect(monitorOf(rect(1700, 100, 600, 400), [left, right])).toBe(right);
  });

  it('takes the centre as x + floor(width / 2) and the right and bottom edges as outside', () => {
    expect(monitorOf(rect(1819, 100, 200, 200), [left, right])).toBe(left);
    expect(monitorOf(rect(1820, 100, 200, 200), [left, right])).toBe(right);
    expect(monitorOf(rect(1819, 100, 201, 200), [left, right])).toBe(left);
    expect(monitorOf(rect(1819, 100, 202, 200), [left, right])).toBe(right);
    const above = monitor('above', rect(0, -1080, 1920, 1080));
    expect(monitorOf(rect(100, -100, 200, 199), [left, above])).toBe(above);
    expect(monitorOf(rect(100, -100, 200, 200), [left, above])).toBe(left);
    // Whichever is given first, the top edge belongs to the monitor below it and the bottom edge does not belong to the one above it.
    expect(monitorOf(rect(100, -100, 200, 200), [above, left])).toBe(left);
    expect(monitorOf(rect(100, -100, 200, 199), [above, left])).toBe(above);
  });

  it('prefers the centre to the largest area, however much of the frame is on another monitor', () => {
    const small = monitor('small', rect(0, 0, 800, 600));
    const big = monitor('big', rect(800, 0, 2560, 1440));
    const frame = rect(-300, 0, 2000, 1000);
    expect(monitorOf(frame, [small, big])).toBe(small);
  });

  it('is the monitor with the largest area in common with the frame when the centre is on none', () => {
    const a = monitor('a', rect(0, 0, 1000, 1000));
    const b = monitor('b', rect(1200, 0, 1000, 1000));
    expect(monitorOf(rect(800, 100, 700, 500), [a, b])).toBe(b);
    expect(monitorOf(rect(700, 100, 700, 500), [a, b])).toBe(a);
    expect(monitorOf(rect(100, -500, 400, 700), [a, b])).toBe(a);
    expect(monitorOf(rect(1500, -500, 400, 700), [b, a])).toBe(b);
  });

  it('prefers the largest area in common to the nearest monitor, however near the centre is to the other', () => {
    const tall = monitor('tall', rect(0, 0, 1000, 1000));
    const short = monitor('short', rect(1200, 0, 1000, 400));
    expect(monitorOf(rect(500, 0, 1300, 1000), [tall, short])).toBe(tall);
    expect(monitorOf(rect(500, 0, 1300, 1000), [short, tall])).toBe(tall);
  });

  it('is the nearest monitor to the centre when the frame touches none', () => {
    const a = monitor('a', rect(0, 0, 1000, 1000));
    const b = monitor('b', rect(1200, 0, 1000, 1000));
    expect(monitorOf(rect(5000, 100, 200, 200), [a, b])).toBe(b);
    expect(monitorOf(rect(-3000, 100, 200, 200), [a, b])).toBe(a);
    expect(monitorOf(rect(1090, 1900, 200, 200), [a, b])).toBe(b);
    expect(monitorOf(rect(950, 1900, 200, 200), [a, b])).toBe(a);
    expect(monitorOf(rect(-300, -300, 100, 100), [b, a])).toBe(a);
  });

  it('measures the distance to the pixels of a monitor, so that the edge that is outside is one away', () => {
    const a = monitor('a', rect(0, 0, 1000, 1000));
    const b = monitor('b', rect(1080, 0, 1000, 1000));
    expect(monitorOf(rect(1040, 1500, 0, 0), [a, b])).toBe(b);
    expect(monitorOf(rect(1039, 1500, 0, 0), [a, b])).toBe(a);
  });

  it('is the first one given when two are as good', () => {
    const one = monitor('one', rect(0, 0, 1000, 1000));
    const other = monitor('other', rect(0, 0, 1000, 1000));
    expect(monitorOf(rect(100, 100, 100, 100), [one, other])).toBe(one);
    expect(monitorOf(rect(100, 100, 100, 100), [other, one])).toBe(other);
    expect(monitorOf(rect(-900, -900, 100, 100), [other, one])).toBe(other);
  });

  it('is nothing when there are no monitors', () => {
    expect(monitorOf(rect(0, 0, 100, 100), [])).toBeUndefined();
  });
});

describe('planLayout', () => {
  const OPERATIONS: Operation[] = [
    { kind: 'snap', where: 'left' },
    { kind: 'state', state: 'maximize' },
    { kind: 'state', state: 'minimize' },
    { kind: 'state', state: 'restore' },
    { kind: 'monitor', to: 'next' },
    { kind: 'monitor', to: 'previous' },
    { kind: 'tile', how: 'side-by-side' },
    { kind: 'tile', how: 'grid' },
  ];

  describe('whatever is asked', () => {
    it.each(OPERATIONS)('has no windows to arrange when none is given: %j', (operation) => {
      expect(planLayout({ operation, windows: [], monitors: [MAIN, LEFT] })).toEqual({
        ok: false,
        reason: 'no-windows',
      });
      expect(planLayout({ operation, windows: [], monitors: [] })).toEqual({
        ok: false,
        reason: 'no-windows',
      });
    });

    it('does not change what it was given, and gives the same plan for the same input', () => {
      const windows = [
        win('a', rect(100, 100, 800, 600)),
        win('b', rect(-1500, 200, 500, 400), { resizable: false }),
        win('c', rect(0, 0, 10, 10), { state: 'minimized' }),
      ];
      for (const operation of OPERATIONS) {
        const input = { operation, windows, monitors: [MAIN, LEFT] };
        const before = JSON.stringify(input);
        const plan = planLayout(input);
        expect(JSON.stringify(input)).toBe(before);
        expect(planLayout(input)).toEqual(plan);
      }
    });

    it('keeps the windows that it was given, and their order, in its moves', () => {
      const first = win('first', rect(100, 100, 400, 300));
      const second = win('second', rect(-1500, 100, 400, 300));
      const third = win('third', rect(300, 200, 400, 300));
      const moves = movesOf(
        planLayout({
          operation: { kind: 'snap', where: 'top' },
          windows: [first, second, third],
          monitors: [MAIN, LEFT],
        }),
      );
      expect(moves.map((move) => move.window)).toEqual([first, second, third]);
      expect(moves[0]?.window).toBe(first);
      expect(moves[1]?.window).toBe(second);
      expect(moves[2]?.window).toBe(third);
    });

    it('does not arrange a window that is minimized, in a snap, a move to a monitor and a tiling', () => {
      const a = win('a', rect(100, 100, 400, 300));
      const hidden = win('hidden', rect(100, 100, 400, 300), { state: 'minimized' });
      const c = win('c', rect(100, 100, 400, 300), { state: 'maximized' });
      for (const operation of [
        { kind: 'snap', where: 'left' },
        { kind: 'monitor', to: 'next' },
        { kind: 'tile', how: 'side-by-side' },
      ] satisfies Operation[]) {
        const moves = movesOf(
          planLayout({ operation, windows: [a, hidden, c], monitors: [MAIN, LEFT] }),
        );
        expect(moves.map((move) => move.window.id)).toEqual(['a', 'c']);
        const failed = planLayout({ operation, windows: [hidden], monitors: [MAIN, LEFT] });
        expect(failed).toEqual({ ok: false, reason: 'no-windows' });
      }
    });

    it('asks for a monitor, except to change the state of a window, and looks for a window first', () => {
      const a = win('a', rect(100, 100, 400, 300));
      const hidden = win('hidden', rect(100, 100, 400, 300), { state: 'minimized' });
      for (const operation of [
        { kind: 'snap', where: 'left' },
        { kind: 'monitor', to: 'previous' },
        { kind: 'tile', how: 'cascade' },
      ] satisfies Operation[]) {
        expect(planLayout({ operation, windows: [a], monitors: [] })).toEqual({
          ok: false,
          reason: 'no-monitor',
        });
        expect(planLayout({ operation, windows: [hidden], monitors: [] })).toEqual({
          ok: false,
          reason: 'no-windows',
        });
      }
    });
  });

  describe('a change of state', () => {
    it.each(['maximize', 'minimize', 'restore'] as const)(
      '%s: one move to each window that was given, the minimized ones too, and no monitor is needed',
      (state) => {
        const windows = [
          win('a', rect(100, 100, 800, 600)),
          win('b', rect(0, 0, 10, 10), { state: 'minimized' }),
          win('c', rect(0, 0, 1920, 1040), { state: 'maximized', resizable: false }),
        ];
        const plan = planLayout({ operation: { kind: 'state', state }, windows, monitors: [] });
        expect(plan).toEqual({
          ok: true,
          moves: windows.map((window) => ({ window, target: { state } })),
        });
        expect(movesOf(plan).map((move) => move.window)).toEqual(windows);
      },
    );

    it('asks for the state alone, with no rectangle', () => {
      const plan = planLayout({
        operation: { kind: 'state', state: 'restore' },
        windows: [win('a', rect(1, 2, 3, 4))],
        monitors: [MAIN],
      });
      expect(movesOf(plan).map((move) => Object.keys(move.target))).toEqual([['state']]);
    });
  });

  describe('a snap', () => {
    it('puts each window in the part of its own monitor, at the work area and not at the whole of it', () => {
      const onMain = win('main-window', rect(100, 100, 800, 600));
      const onLeft = win('left-window', rect(-1500, 200, 500, 400));
      const plan = planLayout({
        operation: { kind: 'snap', where: 'right' },
        windows: [onLeft, onMain],
        monitors: [MAIN, LEFT],
      });
      expect(movesOf(plan)).toEqual([
        { window: onLeft, target: { rect: rect(-960, 40, 960, 1000) } },
        { window: onMain, target: { rect: rect(960, 0, 960, 1040) } },
      ]);
    });

    it('snaps a window that is maximized like any other, and one that is off every monitor to the nearest', () => {
      const maximized = win('max', rect(0, 0, 1920, 1040), { state: 'maximized' });
      const lost = win('lost', rect(-9000, 100, 400, 300));
      expect(
        rectsOf(
          planLayout({
            operation: { kind: 'snap', where: 'bottom-left' },
            windows: [maximized, lost],
            monitors: [MAIN, LEFT],
          }),
        ),
      ).toEqual([rect(0, 520, 960, 520), rect(-1920, 540, 960, 500)]);
    });

    it.each(SNAPS)('gives a window that can be sized the part %s', (where) => {
      const plan = planLayout({
        operation: { kind: 'snap', where },
        windows: [win('a', rect(100, 100, 800, 600))],
        monitors: [MAIN, LEFT],
      });
      expect(rectsOf(plan)).toEqual([SNAPS_ON_FULL_HD[where]]);
    });

    describe('a window that cannot be sized', () => {
      const snapped = (where: Snap, frame: Rect, monitors: Monitor[] = [MAIN, LEFT]): Rect[] =>
        rectsOf(
          planLayout({
            operation: { kind: 'snap', where },
            windows: [win('fixed', frame, { resizable: false })],
            monitors,
          }),
        );

      it('keeps its size and is put in the middle of the part, rounded down', () => {
        expect(snapped('left', rect(100, 100, 500, 401))).toEqual([rect(230, 319, 500, 401)]);
        expect(snapped('center', rect(100, 100, 1152, 728))).toEqual([rect(384, 156, 1152, 728)]);
      });

      it('is put in the middle of the part of the work area of its own monitor', () => {
        expect(snapped('top-left', rect(-1500, 300, 300, 200))).toEqual([
          rect(-1590, 190, 300, 200),
        ]);
      });

      it('starts at the top-left of the part when it is larger than the part', () => {
        expect(snapped('left', rect(100, 100, 1000, 500))).toEqual([rect(0, 0, 1000, 500)]);
        expect(snapped('top-left', rect(100, 100, 1000, 600))).toEqual([rect(0, 0, 1000, 600)]);
      });

      it('is moved inside the work area when the part would let it stick out', () => {
        expect(snapped('right', rect(100, 100, 1000, 500))).toEqual([rect(920, 0, 1000, 500)]);
        expect(snapped('right-third', rect(100, 100, 800, 600))).toEqual([rect(1120, 0, 800, 600)]);
        expect(snapped('bottom-right', rect(100, 100, 1000, 600))).toEqual([
          rect(920, 440, 1000, 600),
        ]);
      });

      it('starts at the top-left of the work area when it is larger than the work area itself', () => {
        expect(snapped('center', rect(100, 100, 2200, 1200))).toEqual([rect(0, 0, 2200, 1200)]);
        expect(snapped('bottom-right', rect(100, 100, 2200, 1200))).toEqual([
          rect(0, 0, 2200, 1200),
        ]);
        expect(snapped('center', rect(-1500, 100, 2200, 1200))).toEqual([
          rect(-1920, 40, 2200, 1200),
        ]);
      });

      it('starts at the edge of the work area on the axis where it is larger, and is moved inside on the other', () => {
        expect(snapped('center', rect(100, 100, 2000, 500))).toEqual([rect(0, 156, 2000, 500)]);
      });

      it('is a window like any other when it can be sized, next to one that cannot', () => {
        const free = win('free', rect(100, 100, 400, 300));
        const fixed = win('fixed', rect(200, 200, 400, 300), { resizable: false });
        expect(
          rectsOf(
            planLayout({
              operation: { kind: 'snap', where: 'left-third' },
              windows: [free, fixed],
              monitors: [MAIN],
            }),
          ),
        ).toEqual([rect(0, 0, 640, 1040), rect(120, 370, 400, 300)]);
      });
    });
  });

  describe('a move to another monitor', () => {
    const A = monitor('a', rect(0, 0, 1920, 1080), { primary: true, work: rect(0, 0, 1920, 1040) });
    const B = monitor('b', rect(1920, 0, 2560, 1440), {
      work: rect(1920, 0, 2560, 1400),
      dpi: 144,
    });

    const moved = (
      to: MonitorTarget,
      windows: ArrangeableWindow[],
      monitors: Monitor[] = [A, B],
    ): Rect[] => rectsOf(planLayout({ operation: { kind: 'monitor', to }, windows, monitors }));

    const planned = (
      to: MonitorTarget,
      windows: ArrangeableWindow[],
      monitors: Monitor[] = [A, B],
    ): LayoutPlan => planLayout({ operation: { kind: 'monitor', to }, windows, monitors });

    it('keeps the place and the size that the window has in the work area, as fractions of it', () => {
      expect(moved('next', [win('w', rect(480, 260, 960, 520))])).toEqual([
        rect(2560, 350, 1280, 700),
      ]);
      expect(moved('next', [win('w', rect(2560, 350, 1280, 700))], [B, A])).toEqual([
        rect(480, 260, 960, 520),
      ]);
    });

    it('goes to the same monitor, next or previous, when there are two', () => {
      const w = win('w', rect(480, 260, 960, 520));
      expect(moved('previous', [w])).toEqual(moved('next', [w]));
      expect(moved('previous', [w], [B, A])).toEqual([rect(2560, 350, 1280, 700)]);
    });

    describe('to a monitor at a side, to the second one and to the last one', () => {
      const onA = win('w', rect(480, 260, 960, 520));
      const onB = win('w', rect(2560, 350, 1280, 700));

      it('goes to the monitor on the right from the left one, and to the monitor on the left from the right one', () => {
        expect(moved('right', [onA], [B, A])).toEqual([rect(2560, 350, 1280, 700)]);
        expect(moved('left', [onB], [B, A])).toEqual([rect(480, 260, 960, 520)]);
        expect(moved('right', [onA])).toEqual(moved('next', [onA]));
        expect(moved('left', [onB])).toEqual(moved('previous', [onB]));
      });

      it('is refused, and does not go round to the other end, when there is no monitor on that side', () => {
        expect(planned('left', [onA], [B, A])).toEqual(failure('no-monitor-that-way'));
        expect(planned('right', [onB], [B, A])).toEqual(failure('no-monitor-that-way'));
      });

      it('goes to the second monitor and to the last one, from either of two monitors', () => {
        expect(moved('second', [onA], [B, A])).toEqual([rect(2560, 350, 1280, 700)]);
        expect(moved('last', [onA], [B, A])).toEqual([rect(2560, 350, 1280, 700)]);
        // A window that is on the monitor that it is asked to go to stays where it is.
        expect(moved('second', [onB], [B, A])).toEqual([onB.frame]);
        expect(moved('last', [onB], [B, A])).toEqual([onB.frame]);
      });

      it('says of a window that is on the monitor that it is asked to go to that it stays, so that nothing is asked of Windows for it, and not of one that goes', () => {
        const maximized = win('max', rect(1920, 0, 1920, 1040), { state: 'maximized' });
        for (const to of ['second', 'last'] as const) {
          const plan = planLayout({
            operation: { kind: 'monitor', to },
            windows: [maximized, onA],
            monitors: [B, A],
          });
          expect(movesOf(plan).map((move) => move.stays)).toEqual([true, undefined]);
        }
      });
    });

    it('rounds each number to the nearest whole one, and a half up', () => {
      expect(moved('next', [win('w', rect(100, 50, 801, 333))])).toEqual([
        rect(2053, 67, 1068, 448),
      ]);
      expect(moved('next', [win('w', rect(1950, 100, 402, 300))])).toEqual([
        rect(23, 74, 302, 223),
      ]);
    });

    it('moves a window back inside the work area when it would stick out', () => {
      expect(moved('next', [win('w', rect(1700, 100, 400, 300))])).toEqual([
        rect(3947, 135, 533, 404),
      ]);
      expect(moved('next', [win('w', rect(-100, -50, 300, 200))])).toEqual([
        rect(1920, 0, 400, 269),
      ]);
    });

    it('takes the work area and not the whole monitor, and the work area of the monitor that it comes from', () => {
      const bottomBar = monitor('c', rect(0, 0, 1000, 1000), { work: rect(0, 0, 1000, 900) });
      const topBar = monitor('d', rect(1000, 0, 1000, 1000), { work: rect(1000, 100, 1000, 900) });
      expect(moved('next', [win('w', rect(0, 0, 500, 450))], [bottomBar, topBar])).toEqual([
        rect(1000, 100, 500, 450),
      ]);
      expect(moved('next', [win('w', rect(1000, 100, 500, 450))], [topBar, bottomBar])).toEqual([
        rect(0, 0, 500, 450),
      ]);
    });

    it('reduces the size to the work area when the window is larger than it', () => {
      expect(moved('next', [win('w', rect(1500, 100, 3000, 900))], [B, A])).toEqual([
        rect(0, 74, 1920, 669),
      ]);
    });

    it('gives a window that is maximized the whole work area of the monitor, whatever its frame is', () => {
      const frame = rect(-30, -30, 1980, 1100);
      expect(moved('next', [win('w', frame, { state: 'maximized' })])).toEqual([B.work]);
      expect(moved('next', [win('w', frame, { state: 'maximized' })], [B, A])).toEqual([B.work]);
      expect(moved('next', [win('w', frame, { state: 'maximized', resizable: false })])).toEqual([
        B.work,
      ]);
      const onB = win('w', rect(2000, 0, 2400, 1400), { state: 'maximized' });
      expect(moved('next', [onB])).toEqual([A.work]);
    });

    it('keeps the size of a window that cannot be sized, and scales only where it is', () => {
      const fixed = (frame: Rect): ArrangeableWindow => win('w', frame, { resizable: false });
      expect(moved('next', [fixed(rect(480, 260, 300, 200))])).toEqual([rect(2560, 350, 300, 200)]);
      expect(moved('next', [fixed(rect(1700, 100, 400, 300))])).toEqual([
        rect(4080, 135, 400, 300),
      ]);
      expect(moved('next', [fixed(rect(2000, 200, 2000, 1200))], [B, A])).toEqual([
        rect(0, 0, 2000, 1200),
      ]);
    });

    describe('with three monitors in a row', () => {
      const L = monitor('l', rect(0, 0, 1920, 1080), { work: rect(0, 0, 1920, 1040) });
      const M = monitor('m', rect(1920, 0, 2560, 1440), { work: rect(1920, 0, 2560, 1400) });
      const R = monitor('r', rect(4480, 0, 1366, 768), { work: rect(4480, 0, 1366, 728) });
      const onL = win('on-l', rect(100, 100, 800, 600), { state: 'maximized' });
      const onM = win('on-m', rect(2000, 100, 800, 600), { state: 'maximized' });
      const onR = win('on-r', rect(4500, 100, 800, 600), { state: 'maximized' });
      const onEach = [onL, onM, onR];

      it('goes from the left one to the middle one to the right one, and from the right one round to the left one', () => {
        expect(moved('next', onEach, [R, L, M])).toEqual([M.work, R.work, L.work]);
      });

      it('goes the other way for the previous one, and from the left one round to the right one', () => {
        expect(moved('previous', onEach, [M, R, L])).toEqual([R.work, L.work, M.work]);
      });

      it('goes to the monitor on the right from each of the first two, and is refused on the right one, whatever order the monitors are given in', () => {
        expect(moved('right', [onL], [R, L, M])).toEqual([M.work]);
        expect(moved('right', [onM], [M, R, L])).toEqual([R.work]);
        expect(planned('right', [onR], [L, M, R])).toEqual(failure('no-monitor-that-way'));
      });

      it('goes to the monitor on the left from each of the last two, and is refused on the left one, whatever order the monitors are given in', () => {
        expect(moved('left', [onR], [M, R, L])).toEqual([M.work]);
        expect(moved('left', [onM], [R, L, M])).toEqual([L.work]);
        expect(planned('left', [onL], [L, M, R])).toEqual(failure('no-monitor-that-way'));
      });

      it('is refused as a whole when one of the windows has no monitor on that side', () => {
        expect(planned('right', onEach, [L, M, R])).toEqual(failure('no-monitor-that-way'));
        expect(planned('left', onEach, [L, M, R])).toEqual(failure('no-monitor-that-way'));
        expect(moved('right', [onL, onM], [L, M, R])).toEqual([M.work, R.work]);
      });

      it('goes to the second monitor, in the order from the left, from each of the three', () => {
        expect(moved('second', onEach, [R, L, M])).toEqual([M.work, M.work, M.work]);
        expect(moved('second', onEach, [M, R, L])).toEqual([M.work, M.work, M.work]);
      });

      it('goes to the last monitor, in the order from the left, from each of the three', () => {
        expect(moved('last', onEach, [R, L, M])).toEqual([R.work, R.work, R.work]);
        expect(moved('last', onEach, [M, L, R])).toEqual([R.work, R.work, R.work]);
      });

      it('scales between monitors of other sizes, with a half going up', () => {
        const window = win('w', rect(2560, 350, 1280, 700));
        expect(moved('next', [window], [L, M, R])).toEqual([rect(4822, 182, 683, 364)]);
        expect(moved('previous', [window], [L, M, R])).toEqual([rect(480, 260, 960, 520)]);
        expect(moved('right', [window], [L, M, R])).toEqual([rect(4822, 182, 683, 364)]);
        expect(moved('left', [window], [L, M, R])).toEqual([rect(480, 260, 960, 520)]);
        expect(moved('last', [window], [L, M, R])).toEqual([rect(4822, 182, 683, 364)]);
      });
    });

    describe('with monitors that are not in a row', () => {
      const top = monitor('top', rect(0, 0, 1920, 1080), { work: rect(0, 0, 1920, 1040) });
      const bottom = monitor('bottom', rect(0, 1080, 1920, 1080), {
        work: rect(0, 1080, 1920, 1040),
      });
      const side = monitor('side', rect(2000, 0, 1920, 1080), { work: rect(2000, 0, 1920, 1040) });
      const maxOn = (frame: Rect): ArrangeableWindow => win('w', frame, { state: 'maximized' });
      const onTop = maxOn(rect(100, 100, 400, 300));
      const onBottom = maxOn(rect(100, 1200, 400, 300));
      const onSide = maxOn(rect(2100, 100, 400, 300));

      it('does not take a monitor that is above or below for one on the left or on the right', () => {
        expect(planned('right', [onTop], [bottom, top])).toEqual(failure('no-monitor-that-way'));
        expect(planned('left', [onBottom], [bottom, top])).toEqual(failure('no-monitor-that-way'));
        expect(planned('right', [onBottom], [bottom, top])).toEqual(failure('no-monitor-that-way'));
        expect(planned('left', [onTop], [bottom, top])).toEqual(failure('no-monitor-that-way'));
        // They are still the second and the last, in the order from the left and then from the top.
        expect(moved('second', [onTop], [bottom, top])).toEqual([bottom.work]);
        expect(moved('last', [onBottom], [bottom, top])).toEqual([bottom.work]);
      });

      it('goes to the monitor on the side, with a gap between them or none, and to the nearest of those that are on it', () => {
        expect(moved('right', [onTop], [bottom, side, top])).toEqual([side.work]);
        expect(moved('right', [onBottom], [bottom, side, top])).toEqual([side.work]);
        // Of the two on its left, the one that is beside it and not the one that is below that.
        expect(moved('left', [onSide], [bottom, side, top])).toEqual([top.work]);
        expect(moved('left', [onSide], [top, side, bottom])).toEqual([top.work]);
      });

      it('goes to the one of two monitors on its side that is first in the order when they are as near', () => {
        const above = monitor('above', rect(2000, -540, 1920, 1080), {
          work: rect(2000, -540, 1920, 1080),
        });
        const below = monitor('below', rect(2000, 540, 1920, 1080), {
          work: rect(2000, 540, 1920, 1080),
        });
        const onLeft = maxOn(rect(100, 100, 400, 300));
        expect(moved('right', [onLeft], [below, above, top])).toEqual([above.work]);
        expect(moved('right', [onLeft], [top, below, above])).toEqual([above.work]);
      });

      it('does not take a monitor that lies only partly beside another for one on its side', () => {
        const lower = monitor('lower', rect(500, 1080, 1920, 1080), {
          work: rect(500, 1080, 1920, 1040),
        });
        expect(planned('right', [onTop], [top, lower])).toEqual(failure('no-monitor-that-way'));
        expect(planned('left', [maxOn(rect(600, 1200, 400, 300))], [top, lower])).toEqual(
          failure('no-monitor-that-way'),
        );
      });

      it('goes to the monitor that is beside it, and not to the one that comes first in the order, when it is on the lower row', () => {
        const lowSide = monitor('low-side', rect(2000, 1080, 1920, 1080), {
          work: rect(2000, 1080, 1920, 1040),
        });
        expect(moved('left', [maxOn(rect(2100, 1200, 400, 300))], [top, bottom, lowSide])).toEqual([
          bottom.work,
        ]);
        expect(moved('left', [maxOn(rect(2100, 1200, 400, 300))], [lowSide, bottom, top])).toEqual([
          bottom.work,
        ]);
      });

      it('goes to the monitor on its side whose centre is the nearest, and not to the one that starts nearest', () => {
        const wide = monitor('wide', rect(0, 0, 3840, 1080), { work: rect(0, 0, 3840, 1040) });
        const small = monitor('small', rect(1000, 1080, 500, 1080), {
          work: rect(1000, 1080, 500, 1040),
        });
        const far = monitor('far', rect(3840, 0, 1920, 1080), { work: rect(3840, 0, 1920, 1040) });
        const onFar = maxOn(rect(4000, 100, 400, 300));
        expect(moved('left', [onFar], [small, wide, far])).toEqual([wide.work]);
        expect(moved('left', [onFar], [far, wide, small])).toEqual([wide.work]);
      });

      it('goes to the nearest monitor on its side by the middle of its height too, when the monitors are of other heights', () => {
        const tall = monitor('tall', rect(0, 0, 1920, 2160), { work: rect(0, 0, 1920, 2120) });
        const below = monitor('below', rect(0, 2160, 1920, 1080), {
          work: rect(0, 2160, 1920, 1040),
        });
        const high = monitor('high', rect(4000, 1000, 1920, 1080), {
          work: rect(4000, 1000, 1920, 1040),
        });
        const onHigh = maxOn(rect(4100, 1100, 400, 300));
        expect(moved('left', [onHigh], [high, below, tall])).toEqual([tall.work]);
        expect(moved('left', [onHigh], [tall, below, high])).toEqual([tall.work]);
      });

      it('does not take a monitor whose centre is on the edge for one that lies beyond it, and takes one whose centre is a pixel beyond', () => {
        const lowered = (x: number): Monitor =>
          monitor('lowered', rect(x, 1080, 1920, 1080), { work: rect(x, 1080, 1920, 1040) });
        expect(planned('right', [onTop], [top, lowered(960)])).toEqual(
          failure('no-monitor-that-way'),
        );
        expect(planned('left', [onTop], [top, lowered(-960)])).toEqual(
          failure('no-monitor-that-way'),
        );
        expect(moved('right', [onTop], [top, lowered(961)])).toEqual([lowered(961).work]);
        expect(moved('left', [onTop], [top, lowered(-961)])).toEqual([lowered(-961).work]);
      });
    });

    it('orders the monitors from the left first, then from the top, then by name', () => {
      const top = monitor('top', rect(0, 0, 1920, 1080), { work: rect(0, 0, 1920, 1040) });
      const bottom = monitor('bottom', rect(0, 1080, 1920, 1080), {
        work: rect(0, 1080, 1920, 1040),
      });
      const maxOn = (frame: Rect): ArrangeableWindow => win('w', frame, { state: 'maximized' });
      expect(moved('next', [maxOn(rect(100, 100, 400, 300))], [bottom, top])).toEqual([
        bottom.work,
      ]);
      expect(moved('next', [maxOn(rect(100, 1200, 400, 300))], [bottom, top])).toEqual([top.work]);

      const p = monitor('p', rect(0, 0, 1000, 800));
      const q = monitor('q', rect(1000, 2000, 1000, 800));
      const r = monitor('r', rect(2000, 1000, 1000, 800));
      const onEach = [
        maxOn(rect(100, 100, 400, 300)),
        maxOn(rect(1100, 2100, 400, 300)),
        maxOn(rect(2100, 1100, 400, 300)),
      ];
      expect(moved('next', onEach, [r, p, q])).toEqual([q.work, r.work, p.work]);
      expect(moved('previous', onEach, [p, q, r])).toEqual([r.work, p.work, q.work]);

      const first = monitor('first', rect(0, 0, 1000, 1000), { work: rect(0, 0, 1000, 960) });
      const second = monitor('second', rect(0, 0, 1000, 1000), { work: rect(0, 40, 1000, 960) });
      expect(moved('next', [maxOn(rect(100, 100, 400, 300))], [second, first])).toEqual([
        first.work,
      ]);
      expect(moved('next', [maxOn(rect(100, 100, 400, 300))], [first, second])).toEqual([
        second.work,
      ]);
    });

    it('orders three monitors that are at the same distance from the left from the top to the bottom, whatever order they are given in', () => {
      const row = (index: number): Monitor =>
        monitor(`row-${String(index)}`, rect(0, index * 1080, 1920, 1080), {
          work: rect(0, index * 1080, 1920, 1040),
        });
      const top = row(0);
      const middle = row(1);
      const bottom = row(2);
      const onMiddle = win('w', rect(100, 1200, 400, 300), { state: 'maximized' });
      expect(moved('next', [onMiddle], [bottom, top, middle])).toEqual([bottom.work]);
      expect(moved('previous', [onMiddle], [bottom, top, middle])).toEqual([top.work]);
      expect(moved('next', [onMiddle], [middle, bottom, top])).toEqual([bottom.work]);
    });

    it('orders three monitors that are at the same place by their names', () => {
      const place = (name: string, top: number): Monitor =>
        monitor(name, rect(0, 0, 1000, 1000), { work: rect(0, top, 1000, 900) });
      const a = place('a', 0);
      const b = place('b', 50);
      const c = place('c', 100);
      const w = win('w', rect(100, 100, 400, 300), { state: 'maximized' });
      // The monitor that holds the window is the first of those that are given; the next one is the next name.
      expect(moved('next', [w], [b, a, c])).toEqual([c.work]);
      expect(moved('previous', [w], [b, a, c])).toEqual([a.work]);
    });

    it('gives a window at least one pixel, however small the window is and however much smaller the monitor is', () => {
      const big = monitor('big', rect(0, 0, 4000, 2000));
      const small = monitor('small', rect(4000, 0, 1000, 500));
      expect(moved('next', [win('w', rect(100, 100, 1, 1))], [big, small])).toEqual([
        rect(4025, 25, 1, 1),
      ]);
    });

    it('moves a window that is on no monitor from the nearest one', () => {
      const lost = win('lost', rect(5000, 100, 200, 200), { state: 'maximized' });
      expect(moved('next', [lost])).toEqual([A.work]);
      expect(moved('previous', [lost])).toEqual([A.work]);
      expect(
        moved('next', [win('far', rect(-3000, 100, 200, 200), { state: 'maximized' })]),
      ).toEqual([B.work]);
    });

    it('is not possible with one monitor, and not with none', () => {
      const w = win('w', rect(100, 100, 400, 300));
      for (const to of ['next', 'previous', 'left', 'right', 'second', 'last'] as const) {
        expect(
          planLayout({ operation: { kind: 'monitor', to }, windows: [w], monitors: [A] }),
        ).toEqual(failure('one-monitor'));
        expect(
          planLayout({ operation: { kind: 'monitor', to }, windows: [w], monitors: [] }),
        ).toEqual(failure('no-monitor'));
      }
    });
  });

  describe('a tiling', () => {
    const FULL_HD = monitor('full-hd', rect(0, 0, 1920, 1080), { work: rect(0, 0, 1920, 1040) });
    const ODD = monitor('odd', rect(0, 0, 1001, 503));
    const SOUTH_WEST = monitor('south-west', rect(-1920, 0, 1920, 1080), {
      work: rect(-1920, 40, 1920, 1000),
    });

    const some = (count: number, extra: Partial<ArrangeableWindow> = {}): ArrangeableWindow[] =>
      Array.from({ length: count }, (_unused, index) =>
        win(`w${String(index + 1)}`, rect(10 * index, 10 * index, 400, 300), extra),
      );

    const tiled = (how: Tile, windows: ArrangeableWindow[], monitors: Monitor[]): LayoutPlan =>
      planLayout({ operation: { kind: 'tile', how }, windows, monitors });

    describe('side by side', () => {
      it('gives each window a column of the whole height, in the order of the windows', () => {
        expect(rectsOf(tiled('side-by-side', some(1), [FULL_HD]))).toEqual([
          rect(0, 0, 1920, 1040),
        ]);
        expect(rectsOf(tiled('side-by-side', some(2), [FULL_HD]))).toEqual(
          row(0, 0, 1040, 960, 960),
        );
        expect(rectsOf(tiled('side-by-side', some(3), [FULL_HD]))).toEqual(
          row(0, 0, 1040, 640, 640, 640),
        );
        expect(rectsOf(tiled('side-by-side', some(4), [FULL_HD]))).toEqual(
          row(0, 0, 1040, 480, 480, 480, 480),
        );
      });

      it('gives what is left over to the last column, so that no pixel is lost', () => {
        expect(rectsOf(tiled('side-by-side', some(2), [ODD]))).toEqual(row(0, 0, 503, 500, 501));
        expect(rectsOf(tiled('side-by-side', some(3), [ODD]))).toEqual(
          row(0, 0, 503, 333, 333, 335),
        );
        expect(rectsOf(tiled('side-by-side', some(4), [ODD]))).toEqual(
          row(0, 0, 503, 250, 250, 250, 251),
        );
      });

      it('starts at the work area, wherever it is', () => {
        expect(rectsOf(tiled('side-by-side', some(3), [SOUTH_WEST]))).toEqual(
          row(-1920, 40, 1000, 640, 640, 640),
        );
      });

      it('takes four windows and no more', () => {
        expect(tiled('side-by-side', some(4), [FULL_HD]).ok).toBe(true);
        expect(tiled('side-by-side', some(5), [FULL_HD])).toEqual(failure('too-many'));
      });

      it('needs a column of 100 pixels each', () => {
        const narrow = (width: number): Monitor => monitor('narrow', rect(0, 0, width, 1000));
        expect(tiled('side-by-side', some(4), [narrow(400)]).ok).toBe(true);
        expect(tiled('side-by-side', some(4), [narrow(399)])).toEqual(failure('too-many'));
        expect(tiled('side-by-side', some(1), [narrow(100)]).ok).toBe(true);
        expect(tiled('side-by-side', some(1), [narrow(99)])).toEqual(failure('too-many'));
        expect(tiled('side-by-side', some(2), [monitor('flat', rect(0, 0, 1000, 59))])).toEqual(
          failure('too-many'),
        );
        expect(tiled('side-by-side', some(2), [monitor('flat', rect(0, 0, 1000, 60))]).ok).toBe(
          true,
        );
      });
    });

    describe('stacked', () => {
      it('gives each window a row of the whole width, in the order of the windows', () => {
        expect(rectsOf(tiled('stacked', some(1), [FULL_HD]))).toEqual([rect(0, 0, 1920, 1040)]);
        expect(rectsOf(tiled('stacked', some(2), [FULL_HD]))).toEqual(column(0, 0, 1920, 520, 520));
        expect(rectsOf(tiled('stacked', some(3), [FULL_HD]))).toEqual(
          column(0, 0, 1920, 346, 346, 348),
        );
        expect(rectsOf(tiled('stacked', some(4), [FULL_HD]))).toEqual(
          column(0, 0, 1920, 260, 260, 260, 260),
        );
      });

      it('gives what is left over to the last row, so that no pixel is lost', () => {
        expect(rectsOf(tiled('stacked', some(2), [ODD]))).toEqual(column(0, 0, 1001, 251, 252));
        expect(rectsOf(tiled('stacked', some(3), [ODD]))).toEqual(
          column(0, 0, 1001, 167, 167, 169),
        );
        expect(rectsOf(tiled('stacked', some(4), [ODD]))).toEqual(
          column(0, 0, 1001, 125, 125, 125, 128),
        );
      });

      it('starts at the work area, wherever it is', () => {
        expect(rectsOf(tiled('stacked', some(2), [SOUTH_WEST]))).toEqual(
          column(-1920, 40, 1920, 500, 500),
        );
      });

      it('takes four windows and no more', () => {
        expect(tiled('stacked', some(4), [FULL_HD]).ok).toBe(true);
        expect(tiled('stacked', some(5), [FULL_HD])).toEqual(failure('too-many'));
      });

      it('needs a row of 60 pixels each', () => {
        const flat = (height: number): Monitor => monitor('flat', rect(0, 0, 1000, height));
        expect(tiled('stacked', some(4), [flat(240)]).ok).toBe(true);
        expect(tiled('stacked', some(4), [flat(239)])).toEqual(failure('too-many'));
        expect(tiled('stacked', some(2), [monitor('narrow', rect(0, 0, 99, 1000))])).toEqual(
          failure('too-many'),
        );
      });
    });

    describe('a grid', () => {
      const shapes: [number, Rect[]][] = [
        [1, row(0, 0, 503, 1001)],
        [2, row(0, 0, 503, 500, 501)],
        [3, [...row(0, 0, 251, 500, 501), ...row(0, 251, 252, 1001)]],
        [4, [...row(0, 0, 251, 500, 501), ...row(0, 251, 252, 500, 501)]],
        [5, [...row(0, 0, 251, 333, 333, 335), ...row(0, 251, 252, 500, 501)]],
        [6, [...row(0, 0, 251, 333, 333, 335), ...row(0, 251, 252, 333, 333, 335)]],
        [
          7,
          [
            ...row(0, 0, 167, 333, 333, 335),
            ...row(0, 167, 167, 333, 333, 335),
            ...row(0, 334, 169, 1001),
          ],
        ],
        [
          8,
          [
            ...row(0, 0, 167, 333, 333, 335),
            ...row(0, 167, 167, 333, 333, 335),
            ...row(0, 334, 169, 500, 501),
          ],
        ],
        [
          9,
          [
            ...row(0, 0, 167, 333, 333, 335),
            ...row(0, 167, 167, 333, 333, 335),
            ...row(0, 334, 169, 333, 333, 335),
          ],
        ],
      ];

      it.each(shapes)(
        'fills row by row, and a row that holds fewer windows shares the whole width: %i windows',
        (count, expected) => {
          expect(rectsOf(tiled('grid', some(count), [ODD]))).toEqual(expected);
        },
      );

      it('has the rows and the columns of a square for four and nine windows on any monitor', () => {
        expect(rectsOf(tiled('grid', some(4), [FULL_HD]))).toEqual([
          ...row(0, 0, 520, 960, 960),
          ...row(0, 520, 520, 960, 960),
        ]);
        expect(rectsOf(tiled('grid', some(9), [FULL_HD]))).toEqual([
          ...row(0, 0, 346, 640, 640, 640),
          ...row(0, 346, 346, 640, 640, 640),
          ...row(0, 692, 348, 640, 640, 640),
        ]);
      });

      it('starts at the work area, wherever it is', () => {
        expect(rectsOf(tiled('grid', some(4), [SOUTH_WEST]))).toEqual([
          ...row(-1920, 40, 500, 960, 960),
          ...row(-1920, 540, 500, 960, 960),
        ]);
      });

      it('takes nine windows and no more', () => {
        expect(tiled('grid', some(9), [FULL_HD]).ok).toBe(true);
        expect(tiled('grid', some(10), [FULL_HD])).toEqual(failure('too-many'));
      });

      it('needs a cell of 100 by 60 pixels, as small as any of the cells is', () => {
        const sized = (width: number, height: number): Monitor =>
          monitor('sized', rect(0, 0, width, height));
        expect(tiled('grid', some(4), [sized(200, 120)]).ok).toBe(true);
        expect(tiled('grid', some(4), [sized(199, 120)])).toEqual(failure('too-many'));
        expect(tiled('grid', some(3), [sized(199, 120)])).toEqual(failure('too-many'));
        expect(tiled('grid', some(4), [sized(200, 119)])).toEqual(failure('too-many'));
        expect(tiled('grid', some(6), [sized(300, 120)]).ok).toBe(true);
        expect(tiled('grid', some(6), [sized(299, 120)])).toEqual(failure('too-many'));
        expect(tiled('grid', some(9), [sized(300, 180)]).ok).toBe(true);
        expect(tiled('grid', some(9), [sized(300, 179)])).toEqual(failure('too-many'));
        expect(tiled('grid', some(7), [sized(300, 179)])).toEqual(failure('too-many'));
      });
    });

    describe('a cascade', () => {
      it('gives every window 70% of the work area, each one step from the one before, at 96 dpi', () => {
        const cells = rectsOf(tiled('cascade', some(3), [FULL_HD]));
        expect(cells).toEqual([
          rect(0, 0, 1344, 728),
          rect(32, 32, 1344, 728),
          rect(64, 64, 1344, 728),
        ]);
        const eight = rectsOf(tiled('cascade', some(8), [FULL_HD]));
        expect(eight.map((cell) => [cell.x, cell.y])).toEqual(
          Array.from({ length: 8 }, (_unused, index) => [32 * index, 32 * index]),
        );
      });

      it('takes a step that is scaled with the dpi of the monitor, at least one pixel', () => {
        const at = (dpi: number): Rect[] =>
          rectsOf(tiled('cascade', some(3), [monitor('m', rect(0, 0, 3840, 2120), { dpi })]));
        expect(at(192).map((cell) => cell.x)).toEqual([0, 64, 128]);
        expect(at(120).map((cell) => cell.x)).toEqual([0, 40, 80]);
        expect(at(110).map((cell) => cell.y)).toEqual([0, 37, 74]);
        expect(at(96).map((cell) => cell.x)).toEqual([0, 32, 64]);
        expect(at(1).map((cell) => cell.x)).toEqual([0, 1, 2]);
        expect(at(192)[0]).toEqual(rect(0, 0, 2688, 1484));
      });

      it('holds a window back from the edge that it would stick out of, on that axis only', () => {
        const small = monitor('small', rect(0, 0, 1000, 600), { dpi: 192 });
        expect(rectsOf(tiled('cascade', some(8), [small]))).toEqual([
          rect(0, 0, 700, 420),
          rect(64, 64, 700, 420),
          rect(128, 128, 700, 420),
          rect(192, 180, 700, 420),
          rect(256, 180, 700, 420),
          rect(300, 180, 700, 420),
          rect(300, 180, 700, 420),
          rect(300, 180, 700, 420),
        ]);
      });

      it('starts at the work area, wherever it is', () => {
        expect(rectsOf(tiled('cascade', some(2), [SOUTH_WEST]))).toEqual([
          rect(-1920, 40, 1344, 700),
          rect(-1888, 72, 1344, 700),
        ]);
      });

      it('takes eight windows and no more', () => {
        expect(tiled('cascade', some(8), [FULL_HD]).ok).toBe(true);
        expect(tiled('cascade', some(9), [FULL_HD])).toEqual(failure('too-many'));
      });

      it('needs windows of 100 by 60 pixels', () => {
        expect(tiled('cascade', some(2), [monitor('m', rect(0, 0, 143, 1000))]).ok).toBe(true);
        expect(tiled('cascade', some(2), [monitor('m', rect(0, 0, 142, 1000))])).toEqual(
          failure('too-many'),
        );
        expect(tiled('cascade', some(2), [monitor('m', rect(0, 0, 1000, 86))]).ok).toBe(true);
        expect(tiled('cascade', some(2), [monitor('m', rect(0, 0, 1000, 85))])).toEqual(
          failure('too-many'),
        );
      });

      it('takes the dpi of the monitor of the first window', () => {
        const dense = monitor('dense', rect(0, 0, 1920, 1080), { dpi: 192 });
        const sparse = monitor('sparse', rect(1920, 0, 1920, 1080), { dpi: 96 });
        const windows = [
          win('on-dense', rect(100, 100, 400, 300)),
          win('on-sparse', rect(2100, 100, 400, 300)),
        ];
        expect(rectsOf(tiled('cascade', windows, [sparse, dense])).map((cell) => cell.x)).toEqual([
          0, 64,
        ]);
        expect(
          rectsOf(tiled('cascade', [...windows].reverse(), [dense, sparse])).map((cell) => cell.x),
        ).toEqual([1920, 1952]);
      });
    });

    describe('every layout', () => {
      it.each([
        ['side-by-side', rect(0, 0, 1920, 1040)],
        ['stacked', rect(0, 0, 1920, 1040)],
        ['grid', rect(0, 0, 1920, 1040)],
        ['cascade', rect(0, 0, 1344, 728)],
      ] as const)(
        'gives a window that is alone the whole work area, or 70% of it: %s',
        (how, expected) => {
          expect(rectsOf(tiled(how, some(1), [FULL_HD]))).toEqual([expected]);
        },
      );

      it('puts all the windows on the monitor of the first one, wherever the others are', () => {
        const windows = [
          win('on-left', rect(-1500, 100, 400, 300)),
          win('on-main', rect(100, 100, 400, 300)),
          win('on-main-too', rect(200, 100, 400, 300)),
        ];
        expect(rectsOf(tiled('grid', windows, [MAIN, LEFT]))).toEqual([
          ...row(-1920, 40, 500, 960, 960),
          ...row(-1920, 540, 500, 1920),
        ]);
        expect(rectsOf(tiled('grid', [...windows].reverse(), [MAIN, LEFT]))).toEqual([
          ...row(0, 0, 520, 960, 960),
          ...row(0, 520, 520, 1920),
        ]);
      });

      it('does not count a window that is minimized, and the first one is the first that is not', () => {
        const windows = [
          win('hidden', rect(100, 100, 400, 300), { state: 'minimized' }),
          win('on-left', rect(-1500, 100, 400, 300)),
          win('on-main', rect(100, 100, 400, 300)),
        ];
        expect(rectsOf(tiled('side-by-side', windows, [MAIN, LEFT]))).toEqual(
          row(-1920, 40, 1000, 960, 960),
        );
        expect(tiled('side-by-side', some(5, { state: 'minimized' }), [MAIN])).toEqual(
          failure('no-windows'),
        );
        expect(
          tiled('side-by-side', [...some(4), ...some(5, { state: 'minimized' })], [MAIN]).ok,
        ).toBe(true);
      });

      it('has no plan without a monitor', () => {
        expect(tiled('grid', some(2), [])).toEqual(failure('no-monitor'));
      });
    });

    describe('a window that cannot be sized', () => {
      const fixed = (id: string, width: number, height: number): ArrangeableWindow =>
        win(id, rect(10, 10, width, height), { resizable: false });
      const free = (id: string): ArrangeableWindow => win(id, rect(10, 10, 400, 300));

      it('keeps its size in a grid: in the middle of its cell when it fits there, rounded down', () => {
        const plan = tiled(
          'grid',
          [fixed('a', 400, 300), fixed('b', 1000, 300), free('c'), fixed('d', 960, 520)],
          [FULL_HD],
        );
        expect(rectsOf(plan)).toEqual([
          rect(280, 110, 400, 300),
          rect(920, 0, 1000, 300),
          rect(0, 520, 960, 520),
          rect(960, 520, 960, 520),
        ]);
        expect(
          rectsOf(tiled('grid', [fixed('a', 401, 301)], [monitor('m', rect(0, 0, 1000, 600))])),
        ).toEqual([rect(299, 149, 401, 301)]);
      });

      it('keeps its size side by side: in the middle of its column, or at the top of it', () => {
        const plan = tiled(
          'side-by-side',
          [free('a'), fixed('b', 500, 1000), fixed('c', 700, 100)],
          [FULL_HD],
        );
        expect(rectsOf(plan)).toEqual([
          rect(0, 0, 640, 1040),
          rect(710, 20, 500, 1000),
          rect(1220, 0, 700, 100),
        ]);
      });

      it('keeps its size stacked: in the middle of its row, or at the left of it', () => {
        const plan = tiled('stacked', [fixed('a', 600, 300), fixed('b', 600, 700)], [FULL_HD]);
        expect(rectsOf(plan)).toEqual([rect(660, 110, 600, 300), rect(0, 340, 600, 700)]);
      });

      it('keeps its size in a cascade, at the place of the cascade and not in the middle of it', () => {
        expect(rectsOf(tiled('cascade', [free('a'), fixed('b', 500, 400)], [FULL_HD]))).toEqual([
          rect(0, 0, 1344, 728),
          rect(32, 32, 500, 400),
        ]);
        const small = monitor('small', rect(0, 0, 1000, 600), { dpi: 192 });
        expect(
          rectsOf(tiled('cascade', [free('a'), free('b'), fixed('c', 900, 500)], [small]))[2],
        ).toEqual(rect(100, 100, 900, 500));
      });

      it('starts at the top-left of the work area when it is larger than the work area, in a grid', () => {
        expect(rectsOf(tiled('grid', [fixed('a', 2500, 1500), free('b')], [FULL_HD]))).toEqual([
          rect(0, 0, 2500, 1500),
          rect(960, 0, 960, 1040),
        ]);
      });
    });
  });
});

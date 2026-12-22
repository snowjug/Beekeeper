import { describe, expect, it } from 'vitest';
import { snapRect } from '@shared/hive/tools/windows/layout';
import { SNAPS, type Monitor, type Rect } from '@shared/hive/tools/windows/types';
import {
  captureItems,
  programsLeftOut,
  slotOf,
  SLOT_TOLERANCE,
} from '@shared/hive/tools/workspaces/capture';
import { MAX_ITEMS, shownApp } from '@shared/hive/tools/workspaces/model';
import { property, type Random } from '../../../../support/property';

const rect = (x: number, y: number, width: number, height: number): Rect => ({
  x,
  y,
  width,
  height,
});

const monitor = (id: string, bounds: Rect, work: Rect = bounds): Monitor => ({
  id,
  primary: id === 'main',
  bounds,
  work,
  dpi: 96,
});

const MAIN = monitor('main', rect(0, 0, 1920, 1080), rect(0, 0, 1920, 1040));
const SIDE = monitor('side', rect(1920, 0, 2560, 1440), rect(1920, 0, 2560, 1400));

describe('where a window is on the work area of its monitor', () => {
  it('is the place that it was snapped to, for every place and for a few work areas', () => {
    for (const work of [
      rect(0, 0, 1920, 1040),
      rect(1920, 0, 2560, 1400),
      rect(-1280, 40, 1280, 680),
      rect(0, 0, 1001, 503),
    ]) {
      for (const snap of SNAPS) {
        expect(slotOf(snapRect(work, snap), work), `${snap} of ${JSON.stringify(work)}`).toBe(snap);
      }
    }
  });

  property(
    'is the place that it was snapped to whatever the work area is',
    (random: Random) => {
      const work = rect(
        random.int(-3000, 3000),
        random.int(-2000, 2000),
        random.int(800, 5000),
        random.int(500, 3000),
      );
      const snap = random.pick(SNAPS);
      const found = slotOf(snapRect(work, snap), work);
      if (found !== snap) {
        throw new Error(`${snap} of ${JSON.stringify(work)} was taken for ${String(found)}`);
      }
    },
    { runs: 150 },
  );

  it('is still the place when the frame is a little off on every side, as a window that keeps a size of its own is', () => {
    const work = rect(0, 0, 1920, 1040);
    const left = snapRect(work, 'left');
    const across = Math.floor(work.width * SLOT_TOLERANCE);
    const down = Math.floor(work.height * SLOT_TOLERANCE);
    expect(slotOf(rect(left.x + across, left.y, left.width - across, left.height), work)).toBe(
      'left',
    );
    expect(slotOf(rect(left.x, left.y + down, left.width, left.height - down), work)).toBe('left');
    expect(slotOf(rect(left.x, left.y, left.width + across, left.height + down), work)).toBe(
      'left',
    );
  });

  it('is none when the frame is further off than that, or is not a place at all', () => {
    const work = rect(0, 0, 1920, 1040);
    const left = snapRect(work, 'left');
    const off = Math.ceil(work.width * SLOT_TOLERANCE) + 12;
    expect(slotOf(rect(left.x + off, left.y, left.width, left.height), work)).toBeNull();
    expect(slotOf(rect(100, 100, 700, 500), work)).toBeNull();
    expect(slotOf(work, work)).toBeNull();
    expect(slotOf(rect(0, 0, 0, 0), work)).toBeNull();
  });

  it('is none for a frame that is on another monitor than the work area that it is given', () => {
    const left = snapRect(MAIN.work, 'left');
    expect(slotOf(left, SIDE.work)).toBeNull();
  });

  it('keeps the tolerance small: a half and a two-thirds are never taken for each other', () => {
    expect(SLOT_TOLERANCE).toBeGreaterThan(0);
    expect(SLOT_TOLERANCE).toBeLessThanOrEqual(0.03);
  });
});

describe('the workspace that the windows on the screen make', () => {
  const window = (app: string | null, frame: Rect) => ({ app, frame });

  it('has an item for each program, the one on top first, with the place that its window is in', () => {
    const items = captureItems(
      [
        window('winword.exe', snapRect(MAIN.work, 'left')),
        window('chrome.exe', snapRect(MAIN.work, 'right')),
        window('notepad.exe', rect(200, 200, 500, 400)),
      ],
      [MAIN],
    );
    expect(items).toEqual([
      { kind: 'app', app: 'winword', slot: 'left' },
      { kind: 'app', app: 'chrome', slot: 'right' },
      { kind: 'app', app: 'notepad' },
    ]);
  });

  it('takes the place of a window on its own monitor, and not on the first', () => {
    const items = captureItems(
      [
        window('chrome', snapRect(SIDE.work, 'right-third')),
        window('code', snapRect(MAIN.work, 'left')),
      ],
      [MAIN, SIDE],
    );
    expect(items).toEqual([
      { kind: 'app', app: 'chrome', slot: 'right-third' },
      { kind: 'app', app: 'code', slot: 'left' },
    ]);
  });

  it('has one item for a program that has two windows, from the one on top', () => {
    const items = captureItems(
      [
        window('chrome', snapRect(MAIN.work, 'left')),
        window('Chrome.exe', snapRect(MAIN.work, 'right')),
        window('code', rect(10, 10, 800, 600)),
      ],
      [MAIN],
    );
    expect(items).toEqual([
      { kind: 'app', app: 'chrome', slot: 'left' },
      { kind: 'app', app: 'code' },
    ]);
  });

  it('leaves out a window of a program that cannot be told, and keeps no place for a window that is not on a monitor', () => {
    const items = captureItems(
      [
        window(null, snapRect(MAIN.work, 'left')),
        window('', rect(0, 0, 900, 900)),
        window('code', rect(9000, 9000, 400, 300)),
      ],
      [],
    );
    expect(items).toEqual([{ kind: 'app', app: 'code' }]);
  });

  it('has at most as many items as a workspace can hold, the ones on top, and counts the programs that did not fit', () => {
    const windows = Array.from({ length: 12 }, (_unused, index) =>
      window(`app${String(index)}`, rect(index * 10, 0, 500, 400)),
    );
    const items = captureItems(windows, [MAIN]);
    expect(items).toHaveLength(MAX_ITEMS);
    expect(items.map((item) => (item.kind === 'app' ? item.app : ''))).toEqual(
      Array.from({ length: MAX_ITEMS }, (_unused, index) => `app${String(index)}`),
    );
    expect(programsLeftOut(windows, items)).toBe(12 - MAX_ITEMS);
  });

  it('counts a program with two windows once, and a program that no workspace can hold not at all', () => {
    const windows = [
      ...Array.from({ length: MAX_ITEMS }, (_unused, index) =>
        window(`app${String(index)}`, rect(index * 10, 0, 500, 400)),
      ),
      window('extra', rect(0, 0, 500, 400)),
      window('extra.exe', rect(5, 5, 500, 400)),
      window('a:b', rect(9, 9, 500, 400)),
    ];
    expect(programsLeftOut(windows, captureItems(windows, [MAIN]))).toBe(1);
    expect(programsLeftOut([], [])).toBe(0);
  });

  it('has nothing when there is no window, and never a title', () => {
    expect(captureItems([], [MAIN])).toEqual([]);
    const withTitle = { app: 'word', frame: rect(0, 0, 900, 700), title: 'Secret plan.docx' };
    expect(JSON.stringify(captureItems([withTitle], [MAIN]))).not.toContain('Secret');
  });

  it('keeps the name of a program as the person knows it: without ".exe", in lower case, and no path', () => {
    const items = captureItems(
      [
        window('C:\\Program Files\\Word\\WINWORD.EXE', rect(0, 0, 900, 700)),
        window('Calc.EXE', rect(0, 0, 400, 500)),
      ],
      [MAIN],
    );
    expect(items).toEqual([
      { kind: 'app', app: 'winword' },
      { kind: 'app', app: 'calc' },
    ]);
  });

  it('keeps the whole name of a file that a shorter one would take for another program, and leaves out one that would be kept without the spaces in front of it', () => {
    const items = captureItems(
      [
        window('tool.exe.exe', rect(0, 0, 900, 700)),
        window('tool.exe', rect(10, 10, 900, 700)),
        window(' word.exe', rect(20, 20, 900, 700)),
      ],
      [MAIN],
    );
    expect(items).toEqual([
      { kind: 'app', app: 'tool.exe.exe' },
      { kind: 'app', app: 'tool' },
    ]);
    // What is shown, and what the windows of a started program are found by, is still that file.
    expect(items.map((item) => (item.kind === 'app' ? shownApp(item.app) : ''))).toEqual([
      'tool.exe.exe',
      'tool',
    ]);
  });
});

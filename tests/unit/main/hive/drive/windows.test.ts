import { describe, expect, it } from 'vitest';
import { contains, overlaps, pixelAt, sameProbed, topAt } from '@main/hive/drive/windows';
import { win } from './fakeWindows';

const SCREEN = { x: 0, y: 0, width: 1920, height: 1080 };

describe('where a place of a picture is on the screen', () => {
  it('maps the corners of the picture to the corners of the screen, and the middle to the middle', () => {
    expect(pixelAt({ x: 0, y: 0 }, SCREEN)).toEqual({ x: 0, y: 0 });
    expect(pixelAt({ x: 1, y: 1 }, SCREEN)).toEqual({ x: 1919, y: 1079 });
    expect(pixelAt({ x: 0.5, y: 0.5 }, SCREEN)).toEqual({ x: 960, y: 540 });
  });

  it('follows a screen that does not start at the corner (a monitor on the left has negative pixels)', () => {
    const left = { x: -1280, y: 0, width: 1280, height: 1024 };
    expect(pixelAt({ x: 0, y: 0 }, left)).toEqual({ x: -1280, y: 0 });
    expect(pixelAt({ x: 1, y: 1 }, left)).toEqual({ x: -1, y: 1023 });
  });

  it('never goes outside the screen it was given, for a place on the edge', () => {
    const odd = { x: 100, y: 50, width: 7, height: 3 };
    for (const x of [0, 0.5, 1]) {
      const pixel = pixelAt({ x, y: x }, odd);
      expect(contains(odd, pixel)).toBe(true);
    }
  });
});

describe('which window covers a pixel', () => {
  const front = win('notepad', 'Front', { x: 100, y: 100, width: 300, height: 200 });
  const back = win('mail', 'Back', { x: 0, y: 0, width: 800, height: 600 });
  const windows = [front, back];

  it('takes the one on top where two cover it, and the one behind where only it does', () => {
    expect(topAt(windows, { x: 150, y: 150 })).toBe(front);
    expect(topAt(windows, { x: 500, y: 500 })).toBe(back);
  });

  it('takes none where none covers it, and counts the far edge as outside', () => {
    expect(topAt(windows, { x: 900, y: 700 })).toBeNull();
    expect(contains(front.bounds, { x: 400, y: 150 })).toBe(false);
    expect(contains(front.bounds, { x: 399, y: 299 })).toBe(true);
    expect(topAt([], { x: 1, y: 1 })).toBeNull();
  });

  it('goes through a window that lets every click through, as a click does: the one beneath gets it', () => {
    const overlay = win(
      'overlay',
      'Overlay',
      { x: 0, y: 0, width: 800, height: 600 },
      {
        clickThrough: true,
      },
    );
    expect(topAt([overlay, front, back], { x: 150, y: 150 })).toBe(front);
    expect(topAt([overlay, back], { x: 500, y: 500 })).toBe(back);
    expect(topAt([overlay], { x: 500, y: 500 })).toBeNull();
  });

  it('says whether two rectangles share a pixel, and not when they only touch', () => {
    expect(overlaps(front.bounds, back.bounds)).toBe(true);
    expect(
      overlaps({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }),
    ).toBe(false);
    expect(
      overlaps({ x: 0, y: 0, width: 10, height: 10 }, { x: 9, y: 9, width: 10, height: 10 }),
    ).toBe(true);
    expect(
      overlaps({ x: 0, y: 0, width: 10, height: 10 }, { x: 50, y: 50, width: 5, height: 5 }),
    ).toBe(false);
  });
});

describe('whether it is the very same window', () => {
  const window = win('notepad', 'Untitled', SCREEN);

  it('is when it has the same handle, process, program, title and owner', () => {
    expect(sameProbed(window, { ...window })).toBe(true);
  });

  it.each([
    ['another handle', { id: 'other' }],
    ['another process', { pid: 1 }],
    ['another program', { app: 'mail' }],
    ['another title', { title: 'Sign in' }],
    ['another owner', { own: true }],
    ['a program that is not known any more', { app: null }],
  ] as const)('is not with %s', (_what, change) => {
    expect(sameProbed(window, { ...window, ...change })).toBe(false);
  });
});

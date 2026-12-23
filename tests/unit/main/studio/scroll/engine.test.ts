import { describe, expect, it } from 'vitest';
import {
  SCROLL_LIMITS,
  scrollAndStitch,
  type ScrollPorts,
  type ScrollRequest,
} from '../../../../../src/main/studio/scroll/engine';
import type { Frame } from '../../../../../src/main/studio/scroll/stitch';

const WIDTH = 160;
const HEIGHT = 300;
const AREA = { x: 100, y: 50, width: WIDTH, height: HEIGHT };
const PARK = { x: 0, y: 0 };

/** A page whose every row is different: blocks of gray mixed from the row and the column. */
function document(rows: number): Buffer {
  const data = Buffer.alloc(rows * WIDTH * 4, 0xff);
  const mix = (value: number): number => {
    let mixed = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
    mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b);
    return (mixed ^ (mixed >>> 16)) >>> 24;
  };
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < WIDTH; x += 8) {
      const at = (y * WIDTH + x) * 4;
      data.fill(mix(y * 4096 + (x >> 3) + 1), at, at + 8 * 4);
    }
  }
  return data;
}

interface FakeOptions {
  rows?: number;
  perNotch?: number;
  /** More notches at once scroll further, as an accelerating list does. */
  acceleration?: number;
  /** The page moves this much of the way at each look until it arrives, as smooth scrolling does. */
  smooth?: number;
  onWheel?: (fake: Fake, turn: number) => void;
}

interface Fake {
  ports: ScrollPorts;
  at: number;
  cursor: { x: number; y: number };
  covered: boolean;
  turns: number[];
}

function fakeWindow(options: FakeOptions = {}): Fake {
  const { rows = 1500, perNotch = 40, acceleration = 1, smooth } = options;
  const page = document(rows);
  let shown = 0;
  const fake: Fake = {
    at: 0,
    cursor: { x: 640, y: 480 },
    covered: false,
    turns: [],
    ports: {
      onTop: () => Promise.resolve(!fake.covered),
      grab: () => {
        shown = smooth
          ? shown + Math.sign(fake.at - shown) * Math.min(Math.abs(fake.at - shown), smooth)
          : fake.at;
        const data = Buffer.alloc(HEIGHT * WIDTH * 4, 0xff);
        page.copy(data, 0, shown * WIDTH * 4, Math.min(rows, shown + HEIGHT) * WIDTH * 4);
        return Promise.resolve<Frame>({ width: WIDTH, height: HEIGHT, data });
      },
      cursor: () => ({ ...fake.cursor }),
      moveCursor: (point) => {
        fake.cursor = { ...point };
      },
      wheel: (notches) => {
        fake.turns.push(notches);
        const size = Math.abs(notches) > 1 ? acceleration : 1;
        fake.at = Math.max(0, Math.min(rows - HEIGHT, fake.at - notches * perNotch * size));
        options.onWheel?.(fake, fake.turns.length);
        return true;
      },
      sleep: () => Promise.resolve(),
    },
  };
  return fake;
}

const request = (signal = new AbortController().signal): ScrollRequest => ({
  area: AREA,
  park: PARK,
  signal,
});

const same = (frame: Frame, rows: number): boolean =>
  frame.height === rows && frame.data.equals(document(rows));

describe('scroll capture', () => {
  it('scrolls to the end of the page and gives it whole, in bigger steps once it knows how far a notch goes', async () => {
    const fake = fakeWindow();
    const result = await scrollAndStitch(fake.ports, request());
    expect(result).toMatchObject({ end: 'end', scrolled: 1200 });
    expect(same(result.frame, 1500)).toBe(true);
    expect(fake.turns[0]).toBe(-1);
    // 40 % of 300 rows at 40 rows a notch: three notches.
    expect(fake.turns[1]).toBe(-3);
    // The pointer is put back where the user had it.
    expect(fake.cursor).toEqual({ x: 640, y: 480 });
  });

  it('waits for smooth scrolling to come to rest before it looks', async () => {
    const fake = fakeWindow({ rows: 900, smooth: 17 });
    const result = await scrollAndStitch(fake.ports, request());
    expect(result.end).toBe('end');
    expect(same(result.frame, 900)).toBe(true);
  });

  it('stops when the user presses Esc, and keeps what it has', async () => {
    const stop = new AbortController();
    const fake = fakeWindow({ onWheel: (_fake, turn) => turn === 3 && stop.abort() });
    const result = await scrollAndStitch(fake.ports, request(stop.signal));
    expect(result.end).toBe('stopped');
    expect(result.scrolled).toBeGreaterThan(0);
    expect(same(result.frame, HEIGHT + result.scrolled)).toBe(true);
  });

  it('stops when the user moves the mouse', async () => {
    let moved = false;
    const fake = fakeWindow();
    const sleep = fake.ports.sleep.bind(fake.ports);
    fake.ports.sleep = (ms) => {
      if (fake.turns.length === 2 && !moved && ms > 50) {
        moved = true;
        fake.cursor = { x: 700, y: 300 };
      }
      return sleep(ms);
    };
    const result = await scrollAndStitch(fake.ports, request());
    expect(result.end).toBe('mouse');
    expect(fake.turns).toHaveLength(2);
    expect(fake.cursor).toEqual({ x: 640, y: 480 });
  });

  it('stops when another window comes over it', async () => {
    const fake = fakeWindow({ onWheel: (window, turn) => turn === 2 && (window.covered = true) });
    const result = await scrollAndStitch(fake.ports, request());
    expect(result.end).toBe('covered');
    expect(fake.turns).toHaveLength(2);
  });

  it('says that nothing moved when there is nothing to scroll', async () => {
    const fake = fakeWindow({ rows: HEIGHT });
    const result = await scrollAndStitch(fake.ports, request());
    expect(result).toMatchObject({ end: 'end', scrolled: 0 });
    expect(same(result.frame, HEIGHT)).toBe(true);
  });

  it('backs up and takes smaller steps when a page leaps past what was shown', async () => {
    const fake = fakeWindow({ acceleration: 3 });
    const result = await scrollAndStitch(fake.ports, request());
    expect(fake.turns).toContain(3);
    expect(result.end).toBe('end');
    expect(same(result.frame, 1500)).toBe(true);
  });

  it('gives up where the next picture does not go on from the last', async () => {
    const fake = fakeWindow({ rows: 4000, perNotch: 700 });
    const result = await scrollAndStitch(fake.ports, request());
    expect(result).toMatchObject({ end: 'lost', scrolled: 0 });
  });

  it('ends a page without end after so many steps, or so many rows', async () => {
    const steps = await scrollAndStitch(
      fakeWindow({ rows: 10_000, perNotch: 100 }).ports,
      request(),
    );
    expect(steps).toMatchObject({ end: 'limit', scrolled: SCROLL_LIMITS.steps * 100 });
    const rows = await scrollAndStitch(
      fakeWindow({ rows: 25_000, perNotch: 260 }).ports,
      request(),
    );
    expect(rows.end).toBe('limit');
    expect(rows.frame.height).toBeGreaterThanOrEqual(SCROLL_LIMITS.height);
    expect(rows.frame.height).toBeLessThan(SCROLL_LIMITS.height + HEIGHT);
  }, 30_000);
});

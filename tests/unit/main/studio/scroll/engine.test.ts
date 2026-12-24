import { describe, expect, it } from 'vitest';
import {
  SCROLL_LIMITS,
  scrollAndStitch,
  type ScrollPorts,
  type ScrollRequest,
} from '../../../../../src/main/studio/scroll/engine';
import type { Frame } from '../../../../../src/main/studio/scroll/stitch';
import { pageRows, WIDTH } from './page';

const HEIGHT = 300;
const AREA = { x: 100, y: 50, width: WIDTH, height: HEIGHT };
const PARK = { x: 0, y: 0 };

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
  held: boolean;
  turns: number[];
}

function fakeWindow(options: FakeOptions = {}): Fake {
  const { rows = 1500, perNotch = 40, acceleration = 1, smooth } = options;
  const page = pageRows(rows);
  let shown = 0;
  const fake: Fake = {
    at: 0,
    cursor: { x: 640, y: 480 },
    covered: false,
    held: false,
    turns: [],
    ports: {
      reaches: () => Promise.resolve(!fake.covered),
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
      pressed: () => fake.held,
      wheel: (notches) => {
        fake.turns.push(notches);
        const size = Math.abs(notches) > 1 ? acceleration : 1;
        const by = Math.round(notches * perNotch * size);
        fake.at = Math.max(0, Math.min(rows - HEIGHT, fake.at - by));
        options.onWheel?.(fake, fake.turns.length);
        return true;
      },
      sleep: () => Promise.resolve(),
    },
  };
  return fake;
}

const request = (signal = new AbortController().signal, maxHeight = 20_000): ScrollRequest => ({
  area: AREA,
  park: PARK,
  signal,
  notch: 40,
  maxHeight,
});

const same = (frame: Frame, rows: number): boolean =>
  frame.height === rows && frame.data.equals(pageRows(rows));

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
    // The pointer stays where the user has taken it.
    expect(fake.cursor).toEqual({ x: 700, y: 300 });
  });

  it('stops when another window comes over it', async () => {
    const fake = fakeWindow({ onWheel: (window, turn) => turn === 2 && (window.covered = true) });
    const result = await scrollAndStitch(fake.ports, request());
    expect(result.end).toBe('covered');
    expect(fake.turns).toHaveLength(2);
  });

  it('stops when a key or a button is held, and turns the wheel no more', async () => {
    const fake = fakeWindow({ onWheel: (window, turn) => turn === 2 && (window.held = true) });
    const result = await scrollAndStitch(fake.ports, request());
    expect(result.end).toBe('mouse');
    expect(fake.turns).toHaveLength(2);
  });

  it('leaves the pointer to the user who takes it while the wheel turns', async () => {
    const fake = fakeWindow({
      onWheel: (window, turn) => turn === 2 && (window.cursor = { x: 30, y: 400 }),
    });
    const result = await scrollAndStitch(fake.ports, request());
    expect(result.end).toBe('mouse');
    expect(fake.cursor).toEqual({ x: 30, y: 400 });
    // What the last turn brought is kept.
    expect(same(result.frame, HEIGHT + result.scrolled)).toBe(true);
    expect(result.scrolled).toBe(160);
  });

  it('turns nothing more when it is stopped while it looks at the window', async () => {
    const stop = new AbortController();
    const fake = fakeWindow();
    const reaches = fake.ports.reaches.bind(fake.ports);
    fake.ports.reaches = async (point) => {
      if (fake.turns.length === 2) stop.abort();
      return reaches(point);
    };
    const result = await scrollAndStitch(fake.ports, request(stop.signal));
    expect(result.end).toBe('stopped');
    expect(fake.turns).toHaveLength(2);
  });

  it('backs nothing up once the wheel no longer reaches the window', async () => {
    const fake = fakeWindow({ rows: 9000, perNotch: 4000 });
    const reaches = fake.ports.reaches.bind(fake.ports);
    fake.ports.reaches = async (point) => fake.turns.length === 0 && reaches(point);
    const result = await scrollAndStitch(fake.ports, request());
    expect(result.end).toBe('covered');
    expect(fake.turns).toEqual([-1]);
  });

  it('leaves the pointer with the user who takes it while the capture stops', async () => {
    const stop = new AbortController();
    const fake = fakeWindow();
    fake.ports.sleep = (ms) => {
      if (fake.turns.length === 1 && ms === 100) {
        fake.cursor = { x: 720, y: 320 };
        stop.abort();
      }
      return Promise.resolve();
    };
    const result = await scrollAndStitch(fake.ports, request(stop.signal));
    expect(result.end).toBe('stopped');
    expect(fake.cursor).toEqual({ x: 720, y: 320 });
  });

  it('leaves the pointer with the user who takes it as the page ends', async () => {
    let waits = 0;
    const fake = fakeWindow();
    fake.ports.sleep = (ms) => {
      if (ms === 700) waits += 1;
      // The last look at the page that no longer moves.
      if (waits === 2 && ms === 70) fake.cursor = { x: 720, y: 320 };
      return Promise.resolve();
    };
    const result = await scrollAndStitch(fake.ports, request());
    expect(result.end).toBe('end');
    expect(fake.cursor).toEqual({ x: 720, y: 320 });
  });

  it('turns nothing where the pointer cannot be told', async () => {
    const fake = fakeWindow();
    fake.ports.cursor = () => null;
    const result = await scrollAndStitch(fake.ports, request());
    expect(result.end).toBe('covered');
    expect(fake.turns).toEqual([]);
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

  it('takes parts of a notch where a whole one leaps a screen', async () => {
    const fake = fakeWindow({ rows: 3000, perNotch: 400 });
    const result = await scrollAndStitch(fake.ports, request(undefined, 1500));
    expect(fake.turns.slice(0, 3)).toEqual([-1, 1, -0.5]);
    expect(result.end).toBe('limit');
    expect(same(result.frame, 1500)).toBe(true);
  });

  it('gives up where the next picture does not go on from the last', async () => {
    const fake = fakeWindow({ rows: 9000, perNotch: 4000 });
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
    // Some 160 steps of pixel work, which coverage on a busy machine slows several times over.
  }, 90_000);
});

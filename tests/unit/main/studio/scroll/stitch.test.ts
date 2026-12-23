import { Resvg } from '@resvg/resvg-js';
import { describe, expect, it } from 'vitest';
import { movement, Stitcher, type Frame } from '../../../../../src/main/studio/scroll/stitch';
import { pageRows, WIDTH as NARROW } from './page';

/** A picture of `svg` as Windows gives one: BGRA rows, top first. */
function render(width: number, height: number, body: string): Frame {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#ffffff"/>${body}</svg>`;
  const rendered = new Resvg(svg, { font: { loadSystemFonts: true } }).render();
  const data = Buffer.from(rendered.pixels);
  for (let at = 0; at < data.length; at += 4) {
    [data[at], data[at + 2]] = [data[at + 2]!, data[at]!];
  }
  return { width: rendered.width, height: rendered.height, data };
}

const text = (x: number, y: number, value: string, size = 16): string =>
  `<text x="${x}" y="${y}" font-family="sans-serif" font-size="${size}" fill="#111111">${value}</text>`;

const WIDTH = 640;
const VIEW = { height: 480, top: 56, bottom: 40, side: 120, bar: 14 };
/** The content of the page: numbered lines that are each different, as in a document. */
const LINES = 90;
const LINE = 24;
const page = render(
  WIDTH - VIEW.side - VIEW.bar,
  LINES * LINE,
  Array.from({ length: LINES }, (_, at) =>
    text(
      12,
      at * LINE + 17,
      `Line ${String(at + 1).padStart(3, '0')} of the report, part ${(at * 7919) % 101}`,
    ),
  ).join(''),
);
const header = render(
  WIDTH,
  VIEW.top,
  `<rect width="100%" height="100%" fill="#1f2937"/><text x="16" y="34" font-size="20" fill="#ffffff">Quarterly report</text>`,
);
const footer = render(
  WIDTH,
  VIEW.bottom,
  `<rect width="100%" height="100%" fill="#374151"/><text x="16" y="26" font-size="14" fill="#ffffff">Accept cookies</text>`,
);
const side = render(
  VIEW.side,
  VIEW.height,
  `<rect width="100%" height="100%" fill="#e5e7eb"/>${[
    'Home',
    'Reports',
    'Team',
    'Billing',
    'Help',
    'Alerts',
    'Files',
    'Calls',
  ]
    .map((word, at) => text(16, 40 + at * 36, word))
    .join('')}`,
);

/** Draws `part` rows [from, from + count) into `frame` at x, y. */
function put(frame: Frame, part: Frame, x: number, y: number, from = 0, count = part.height): void {
  for (let row = 0; row < count; row += 1) {
    if (y + row >= frame.height) return;
    part.data.copy(
      frame.data,
      ((y + row) * frame.width + x) * 4,
      (from + row) * part.width * 4,
      (from + row + 1) * part.width * 4,
    );
  }
}

interface Chrome {
  header?: boolean;
  footer?: boolean;
  side?: boolean;
  bar?: boolean;
}

/** What the window shows with the page scrolled down by `at` rows. */
function screenshot(at: number, chrome: Chrome = {}): Frame {
  const frame = render(WIDTH, VIEW.height, '');
  const top = chrome.header ? VIEW.top : 0;
  const bottom = chrome.footer ? VIEW.bottom : 0;
  const x = chrome.side ? VIEW.side : 0;
  const shown = VIEW.height - top;
  put(frame, page, x, top, at, Math.min(shown, page.height - at));
  if (chrome.side) put(frame, side, 0, 0);
  if (chrome.header) put(frame, header, 0, 0);
  if (chrome.footer) put(frame, footer, 0, VIEW.height - bottom);
  if (chrome.bar) {
    const thumb = Math.round((at / (page.height - shown)) * (shown - 60));
    for (let row = top; row < VIEW.height - bottom; row += 1) {
      const color = row - top >= thumb && row - top < thumb + 60 ? 0x88 : 0xf0;
      frame.data.fill(
        Buffer.from([color, color, color, 0xff]),
        (row * WIDTH + WIDTH - VIEW.bar) * 4,
        (row + 1) * WIDTH * 4,
      );
    }
  }
  return frame;
}

/** The pixels of rows [from, to) and columns [left, right) as one string of a hash, for comparing. */
function rows(frame: Frame, from: number, to: number, left = 0, right = frame.width): Buffer {
  return Buffer.concat(
    Array.from({ length: to - from }, (_, index) => {
      const y = from + index;
      return frame.data.subarray((y * frame.width + left) * 4, (y * frame.width + right) * 4);
    }),
  );
}

function stitch(
  positions: readonly number[],
  chrome: Chrome = {},
): { stitcher: Stitcher; statuses: string[] } {
  const stitcher = new Stitcher(screenshot(positions[0]!, chrome));
  const statuses = positions.slice(1).map((at) => stitcher.add(screenshot(at, chrome)).status);
  return { stitcher, statuses };
}

describe('how the content moved between two frames', () => {
  it('is the number of rows that the page was scrolled by, below what stays in place', () => {
    const moved = movement(
      screenshot(0, { header: true, footer: true }),
      screenshot(130, { header: true, footer: true }),
    );
    expect(moved).toMatchObject({ offset: 130 });
    expect(moved!.top).toBeGreaterThanOrEqual(VIEW.top);
    expect(moved!.bottom).toBeGreaterThanOrEqual(VIEW.bottom);
  });

  it('is no rows when nothing moved, also while a caret blinks', () => {
    const still = screenshot(300);
    const blink = screenshot(300);
    for (let y = 200; y < 216; y += 1)
      blink.data.fill(0, (y * WIDTH + 90) * 4, (y * WIDTH + 92) * 4);
    expect(movement(still, blink)).toMatchObject({ offset: 0 });
  });

  it('is told of nothing that was not there before', () => {
    expect(
      movement(screenshot(0), render(WIDTH, VIEW.height, text(30, 200, 'Another page', 40))),
    ).toBeNull();
    expect(movement(screenshot(0), screenshot(700))).toBeNull();
  });

  it('survives the small differences that smooth scrolling leaves', () => {
    const next = screenshot(96);
    for (let at = 0; at < next.data.length; at += 4)
      next.data[at] = Math.min(255, next.data[at]! + ((at / 4) % 3));
    expect(movement(screenshot(0), next)).toMatchObject({ offset: 96 });
  });
});

describe('what only looks like a scroll bar or a page that stood still', () => {
  it('keeps marks at the right edge that are not a scroll bar', () => {
    const page = pageRows(1000);
    for (let y = 0; y < 1000; y += 1) {
      for (let x = NARROW - 40; x < NARROW; x += 1) {
        // A badge every 300 rows: one leaves the top of the window as the next comes in at its bottom.
        const badge = x >= NARROW - 32 && x < NARROW - 8 && y % 300 >= 50 && y % 300 < 66;
        page.writeUInt32LE(badge ? 0xff202020 : 0xffffffff, (y * NARROW + x) * 4);
      }
    }
    const view = (at: number, height = 300): Frame => ({
      width: NARROW,
      height,
      data: Buffer.from(page.subarray(at * NARROW * 4, (at + height) * NARROW * 4)),
    });
    const stitcher = new Stitcher(view(0));
    expect(stitcher.add(view(100), 100)).toEqual({ status: 'moved', offset: 100 });
    expect(stitcher.result().data.readUInt32LE((350 * NARROW + NARROW - 16) * 4)).toBe(0xff202020);
    // Blocks at rows 40 and 500: after a scroll of 200, the second shows lower than the first did.
    for (let y = 0; y < 1000; y += 1) {
      const block = (y >= 40 && y < 60) || (y >= 500 && y < 520);
      for (let x = NARROW - 32; x < NARROW - 8; x += 1) {
        page.writeUInt32LE(block ? 0xff202020 : 0xffffffff, (y * NARROW + x) * 4);
      }
    }
    const blocks = new Stitcher(view(0, 480));
    expect(blocks.add(view(200, 480), 200)).toEqual({ status: 'moved', offset: 200 });
    expect(blocks.result().data.readUInt32LE((505 * NARROW + NARROW - 16) * 4)).toBe(0xff202020);
    // Tall blocks at rows 10 and 480: after 320 the second shows 150 below where the first was. A thumb of 160 rows in a
    // window of 480 would have gone about 107.
    for (let y = 0; y < 1000; y += 1) {
      const block = (y >= 10 && y < 170) || (y >= 480 && y < 640);
      for (let x = NARROW - 32; x < NARROW - 8; x += 1) {
        page.writeUInt32LE(block ? 0xff202020 : 0xffffffff, (y * NARROW + x) * 4);
      }
    }
    const tall = new Stitcher(view(0, 480));
    expect(tall.add(view(320, 480), 320)).toEqual({ status: 'moved', offset: 320 });
    expect(tall.result().data.readUInt32LE((505 * NARROW + NARROW - 16) * 4)).toBe(0xff202020);
    // With the first block at 50 the movement fits a thumb well enough: only a track of its own shade says it is one.
    for (let y = 0; y < 1000; y += 1) {
      const block = (y >= 50 && y < 210) || (y >= 480 && y < 640);
      for (let x = NARROW - 32; x < NARROW - 8; x += 1) {
        page.writeUInt32LE(block ? 0xff202020 : 0xffffffff, (y * NARROW + x) * 4);
      }
    }
    const close = new Stitcher(view(0, 480));
    expect(close.add(view(320, 480), 320)).toEqual({ status: 'moved', offset: 320 });
    expect(close.result().data.readUInt32LE((505 * NARROW + NARROW - 16) * 4)).toBe(0xff202020);
    // The same blocks on a column of their own shade, on white: still only two frames.
    for (let y = 0; y < 1000; y += 1) {
      const block = (y >= 50 && y < 210) || (y >= 480 && y < 640);
      for (let x = NARROW - 60; x < NARROW; x += 1) {
        const column = x >= NARROW - 32 && x < NARROW - 8;
        const color = column ? (block ? 0xff202020 : 0xffeeeeee) : 0xffffffff;
        page.writeUInt32LE(color, (y * NARROW + x) * 4);
      }
    }
    const tinted = new Stitcher(view(0, 480));
    expect(tinted.add(view(320, 480), 320)).toEqual({ status: 'moved', offset: 320 });
    expect(tinted.result().data.readUInt32LE((505 * NARROW + NARROW - 16) * 4)).toBe(0xff202020);
  });

  it('keeps blocks of the page spaced like the steps, which look like a thumb in every frame', () => {
    // Blocks at rows 50, 480 and 910, scrolled 320 at a time: each shows 110 below the one before, as a thumb would.
    const page = pageRows(1400);
    for (let y = 0; y < 1400; y += 1) {
      for (let x = NARROW - 40; x < NARROW; x += 1) {
        const block = x >= NARROW - 32 && x < NARROW - 8 && y % 430 >= 50 && y % 430 < 210;
        page.writeUInt32LE(block ? 0xff202020 : 0xffffffff, (y * NARROW + x) * 4);
      }
    }
    const view = (at: number): Frame => ({
      width: NARROW,
      height: 480,
      data: Buffer.from(page.subarray(at * NARROW * 4, (at + 480) * NARROW * 4)),
    });
    const stitcher = new Stitcher(view(0));
    for (const at of [320, 640]) expect(stitcher.add(view(at), 320).status).toBe('moved');
    const result = stitcher.result();
    for (const y of [505, 935]) {
      expect(result.data.readUInt32LE((y * NARROW + NARROW - 16) * 4)).toBe(0xff202020);
    }
  });

  it('leaves a scroll bar on a track of the page colour out, once two steps show it is one', () => {
    const page = pageRows(1440);
    // A thumb of 160 rows that goes down by a third of what the page goes up, on white.
    const view = (at: number): Frame => {
      const data = Buffer.from(page.subarray((150 + at) * NARROW * 4, (630 + at) * NARROW * 4));
      const thumb = Math.round((150 + at) / 3);
      for (let y = 0; y < 480; y += 1) {
        for (let x = NARROW - 60; x < NARROW; x += 1) {
          const ink = x >= NARROW - 12 && x < NARROW - 3 && y >= thumb && y < thumb + 160;
          data.writeUInt32LE(ink ? 0xff888888 : 0xffffffff, (y * NARROW + x) * 4);
        }
      }
      return { width: NARROW, height: 480, data };
    };
    const stitcher = new Stitcher(view(0));
    expect(stitcher.add(view(320), 320)).toEqual({ status: 'moved', offset: 320 });
    expect(stitcher.add(view(340), 20)).toEqual({ status: 'moved', offset: 20 });
    const result = stitcher.result();
    const again = Array.from({ length: result.height }, (_, y) => y).filter(
      (y) =>
        (y < 50 || y >= 210) &&
        result.data.readUInt32LE((y * NARROW + NARROW - 8) * 4) === 0xff888888,
    );
    expect(again).toEqual([]);
  });

  it('sees the page move above a footer that fills most of the window', () => {
    const page = pageRows(1000);
    const footer = pageRows(340);
    const view = (at: number): Frame => {
      const data = Buffer.alloc(NARROW * 400 * 4);
      page.copy(data, 0, at * NARROW * 4, (at + 60) * NARROW * 4);
      footer.copy(data, 60 * NARROW * 4);
      return { width: NARROW, height: 400, data };
    };
    expect(movement(view(0), view(20), 20)).toMatchObject({ offset: 20, bottom: 340 });
  });

  it('sees a wheel step above a footer that leaves only a small strip to scroll', () => {
    const page = pageRows(1000);
    const footer = pageRows(850);
    const view = (at: number): Frame => {
      const data = Buffer.alloc(NARROW * 1000 * 4);
      page.copy(data, 0, at * NARROW * 4, (at + 150) * NARROW * 4);
      footer.copy(data, 150 * NARROW * 4);
      return { width: NARROW, height: 1000, data };
    };
    expect(movement(view(0), view(100), 100)).toMatchObject({ offset: 100 });
  });
});

describe('the long picture', () => {
  it('is the page itself, each line once, when nothing else is on the screen', () => {
    const positions = [0, 190, 395, 600, 790, 985, 1180, 1370, 1560, 1680, 1680];
    const { stitcher, statuses } = stitch(positions);
    expect(statuses).toEqual([...Array<string>(9).fill('moved'), 'still']);
    const result = stitcher.result();
    expect(result.height).toBe(1680 + VIEW.height);
    expect(
      rows(result, 0, result.height, 0, page.width).equals(rows(page, 0, 1680 + VIEW.height)),
    ).toBe(true);
  });

  it('keeps the header and the footer once, and every line once', () => {
    const chrome = { header: true, footer: true };
    const last = page.height - (VIEW.height - VIEW.top);
    const { stitcher } = stitch(
      [0, 150, 300, 450, 600, 750, 900, 1050, 1200, 1350, 1500, 1650, last, last],
      chrome,
    );
    const result = stitcher.result();
    const content = VIEW.height - VIEW.top + last - VIEW.bottom;
    expect(result.height).toBe(VIEW.top + content + VIEW.bottom);
    expect(rows(result, 0, VIEW.top).equals(rows(header, 0, VIEW.top))).toBe(true);
    expect(
      rows(result, VIEW.top, VIEW.top + content, 0, page.width).equals(rows(page, 0, content)),
    ).toBe(true);
    expect(
      rows(result, result.height - VIEW.bottom, result.height).equals(rows(footer, 0, VIEW.bottom)),
    ).toBe(true);
  });

  it('draws a side bar once, with its background below, and the page beside it whole', () => {
    const chrome = { side: true, bar: true };
    const { stitcher } = stitch([0, 170, 340, 510, 680, 850, 1020], chrome);
    const result = stitcher.result();
    expect(result.height).toBe(1020 + VIEW.height);
    expect(
      rows(result, 0, result.height, VIEW.side, VIEW.side + page.width).equals(
        rows(page, 0, result.height),
      ),
    ).toBe(true);
    const sideBackground = rows(side, VIEW.height - 1, VIEW.height);
    // Below the first screen, the side bar's words are not there again.
    for (let y = VIEW.height; y < result.height; y += 1) {
      expect(rows(result, y, y + 1, 0, VIEW.side).equals(sideBackground)).toBe(true);
    }
    // The scroll bar is drawn once too: below its thumb of the first screen, there is none.
    for (let y = 60; y < result.height; y += 1) {
      expect(result.data[(y * WIDTH + WIDTH - 2) * 4]).toBeGreaterThan(0xd0);
    }
  });

  it('keeps the end of a longer line that first comes into view beside a side bar', () => {
    // Short lines but one, far wider than the others: with a step of 170 rows it is added from rows below the overlap
    // that the side bar is found in.
    const long = render(
      WIDTH - VIEW.side - VIEW.bar,
      60 * LINE,
      Array.from({ length: 60 }, (_, at) =>
        text(
          12,
          at * LINE + 17,
          at === 20
            ? `Line 021 of the report, part 7, and then words that reach far past every other line`
            : `Line ${String(at + 1).padStart(3, '0')} of the report, part ${at % 10}`,
        ),
      ).join(''),
    );
    const view = (at: number): Frame => {
      const frame = screenshot(at, { side: true, bar: true });
      put(frame, long, VIEW.side, 0, at, VIEW.height);
      return frame;
    };
    const stitcher = new Stitcher(view(0));
    for (const at of [170, 340, 510]) expect(stitcher.add(view(at), 170).status).toBe('moved');
    const result = stitcher.result();
    expect(
      rows(result, 0, result.height, VIEW.side, VIEW.side + long.width).equals(
        rows(long, 0, result.height),
      ),
    ).toBe(true);
  });

  it('does not copy a footer that appears later into the middle', () => {
    const first = screenshot(0);
    const stitcher = new Stitcher(first);
    for (const at of [150, 300, 450, 600]) stitcher.add(screenshot(at, { footer: true }));
    const result = stitcher.result();
    const content = VIEW.height + 600 - VIEW.bottom;
    expect(result.height).toBe(content + VIEW.bottom);
    expect(rows(result, 0, content, 0, page.width).equals(rows(page, 0, content))).toBe(true);
  });

  it('loses no line under a header that appears once the page is scrolled', () => {
    const stitcher = new Stitcher(screenshot(0));
    const small = render(WIDTH, 36, '<rect width="100%" height="100%" fill="#0f766e"/>');
    for (const at of [160, 320, 480, 640]) {
      const frame = screenshot(at);
      put(frame, small, 0, 0);
      expect(stitcher.add(frame).status).toBe('moved');
    }
    const result = stitcher.result();
    expect(result.height).toBe(VIEW.height + 640);
    expect(rows(result, 0, result.height, 0, page.width).equals(rows(page, 0, result.height))).toBe(
      true,
    );
  });

  it('keeps the header once while a spinner turns in it, and every line once', () => {
    const chrome = { header: true };
    const frame = (at: number, turn: number): Frame => {
      const shown = screenshot(at, chrome);
      // A spinner at the right of the header: a different part of it is dark in every picture.
      for (let y = 16; y < 40; y += 1) {
        const from = 560 + ((turn * 7) % 24);
        for (let x = from; x < from + 8; x += 1)
          shown.data.fill(
            Buffer.from([0xee, 0xee, 0xee, 0xff]),
            (y * WIDTH + x) * 4,
            (y * WIDTH + x) * 4 + 4,
          );
      }
      return shown;
    };
    const stitcher = new Stitcher(frame(0, 0));
    [150, 300, 450, 600].forEach((at, turn) => {
      expect(stitcher.add(frame(at, turn + 1), 150)).toMatchObject({ offset: 150 });
    });
    const result = stitcher.result();
    const content = VIEW.height - VIEW.top + 600;
    expect(result.height).toBe(VIEW.top + content);
    expect(
      rows(result, VIEW.top, result.height, 0, page.width).equals(rows(page, 0, content)),
    ).toBe(true);
  });

  it('keeps a footer that takes more than half the window once, and every line once', () => {
    // A cookie banner of 260 of the 480 rows, with room above its first line.
    const banner = render(
      WIDTH,
      260,
      `<rect width="100%" height="100%" fill="#374151"/>${Array.from(
        { length: 9 },
        (_, at) =>
          `<text x="16" y="${40 + at * 25}" font-family="sans-serif" font-size="14" fill="#ffffff">Cookie choice ${at + 1}</text>`,
      ).join('')}`,
    );
    const frame = (at: number): Frame => {
      const shown = screenshot(at, { header: true });
      put(shown, banner, 0, VIEW.height - banner.height);
      return shown;
    };
    const stitcher = new Stitcher(frame(0));
    for (let at = 48; at <= 480; at += 48) {
      expect(stitcher.add(frame(at), 48)).toEqual({ status: 'moved', offset: 48 });
    }
    const result = stitcher.result();
    const content = VIEW.height - VIEW.top - banner.height + 480;
    expect(result.height).toBe(VIEW.top + content + banner.height);
    expect(
      rows(result, VIEW.top, VIEW.top + content, 0, page.width).equals(rows(page, 0, content)),
    ).toBe(true);
    expect(rows(result, VIEW.top + content, result.height).equals(rows(banner, 0, 260))).toBe(true);
  });

  it('leaves the scroll bar out of what is added, also where the rows compared miss its thumb', () => {
    // As a browser draws it at the right of a page of short lines: a thumb as long as the window is of the page, which
    // goes down by that share of what the page goes up. A long step can leave only where it was among the rows compared.
    const share = 0.178;
    const frame = (at: number): Frame => {
      const shown = screenshot(at, { header: true, footer: true });
      const thumb = VIEW.top + 6 + Math.round(at * share);
      for (let y = VIEW.top; y < VIEW.height - VIEW.bottom; y += 1) {
        const value = y >= thumb && y < thumb + 68 ? 0x8b : 0xfc;
        shown.data.fill(
          Buffer.from([value, value, value, 0xff]),
          (y * WIDTH + WIDTH - 12) * 4,
          (y * WIDTH + WIDTH - 3) * 4,
        );
      }
      return shown;
    };
    const stitcher = new Stitcher(frame(0));
    for (let at = 240; at <= 1200; at += 240) stitcher.add(frame(at), 240);
    // The last step at the end of a page is shorter: the thumb would then still show, had it moved with the page.
    stitcher.add(frame(1300), 100);
    const result = stitcher.result();
    expect(result.height).toBe(VIEW.height + 1300);
    const thumbRows = Array.from({ length: result.height }, (_, y) => y).filter(
      (y) => result.data[(y * WIDTH + WIDTH - 8) * 4] === 0x8b,
    );
    // Only where the first screen showed it.
    expect(thumbRows.filter((y) => y >= VIEW.height)).toEqual([]);
  });

  it('keeps what a side bar shows at its bottom, at the end', () => {
    const withMore = render(
      VIEW.side,
      VIEW.height,
      `<rect width="100%" height="100%" fill="#e5e7eb"/>${['Home', 'Reports']
        .map((word, at) => text(16, 40 + at * 36, word))
        .join('')}${text(16, VIEW.height - 20, 'Settings')}`,
    );
    const view = (at: number): Frame => {
      const frame = screenshot(at);
      put(frame, page, VIEW.side, 0, at, VIEW.height);
      put(frame, withMore, 0, 0);
      return frame;
    };
    const stitcher = new Stitcher(view(0));
    for (const at of [170, 340, 510]) stitcher.add(view(at), 170);
    const result = stitcher.result();
    expect(result.height).toBe(VIEW.height + 510);
    expect(
      rows(result, result.height - 40, result.height, 0, VIEW.side).equals(
        rows(withMore, VIEW.height - 40, VIEW.height),
      ),
    ).toBe(true);
  });

  it('follows rows that differ only in their numbers, without knowing the step', () => {
    const table = render(
      WIDTH,
      2000,
      Array.from({ length: 80 }, (_, at) =>
        text(20, at * 24 + 17, `row ${at + 1} | 0.00 | 0.00`),
      ).join(''),
    );
    const view = (at: number): Frame => {
      const frame = render(WIDTH, VIEW.height, '');
      put(frame, table, 0, 0, at, VIEW.height);
      return frame;
    };
    const stitcher = new Stitcher(view(0));
    expect(stitcher.add(view(100))).toMatchObject({ offset: 100 });
    expect(stitcher.add(view(220))).toMatchObject({ offset: 120 });
  });

  it('follows pale gray writing on white', () => {
    const pale = render(
      WIDTH,
      1200,
      Array.from(
        { length: 50 },
        (_, at) =>
          `<text x="20" y="${at * 24 + 17}" font-family="sans-serif" font-size="16" fill="#cfcfcf">Note ${at} of ${(at * 37) % 53}</text>`,
      ).join(''),
    );
    const view = (at: number): Frame => {
      const frame = render(WIDTH, VIEW.height, '');
      put(frame, pale, 0, 0, at, VIEW.height);
      return frame;
    };
    expect(movement(view(0), view(136))).toMatchObject({ offset: 136 });
  });

  it('counts lines that are all the same by the step that the scrolling takes', () => {
    // Every row of this table looks alike, 24 pixels apart, so that several offsets match.
    const table = render(
      WIDTH,
      2000,
      Array.from({ length: 80 }, (_, at) => text(20, at * 24 + 17, 'row | 0.00 | 0.00')).join(''),
    );
    const view = (at: number): Frame => {
      const frame = render(WIDTH, VIEW.height, '');
      put(frame, table, 0, 0, at, VIEW.height);
      return frame;
    };
    const stitcher = new Stitcher(view(0));
    for (const at of [100, 200, 300]) {
      expect(stitcher.add(view(at), 100)).toMatchObject({ offset: 100 });
    }
    expect(stitcher.result().height).toBe(VIEW.height + 300);
  });

  it('is the first frame when nothing moved', () => {
    const { stitcher, statuses } = stitch([50, 50]);
    expect(statuses).toEqual(['still']);
    expect(stitcher.result().data.equals(screenshot(50).data)).toBe(true);
    expect(stitcher.length).toBe(VIEW.height);
  });
});

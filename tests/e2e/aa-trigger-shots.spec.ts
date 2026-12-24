/**
 * What the user sees when Beekeeper is triggered, as real pixels of the Windows screen: the glow and the
 * bar, at several scales and in both themes. The pictures go to ci-out/shots/ for a person to look at;
 * what can be checked in them is checked here: the glow is one soft light with no hard edge, and no box
 * is drawn round the bar. Named to run first: the pictures are wanted even from a run that is cut off at
 * the time limit.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { expect, launchApp, openAssistant, projectRoot, speechWav, test } from './fixtures';

const SHOTS = join(projectRoot, 'ci-out', 'shots');
const GREY = '#6b6b6b';

// Real pixels of a Windows screen; BEEKEEPER_SHOTS=1 runs it elsewhere too, to debug the spec itself.
test.skip(process.platform !== 'win32' && !process.env['BEEKEEPER_SHOTS'], 'Windows screen.');

/**
 * On Windows a forced scale factor zooms the pages but takes the sizes of windows, which are in points, as pixels. A real
 * scale factor gives a window this many pixels per point; elsewhere the forced one does too.
 */
const pixelsPerPoint = (scale: number): number => (process.platform === 'win32' ? scale : 1);

/**
 * A plain window over the whole screen, so that what Beekeeper draws is all that differs between two pictures. It reaches a
 * little past the screen: at 200% its own edge left the first column of pixels lighter than the rest.
 */
async function plainBackground(app: ElectronApplication, factor = 1): Promise<void> {
  await app.evaluate(
    async ({ BrowserWindow, screen }, { colour, times }) => {
      const { x, y, width, height } = screen.getPrimaryDisplay().bounds;
      const bounds = {
        x: x - 8,
        y: y - 8,
        width: Math.ceil((width + 16) * times),
        height: Math.ceil((height + 16) * times),
      };
      const back = new BrowserWindow({
        ...bounds,
        frame: false,
        show: false,
        skipTaskbar: true,
        focusable: false,
        enableLargerThanScreen: true,
        backgroundColor: colour,
      });
      await back.loadURL(
        `data:text/html,${encodeURIComponent(`<body style="margin:0;background:${colour}">`)}`,
      );
      back.setBounds(bounds);
      back.showInactive();
    },
    { colour: GREY, times: factor },
  );
  await new Promise((done) => setTimeout(done, 500));
}

/**
 * Takes the primary screen as it is shown and keeps it under `name` in the main process. All but the "before" pictures,
 * which are only compared with, are written to ci-out/shots for a person to look at (the report takes a limited number).
 */
async function picture(app: ElectronApplication, name: string): Promise<void> {
  const png = await app.evaluate(async ({ desktopCapturer, screen }, key) => {
    const display = screen.getPrimaryDisplay();
    const thumbnailSize = {
      width: Math.round(display.size.width * display.scaleFactor),
      height: Math.round(display.size.height * display.scaleFactor),
    };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
    const source = sources.find((one) => one.display_id === String(display.id)) ?? sources[0];
    if (!source) throw new Error('No screen to take a picture of');
    const store = globalThis as unknown as { __shots?: Record<string, typeof source.thumbnail> };
    store.__shots ??= {};
    store.__shots[key] = source.thumbnail;
    return source.thumbnail.toPNG().toString('base64');
  }, name);
  if (name.endsWith('-before')) return;
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'));
}

/** How much each point (in screen pixels) changed between two kept pictures, as the largest change of a colour channel. */
async function changes(
  app: ElectronApplication,
  before: string,
  after: string,
  points: ReadonlyArray<readonly [number, number]>,
): Promise<number[]> {
  return app.evaluate(
    (_electron, { a, b, at }) => {
      const store = globalThis as unknown as {
        __shots: Record<string, { getSize: () => { width: number }; toBitmap: () => Buffer }>;
      };
      const first = store.__shots[a]!;
      const second = store.__shots[b]!;
      const { width } = second.getSize();
      const one = first.toBitmap();
      const two = second.toBitmap();
      return at.map(([x, y]) => {
        const i = (y * width + x) * 4;
        return Math.max(
          Math.abs(one[i]! - two[i]!),
          Math.abs(one[i + 1]! - two[i + 1]!),
          Math.abs(one[i + 2]! - two[i + 2]!),
        );
      });
    },
    { a: before, b: after, at: points },
  );
}

const screenPixels = (app: ElectronApplication) =>
  app.evaluate(({ screen }) => {
    const { size, scaleFactor } = screen.getPrimaryDisplay();
    return {
      width: Math.round(size.width * scaleFactor),
      height: Math.round(size.height * scaleFactor),
      scale: scaleFactor,
    };
  });

/** The size of a kept picture: with a forced scale factor, not that of the screen. */
const pictureSize = (app: ElectronApplication, name: string) =>
  app.evaluate((_electron, key) => {
    const store = globalThis as unknown as {
      __shots: Record<string, { getSize: () => { width: number; height: number } }>;
    };
    return store.__shots[key]!.getSize();
  }, name);

/** How far from the start of a line the light goes without a break. */
const litLength = (line: number[]): number => {
  const end = line.findIndex((change) => change <= 40);
  return end < 0 ? line.length : end;
};

for (const scale of [1, 1.5, 2]) {
  test(`the listening glow is one soft light round the screen at ${scale * 100}%`, async () => {
    const launched = await launchApp({ args: [`--force-device-scale-factor=${scale}`] });
    try {
      const { app } = launched;
      const [before, after] = [`glow-${scale * 100}-before`, `glow-${scale * 100}`];
      const times = pixelsPerPoint(scale);
      await plainBackground(app, times);
      await picture(app, before);
      await app.evaluate(({ screen }) => {
        const hooks = globalThis as unknown as {
          __beekeeper: { ctx: { edgeGlow: { show: (display: unknown) => void } } };
        };
        hooks.__beekeeper.ctx.edgeGlow.show(screen.getPrimaryDisplay());
      });
      // The glow's window loads its page the first time it is shown, which takes a while on a busy PC.
      await expect
        .poll(() =>
          app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().some(
              (window) =>
                window.webContents.getURL().includes('/edge-glow/') &&
                !window.webContents.isLoading(),
            ),
          ),
        )
        .toBe(true);
      // The size that the app gave its window, in the pixels that a real scale factor would give it: a window that the
      // app made too small stays too small.
      await app.evaluate(({ BrowserWindow }, factor) => {
        const glow = BrowserWindow.getAllWindows().find((window) =>
          window.webContents.getURL().includes('/edge-glow/'),
        )!;
        const { x, y, width, height } = glow.getBounds();
        glow.setBounds({
          x,
          y,
          width: Math.ceil(width * factor),
          height: Math.ceil(height * factor),
        });
      }, times);

      // Looked at again until it is as it should be: the page fades in, and draws its mask again for a new size.
      await expect(async () => {
        await picture(app, after);

        // The light runs along the whole of the screen: its top and left edges, and it reaches the right and bottom ones.
        const shown = await pictureSize(app, after);
        const along = async (points: Array<[number, number]>) =>
          litLength(await changes(app, before, after, points));
        const width = await along(Array.from({ length: shown.width }, (_, x) => [x, 1]));
        const height = await along(Array.from({ length: shown.height }, (_, y) => [1, y]));
        expect({ width, height }).toEqual(shown);

        const [middleX, middleY] = [Math.round(width / 2), Math.round(height / 2)];
        const [right, bottom, centre] = await changes(app, before, after, [
          [width - 2, middleY],
          [middleX, height - 2],
          [middleX, middleY],
        ]);
        expect(right).toBeGreaterThan(40);
        expect(bottom).toBeGreaterThan(40);
        expect(centre).toBeLessThan(8);
        // A line into the screen from the left edge, past where the light ends.
        const inward = Array.from(
          { length: Math.floor(width / 3) },
          (_, x) => [x, middleY] as const,
        );
        const line = await changes(app, before, after, inward);
        // A box has a step where its edge is; a soft light only fades, from the very first pixel on.
        const step = Math.max(...line.slice(1).map((value, i) => Math.abs(value - line[i]!)));
        expect(step).toBeLessThan(40);
        expect(line[line.length - 1]!).toBeLessThan(8);
      }).toPass({ timeout: 20_000, intervals: [1000] });
    } finally {
      await launched.close();
    }
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`the bar is a pill with no box round it, ${theme}`, async () => {
    const launched = await launchApp({ settings: { general: { theme } } });
    try {
      const { app } = launched;
      await plainBackground(app);
      await picture(app, `bar-${theme}-before`);
      const page = await openAssistant(app);
      await new Promise((done) => setTimeout(done, 1000));
      await picture(app, `bar-${theme}-idle`);

      // The window is larger than the pill: its outermost pixels, where a border or a frame would be, stay as they were.
      const { scale } = await screenPixels(app);
      const bounds = await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((window) => window.webContents.getURL().includes('/assistant/index.html'))!
          .getBounds(),
      );
      const left = Math.round(bounds.x * scale);
      const right = Math.round((bounds.x + bounds.width) * scale) - 1;
      const top = Math.round(bounds.y * scale);
      const middle = Math.round((bounds.y + bounds.height / 2) * scale);
      const edges = [
        [left, top],
        [right, top],
        [left, middle],
        [right, middle],
        [left + 1, top + 1],
        [right - 1, top + 1],
        [left + 1, middle],
        [right - 1, middle],
      ] as const;
      for (const change of await changes(app, `bar-${theme}-before`, `bar-${theme}-idle`, edges))
        expect(change).toBeLessThan(8);

      const field = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      await field.fill('what time is it');
      await field.press('Enter');
      await expect(page.locator('[data-card-kind="time"]')).toBeVisible();
      await new Promise((done) => setTimeout(done, 800));
      await picture(app, `bar-${theme}-answer`);
      await page.getByRole('button', { name: 'More' }).click();
      await new Promise((done) => setTimeout(done, 500));
      await picture(app, `bar-${theme}-more`);
    } finally {
      await launched.close();
    }
  });

  test(`the bar and the glow while it listens, ${theme}`, async () => {
    const launched = await launchApp({
      settings: { general: { theme }, voice: { ttsEnabled: false, earcons: false } },
      model: true,
      // Played once from when the microphone opens: silence first keeps the words safe while a busy PC gets ready.
      fakeMic: speechWav('what is the weather in Paris', 3000),
    });
    try {
      const { app } = launched;
      await plainBackground(app);
      const page = await openAssistant(app, { listen: true });
      await expect(page.getByRole('button', { name: 'Stop listening' })).toBeVisible();
      await new Promise((done) => setTimeout(done, 1000));
      await picture(app, `listening-${theme}`);
      await expect(page.getByTestId('transcript')).toBeVisible({ timeout: 30_000 });
      await picture(app, `listening-${theme}-words`);
    } finally {
      await launched.close();
    }
  });

  test(`the dictation pill, ${theme}`, async () => {
    const launched = await launchApp({
      settings: { general: { theme }, dictation: { silenceSeconds: 8 } },
      fakeMic: speechWav('hello world', 1500),
    });
    try {
      const { app } = launched;
      await plainBackground(app);
      await app.evaluate(() => {
        const hooks = globalThis as unknown as {
          __beekeeper: { features: { dictation: { toggle: (source: string) => void } } };
        };
        hooks.__beekeeper.features.dictation.toggle('hotkey');
      });
      await expect
        .poll(() =>
          app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().some(
              (window) => window.webContents.getURL().includes('/dictation/') && window.isVisible(),
            ),
          ),
        )
        .toBe(true);
      await new Promise((done) => setTimeout(done, 2500));
      await picture(app, `dictation-${theme}`);
    } finally {
      await launched.close();
    }
  });
}

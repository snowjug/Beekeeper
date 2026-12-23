/**
 * "Translate here" (VI-01) in the built app: a selection is read, sent to a model on this PC and the translation drawn over
 * it. The model is a server of the test that writes each piece back with a mark, so that what was sent to it, and what is
 * drawn, can be checked. A card number on the screen is never sent.
 */
import type { Page } from '@playwright/test';
import {
  expect,
  lassoAround,
  launchApp,
  openCircleWithScreen,
  renderScreen,
  test,
  type ScreenText,
} from './fixtures';
import { startModel, type Asked } from './model';

const LINES: ScreenText[] = [
  { id: 'heading', text: 'Save your work', x: 180, baseline: 270, size: 48, bold: true },
  { id: 'body', text: 'Open the settings to change it', x: 180, baseline: 400, size: 40 },
  { id: 'card', text: 'Card 4111 1111 1111 1111', x: 180, baseline: 530, size: 40 },
];

/** The translated boxes that are drawn, those that overlap one another or the bar, and those that leave the screen. */
function drawnOn(
  page: Page,
): Promise<{ boxes: number; overlapping: number[][][]; outside: number[][] }> {
  return page.evaluate(() => {
    const rects = (selector: string) =>
      [...document.querySelectorAll(selector)].map((node) => node.getBoundingClientRect());
    const boxes = rects('[data-testid="circle-translation"] > div');
    const all = [...boxes, ...rects('[aria-label="Translation"]')];
    const at = (a: DOMRect) => [a.left, a.top, a.right, a.bottom].map(Math.round);
    const overlapping = all.flatMap((a, i) =>
      all
        .slice(i + 1)
        .filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
        .map((b) => [at(a), at(b)]),
    );
    const outside = boxes.filter(
      (a) => a.left < 0 || a.top < 0 || a.right > innerWidth || a.bottom > innerHeight,
    );
    return { boxes: boxes.length, overlapping, outside: outside.map(at) };
  });
}

/** Each piece of the user message, written back with a mark. */
function marked({ messages }: Asked): string {
  const pieces = JSON.parse(messages.at(-1)?.content ?? '{}') as Record<string, string>;
  return JSON.stringify(
    Object.fromEntries(Object.entries(pieces).map(([key, text]) => [key, `«HI» ${text}`])),
  );
}

test.describe('Translate here', () => {
  test.setTimeout(120_000);

  test('draws the translation of a model on this PC over the selection, and keeps a card number back', async () => {
    const model = await startModel(marked);
    const launched = await launchApp({
      settings: {
        ai: {
          llmProviders: [
            { id: 'test', label: 'Test model', baseUrl: model.url, model: 'test-translator' },
          ],
        },
      },
    });
    try {
      const screenshot = await renderScreen(launched.app, LINES);
      const page = await openCircleWithScreen(launched.app, screenshot);
      const boxes = LINES.map((line) => screenshot.boxes[line.id]!);
      const left = Math.min(...boxes.map((box) => box.x));
      const top = Math.min(...boxes.map((box) => box.y));
      await lassoAround(
        page,
        {
          x: left,
          y: top,
          width: Math.max(...boxes.map((box) => box.x + box.width)) - left,
          height: Math.max(...boxes.map((box) => box.y + box.height)) - top,
        },
        60,
      );
      await expect(page.getByTestId('circle-text')).toContainText('4111', { timeout: 30_000 });

      await page.getByRole('button', { name: 'Translate here' }).click();
      const drawn = page.getByTestId('circle-translation');
      await expect(drawn).toContainText('«HI» Save your work', { timeout: 30_000 });
      await expect(drawn).toContainText('«HI» Open the settings');
      expect(model.asked.join()).not.toContain('4111');
      const bar = page.getByRole('group', { name: 'Translation' });
      await expect(bar).toContainText('on this PC');

      await bar.getByRole('button', { name: 'Show original' }).click();
      await expect(drawn).toHaveCount(0);
      await bar.getByRole('button', { name: 'Show translation' }).click();
      await expect(drawn).toContainText('«HI» Save your work');

      await bar.getByRole('button', { name: 'Results' }).click();
      await expect(page.getByTestId('circle-translated-text')).toContainText('4111');
      await expect(page.getByText(/was not sent/)).toBeVisible();

      await page.keyboard.press('Escape');
      await expect(drawn).toHaveCount(0);
    } finally {
      await launched.close();
      model.close();
    }
  });

  test('keeps the translations of labels readable, and loses nothing to a keyboard or a trembling click', async () => {
    // As German does it: longer than the labels. The second time, far longer than anything that fits.
    const longer: Record<string, string> = {
      Retry: 'Erneut versuchen',
      Quit: 'Beenden',
      More: 'Weitere Informationen',
    };
    let asked = 0;
    const model = await startModel(({ messages }) => {
      asked += 1;
      const pieces = JSON.parse(messages.at(-1)?.content ?? '{}') as Record<string, string>;
      return JSON.stringify(
        Object.fromEntries(
          Object.entries(pieces).map(([key, text]) => [
            key,
            asked === 1 ? (longer[text] ?? text) : `${text} `.repeat(300),
          ]),
        ),
      );
    });
    const launched = await launchApp({
      settings: {
        ai: {
          llmProviders: [
            { id: 'test', label: 'Test model', baseUrl: model.url, model: 'test-translator' },
          ],
        },
      },
    });
    try {
      const height = await launched.app.evaluate(
        ({ screen }) => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds.height,
      );
      // Two labels one under the other, and one at the foot of the screen.
      const screenshot = await renderScreen(launched.app, [
        { id: 'retry', text: 'Retry', x: 180, baseline: height - 84, size: 22 },
        { id: 'quit', text: 'Quit', x: 180, baseline: height - 54, size: 22 },
        { id: 'more', text: 'More', x: 180, baseline: height - 8, size: 22 },
      ]);
      const page = await openCircleWithScreen(launched.app, screenshot);
      await page.keyboard.down('Shift');
      await page.mouse.move(150, height - 120);
      await page.mouse.down();
      await page.mouse.move(420, height - 1, { steps: 5 });
      await page.mouse.up();
      await page.keyboard.up('Shift');
      await expect(page.getByTestId('circle-text')).toContainText('More', { timeout: 30_000 });

      await page.getByRole('button', { name: 'Translate here' }).click();
      const drawn = page.getByTestId('circle-translation');
      await expect(drawn).toContainText('Weitere Informationen', { timeout: 30_000 });
      await expect(drawn).toContainText('Erneut versuchen');
      const bar = page.getByRole('group', { name: 'Translation' });
      // The frozen screen comes back down from above the results: what follows is checked once it is there.
      const selection = page.getByTestId('circle-selection');
      await expect
        .poll(async () => (await selection.boundingBox())?.y)
        .toBeCloseTo(height - 120, 0);
      // No box on another, off the screen or under the bar.
      await expect.poll(() => drawnOn(page)).toEqual({ boxes: 3, overlapping: [], outside: [] });

      // A click that trembles a few pixels on the selection changes nothing.
      const box = (await selection.boundingBox())!;
      await page.mouse.move(box.x + box.width - 30, box.y + 30);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 27, box.y + 32);
      await page.mouse.up();
      await expect(drawn).toContainText('Beenden');
      await expect(bar).toBeVisible();

      // Results from the keyboard: the focus goes into them.
      await bar.getByRole('button', { name: 'Results' }).focus();
      await page.keyboard.press('Enter');
      const heading = page.getByRole('heading', { name: /AI translation into/ });
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport();

      // Reading the selection again brings the results back, and it can be translated again.
      await page.getByRole('button', { name: 'Show on the screen' }).click();
      await expect(drawn).toContainText('Beenden');
      await selection.focus();
      await page.keyboard.press('Enter');
      const results = page.getByRole('dialog', { name: 'Circle to Search results' });
      await expect(results).toBeInViewport();
      await expect(drawn).toHaveCount(0);

      // Nothing of the longer reply fits over the screen: the results stay, and say so.
      await page.getByRole('button', { name: 'Translate here' }).click();
      await expect(page.getByText(/did not fit over the screen/)).toBeVisible({ timeout: 30_000 });
      await expect(heading).toBeFocused();
      await expect(results).toBeInViewport();
      await expect(drawn.locator(':scope > div')).toHaveCount(0);
    } finally {
      await launched.close();
      model.close();
    }
  });

  test('draws each translation over its words on a screen at 150 % scaling', async () => {
    const model = await startModel(marked);
    const launched = await launchApp({
      args: ['--force-device-scale-factor=1.5'],
      settings: {
        ai: {
          llmProviders: [
            { id: 'test', label: 'Test model', baseUrl: model.url, model: 'test-translator' },
          ],
        },
      },
    });
    try {
      expect(
        await launched.app.evaluate(({ screen }) => screen.getPrimaryDisplay().scaleFactor),
      ).toBe(1.5);
      const lines: ScreenText[] = [
        { id: 'heading', text: 'Save your work', x: 60, baseline: 120, size: 28, bold: true },
        { id: 'body', text: 'Open the settings', x: 60, baseline: 260, size: 22 },
      ];
      const screenshot = await renderScreen(launched.app, lines);
      const page = await openCircleWithScreen(launched.app, screenshot);
      await page.keyboard.down('Shift');
      await page.mouse.move(22, 60);
      await page.mouse.down();
      await page.mouse.move(402, 300, { steps: 5 });
      await page.mouse.up();
      await page.keyboard.up('Shift');
      await expect(page.getByTestId('circle-text')).toContainText('settings', { timeout: 30_000 });

      await page.getByRole('button', { name: 'Translate here' }).click();
      const drawn = page.getByTestId('circle-translation').locator(':scope > div');
      await expect(drawn).toHaveCount(2, { timeout: 30_000 });
      // The frozen screen comes back down from above the results: what follows is checked once it is there.
      const selection = page.getByTestId('circle-selection');
      await expect.poll(async () => (await selection.boundingBox())?.y).toBeCloseTo(60, 0);
      // A wrong scale would put a translation half as far again from the corner as its words are.
      for (const line of lines) {
        const box = (await drawn.filter({ hasText: line.text }).boundingBox())!;
        const words = screenshot.boxes[line.id]!;
        expect(Math.abs(box.x - line.x)).toBeLessThan(line.size);
        expect(box.y).toBeLessThan(words.y + words.height);
        expect(box.y + box.height).toBeGreaterThan(words.y);
      }
      await expect.poll(() => drawnOn(page)).toEqual({ boxes: 2, overlapping: [], outside: [] });
    } finally {
      await launched.close();
      model.close();
    }
  });

  test('keeps the bar off translations at the top and at the foot of the screen', async () => {
    const model = await startModel(marked);
    const launched = await launchApp({
      settings: {
        ai: {
          llmProviders: [
            { id: 'test', label: 'Test model', baseUrl: model.url, model: 'test-translator' },
          ],
        },
      },
    });
    try {
      const height = await launched.app.evaluate(
        ({ screen }) => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds.height,
      );
      const screenshot = await renderScreen(launched.app, [
        { id: 'menu', text: 'Menu', x: 180, baseline: 40, size: 22 },
        { id: 'more', text: 'More', x: 180, baseline: height - 8, size: 22 },
      ]);
      const page = await openCircleWithScreen(launched.app, screenshot);
      await page.keyboard.down('Shift');
      await page.mouse.move(150, 8);
      await page.mouse.down();
      await page.mouse.move(600, height - 1, { steps: 5 });
      await page.mouse.up();
      await page.keyboard.up('Shift');
      await expect(page.getByTestId('circle-text')).toContainText('More', { timeout: 30_000 });

      await page.getByRole('button', { name: 'Translate here' }).click();
      await expect(page.getByTestId('circle-translation')).toContainText('«HI» More', {
        timeout: 30_000,
      });
      await expect.poll(() => drawnOn(page)).toEqual({ boxes: 2, overlapping: [], outside: [] });
    } finally {
      await launched.close();
      model.close();
    }
  });

  test('keeps the bar on the screen and off the translations when every row of the screen is taken', async () => {
    const model = await startModel(marked);
    // A long name, as local models have: with its notice the bar needs a second row.
    const name = 'qwen2.5-14b-instruct-q4_k_m-translation-tuned';
    const launched = await launchApp({
      settings: {
        ai: {
          llmProviders: [{ id: 'test', label: 'Test model', baseUrl: model.url, model: name }],
        },
      },
    });
    try {
      const { width, height } = await launched.app.evaluate(
        ({ screen }) => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds,
      );
      // A word every 30 px down the middle of the screen, where the bar stands: no place for it is free. And words to
      // both sides of its two lowest rows, so that a bar that grows wider finds translations beside it.
      const middle = Math.round(width / 2);
      const rows = Math.floor((height - 12) / 30);
      const word = (x: number, row: number): ScreenText => ({
        id: `word-${x}-${row}`,
        text: 'More',
        x,
        baseline: 30 + 30 * row,
        size: 22,
      });
      const words = Array.from({ length: rows }, (_, row) => word(middle - 30, row));
      for (const [row, start] of [
        [rows - 2, middle - 550],
        [rows - 1, middle - 505],
      ] as const) {
        for (let x = start; x < middle + 550; x += 90) {
          if (x >= 10 && x + 60 < width && Math.abs(x + 26 - middle) >= 100) {
            words.push(word(x, row));
          }
        }
      }
      const screenshot = await renderScreen(launched.app, words);
      const page = await openCircleWithScreen(launched.app, screenshot);
      await page.keyboard.down('Shift');
      await page.mouse.move(2, 4);
      await page.mouse.down();
      await page.mouse.move(width - 2, height - 1, { steps: 5 });
      await page.mouse.up();
      await page.keyboard.up('Shift');
      await expect(page.getByTestId('circle-text')).toContainText('More', { timeout: 30_000 });

      await page.getByRole('button', { name: 'Translate here' }).click();
      const bar = page.getByRole('group', { name: 'Translation' });
      // What the bar must cover is left to the results and counted: it is then wider, and placed again.
      await expect(bar).toContainText('only in Results', { timeout: 30_000 });
      await expect.poll(() => drawnOn(page)).toMatchObject({ overlapping: [], outside: [] });
      const place = (await bar.boundingBox())!;
      expect(place.y + place.height).toBeLessThanOrEqual(height);
    } finally {
      await launched.close();
      model.close();
    }
  });
});

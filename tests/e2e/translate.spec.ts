/**
 * "Translate here" (VI-01) in the built app: a selection is read, sent to a model on this PC and the translation drawn over
 * it. The model is a server of the test that writes each piece back with a mark, so that what was sent to it, and what is
 * drawn, can be checked. A card number on the screen is never sent.
 */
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
});

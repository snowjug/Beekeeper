/**
 * "Translate here" (VI-01) in the built app: a selection is read, sent to a model on this PC and the translation drawn over
 * it. The model is a server of the test that speaks the OpenAI-compatible streaming protocol and writes each piece back
 * with a mark, so that what was sent to it, and what is drawn, can be checked. A card number on the screen is never sent.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  expect,
  lassoAround,
  launchApp,
  openCircleWithScreen,
  renderScreen,
  test,
  type ScreenText,
} from './fixtures';

const LINES: ScreenText[] = [
  { id: 'heading', text: 'Save your work', x: 180, baseline: 270, size: 48, bold: true },
  { id: 'body', text: 'Open the settings to change it', x: 180, baseline: 400, size: 40 },
  { id: 'card', text: 'Card 4111 1111 1111 1111', x: 180, baseline: 530, size: 40 },
];

async function startModel(): Promise<{ url: string; asked: string[]; close: () => void }> {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (part: string) => (body += part));
    request.on('end', () => {
      if (!request.url?.endsWith('/chat/completions')) {
        response.writeHead(404).end();
        return;
      }
      asked.push(body);
      const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> };
      const pieces = JSON.parse(messages.at(-1)?.content ?? '{}') as Record<string, string>;
      const reply = JSON.stringify(
        Object.fromEntries(Object.entries(pieces).map(([key, text]) => [key, `«HI» ${text}`])),
      );
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const choice of [
        { index: 0, delta: { content: reply }, finish_reason: null },
        { index: 0, delta: {}, finish_reason: 'stop' },
      ]) {
        response.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
      }
      response.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    asked,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

test.describe('Translate here', () => {
  test.setTimeout(120_000);

  test('draws the translation of a model on this PC over the selection, and keeps a card number back', async () => {
    const model = await startModel();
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

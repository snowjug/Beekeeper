/**
 * What Beekeeper learns, in the built app: with learning on, a task of the Queen that a model of this test carries out with one
 * tool is listed in Settings > Memory (ME-04), the sealed file holds no word of what was asked, and a tidying can be asked for
 * (ME-13); and what was noticed about how apps are opened is pointed out in the bar and kept when the user says so (ME-07,
 * ME-14).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, launchApp, openAssistant, pageFor, test } from './fixtures';
import { startModel } from './model';

test.describe('What Beekeeper noticed about how apps are opened', () => {
  test.setTimeout(120_000);

  test('is pointed out in the bar without a word of it, and kept in Settings > Memory when the user says so (ME-07, ME-14)', async () => {
    const launched = await launchApp({ settings: { memory: { learn: true, suggestions: true } } });
    try {
      // Counted as the bar counts an app that was picked when it asked which one was meant, without starting one here.
      await launched.app.evaluate(() => {
        const { usage } = (
          globalThis as unknown as {
            __beekeeper: {
              services: {
                usage: {
                  begin: () => number;
                  appOpened: (
                    ticket: number,
                    app: { key: string; name: string; kind: string },
                    words: string,
                    offered: string[],
                  ) => void;
                };
              };
            };
          }
        ).__beekeeper.services;
        const app = { key: 'sample notes', name: 'Sample Notes', kind: 'shortcut' };
        for (let pick = 0; pick < 3; pick += 1) {
          usage.appOpened(usage.begin(), app, 'notes', [app.key, 'quick notes']);
        }
      });
      const openMemory = () =>
        launched.app.evaluate(() => {
          (
            globalThis as unknown as {
              __beekeeper: { ctx: { openers: { openSettings: (section?: string) => void } } };
            }
          ).__beekeeper.ctx.openers.openSettings('memory');
        });
      await openMemory();
      const before = await pageFor(launched.app, 'settings');
      await expect(before.getByRole('list', { name: 'What Beekeeper noticed' })).toContainText(
        'you pick Sample Notes (all 3 times that you were asked)',
        { timeout: 30_000 },
      );
      await before.close();
      // Gone, so that the Settings window below is the one that "Look at it" opens.
      await expect.poll(() => before.isClosed()).toBe(true);

      const bar = await openAssistant(launched.app);
      const card = bar.getByRole('region', { name: 'Something that Beekeeper noticed' });
      await expect(card).toBeVisible({ timeout: 30_000 });
      // Nothing of what was noticed is on the card.
      await expect(card).not.toContainText(/notes/i);
      await card.getByRole('button', { name: 'Look at it' }).click();

      const settings = await pageFor(launched.app, 'settings');
      const noticed = settings.getByRole('list', { name: 'What Beekeeper noticed' });
      await noticed.getByRole('button', { name: 'Use Sample Notes for “notes”' }).click();
      await expect(
        noticed.getByRole('button', { name: 'Stop using Sample Notes for “notes”' }),
      ).toBeVisible({ timeout: 30_000 });
    } finally {
      await launched.close();
    }
  });
});

test.describe('What Beekeeper learns from a task', () => {
  test.setTimeout(120_000);

  test('is listed in Settings > Memory, sealed, without the words of the request', async () => {
    let turns = 0;
    const model = await startModel(() => ((turns += 1) === 1 ? { tool: 'get_time' } : 'All done.'));
    const launched = await launchApp({
      settings: {
        memory: { learn: true },
        ai: {
          agentEnabled: true,
          llmProviders: [
            { id: 'test', label: 'Test model', baseUrl: model.url, model: 'test-planner' },
          ],
        },
      },
    });
    try {
      const page = await openAssistant(launched.app);
      const box = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      await box.fill('check my battery level and then tell me the time');
      await box.press('Enter');
      await expect(page.getByText('All done.').first()).toBeVisible({ timeout: 30_000 });

      await launched.app.evaluate(() => {
        const hooks = globalThis as unknown as {
          __beekeeper: { ctx: { openers: { openSettings: (section?: string) => void } } };
        };
        hooks.__beekeeper.ctx.openers.openSettings('memory');
      });
      const settings = await pageFor(launched.app, 'settings');
      await expect(settings.getByText(/1 task: 1 worked/)).toBeVisible({ timeout: 30_000 });
      const file = join(launched.userData, 'learned', 'memory.bin');
      await expect.poll(() => existsSync(file)).toBe(true);
      expect(readFileSync(file).includes('battery')).toBe(false);

      // Tidy up now goes through to the file: of a task of today there is nothing to fold or forget (ME-13).
      await settings.getByRole('button', { name: 'Tidy up now' }).click();
      await settings.getByRole('button', { name: 'Tidy up', exact: true }).click();
      await expect(settings.getByText('Nothing needed tidying.')).toBeVisible({ timeout: 30_000 });
      await expect(settings.getByText(/1 task: 1 worked/)).toBeVisible();
    } finally {
      await launched.close();
      model.close();
    }
  });
});

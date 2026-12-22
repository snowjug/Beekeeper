/**
 * What Beekeeper learns from a task (ME-04) in the built app: with learning on, a task of the Queen that a model of this test
 * carries out with one tool is listed in Settings > Memory, and the sealed file holds no word of what was asked.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, launchApp, openAssistant, pageFor, test } from './fixtures';
import { startModel } from './model';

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
    } finally {
      await launched.close();
      model.close();
    }
  });
});

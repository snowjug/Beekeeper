import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, launchApp, openAssistant, test } from './fixtures';

test.describe('assistant bar', () => {
  test('opens, answers "what time is it" and "calculate 15% of 2400"', async ({ launched }) => {
    const page = await openAssistant(launched.app);
    const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
    await expect(input).toBeFocused();

    await input.fill('what time is it');
    await input.press('Enter');
    await expect(page.locator('[data-card-kind="time"]')).toBeVisible();

    await input.fill('calculate 15% of 2400');
    await input.press('Enter');
    const calc = page.locator('[data-card-kind="calc"]');
    await expect(calc).toBeVisible();
    await expect(calc).toContainText('360');
  });

  test('[UX-15] the History says how the task of a saved request went, and can show the tasks alone', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-'));
    writeFileSync(
      join(userData, 'settings.json'),
      JSON.stringify({
        onboarding: { completed: true },
        voice: { ttsEnabled: false, earcons: false },
      }),
    );
    const at = Date.now() - 60_000;
    const asked = 'first check the battery, then set the volume to 30';
    writeFileSync(
      join(userData, 'history.json'),
      JSON.stringify({
        version: 1,
        entries: [
          {
            id: 'task',
            at,
            text: asked,
            source: 'text',
            commandId: null,
            summary: 'Started a task',
            task: { state: 'done', steps: 2 },
          },
          {
            id: 'time',
            at: at - 1,
            text: 'what time is it',
            source: 'text',
            commandId: 'time',
            summary: 'It is nine',
          },
        ],
      }),
    );
    const launched = await launchApp({ userData });
    try {
      const page = await openAssistant(launched.app);
      await page.getByRole('button', { name: 'History', exact: true }).click();
      const history = page.getByRole('region', { name: 'History' });
      await expect(history.getByText('Task done in 2 steps')).toBeVisible();
      await expect(history.getByText('what time is it')).toBeVisible();
      await history.getByRole('button', { name: 'Tasks', exact: true }).click();
      await expect(history.getByText('what time is it')).toBeHidden();
      await expect(history.getByText(asked)).toBeVisible();
    } finally {
      await launched.close();
      rmSync(userData, { recursive: true, force: true });
    }
  });
});

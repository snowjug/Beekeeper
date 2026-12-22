/**
 * The last conversation across a restart (LV-14) in the built app: with "Keep the last conversation after a restart" on, a
 * question asked before a restart is given to the model with the next one. Turned off, nothing is kept.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, launchApp, openAssistant, test, type Launched } from './fixtures';
import { startModel } from './model';

const ANSWER = 'Paris is the capital of France.';

async function ask(launched: Launched, words: string): Promise<void> {
  const page = await openAssistant(launched.app);
  const box = page.getByRole('textbox', { name: 'Ask Beekeeper' });
  await box.fill(words);
  await box.press('Enter');
  await expect(page.getByRole('region', { name: /^Answer/ }).getByText(ANSWER)).toBeVisible({
    timeout: 30_000,
  });
}

test.describe('The last conversation after a restart', () => {
  test.setTimeout(120_000);

  for (const keep of [true, false]) {
    test(`is ${keep ? '' : 'not '}given to the model when keeping it is ${keep ? 'on' : 'off'}`, async () => {
      const model = await startModel(() => ANSWER);
      const userData = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-context-'));
      writeFileSync(
        join(userData, 'settings.json'),
        JSON.stringify({
          onboarding: { completed: true },
          voice: { ttsEnabled: false, earcons: false },
          privacy: { keepConversation: keep },
          ai: {
            llmProviders: [
              { id: 'test', label: 'Test model', baseUrl: model.url, model: 'test-chat' },
            ],
          },
        }),
      );
      try {
        const first = await launchApp({ userData });
        await ask(first, 'what is the capital of France');
        if (keep) {
          await expect.poll(() => existsSync(join(userData, 'context', 'memory.bin'))).toBe(true);
        }
        await first.close();
        expect(existsSync(join(userData, 'context', 'memory.bin'))).toBe(keep);

        const second = await launchApp({ userData });
        await ask(second, 'and why is it the capital');
        await second.close();
        expect(model.asked).toHaveLength(2);
        expect(model.asked[1]?.includes('what is the capital of France')).toBe(keep);
      } finally {
        model.close();
        rmSync(userData, { recursive: true, force: true });
      }
    });
  }
});

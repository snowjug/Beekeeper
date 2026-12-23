/**
 * The last conversation across a restart (LV-14) in the built app: with "Keep the last conversation after a restart" on, a
 * question asked before a restart is given to the model with the next one. Turned off, nothing is kept, and a private
 * session, Clear history and switching the keeping off erase what was kept.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, launchApp, openAssistant, pageFor, test, type Launched } from './fixtures';
import { startModel } from './model';

const ANSWER = 'Paris is the capital of France.';
const FIRST = 'what is the capital of France';

interface Hooks {
  __beekeeper: { ctx: { openers: { openSettings: (section?: string) => void } } };
}

async function ask(launched: Launched, words: string): Promise<void> {
  const page = await openAssistant(launched.app);
  const box = page.getByRole('textbox', { name: 'Ask Beekeeper' });
  await box.fill(words);
  await box.press('Enter');
  await expect(page.getByRole('region', { name: /^Answer/ }).getByText(ANSWER)).toBeVisible({
    timeout: 30_000,
  });
}

async function settingsAt(launched: Launched, section: string): Promise<Page> {
  await launched.app.evaluate((_electron, id) => {
    (globalThis as unknown as Hooks).__beekeeper.ctx.openers.openSettings(id);
  }, section);
  return pageFor(launched.app, 'settings');
}

/** A user-data folder with a model of the test, and whether the last conversation is kept. */
function userDataFor(modelUrl: string, keep: boolean): string {
  const userData = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-context-'));
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({
      onboarding: { completed: true },
      voice: { ttsEnabled: false, earcons: false },
      privacy: { keepConversation: keep },
      ai: {
        llmProviders: [{ id: 'test', label: 'Test model', baseUrl: modelUrl, model: 'test-chat' }],
      },
    }),
  );
  return userData;
}

/** What erases the kept conversation, done in the Settings window while the app runs. */
const ERASES: ReadonlyArray<[string, (launched: Launched, kept: string) => Promise<void>]> = [
  [
    'a private session',
    async (launched, kept) => {
      const page = await settingsAt(launched, 'guardian');
      const session = page.getByRole('switch', { name: 'Don’t save what I ask' });
      await session.click();
      await expect(session).toBeChecked();
      await expect.poll(() => existsSync(kept)).toBe(false);
      await session.click();
      await expect(session).not.toBeChecked();
    },
  ],
  [
    'Clear history',
    async (launched) => {
      const page = await settingsAt(launched, 'privacy');
      await page.getByRole('button', { name: 'Clear history' }).click();
      await page.getByRole('button', { name: 'Yes, clear it' }).click();
    },
  ],
  [
    'switching the keeping off and on again',
    async (launched, kept) => {
      const page = await settingsAt(launched, 'privacy');
      const keeping = page.getByRole('switch', {
        name: 'Keep the last conversation after a restart',
      });
      await keeping.click();
      await expect(keeping).not.toBeChecked();
      await expect.poll(() => existsSync(kept)).toBe(false);
      await keeping.click();
      await expect(keeping).toBeChecked();
    },
  ],
];

test.describe('The last conversation after a restart', () => {
  test.setTimeout(120_000);

  for (const keep of [true, false]) {
    test(`is ${keep ? '' : 'not '}given to the model when keeping it is ${keep ? 'on' : 'off'}`, async () => {
      const model = await startModel(() => ANSWER);
      const userData = userDataFor(model.url, keep);
      try {
        const first = await launchApp({ userData });
        await ask(first, FIRST);
        if (keep) {
          await expect.poll(() => existsSync(join(userData, 'context', 'memory.bin'))).toBe(true);
        }
        await first.close();
        expect(existsSync(join(userData, 'context', 'memory.bin'))).toBe(keep);

        const second = await launchApp({ userData });
        await ask(second, 'and why is it the capital');
        await second.close();
        expect(model.asked).toHaveLength(2);
        expect(model.asked[1]?.includes(FIRST)).toBe(keep);
      } finally {
        model.close();
        rmSync(userData, { recursive: true, force: true });
      }
    });
  }

  for (const [name, erase] of ERASES) {
    test(`is erased by ${name}, and not given to the model after a restart`, async () => {
      const model = await startModel(() => ANSWER);
      const userData = userDataFor(model.url, true);
      const kept = join(userData, 'context', 'memory.bin');
      try {
        const first = await launchApp({ userData });
        await ask(first, FIRST);
        await expect.poll(() => existsSync(kept)).toBe(true);
        await erase(first, kept);
        await expect.poll(() => existsSync(kept)).toBe(false);
        await first.close();
        // Nor is it written again as the program ends.
        expect(existsSync(kept)).toBe(false);

        const second = await launchApp({ userData });
        await ask(second, 'and why is it the capital');
        await second.close();
        expect(model.asked).toHaveLength(2);
        expect(model.asked[1]?.includes(FIRST)).toBe(false);
      } finally {
        model.close();
        rmSync(userData, { recursive: true, force: true });
      }
    });
  }
});

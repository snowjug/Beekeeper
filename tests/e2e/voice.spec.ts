import { setTimeout as sleep } from 'node:timers/promises';
import { expect, launchApp, openAssistant, pageFor, speechWav } from './fixtures';
import { test } from '@playwright/test';

/**
 * The fake microphone plays its file once from the moment the stream opens, so these tests are a
 * one-shot race against the start-up of the audio pipeline: two seconds of silence in front of the
 * words keep them safe on a busy machine, and one retry covers a freak stall.
 */
const LEAD_MS = 2000;

test.describe('offline voice', () => {
  test.setTimeout(180_000);
  test.describe.configure({ retries: 1 });

  test('a spoken command is transcribed offline and answered', async () => {
    const launched = await launchApp({
      model: true,
      fakeMic: speechWav('what time is it', LEAD_MS),
    });
    try {
      const page = await openAssistant(launched.app, { listen: true });
      await expect(page.locator('[data-card-kind="time"]')).toBeVisible({ timeout: 90_000 });
    } finally {
      await launched.close();
    }
  });

  test('"Hey Beekeeper" wakes the assistant when the wake word is on', async () => {
    const launched = await launchApp({
      model: true,
      fakeMic: speechWav('hey beekeeper', LEAD_MS),
      settings: { voice: { ttsEnabled: false, earcons: false, wakeWord: true } },
    });
    try {
      const page = await pageFor(launched.app, 'assistant');
      await expect(page.getByRole('dialog', { name: 'Beekeeper assistant' })).toBeVisible({
        timeout: 90_000,
      });
    } finally {
      await launched.close();
    }
  });

  // Speech that the wake word's grammar alone wrote as "hey beekeeper" more often than not when it was measured with the model of the app.
  test('what only sounds like "Hey Beekeeper" does not wake the assistant', async () => {
    const launched = await launchApp({
      model: true,
      fakeMic: speechWav('hey bookkeeper | they be keeping it | hey bigger | hey speaker', LEAD_MS),
      settings: { voice: { ttsEnabled: false, earcons: false, wakeWord: true } },
    });
    try {
      const look = () =>
        launched.app.evaluate(() => {
          const { ctx } = (
            globalThis as unknown as {
              __beekeeper: {
                ctx: {
                  wake: { status: { state: string } };
                  assistant: { isVisible(): boolean };
                };
              };
            }
          ).__beekeeper;
          return { wake: ctx.wake.status.state, bar: ctx.assistant.isVisible() };
        });
      await expect.poll(async () => (await look()).wake, { timeout: 90_000 }).toBe('armed');
      // The words and pauses take some 12 seconds from the moment the microphone opens; a wake would follow its words at once.
      for (let waited = 0; waited < 25_000; waited += 500) {
        expect((await look()).bar, `the bar opened after ${waited} ms`).toBe(false);
        await sleep(500);
      }
    } finally {
      await launched.close();
    }
  });
});

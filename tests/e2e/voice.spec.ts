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

  // Speech that the wake word's grammar alone wrote as "hey beekeeper" more often than not when it was measured with the model of the app, then, after half a
  // minute of silence, the phrase itself. The recognizer hears the sound in order, so the phrase can only wake the bar after the others were heard.
  test('what only sounds like "Hey Beekeeper" does not wake the assistant, and the phrase after it does', async () => {
    const decoys = 'hey bookkeeper | they be keeping it | hey bigger | hey speaker';
    const launched = await launchApp({
      model: true,
      fakeMic: speechWav(`${decoys}${' |'.repeat(17)} hey beekeeper`, LEAD_MS),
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
      // The decoys end some 12 seconds after the microphone opens and the phrase comes some 30 seconds later: a wake in the first 30 seconds is one of theirs,
      // however long the model took to load.
      for (let waited = 0; waited < 30_000; waited += 500) {
        const now = await look();
        expect(now.bar, `the bar opened after ${waited} ms`).toBe(false);
        expect(now.wake).toBe('armed');
        await sleep(500);
      }
      // Without this, a recognizer that heard nothing at all would pass.
      await expect.poll(async () => (await look()).bar, { timeout: 60_000 }).toBe(true);
    } finally {
      await launched.close();
    }
  });
});

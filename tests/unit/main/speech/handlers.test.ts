/** The speech channels: what a page recorded is not taken once the microphone is switched off (GU-01). */
import { describe, expect, it, vi } from 'vitest';
import type { IpcRouter } from '@main/ipc/router';
import { registerSpeechHandlers } from '@main/speech/handlers';
import type { SpeechService } from '@main/speech/types';

describe('speech:transcribe', () => {
  it('transcribes while the microphone is allowed, and nothing once it is switched off', async () => {
    const handlers = new Map<string, (input: unknown) => unknown>();
    const router = {
      handle: (channel: string, handler: (input: unknown) => unknown) =>
        handlers.set(channel, handler),
    } as unknown as IpcRouter;
    const transcribe = vi.fn(() => Promise.resolve({ text: 'hello' }));
    let allowed = true;
    registerSpeechHandlers(router, { transcribe } as unknown as SpeechService, () => allowed);
    // Through a promise, so that a refusal that is thrown at once is a rejection, as it is through the router.
    const ask = (): Promise<unknown> =>
      Promise.resolve().then(() =>
        handlers.get('speech:transcribe')?.({ samples: new Float32Array(16) }),
      );

    await expect(ask()).resolves.toEqual({ text: 'hello' });
    allowed = false;
    await expect(ask()).rejects.toThrow('The microphone is off in Settings > Guardian.');
    expect(transcribe).toHaveBeenCalledTimes(1);
  });
});

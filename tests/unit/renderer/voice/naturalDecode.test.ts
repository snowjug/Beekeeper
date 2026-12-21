import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SynthesizeResult } from '@shared/ipc/types';
import { NaturalSpeaker } from '@renderer/assistant/voice/natural';

// c-adv 120851 F4 [P1]: the speaker over the REAL player. The player does not settle a clip that it was still decoding when it was stopped (a decoder is not stopped), and the speaker waited for every clip before it told that the
// first one had failed: the other voice, which says the answer when the natural one cannot, waited for a decoder that had nothing to do with the failure. A player that is a fake which settles everything at a stop (`natural.test.ts`)
// could not show it.

afterEach(() => vi.unstubAllGlobals());

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const MP3: SynthesizeResult = {
  format: 'mp3',
  data: new ArrayBuffer(4),
  sampleRate: 24_000,
  durationMs: 100,
  elapsedMs: 1,
  engine: 'elevenlabs',
  lang: 'en',
};

/** The audio context of the page, with the decoding of each clip in the hands of the test: it answers when the test says, and never because a stop came. */
function pageAudio() {
  const decodes: Array<{
    resolve: (buffer: AudioBuffer) => void;
    reject: (error: Error) => void;
  }> = [];
  const createBufferSource = vi.fn();
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running';
      currentTime = 0;
      createBufferSource = createBufferSource;
      decodeAudioData = () =>
        new Promise<AudioBuffer>((resolve, reject) => {
          decodes.push({ resolve, reject });
        });
      close = () => Promise.resolve();
    },
  );
  return { decodes, createBufferSource };
}

const TWO_SENTENCES = 'The first sentence is long enough. The second sentence is also long enough.';

function speakerOver() {
  const speaker = new NaturalSpeaker({ invoke: () => Promise.resolve(MP3) });
  const callbacks = { onStart: vi.fn(), onBoundary: vi.fn(), onEnd: vi.fn() };
  return { speaker, callbacks };
}

describe('the natural voice over the real player, when the first clip cannot be decoded', () => {
  it('tells that it failed without waiting for the decoder of the clip after it, and plays nothing of that clip when it is done', async () => {
    const { decodes, createBufferSource } = pageAudio();
    const { speaker, callbacks } = speakerOver();
    let outcome: unknown = 'still waiting';
    const done = speaker.speak(TWO_SENTENCES, callbacks).catch((error: unknown) => {
      outcome = error;
    });
    await flush();
    expect(decodes).toHaveLength(2);

    decodes[0]?.reject(new Error('The first MP3 is invalid'));
    await flush();
    // The second decoder has not answered, and the other voice can begin.
    expect(outcome).toMatchObject({ message: 'The first MP3 is invalid' });

    decodes[1]?.resolve({ duration: 1 } as AudioBuffer);
    await done;
    await flush();
    expect(createBufferSource).not.toHaveBeenCalled();
    // The other voice tells the end when it has said the words, and not this one.
    expect(callbacks.onEnd).not.toHaveBeenCalled();
    await speaker.dispose();
  });

  it('leaves no rejection unhandled when the decoder that was not waited for fails later', async () => {
    const { decodes } = pageAudio();
    const { speaker, callbacks } = speakerOver();
    let outcome: unknown = 'still waiting';
    const done = speaker.speak(TWO_SENTENCES, callbacks).catch((error: unknown) => {
      outcome = error;
    });
    await flush();

    decodes[0]?.reject(new Error('The first MP3 is invalid'));
    await flush();
    expect(outcome).toMatchObject({ message: 'The first MP3 is invalid' });

    decodes[1]?.reject(new Error('The second MP3 is invalid too'));
    await done;
    await flush();
    expect(callbacks.onEnd).not.toHaveBeenCalled();
    await speaker.dispose();
  });
});

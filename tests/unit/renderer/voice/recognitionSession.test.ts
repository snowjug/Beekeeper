/** The end of an utterance when the recognizer lags behind the voice: on a slow machine, or for words said while the model loaded. */
import type { Model } from 'vosk-browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecognitionSession, type ModelHost } from '@renderer/lib/voice/recognizer';

type Listener = (message: unknown) => void;

/** vosk-browser's recognizer: it answers what it is given when the test says so, in the order it was given. */
function lagging() {
  const listeners = new Map<string, Listener>();
  const recognizer = {
    on: (event: string, listener: Listener) => listeners.set(event, listener),
    acceptWaveformFloat: vi.fn(),
    retrieveFinalResult: vi.fn(),
    remove: vi.fn(),
  };
  const answer = (event: 'result' | 'partialresult', words: string): void => {
    const result = event === 'result' ? { text: words } : { partial: words };
    listeners.get(event)?.({ event, result });
  };
  const model = {
    KaldiRecognizer: function KaldiRecognizer() {
      return recognizer;
    },
  } as unknown as Model;
  const host = { load: () => Promise.resolve(model) } as unknown as ModelHost;
  const session = new RecognitionSession(host, 'app://model', {
    onText: vi.fn(),
    onError: vi.fn(),
  });
  return { recognizer, answer, session };
}

const frame = (): Float32Array => new Float32Array(1600);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the end of an utterance', () => {
  it('is not a pause in the audio that still waits: the words after it are heard too', async () => {
    const { recognizer, answer, session } = lagging();
    // Said while the model loads: given to the recognizer once it is there.
    session.feed(frame(), 16_000);
    session.feed(frame(), 16_000);
    const words = session.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(recognizer.acceptWaveformFloat).toHaveBeenCalledTimes(2);
    expect(recognizer.retrieveFinalResult).toHaveBeenCalledOnce();
    answer('result', 'open');
    await vi.advanceTimersByTimeAsync(0);
    answer('partialresult', 'note');
    answer('result', 'notepad');
    await expect(words).resolves.toBe('open notepad');
  });

  it('is waited for while the recognizer still works, however long it takes, and no longer than three seconds after it stops', async () => {
    const { answer, session } = lagging();
    for (let at = 0; at < 3; at += 1) session.feed(frame(), 16_000);
    await vi.advanceTimersByTimeAsync(0);
    const words = session.finish();
    await vi.advanceTimersByTimeAsync(2500);
    answer('partialresult', 'what');
    await vi.advanceTimersByTimeAsync(2500);
    answer('partialresult', 'what time');
    await vi.advanceTimersByTimeAsync(2500);
    answer('partialresult', 'what time is');
    await vi.advanceTimersByTimeAsync(2500);
    answer('result', 'what time is it');
    await expect(words).resolves.toBe('what time is it');

    // One that stops answering: what it heard is taken after three seconds.
    const stuck = lagging();
    stuck.session.feed(frame(), 16_000);
    await vi.advanceTimersByTimeAsync(0);
    stuck.answer('partialresult', 'lock my');
    const heard = stuck.session.finish();
    await vi.advanceTimersByTimeAsync(3000);
    await expect(heard).resolves.toBe('lock my');
  });
});

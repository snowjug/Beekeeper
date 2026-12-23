import { describe, expect, it, vi } from 'vitest';
import type { Model } from 'vosk-browser';
import { WakeRecognition } from '@renderer/worker/WakeRecognition';

type Listener = (message: unknown) => void;

/** Stands in for the Vosk recognizer: it keeps what it is given and lets a test say what "Vosk" heard. */
class FakeKaldi {
  static made: FakeKaldi[] = [];
  static failRemove = false;
  readonly listeners = new Map<string, Listener>();
  readonly calls: string[] = [];
  removed = 0;

  constructor(
    readonly sampleRate: number,
    readonly grammar: string | undefined,
  ) {
    FakeKaldi.made.push(this);
  }

  words = false;
  /** What it was fed, whole, for the tests of the second look. */
  readonly audio: Float32Array[] = [];

  setWords(words: boolean): void {
    this.words = words;
  }

  on(event: string, listener: Listener): void {
    this.listeners.set(event, listener);
  }

  acceptWaveformFloat(samples: Float32Array): void {
    this.calls.push(`audio:${samples.length}`);
    this.audio.push(samples);
  }

  retrieveFinalResult(): void {
    this.calls.push('final');
  }

  remove(): void {
    if (FakeKaldi.failRemove) throw new Error('The worker is gone.');
    this.removed += 1;
  }

  say(event: string, body: object): void {
    this.listeners.get(event)?.({ event, ...body });
  }
}

function deferred<T>() {
  let settle: (value: T) => void = () => undefined;
  let fail: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  return { promise, settle, fail };
}

const model = { KaldiRecognizer: FakeKaldi } as unknown as Model;
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const audio = (seconds: number, rate = 16_000) => new Float32Array(seconds * rate);

function setup(load: () => Promise<Model> = () => Promise.resolve(model)) {
  FakeKaldi.made = [];
  FakeKaldi.failRemove = false;
  const onFinal = vi.fn<(text: string) => void>();
  const onError = vi.fn<(message: string) => void>();
  const host = { load: vi.fn(load) };
  const recognition = new WakeRecognition(host, 'beekeeper://app/models/m', '["a b","[unk]"]', {
    onFinal,
    onError,
  });
  return { recognition, onFinal, onError, host, kaldi: () => FakeKaldi.made[0] };
}

describe('WakeRecognition', () => {
  it('gives the recognizer the grammar and the sample rate it was made with', async () => {
    const { host, kaldi } = setup();
    await settled();
    expect(host.load).toHaveBeenCalledWith('beekeeper://app/models/m');
    expect(kaldi()?.grammar).toBe('["a b","[unk]"]');
    expect(kaldi()?.sampleRate).toBe(16_000);
  });

  it('hands on the text of a result that is final, trimmed, with its words and their sureness', async () => {
    const { onFinal, kaldi } = setup();
    await settled();
    expect(kaldi()?.words).toBe(true);
    const words = [{ word: 'hey', conf: 1, start: 0.5, end: 0.7 }];
    kaldi()?.say('result', { result: { text: '  hey beekeeper ', result: words } });
    expect(onFinal).toHaveBeenCalledExactlyOnceWith('hey beekeeper', words);
  });

  it('never hands on a partial result, whatever it says', async () => {
    const { onFinal, kaldi } = setup();
    await settled();
    kaldi()?.say('partialresult', { result: { partial: 'hey beekeeper' } });
    expect(onFinal).not.toHaveBeenCalled();
  });

  it('hands on nothing for a final result with no text', async () => {
    const { onFinal, kaldi } = setup();
    await settled();
    kaldi()?.say('result', { result: { text: '   ' } });
    expect(onFinal).not.toHaveBeenCalled();
  });

  it('keeps audio that comes before the model has loaded, and plays it in order once it has', async () => {
    const load = deferred<Model>();
    const { recognition, kaldi } = setup(() => load.promise);
    recognition.feed(audio(1), 16_000);
    recognition.feed(audio(2), 16_000);
    expect(kaldi()).toBeUndefined();
    load.settle(model);
    await settled();
    recognition.feed(audio(3), 16_000);
    expect(kaldi()?.calls).toEqual(['audio:16000', 'audio:32000', 'audio:48000']);
  });

  it('keeps no more than thirty seconds of audio while it waits for the model', async () => {
    const load = deferred<Model>();
    const { recognition, kaldi } = setup(() => load.promise);
    for (let second = 0; second < 31; second += 1) recognition.feed(audio(1), 16_000);
    load.settle(model);
    await settled();
    expect(kaldi()?.calls).toHaveLength(30);
  });

  it('asks the recognizer for the final result when told that the speech is over', async () => {
    const { recognition, kaldi } = setup();
    await settled();
    recognition.feed(audio(1), 16_000);
    recognition.flush();
    expect(kaldi()?.calls).toEqual(['audio:16000', 'final']);
  });

  it('asks for the final result after the audio it kept, when the speech ended before the model loaded', async () => {
    const load = deferred<Model>();
    const { recognition, kaldi } = setup(() => load.promise);
    recognition.feed(audio(1), 16_000);
    recognition.flush();
    load.settle(model);
    await settled();
    expect(kaldi()?.calls).toEqual(['audio:16000', 'final']);
  });

  it('hands on no result after it is closed, not even one that was already on its way', async () => {
    const { recognition, onFinal, kaldi } = setup();
    await settled();
    recognition.close();
    kaldi()?.say('result', { result: { text: 'hey beekeeper' } });
    expect(onFinal).not.toHaveBeenCalled();
  });

  it('says no error after it is closed, not even one that was already on its way', async () => {
    const { recognition, onError, kaldi } = setup();
    await settled();
    recognition.close();
    kaldi()?.say('error', { error: 'late' });
    expect(onError).not.toHaveBeenCalled();
  });

  it('lets go of the recognizer once however often it is closed, and passes nothing on afterwards', async () => {
    const { recognition, kaldi } = setup();
    await settled();
    recognition.close();
    recognition.close();
    recognition.feed(audio(1), 16_000);
    recognition.flush();
    expect(kaldi()?.removed).toBe(1);
    expect(kaldi()?.calls).toEqual([]);
  });

  it('is closed all the same when the recognizer cannot be removed any more', async () => {
    const { recognition, kaldi } = setup();
    await settled();
    FakeKaldi.failRemove = true;
    expect(() => recognition.close()).not.toThrow();
    recognition.feed(audio(1), 16_000);
    expect(kaldi()?.calls).toEqual([]);
  });

  it('makes no recognizer when it was closed while the model was still loading', async () => {
    const load = deferred<Model>();
    const { recognition, kaldi } = setup(() => load.promise);
    recognition.close();
    load.settle(model);
    await settled();
    expect(kaldi()).toBeUndefined();
  });

  /** A recognition that was fed `seconds` of audio whose samples count the seconds (0.1 per second). */
  async function fed(seconds: number) {
    const world = setup();
    await settled();
    for (let second = 0; second < seconds; second += 1) {
      world.recognition.feed(audio(1).fill(second / 10), 16_000);
    }
    return world;
  }

  it('hears the audio around two times again, with silence around it, by a recognizer of its own', async () => {
    const { recognition } = await fed(3);
    const heard = recognition.hearAgain(1.35, 1.65, '["x","[unk]"]');
    const second = FakeKaldi.made[1];
    expect(second?.grammar).toBe('["x","[unk]"]');
    // 1.0 s to 2.0 s (0.35 s on either side of the times), between 0.2 s of silence.
    const [segment] = second?.audio ?? [];
    expect(segment?.length).toBe(1.4 * 16_000);
    expect(segment?.[0]).toBe(0);
    expect(segment?.[0.2 * 16_000]).toBeCloseTo(0.1);
    expect(segment?.[1.2 * 16_000 - 1]).toBeCloseTo(0.1);
    expect(segment?.[1.2 * 16_000]).toBe(0);
    expect(second?.calls.at(-1)).toBe('final');
    second?.say('partialresult', { result: { partial: 'hey' } });
    second?.say('result', { result: { text: 'hey beekeeper' } });
    await expect(heard).resolves.toBe('hey beekeeper');
    expect(second?.removed).toBe(1);
  });

  it('gathers what the second look heard before and after it found the end of an utterance', async () => {
    const { recognition } = await fed(1);
    const heard = recognition.hearAgain(0.2, 0.8, '["x"]');
    FakeKaldi.made[1]?.say('result', { result: { text: 'hey' } });
    FakeKaldi.made[1]?.say('result', { result: { text: 'beekeeper' } });
    await expect(heard).resolves.toBe('hey beekeeper');
  });

  it('hears nothing again of audio that is no longer kept, or after it was closed', async () => {
    const { recognition } = await fed(20);
    await expect(recognition.hearAgain(1, 2, '["x"]')).resolves.toBe('');
    recognition.close();
    await expect(recognition.hearAgain(18, 19, '["x"]')).resolves.toBe('');
    expect(FakeKaldi.made).toHaveLength(1);
  });

  it('gives up a second look that fails or that does not answer', async () => {
    const { recognition } = await fed(1);
    const failed = recognition.hearAgain(0.2, 0.8, '["x"]');
    FakeKaldi.made[1]?.say('error', { error: 'broken' });
    await expect(failed).resolves.toBe('');

    vi.useFakeTimers();
    try {
      const slow = recognition.hearAgain(0.2, 0.8, '["x"]');
      await vi.advanceTimersByTimeAsync(3000);
      await expect(slow).resolves.toBe('');
      expect(FakeKaldi.made[2]?.removed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says what the recognizer says went wrong', async () => {
    const { onError, kaldi } = setup();
    await settled();
    kaldi()?.say('error', { error: 'the model is damaged' });
    expect(onError).toHaveBeenCalledExactlyOnceWith('the model is damaged');
  });

  it('says that the model could not be loaded, with the reason when there is one', async () => {
    const first = deferred<Model>();
    const named = setup(() => first.promise);
    first.fail(new Error('no such model'));
    await settled();
    expect(named.onError).toHaveBeenCalledExactlyOnceWith('no such model');

    const second = deferred<Model>();
    const unnamed = setup(() => second.promise);
    second.fail('nope');
    await settled();
    expect(unnamed.onError).toHaveBeenCalledExactlyOnceWith('The voice model could not be loaded.');
  });

  it('says nothing about a model that failed to load after it was closed', async () => {
    const load = deferred<Model>();
    const { recognition, onError } = setup(() => load.promise);
    recognition.close();
    load.fail(new Error('too late'));
    await settled();
    expect(onError).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SynthesizeResult } from '@shared/ipc/types';

const hoisted = vi.hoisted(() => ({
  enqueue: vi.fn(),
  stop: vi.fn(),
  dispose: vi.fn(),
  /** What each player that was made was given. */
  made: [] as unknown[],
}));

vi.mock('@renderer/lib/voice/player', () => ({
  SpeechPlayer: class {
    enqueue = hoisted.enqueue;
    stop = hoisted.stop;
    dispose = hoisted.dispose;
    constructor(options?: unknown) {
      hoisted.made.push(options);
    }
  },
}));

const { NaturalSpeaker } = await import('@renderer/assistant/voice/natural');

function audio(label: string): SynthesizeResult {
  return {
    format: 'f32',
    sampleRate: 44_100,
    data: new ArrayBuffer(4),
    durationMs: 100,
    engine: 'natural',
    lang: 'en',
    elapsedMs: label.length,
  };
}

interface Deferred {
  resolve: (value: SynthesizeResult) => void;
  reject: (error: Error) => void;
  input: { text: string; lang: string };
  /** Whether the speaker did anything with the promise that it was given: a rejection that nothing handles is an error of the page. */
  handled: () => boolean;
}

/** A bridge whose synthesis results are resolved by the test, in any order. */
function controlledBridge() {
  const requests: Deferred[] = [];
  // Not a mock: a mock attaches handlers of its own to the promise that it returns, which would hide a rejection that nobody handles.
  const invoke = (_channel: string, input: { text: string; lang: string }) => {
    let resolve: Deferred['resolve'] = () => undefined;
    let reject: Deferred['reject'] = () => undefined;
    const promise = new Promise<SynthesizeResult>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    // Whatever is done with a promise (a catch, a race, an await) goes through its `then`.
    const then = vi.spyOn(promise, 'then');
    requests.push({ resolve, reject, input, handled: () => then.mock.calls.length > 0 });
    return promise;
  };
  return { invoke, requests };
}

function callbacks() {
  return { onStart: vi.fn(), onBoundary: vi.fn(), onEnd: vi.fn() };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  hoisted.made.length = 0;
  hoisted.enqueue.mockReset().mockImplementation(() => Promise.resolve());
  hoisted.stop.mockReset();
  hoisted.dispose.mockReset().mockResolvedValue(undefined);
});

describe('NaturalSpeaker', () => {
  it('gives its player the tap that tells what is played, and none when it was given none', () => {
    const tap = vi.fn();
    new NaturalSpeaker(controlledBridge() as never, { onPlayed: tap });
    new NaturalSpeaker(controlledBridge() as never);
    expect(hoisted.made).toEqual([{ onPlayed: tap }, {}]);
  });

  it('plays a reply sentence by sentence and reports start, boundaries and end', async () => {
    const bridge = controlledBridge();
    const speaker = new NaturalSpeaker(bridge as never);
    const cb = callbacks();
    const done = speaker.speak('It is sunny today. Take an umbrella anyway.', cb);

    await flush();
    expect(bridge.requests.map((request) => request.input)).toEqual([
      { text: 'It is sunny today.', lang: 'en' },
      { text: 'Take an umbrella anyway.', lang: 'en' },
    ]);
    expect(cb.onStart).not.toHaveBeenCalled();

    bridge.requests[0]?.resolve(audio('a'));
    await flush();
    expect(cb.onStart).toHaveBeenCalledTimes(1);
    expect(hoisted.enqueue).toHaveBeenCalledTimes(1);

    bridge.requests[1]?.resolve(audio('b'));
    await done;
    expect(hoisted.enqueue).toHaveBeenCalledTimes(2);
    expect(cb.onBoundary).toHaveBeenCalledTimes(1);
    expect(cb.onEnd).toHaveBeenCalledTimes(1);
    expect(speaker.speaking).toBe(false);
  });

  it('only synthesises two sentences ahead', async () => {
    const bridge = controlledBridge();
    const speaker = new NaturalSpeaker(bridge as never);
    const done = speaker.speak(
      'The first sentence is long enough. The second sentence is long enough. The third sentence is long enough. The fourth sentence is long enough.',
      callbacks(),
    );
    await flush();
    expect(bridge.requests).toHaveLength(2);

    bridge.requests[0]?.resolve(audio('1'));
    await flush();
    expect(bridge.requests).toHaveLength(3);
    bridge.requests[1]?.resolve(audio('2'));
    await flush();
    expect(bridge.requests).toHaveLength(4);
    bridge.requests[2]?.resolve(audio('3'));
    bridge.requests[3]?.resolve(audio('4'));
    await done;
    expect(hoisted.enqueue).toHaveBeenCalledTimes(4);
  });

  it('speaks Hindi and English parts with the right language', async () => {
    const bridge = controlledBridge();
    const speaker = new NaturalSpeaker(bridge as never);
    void speaker.speak('आज मौसम साफ़ है। It is sunny.', callbacks());
    await flush();
    expect(bridge.requests.map((request) => request.input.lang)).toEqual(['hi', 'en']);
  });

  it('rejects when the first sentence cannot be synthesised, so the caller can fall back, and does not tell that the speech is over: the voice that takes over tells it', async () => {
    const bridge = controlledBridge();
    const speaker = new NaturalSpeaker(bridge as never);
    const cb = callbacks();
    const done = speaker.speak('Hello there my friend.', cb);
    await flush();
    bridge.requests[0]?.reject(new Error('The natural voice is not installed.'));
    await expect(done).rejects.toThrow('not installed');
    expect(cb.onEnd).not.toHaveBeenCalled();
    expect(cb.onStart).not.toHaveBeenCalled();
    expect(hoisted.enqueue).not.toHaveBeenCalled();
    // What was handed to the voice that took over is not told by this one, whatever comes after.
    speaker.cancel();
    expect(speaker.speaking).toBe(false);
    expect(cb.onEnd).not.toHaveBeenCalled();
  });

  it('finishes what already plays when a later sentence fails', async () => {
    const bridge = controlledBridge();
    const speaker = new NaturalSpeaker(bridge as never);
    const cb = callbacks();
    const done = speaker.speak('First sentence is fine. Second sentence breaks.', cb);
    await flush();
    bridge.requests[0]?.resolve(audio('1'));
    bridge.requests[1]?.reject(new Error('engine busy'));
    await expect(done).resolves.toBeUndefined();
    expect(hoisted.enqueue).toHaveBeenCalledTimes(1);
    expect(cb.onEnd).toHaveBeenCalledTimes(1);
  });

  describe('when a sentence cannot be played (its audio cannot be decoded)', () => {
    const THREE =
      'The first sentence is long enough. The second sentence is long enough. The third sentence is long enough.';

    it('rejects when the first sentence cannot be played, so the caller can fall back: what is queued behind it is stopped and not said, and the end is not told', async () => {
      const bridge = controlledBridge();
      const speaker = new NaturalSpeaker(bridge as never);
      const cb = callbacks();
      let failFirst: (error: Error) => void = () => undefined;
      let endSecond: () => void = () => undefined;
      hoisted.enqueue
        .mockImplementationOnce(
          () =>
            new Promise<void>((_resolve, reject) => {
              failFirst = reject;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              endSecond = resolve;
            }),
        );
      // What is queued ends when the player is stopped, as the real one does.
      hoisted.stop.mockImplementation(() => endSecond());
      const done = speaker.speak(
        'The first sentence is long enough. The second sentence is long enough.',
        cb,
      );
      await flush();
      // Starting a reply stops what was playing before it: only the stops that come after are counted.
      hoisted.stop.mockClear();
      bridge.requests[0]?.resolve(audio('1'));
      bridge.requests[1]?.resolve(audio('2'));
      await flush();
      expect(hoisted.enqueue).toHaveBeenCalledTimes(2);
      expect(cb.onEnd).not.toHaveBeenCalled();

      failFirst(new Error('The audio cannot be decoded.'));
      await expect(done).rejects.toThrow('cannot be decoded');
      expect(hoisted.stop).toHaveBeenCalledTimes(1);
      expect(cb.onEnd).not.toHaveBeenCalled();
      expect(speaker.speaking).toBe(false);
      // What the voice that takes over is handed is not told by this one, whatever comes after.
      speaker.cancel();
      expect(cb.onEnd).not.toHaveBeenCalled();
    });

    it('does not queue the sentences that come after a first one that cannot be played', async () => {
      const bridge = controlledBridge();
      const speaker = new NaturalSpeaker(bridge as never);
      const cb = callbacks();
      hoisted.enqueue.mockImplementationOnce(() => Promise.reject(new Error('cannot be decoded')));
      const done = speaker.speak(
        'The first sentence is long enough. The second sentence is long enough.',
        cb,
      );
      done.catch(() => undefined);
      await flush();
      hoisted.stop.mockClear();
      bridge.requests[0]?.resolve(audio('1'));
      await flush();
      expect(hoisted.stop).toHaveBeenCalledTimes(1);
      // The second sentence is made after the first could not be played: it is not queued.
      bridge.requests[1]?.resolve(audio('2'));
      await expect(done).rejects.toThrow('cannot be decoded');
      expect(hoisted.enqueue).toHaveBeenCalledTimes(1);
      expect(cb.onEnd).not.toHaveBeenCalled();
    });

    it('rejects at once when the first sentence cannot be played, and does not wait for the sentence after it to be made: the other voice has to start', async () => {
      const bridge = controlledBridge();
      const speaker = new NaturalSpeaker(bridge as never);
      const cb = callbacks();
      let failFirst: (error: Error) => void = () => undefined;
      hoisted.enqueue.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            failFirst = reject;
          }),
      );
      let outcome: unknown = 'pending';
      const done = speaker
        .speak('The first sentence is long enough. The second sentence is long enough.', cb)
        .then(
          () => {
            outcome = 'resolved';
          },
          (error: unknown) => {
            outcome = error;
          },
        );
      await flush();
      bridge.requests[0]?.resolve(audio('1'));
      await flush();
      expect(hoisted.enqueue).toHaveBeenCalledTimes(1);
      hoisted.stop.mockClear();

      const error = new Error('The first audio cannot be decoded.');
      failFirst(error);
      await flush();
      // The second sentence is still being made, and that is not waited for.
      expect(outcome).toBe(error);
      expect(hoisted.stop).toHaveBeenCalledTimes(1);
      expect(cb.onEnd).not.toHaveBeenCalled();
      expect(speaker.speaking).toBe(false);

      bridge.requests[1]?.resolve(audio('2'));
      await done;
      expect(hoisted.enqueue).toHaveBeenCalledTimes(1);
      expect(cb.onEnd).not.toHaveBeenCalled();
      expect(cb.onBoundary).not.toHaveBeenCalled();
    });

    it('rejects at once as well when the sentence that is being made is a later one, and the one queued behind the first is stopped', async () => {
      const bridge = controlledBridge();
      const speaker = new NaturalSpeaker(bridge as never);
      const cb = callbacks();
      let failFirst: (error: Error) => void = () => undefined;
      let endSecond: () => void = () => undefined;
      hoisted.enqueue
        .mockImplementationOnce(
          () =>
            new Promise<void>((_resolve, reject) => {
              failFirst = reject;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              endSecond = resolve;
            }),
        );
      hoisted.stop.mockImplementation(() => endSecond());
      let outcome: unknown = 'pending';
      const done = speaker.speak(THREE, cb).then(
        () => {
          outcome = 'resolved';
        },
        (error: unknown) => {
          outcome = error;
        },
      );
      await flush();
      bridge.requests[0]?.resolve(audio('1'));
      bridge.requests[1]?.resolve(audio('2'));
      await flush();
      expect(hoisted.enqueue).toHaveBeenCalledTimes(2);

      const error = new Error('The first audio cannot be decoded.');
      failFirst(error);
      await flush();
      expect(outcome).toBe(error);
      expect(cb.onEnd).not.toHaveBeenCalled();

      bridge.requests[2]?.resolve(audio('3'));
      await done;
      expect(hoisted.enqueue).toHaveBeenCalledTimes(2);
      expect(cb.onEnd).not.toHaveBeenCalled();
    });

    it('does not queue a sentence that is ready in the same turn as the failure of the first one', async () => {
      const bridge = controlledBridge();
      const speaker = new NaturalSpeaker(bridge as never);
      const cb = callbacks();
      let failFirst: (error: Error) => void = () => undefined;
      hoisted.enqueue.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            failFirst = reject;
          }),
      );
      let outcome: unknown = 'pending';
      void speaker
        .speak('The first sentence is long enough. The second sentence is long enough.', cb)
        .then(
          () => {
            outcome = 'resolved';
          },
          (error: unknown) => {
            outcome = error;
          },
        );
      await flush();
      bridge.requests[0]?.resolve(audio('1'));
      await flush();
      expect(hoisted.enqueue).toHaveBeenCalledTimes(1);

      // The first cannot be played, and the sentence after it is ready, in the same turn: it is not said by this voice, which gave up.
      const error = new Error('The first audio cannot be decoded.');
      failFirst(error);
      bridge.requests[1]?.resolve(audio('2'));
      await flush();

      expect(outcome).toBe(error);
      expect(hoisted.enqueue).toHaveBeenCalledTimes(1);
      expect(cb.onBoundary).not.toHaveBeenCalled();
      expect(cb.onEnd).not.toHaveBeenCalled();
    });

    it('leaves no rejection unhandled when the sentences that were being made fail after the first could not be played', async () => {
      const bridge = controlledBridge();
      const speaker = new NaturalSpeaker(bridge as never);
      let failFirst: (error: Error) => void = () => undefined;
      hoisted.enqueue.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            failFirst = reject;
          }),
      );
      let outcome: unknown = 'pending';
      void speaker
        .speak(
          'The first sentence is long enough. The second sentence is long enough. The third sentence is long enough. The fourth sentence is long enough.',
          callbacks(),
        )
        .then(
          () => {
            outcome = 'resolved';
          },
          (error: unknown) => {
            outcome = error;
          },
        );
      await flush();
      bridge.requests[0]?.resolve(audio('1'));
      await flush();
      // The second and the third sentence are being made: the fourth is not asked for yet.
      expect(bridge.requests).toHaveLength(3);
      failFirst(new Error('The first audio cannot be decoded.'));
      await flush();
      expect(outcome).toEqual(new Error('The first audio cannot be decoded.'));

      bridge.requests[1]?.reject(new Error('engine busy'));
      bridge.requests[2]?.reject(new Error('engine busy'));
      await flush();

      // Nothing waits for them any more: each was given a handler when it was asked for, so that its failure is nobody's error.
      expect(bridge.requests.map((request) => request.handled())).toEqual([true, true, true]);
      expect(bridge.requests).toHaveLength(3);
    });

    it('does not stop the sound of a newer reply when the first sentence of an older one, that was cancelled, turns out not to be playable', async () => {
      const bridge = controlledBridge();
      const speaker = new NaturalSpeaker(bridge as never);
      const cb = callbacks();
      let failFirst: (error: Error) => void = () => undefined;
      hoisted.enqueue.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            failFirst = reject;
          }),
      );
      const done = speaker.speak('One sentence that is long enough.', cb);
      await flush();
      bridge.requests[0]?.resolve(audio('1'));
      await flush();
      speaker.cancel();
      expect(cb.onEnd).toHaveBeenCalledTimes(1);
      hoisted.stop.mockClear();

      failFirst(new Error('cannot be decoded'));
      await expect(done).resolves.toBeUndefined();
      expect(hoisted.stop).not.toHaveBeenCalled();
      expect(cb.onEnd).toHaveBeenCalledTimes(1);
    });

    it('goes on when a later sentence cannot be played, and tells that the speech is over when the others are done, and not before', async () => {
      const bridge = controlledBridge();
      const speaker = new NaturalSpeaker(bridge as never);
      const cb = callbacks();
      let endFirst: () => void = () => undefined;
      let endThird: () => void = () => undefined;
      hoisted.enqueue
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              endFirst = resolve;
            }),
        )
        .mockImplementationOnce(() => Promise.reject(new Error('cannot be decoded')))
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              endThird = resolve;
            }),
        );
      const done = speaker.speak(THREE, cb);
      await flush();
      hoisted.stop.mockClear();
      bridge.requests[0]?.resolve(audio('1'));
      await flush();
      bridge.requests[1]?.resolve(audio('2'));
      await flush();
      bridge.requests[2]?.resolve(audio('3'));
      await flush();
      expect(hoisted.enqueue).toHaveBeenCalledTimes(3);
      // The second one failed, and the first and the third are still playing: the speech is not over.
      expect(cb.onEnd).not.toHaveBeenCalled();
      endFirst();
      await flush();
      expect(cb.onEnd).not.toHaveBeenCalled();
      endThird();
      await expect(done).resolves.toBeUndefined();
      expect(cb.onEnd).toHaveBeenCalledTimes(1);
      expect(hoisted.stop).not.toHaveBeenCalled();
    });
  });

  it('cancel() stops playback, fires the end callback once and ignores late results', async () => {
    const bridge = controlledBridge();
    const speaker = new NaturalSpeaker(bridge as never);
    const cb = callbacks();
    const done = speaker.speak(
      'The first sentence is long enough. The second sentence is long enough.',
      cb,
    );
    await flush();
    bridge.requests[0]?.resolve(audio('1'));
    await flush();

    speaker.cancel();
    expect(hoisted.stop).toHaveBeenCalled();
    expect(cb.onEnd).toHaveBeenCalledTimes(1);

    bridge.requests[1]?.resolve(audio('2'));
    await done;
    expect(hoisted.enqueue).toHaveBeenCalledTimes(1);
    expect(cb.onEnd).toHaveBeenCalledTimes(1);
  });

  it('starting a new reply cancels the previous one', async () => {
    const bridge = controlledBridge();
    const speaker = new NaturalSpeaker(bridge as never);
    const first = callbacks();
    void speaker.speak('The first reply is long.', first);
    await flush();
    const second = callbacks();
    void speaker.speak('A second reply.', second);
    await flush();
    expect(first.onEnd).toHaveBeenCalledTimes(1);
    expect(bridge.requests.at(-1)?.input.text).toBe('A second reply.');
  });

  it('has nothing to say for text without words', async () => {
    const bridge = controlledBridge();
    const speaker = new NaturalSpeaker(bridge as never);
    const cb = callbacks();
    await speaker.speak('**', cb);
    expect(bridge.requests).toHaveLength(0);
    expect(cb.onStart).not.toHaveBeenCalled();
  });

  it('releases the player on dispose', async () => {
    const speaker = new NaturalSpeaker(controlledBridge() as never);
    await speaker.dispose();
    expect(hoisted.dispose).toHaveBeenCalled();
  });
});

import process from 'node:process';
import { afterEach, describe, expect, it } from 'vitest';
import { MicError, openMic } from '@renderer/lib/voice/mic';
import {
  ANALYSER_LEVEL,
  microphoneWorld,
  type HeldStep,
  type MicFails,
  type MicWorld,
} from './micWorld';

let world: MicWorld | null = null;

/** A browser of fakes, with the steps in `fails` failing, and `openMic` to run over it. */
function browser(fails: MicFails = {}, state?: 'suspended' | 'running'): MicWorld {
  world = microphoneWorld(fails, state === undefined ? {} : { state });
  world.install();
  return world;
}

afterEach(() => {
  world?.restore();
  world = null;
});

/** The rejections that nobody handled while `run` ran: Node tells of one when the tasks of the test are done. */
async function unhandledDuring(run: () => unknown): Promise<unknown[]> {
  const seen: unknown[] = [];
  const note = (reason: unknown): void => {
    seen.push(reason);
  };
  process.on('unhandledRejection', note);
  try {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    process.off('unhandledRejection', note);
  }
  return seen;
}

/** What a test asserts of a microphone that was let go of: every track stopped once, every context closed once. */
function expectLetGo(mic: MicWorld, contexts: number, nodes: number): void {
  expect(mic.tracks).toHaveLength(2);
  for (const track of mic.tracks) expect(track.stop).toHaveBeenCalledOnce();
  expect(mic.contexts).toHaveLength(contexts);
  for (const context of mic.contexts) expect(context.closes).toBe(1);
  expect(mic.nodes).toHaveLength(nodes);
  for (const node of mic.nodes) expect(node.disconnects).toBe(1);
}

describe('openMic: a microphone that opens', () => {
  it.each([
    ['default', {}],
    ['mic-7', { deviceId: { exact: 'mic-7' } }],
  ])(
    'asks for one channel of %s with the echo canceller, the noise suppression and the gain control on',
    async (deviceId, chosen) => {
      const mic = browser();
      await openMic(deviceId);
      expect(mic.getUserMedia).toHaveBeenCalledOnce();
      expect(mic.getUserMedia).toHaveBeenCalledWith({
        video: false,
        audio: {
          ...chosen,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    },
  );

  it('asks for the rate and the size of a chunk that a caller wants', async () => {
    const mic = browser();
    const session = await openMic('default', { sampleRate: 24_000, chunkSamples: 2_400 });
    expect(session.sampleRate).toBe(24_000);
    expect(mic.contexts[0]?.options).toEqual({ sampleRate: 24_000, latencyHint: 'interactive' });
    expect(mic.worklet().options).toMatchObject({ processorOptions: { chunkSamples: 2_400 } });
  });

  it('holds the stream and the context until it is stopped, and gives out what the worklet posts and the level', async () => {
    const mic = browser();
    const session = await openMic('default');
    expect(session.sampleRate).toBe(16_000);
    expect(mic.contexts).toHaveLength(1);
    expect(mic.contexts[0]?.options).toEqual({ sampleRate: 16_000, latencyHint: 'interactive' });
    // The context was suspended, as Chromium starts one, and has been resumed.
    expect(mic.contexts[0]?.state).toBe('running');
    for (const track of mic.tracks) expect(track.stop).not.toHaveBeenCalled();
    expect(mic.contexts[0]?.closes).toBe(0);

    const heard: Array<[Float32Array, number]> = [];
    session.onSamples((samples, rate) => heard.push([samples, rate]));
    const chunk = Float32Array.of(0.1, 0.2, 0.3);
    mic.worklet().post(chunk);
    expect(heard).toEqual([[chunk, 16_000]]);
    expect(session.readLevel()).toBeCloseTo(ANALYSER_LEVEL);
  });

  it('says how long a chunk waited for a busy page: by the clock of the audio, and never less than nothing', async () => {
    const mic = browser();
    const session = await openMic('default');
    const ages: Array<number | undefined> = [];
    session.onSamples((_samples, _rate, ageMs) => ages.push(ageMs));
    const context = mic.contexts[0];
    if (context !== undefined) context.currentTime = 2;
    const chunk = Float32Array.of(0.1);
    mic.worklet().post(chunk, 1.2);
    // A chunk that ends after the time that the context tells of, or that does not say when it ended, has no age.
    mic.worklet().post(chunk, 2.1);
    mic.worklet().post(chunk, Number.NaN);
    expect(ages).toEqual([expect.closeTo(800, 6), 0, 0]);
  });

  it('does not resume a context that runs already', async () => {
    const mic = browser({ resume: new Error('a context that runs is not resumed') }, 'running');
    await expect(openMic('default')).resolves.toMatchObject({ sampleRate: 16_000 });
    expect(mic.contexts[0]?.state).toBe('running');
  });

  it('lets everything go on stop(), once, however often it is called', async () => {
    const mic = browser();
    const session = await openMic('default');
    session.stop();
    session.stop();
    for (const track of mic.tracks) expect(track.stop).toHaveBeenCalledOnce();
    expect(mic.contexts[0]?.closes).toBe(1);
    expect(mic.nodeOf('source').disconnects).toBe(1);
    expect(mic.worklet().disconnects).toBe(1);
  });

  it('lets go of the rest, and does not throw, when a step of stop() fails', async () => {
    const mic = browser({
      stop: new Error('a track would not stop'),
      disconnect: new Error('a node would not disconnect'),
      close: new Error('the context would not close'),
    });
    const session = await openMic('default');
    const unhandled = await unhandledDuring(() => {
      expect(() => session.stop()).not.toThrow();
    });
    expect(unhandled).toEqual([]);
    expect(mic.tracks[1]?.stop).toHaveBeenCalledOnce();
    expect(mic.contexts[0]?.closes).toBe(1);
  });

  it('makes the context again, without a sample rate, when the browser will not make it with one', async () => {
    const mic = browser({ context: new Error('this sample rate is not supported') });
    const session = await openMic('default');
    expect(mic.contexts).toHaveLength(1);
    expect(mic.contexts[0]?.options).toEqual({ latencyHint: 'interactive' });
    expect(session.sampleRate).toBe(48_000);
    for (const track of mic.tracks) expect(track.stop).not.toHaveBeenCalled();
  });
});

describe('openMic: a microphone that fails to open', () => {
  it('refuses with a MicError of the kind that fits, and makes nothing else, when the browser gives no stream', async () => {
    const mic = browser({ getUserMedia: new DOMException('No.', 'NotAllowedError') });
    const error = await openMic('default').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MicError);
    expect(error).toMatchObject({ kind: 'denied' });
    expect(mic.contexts).toHaveLength(0);
    expect(mic.nodes).toHaveLength(0);
  });

  // The stream is live from the moment that it is given: nobody but openMic can stop it until a session is returned.
  it.each([
    {
      step: 'neither audio context can be made',
      fails: (error: Error): MicFails => ({
        context: new Error('the first'),
        fallbackContext: error,
      }),
      contexts: 0,
      nodes: 0,
    },
    {
      step: 'the context cannot be resumed',
      fails: (error: Error): MicFails => ({ resume: error }),
      contexts: 1,
      nodes: 0,
    },
    {
      step: 'the source cannot be made',
      fails: (error: Error): MicFails => ({ source: error }),
      contexts: 1,
      nodes: 0,
    },
    {
      step: 'the analyser cannot be made',
      fails: (error: Error): MicFails => ({ analyser: error }),
      contexts: 1,
      nodes: 1,
    },
    {
      step: 'the capture node cannot be made',
      fails: (error: Error): MicFails => ({ worklet: error }),
      contexts: 1,
      nodes: 2,
    },
    {
      step: 'the gain cannot be made',
      fails: (error: Error): MicFails => ({ gain: error }),
      contexts: 1,
      nodes: 3,
    },
    {
      step: 'a connection fails',
      fails: (error: Error): MicFails => ({ connect: error }),
      contexts: 1,
      nodes: 4,
    },
  ])(
    'lets go of the stream, the context and the nodes, and throws the error of the step that failed, when $step',
    async ({ fails, contexts, nodes }) => {
      const failure = new Error('the step that failed');
      const mic = browser(fails(failure));
      await expect(openMic('default')).rejects.toBe(failure);
      expectLetGo(mic, contexts, nodes);
    },
  );

  it('refuses with a MicError that says why, and lets go, when the capture module cannot be added', async () => {
    const mic = browser({ addModule: new Error('the module is not there') });
    const error = await openMic('default').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MicError);
    expect(error).toMatchObject({ kind: 'unknown', message: 'the module is not there' });
    expectLetGo(mic, 1, 0);
  });

  it('throws the error that failed and not one of the steps that let go, which fail too, and goes on with the rest', async () => {
    const failure = new Error('the step that failed');
    const mic = browser({
      connect: failure,
      stop: new Error('a track would not stop'),
      disconnect: new Error('a node would not disconnect'),
      close: new Error('the context would not close'),
    });
    const unhandled = await unhandledDuring(() => expect(openMic('default')).rejects.toBe(failure));
    expect(unhandled).toEqual([]);
    expectLetGo(mic, 1, 4);
  });
});

// p4-security-review #2: the stream is live from the moment that getUserMedia gives it, and the permission, the capture module and the
// context are awaited after that: a caller that stops or hides had no way to let go of it until the whole set-up was over.
describe('openMic: an attempt that is given up', () => {
  /** A browser of fakes that makes the steps in `hold` wait for the test. */
  function held(hold: readonly HeldStep[]): MicWorld {
    world = microphoneWorld({}, { hold });
    world.install();
    return world;
  }

  const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  /** What `openMic` comes to, for a test that asks while it is still under way. */
  const outcomeOf = (opening: Promise<unknown>): Promise<unknown> =>
    opening.then(
      () => 'opened',
      (error: unknown) => error,
    );

  it.each(['addModule', 'resume'] as const)(
    'lets go of the stream and the context at once, while %s is waited for, and throws the reason of the abort',
    async (step) => {
      const mic = held([step]);
      const controller = new AbortController();
      const outcome = outcomeOf(openMic('default', { signal: controller.signal }));
      await tick();
      expect(mic.contexts).toHaveLength(1);
      for (const track of mic.tracks) expect(track.stop).not.toHaveBeenCalled();

      controller.abort();

      // At once: what was waited for has not come back.
      for (const track of mic.tracks) expect(track.stop).toHaveBeenCalledOnce();
      expect(mic.contexts[0]?.closes).toBe(1);
      expect(await outcome).toBe(controller.signal.reason);
      expect(mic.nodes).toHaveLength(0);
      for (const track of mic.tracks) expect(track.stop).toHaveBeenCalledOnce();
      expect(mic.contexts[0]?.closes).toBe(1);
    },
  );

  it('lets go of a stream that comes after the abort, at once, and makes nothing for it', async () => {
    const mic = held(['getUserMedia']);
    const controller = new AbortController();
    const outcome = outcomeOf(openMic('default', { signal: controller.signal }));
    await tick();

    controller.abort();
    mic.release('getUserMedia');

    expect(await outcome).toBe(controller.signal.reason);
    for (const track of mic.tracks) expect(track.stop).toHaveBeenCalledOnce();
    expect(mic.contexts).toHaveLength(0);
    expect(mic.nodes).toHaveLength(0);
  });

  it('does not ask for the microphone when the abort came before it', async () => {
    const mic = browser();
    const controller = new AbortController();
    controller.abort();

    await expect(openMic('default', { signal: controller.signal })).rejects.toBe(
      controller.signal.reason,
    );

    expect(mic.getUserMedia).not.toHaveBeenCalled();
  });

  it('makes no node for a context that was let go of, when the step that was waited for comes back all the same', async () => {
    const mic = held(['addModule']);
    const controller = new AbortController();
    const outcome = outcomeOf(openMic('default', { signal: controller.signal }));
    await tick();

    mic.release('addModule');
    controller.abort();

    expect(await outcome).toBe(controller.signal.reason);
    expect(mic.nodes).toHaveLength(0);
  });

  it('does not let go of a microphone that opened: an abort after it is no concern of the session, which stops when it is told to', async () => {
    const mic = browser();
    const controller = new AbortController();
    const session = await openMic('default', { signal: controller.signal });

    controller.abort();

    for (const track of mic.tracks) expect(track.stop).not.toHaveBeenCalled();
    expect(mic.contexts[0]?.closes).toBe(0);
    session.stop();
    for (const track of mic.tracks) expect(track.stop).toHaveBeenCalledOnce();
    expect(mic.contexts[0]?.closes).toBe(1);
  });
});

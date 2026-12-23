import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bridge } from '@shared/ipc/bridge';
import type { WorkerConfig, WorkerStatus } from '@shared/ipc/types';
import { silentLogger } from '@shared/logger';
import { SettingsSchema } from '@shared/settings';
import { WakeWordController } from '@main/wake/controller';
import {
  MIC_ERROR_HELP,
  MicError,
  openMic as openRealMic,
  type MicSession,
  type OpenMicOptions,
} from '@renderer/lib/voice/mic';
import type { WakeRecognitionHandlers } from '@renderer/worker/WakeRecognition';
import { WakeWorker, type WakeListener, type WakeWorkerDeps } from '@renderer/worker/WakeWorker';
import { microphoneWorld, type HeldStep, type MicFails, type MicWorld } from '../voice/micWorld';
import { chunk, createFakeMic, type FakeMic } from '../dictation/testUtils';

/**
 * Stands in for the recognition. It does not keep quiet once it is closed, as the real one does: what the worker does
 * with a result that arrives late is what these tests are about.
 */
class FakeListening implements WakeListener {
  fed = 0;
  flushed = 0;
  closed = 0;
  /** What the second look hears; what was heard the first time, unless a test says otherwise. */
  second: string | null = null;
  private last = '';

  constructor(
    readonly modelUrl: string,
    readonly grammar: string[],
    private readonly handlers: WakeRecognitionHandlers,
  ) {}

  feed(): void {
    this.fed += 1;
  }

  flush(): void {
    this.flushed += 1;
  }

  close(): void {
    this.closed += 1;
  }

  hearAgain(): Promise<string> {
    return Promise.resolve(this.second ?? this.last);
  }

  /** A final result: every word heard with this sureness, a second long each. */
  async hear(text: string, conf = 1): Promise<void> {
    this.last = text;
    const words = text
      .split(' ')
      .map((word, index) => ({ word, conf, start: index, end: index + 1 }));
    this.handlers.onFinal(text, words);
    await vi.advanceTimersByTimeAsync(0);
  }

  fail(message: string): void {
    this.handlers.onError(message);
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

const config = (change: Partial<WorkerConfig> = {}): WorkerConfig => ({
  enabled: true,
  micDeviceId: 'mic-1',
  modelUrl: 'beekeeper://app/models/m',
  phrases: ['hey beekeeper'],
  ...change,
});

function setup(
  onStatus?: (status: WorkerStatus) => void,
  /** The real adapter, over a browser of fakes, in place of the fake microphone. */
  realOpenMic?: WakeWorkerDeps['openMic'],
) {
  const invoke = vi.fn((channel: string, payload?: unknown) => {
    if (channel === 'voice:workerStatus') onStatus?.(payload as WorkerStatus);
    return Promise.resolve(undefined);
  });
  const bridge = { role: 'worker', invoke, on: vi.fn() } as unknown as Bridge<'worker'>;
  const mics: FakeMic[] = [];
  const listenings: FakeListening[] = [];
  const openMic = vi.fn((_deviceId: string, _options?: OpenMicOptions): Promise<MicSession> => {
    const mic = createFakeMic();
    mics.push(mic);
    return Promise.resolve(mic.session);
  });
  const deps: WakeWorkerDeps = {
    openMic: realOpenMic ?? openMic,
    listen: (_models, modelUrl, grammar, handlers) => {
      const listening = new FakeListening(modelUrl, JSON.parse(grammar) as string[], handlers);
      listenings.push(listening);
      return listening;
    },
  };
  const worker = new WakeWorker(bridge, deps);
  const sent = (channel: string) =>
    invoke.mock.calls.filter(([name]) => name === channel).map(([, payload]) => payload);
  const nth = <T>(list: T[], index: number): T => {
    const item = list[index];
    if (item === undefined) throw new Error(`There is no item ${index}.`);
    return item;
  };
  return {
    worker,
    invoke,
    openMic,
    mics,
    listenings,
    sent,
    states: () => sent('voice:workerStatus') as Array<{ state: string; message?: string }>,
    wakes: () => sent('voice:wakeDetected'),
    mic: (index = 0) => nth(mics, index),
    listening: (index = 0) => nth(listenings, index),
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('WakeWorker: what it listens for', () => {
  it('listens for the phrase that it is configured with, and for nothing else', async () => {
    const { worker, listenings, listening, states } = setup();
    worker.setConfig(config({ phrases: ['Hey  Jarvis'] }));
    await settle();
    expect(listenings).toHaveLength(1);
    expect(listening().modelUrl).toBe('beekeeper://app/models/m');
    expect(listening().grammar).toEqual(['hey jarvis', '[unk]']);
    expect(states()).toEqual([{ state: 'loading' }, { state: 'armed' }]);
  });

  it.each([[[]], [['']], [['   ']], [['hey beekeeper']]])(
    'listens for the built-in phrase and its other spelling when it is given %j',
    async (phrases) => {
      const { worker, listening } = setup();
      worker.setConfig(config({ phrases }));
      await settle();
      expect(listening().grammar).toEqual(['hey beekeeper', 'hey bee keeper', '[unk]']);
    },
  );

  it('does not listen at all for a phrase that may not wake Beekeeper, and says so', async () => {
    const { worker, openMic, listenings, states } = setup();
    worker.setConfig(config({ phrases: ['stop it'] }));
    await settle();
    expect(openMic).not.toHaveBeenCalled();
    expect(listenings).toHaveLength(0);
    expect(states()).toEqual([{ state: 'error', message: 'The wake phrase is not valid.' }]);
  });

  it('starts again with a new grammar when only the phrase changes, and not when nothing does', async () => {
    const { worker, openMic, mic, listenings, listening } = setup();
    worker.setConfig(config({ phrases: ['hey jarvis'] }));
    await settle();
    worker.setConfig(config({ phrases: ['hey jarvis'] }));
    await settle();
    expect(openMic).toHaveBeenCalledTimes(1);

    worker.setConfig(config({ phrases: ['hey nova'] }));
    await settle();
    expect(openMic).toHaveBeenCalledTimes(2);
    expect(mic(0).stop).toHaveBeenCalledOnce();
    expect(listening(0).closed).toBe(1);
    expect(listenings).toHaveLength(2);
    expect(listening(1).grammar).toEqual(['hey nova', '[unk]']);
  });
});

describe('WakeWorker: when it wakes', () => {
  it('wakes on a final result that has the phrase in it, and says which phrase it was', async () => {
    const { worker, listening, wakes } = setup();
    worker.setConfig(config({ phrases: ['hey jarvis'] }));
    await settle();
    await listening().hear('um hey jarvis what time is it');
    expect(wakes()).toEqual([{ phrase: 'hey jarvis' }]);
  });

  it('wakes on the other spelling of the built-in phrase, and says the phrase itself', async () => {
    const { worker, listening, wakes } = setup();
    worker.setConfig(config());
    await settle();
    await listening().hear('hey bee keeper');
    expect(wakes()).toEqual([{ phrase: 'hey beekeeper' }]);
  });

  it.each([
    'hey beekeepers',
    'they beekeeper',
    'heybeekeeper',
    'hey keeper',
    'beekeeper',
    '[unk]',
    'hey [unk] beekeeper',
  ])('does not wake on %j, which only looks like the phrase', async (text) => {
    const { worker, listening, wakes } = setup();
    worker.setConfig(config());
    await settle();
    await listening().hear(text);
    expect(wakes()).toEqual([]);
  });

  // Words and sureness as the model gave them for speech that was measured: "a beekeeper" forced into "hey".
  it('does not wake when the first word of the phrase was not heard clearly', async () => {
    const { worker, listening, wakes } = setup();
    worker.setConfig(config());
    await settle();
    await listening().hear('hey beekeeper', 0.64);
    expect(wakes()).toEqual([]);
  });

  it.each(['hey bookkeeper', 'a bookkeeper', ''])(
    'does not wake when the second look heard %j',
    async (second) => {
      const { worker, listening, wakes } = setup();
      worker.setConfig(config());
      await settle();
      listening().second = second;
      await listening().hear('hey beekeeper');
      expect(wakes()).toEqual([]);
    },
  );

  it.each(['a beekeeper', 'hey bee keeper'])(
    'wakes when the second look heard %j, which has the word that matters',
    async (second) => {
      const { worker, listening, wakes } = setup();
      worker.setConfig(config());
      await settle();
      listening().second = second;
      await listening().hear('hey beekeeper');
      expect(wakes()).toHaveLength(1);
    },
  );

  it('does not wake for a second look that ends after a pause', async () => {
    const { worker, listening, wakes } = setup();
    worker.setConfig(config());
    await settle();
    let answer: (text: string) => void = () => undefined;
    listening().hearAgain = () => new Promise<string>((resolve) => (answer = resolve));
    await listening().hear('hey beekeeper');
    worker.setPaused(true);
    await settle();
    answer('hey beekeeper');
    await settle();
    expect(wakes()).toEqual([]);
  });

  it('opens a new recognition after a wake, and closes the one that heard it', async () => {
    const { worker, listenings, listening } = setup();
    worker.setConfig(config());
    await settle();
    await listening(0).hear('hey beekeeper');
    expect(listening(0).closed).toBe(1);
    expect(listenings).toHaveLength(2);
  });

  it('wakes only once inside the cooldown, and again after it', async () => {
    const { worker, listening, wakes } = setup();
    worker.setConfig(config());
    await settle();
    await listening(0).hear('hey beekeeper');
    await listening(1).hear('hey beekeeper');
    expect(wakes()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(3000);
    await listening(1).hear('hey beekeeper');
    expect(wakes()).toHaveLength(2);
  });

  it('replaces the recognition every five minutes, with the same grammar', async () => {
    const { worker, listenings, listening } = setup();
    worker.setConfig(config({ phrases: ['hey jarvis'] }));
    await settle();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(listenings).toHaveLength(2);
    expect(listening(0).closed).toBe(1);
    expect(listening(1).grammar).toEqual(['hey jarvis', '[unk]']);
  });
});

describe('WakeWorker: what arrives late is dropped', () => {
  it('ignores a result from the listening that a new phrase replaced, whatever it says', async () => {
    const { worker, listening, wakes } = setup();
    worker.setConfig(config({ phrases: ['hey jarvis'] }));
    await settle();
    worker.setConfig(config({ phrases: ['hey nova'] }));
    await settle();

    await listening(0).hear('hey jarvis');
    await listening(0).hear('hey nova');
    expect(wakes()).toEqual([]);

    await listening(1).hear('hey nova');
    expect(wakes()).toEqual([{ phrase: 'hey nova' }]);
  });

  it('ignores a result from before a pause, also after the pause is over and the same phrase is listened for', async () => {
    const { worker, listening, wakes } = setup();
    worker.setConfig(config());
    await settle();
    worker.setPaused(true);
    await settle();
    await listening(0).hear('hey beekeeper');
    expect(wakes()).toEqual([]);

    worker.setPaused(false);
    await settle();
    await listening(0).hear('hey beekeeper');
    expect(wakes()).toEqual([]);

    await listening(1).hear('hey beekeeper');
    expect(wakes()).toHaveLength(1);
  });

  it('ignores a result that arrives after the wake word was turned off or the worker was disposed', async () => {
    const off = setup();
    off.worker.setConfig(config());
    await settle();
    off.worker.setConfig(config({ enabled: false }));
    await settle();
    await off.listening().hear('hey beekeeper');
    expect(off.wakes()).toEqual([]);

    const gone = setup();
    gone.worker.setConfig(config());
    await settle();
    gone.worker.dispose();
    await gone.listening().hear('hey beekeeper');
    expect(gone.wakes()).toEqual([]);
  });

  it('does not report an error of a listening that was stopped, and reports one of the listening that runs', async () => {
    const { worker, listening, states } = setup();
    worker.setConfig(config());
    await settle();
    worker.setPaused(true);
    await settle();
    listening(0).fail('late');
    expect(states()).toEqual([{ state: 'loading' }, { state: 'armed' }, { state: 'paused' }]);

    worker.setPaused(false);
    await settle();
    listening(1).fail('the model is damaged');
    expect(states().at(-1)).toEqual({ state: 'error', message: 'the model is damaged' });
  });

  it('lets go of a microphone that opened after the worker was disposed, and does not arm', async () => {
    const { worker, openMic, listenings, states } = setup();
    const opening = deferred<MicSession>();
    openMic.mockImplementationOnce(() => opening.promise);
    worker.setConfig(config());
    await settle();
    worker.dispose();

    const late = createFakeMic();
    opening.settle(late.session);
    await settle();
    expect(late.stop).toHaveBeenCalledOnce();
    expect(listenings).toHaveLength(0);
    expect(states()).toEqual([{ state: 'loading' }]);
  });

  it('does not report a microphone that failed to open after the worker was disposed', async () => {
    const { worker, openMic, states } = setup();
    const opening = deferred<MicSession>();
    openMic.mockImplementationOnce(() => opening.promise);
    worker.setConfig(config());
    await settle();
    worker.dispose();
    opening.fail(new MicError('denied', 'blocked'));
    await settle();
    expect(states()).toEqual([{ state: 'loading' }]);
  });
});

describe('WakeWorker: what is wanted changes while it starts', () => {
  /** What the main process is told of "armed" is not answered: nothing that waits for the answer has let anything go. */
  function armedIsNotAnswered(invoke: ReturnType<typeof setup>['invoke']) {
    const answered = deferred<undefined>();
    invoke.mockImplementation((channel, payload) =>
      channel === 'voice:workerStatus' && (payload as WorkerStatus).state === 'armed'
        ? answered.promise
        : Promise.resolve(undefined),
    );
    return answered;
  }

  it.each([
    ['a pause arrived', (worker: WakeWorker) => worker.setPaused(true), 'paused'],
    [
      'the wake word was turned off',
      (worker: WakeWorker) => worker.setConfig(config({ enabled: false })),
      'off',
    ],
  ] as const)(
    'lets go of a microphone that opens after %s, as it opens, and does not arm',
    async (_what, change, state) => {
      const { worker, invoke, openMic, listenings, states } = setup();
      const opening = deferred<MicSession>();
      openMic.mockImplementationOnce(() => opening.promise);
      armedIsNotAnswered(invoke);
      worker.setConfig(config());
      await settle();
      change(worker);
      await settle();

      const late = createFakeMic();
      opening.settle(late.session);
      await settle();
      expect(late.stop).toHaveBeenCalledOnce();
      expect(listenings).toHaveLength(0);
      expect(states()).toEqual([{ state: 'loading' }, { state }]);
    },
  );

  it('does not listen for a phrase that was replaced while the microphone opened, and listens for the new one', async () => {
    const { worker, openMic, mics, listenings, listening, states } = setup();
    const opening = deferred<MicSession>();
    openMic.mockImplementationOnce(() => opening.promise);
    worker.setConfig(config({ phrases: ['hey jarvis'] }));
    await settle();
    worker.setConfig(config({ phrases: ['hey nova'] }));
    await settle();

    const late = createFakeMic();
    opening.settle(late.session);
    await settle();
    expect(late.stop).toHaveBeenCalledOnce();
    expect(mics).toHaveLength(1);
    expect(listenings).toHaveLength(1);
    expect(listening().grammar).toEqual(['hey nova', '[unk]']);
    expect(states()).toEqual([{ state: 'loading' }, { state: 'loading' }, { state: 'armed' }]);
  });

  it('does not ask for the microphone when a pause arrives while it is told that the wake word loads', async () => {
    const { worker, invoke, openMic, states } = setup();
    const told = deferred<undefined>();
    invoke.mockImplementationOnce(() => told.promise);
    worker.setConfig(config());
    await settle();
    worker.setPaused(true);
    told.settle(undefined);
    await settle();
    expect(openMic).not.toHaveBeenCalled();
    expect(states()).toEqual([{ state: 'loading' }, { state: 'paused' }]);
  });

  it('lets go of the microphone as a pause arrives, and does not wait for what the main process is told', async () => {
    const { worker, invoke, mic, listening, states } = setup();
    const answered = armedIsNotAnswered(invoke);
    worker.setConfig(config());
    await settle();
    expect(states()).toEqual([{ state: 'loading' }, { state: 'armed' }]);

    worker.setPaused(true);
    expect(mic().stop).toHaveBeenCalledOnce();
    expect(listening().closed).toBe(1);

    answered.settle(undefined);
    await settle();
    expect(states().at(-1)).toEqual({ state: 'paused' });
    expect(mic().stop).toHaveBeenCalledOnce();
  });

  it('lets go of the microphone that was asked for before a pause that is over again when it opens, and listens with the one that it asks for then', async () => {
    const { worker, openMic, mics, mic, listenings, states } = setup();
    const opening = deferred<MicSession>();
    openMic.mockImplementationOnce(() => opening.promise);
    worker.setConfig(config());
    await settle();
    worker.setPaused(true);
    worker.setPaused(false);
    await settle();

    const late = createFakeMic();
    opening.settle(late.session);
    await settle();
    expect(late.stop).toHaveBeenCalledOnce();
    expect(mics).toHaveLength(1);
    expect(mic(0).stop).not.toHaveBeenCalled();
    expect(listenings).toHaveLength(1);
    expect(states().at(-1)).toEqual({ state: 'armed' });
  });
});

describe('WakeWorker: the microphone that is being asked for when what is wanted changes', () => {
  /** The signal that the worker gave to its n-th attempt to open the microphone: it is not given up without one. */
  const signalOf = (openMic: ReturnType<typeof setup>['openMic'], attempt = 0): AbortSignal => {
    const signal = openMic.mock.calls[attempt]?.[1]?.signal;
    if (signal === undefined) throw new Error(`Attempt ${attempt} was made without a signal.`);
    return signal;
  };

  let world: MicWorld | null = null;

  /** A browser of fakes that makes the steps in `hold` wait for the test, for the page's own `openMic` to run over. */
  const browser = (hold: readonly HeldStep[]): MicWorld => {
    world = microphoneWorld({}, { hold });
    world.install();
    return world;
  };

  afterEach(() => {
    world?.restore();
    world = null;
  });

  it('lets go of the tracks and the context of a microphone that is being set up as a pause arrives, and never says armed', async () => {
    const mic = browser(['addModule']);
    const { worker, states } = setup(undefined, openRealMic);
    worker.setConfig(config());
    await settle();
    // The browser has given the stream, and the capture module is being added.
    expect(mic.contexts).toHaveLength(1);
    for (const track of mic.tracks) expect(track.stop).not.toHaveBeenCalled();

    worker.setPaused(true);

    // At once: what is waited for has not come back.
    for (const track of mic.tracks) expect(track.stop).toHaveBeenCalledOnce();
    expect(mic.contexts[0]?.closes).toBe(1);
    await settle();
    expect(mic.nodes).toHaveLength(0);
    expect(states()).toEqual([{ state: 'loading' }, { state: 'paused' }]);
  });

  it('lets go of a stream that is given after a pause as it is given, and builds nothing for it', async () => {
    const mic = browser(['getUserMedia']);
    const { worker, states } = setup(undefined, openRealMic);
    worker.setConfig(config());
    await settle();
    expect(mic.getUserMedia).toHaveBeenCalledOnce();

    worker.setPaused(true);
    mic.release('getUserMedia');
    await settle();

    for (const track of mic.tracks) expect(track.stop).toHaveBeenCalledOnce();
    expect(mic.contexts).toHaveLength(0);
    expect(states()).toEqual([{ state: 'loading' }, { state: 'paused' }]);
  });

  it.each([
    ['a pause arrives', (worker: WakeWorker) => worker.setPaused(true), [{ state: 'paused' }]],
    [
      'the wake word is turned off',
      (worker: WakeWorker) => worker.setConfig(config({ enabled: false })),
      [{ state: 'off' }],
    ],
    ['the worker is disposed', (worker: WakeWorker) => worker.dispose(), []],
  ] as const)(
    'gives up the attempt at once when %s, and tells nothing of the failure that is the end of it',
    async (_what, change, told) => {
      const { worker, openMic, listenings, states } = setup();
      const opening = deferred<MicSession>();
      openMic.mockImplementationOnce(() => opening.promise);
      worker.setConfig(config());
      await settle();
      const given = signalOf(openMic);
      expect(given.aborted).toBe(false);

      change(worker);

      expect(given.aborted).toBe(true);
      // `openMic` ends an attempt that was given up with the reason of the abort.
      opening.fail(given.reason);
      await settle();
      expect(listenings).toHaveLength(0);
      expect(states()).toEqual([{ state: 'loading' }, ...told]);
    },
  );

  it('gives up the attempt of what another phrase replaces, and asks for the microphone again with a signal of its own', async () => {
    const { worker, openMic, listenings, listening, states } = setup();
    const opening = deferred<MicSession>();
    openMic.mockImplementationOnce(() => opening.promise);
    worker.setConfig(config({ phrases: ['hey jarvis'] }));
    await settle();
    const first = signalOf(openMic);

    worker.setConfig(config({ phrases: ['hey nova'] }));
    expect(first.aborted).toBe(true);
    opening.fail(first.reason);
    await settle();

    expect(openMic).toHaveBeenCalledTimes(2);
    const second = signalOf(openMic, 1);
    expect(second).not.toBe(first);
    expect(second.aborted).toBe(false);
    expect(listenings).toHaveLength(1);
    expect(listening().grammar).toEqual(['hey nova', '[unk]']);
    expect(states()).toEqual([{ state: 'loading' }, { state: 'loading' }, { state: 'armed' }]);
  });

  it('gives up the attempt of a pause that is over again before the microphone is there, and asks again at once', async () => {
    const { worker, openMic, states } = setup();
    const opening = deferred<MicSession>();
    openMic.mockImplementationOnce(() => opening.promise);
    worker.setConfig(config());
    await settle();
    const first = signalOf(openMic);

    worker.setPaused(true);
    worker.setPaused(false);
    expect(first.aborted).toBe(true);
    opening.fail(first.reason);
    await settle();

    expect(openMic).toHaveBeenCalledTimes(2);
    expect(signalOf(openMic, 1).aborted).toBe(false);
    expect(states().at(-1)).toEqual({ state: 'armed' });
    expect(states().filter(({ state }) => state === 'error')).toEqual([]);
  });

  it('keeps the attempt while what is wanted is the same, however often it is said', async () => {
    const { worker, openMic, states } = setup();
    const opening = deferred<MicSession>();
    openMic.mockImplementationOnce(() => opening.promise);
    worker.setConfig(config());
    await settle();
    const given = signalOf(openMic);

    worker.setConfig(config());
    worker.setPaused(false);
    worker.setConfig(config());
    await settle();
    expect(given.aborted).toBe(false);

    const late = createFakeMic();
    opening.settle(late.session);
    await settle();
    expect(openMic).toHaveBeenCalledOnce();
    expect(late.stop).not.toHaveBeenCalled();
    expect(states()).toEqual([{ state: 'loading' }, { state: 'armed' }]);
  });
});

describe('WakeWorker: its state', () => {
  it('says off when it is turned off, paused while it is paused, and listens again afterwards', async () => {
    const { worker, mics, states } = setup();
    worker.setConfig(config());
    await settle();
    worker.setPaused(true);
    await settle();
    expect(mics[0]?.stop).toHaveBeenCalledOnce();
    worker.setPaused(false);
    await settle();
    expect(mics).toHaveLength(2);
    worker.setConfig(config({ enabled: false }));
    await settle();
    expect(states().map((status) => status.state)).toEqual([
      'loading',
      'armed',
      'paused',
      'loading',
      'armed',
      'off',
    ]);
  });

  it('lets go of the microphone and the recognition when the recognition fails, and tells it once (c-wire 022317 F1)', async () => {
    const { worker, mic, listening, states } = setup();
    worker.setConfig(config());
    await settle();

    listening().fail('the model is damaged');
    await settle();
    expect(mic().stop).toHaveBeenCalledOnce();
    expect(listening().closed).toBe(1);
    expect(states().at(-1)).toEqual({ state: 'error', message: 'the model is damaged' });

    // What the stopped recognition says after that is nobody's.
    listening().fail('again');
    await settle();
    expect(mic().stop).toHaveBeenCalledOnce();
    expect(states().filter((status) => status.state === 'error')).toHaveLength(1);
  });

  it('listens again when the same settings are run again after the recognition failed', async () => {
    const { worker, mics, listenings, states } = setup();
    worker.setConfig(config());
    await settle();
    listenings[0]?.fail('the model is damaged');
    await settle();

    worker.setConfig(config());
    await settle();
    expect(mics).toHaveLength(2);
    expect(listenings).toHaveLength(2);
    expect(states().at(-1)).toEqual({ state: 'armed' });
  });

  it('explains why the microphone could not be opened', async () => {
    const { worker, openMic, states } = setup();
    openMic.mockRejectedValueOnce(new MicError('denied', 'blocked'));
    worker.setConfig(config());
    await settle();
    expect(states()).toEqual([
      { state: 'loading' },
      { state: 'error', message: MIC_ERROR_HELP.denied },
    ]);
  });
});

describe('WakeWorker: the speech gate', () => {
  it('feeds the recognition only while someone speaks, and asks it for its final result once the speech is over', async () => {
    const { worker, mic, listening } = setup();
    worker.setConfig(config());
    await settle();

    for (let count = 0; count < 5; count += 1) mic().push(chunk('silence'));
    expect(listening().fed).toBe(0);
    expect(listening().flushed).toBe(0);

    mic().push(chunk('speech'));
    const whileSpeaking = listening().fed;
    expect(whileSpeaking).toBeGreaterThan(0);
    expect(listening().flushed).toBe(0);

    // The gate stays open for the one second after the speech, which is fed too, and then it closes.
    for (let count = 0; count < 10; count += 1) mic().push(chunk('silence'));
    expect(listening().fed).toBe(whileSpeaking + 10);
    expect(listening().flushed).toBe(1);

    for (let count = 0; count < 5; count += 1) mic().push(chunk('silence'));
    expect(listening().fed).toBe(whileSpeaking + 10);
    expect(listening().flushed).toBe(1);
  });
});

describe('WakeWorker run by the controller of the main process', () => {
  it('leaves nothing listening behind an idle tray icon when the recognition fails, and listens again when the settings are evaluated again (c-wire 022317 F1)', async () => {
    const armed: boolean[] = [];
    let controller: WakeWordController | null = null;
    const { worker, mics, mic, listening } = setup((status) => controller?.handleStatus(status));
    controller = new WakeWordController({
      getSettings: () => SettingsSchema.parse({ voice: { wakeWord: true, micDeviceId: 'mic-1' } }),
      modelUrl: () => 'beekeeper://app/models/m',
      worker: {
        run: (workerConfig, paused) => {
          worker.setConfig(workerConfig);
          worker.setPaused(paused);
        },
        stop: () => worker.dispose(),
      },
      publish: () => undefined,
      setArmed: (value) => armed.push(value),
      wake: () => undefined,
      batterySaverOn: () => Promise.resolve(false),
      logger: silentLogger,
    });

    controller.evaluate();
    await settle();
    expect(armed.at(-1)).toBe(true);

    listening().fail('the model is damaged');
    await settle();
    expect(armed.at(-1)).toBe(false);
    expect(mic().stop).toHaveBeenCalledOnce();

    controller.evaluate();
    await settle();
    expect(mics).toHaveLength(2);
    expect(armed.at(-1)).toBe(true);
  });
});

describe('WakeWorker over the real microphone adapter', () => {
  let world: MicWorld | null = null;

  afterEach(() => {
    world?.restore();
    world = null;
  });

  it.each([
    [
      'the audio context cannot be resumed',
      { resume: new Error('The context cannot be resumed.') },
    ],
    ['the capture node cannot be made', { worklet: new Error('The capture node cannot be made.') }],
  ] as Array<[string, MicFails]>)(
    'lets the microphone go and leaves the tray icon idle, with the error told, when %s',
    async (_step, fails) => {
      const mic = microphoneWorld(fails);
      world = mic;
      mic.install();
      const armed: boolean[] = [];
      let controller: WakeWordController | null = null;
      const { worker, states } = setup((status) => controller?.handleStatus(status), openRealMic);
      controller = new WakeWordController({
        getSettings: () =>
          SettingsSchema.parse({ voice: { wakeWord: true, micDeviceId: 'mic-1' } }),
        modelUrl: () => 'beekeeper://app/models/m',
        worker: {
          run: (workerConfig, paused) => {
            worker.setConfig(workerConfig);
            worker.setPaused(paused);
          },
          stop: () => worker.dispose(),
        },
        publish: () => undefined,
        setArmed: (value) => armed.push(value),
        wake: () => undefined,
        batterySaverOn: () => Promise.resolve(false),
        logger: silentLogger,
      });

      controller.evaluate();
      await settle();

      const reported = states().map(({ state }) => state);
      expect(reported.at(-1)).toBe('error');
      expect(reported).not.toContain('armed');
      expect(armed).not.toContain(true);
      // The controller gives the worker its config and then its pause, and the worker tries again at once: every try
      // that was made let go of what it got, since the fakes hand out the same stream each time.
      const tries = mic.getUserMedia.mock.calls.length;
      expect(tries).toBeGreaterThan(0);
      expect(mic.contexts).toHaveLength(tries);
      for (const track of mic.tracks) expect(track.stop).toHaveBeenCalledTimes(tries);
      for (const context of mic.contexts) expect(context.closes).toBe(1);
    },
  );
});

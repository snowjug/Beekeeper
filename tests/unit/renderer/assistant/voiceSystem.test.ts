import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  SpeechTokenResult,
  SpeechState,
  SynthesizeResult,
  VoiceModelState,
} from '@shared/ipc/types';
import type { ConfirmCard } from '@shared/cards';
import type { TaskView } from '@shared/hive/task';
import type { SpeechPackId } from '@shared/speech/packs';
import { AssistantController, type VoiceReply } from '@renderer/assistant/controller';
import type { LiveLoop, LiveLoopHandlers, LiveStartOutcome } from '@renderer/assistant/live/loop';
import { useAssistantStore, type AssistantSettings } from '@renderer/assistant/store';
import type { AzureSpeakOptions } from '@renderer/assistant/voice/azure';
import {
  createVoiceSystem,
  type BargeSupport,
  type VoiceSystem,
} from '@renderer/assistant/voice/system';
import {
  BargeMonitor,
  OWN_SOUND_TAIL_MS,
  type BargeDetectorLike,
  type BargeVerdict,
} from '@renderer/assistant/voice/bargeMonitor';
import {
  MIC_ERROR_HELP,
  MicError,
  type MicSession,
  type OpenMicOptions,
} from '@renderer/lib/voice/mic';
import { propertyAsync } from '../../support/property';
import { baseHandlers, createBridge, VIEW, type Handler } from './support';
import {
  DAVID,
  ZIRA,
  deferred,
  fakeMic,
  installFrames,
  installSpeechSynthesis,
  modelStatus,
  settingsWith,
  settle,
  speechState,
  type Deferred,
  type FakeMic,
} from './voiceSupport';

const hoisted = vi.hoisted(() => {
  /** Stands in for the Whisper recognition: the test says when the decode ends. */
  class FakeRecognition {
    static readonly made: FakeRecognition[] = [];
    static failWith: Error | null = null;
    text = '';
    readonly feed = vi.fn<(samples: Float32Array, sampleRate: number) => void>();
    readonly close = vi.fn<() => void>();
    private decodeEnds: (text: string) => void = () => undefined;
    readonly finish = vi.fn<() => Promise<string>>(
      () =>
        new Promise<string>((resolve) => {
          this.decodeEnds = resolve;
        }),
    );

    constructor(
      _transcribe?: unknown,
      readonly handlers: {
        onText: (text: string) => void;
        onError: (message: string) => void;
      } = { onText: () => undefined, onError: () => undefined },
      _speechSeconds?: unknown,
      /** What the runner says of the capture that this recognizer hears. */
      readonly options: { answering?: boolean } = {},
    ) {
      if (FakeRecognition.failWith) throw FakeRecognition.failWith;
      FakeRecognition.made.push(this);
    }

    decoded(text: string): void {
      this.decodeEnds(text);
    }

    /** What the recognizer says while it listens: words that are not final yet, or a problem. */
    heard(text: string): void {
      this.handlers.onText(text);
    }

    failed(message: string): void {
      this.handlers.onError(message);
    }
  }

  /** Stands in for the Azure recognition: it is not Whisper, which hears an utterance only once it is over. */
  class FakeAzureRecognition {
    static readonly made: FakeAzureRecognition[] = [];
    text = '';
    readonly feed = vi.fn<(samples: Float32Array, sampleRate: number) => void>();
    readonly close = vi.fn<() => void>();
    private decodeEnds: (text: string) => void = () => undefined;
    readonly finish = vi.fn<() => Promise<string>>(
      () =>
        new Promise<string>((resolve) => {
          this.decodeEnds = resolve;
        }),
    );

    constructor(
      _sdk?: unknown,
      _token?: unknown,
      readonly handlers: {
        onText: (text: string) => void;
        onError: (message: string) => void;
      } = { onText: () => undefined, onError: () => undefined },
    ) {
      FakeAzureRecognition.made.push(this);
    }

    decoded(text: string): void {
      this.decodeEnds(text);
    }
  }

  return {
    FakeRecognition,
    FakeAzureRecognition,
    openMic: vi.fn<(deviceId: string, options?: OpenMicOptions) => Promise<MicSession>>(),
    /** What the earcons say of themselves when they are played: for how long they sound, in seconds. */
    earcon: vi.fn<(kind: string) => number | undefined>(),
    earconsDispose: vi.fn<() => void>(),
    enqueue: vi.fn<() => Promise<void>>(),
    playerStop: vi.fn<() => void>(),
    playerDispose: vi.fn<() => Promise<void>>(),
    /** What each player was made with: the tap that is told what is played, when the page listens over the answer. */
    playerOptions: [] as Array<{
      onPlayed?: (
        samples: Float32Array,
        sampleRate: number,
        startMs: number,
        level: number,
      ) => void;
    }>,
    azureSpeak:
      vi.fn<
        (sdk: unknown, token: SpeechTokenResult, text: string, options: AzureSpeakOptions) => void
      >(),
    azureCancel: vi.fn<() => void>(),
    loadSpeechSdk: vi.fn<() => Promise<unknown>>(),
  };
});

vi.mock('@renderer/lib/voice/mic', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, openMic: hoisted.openMic };
});
vi.mock('@renderer/assistant/voice/earcons', () => ({
  Earcons: class {
    play = hoisted.earcon;
    dispose = hoisted.earconsDispose;
  },
}));
vi.mock('@renderer/lib/voice/player', () => ({
  SpeechPlayer: class {
    enqueue = hoisted.enqueue;
    stop = hoisted.playerStop;
    dispose = hoisted.playerDispose;
    constructor(options: (typeof hoisted.playerOptions)[number] = {}) {
      hoisted.playerOptions.push(options);
    }
  },
}));
vi.mock('@renderer/lib/voice/whisperSession', () => ({
  WhisperRecognitionSession: hoisted.FakeRecognition,
}));
vi.mock('@renderer/assistant/voice/azure', () => ({
  AzureRecognitionSession: hoisted.FakeAzureRecognition,
  AzureSpeaker: class {
    speak = hoisted.azureSpeak;
    cancel = hoisted.azureCancel;
  },
  loadSpeechSdk: hoisted.loadSpeechSdk,
}));

const systems: VoiceSystem[] = [];

const TOKEN: SpeechTokenResult = { token: 'tok', region: 'westeurope', expiresAt: 1 };
const AZURE_VOICE = settingsWith((view) => {
  view.voice.ttsEngine = 'azure';
  view.ai.useAzureSpeech = true;
  view.keysSaved.speechKey = true;
});
const SYSTEM_VOICE = settingsWith((view) => {
  view.voice.ttsEngine = 'system';
  view.voice.ttsVoiceUri = 'zira';
  view.voice.ttsRate = 1.5;
});

const store = () => useAssistantStore.getState();
const ui = () => {
  const { listening, orb, speaking } = store();
  return { listening, orb, speaking };
};
const earcons = (): string[] => hoisted.earcon.mock.calls.map(([kind]) => kind);

function recognition(index = 0): InstanceType<typeof hoisted.FakeRecognition> {
  const made = hoisted.FakeRecognition.made[index];
  if (!made) throw new Error(`recognition session ${index + 1} was never made`);
  return made;
}

/**
 * The words that the main process says are a stop, in these tests (`assistant:readsAsStop`): what it makes of words is for the commands to say, and is tested with the real engine in
 * tests/unit/main/assistant/readsAsStop.test.ts. Here it is only what the bar does with the answer.
 */
const STOPS_SAID: readonly string[] = [
  'stop',
  'Stop.',
  'never mind',
  'Cancel!',
  "that's all",
  'Hey Beekeeper, stop please',
  'forget that',
  'Forget it.',
  'please forget about it',
  'रुको',
  'रुको जी',
  'प्लीज़ रुको',
  'प्लीज रुको',
  'बस कीजिए',
  'रुक जाइए',
  'अरे यार रुको',
  'ruko ji',
  'chup ho jao ji',
];

interface BootOptions {
  settings?: AssistantSettings;
  /** Speech packs that are downloaded: Whisper and the natural voice unless said otherwise. */
  packs?: readonly SpeechPackId[];
  /** Windows voices that are installed when the page starts. */
  voices?: SpeechSynthesisVoice[];
  handlers?: Record<string, Handler>;
  /** What listens over the answer that is said; none: nothing does. */
  barge?: BargeSupport;
  /** A live conversation that the page can hold; none: it cannot. */
  live?: (handlers: LiveLoopHandlers) => LiveLoop;
  /** Closes a bar that the wake word opened for nothing. */
  dismiss?: () => void;
}

/** The voice system on a fake bridge, a fake microphone that opens when the test says so, and frames that run when it says so. */
async function boot(options: BootOptions = {}) {
  const frames = installFrames();
  const synth = installSpeechSynthesis(options.voices ?? [ZIRA]);
  const opens: Array<Deferred<MicSession>> = [];
  /** What each attempt to open the microphone can be given up with. */
  const signals: Array<AbortSignal | undefined> = [];
  hoisted.openMic.mockImplementation((_deviceId, openOptions) => {
    const gate = deferred<MicSession>();
    opens.push(gate);
    signals.push(openOptions?.signal);
    return gate.promise;
  });
  const fake = createBridge({
    'speech:status': () => speechState(options.packs ?? ['whisper-small', 'supertonic-3']),
    'voice:modelStatus': () => modelStatus('missing'),
    'ai:speechToken': () => null,
    'glow:set': () => undefined,
    'voice:micActive': () => undefined,
    'speech:preload': () => undefined,
    'speech:ensurePack': () => speechState([]),
    'speech:synthesize': () => Promise.reject(new Error('the voice engine is not there')),
    'window:openSettings': () => undefined,
    'os:openMicSettings': () => true,
    'assistant:readsAsStop': (input) => STOPS_SAID.includes((input as { text: string }).text),
    ...options.handlers,
  });
  store().setSettings(options.settings ?? VIEW);
  const submit = vi.fn<(text: string, superseded: () => boolean) => Promise<VoiceReply>>(() =>
    Promise.resolve({ speech: null }),
  );
  const answer = vi.fn<(taskId: string, questionId: number, text: string) => Promise<boolean>>(() =>
    Promise.resolve(true),
  );
  const system = createVoiceSystem({
    bridge: fake.bridge,
    submit,
    answer,
    ...(options.barge === undefined ? {} : { barge: options.barge }),
    ...(options.live === undefined ? {} : { live: options.live }),
    ...(options.dismiss === undefined ? {} : { dismiss: options.dismiss }),
  });
  systems.push(system);
  await settle();

  /** Lets the microphone that the `index`th `openMic` asked for open. */
  const open = (index = 0, sampleRate?: number): FakeMic => {
    const gate = opens[index];
    if (!gate) throw new Error(`openMic was not asked ${index + 1} times`);
    const mic = fakeMic(sampleRate);
    gate.resolve(mic.session);
    return mic;
  };
  /** Asks to listen and lets the microphone open. */
  const listen = async (): Promise<FakeMic> => {
    const started = system.hooks.startListening('hotkey');
    await settle();
    const mic = open(opens.length - 1);
    await started;
    return mic;
  };
  /** 300 ms of speech and then silence, until the detector ends the utterance. */
  const utter = (mic: FakeMic): void => {
    mic.hear();
    mic.level = 0.1;
    frames.run(3);
    mic.level = 0;
    frames.run(12);
  };
  return {
    system,
    hooks: system.hooks,
    fake,
    submit,
    answer,
    frames,
    synth,
    opens,
    signals,
    open,
    listen,
    utter,
  };
}

function resetWorld(): void {
  hoisted.openMic.mockReset();
  hoisted.earcon.mockReset();
  hoisted.earconsDispose.mockReset();
  hoisted.enqueue.mockReset().mockImplementation(() => Promise.resolve());
  hoisted.playerStop.mockReset();
  hoisted.playerDispose.mockReset().mockResolvedValue(undefined);
  hoisted.playerOptions.length = 0;
  hoisted.azureSpeak.mockReset();
  hoisted.azureCancel.mockReset();
  hoisted.loadSpeechSdk.mockReset().mockResolvedValue({});
  hoisted.FakeRecognition.made.length = 0;
  hoisted.FakeRecognition.failWith = null;
  hoisted.FakeAzureRecognition.made.length = 0;
  store().reset();
  store().setAnswering(null);
}

beforeEach(resetWorld);

afterEach(() => {
  for (const system of systems.splice(0)) system.dispose();
  vi.unstubAllGlobals();
});

describe('the voice system: an ordinary turn', () => {
  it('listens, hears one utterance, lets the microphone go and sends the recognised text once', async () => {
    const bed = await boot();
    const mic = await bed.listen();
    expect(hoisted.openMic).toHaveBeenCalledOnce();
    expect(hoisted.openMic.mock.calls[0]?.[0]).toBe('default');
    // The microphone can be let go of while it is still being opened: it is asked for with what gives the attempt up.
    expect(hoisted.openMic.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    expect(bed.fake.inputsOf('glow:set')).toEqual([{ active: true }]);
    expect(bed.fake.inputsOf('voice:micActive')).toEqual([{ active: true }]);
    expect(earcons()).toEqual(['start']);

    mic.hear();
    mic.level = 0.1;
    bed.frames.run(3);
    mic.level = 0;
    bed.frames.run(11);
    expect(mic.stop).not.toHaveBeenCalled();
    bed.frames.run(1);

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui()).toMatchObject({ listening: false, orb: 'thinking' });
    expect(bed.fake.inputsOf('glow:set')).toEqual([{ active: true }, { active: false }]);
    expect(bed.fake.inputsOf('voice:micActive')).toEqual([{ active: true }, { active: false }]);
    expect(earcons()).toEqual(['start', 'stop']);
    expect(bed.submit).not.toHaveBeenCalled();

    recognition().decoded('open notepad');
    await settle();
    expect(bed.submit).toHaveBeenCalledTimes(1);
    expect(bed.submit).toHaveBeenCalledWith('open notepad', expect.any(Function));
    expect(store().transcript.final).toBe('open notepad');
    expect(recognition().close).toHaveBeenCalledTimes(1);
  });

  it('ends an utterance that never begins after eight seconds: no request, and a notice that says so', async () => {
    const bed = await boot();
    const mic = await bed.listen();

    bed.frames.run(79);
    expect(mic.stop).not.toHaveBeenCalled();
    bed.frames.run(1);
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(recognition().finish).not.toHaveBeenCalled();
    expect(bed.submit).not.toHaveBeenCalled();
    expect(store().notice?.text).toBe("I didn't hear anything. Try again, or type your request.");
    expect(ui()).toMatchObject({ listening: false, orb: 'idle' });
  });

  it('waits for 2.6 seconds of silence when push-to-talk is on', async () => {
    const bed = await boot({
      settings: settingsWith((view) => {
        view.voice.pushToTalk = true;
      }),
    });
    const mic = await bed.listen();
    mic.hear();
    mic.level = 0.1;
    bed.frames.run(3);
    mic.level = 0;

    bed.frames.run(25);
    expect(mic.stop).not.toHaveBeenCalled();
    bed.frames.run(1);
    expect(mic.stop).toHaveBeenCalledTimes(1);
  });

  it('says so when the microphone cannot be opened, offers the settings, and a new start still works', async () => {
    const bed = await boot();
    const failed = bed.hooks.startListening('hotkey');
    await settle();
    bed.opens[0]?.reject(new MicError('denied', 'blocked'));
    await failed;

    expect(store().notice).toMatchObject({
      text: MIC_ERROR_HELP.denied,
      tone: 'error',
      actionLabel: 'Open settings',
    });
    expect(earcons()).toEqual(['error']);
    expect(ui().listening).toBe(false);
    store().notice?.onAction?.();
    expect(bed.fake.inputsOf('os:openMicSettings')).toHaveLength(1);

    await bed.listen();
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(ui().listening).toBe(true);
  });

  it('opens one microphone for two quick starts and for a toggle while it opens', async () => {
    const bed = await boot();
    const first = bed.hooks.startListening('hotkey');
    const second = bed.hooks.startListening('hotkey');
    bed.system.toggleListening();
    await settle();
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);

    const mic = bed.open();
    await Promise.all([first, second]);
    expect(ui().listening).toBe(true);
    expect(mic.stop).not.toHaveBeenCalled();

    bed.system.toggleListening();
    expect(mic.stop).toHaveBeenCalledTimes(1);
  });

  it('sends the text once when the end is asked for again while it is being decoded', async () => {
    const bed = await boot();
    const mic = await bed.listen();
    bed.utter(mic);

    bed.hooks.stopListening(true);
    bed.system.toggleListening();
    recognition().decoded('open notepad');
    await settle();

    expect(bed.submit).toHaveBeenCalledTimes(1);
  });

  it('starts a capture of its own when listening is asked for again while the first request is being answered, and what the first answer says late changes nothing', async () => {
    const bed = await boot();
    const answer = deferred<VoiceReply>();
    bed.submit.mockImplementationOnce(() => answer.promise);
    const first = await bed.listen();
    bed.utter(first);
    recognition().decoded('what time is it');
    await settle();
    expect(bed.submit).toHaveBeenCalledTimes(1);

    const second = await bed.listen();
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });

    answer.resolve({ speech: null });
    await settle();
    expect(ui().listening).toBe(true);
    expect(second.stop).not.toHaveBeenCalled();

    bed.utter(second);
    recognition(1).decoded('and tomorrow');
    await settle();
    expect(bed.submit).toHaveBeenCalledTimes(2);
    expect(bed.submit).toHaveBeenLastCalledWith('and tomorrow', expect.any(Function));
  });

  it('does not open a second microphone while the words of the first request are being read', async () => {
    const bed = await boot();
    const mic = await bed.listen();
    bed.utter(mic);

    void bed.hooks.startListening('hotkey');
    await settle();
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);

    recognition().decoded('open notepad');
    await settle();
    expect(bed.submit).toHaveBeenCalledTimes(1);
  });

  it('reads what an engine that is not Whisper has heard even when no speech was seen: the end of the wait is not the end of the words', async () => {
    const bed = await boot({
      settings: settingsWith((view) => {
        view.voice.sttEngine = 'azure';
        view.ai.useAzureSpeech = true;
      }),
      handlers: { 'ai:speechToken': () => TOKEN },
    });
    await bed.listen();
    expect(hoisted.FakeAzureRecognition.made).toHaveLength(1);

    bed.frames.run(80);
    const heard = hoisted.FakeAzureRecognition.made[0];
    expect(heard?.finish).toHaveBeenCalledTimes(1);
    heard?.decoded('open notepad');
    await settle();
    expect(bed.submit).toHaveBeenCalledWith('open notepad', expect.any(Function));
  });

  it('a stop while listening lets the microphone go and sends nothing', async () => {
    const bed = await boot();
    const mic = await bed.listen();
    mic.hear();
    mic.level = 0.1;
    bed.frames.run(3);

    bed.hooks.stopListening(false);
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui()).toMatchObject({ listening: false, orb: 'idle' });
    expect(bed.fake.inputsOf('glow:set')).toEqual([{ active: true }, { active: false }]);
    expect(bed.frames.waiting).toBe(0);
    expect(recognition().finish).not.toHaveBeenCalled();
    expect(bed.submit).not.toHaveBeenCalled();
    expect(store().notice).toBeNull();
  });
});

// A wake can be false (a sound, a television): a bar that it opened for nothing goes away again without a word.
describe('the voice system: a capture that the wake word started and that heard no request', () => {
  const wakeUp = async () => {
    const dismiss = vi.fn();
    const bed = await boot({ dismiss });
    const started = bed.hooks.startListening('wake');
    await settle();
    const mic = bed.open();
    await started;
    return { ...bed, dismiss, mic };
  };

  it('closes the bar when nothing was said, and says nothing', async () => {
    const bed = await wakeUp();
    bed.frames.run(80);
    await settle();
    expect(bed.dismiss).toHaveBeenCalledOnce();
    expect(store().notice).toBeNull();
  });

  it.each(['[Music]', 'Thank you.', 'Thanks for watching!'])(
    'closes the bar when only %j was made of it, and sends nothing',
    async (made) => {
      const bed = await wakeUp();
      bed.utter(bed.mic);
      recognition().decoded(made);
      await settle();
      expect(bed.submit).not.toHaveBeenCalled();
      expect(bed.dismiss).toHaveBeenCalledOnce();
      expect(store().notice).toBeNull();
    },
  );

  it('sends a request that was said', async () => {
    const bed = await wakeUp();
    bed.utter(bed.mic);
    recognition().decoded('open notepad');
    await settle();
    expect(bed.submit).toHaveBeenCalledWith('open notepad', expect.any(Function));
    expect(bed.dismiss).not.toHaveBeenCalled();
  });

  it('keeps the bar that the hotkey opened, and says that nothing was heard', async () => {
    const dismiss = vi.fn();
    const bed = await boot({ dismiss });
    const mic = await bed.listen();
    bed.utter(mic);
    recognition().decoded('[Music]');
    await settle();
    expect(bed.submit).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
    expect(store().notice?.text).toBe("I didn't hear anything. Try again, or type your request.");
  });
});

describe('the voice system: a stop while the start is under way', () => {
  it.each([false, true])(
    'lets the microphone go that opens after a stop (submit: %s), and turns nothing on',
    async (submit) => {
      const bed = await boot();
      const started = bed.hooks.startListening('hotkey');
      await settle();
      bed.hooks.stopListening(submit);

      const mic = bed.open();
      await started;
      await settle();

      expect(mic.stop).toHaveBeenCalledTimes(1);
      expect(ui()).toMatchObject({ listening: false, orb: 'idle' });
      expect(bed.fake.inputsOf('glow:set')).toEqual([]);
      expect(bed.fake.inputsOf('voice:micActive')).toEqual([]);
      expect(earcons()).toEqual([]);
      expect(bed.frames.waiting).toBe(0);
      expect(bed.submit).not.toHaveBeenCalled();
    },
  );

  it('shows no microphone error that comes after a stop', async () => {
    const bed = await boot();
    const started = bed.hooks.startListening('hotkey');
    await settle();
    bed.hooks.stopListening(false);

    bed.opens[0]?.reject(new MicError('denied', 'blocked'));
    await started;

    expect(store().notice).toBeNull();
    expect(earcons()).toEqual([]);
  });

  it('asks nothing more when the stop comes while the state of the speech engine is read', async () => {
    const status = deferred<SpeechState>();
    const bed = await boot({ handlers: { 'speech:status': () => status.promise } });
    void bed.hooks.startListening('hotkey');
    await settle();
    bed.hooks.stopListening(false);

    status.resolve(speechState(['whisper-small']));
    await settle();

    expect(bed.fake.inputsOf('voice:modelStatus')).toEqual([]);
    expect(hoisted.openMic).not.toHaveBeenCalled();
  });

  it('asks nothing more when the stop comes while the Azure token is awaited', async () => {
    const token = deferred<SpeechTokenResult | null>();
    const bed = await boot({
      settings: settingsWith((view) => {
        view.voice.sttEngine = 'azure';
        view.ai.useAzureSpeech = true;
      }),
      handlers: { 'ai:speechToken': () => token.promise },
    });
    void bed.hooks.startListening('hotkey');
    await settle();
    bed.hooks.stopListening(false);

    token.resolve(null);
    await settle();

    expect(bed.fake.inputsOf('voice:modelStatus')).toEqual([]);
    expect(hoisted.openMic).not.toHaveBeenCalled();
  });

  it('starts nothing when the stop comes while the state of the voice model is read: no preload, no microphone', async () => {
    const status = deferred<VoiceModelState>();
    const bed = await boot({ handlers: { 'voice:modelStatus': () => status.promise } });
    void bed.hooks.startListening('hotkey');
    await settle();
    bed.hooks.stopListening(false);

    status.resolve(modelStatus('missing'));
    await settle();

    expect(hoisted.openMic).not.toHaveBeenCalled();
    expect(bed.fake.inputsOf('speech:preload')).toEqual([]);
  });

  it('shows no download notice for a start that was stopped', async () => {
    const status = deferred<VoiceModelState>();
    const bed = await boot({ packs: [], handlers: { 'voice:modelStatus': () => status.promise } });
    void bed.hooks.startListening('hotkey');
    await settle();
    bed.hooks.stopListening(false);

    status.resolve(modelStatus('missing'));
    await settle();

    expect(store().notice).toBeNull();
  });

  const orders: Array<[string, boolean]> = [
    ['the old microphone opens first', true],
    ['the new microphone opens first', false],
  ];
  it.each(orders)(
    'does not let a stop eat the start that follows it: the old microphone is let go, the new one is used, and there is only one (%s)',
    async (_order, oldFirst) => {
      const bed = await boot();
      const first = bed.hooks.startListening('hotkey');
      await settle();
      bed.hooks.stopListening(false);
      const second = bed.hooks.startListening('hotkey');
      await settle();
      expect(hoisted.openMic).toHaveBeenCalledTimes(2);

      let late: FakeMic;
      let current: FakeMic;
      if (oldFirst) {
        late = bed.open(0);
        await first;
        // The new start still waits for its microphone: asking again does not open another one.
        void bed.hooks.startListening('hotkey');
        await settle();
        expect(hoisted.openMic).toHaveBeenCalledTimes(2);
        current = bed.open(1);
        await second;
      } else {
        current = bed.open(1);
        await second;
        late = bed.open(0);
        await first;
      }
      await settle();

      expect(late.stop).toHaveBeenCalledTimes(1);
      expect(current.stop).not.toHaveBeenCalled();
      expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    },
  );

  it('lets the microphone go when the recognizer cannot be created', async () => {
    const bed = await boot();
    hoisted.FakeRecognition.failWith = new Error('the recognition model is missing');
    const started = bed.hooks.startListening('hotkey');
    await settle();
    const mic = bed.open();

    await expect(started).rejects.toThrow('the recognition model is missing');
    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui().listening).toBe(false);

    // The loop is not left waiting for a capture that was never made: the next start opens a microphone of its own.
    hoisted.FakeRecognition.failWith = null;
    const again = await bed.listen();
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(again.stop).not.toHaveBeenCalled();
    expect(ui().listening).toBe(true);
  });

  it('says that nothing was heard when the words that were read are empty, and the orb is quiet again', async () => {
    const bed = await boot();
    const mic = await bed.listen();
    bed.utter(mic);
    expect(ui().orb).toBe('thinking');

    recognition().decoded('   ');
    await settle();

    expect(bed.submit).not.toHaveBeenCalled();
    expect(store().notice?.text).toBe("I didn't hear anything. Try again, or type your request.");
    expect(ui().orb).toBe('idle');
  });
});

// c-ui 181848 F2: a question that the start asks of the main process is not answered. The machine waited for a microphone that was never
// asked for, and every press after it was taken for a press on a capture that was under way, until a stop.
describe('the voice system: a start whose question to the main process is not answered', () => {
  const REFUSED = new Error('the main process did not answer');
  const NOTICE = 'Voice recognition did not answer just now. Try again, or type your request.';

  it('ends the start with a notice when the state of the voice model cannot be read, and the next press starts again, with no stop between', async () => {
    let working = false;
    const bed = await boot({
      handlers: {
        'voice:modelStatus': () => (working ? modelStatus('missing') : Promise.reject(REFUSED)),
      },
    });

    await bed.hooks.startListening('hotkey');

    expect(store().notice).toEqual({ text: NOTICE, tone: 'error' });
    expect(hoisted.openMic).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: false, orb: 'idle' });
    expect(bed.fake.inputsOf('speech:preload')).toEqual([]);

    working = true;
    const mic = await bed.listen();

    expect(bed.fake.inputsOf('voice:modelStatus')).toHaveLength(2);
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    expect(store().notice).toBeNull();
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    expect(mic.stop).not.toHaveBeenCalled();
  });

  it('shows nothing and does nothing for a refusal that comes after a stop', async () => {
    const status = deferred<VoiceModelState>();
    const bed = await boot({ handlers: { 'voice:modelStatus': () => status.promise } });
    const started = bed.hooks.startListening('hotkey');
    await settle();
    bed.hooks.stopListening(false);

    status.reject(REFUSED);
    await started;
    await settle();

    expect(store().notice).toBeNull();
    expect(hoisted.openMic).not.toHaveBeenCalled();
  });

  it('shows nothing and does nothing to a newer capture for a refusal that comes after it began', async () => {
    const older = deferred<VoiceModelState>();
    let asked = 0;
    const bed = await boot({
      handlers: {
        'voice:modelStatus': () => {
          asked += 1;
          return asked === 1 ? older.promise : modelStatus('missing');
        },
      },
    });
    const first = bed.hooks.startListening('hotkey');
    await settle();
    bed.hooks.stopListening(false);
    const second = bed.hooks.startListening('hotkey');
    await settle();
    const mic = bed.open(0);
    await second;
    expect(ui().listening).toBe(true);

    older.reject(REFUSED);
    await first;
    await settle();

    expect(store().notice).toBeNull();
    expect(mic.stop).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
  });

  // The other questions of the start are not a way to be left under way: each is answered for the start whatever it says.
  it('goes on without the state of the speech packs when it is not answered: no pack is known, the offer of the download is made, and the next press asks again', async () => {
    const bed = await boot({ handlers: { 'speech:status': () => Promise.reject(REFUSED) } });

    await bed.hooks.startListening('hotkey');
    expect(store().notice?.actionLabel).toBe('Download');
    expect(hoisted.openMic).not.toHaveBeenCalled();
    expect(ui().listening).toBe(false);

    await bed.hooks.startListening('hotkey');
    expect(bed.fake.inputsOf('voice:modelStatus')).toHaveLength(2);
  });

  it('opens the microphone all the same when the preload of the models is not answered', async () => {
    const bed = await boot({ handlers: { 'speech:preload': () => Promise.reject(REFUSED) } });

    const mic = await bed.listen();

    expect(bed.fake.inputsOf('speech:preload')).toHaveLength(1);
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    expect(mic.stop).not.toHaveBeenCalled();
  });

  it('opens the microphone with the recognition of this PC when the token of Azure Speech is not answered, and says so', async () => {
    const bed = await boot({
      settings: settingsWith((view) => {
        view.voice.sttEngine = 'azure';
        view.ai.useAzureSpeech = true;
      }),
      handlers: { 'ai:speechToken': () => Promise.reject(REFUSED) },
    });

    await bed.listen();

    expect(store().notice?.text).toBe(
      'Azure Speech is not reachable, so I used on-device recognition.',
    );
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    expect(hoisted.FakeAzureRecognition.made).toHaveLength(0);
  });
});

type Bed = Awaited<ReturnType<typeof boot>>;

/** The two downloads that the notice offers: the speech packs, and the small offline model. */
const DOWNLOADS: Array<[string, () => Promise<{ bed: Bed; finish: () => void }>]> = [
  [
    'the speech packs',
    async () => {
      const bed = await boot({ packs: [] });
      return { bed, finish: () => bed.fake.emit('speech:state', speechState(['whisper-small'])) };
    },
  ],
  [
    'the small offline model',
    async () => {
      let status = modelStatus('missing');
      const bed = await boot({
        packs: [],
        settings: settingsWith((view) => {
          view.voice.sttEngine = 'offline';
        }),
        handlers: {
          'voice:modelStatus': () => status,
          'voice:modelEnsure': () => modelStatus('downloading'),
        },
      });
      return {
        bed,
        finish: () => {
          status = modelStatus('ready');
          bed.fake.emit('voice:modelProgress', status);
        },
      };
    },
  ],
];

/** What the main process reports of the speech packs while the pack of Whisper is being downloaded: `received` tenths of it are there. */
function speechDownloading(
  received = 1,
  phase: 'downloading' | 'verifying' | 'extracting' = 'downloading',
): SpeechState {
  const base = speechState([]);
  return {
    ...base,
    packs: {
      ...base.packs,
      'whisper-small': {
        ...base.packs['whisper-small'],
        state: phase,
        receivedBytes: received,
        totalBytes: 10,
      },
    },
  };
}

/** What the main process reports of the small offline model while it is downloaded: `received` tenths of it are there. */
const modelDownloading = (received = 1): VoiceModelState => ({
  ...modelStatus('downloading'),
  receivedBytes: received,
  totalBytes: 10,
});

/**
 * The two downloads as the bar finds them when the user asks to listen and one that Settings began is under way already: what is on the
 * bar is its progress, with no button; `finish` is the end of the download.
 */
const RUNNING: Array<[string, () => Promise<{ bed: Bed; finish: () => void }>]> = [
  [
    'the speech packs',
    async () => {
      const bed = await boot({
        packs: [],
        handlers: { 'speech:status': () => speechDownloading(3) },
      });
      return { bed, finish: () => bed.fake.emit('speech:state', speechState(['whisper-small'])) };
    },
  ],
  [
    'the small offline model',
    async () => {
      let status = modelDownloading(3);
      const bed = await boot({
        packs: [],
        settings: settingsWith((view) => {
          view.voice.sttEngine = 'offline';
        }),
        handlers: { 'voice:modelStatus': () => status },
      });
      return {
        bed,
        finish: () => {
          status = modelStatus('ready');
          bed.fake.emit('voice:modelProgress', status);
        },
      };
    },
  ],
];

/** The two downloads, where the first answer to the request for them is that all of it is there already (it was installed meanwhile): no event says so. */
const INSTALLED_MEANWHILE: Array<[string, () => Promise<Bed>]> = [
  [
    'the speech packs',
    () =>
      boot({ packs: [], handlers: { 'speech:ensurePack': () => speechState(['whisper-small']) } }),
  ],
  [
    'the small offline model',
    () => {
      let status = modelStatus('missing');
      return boot({
        packs: [],
        settings: settingsWith((view) => {
          view.voice.sttEngine = 'offline';
        }),
        handlers: {
          'voice:modelStatus': () => status,
          'voice:modelEnsure': () => {
            status = modelStatus('ready');
            return status;
          },
        },
      });
    },
  ],
];

describe('the voice system: the download of the speech model', () => {
  it.each(DOWNLOADS)(
    'opens the microphone by itself when the download of %s that was asked for finishes',
    async (_name, make) => {
      const { bed, finish } = await make();
      await bed.hooks.startListening('hotkey');
      expect(store().notice?.actionLabel).toBe('Download');
      store().notice?.onAction?.();
      await settle();
      expect(hoisted.openMic).not.toHaveBeenCalled();

      finish();
      await settle();

      expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    },
  );

  it.each(DOWNLOADS)(
    'does not open the microphone when the download of %s finishes after a stop',
    async (_name, make) => {
      const { bed, finish } = await make();
      await bed.hooks.startListening('hotkey');
      store().notice?.onAction?.();
      await settle();
      bed.hooks.stopListening(false);

      finish();
      await settle();

      expect(hoisted.openMic).not.toHaveBeenCalled();
      expect(store().notice).toBeNull();
    },
  );

  // p4-code-review CR#8: the download went on as one request, whatever was asked for before it.
  it.each(DOWNLOADS)(
    'goes on as the conversation that was asked for when the download of %s finishes (CR#8)',
    async (_name, make) => {
      const { bed, finish } = await make();
      bed.system.toggleConversation();
      await settle();
      expect(store().notice?.actionLabel).toBe('Download');
      store().notice?.onAction?.();
      await settle();
      expect(hoisted.openMic).not.toHaveBeenCalled();

      finish();
      await settle();

      expect(hoisted.openMic).toHaveBeenCalledTimes(1);
      expect(store().conversation).toBe(true);
    },
  );

  it.each(DOWNLOADS)(
    'goes on as one request when the download of %s was asked for by one, whatever the conversation was before (CR#8)',
    async (_name, make) => {
      const { bed, finish } = await make();
      await bed.hooks.startListening('hotkey');
      store().notice?.onAction?.();
      await settle();

      finish();
      await settle();

      expect(hoisted.openMic).toHaveBeenCalledTimes(1);
      expect(store().conversation).toBe(false);
    },
  );

  it.each(DOWNLOADS)(
    'does not go on as the conversation when the download of %s finishes after a stop (CR#8)',
    async (_name, make) => {
      const { bed, finish } = await make();
      bed.system.toggleConversation();
      await settle();
      store().notice?.onAction?.();
      await settle();
      bed.hooks.stopListening(false);

      finish();
      await settle();

      expect(hoisted.openMic).not.toHaveBeenCalled();
      expect(store().conversation).toBe(false);
      expect(store().notice).toBeNull();
    },
  );

  // c-adv 123644 F2 and c-cor 142909 F3: what is installed already is answered as ready, and no event says so: the capture that waited was
  // never opened.
  it.each(INSTALLED_MEANWHILE)(
    'goes on with the listening that waited when the answer to the request for %s is that it is all there already',
    async (_name, make) => {
      const bed = await make();
      await bed.hooks.startListening('hotkey');
      expect(store().notice?.actionLabel).toBe('Download');
      store().notice?.onAction?.();
      await settle();

      expect(hoisted.openMic).toHaveBeenCalledTimes(1);
      expect(store().notice).toBeNull();
    },
  );

  it('goes on with the listening that waited when the pack was installed elsewhere while the offer was on the bar', async () => {
    const bed = await boot({
      packs: [],
      handlers: { 'speech:ensurePack': () => speechState(['whisper-small']) },
    });
    await bed.hooks.startListening('hotkey');
    expect(store().notice?.actionLabel).toBe('Download');
    // Settings installs it: the main process sends the state when it changes, and not again when the offer is pressed.
    bed.fake.emit('speech:state', speechState(['whisper-small']));
    store().notice?.onAction?.();
    await settle();

    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
  });

  it('does not go on when the answer that all of it is there comes after a stop', async () => {
    const answer = deferred<SpeechState>();
    const bed = await boot({ packs: [], handlers: { 'speech:ensurePack': () => answer.promise } });
    await bed.hooks.startListening('hotkey');
    store().notice?.onAction?.();
    await settle();
    bed.hooks.stopListening(false);

    answer.resolve(speechState(['whisper-small']));
    await settle();

    expect(hoisted.openMic).not.toHaveBeenCalled();
  });

  it('shows nothing of a state that the answer to the request brings after the event that ended the download', async () => {
    const answer = deferred<SpeechState>();
    const bed = await boot({ packs: [], handlers: { 'speech:ensurePack': () => answer.promise } });
    await bed.hooks.startListening('hotkey');
    store().notice?.onAction?.();
    await settle();

    bed.fake.emit('speech:state', speechState(['whisper-small']));
    await settle();
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);

    answer.resolve(speechDownloading());
    await settle();

    expect(store().notice).toBeNull();
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'the speech packs',
      () =>
        boot({
          packs: [],
          handlers: { 'speech:ensurePack': () => Promise.reject(new Error('offline')) },
        }),
    ],
    [
      'the small offline model',
      () =>
        boot({
          packs: [],
          settings: settingsWith((view) => {
            view.voice.sttEngine = 'offline';
          }),
          handlers: { 'voice:modelEnsure': () => Promise.reject(new Error('offline')) },
        }),
    ],
  ])('tells that the request for %s failed, and goes on with nothing', async (_name, make) => {
    const bed = await make();
    await bed.hooks.startListening('hotkey');
    store().notice?.onAction?.();
    await settle();

    expect(store().notice).toMatchObject({ tone: 'error' });
    expect(store().notice?.text).toContain('could not be downloaded');
    expect(hoisted.openMic).not.toHaveBeenCalled();
  });

  // c-cor 173024 F1: the request failed and the user was told so; the download that it asked for is no longer followed, so that nothing that
  // comes later on the same channel (a download that Settings began, a pack that is installed) clears the notice or opens the microphone.
  it.each([
    [
      'the speech packs',
      () =>
        boot({
          packs: [],
          handlers: { 'speech:ensurePack': () => Promise.reject(new Error('offline')) },
        }),
      (bed: Bed, state: 'downloading' | 'ready') =>
        bed.fake.emit(
          'speech:state',
          state === 'ready' ? speechState(['whisper-small']) : speechDownloading(),
        ),
    ],
    [
      'the small offline model',
      () =>
        boot({
          packs: [],
          settings: settingsWith((view) => {
            view.voice.sttEngine = 'offline';
          }),
          handlers: { 'voice:modelEnsure': () => Promise.reject(new Error('offline')) },
        }),
      (bed: Bed, state: 'downloading' | 'ready') =>
        bed.fake.emit('voice:modelProgress', modelStatus(state)),
    ],
  ])(
    'does not go on following the download of %s after its request failed: a later state keeps the notice of the failure, and a ready one does not open the microphone',
    async (_name, make, emit) => {
      const bed = await make();
      await bed.hooks.startListening('hotkey');
      store().notice?.onAction?.();
      await settle();
      const failure = store().notice;
      expect(failure?.text).toContain('could not be downloaded');

      emit(bed, 'downloading');
      await settle();
      expect(store().notice).toBe(failure);

      emit(bed, 'ready');
      await settle();
      expect(store().notice).toBe(failure);
      expect(hoisted.openMic).not.toHaveBeenCalled();
    },
  );

  // c-adv 123644 F3: a download that was stopped went on to write its notices, over the ones of a newer capture.
  it('keeps the notice of a newer microphone failure when the request for a download that was stopped fails late', async () => {
    const downloading = deferred<SpeechState>();
    const bed = await boot({
      packs: [],
      handlers: { 'speech:ensurePack': () => downloading.promise },
    });
    await bed.hooks.startListening('hotkey');
    store().notice?.onAction?.();
    await settle();
    bed.hooks.stopListening(false);
    // The pack is there now, so that the next start gets as far as the microphone, which fails.
    bed.fake.emit('speech:state', speechState(['whisper-small']));
    const next = bed.hooks.startListening('hotkey');
    await settle();
    bed.opens[0]?.reject(new MicError('denied', 'blocked'));
    await next;
    const newer = store().notice;
    expect(newer).toMatchObject({ tone: 'error', text: MIC_ERROR_HELP.denied });

    downloading.reject(new Error('the download failed'));
    await settle();

    expect(store().notice).toBe(newer);
  });

  it('keeps the notice of a newer microphone failure when the event that ends a download that was stopped comes late', async () => {
    let status = modelStatus('missing');
    const bed = await boot({
      packs: [],
      settings: settingsWith((view) => {
        view.voice.sttEngine = 'offline';
      }),
      handlers: {
        'voice:modelStatus': () => status,
        'voice:modelEnsure': () => modelStatus('downloading'),
      },
    });
    await bed.hooks.startListening('hotkey');
    store().notice?.onAction?.();
    await settle();
    bed.hooks.stopListening(false);
    // The model is installed, so that the next start gets as far as the microphone, which fails; the event that says so is late.
    status = modelStatus('ready');
    const next = bed.hooks.startListening('hotkey');
    await settle();
    bed.opens[0]?.reject(new MicError('denied', 'blocked'));
    await next;
    const newer = store().notice;
    expect(newer).toMatchObject({ tone: 'error', text: MIC_ERROR_HELP.denied });

    bed.fake.emit('voice:modelProgress', modelStatus('ready'));
    await settle();

    expect(store().notice).toBe(newer);
  });

  it('goes on showing the progress of the download as long as the notice on the bar is its own', async () => {
    const bed = await boot({
      packs: [],
      handlers: { 'speech:ensurePack': () => speechDownloading() },
    });
    await bed.hooks.startListening('hotkey');
    store().notice?.onAction?.();
    await settle();
    expect(store().notice?.text).toBe('Downloading the voice recognition model... 10%');

    bed.fake.emit('speech:state', speechDownloading(5));
    expect(store().notice?.text).toBe('Downloading the voice recognition model... 50%');
    bed.fake.emit('speech:state', speechDownloading(8));
    expect(store().notice?.text).toBe('Downloading the voice recognition model... 80%');
  });

  it.each([
    [
      'a state that the main process sends of it',
      (_answer: Deferred<SpeechState>, bed: Bed) =>
        bed.fake.emit('speech:state', speechDownloading()),
    ],
    [
      'the answer to the request for it',
      (answer: Deferred<SpeechState>) => answer.resolve(speechDownloading()),
    ],
    [
      'the failure of the request for it',
      (answer: Deferred<SpeechState>) => answer.reject(new Error('offline')),
    ],
  ])('does not write over the notice of another with %s', async (_what, arrive) => {
    const answer = deferred<SpeechState>();
    const bed = await boot({ packs: [], handlers: { 'speech:ensurePack': () => answer.promise } });
    await bed.hooks.startListening('hotkey');
    store().notice?.onAction?.();
    await settle();
    // Another notice is on the bar now: the reason that something else failed, say.
    const other = {
      text: 'Speech recognition problem: the microphone is busy.',
      tone: 'error' as const,
    };
    store().setNotice(other);

    arrive(answer, bed);
    await settle();

    expect(store().notice).toBe(other);
  });

  // c-adv 123644 F2, and the review of the download that Settings began: a download that is under way already is the one that the capture
  // waits for. Nobody has to press anything, the bar shows its progress, and the capture goes on when it is over.
  describe('that was under way already when the user asked to listen', () => {
    it.each(RUNNING)(
      'opens the microphone by itself when the download of %s finishes, and has asked for nothing to begin',
      async (_name, make) => {
        const { bed, finish } = await make();
        await bed.hooks.startListening('hotkey');
        expect(store().notice?.text).toMatch(/^Downloading .* 30%$/);
        expect(store().notice?.actionLabel).toBeUndefined();
        await settle();
        expect(hoisted.openMic).not.toHaveBeenCalled();

        finish();
        await settle();

        expect(hoisted.openMic).toHaveBeenCalledTimes(1);
        expect(store().notice).toBeNull();
        expect(bed.fake.inputsOf('speech:ensurePack')).toEqual([]);
        expect(bed.fake.inputsOf('voice:modelEnsure')).toEqual([]);
      },
    );

    it.each(['verifying', 'extracting'] as const)(
      'shows the progress of the pack with no button while it is %s, and goes on when it is ready',
      async (phase) => {
        const bed = await boot({
          packs: [],
          handlers: { 'speech:status': () => speechDownloading(3, phase) },
        });
        await bed.hooks.startListening('hotkey');
        expect(store().notice).toMatchObject({
          text: 'Downloading the voice recognition model... 30%',
          tone: 'info',
        });
        expect(store().notice?.actionLabel).toBeUndefined();

        bed.fake.emit('speech:state', speechDownloading(6, phase));
        expect(store().notice?.text).toBe('Downloading the voice recognition model... 60%');
        bed.fake.emit('speech:state', speechState(['whisper-small']));
        await settle();

        expect(hoisted.openMic).toHaveBeenCalledTimes(1);
      },
    );

    it.each(RUNNING)(
      'does not open the microphone when the download of %s finishes after a stop',
      async (_name, make) => {
        const { bed, finish } = await make();
        await bed.hooks.startListening('hotkey');
        bed.hooks.stopListening(false);

        finish();
        await settle();

        expect(hoisted.openMic).not.toHaveBeenCalled();
        expect(store().notice).toBeNull();
      },
    );

    it.each(RUNNING)(
      'goes on as the conversation that was asked for when the download of %s finishes',
      async (_name, make) => {
        const { bed, finish } = await make();
        bed.system.toggleConversation();
        await settle();
        expect(store().notice?.actionLabel).toBeUndefined();

        finish();
        await settle();

        expect(hoisted.openMic).toHaveBeenCalledTimes(1);
        expect(store().conversation).toBe(true);
      },
    );

    // The download that was cancelled in Settings meanwhile is not begun again by the bar: the user did not ask for it.
    it.each([
      [
        'the speech packs',
        () => {
          let asked = 0;
          return boot({
            packs: [],
            handlers: {
              'speech:status': () => {
                asked += 1;
                return asked === 1 ? speechDownloading(3) : speechState([]);
              },
            },
          });
        },
      ],
      [
        'the small offline model',
        () => {
          let asked = 0;
          return boot({
            packs: [],
            settings: settingsWith((view) => {
              view.voice.sttEngine = 'offline';
            }),
            handlers: {
              'voice:modelStatus': () => {
                asked += 1;
                return asked === 1 ? modelDownloading(3) : modelStatus('missing');
              },
            },
          });
        },
      ],
    ])(
      'offers the download of %s again, and begins none, when it is gone by the time its state is asked',
      async (_name, make) => {
        const bed = await make();
        await bed.hooks.startListening('hotkey');
        await settle();

        expect(store().notice?.actionLabel).toBe('Download');
        expect(bed.fake.inputsOf('speech:ensurePack')).toEqual([]);
        expect(bed.fake.inputsOf('voice:modelEnsure')).toEqual([]);
        expect(hoisted.openMic).not.toHaveBeenCalled();
      },
    );

    // The download ends between the moment that the bar saw it under way and the moment that it asks for its state: no event comes for it.
    it.each([
      [
        'the speech packs',
        () => {
          let asked = 0;
          return boot({
            packs: [],
            handlers: {
              'speech:status': () => {
                asked += 1;
                return asked === 1 ? speechDownloading(3) : speechState(['whisper-small']);
              },
            },
          });
        },
      ],
      [
        'the small offline model',
        () => {
          let asked = 0;
          return boot({
            packs: [],
            settings: settingsWith((view) => {
              view.voice.sttEngine = 'offline';
            }),
            handlers: {
              'voice:modelStatus': () => {
                asked += 1;
                return asked === 1 ? modelDownloading(3) : modelStatus('ready');
              },
            },
          });
        },
      ],
    ])(
      'goes on when the answer to the request for the state of %s is that it is there already',
      async (_name, make) => {
        const bed = await make();
        await bed.hooks.startListening('hotkey');
        await settle();

        expect(hoisted.openMic).toHaveBeenCalledTimes(1);
        expect(store().notice).toBeNull();
      },
    );

    it.each(DOWNLOADS)(
      'asks for no more than the offer needs when nothing is under way for %s: the button begins it',
      async (_name, make) => {
        const { bed } = await make();
        await bed.hooks.startListening('hotkey');
        await settle();

        // The state of the packs at the start of the page, and the state of the small model when the capture is asked for.
        expect(bed.fake.inputsOf('speech:status')).toHaveLength(1);
        expect(bed.fake.inputsOf('voice:modelStatus')).toHaveLength(1);
      },
    );
  });
});

// p4-security-review #4: the switch of Azure Speech was read once, before the waits of a start, and a capture that Azure hears was not
// looked at again when the switch was turned off: what the microphone gave went on to the service.
describe('the voice system: Azure Speech that is switched off while it hears, or is to hear', () => {
  const ON = settingsWith((view) => {
    view.voice.sttEngine = 'azure';
    view.ai.useAzureSpeech = true;
  });
  const OFF = settingsWith((view) => {
    view.voice.sttEngine = 'azure';
    view.ai.useAzureSpeech = false;
  });
  const azureBed = (handlers: Record<string, Handler> = {}) =>
    boot({ settings: ON, handlers: { 'ai:speechToken': () => TOKEN, ...handlers } });
  const azure = (index = 0) => hoisted.FakeAzureRecognition.made[index];

  it('ends the capture that Azure hears at once: the microphone is let go of, its session is closed, and nothing is sent', async () => {
    const bed = await azureBed();
    const mic = await bed.listen();
    mic.hear();
    mic.level = 0.1;
    bed.frames.run(3);
    expect(azure()).toBeDefined();

    store().setSettings(OFF);
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(azure()?.close).toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: false });
    expect(bed.submit).not.toHaveBeenCalled();
  });

  it('gives up the words that Azure is still reading, when the microphone is let go of already: nothing is sent', async () => {
    const bed = await azureBed();
    const mic = await bed.listen();
    bed.utter(mic);

    store().setSettings(OFF);
    azure()?.decoded('open notepad');
    await settle();

    expect(azure()?.close).toHaveBeenCalled();
    expect(bed.submit).not.toHaveBeenCalled();
  });

  // The switch of Azure Speech is also the switch of Azure's voice: it can stay on when the user changes the recognition to another engine.
  const OTHER_ENGINE = (engine: 'whisper' | 'offline') =>
    settingsWith((view) => {
      view.voice.sttEngine = engine;
      view.ai.useAzureSpeech = true;
    });

  it.each(['whisper', 'offline'] as const)(
    'ends the capture that Azure hears at once when the recognition is changed to %s and the switch of Azure Speech stays on',
    async (engine) => {
      const bed = await azureBed();
      const mic = await bed.listen();
      mic.hear();
      mic.level = 0.1;
      bed.frames.run(3);
      expect(azure()).toBeDefined();

      store().setSettings(OTHER_ENGINE(engine));
      await settle();

      expect(mic.stop).toHaveBeenCalledTimes(1);
      expect(azure()?.close).toHaveBeenCalled();
      expect(ui()).toMatchObject({ listening: false });
      expect(bed.submit).not.toHaveBeenCalled();
    },
  );

  it('gives up the words that Azure is still reading when the recognition is changed to another engine: nothing is sent', async () => {
    const bed = await azureBed();
    const mic = await bed.listen();
    bed.utter(mic);

    store().setSettings(OTHER_ENGINE('whisper'));
    azure()?.decoded('open notepad');
    await settle();

    expect(azure()?.close).toHaveBeenCalled();
    expect(bed.submit).not.toHaveBeenCalled();
  });

  it('uses the recognition of this PC when the switch is turned off while the token is fetched, and says nothing of Azure not being reached', async () => {
    const token = deferred<SpeechTokenResult | null>();
    const bed = await azureBed({ 'ai:speechToken': () => token.promise });
    const started = bed.hooks.startListening('hotkey');
    await settle();

    store().setSettings(OFF);
    token.resolve(TOKEN);
    await settle();
    bed.open();
    await started;

    expect(hoisted.FakeAzureRecognition.made).toHaveLength(0);
    expect(hoisted.FakeRecognition.made).toHaveLength(1);
    expect(store().notice).toBeNull();
  });

  it('does not give the microphone to Azure when the switch is turned off while the microphone is being opened: the capture is over', async () => {
    const bed = await azureBed();
    const started = bed.hooks.startListening('hotkey');
    await settle();

    store().setSettings(OFF);
    const mic = bed.open();
    await started;
    await settle();

    expect(hoisted.FakeAzureRecognition.made).toHaveLength(0);
    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui()).toMatchObject({ listening: false });
    expect(store().conversation).toBe(false);
  });

  it('goes on hearing when something else of the settings changes', async () => {
    const bed = await azureBed();
    const mic = await bed.listen();

    store().setSettings(
      settingsWith((view) => {
        view.voice.sttEngine = 'azure';
        view.ai.useAzureSpeech = true;
        view.voice.earcons = false;
      }),
    );
    await settle();

    expect(mic.stop).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: true });
  });

  it('does not end a capture that Azure does not hear when the switch is turned off', async () => {
    const bed = await boot({
      settings: settingsWith((view) => {
        view.ai.useAzureSpeech = true;
      }),
    });
    const mic = await bed.listen();

    store().setSettings(
      settingsWith((view) => {
        view.ai.useAzureSpeech = false;
      }),
    );
    await settle();

    expect(mic.stop).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: true });
  });
});

// p4-security-review #2: the microphone is live from the moment that the page gives it, and the rest of its set-up is awaited after
// that: a capture that is over (a stop, a request of the user's own) did not let go of it until the whole set-up was done.
describe('the voice system: a microphone that is being asked for, and is not wanted any more', () => {
  it('is let go of as soon as a stop comes, and what arrives all the same is let go of as well', async () => {
    const bed = await boot();
    const started = bed.hooks.startListening('hotkey');
    await settle();
    expect(bed.signals).toHaveLength(1);
    expect(bed.signals[0]?.aborted).toBe(false);

    bed.hooks.stopListening(false);

    expect(bed.signals[0]?.aborted).toBe(true);
    const mic = bed.open();
    await started;
    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui()).toMatchObject({ listening: false });
  });

  it('is let go of when the user asks for something else: the older capture is not wanted, the new one is', async () => {
    const bed = await boot();
    void bed.hooks.startListening('hotkey');
    await settle();

    bed.system.toggleConversation();
    await settle();

    expect(bed.signals).toHaveLength(2);
    expect(bed.signals[0]?.aborted).toBe(true);
    expect(bed.signals[1]?.aborted).toBe(false);
  });

  it('is not asked for at all when the stop came while the engine was chosen', async () => {
    const status = deferred<VoiceModelState>();
    const bed = await boot({ handlers: { 'voice:modelStatus': () => status.promise } });
    void bed.hooks.startListening('hotkey');
    await settle();
    bed.hooks.stopListening(false);

    status.resolve(modelStatus('missing'));
    await settle();

    expect(bed.signals).toHaveLength(0);
  });

  it('is not asked for either when the stop came as the engine was chosen: after the last look at the epoch, and before the microphone was asked for', async () => {
    let stop: () => void = () => undefined;
    // The recognition is warmed as the engine is chosen, which is the last thing that is done before the microphone is asked for.
    const bed = await boot({ handlers: { 'speech:preload': () => stop() } });
    stop = () => bed.hooks.stopListening(false);

    await bed.hooks.startListening('hotkey');
    await settle();

    expect(hoisted.openMic).not.toHaveBeenCalled();
  });

  it('is not given up by a stop that comes after it opened: the stop of the capture lets it go, and nothing is aborted', async () => {
    const bed = await boot();
    const mic = await bed.listen();

    bed.hooks.stopListening(false);

    expect(bed.signals[0]?.aborted).toBe(false);
    expect(mic.stop).toHaveBeenCalledTimes(1);
  });

  it('is not told to the user as a failure when it comes to nothing because it was given up', async () => {
    const bed = await boot();
    const started = bed.hooks.startListening('hotkey');
    await settle();
    bed.hooks.stopListening(false);

    bed.opens[0]?.reject(new DOMException('The microphone was let go of.', 'AbortError'));
    await started;
    await settle();

    expect(store().notice).toBeNull();
    expect(earcons()).toEqual([]);
  });
});

describe('the voice system: a stop while the utterance is being decoded', () => {
  it('shows what the recognizer says while the utterance is decoded, and a problem that it reports', async () => {
    const bed = await boot();
    const mic = await bed.listen();
    recognition().heard('open note');
    expect(store().transcript).toEqual({ partial: 'open note', final: '' });
    bed.utter(mic);
    recognition().failed('the model failed');
    expect(store().notice).toMatchObject({
      text: 'Speech recognition problem: the model failed',
      tone: 'error',
    });
  });

  it('shows nothing of what the recognizer says after the stop: neither words nor a problem', async () => {
    const bed = await boot();
    const mic = await bed.listen();
    bed.utter(mic);
    bed.hooks.stopListening(false);

    recognition().heard('open notepad');
    recognition().failed('the decode failed');
    await settle();
    expect(store()).toMatchObject({
      notice: null,
      transcript: { partial: '', final: '' },
    });
  });

  it('shows no problem that a recognizer reports after its utterance was sent', async () => {
    const bed = await boot();
    const mic = await bed.listen();
    bed.utter(mic);
    recognition().decoded('what time is it');
    await settle();
    expect(bed.submit).toHaveBeenCalledWith('what time is it', expect.any(Function));

    recognition().failed('the recognizer went on after the end');
    expect(store().notice).toBeNull();
  });

  it('leaves the notice of the next session as it is when the decode of the one before fails later', async () => {
    const bed = await boot();
    const first = await bed.listen();
    bed.utter(first);
    bed.hooks.stopListening(false);

    // The next start cannot open the microphone: its notice is the one that the user has to see.
    const second = bed.hooks.startListening('hotkey');
    await settle();
    bed.opens[1]?.reject(new MicError('denied', 'no'));
    await second;
    const notice = store().notice;
    expect(notice).toMatchObject({ tone: 'error' });

    recognition(0).failed('the decode failed');
    await settle();
    expect(store().notice).toEqual(notice);
  });
  it('takes the request back: nothing is sent, no notice appears, and the recognizer is closed at once', async () => {
    const bed = await boot();
    const mic = await bed.listen();
    bed.utter(mic);
    store().setTranscript({ partial: 'open note' });
    expect(ui().orb).toBe('thinking');
    expect(recognition().finish).toHaveBeenCalledTimes(1);

    bed.hooks.stopListening(false);
    expect(ui().orb).toBe('idle');
    expect(store().transcript).toEqual({ partial: '', final: '' });
    expect(recognition().close).toHaveBeenCalled();

    recognition().decoded('open notepad');
    await settle();
    expect(bed.submit).not.toHaveBeenCalled();
    expect(store()).toMatchObject({
      orb: 'idle',
      notice: null,
      transcript: { partial: '', final: '' },
    });
  });

  it('frees the next start at once, and the decode that ends later neither sends its text nor disturbs the new session', async () => {
    const bed = await boot();
    const first = await bed.listen();
    bed.utter(first);
    bed.hooks.stopListening(false);

    const second = await bed.listen();
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });

    recognition(0).decoded('open notepad');
    await settle();
    expect(bed.submit).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    expect(second.stop).not.toHaveBeenCalled();

    bed.utter(second);
    recognition(1).decoded('what time is it');
    await settle();
    expect(bed.submit).toHaveBeenCalledTimes(1);
    expect(bed.submit).toHaveBeenCalledWith('what time is it', expect.any(Function));
  });
});

describe('the voice system: dispose', () => {
  it('lets the microphone go that opens after it', async () => {
    const bed = await boot();
    const started = bed.hooks.startListening('hotkey');
    await settle();
    bed.system.dispose();

    const mic = bed.open();
    await started;
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui().listening).toBe(false);
  });

  it('sends nothing of what was being decoded', async () => {
    const bed = await boot();
    const mic = await bed.listen();
    bed.utter(mic);

    bed.system.dispose();
    recognition().decoded('open notepad');
    await settle();

    expect(bed.submit).not.toHaveBeenCalled();
  });

  it('speaks nothing of what waited for its Azure token', async () => {
    const token = deferred<SpeechTokenResult | null>();
    const bed = await boot({
      settings: AZURE_VOICE,
      handlers: { 'ai:speechToken': () => token.promise },
    });
    bed.hooks.speak('The weather is fine.');
    await settle();
    bed.system.dispose();

    token.resolve(TOKEN);
    await settle();

    expect(hoisted.azureSpeak).not.toHaveBeenCalled();
    expect(bed.synth.speak).not.toHaveBeenCalled();
  });
});

describe('the voice system: the system voice', () => {
  it('speaks with the voice and the speed of the settings and tells the orb what goes on', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE, voices: [DAVID, ZIRA] });
    bed.hooks.speak('The weather   is fine.');
    await settle();

    expect(bed.synth.speak).toHaveBeenCalledTimes(1);
    const utterance = bed.synth.speak.mock.calls[0]?.[0];
    expect(utterance).toMatchObject({ text: 'The weather is fine.', rate: 1.5 });
    expect(utterance?.voice?.voiceURI).toBe('zira');

    utterance?.onstart?.();
    expect(ui()).toMatchObject({ speaking: true, orb: 'speaking' });
    utterance?.onboundary?.();
    expect(store().pulse).toBe(1);
    utterance?.onend?.();
    expect(ui()).toMatchObject({ speaking: false, orb: 'idle' });
  });

  it('is cut at once by a stop, which reports the end once', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE });
    bed.hooks.speak('The weather is fine.');
    await settle();
    const utterance = bed.synth.speak.mock.calls[0]?.[0];
    utterance?.onstart?.();
    expect(ui().speaking).toBe(true);

    bed.hooks.stopSpeaking();
    expect(bed.synth.cancel).toHaveBeenCalledTimes(1);
    expect(ui()).toMatchObject({ speaking: false, orb: 'idle' });
    expect(utterance?.onend).toBeNull();
  });

  it('does not end a reply a second time when a stop comes after it ended', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE });
    bed.hooks.speak('The weather is fine.');
    await settle();
    const utterance = bed.synth.speak.mock.calls[0]?.[0];
    utterance?.onstart?.();
    utterance?.onend?.();
    store().setOrb('thinking');

    bed.hooks.stopSpeaking();

    expect(ui().orb).toBe('thinking');
  });

  it('does not speak a reply that was stopped while the voices were being listed, and lets the orb go', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE, voices: [] });
    store().setOrb('thinking');
    bed.hooks.speak('The weather is fine.');
    await settle();
    bed.hooks.stopSpeaking();

    bed.synth.arrive([ZIRA]);
    await settle();

    expect(bed.synth.speak).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ speaking: false, orb: 'idle' });
  });

  it('speaks only the newer of two replies when the first still waits for the voices', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE, voices: [] });
    bed.hooks.speak('The first reply.');
    await settle();
    bed.hooks.speak('The second reply.');
    await settle();

    bed.synth.arrive([ZIRA]);
    await settle();

    expect(bed.synth.speak).toHaveBeenCalledTimes(1);
    expect(bed.synth.speak.mock.calls[0]?.[0]).toMatchObject({ text: 'The second reply.' });
  });
});

describe('the voice system: the Azure voice', () => {
  it('speaks once its token is there, with the voice and the speed of the settings', async () => {
    const bed = await boot({ settings: AZURE_VOICE, handlers: { 'ai:speechToken': () => TOKEN } });
    bed.hooks.speak('The weather is fine.');
    await settle();

    expect(hoisted.azureSpeak).toHaveBeenCalledTimes(1);
    expect(hoisted.azureSpeak).toHaveBeenCalledWith(
      expect.anything(),
      TOKEN,
      'The weather is fine.',
      expect.objectContaining({ voice: 'en-US-AriaNeural', rate: 1 }),
    );
    expect(bed.synth.speak).not.toHaveBeenCalled();
  });

  it('gives way to the system voice when there is no token', async () => {
    const bed = await boot({ settings: AZURE_VOICE });
    bed.hooks.speak('The weather is fine.');
    await settle();

    expect(hoisted.azureSpeak).not.toHaveBeenCalled();
    expect(bed.synth.speak).toHaveBeenCalledTimes(1);
  });

  it('does not end a reply a second time when a stop comes after it ended', async () => {
    const bed = await boot({ settings: AZURE_VOICE, handlers: { 'ai:speechToken': () => TOKEN } });
    bed.hooks.speak('The weather is fine.');
    await settle();
    const options = hoisted.azureSpeak.mock.calls[0]?.[3];
    options?.onStart();
    options?.onEnd();
    store().setOrb('thinking');

    bed.hooks.stopSpeaking();

    expect(ui().orb).toBe('thinking');
  });

  const answers: Array<[string, SpeechTokenResult | null]> = [
    ['there is a token', TOKEN],
    ['there is none', null],
  ];
  it.each(answers)(
    'says nothing when a stop came while the token was awaited, and %s',
    async (_case, answer) => {
      const token = deferred<SpeechTokenResult | null>();
      const bed = await boot({
        settings: AZURE_VOICE,
        handlers: { 'ai:speechToken': () => token.promise },
      });
      store().setOrb('thinking');
      bed.hooks.speak('The weather is fine.');
      await settle();
      bed.hooks.stopSpeaking();

      token.resolve(answer);
      await settle();

      expect(hoisted.azureSpeak).not.toHaveBeenCalled();
      expect(bed.synth.speak).not.toHaveBeenCalled();
      expect(ui()).toMatchObject({ speaking: false, orb: 'idle' });
    },
  );

  it('speaks only the newer of two replies when the first still waits for its token', async () => {
    const token = deferred<SpeechTokenResult | null>();
    const bed = await boot({
      settings: AZURE_VOICE,
      handlers: { 'ai:speechToken': () => token.promise },
    });
    bed.hooks.speak('The first reply.');
    bed.hooks.speak('The second reply.');
    await settle();

    token.resolve(TOKEN);
    await settle();

    expect(hoisted.azureSpeak).toHaveBeenCalledTimes(1);
    expect(hoisted.azureSpeak.mock.calls[0]?.[2]).toBe('The second reply.');
  });

  it('is not spoken over the microphone when listening starts while the token is awaited', async () => {
    const token = deferred<SpeechTokenResult | null>();
    const bed = await boot({
      settings: AZURE_VOICE,
      handlers: { 'ai:speechToken': () => token.promise },
    });
    bed.hooks.speak('The weather is fine.');
    await settle();
    void bed.hooks.startListening('hotkey');
    await settle();

    token.resolve(TOKEN);
    await settle();

    expect(hoisted.azureSpeak).not.toHaveBeenCalled();
  });

  // c-adv 213635 F1: the permission to send the text of a reply to Azure Speech (its switch, its key, the choice of its voice, speaking itself)
  // can be taken back while the reply waits for the token. The reply that waits is then withdrawn at once, and not when the token comes: it is
  // not sent, it is not said by any other voice either (the user did not choose that voice for it: the card has the words, and the next reply
  // is said as the settings say), and what waits for it is told that it is over, so that the bar does not stay on "speaking".
  it.each([
    [
      'the switch of Azure Speech is turned off',
      settingsWith((view) => {
        view.voice.ttsEngine = 'azure';
        view.ai.useAzureSpeech = false;
        view.keysSaved.speechKey = true;
      }),
    ],
    [
      'the key of Azure Speech is deleted',
      settingsWith((view) => {
        view.voice.ttsEngine = 'azure';
        view.ai.useAzureSpeech = true;
        view.keysSaved.speechKey = false;
      }),
    ],
    [
      'the voice is changed to another',
      settingsWith((view) => {
        view.voice.ttsEngine = 'system';
        view.ai.useAzureSpeech = true;
        view.keysSaved.speechKey = true;
      }),
    ],
    [
      'speaking is turned off',
      settingsWith((view) => {
        view.voice.ttsEngine = 'azure';
        view.voice.ttsEnabled = false;
        view.ai.useAzureSpeech = true;
        view.keysSaved.speechKey = true;
      }),
    ],
  ])(
    'withdraws the reply that waits for its token when %s: nothing is sent to Azure, no other voice takes it over, and the orb goes quiet at once',
    async (_what, changed) => {
      const token = deferred<SpeechTokenResult | null>();
      const bed = await boot({
        settings: AZURE_VOICE,
        handlers: { 'ai:speechToken': () => token.promise },
      });
      store().setOrb('thinking');
      bed.hooks.speak('The weather is fine.');
      await settle();

      store().setSettings(changed);
      expect(ui()).toEqual({ listening: false, orb: 'idle', speaking: false });
      token.resolve(TOKEN);
      await settle();

      expect(hoisted.azureSpeak).not.toHaveBeenCalled();
      expect(bed.synth.speak).not.toHaveBeenCalled();
      expect(ui()).toEqual({ listening: false, orb: 'idle', speaking: false });
    },
  );

  it('says the next reply as the settings say after a reply was withdrawn, and the token that comes late is for no one', async () => {
    const token = deferred<SpeechTokenResult | null>();
    const bed = await boot({
      settings: AZURE_VOICE,
      handlers: { 'ai:speechToken': () => token.promise },
    });
    bed.hooks.speak('The first reply.');
    await settle();
    store().setSettings(SYSTEM_VOICE);

    bed.hooks.speak('The second reply.');
    await settle();
    token.resolve(TOKEN);
    await settle();

    expect(hoisted.azureSpeak).not.toHaveBeenCalled();
    expect(bed.synth.speak.mock.calls.map(([utterance]) => utterance.text)).toEqual([
      'The second reply.',
    ]);
  });

  it('withdraws the reply for good when the permission is taken back and given again before the token comes: what was asked for before the permission was taken back is not sent', async () => {
    const token = deferred<SpeechTokenResult | null>();
    const bed = await boot({
      settings: AZURE_VOICE,
      handlers: { 'ai:speechToken': () => token.promise },
    });
    bed.hooks.speak('The weather is fine.');
    await settle();

    store().setSettings(
      settingsWith((view) => {
        view.voice.ttsEngine = 'azure';
        view.ai.useAzureSpeech = false;
        view.keysSaved.speechKey = true;
      }),
    );
    store().setSettings(AZURE_VOICE);
    token.resolve(TOKEN);
    await settle();

    expect(hoisted.azureSpeak).not.toHaveBeenCalled();
    expect(bed.synth.speak).not.toHaveBeenCalled();
  });

  it('goes on to Azure when something else of the settings changes while the token is awaited: only the permission withdraws the reply', async () => {
    const token = deferred<SpeechTokenResult | null>();
    const bed = await boot({
      settings: AZURE_VOICE,
      handlers: { 'ai:speechToken': () => token.promise },
    });
    bed.hooks.speak('The weather is fine.');
    await settle();

    store().setSettings(
      settingsWith((view) => {
        view.voice.ttsEngine = 'azure';
        view.voice.earcons = false;
        view.ai.useAzureSpeech = true;
        view.keysSaved.speechKey = true;
      }),
    );
    token.resolve(TOKEN);
    await settle();

    expect(hoisted.azureSpeak).toHaveBeenCalledTimes(1);
    expect(hoisted.azureSpeak.mock.calls[0]?.[2]).toBe('The weather is fine.');
  });

  it('does not cut a reply that is already being said when the settings change: only the reply that still waits for its token is taken back', async () => {
    const bed = await boot({ settings: AZURE_VOICE, handlers: { 'ai:speechToken': () => TOKEN } });
    bed.hooks.speak('The weather is fine.');
    await settle();
    hoisted.azureSpeak.mock.calls[0]?.[3]?.onStart();
    // Every new reply cancels what came before it, so the speaker has been told to cancel once already.
    const cancelled = hoisted.azureCancel.mock.calls.length;

    store().setSettings(SYSTEM_VOICE);

    expect(hoisted.azureCancel).toHaveBeenCalledTimes(cancelled);
    expect(ui().speaking).toBe(true);
  });

  it.each([
    [
      'the switch of Azure Speech is turned off',
      (view: AssistantSettings) => {
        view.ai.useAzureSpeech = false;
      },
    ],
    [
      'the key of Azure Speech is deleted',
      (view: AssistantSettings) => {
        view.keysSaved.speechKey = false;
      },
    ],
    [
      'the voice is changed to another',
      (view: AssistantSettings) => {
        view.voice.ttsEngine = 'system';
      },
    ],
    [
      'speaking is turned off',
      (view: AssistantSettings) => {
        view.voice.ttsEnabled = false;
      },
    ],
  ])(
    'looks at the permission once more right before the text goes, though nothing told the voice system that it changed: %s',
    async (_what, change) => {
      const token = deferred<SpeechTokenResult | null>();
      const wired = settingsWith((view) => {
        view.voice.ttsEngine = 'azure';
        view.ai.useAzureSpeech = true;
        view.keysSaved.speechKey = true;
      });
      const bed = await boot({
        settings: wired,
        handlers: { 'ai:speechToken': () => token.promise },
      });
      store().setOrb('thinking');
      bed.hooks.speak('The weather is fine.');
      await settle();

      // The settings change under the voice system: the store does not say so.
      change(wired);
      token.resolve(TOKEN);
      await settle();

      expect(hoisted.azureSpeak).not.toHaveBeenCalled();
      expect(bed.synth.speak).not.toHaveBeenCalled();
      expect(ui()).toEqual({ listening: false, orb: 'idle', speaking: false });
    },
  );

  it('tells the loop that the answer that waits for the token is over when the permission is taken back, so that a conversation goes on and does not wait for a speech that was withdrawn', async () => {
    const token = deferred<SpeechTokenResult | null>();
    const bed = await boot({
      settings: AZURE_VOICE,
      handlers: { 'ai:speechToken': () => token.promise },
    });
    bed.submit.mockResolvedValue({ speech: 'It is ten o clock.' });
    bed.system.toggleConversation();
    await settle();
    const first = bed.open(0);
    await settle();
    bed.utter(first);
    recognition(0).decoded('what time is it');
    await settle();
    expect(bed.fake.inputsOf('ai:speechToken')).toHaveLength(1);
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);

    store().setSettings(SYSTEM_VOICE);
    await settle();

    // The conversation listens for the next request, as it does when an answer has been said.
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(store().conversation).toBe(true);
    expect(bed.synth.speak).not.toHaveBeenCalled();
    expect(hoisted.azureSpeak).not.toHaveBeenCalled();
  });
});

describe('the voice system: the natural voice', () => {
  it('gives way to the system voice when its first sentence cannot be made', async () => {
    const bed = await boot();
    bed.hooks.speak('The weather is fine.');
    await settle();

    expect(bed.synth.speak).toHaveBeenCalledTimes(1);
  });

  it('does not bring the system voice in when the failure comes after a stop', async () => {
    const synthesis = deferred<SynthesizeResult>();
    const bed = await boot({ handlers: { 'speech:synthesize': () => synthesis.promise } });
    bed.hooks.speak('The weather is fine.');
    await settle();
    expect(bed.fake.inputsOf('speech:synthesize')).toHaveLength(1);
    bed.hooks.stopSpeaking();

    synthesis.reject(new Error('the voice engine is busy'));
    await settle();

    expect(bed.synth.speak).not.toHaveBeenCalled();
  });

  // c-adv 123644 F1: the first sentence fails, and a stop or a newer reply comes in the microtask between that failure and the fall back to
  // the voice of Windows: nothing was left to cancel, and the answer that was stopped, or replaced, was said all the same.
  it('does not bring the system voice in when a stop comes between the failure and the fall back', async () => {
    const synthesis = deferred<SynthesizeResult>();
    const bed = await boot({ handlers: { 'speech:synthesize': () => synthesis.promise } });
    bed.hooks.speak('The weather is fine.');
    await settle();
    expect(bed.fake.inputsOf('speech:synthesize')).toHaveLength(1);

    synthesis.reject(new Error('the voice engine is busy'));
    queueMicrotask(() => bed.hooks.stopSpeaking());
    await settle();

    expect(bed.synth.speak).not.toHaveBeenCalled();
  });

  it('does not let the system voice say an answer that a newer reply replaced between the failure and the fall back', async () => {
    const synthesis = deferred<SynthesizeResult>();
    const bed = await boot({ handlers: { 'speech:synthesize': () => synthesis.promise } });
    bed.hooks.speak('The old answer.');
    await settle();

    synthesis.reject(new Error('the voice engine is busy'));
    queueMicrotask(() => bed.hooks.speak('The new answer.'));
    await settle();

    expect(bed.synth.speak.mock.calls.map(([utterance]) => utterance.text)).toEqual([
      'The new answer.',
    ]);
  });
});

// c-adv 235415 F2: a reply that is on its way (its sentences are being made, the voice of Windows waits for the voices, the Azure voice
// is being said) is not said after the user switched read-aloud off, whichever voice it was on its way with: the voice that is cut tells
// its end, what is made late is not played, the fall back to the voice of Windows is not made, and the loop hears that the answer is over.
describe('the voice system: read-aloud that is switched off while a reply is on its way', () => {
  const AUDIO: SynthesizeResult = {
    format: 'f32',
    sampleRate: 16_000,
    data: new ArrayBuffer(32),
    durationMs: 1,
    engine: 'natural',
    lang: 'en',
    elapsedMs: 1,
  };
  const SPOKEN = settingsWith((view) => {
    view.voice.ttsEngine = 'natural';
    view.voice.ttsEnabled = true;
  });
  const SILENT = settingsWith((view) => {
    view.voice.ttsEngine = 'natural';
    view.voice.ttsEnabled = false;
  });

  it.each(['audio ready', 'natural voice fails'] as const)(
    'does not play anything after read-aloud is switched off: %s',
    async (outcome) => {
      const synthesis = deferred<SynthesizeResult>();
      const bed = await boot({
        settings: SPOKEN,
        handlers: { 'speech:synthesize': () => synthesis.promise },
      });
      bed.hooks.speak('This reply must not be spoken after the switch is off.');
      await settle();
      expect(bed.fake.inputsOf('speech:synthesize')).toHaveLength(1);

      store().setSettings(SILENT);
      if (outcome === 'natural voice fails') synthesis.reject(new Error('engine unavailable'));
      else synthesis.resolve(AUDIO);
      await settle();

      expect(hoisted.enqueue).not.toHaveBeenCalled();
      expect(bed.synth.speak).not.toHaveBeenCalled();
    },
  );

  it('tells the loop that the answer is over, so that a conversation goes on and does not wait for a speech that was taken back', async () => {
    const synthesis = deferred<SynthesizeResult>();
    const bed = await boot({
      settings: SPOKEN,
      handlers: { 'speech:synthesize': () => synthesis.promise },
    });
    bed.submit.mockResolvedValue({ speech: 'It is ten o clock.' });
    bed.system.toggleConversation();
    await settle();
    const first = bed.open(0);
    await settle();
    bed.utter(first);
    recognition(0).decoded('what time is it');
    await settle();
    expect(bed.fake.inputsOf('speech:synthesize')).toHaveLength(1);
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);

    store().setSettings(SILENT);
    await settle();

    // The conversation listens for the next request, as it does when an answer has been said.
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(store().conversation).toBe(true);
    synthesis.resolve(AUDIO);
    await settle();
    expect(hoisted.enqueue).not.toHaveBeenCalled();
    expect(bed.synth.speak).not.toHaveBeenCalled();
  });

  it('tells the loop that the answer is over when no voice had begun and none will tell it: there is nothing to make of the words', async () => {
    const bed = await boot({ settings: SPOKEN });
    bed.submit.mockResolvedValue({ speech: '... \u2600\uFE0F ...' });
    bed.system.toggleConversation();
    await settle();
    const first = bed.open(0);
    await settle();
    bed.utter(first);
    recognition(0).decoded('what time is it');
    await settle();
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);

    store().setSettings(SILENT);
    await settle();

    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(store().conversation).toBe(true);
  });

  it('stops a reply that is being said when read-aloud is switched off, and the orb goes quiet', async () => {
    const clip = deferred<void>();
    hoisted.enqueue.mockImplementation(() => clip.promise);
    const bed = await boot({
      settings: SPOKEN,
      handlers: { 'speech:synthesize': () => Promise.resolve(AUDIO) },
    });
    bed.hooks.speak('The weather is fine.');
    await settle();
    expect(hoisted.enqueue).toHaveBeenCalledTimes(1);
    expect(ui().speaking).toBe(true);
    const stopped = hoisted.playerStop.mock.calls.length;

    store().setSettings(SILENT);

    expect(hoisted.playerStop).toHaveBeenCalledTimes(stopped + 1);
    expect(ui()).toMatchObject({ speaking: false, orb: 'idle' });
  });

  it('stops the voice of Azure that is being said when read-aloud is switched off', async () => {
    const bed = await boot({ settings: AZURE_VOICE, handlers: { 'ai:speechToken': () => TOKEN } });
    bed.hooks.speak('The weather is fine.');
    await settle();
    hoisted.azureSpeak.mock.calls[0]?.[3]?.onStart();
    const cancelled = hoisted.azureCancel.mock.calls.length;

    store().setSettings(
      settingsWith((view) => {
        view.voice.ttsEngine = 'azure';
        view.voice.ttsEnabled = false;
        view.ai.useAzureSpeech = true;
        view.keysSaved.speechKey = true;
      }),
    );

    expect(hoisted.azureCancel).toHaveBeenCalledTimes(cancelled + 1);
    expect(ui().speaking).toBe(false);
  });

  it('does not speak with the voice of Windows when read-aloud is switched off while it waits for the voices', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE, voices: [] });
    bed.hooks.speak('The weather is fine.');
    await settle();

    store().setSettings(
      settingsWith((view) => {
        view.voice.ttsEngine = 'system';
        view.voice.ttsEnabled = false;
      }),
    );
    bed.synth.arrive([ZIRA]);
    await settle();

    expect(bed.synth.speak).not.toHaveBeenCalled();
  });

  it('does not bring the voice of Windows in when read-aloud was switched off and nothing told the voice system', async () => {
    const synthesis = deferred<SynthesizeResult>();
    const wired = settingsWith((view) => {
      view.voice.ttsEngine = 'natural';
      view.voice.ttsEnabled = true;
    });
    const bed = await boot({
      settings: wired,
      handlers: { 'speech:synthesize': () => synthesis.promise },
    });
    store().setOrb('thinking');
    bed.hooks.speak('The weather is fine.');
    await settle();

    // The settings change under the voice system: the store does not say so.
    wired.voice.ttsEnabled = false;
    synthesis.reject(new Error('the voice engine is busy'));
    await settle();

    expect(bed.synth.speak).not.toHaveBeenCalled();
    expect(ui()).toEqual({ listening: false, orb: 'idle', speaking: false });
  });

  it('does not bring a reply back that was taken back, when read-aloud is switched on again before its sentence is ready', async () => {
    const synthesis = deferred<SynthesizeResult>();
    const bed = await boot({
      settings: SPOKEN,
      handlers: { 'speech:synthesize': () => synthesis.promise },
    });
    bed.hooks.speak('The weather is fine.');
    await settle();

    store().setSettings(SILENT);
    store().setSettings(SPOKEN);
    synthesis.resolve(AUDIO);
    await settle();

    expect(hoisted.enqueue).not.toHaveBeenCalled();
  });

  it('goes on with a reply when another setting changes: only read-aloud takes it back', async () => {
    const synthesis = deferred<SynthesizeResult>();
    const bed = await boot({
      settings: SPOKEN,
      handlers: { 'speech:synthesize': () => synthesis.promise },
    });
    bed.hooks.speak('The weather is fine.');
    await settle();

    store().setSettings(
      settingsWith((view) => {
        view.voice.ttsEngine = 'natural';
        view.voice.ttsEnabled = true;
        view.voice.ttsRate = 1.5;
      }),
    );
    synthesis.resolve(AUDIO);
    await settle();

    expect(hoisted.enqueue).toHaveBeenCalledTimes(1);
  });

  it.each(['said to the end', 'stopped'] as const)(
    'cancels nothing when read-aloud is switched off after the reply was %s',
    async (how) => {
      const clip = deferred<void>();
      if (how === 'stopped') hoisted.enqueue.mockImplementation(() => clip.promise);
      const bed = await boot({
        settings: SPOKEN,
        handlers: { 'speech:synthesize': () => Promise.resolve(AUDIO) },
      });
      bed.hooks.speak('The weather is fine.');
      await settle();
      expect(hoisted.enqueue).toHaveBeenCalledTimes(1);
      if (how === 'stopped') bed.hooks.stopSpeaking();
      expect(ui().speaking).toBe(false);
      const cancelled = hoisted.playerStop.mock.calls.length;

      store().setSettings(SILENT);

      expect(hoisted.playerStop).toHaveBeenCalledTimes(cancelled);
    },
  );

  // No voice begins for words that have nothing to be made of, and none tells an end that a stop could clear the reply with: a reply
  // that was stopped is not the one that the settings take back later, whatever a newer request is doing by then.
  it('cancels nothing, and leaves the orb of a newer request as it is, when read-aloud is switched off after a stop of a reply that had nothing to say', async () => {
    const bed = await boot({ settings: SPOKEN });
    bed.hooks.speak('... \u2600\uFE0F ...');
    await settle();
    bed.hooks.stopSpeaking();
    store().setOrb('thinking');
    const cancelled = hoisted.playerStop.mock.calls.length;

    store().setSettings(SILENT);

    expect(hoisted.playerStop).toHaveBeenCalledTimes(cancelled);
    expect(ui().orb).toBe('thinking');
  });
});

describe('the voice system: the voice of ElevenLabs', () => {
  /** The voice of ElevenLabs is chosen, with a voice id; the bar is told whether its key is saved, and never what it is. */
  const chosen = (keySaved: boolean) =>
    settingsWith((view) => {
      view.voice.ttsEngine = 'elevenlabs';
      view.voice.elevenLabsVoiceId = 'voice1234';
      view.keysSaved.elevenLabsKey = keySaved;
    });

  it('is asked for when its key is saved, and the system voice is not brought in meanwhile', async () => {
    const synthesis = deferred<SynthesizeResult>();
    const bed = await boot({
      settings: chosen(true),
      packs: [],
      handlers: { 'speech:synthesize': () => synthesis.promise },
    });
    bed.hooks.speak('The weather is fine.');
    await settle();

    expect(bed.fake.inputsOf('speech:synthesize')).toHaveLength(1);
    expect(bed.synth.speak).not.toHaveBeenCalled();
  });

  it('is not asked for when no key of it is saved: the system voice speaks', async () => {
    const bed = await boot({ settings: chosen(false), packs: [] });
    bed.hooks.speak('The weather is fine.');
    await settle();

    expect(bed.fake.inputsOf('speech:synthesize')).toHaveLength(0);
    expect(bed.synth.speak).toHaveBeenCalledTimes(1);
  });
});

describe('the voice system with the controller of the bar: a request that was asked again', () => {
  it('does not stop the capture that replaced it when its answer says to close the bar, nor close the bar, wipe the words of the new capture or quiet its orb (c-cor 042244 F3)', async () => {
    const bed = await boot();
    const answer = deferred<unknown>();
    const bar = createBridge(
      baseHandlers({
        'assistant:submit': () => answer.promise,
        'assistant:close': () => undefined,
        'assistant:setSpeaking': () => undefined,
      }),
    );
    const controller = new AssistantController(bar.bridge, bed.hooks);
    const stopController = await controller.start();
    bed.submit.mockImplementation((text, superseded) =>
      controller.submit(text, 'voice', superseded),
    );
    const first = await bed.listen();
    bed.utter(first);
    recognition(0).decoded('close this');
    await settle();
    expect(bar.inputsOf('assistant:submit')).toHaveLength(1);

    // The user asks again while the first request is being answered.
    const second = await bed.listen();
    store().setTranscript({ partial: 'and then', final: '' });
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });

    answer.resolve({ turnId: 't1', cards: [], closeNow: true, speech: 'Closing.' });
    await settle();

    expect(second.stop).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    expect(store().transcript.partial).toBe('and then');
    expect(bar.inputsOf('assistant:close')).toHaveLength(0);
    stopController();
  });

  /** The controller on a bar whose first request is held, and a second capture that is listening when the first comes to an end. */
  async function replaced() {
    const bed = await boot();
    const answer = deferred<unknown>();
    const bar = createBridge(
      baseHandlers({
        'assistant:submit': () => answer.promise,
        'assistant:close': () => undefined,
        'assistant:setSpeaking': () => undefined,
      }),
    );
    const controller = new AssistantController(bar.bridge, bed.hooks);
    const stopController = await controller.start();
    bed.submit.mockImplementation((text, superseded) =>
      controller.submit(text, 'voice', superseded),
    );
    const first = await bed.listen();
    bed.utter(first);
    recognition(0).decoded('open notepad');
    await settle();
    await bed.listen();
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    return { answer, stopController };
  }

  it('does not mark the capture that replaced a request as failed, make a sound or put its orb out nine tenths of a second later, when that request fails (c-cor 062026 F6)', async () => {
    const { answer, stopController } = await replaced();
    hoisted.earcon.mockClear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      answer.reject(new Error('the model is down'));
      await vi.advanceTimersByTimeAsync(0);

      expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
      expect(earcons()).not.toContain('error');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
      // What the older request came to is on the screen.
      expect(JSON.stringify(store().cards)).toContain('the model is down');
    } finally {
      vi.useRealTimers();
      stopController();
    }
  });

  it('puts the orb of a request that failed out after nine tenths of a second, unless something took the orb meanwhile', async () => {
    const bed = await boot();
    const bar = createBridge(
      baseHandlers({
        'assistant:submit': () => Promise.reject(new Error('the model is down')),
        'assistant:setSpeaking': () => undefined,
      }),
    );
    const controller = new AssistantController(bar.bridge, bed.hooks);
    const stopController = await controller.start();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      void controller.submit('open notepad', 'text');
      await vi.advanceTimersByTimeAsync(0);
      expect(ui().orb).toBe('error');
      expect(earcons()).toContain('error');
      await vi.advanceTimersByTimeAsync(900);
      expect(ui().orb).toBe('idle');

      // The same failure, and a capture that begins and takes the orb within the 900 ms: it keeps it.
      void controller.submit('open notepad', 'text');
      await vi.advanceTimersByTimeAsync(0);
      expect(ui().orb).toBe('error');
      store().setOrb('listening');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(ui().orb).toBe('listening');
    } finally {
      vi.useRealTimers();
      stopController();
    }
  });
});

// c-adv 170334 F4: the answer to a request that was typed can come after the user began to talk. It is shown, and it is not said: the
// speech belongs to what the user is doing now, and nothing speaks while the microphone is open.
describe('the voice system with the controller of the bar: a request that was typed, and is answered after the user began to talk', () => {
  const SUNNY = 'Tomorrow will be sunny.';
  const RAINY = 'Today will be rainy.';
  const WINDY = 'The day after will be windy.';
  const reply = (speech: string, title: string) => ({
    turnId: title,
    cards: [
      {
        kind: 'status',
        id: `card-${title}`,
        createdAt: 1,
        tone: 'neutral',
        icon: 'info',
        title,
      },
    ],
    speech,
  });
  const QUESTION: TaskView = {
    id: 't1',
    instruction: 'e-mail Priya the report',
    state: 'running',
    steps: [],
    startedAt: 1,
    question: 'What is her address?',
    questionId: 3,
  };

  /**
   * The bar, whose requests are answered when the test says so (`answers`, in the order in which they were sent), and the voice system
   * that sends its requests to it and says what it is given with the voice of Windows.
   */
  async function typedBed() {
    const bed = await boot({ settings: SYSTEM_VOICE });
    const answers: Array<Deferred<unknown>> = [];
    const bar = createBridge(
      baseHandlers({
        'assistant:submit': () => {
          const next = deferred<unknown>();
          answers.push(next);
          return next.promise;
        },
        'assistant:close': () => undefined,
        'assistant:setSpeaking': () => undefined,
      }),
    );
    const controller = new AssistantController(bar.bridge, bed.hooks);
    const stopController = await controller.start();
    bed.submit.mockImplementation((text, superseded) =>
      controller.submit(text, 'voice', superseded),
    );
    /** What was given to the voice of Windows to say, in order. */
    const said = (): string[] => bed.synth.speak.mock.calls.map(([utterance]) => utterance.text);
    const answer = (index: number): Deferred<unknown> => {
      const found = answers[index];
      if (!found) throw new Error(`request ${index + 1} was never sent`);
      return found;
    };
    return { bed, controller, stopController, answer, answers, said };
  }

  it('does not speak into the capture that is open when the answer comes: the cards are shown, the microphone stays open, and the orb and the words stay those of the capture', async () => {
    const { bed, controller, stopController, answer, said } = await typedBed();
    const typed = controller.submit('weather tomorrow', 'text');
    const mic = await bed.listen();
    store().setTranscript({ partial: 'and then', final: '' });
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });

    answer(0).resolve(reply(SUNNY, 'sunny'));
    await typed;
    await settle();

    expect(said()).toEqual([]);
    expect(ui()).toEqual({ listening: true, orb: 'listening', speaking: false });
    expect(mic.stop).not.toHaveBeenCalled();
    expect(store().transcript.partial).toBe('and then');
    expect(JSON.stringify(store().cards)).toContain('sunny');
    stopController();
  });

  it('does not speak over the answer to what the user said, nor instead of it, when it comes after that capture ended with a result', async () => {
    const { bed, controller, stopController, answer, said } = await typedBed();
    const typed = controller.submit('weather tomorrow', 'text');
    const mic = await bed.listen();
    bed.utter(mic);
    recognition(0).decoded('and today');
    await settle();
    answer(1).resolve(reply(RAINY, 'rainy'));
    await settle();
    expect(said()).toEqual([RAINY]);
    const utterance = bed.synth.speak.mock.calls[0]?.[0];
    utterance?.onstart?.();
    expect(ui().speaking).toBe(true);

    answer(0).resolve(reply(SUNNY, 'sunny'));
    await typed;
    await settle();

    expect(said()).toEqual([RAINY]);
    expect(ui().speaking).toBe(true);
    expect(JSON.stringify(store().cards)).toContain('sunny');
    expect(JSON.stringify(store().cards)).toContain('rainy');
    stopController();
  });

  it('does not speak into the capture that listens for the answer to the question of a task, and what is said goes to the question', async () => {
    const { bed, controller, stopController, answer, said } = await typedBed();
    store().upsertTask(QUESTION);
    const typed = controller.submit('weather tomorrow', 'text');
    const started = bed.hooks.listenForAnswer('t1', 3);
    await settle();
    const mic = bed.open(bed.opens.length - 1);
    await started;
    expect(store().answering).toEqual({ taskId: 't1', questionId: 3 });

    answer(0).resolve(reply(SUNNY, 'sunny'));
    await typed;
    await settle();

    expect(said()).toEqual([]);
    expect(ui()).toEqual({ listening: true, orb: 'listening', speaking: false });
    bed.utter(mic);
    recognition(0).decoded('priya at example dot com');
    await settle();
    expect(bed.answer).toHaveBeenCalledWith('t1', 3, 'priya at example dot com');
    expect(said()).toEqual([]);
    stopController();
  });

  it('says the answer to the request that was typed after the capture began, which ended the capture, and not the one before it: each request has the capture count of its own', async () => {
    const { bed, controller, stopController, answer, said } = await typedBed();
    const first = controller.submit('weather tomorrow', 'text');
    const mic = await bed.listen();
    const second = controller.submit('and the day after', 'text');
    await settle();
    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui().listening).toBe(false);

    answer(0).resolve(reply(SUNNY, 'sunny'));
    await first;
    await settle();
    expect(said()).toEqual([]);

    answer(1).resolve(reply(WINDY, 'windy'));
    await second;
    await settle();
    expect(said()).toEqual([WINDY]);
    stopController();
  });

  it('says the answer to a request that was typed when the press that came after it was not taken by the loop: only a capture that began counts', async () => {
    const { bed, controller, stopController, answer, said } = await typedBed();
    const typed = controller.submit('weather tomorrow', 'text');
    // A question of Guardian is open: voice starts nothing then.
    store().addCards([
      {
        kind: 'confirm',
        id: 'card-ask',
        createdAt: 1,
        confirmId: 'confirm-1',
        action: 'agent-action',
        title: 'Click "Send" in Mail',
        confirmLabel: 'Allow',
        danger: true,
      },
    ]);
    await bed.hooks.startListening('hotkey');
    expect(hoisted.openMic).not.toHaveBeenCalled();

    answer(0).resolve(reply(SUNNY, 'sunny'));
    await typed;
    await settle();

    expect(said()).toEqual([SUNNY]);
    stopController();
  });

  it('does not cut the answer that a conversation is saying when the answer to an older typed request comes, and the conversation goes on when it is said', async () => {
    const { bed, controller, stopController, answer, said } = await typedBed();
    const typed = controller.submit('weather tomorrow', 'text');
    bed.system.toggleConversation();
    await settle();
    const mic = bed.open(bed.opens.length - 1);
    await settle();
    bed.utter(mic);
    recognition(0).decoded('and today');
    await settle();
    answer(1).resolve(reply(RAINY, 'rainy'));
    await settle();
    expect(said()).toEqual([RAINY]);
    const utterance = bed.synth.speak.mock.calls[0]?.[0];
    utterance?.onstart?.();

    answer(0).resolve(reply(SUNNY, 'sunny'));
    await typed;
    await settle();
    expect(said()).toEqual([RAINY]);
    expect(ui().speaking).toBe(true);

    // The answer of the conversation is said to its end: it listens for the next request, which it could not if it had been cut.
    utterance?.onend?.();
    await settle();
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(store().conversation).toBe(true);
    stopController();
  });

  it('is not made to speak while a capture is being asked for or is open, whoever asks, and speaks again when nothing listens', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE });
    const started = bed.hooks.startListening('hotkey');
    await settle();
    // The microphone is being asked for.
    bed.hooks.speak('While the microphone is being asked for.');
    await settle();
    expect(bed.synth.speak).not.toHaveBeenCalled();

    const mic = bed.open(0);
    await started;
    expect(ui().listening).toBe(true);
    bed.hooks.speak('While it listens.');
    await settle();
    expect(bed.synth.speak).not.toHaveBeenCalled();
    expect(mic.stop).not.toHaveBeenCalled();
    expect(ui().listening).toBe(true);

    bed.hooks.stopListening(false);
    expect(ui().listening).toBe(false);
    bed.hooks.speak('Now that nothing listens.');
    await settle();
    expect(bed.synth.speak.mock.calls.map(([utterance]) => utterance.text)).toEqual([
      'Now that nothing listens.',
    ]);
  });
});

// p4-code-review CR#6, CR#5 and CR#3: what the controller of the bar and the voice loop do to each other when the bar is stopped, hidden
// by a click away, or answered with an error before its card is there.
describe('the voice system with the controller of the bar: a stop, a click away and an answer that fails at once', () => {
  /** The bar on a fake bridge whose requests are answered by `handlers`, and the voice system sending its requests to it. */
  async function withBar(bed: Bed, handlers: Record<string, Handler>) {
    const bar = createBridge(
      baseHandlers({
        'assistant:close': () => undefined,
        'assistant:setSpeaking': () => undefined,
        ...handlers,
      }),
    );
    const controller = new AssistantController(bar.bridge, bed.hooks);
    const stopController = await controller.start();
    bed.submit.mockImplementation((text, superseded) =>
      controller.submit(text, 'voice', superseded),
    );
    return { bar, controller, stopController };
  }

  /** Asks for a conversation and lets its microphone open. */
  const converse = async (bed: Bed): Promise<FakeMic> => {
    bed.system.toggleConversation();
    await settle();
    const mic = bed.open(bed.opens.length - 1);
    await settle();
    return mic;
  };

  /** The user says `text` on the capture `mic`, which the `index`th recognizer reads, and the request is sent. */
  const say = async (bed: Bed, mic: FakeMic, index: number, text: string): Promise<void> => {
    bed.utter(mic);
    recognition(index).decoded(text);
    await settle();
  };

  const STOP = { turnId: 't1', cards: [], closeNow: true };

  it('closes the bar when the user says stop in a conversation, though the stop that the command sends ends the loop before its answer is back (CR#6)', async () => {
    const bed = await boot();
    let send: (channel: string, payload: unknown) => void = () => undefined;
    const { bar, stopController } = await withBar(bed, {
      // What the stop command of the main process does: the stop goes to the bar first, and the command then answers that the bar is to close.
      'assistant:submit': () => {
        send('assistant:stopSpeaking', {});
        return STOP;
      },
    });
    send = bar.emit;
    const mic = await converse(bed);

    await say(bed, mic, 0, 'stop');

    expect(bar.inputsOf('assistant:close')).toEqual([{ reason: 'command' }]);
    expect(store().conversation).toBe(false);
    expect(ui().listening).toBe(false);
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    stopController();
  });

  it('does not close the bar for a command that a stop and then a capture of the user have gone on from: that capture is not cut (CR#6)', async () => {
    const bed = await boot();
    const answer = deferred<unknown>();
    const { bar, stopController } = await withBar(bed, {
      'assistant:submit': () => answer.promise,
    });
    const first = await converse(bed);
    await say(bed, first, 0, 'open notepad');

    bar.emit('assistant:stopSpeaking', {});
    const second = await bed.listen();
    answer.resolve(STOP);
    await settle();

    expect(bar.inputsOf('assistant:close')).toEqual([]);
    expect(second.stop).not.toHaveBeenCalled();
    expect(ui().listening).toBe(true);
    stopController();
  });

  // Phase-gate review of the fix of CR#6: the capture of the user is asked for after the stop, and its microphone has not opened yet
  // (nothing listens until it has): the reply of the command still comes before it.
  it('does not close the bar for a command that a stop has gone on from when a capture of the user, whose microphone has not opened yet, was asked for after it (CR#6)', async () => {
    const bed = await boot();
    const answer = deferred<unknown>();
    const { bar, stopController } = await withBar(bed, {
      'assistant:submit': () => answer.promise,
    });
    const first = await converse(bed);
    await say(bed, first, 0, 'open notepad');

    bar.emit('assistant:stopSpeaking', {});
    const asked = bed.hooks.startListening('hotkey');
    await settle();
    expect(ui().listening).toBe(false);
    answer.resolve(STOP);
    await settle();

    expect(bar.inputsOf('assistant:close')).toEqual([]);
    const second = bed.open(bed.opens.length - 1);
    await asked;
    expect(second.stop).not.toHaveBeenCalled();
    expect(ui().listening).toBe(true);
    stopController();
  });

  /** A request by voice that is on its way: the user spoke, and the answer is held until the test lets it come. */
  async function sent(options: { conversation: boolean }) {
    const bed = await boot({ settings: SYSTEM_VOICE });
    const answer = deferred<unknown>();
    const world = await withBar(bed, { 'assistant:submit': () => answer.promise });
    const mic = options.conversation ? await converse(bed) : await bed.listen();
    await say(bed, mic, 0, 'what is the weather');
    expect(world.bar.inputsOf('assistant:submit')).toHaveLength(1);
    const comes = (): void => answer.resolve({ turnId: 't2', cards: [], speech: 'It is sunny.' });
    return { bed, answer, comes, ...world };
  }

  const said = (bed: Bed): string[] =>
    bed.synth.speak.mock.calls.map(([utterance]) => utterance.text);

  it('still says the answer to a request by voice that was sent when the user clicked away from the bar, as the bar always said it of a typed one (CR#5)', async () => {
    const { bed, bar, comes, stopController } = await sent({ conversation: false });

    bar.emit('assistant:hide', { reason: 'blur' });
    comes();
    await settle();

    expect(said(bed)).toEqual(['It is sunny.']);
    stopController();
  });

  type World = Awaited<ReturnType<typeof sent>>;
  it.each([
    ['Escape', (world: World): Promise<void> => world.controller.close('escape')],
    [
      'the hotkey that hides the bar',
      (world: World): Promise<void> => {
        world.bar.emit('assistant:hide', { reason: 'hotkey' });
        return Promise.resolve();
      },
    ],
    [
      'a stop that the main process sends',
      (world: World): Promise<void> => {
        world.bar.emit('assistant:stopSpeaking', {});
        return Promise.resolve();
      },
    ],
  ])(
    'does not say the answer when %s came after the click away: a stop takes it back (CR#5)',
    async (_name, stop) => {
      const world = await sent({ conversation: false });

      world.bar.emit('assistant:hide', { reason: 'blur' });
      await stop(world);
      world.comes();
      await settle();

      expect(said(world.bed)).toEqual([]);
      world.stopController();
    },
  );

  it('does not say the answer when the user asked again after the click away: the request of its own is the one that is heard (CR#5)', async () => {
    const { bed, bar, comes, stopController } = await sent({ conversation: false });

    bar.emit('assistant:hide', { reason: 'blur' });
    const second = await bed.listen();
    comes();
    await settle();

    expect(said(bed)).toEqual([]);
    expect(second.stop).not.toHaveBeenCalled();
    expect(ui().listening).toBe(true);
    stopController();
  });

  it('ends a conversation that the user clicked away from: the answer is not said and the microphone does not open again (CR#5)', async () => {
    const { bed, bar, comes, stopController } = await sent({ conversation: true });

    bar.emit('assistant:hide', { reason: 'blur' });
    comes();
    await settle();

    expect(said(bed)).toEqual([]);
    expect(store().conversation).toBe(false);
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    stopController();
  });

  it('lets go of the microphone that listens when the user clicks away, and sends nothing of what it heard (CR#5)', async () => {
    const bed = await boot();
    const { bar, stopController } = await withBar(bed, {
      'assistant:submit': () => ({ turnId: 't3', cards: [] }),
    });
    const mic = await bed.listen();
    mic.hear();
    mic.level = 0.1;
    bed.frames.run(3);

    bar.emit('assistant:hide', { reason: 'blur' });
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui().listening).toBe(false);
    expect(bar.inputsOf('assistant:submit')).toEqual([]);
    stopController();
  });

  it('goes on to the next request when the answer of a model failed before its card was on the bar: the conversation does not wait for ever (CR#3)', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE });
    let send: (channel: string, payload: unknown) => void = () => undefined;
    const { bar, stopController } = await withBar(bed, {
      // The main process starts the answer before it returns the card of it, and an answer that cannot be made at once fails at once.
      'assistant:submit': () => {
        send('assistant:stream', {
          cardId: 'answer-1',
          error: 'The answer could not be completed.',
        });
        return {
          turnId: 't4',
          pin: true,
          cards: [
            {
              kind: 'answer',
              id: 'answer-1',
              createdAt: 1,
              markdown: '',
              streaming: true,
              model: 'gpt-4o',
            },
          ],
        };
      },
      'assistant:setPinned': () => undefined,
    });
    send = bar.emit;
    store().noteShown({ listen: false, source: 'hotkey' });
    const first = await converse(bed);

    await say(bed, first, 0, 'why is the sky blue');

    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(store().cards).toMatchObject([
      { id: 'answer-1', streaming: false, error: 'The answer could not be completed.' },
    ]);
    expect(said(bed)).toEqual([]);
    stopController();
  });
});

describe('the voice system: a conversation', () => {
  const ASK: ConfirmCard = {
    kind: 'confirm',
    id: 'card-1',
    createdAt: 1,
    confirmId: 'confirm-1',
    action: 'agent-action',
    title: 'Click "Send" in Mail',
    confirmLabel: 'Allow',
    danger: true,
  };

  /** Asks for a conversation and lets its microphone open. */
  const converse = async (bed: Bed): Promise<FakeMic> => {
    bed.system.toggleConversation();
    await settle();
    const mic = bed.open(bed.opens.length - 1);
    await settle();
    return mic;
  };

  /** The user says `text` on the capture `mic`, which the `index`th recognizer reads, and the request is sent. */
  const say = async (bed: Bed, mic: FakeMic, index: number, text: string): Promise<void> => {
    bed.utter(mic);
    recognition(index).decoded(text);
    await settle();
  };

  it('begins when the user asks for it, with the microphone and the indicator of any capture, and tells the bar', async () => {
    const bed = await boot();
    expect(store().conversation).toBe(false);

    await converse(bed);

    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    expect(store().conversation).toBe(true);
  });

  it('says the answer, and opens the microphone for the next request only when it has been said', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE });
    bed.submit.mockResolvedValueOnce({ speech: 'It is ten o clock.' });
    const first = await converse(bed);

    await say(bed, first, 0, 'what time is it');

    expect(bed.submit).toHaveBeenCalledWith('what time is it', expect.any(Function));
    expect(bed.synth.speak).toHaveBeenCalledTimes(1);
    const utterance = bed.synth.speak.mock.calls[0]?.[0];
    expect(utterance?.text).toBe('It is ten o clock.');
    utterance?.onstart?.();
    expect(ui()).toMatchObject({ listening: false, speaking: true, orb: 'speaking' });
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);

    utterance?.onend?.();
    await settle();
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    bed.open(1);
    await settle();
    expect(ui()).toMatchObject({ listening: true, speaking: false });
    expect(store().conversation).toBe(true);
  });

  it('does not open the microphone for the next request when the natural voice could not make its first sentence, until the voice of Windows that took over has said the answer (c-cor 062026 F2)', async () => {
    // The natural voice is chosen and its engine is not there: every first sentence is refused.
    const bed = await boot();
    bed.submit.mockResolvedValueOnce({ speech: 'It is ten o clock.' });
    const first = await converse(bed);

    await say(bed, first, 0, 'what time is it');

    expect(bed.fake.inputsOf('speech:synthesize')).toHaveLength(1);
    expect(bed.synth.speak).toHaveBeenCalledTimes(1);
    const utterance = bed.synth.speak.mock.calls[0]?.[0];
    utterance?.onstart?.();
    // The voice of Windows is saying it: nothing is open to hear it.
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    expect(ui()).toMatchObject({ listening: false, speaking: true });

    utterance?.onend?.();
    await settle();
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
  });

  it('goes on to the next request at once when the answer has nothing to say', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE });
    const first = await converse(bed);

    await say(bed, first, 0, 'open notepad');

    expect(bed.synth.speak).not.toHaveBeenCalled();
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
  });

  it('goes on to the next request when the voice is switched off while the answer is said: there is nothing to wait for', async () => {
    const bed = await boot({
      settings: settingsWith((view) => {
        view.voice.ttsEnabled = false;
      }),
    });
    bed.submit.mockResolvedValueOnce({ speech: 'It is ten o clock.' });
    const first = await converse(bed);

    await say(bed, first, 0, 'what time is it');

    expect(bed.synth.speak).not.toHaveBeenCalled();
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
  });

  it('ends with a notice when nobody speaks in the time that it waits for the next request, and the microphone is let go of', async () => {
    const bed = await boot();
    const first = await converse(bed);
    await say(bed, first, 0, 'open notepad');
    const second = bed.open(1);
    await settle();

    bed.frames.run(79);
    expect(second.stop).not.toHaveBeenCalled();
    bed.frames.run(1);
    await settle();

    expect(second.stop).toHaveBeenCalledTimes(1);
    expect(store().notice?.text).toBe('The conversation is over.');
    expect(store().conversation).toBe(false);
    expect(ui().listening).toBe(false);
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
  });

  it('is ended by the user with the same button, and says nothing of it', async () => {
    const bed = await boot();
    const mic = await converse(bed);

    bed.system.toggleConversation();
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(store().conversation).toBe(false);
    expect(store().notice).toBeNull();
    expect(ui().listening).toBe(false);
    expect(bed.submit).not.toHaveBeenCalled();
  });

  it('is ended by a stop while the answer is said: the speech is cut, and the microphone does not open again', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE });
    bed.submit.mockResolvedValueOnce({ speech: 'It is ten o clock.' });
    const first = await converse(bed);
    await say(bed, first, 0, 'what time is it');
    const utterance = bed.synth.speak.mock.calls[0]?.[0];
    utterance?.onstart?.();

    // What the bar does for Escape and for "stop": the speech first, and then the loop.
    bed.hooks.stopSpeaking();
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    bed.hooks.stopListening(false);
    await settle();

    expect(bed.synth.cancel).toHaveBeenCalled();
    expect(store().conversation).toBe(false);
    expect(ui()).toMatchObject({ listening: false, speaking: false });
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
  });

  it('does not go on listening when the speech is cut and nothing says that the conversation is over: the loop waits for the stop', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE });
    bed.submit.mockResolvedValueOnce({ speech: 'It is ten o clock.' });
    const first = await converse(bed);
    await say(bed, first, 0, 'what time is it');

    bed.hooks.stopSpeaking();
    await settle();

    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    expect(store().conversation).toBe(true);
  });

  it('does not say an answer that comes after a stop, and does not listen again', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE });
    const answer = deferred<VoiceReply>();
    bed.submit.mockImplementationOnce(() => answer.promise);
    const first = await converse(bed);
    await say(bed, first, 0, 'what time is it');

    bed.hooks.stopListening(false);
    answer.resolve({ speech: 'It is ten o clock.' });
    await settle();

    expect(bed.synth.speak).not.toHaveBeenCalled();
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    expect(store().conversation).toBe(false);
  });

  it('begins in the middle of a request by voice by ending that request first: its answer is not said, and one microphone is open', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE });
    const answer = deferred<VoiceReply>();
    bed.submit.mockImplementationOnce(() => answer.promise);
    const first = await bed.listen();
    await say(bed, first, 0, 'what time is it');

    bed.system.toggleConversation();
    await settle();
    bed.open(1);
    await settle();
    answer.resolve({ speech: 'It is ten o clock.' });
    await settle();

    expect(bed.synth.speak).not.toHaveBeenCalled();
    expect(store().conversation).toBe(true);
    expect(ui().listening).toBe(true);
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
  });

  it('is ended by a question of Guardian, and does not begin while it is open: voice is never a way to answer it', async () => {
    const bed = await boot();
    const mic = await converse(bed);

    store().addCards([ASK]);
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(store().conversation).toBe(false);
    expect(store().notice?.text).toBe('Please look at the screen.');

    bed.system.toggleConversation();
    await settle();
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    expect(store().conversation).toBe(false);

    store().replaceCard((card) => card.id === ASK.id, null);
    bed.system.toggleConversation();
    await settle();
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(store().conversation).toBe(true);
  });

  it('goes on to the next request when there are no words in the answer to say: there would be no end of them to wait for', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE });
    bed.submit.mockResolvedValueOnce({ speech: '  ' });
    const first = await converse(bed);

    await say(bed, first, 0, 'what time is it');

    expect(bed.synth.speak).not.toHaveBeenCalled();
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
  });

  it('goes on to the next request when the request could not be sent: what went wrong is shown by the bar', async () => {
    const bed = await boot({ settings: SYSTEM_VOICE });
    bed.submit.mockRejectedValueOnce(new Error('the main process is not there'));
    const first = await converse(bed);

    await say(bed, first, 0, 'what time is it');

    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(store().conversation).toBe(true);
  });

  it('does not begin while a question of Guardian was already open when the system was made', async () => {
    store().addCards([ASK]);
    const bed = await boot();

    bed.system.toggleConversation();
    await settle();

    expect(hoisted.openMic).not.toHaveBeenCalled();
    expect(store().conversation).toBe(false);
    expect(store().notice?.text).toBe('Please look at the screen.');
  });

  describe('and the clock', () => {
    const flush = async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(0);
    };

    /** Fake timers from here on, for the timers of the system, and `Date`, which they are measured against. */
    const watchClock = (): void => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    };

    afterEach(() => {
      vi.useRealTimers();
    });

    it('goes on to the next request when the engine never says that the speech is over, after the time that it may take', async () => {
      const bed = await boot({ settings: SYSTEM_VOICE });
      bed.submit.mockResolvedValueOnce({ speech: 'It is ten o clock.' });
      watchClock();
      bed.system.toggleConversation();
      await flush();
      const first = bed.open(0);
      await flush();
      bed.utter(first);
      recognition(0).decoded('what time is it');
      await flush();
      expect(bed.synth.speak).toHaveBeenCalledTimes(1);
      const utterance = bed.synth.speak.mock.calls[0]?.[0];
      utterance?.onstart?.();

      // Fifteen seconds and a hundred and fifty milliseconds for each of its eighteen characters.
      await vi.advanceTimersByTimeAsync(17_699);
      expect(hoisted.openMic).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);

      expect(hoisted.openMic).toHaveBeenCalledTimes(2);
      expect(bed.synth.cancel).toHaveBeenCalled();
      expect(ui().speaking).toBe(false);
    });

    it('cuts the speech of a request by voice that no engine ends, after the time that it may take, and the bar is quiet', async () => {
      const bed = await boot({ settings: SYSTEM_VOICE });
      bed.submit.mockResolvedValueOnce({ speech: 'It is ten o clock.' });
      watchClock();
      void bed.hooks.startListening('hotkey');
      await flush();
      const mic = bed.open(0);
      await flush();
      bed.utter(mic);
      recognition(0).decoded('what time is it');
      await flush();
      const utterance = bed.synth.speak.mock.calls[0]?.[0];
      utterance?.onstart?.();
      expect(ui().speaking).toBe(true);

      await vi.advanceTimersByTimeAsync(17_700);

      expect(bed.synth.cancel).toHaveBeenCalled();
      expect(ui()).toMatchObject({ speaking: false, orb: 'idle' });
      expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    });

    it('does not wait for a speech that was said to the end: its time is not counted again', async () => {
      const bed = await boot({ settings: SYSTEM_VOICE });
      bed.submit.mockResolvedValueOnce({ speech: 'It is ten o clock.' });
      watchClock();
      bed.system.toggleConversation();
      await flush();
      const first = bed.open(0);
      await flush();
      bed.utter(first);
      recognition(0).decoded('what time is it');
      await flush();
      const utterance = bed.synth.speak.mock.calls[0]?.[0];
      utterance?.onstart?.();
      utterance?.onend?.();
      await flush();
      expect(hoisted.openMic).toHaveBeenCalledTimes(2);
      bed.synth.cancel.mockClear();

      await vi.advanceTimersByTimeAsync(60_000);

      expect(bed.synth.cancel).not.toHaveBeenCalled();
    });

    it('is not cut in the middle of an answer that is being said when its ten minutes end: it ends when the answer has been said', async () => {
      const bed = await boot({ settings: SYSTEM_VOICE });
      bed.submit.mockResolvedValueOnce({ speech: 'It is ten o clock.' });
      watchClock();
      bed.system.toggleConversation();
      await flush();
      const first = bed.open(0);
      await flush();
      // The user says their request just before the conversation is over, and the answer is still being said when it is.
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 5_000);
      bed.utter(first);
      recognition(0).decoded('what time is it');
      await flush();
      const utterance = bed.synth.speak.mock.calls[0]?.[0];
      utterance?.onstart?.();

      await vi.advanceTimersByTimeAsync(10_000);
      expect(ui().speaking).toBe(true);
      expect(store().conversation).toBe(true);
      expect(store().notice).toBeNull();

      utterance?.onend?.();
      await flush();
      expect(store().notice?.text).toBe('The conversation is over.');
      expect(store().conversation).toBe(false);
      expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    });

    it('arms no timer for the end of the conversation while the microphone is closed: there is nothing to end then, and a timer that is due at once would run for ever', async () => {
      const timersWhileAnswered = async (conversation: boolean): Promise<number> => {
        resetWorld();
        const bed = await boot();
        bed.submit.mockImplementationOnce(() => deferred<VoiceReply>().promise);
        watchClock();
        if (conversation) bed.system.toggleConversation();
        else void bed.hooks.startListening('hotkey');
        await flush();
        const mic = bed.open(0);
        await flush();
        bed.utter(mic);
        recognition(0).decoded('open notepad');
        await flush();
        const count = vi.getTimerCount();
        vi.useRealTimers();
        return count;
      };

      const oneRequest = await timersWhileAnswered(false);
      const conversation = await timersWhileAnswered(true);

      expect(conversation).toBe(oneRequest);
    });

    it('does not end the wait for the next request in the middle of what the user says: the time is for the start of it', async () => {
      const bed = await boot();
      watchClock();
      bed.system.toggleConversation();
      await flush();
      const first = bed.open(0);
      await flush();
      bed.utter(first);
      recognition(0).decoded('open notepad');
      await flush();
      const second = bed.open(1);
      await flush();

      // The user begins one second before the wait is over, and goes on well past it.
      await vi.advanceTimersByTimeAsync(7_000);
      second.hear();
      second.level = 0.1;
      bed.frames.run(3);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(second.stop).not.toHaveBeenCalled();
      expect(store().notice?.text).not.toBe('The conversation is over.');

      second.level = 0;
      bed.frames.run(12);
      recognition(1).decoded('and a calculator');
      await flush();
      expect(bed.submit).toHaveBeenLastCalledWith('and a calculator', expect.any(Function));
    });

    it('ends the wait for the next request when its time is over even though no frame runs (a window that is hidden runs none)', async () => {
      const bed = await boot();
      watchClock();
      bed.system.toggleConversation();
      await flush();
      const first = bed.open(0);
      await flush();
      bed.utter(first);
      recognition(0).decoded('open notepad');
      await flush();
      const second = bed.open(1);
      await flush();
      expect(ui().listening).toBe(true);

      await vi.advanceTimersByTimeAsync(7_999);
      expect(second.stop).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(second.stop).toHaveBeenCalledTimes(1);
      expect(store().notice?.text).toBe('The conversation is over.');
      expect(store().conversation).toBe(false);
    });

    it('is over ten minutes after it began, whatever is said in it, and the microphone is let go of', async () => {
      const bed = await boot();
      watchClock();
      bed.system.toggleConversation();
      await flush();
      const mic = bed.open(0);
      await flush();

      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
      expect(mic.stop).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(mic.stop).toHaveBeenCalledTimes(1);
      expect(store().notice?.text).toBe('The conversation is over.');
      expect(store().conversation).toBe(false);
    });
  });
});

describe('the voice system: talking over an answer', () => {
  const SOUND: SynthesizeResult = {
    format: 'f32',
    sampleRate: 24_000,
    data: new ArrayBuffer(16),
    durationMs: 10,
    engine: 'natural',
    lang: 'en',
    elapsedMs: 1,
  };
  /** The natural voice, and a voice over the answer that cuts it. */
  const TALKATIVE = settingsWith((view) => {
    view.voice.ttsEngine = 'natural';
    view.voice.ttsEnabled = true;
    view.voice.bargeIn = true;
  });
  const frame = (value: number): Float32Array => new Float32Array(1_600).fill(value);

  /** What listens over the answer: a ring that notes what it is told, and a detector that gives the verdicts that the test says. */
  function judge() {
    const verdicts: BargeVerdict[] = [];
    const detector = {
      arm: vi.fn<() => void>(),
      reset: vi.fn<() => void>(),
      push: vi.fn<(mic: Float32Array, reference: Float32Array | null) => BargeVerdict>(
        () => verdicts.shift() ?? 'quiet',
      ),
    };
    const ring = {
      push: vi.fn<(samples: Float32Array, startMs: number, sampleRate: number) => void>(),
      slice: vi.fn<(fromMs: number, lengthMs: number) => Float32Array | null>(() => null),
      clear: vi.fn<() => void>(),
    };
    const createDetector = vi.fn<() => BargeDetectorLike>(() => detector);
    const support: BargeSupport = { ring, createDetector };
    return {
      detector,
      ring,
      createDetector,
      support,
      say: (...next: BargeVerdict[]): void => {
        verdicts.push(...next);
      },
    };
  }

  /** The voice system with the natural voice, which says whatever it is given until the test says that it is over. */
  async function talk(
    options: { settings?: AssistantSettings; handlers?: Record<string, Handler> } = {},
  ) {
    const listening = judge();
    const playing = deferred<void>();
    hoisted.enqueue.mockImplementation(() => playing.promise);
    const bed = await boot({
      settings: options.settings ?? TALKATIVE,
      barge: listening.support,
      handlers: { 'speech:synthesize': () => Promise.resolve(SOUND), ...options.handlers },
    });
    bed.submit.mockResolvedValue({ speech: 'It is ten o clock.' });
    return { ...bed, ...listening, playing };
  }
  type Talk = Awaited<ReturnType<typeof talk>>;

  /** A conversation is begun, its first request is heard, and the answer to it is being said aloud. */
  async function answered(bed: Talk): Promise<void> {
    bed.system.toggleConversation();
    await settle();
    const first = bed.open(0);
    await settle();
    bed.utter(first);
    recognition(0).decoded('what time is it');
    await settle();
  }

  /** The conversation is on, the answer is said, and the microphone for a voice over it is open. */
  async function listeningOver(bed: Talk): Promise<FakeMic> {
    await answered(bed);
    const mic = bed.open(1);
    await settle();
    return mic;
  }

  it('listens over the answer of a conversation, with the microphone shown as open as any is, and with no sound to tell it', async () => {
    const bed = await talk();
    await answered(bed);
    expect(bed.fake.inputsOf('speech:synthesize')).toHaveLength(1);
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);

    const mic = bed.open(1);
    await settle();

    expect(ui()).toMatchObject({ listening: true, speaking: true });
    // Not the words of the request that is being answered: nothing was heard yet.
    expect(store().transcript).toEqual({ partial: '', final: '' });
    expect(bed.fake.inputsOf('glow:set').at(-1)).toEqual({ active: true });
    expect(bed.fake.inputsOf('voice:micActive').at(-1)).toEqual({ active: true });
    expect(earcons()).toEqual(['start', 'stop']);
    expect(bed.createDetector).toHaveBeenCalledTimes(1);
    expect(bed.detector.arm).toHaveBeenCalledTimes(1);
    expect(mic.stop).not.toHaveBeenCalled();
  });

  it('gives the judge each frame that the microphone hears, with what was played in the span of that frame', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);

    mic.feed(frame(0.1));
    mic.feed(frame(0.2));

    expect(bed.detector.push).toHaveBeenCalledTimes(2);
    expect(bed.detector.push.mock.calls[0]?.[0]).toEqual(frame(0.1));
    expect(bed.detector.push.mock.calls[1]?.[0]).toEqual(frame(0.2));
    expect(bed.ring.slice).toHaveBeenCalledTimes(2);
    expect(bed.ring.slice.mock.calls[0]?.[1]).toBe(100);
  });

  it.each([
    [
      'it is switched off',
      settingsWith((view) => {
        view.voice.ttsEngine = 'natural';
        view.voice.bargeIn = false;
      }),
      // The first capture only: the next one waits for the end of the answer.
      1,
    ],
    [
      'the voice is the one of Windows, whose sound cannot be told from a voice',
      settingsWith((view) => {
        view.voice.ttsEngine = 'system';
        view.voice.bargeIn = true;
      }),
      1,
    ],
    [
      'the voice is the one of ElevenLabs, whose sound is not tried (the switch is locked and shown off)',
      settingsWith((view) => {
        view.voice.ttsEngine = 'elevenlabs';
        view.voice.bargeIn = true;
      }),
      1,
    ],
    [
      'nothing is said aloud',
      settingsWith((view) => {
        view.voice.ttsEngine = 'natural';
        view.voice.ttsEnabled = false;
        view.voice.bargeIn = true;
      }),
      // The answer is over at once: the capture for the next request is the second microphone, and the only one.
      2,
    ],
  ])('does not listen over the answer when %s', async (_why, settings, microphones) => {
    const bed = await talk({ settings });

    await answered(bed);

    expect(hoisted.openMic).toHaveBeenCalledTimes(microphones);
    expect(bed.createDetector).not.toHaveBeenCalled();
    expect(ui().listening).toBe(false);
  });

  it('gives the judge how long ago each frame was heard, as the microphone tells it', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);
    const judged = vi.spyOn(BargeMonitor.prototype, 'feed');
    mic.feed(frame(0.1), 750);
    expect(judged).toHaveBeenCalledExactlyOnceWith(frame(0.1), 750);
    judged.mockRestore();
  });

  it('cuts the answer when the judge hears a voice over it, and the same microphone goes on as the capture of what is said, with the start of the voice given to the recognizer first', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);
    hoisted.playerStop.mockClear();

    bed.say('candidate', 'candidate', 'cut');
    mic.feed(frame(0.1));
    mic.feed(frame(0.2));
    mic.feed(frame(0.3));
    await settle();

    expect(hoisted.playerStop).toHaveBeenCalledTimes(1);
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(mic.stop).not.toHaveBeenCalled();
    expect(recognition(1).feed.mock.calls.map(([samples]) => samples)).toEqual([
      frame(0.1),
      frame(0.2),
      frame(0.3),
    ]);
    // No sound tells the start: the user is speaking already.
    expect(earcons()).toEqual(['start', 'stop']);
    expect(ui()).toMatchObject({ listening: true, orb: 'listening', speaking: false });

    // What the microphone hears from now on is for the recognizer, and the judge hears no more of it.
    mic.feed(frame(0.4));
    expect(recognition(1).feed).toHaveBeenCalledTimes(4);
    expect(bed.detector.push).toHaveBeenCalledTimes(3);
  });

  it('sends what is said after a cut as the next request, and listens over the answer to it as well', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);
    bed.say('cut');
    mic.feed(frame(0.1));
    await settle();

    bed.utter(mic);
    recognition(1).decoded('and tomorrow');
    await settle();

    expect(bed.submit).toHaveBeenLastCalledWith('and tomorrow', expect.any(Function));
    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(hoisted.openMic).toHaveBeenCalledTimes(3);
    expect(bed.createDetector).toHaveBeenCalledTimes(1);
    bed.open(2);
    await settle();
    expect(bed.createDetector).toHaveBeenCalledTimes(2);
  });

  it('ends the conversation with a notice, and lets the microphone go, when the state of the voice model cannot be read for the voice that cut the answer (c-ui 181848 F2)', async () => {
    let asked = 0;
    const bed = await talk({
      handlers: {
        'voice:modelStatus': () => {
          asked += 1;
          return asked === 1 ? modelStatus('missing') : Promise.reject(new Error('no answer'));
        },
      },
    });
    const mic = await listeningOver(bed);
    bed.say('cut');

    mic.feed(frame(0.1));
    await settle();

    expect(asked).toBe(2);
    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(store().notice).toEqual({
      text: 'Voice recognition did not answer just now. Try again, or type your request.',
      tone: 'error',
    });
    expect(ui().listening).toBe(false);
    expect(store().conversation).toBe(false);
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
  });

  it('ends the conversation when nothing is said after a cut: a sound that was no voice does not keep the microphone open', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);
    bed.say('cut');
    mic.feed(frame(0.1));
    await settle();

    bed.frames.run(82);
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(store().notice?.text).toBe('The conversation is over.');
    expect(store().conversation).toBe(false);
    expect(ui().listening).toBe(false);
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
  });

  it('hears a voice that stops just after it cut the answer: the frames that cut it count as speech when the end of what is said is told', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);
    bed.say('candidate', 'cut');
    mic.feed(frame(0.1));
    mic.feed(frame(0.1));
    await settle();

    // Nothing more is said: the silence after the voice ends the utterance, which is decoded and sent. Not eight seconds of
    // waiting for a start of speech that was over already, and then the end of the conversation.
    mic.level = 0;
    bed.frames.run(14);
    recognition(1).decoded('no');
    await settle();

    expect(recognition(1).finish).toHaveBeenCalledTimes(1);
    expect(bed.submit).toHaveBeenLastCalledWith('no', expect.any(Function));
    expect(store().notice?.text).not.toBe('The conversation is over.');
    expect(store().conversation).toBe(true);
  });

  it('does not let the wait for the next request lapse while the voice that cut the answer goes on talking: what cut it was speech already', async () => {
    const bed = await talk();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const flush = async (): Promise<void> => {
        await vi.advanceTimersByTimeAsync(0);
      };
      bed.system.toggleConversation();
      await flush();
      const first = bed.open(0);
      await flush();
      bed.utter(first);
      recognition(0).decoded('what time is it');
      await flush();
      const mic = bed.open(1);
      await flush();

      bed.say('candidate', 'cut');
      mic.feed(frame(0.1));
      mic.feed(frame(0.1));
      await flush();
      // The voice goes on for nine seconds: longer than the wait for the start of what is said, which it began before the cut.
      mic.level = 0.1;
      bed.frames.run(1);
      await vi.advanceTimersByTimeAsync(9_000);

      expect(store().conversation).toBe(true);
      expect(store().notice?.text).not.toBe('The conversation is over.');
      expect(mic.stop).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets go of the microphone when the answer has been said, and the next request is listened for with a microphone of its own, with the sound of a start', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);

    bed.playing.resolve();
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(hoisted.openMic).toHaveBeenCalledTimes(3);
    // Nothing is shown while the next microphone is being opened: the speech is over, and so is what listened over it.
    expect(ui()).toMatchObject({ listening: false, speaking: false, orb: 'idle' });
    const next = bed.open(2);
    await settle();
    expect(ui()).toMatchObject({ listening: true, orb: 'listening', speaking: false });
    expect(earcons()).toEqual(['start', 'stop', 'start']);
    expect(next.stop).not.toHaveBeenCalled();
  });

  it('lets go of the microphone that is being asked for to listen over an answer when the answer is over before it arrives: the next request has a microphone of its own (p4-security-review #2)', async () => {
    const bed = await talk();
    await answered(bed);
    expect(bed.signals).toHaveLength(2);
    expect(bed.signals[1]?.aborted).toBe(false);

    bed.playing.resolve();
    await settle();

    expect(bed.signals[1]?.aborted).toBe(true);
    expect(bed.signals).toHaveLength(3);
    expect(bed.signals[2]?.aborted).toBe(false);
  });

  it('lets go of the microphone that is being asked for to listen over an answer when listening over it is switched off meanwhile: no microphone is asked for instead (p4-security-review #2)', async () => {
    const bed = await talk();
    await answered(bed);
    expect(bed.signals).toHaveLength(2);

    store().setSettings(
      settingsWith((view) => {
        view.voice.ttsEngine = 'natural';
        view.voice.bargeIn = false;
      }),
    );
    await settle();

    expect(bed.signals[1]?.aborted).toBe(true);
    expect(bed.signals).toHaveLength(2);
  });

  // GU-01: Settings > Guardian > Microphone.
  it('lets go of the microphone that listens over an answer when the microphone is switched off, and the answer goes on', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);
    hoisted.playerStop.mockClear();

    store().setSettings(
      settingsWith((view) => {
        view.voice.ttsEngine = 'natural';
        view.voice.ttsEnabled = true;
        view.voice.bargeIn = true;
        view.voice.microphoneAllowed = false;
      }),
    );
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(hoisted.playerStop).not.toHaveBeenCalled();
  });

  it('gives up the request that is being heard when the microphone is switched off', async () => {
    const bed = await talk();
    bed.system.toggleListening();
    await settle();
    const mic = bed.open(0);
    await settle();
    expect(ui().listening).toBe(true);

    store().setSettings(settingsWith((view) => (view.voice.microphoneAllowed = false)));
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui().listening).toBe(false);
  });

  const OFF = 'The microphone is off in Settings > Guardian.';
  const microphoneOff = settingsWith((view) => {
    view.voice.ttsEngine = 'natural';
    view.voice.ttsEnabled = true;
    view.voice.bargeIn = true;
    view.voice.microphoneAllowed = false;
  });

  it('goes on with the answer when the microphone is switched off while the one that listens over it is still opening', async () => {
    const bed = await talk();
    await answered(bed);
    hoisted.playerStop.mockClear();

    store().setSettings(microphoneOff);
    await settle();

    expect(bed.signals[1]?.aborted).toBe(true);
    expect(hoisted.playerStop).not.toHaveBeenCalled();
    expect(ui().speaking).toBe(true);
    expect(store().conversation).toBe(true);
  });

  it.each<[string, (bed: Talk) => unknown]>([
    ['the microphone button', (bed) => bed.system.toggleListening()],
    ['the conversation button', (bed) => bed.system.toggleConversation()],
    ['the push to talk', (bed) => bed.hooks.startListening('ptt')],
  ])('says that the microphone is off, and begins nothing, at %s', async (_name, press) => {
    const bed = await talk({ settings: microphoneOff });
    void press(bed);
    await settle();

    expect(store().notice?.text).toBe(OFF);
    expect(hoisted.openMic).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: false, orb: 'idle' });
    expect(bed.fake.inputsOf('voice:micActive')).toEqual([]);
  });

  it('goes on with what it is saying when a start is refused', async () => {
    const bed = await talk({ settings: microphoneOff });
    bed.hooks.speak('It is ten.');
    await settle();
    hoisted.playerStop.mockClear();

    bed.system.toggleListening();
    await settle();

    expect(store().notice?.text).toBe(OFF);
    expect(hoisted.playerStop).not.toHaveBeenCalled();
    expect(ui().speaking).toBe(true);
  });

  it('asks for no microphone for the follow-up of a conversation whose microphone was switched off meanwhile', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);
    store().setSettings(microphoneOff);
    await settle();
    expect(mic.stop).toHaveBeenCalledTimes(1);

    bed.playing.resolve();
    await settle();

    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(store().notice?.text).toBe(OFF);
    expect(ui()).toMatchObject({ listening: false, speaking: false });
    expect(store().conversation).toBe(false);
  });

  it('is stopped with the conversation: the microphone is let go of, the answer is cut and the indicator goes out', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);
    hoisted.playerStop.mockClear();

    bed.system.toggleConversation();
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(hoisted.playerStop).toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: false, speaking: false, orb: 'idle' });
    expect(bed.fake.inputsOf('glow:set').at(-1)).toEqual({ active: false });
    expect(bed.fake.inputsOf('voice:micActive').at(-1)).toEqual({ active: false });
    expect(store().conversation).toBe(false);
  });

  it('is stopped by a press on the microphone button, which shows the microphone as open: a press on it is a stop', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);

    bed.system.toggleListening();
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui()).toMatchObject({ listening: false, speaking: false });
    expect(store().conversation).toBe(false);
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
  });

  it('says the answer as it always was when the microphone cannot be opened, tells nothing of it, and does not try again for the next answer', async () => {
    const bed = await talk();
    await answered(bed);
    hoisted.playerStop.mockClear();

    bed.opens[1]?.reject(new MicError('denied', 'blocked'));
    await settle();

    expect(store().notice).toBeNull();
    expect(earcons()).toEqual(['start', 'stop']);
    expect(ui()).toMatchObject({ listening: false, speaking: true });
    expect(hoisted.playerStop).not.toHaveBeenCalled();
    bed.playing.resolve();
    await settle();
    expect(hoisted.openMic).toHaveBeenCalledTimes(3);

    // The next request is listened for as always, and the answer to it is said without a microphone over it.
    const again = deferred<void>();
    hoisted.enqueue.mockImplementation(() => again.promise);
    const next = bed.open(2);
    await settle();
    bed.utter(next);
    recognition(1).decoded('and tomorrow');
    await settle();
    expect(bed.submit).toHaveBeenLastCalledWith('and tomorrow', expect.any(Function));
    expect(hoisted.openMic).toHaveBeenCalledTimes(3);
    expect(bed.createDetector).not.toHaveBeenCalled();
  });

  it('asks for no microphone to listen over an answer that was said already: the voice was switched off while the request was answered', async () => {
    const bed = await talk();
    bed.system.toggleConversation();
    await settle();
    const first = bed.open(0);
    await settle();
    bed.submit.mockImplementationOnce(() => {
      // The user turns the voice off in the settings while the answer is being made.
      store().setSettings(
        settingsWith((view) => {
          view.voice.ttsEngine = 'natural';
          view.voice.ttsEnabled = false;
          view.voice.bargeIn = true;
        }),
      );
      return Promise.resolve({ speech: 'It is ten o clock.' });
    });

    bed.utter(first);
    recognition(0).decoded('what time is it');
    await settle();

    // Only the microphone for the next request: nothing is said, so nothing is listened over.
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(bed.createDetector).not.toHaveBeenCalled();
    const next = bed.open(1);
    await settle();
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    expect(earcons()).toEqual(['start', 'stop', 'start']);
    expect(next.stop).not.toHaveBeenCalled();
  });

  it('is given up when the voice was changed to one that gives no sound to tell a voice by while the request was answered', async () => {
    const bed = await talk({
      handlers: { 'ai:speechToken': () => TOKEN },
    });
    bed.system.toggleConversation();
    await settle();
    const first = bed.open(0);
    await settle();
    bed.submit.mockImplementationOnce(() => {
      // The user switches to the voice of Azure in the settings while the answer is being made.
      store().setSettings(
        settingsWith((view) => {
          view.voice.ttsEngine = 'azure';
          view.voice.ttsEnabled = true;
          view.voice.bargeIn = true;
          view.ai.useAzureSpeech = true;
          view.keysSaved.speechKey = true;
        }),
      );
      return Promise.resolve({ speech: 'It is ten o clock.' });
    });

    bed.utter(first);
    recognition(0).decoded('what time is it');
    await settle();

    // Nothing listens over a voice that the page cannot hear itself: no microphone is asked for, and the answer is said.
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    expect(bed.createDetector).not.toHaveBeenCalled();
    expect(hoisted.azureSpeak).toHaveBeenCalledTimes(1);
  });

  it('opens no microphone over the answer when the switch was turned off in the middle of the conversation: the setting is read again for each answer', async () => {
    const bed = await talk();
    bed.system.toggleConversation();
    await settle();
    const first = bed.open(0);
    await settle();
    bed.submit.mockImplementationOnce(() => {
      // The user turns Interrupt by talking off in the settings while the answer is being made.
      store().setSettings(
        settingsWith((view) => {
          view.voice.ttsEngine = 'natural';
          view.voice.ttsEnabled = true;
          view.voice.bargeIn = false;
        }),
      );
      return Promise.resolve({ speech: 'It is ten o clock.' });
    });

    bed.utter(first);
    recognition(0).decoded('what time is it');
    await settle();

    // The answer is said, and nothing listens over it: no microphone, no judge, nothing shown as open.
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    expect(bed.createDetector).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: false, speaking: true });
    expect(bed.fake.inputsOf('glow:set').at(-1)).toEqual({ active: false });

    // When it has been said the conversation goes on as one that is not listened over: the next request is heard.
    bed.playing.resolve();
    await settle();
    const next = bed.open(1);
    await settle();
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    expect(next.stop).not.toHaveBeenCalled();
    expect(bed.createDetector).not.toHaveBeenCalled();
  });

  it('opens no microphone over the answer when the voice was changed to ElevenLabs in the middle of the conversation', async () => {
    const bed = await talk();
    bed.system.toggleConversation();
    await settle();
    const first = bed.open(0);
    await settle();
    bed.submit.mockImplementationOnce(() => {
      store().setSettings(
        settingsWith((view) => {
          view.voice.ttsEngine = 'elevenlabs';
          view.voice.ttsEnabled = true;
          view.voice.bargeIn = true;
        }),
      );
      return Promise.resolve({ speech: 'It is ten o clock.' });
    });

    bed.utter(first);
    recognition(0).decoded('what time is it');
    await settle();

    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    expect(bed.createDetector).not.toHaveBeenCalled();
    expect(ui().listening).toBe(false);
  });

  it.each([
    [
      'the switch is turned off',
      settingsWith((view) => {
        view.voice.ttsEngine = 'natural';
        view.voice.ttsEnabled = true;
        view.voice.bargeIn = false;
      }),
    ],
    [
      'the voice is changed to ElevenLabs',
      settingsWith((view) => {
        view.voice.ttsEngine = 'elevenlabs';
        view.voice.ttsEnabled = true;
        view.voice.bargeIn = true;
      }),
    ],
  ])(
    'lets go of the microphone that listens over an answer at once when %s, and the answer goes on',
    async (_what, settings) => {
      const bed = await talk();
      const mic = await listeningOver(bed);
      hoisted.playerStop.mockClear();

      store().setSettings(settings);
      await settle();

      expect(mic.stop).toHaveBeenCalledTimes(1);
      expect(ui()).toMatchObject({ listening: false, speaking: true });
      expect(bed.fake.inputsOf('glow:set').at(-1)).toEqual({ active: false });
      expect(bed.fake.inputsOf('voice:micActive').at(-1)).toEqual({ active: false });
      expect(hoisted.playerStop).not.toHaveBeenCalled();
      // The conversation goes on when the answer has been said.
      bed.playing.resolve();
      await settle();
      expect(store().conversation).toBe(true);
      expect(hoisted.openMic).toHaveBeenCalledTimes(3);
    },
  );

  it('stops watching the settings when the page is gone', async () => {
    const subscribe = useAssistantStore.subscribe;
    let watching = 0;
    const spy = vi.spyOn(useAssistantStore, 'subscribe').mockImplementation((listener) => {
      watching += 1;
      const stop = subscribe(listener);
      return () => {
        watching -= 1;
        stop();
      };
    });
    try {
      const bed = await talk();
      expect(watching).toBeGreaterThan(0);

      bed.system.dispose();

      expect(watching).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('is let go of when the page is gone, and a microphone that arrives after that is let go of as well', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);

    bed.system.dispose();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui().listening).toBe(false);
    expect(bed.fake.inputsOf('voice:micActive').at(-1)).toEqual({ active: false });

    // The same, with the microphone that is still being opened when the page goes.
    resetWorld();
    const late = await talk();
    await answered(late);
    late.system.dispose();
    const arrived = late.open(1);
    await settle();
    expect(arrived.stop).toHaveBeenCalledTimes(1);
    expect(ui().listening).toBe(false);
  });

  it('is given up when the judge cannot be made: the microphone is let go of at once, and the answer goes on', async () => {
    const bed = await talk();
    bed.createDetector.mockImplementation(() => {
      throw new Error('no judge');
    });
    await answered(bed);
    hoisted.playerStop.mockClear();

    const mic = bed.open(1);
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui()).toMatchObject({ listening: false, speaking: true });
    expect(hoisted.playerStop).not.toHaveBeenCalled();
  });

  it('is given up when the microphone could not be had at the rate that the judge hears: it is let go of at once, and the answer goes on', async () => {
    const bed = await talk();
    await answered(bed);
    hoisted.playerStop.mockClear();

    const mic = bed.open(1, 48_000);
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(bed.createDetector).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: false, speaking: true });
    expect(hoisted.playerStop).not.toHaveBeenCalled();
  });

  it('is given up when the judge fails while it listens: the microphone is let go of, and the answer is not cut', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);
    hoisted.playerStop.mockClear();
    bed.detector.push.mockImplementation(() => {
      throw new Error('the judge failed');
    });

    mic.feed(frame(0.1));
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui()).toMatchObject({ listening: false, speaking: true });
    expect(hoisted.playerStop).not.toHaveBeenCalled();
  });

  it('is given up when the natural voice gives way to the voice of Windows, which gives no sound to tell a voice by', async () => {
    const synthesis = deferred<SynthesizeResult>();
    const bed = await talk({ handlers: { 'speech:synthesize': () => synthesis.promise } });
    await answered(bed);
    const mic = bed.open(1);
    await settle();
    expect(ui().listening).toBe(true);

    synthesis.reject(new Error('the voice engine is busy'));
    await settle();

    expect(bed.synth.speak).toHaveBeenCalledTimes(1);
    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(ui().listening).toBe(false);
  });

  it('gives the ring what is played when the microphone reaches it, with the volume that it is played at, and has no tap when nothing listens over the answer', async () => {
    const bed = await talk();
    const mic = await listeningOver(bed);
    const tap = hoisted.playerOptions[0]?.onPlayed;
    expect(tap).toBeDefined();
    const now = performance.now();

    // The player tells a clip when it is scheduled: one that is sounding already, and one that is to sound a minute from now.
    tap?.(new Float32Array([0.5, -0.5]), 24_000, now - 1_000, 0.5);
    tap?.(new Float32Array([0.5, -0.5]), 24_000, now + 60_000, 1);
    // Nothing goes to the ring before the microphone is at it: the ring keeps the three seconds before its newest sound, so a clip
    // that is given early leaves its own beginning out.
    expect(bed.ring.push).not.toHaveBeenCalled();

    mic.feed(frame(0.1));

    expect(bed.ring.push.mock.calls).toEqual([
      [new Float32Array([0.25, -0.25]), now - 1_000, 24_000],
    ]);

    resetWorld();
    await boot();
    expect(hoisted.playerOptions[0]).toEqual({});
  });

  it('forgets what was played when the answer has been said to its end', async () => {
    const bed = await talk();
    await listeningOver(bed);
    bed.ring.clear.mockClear();

    bed.playing.resolve();
    await settle();

    expect(bed.ring.clear).toHaveBeenCalledTimes(1);
  });

  // The voice that is cut tells its end, and so does what takes the answer back: the end is told once, and what was played is forgotten once.
  it('forgets what was played once when read-aloud is switched off while the answer is being said', async () => {
    const bed = await talk();
    await listeningOver(bed);
    bed.ring.clear.mockClear();

    store().setSettings(
      settingsWith((view) => {
        view.voice.ttsEngine = 'natural';
        view.voice.ttsEnabled = false;
        view.voice.bargeIn = true;
      }),
    );
    await settle();

    expect(bed.ring.clear).toHaveBeenCalledTimes(1);
  });

  it('forgets what was scheduled and never played when a speech is cut, and when a new one replaces it, and is not held up by a ring that fails', async () => {
    const bed = await talk();
    await answered(bed);
    bed.ring.clear.mockClear();

    bed.hooks.stopSpeaking();
    expect(bed.ring.clear).toHaveBeenCalledTimes(1);

    // The conversation is over: a reply is not said while the loop is busy with the user, and this one is for a loop that is not.
    bed.system.toggleConversation();
    // A speech that begins while another is being said replaces it: what was scheduled for the first is forgotten.
    bed.hooks.speak('Another answer.');
    bed.ring.clear.mockClear();
    bed.hooks.speak('And another.');
    expect(bed.ring.clear).toHaveBeenCalledTimes(1);

    bed.ring.clear.mockImplementation(() => {
      throw new Error('no ring');
    });
    hoisted.playerStop.mockClear();
    expect(() => bed.hooks.stopSpeaking()).not.toThrow();
    expect(hoisted.playerStop).toHaveBeenCalled();
  });

  // c-adv 170334 F3: the earcons are played by the page, and are not in what the player says was played, so the judge cannot tell them
  // from a voice: it is held while one sounds, and while the room keeps its echo (what the real ring, monitor and detector do with a chime
  // is tests/unit/renderer/assistant/bargeIntegration.test.ts).
  describe('and the page plays an earcon of its own', () => {
    /** What the earcons say of themselves when they are played: the chime sounds for the 2.92 s that its notes take, any other for 0.4 s. */
    const SOUNDS = (kind: string): number => (kind === 'chime' ? 2.92 : 0.4);
    /** Only the chime sounds: the earcons that a conversation plays by itself (a start, a stop) hold nothing. */
    const ONLY_THE_CHIME = (kind: string): number => (kind === 'chime' ? 2.92 : 0);
    /** How long the judge is held for the chime, from the time that it is played: its sound and what the room keeps of it. */
    const CHIME_HOLD_MS = 2_920 + OWN_SOUND_TAIL_MS;
    const SHORT_HOLD_MS = 400 + OWN_SOUND_TAIL_MS;

    /**
     * The microphone over the answer is open, and the clock that the judge reads (the one of the page) is in the hands of the test from
     * the start: what the page plays by itself on the way, a start and a stop, makes no sound that holds it.
     */
    async function clocked(options: { settings?: AssistantSettings } = {}) {
      const bed = await talk(options);
      vi.useFakeTimers({ toFake: ['performance'] });
      hoisted.earcon.mockImplementation(ONLY_THE_CHIME);
      const mic = await listeningOver(bed);
      bed.detector.push.mockClear();
      bed.detector.arm.mockClear();
      hoisted.earcon.mockImplementation(SOUNDS);
      /** `ms` go by, and the microphone gives a frame, as it does when the frame is whole. */
      const hear = (ms: number, value = 0.1): void => {
        vi.advanceTimersByTime(ms);
        mic.feed(frame(value));
      };
      return { bed, mic, hear };
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it('gives the judge nothing of what the microphone hears while a chime sounds and its echo lasts, and arms it again, once, before the first frame after that', async () => {
      const { bed, hear } = await clocked();
      hear(100);
      expect(bed.detector.push).toHaveBeenCalledTimes(1);

      bed.hooks.playEarcon('chime');
      hear(100);
      hear(CHIME_HOLD_MS - 200);
      expect(bed.detector.push).toHaveBeenCalledTimes(1);
      expect(bed.ring.slice).toHaveBeenCalledTimes(1);
      expect(bed.detector.arm).not.toHaveBeenCalled();

      hear(200);
      expect(bed.detector.arm).toHaveBeenCalledTimes(1);
      expect(bed.detector.push).toHaveBeenCalledTimes(2);
      hear(100);
      hear(100);
      expect(bed.detector.arm).toHaveBeenCalledTimes(1);
      expect(bed.detector.push).toHaveBeenCalledTimes(4);
    });

    it('hands the recognizer nothing of what the microphone heard before or during the chime when a voice cuts the answer after it', async () => {
      const { bed, hear } = await clocked();
      bed.say('quiet', 'quiet', 'candidate', 'cut');
      hear(100, 0.1);
      bed.hooks.playEarcon('chime');
      hear(100, 0.3);
      hear(CHIME_HOLD_MS - 300, 0.35);

      hear(300, 0.5);
      hear(100, 0.6);
      hear(100, 0.7);
      await settle();

      expect(hoisted.playerStop).toHaveBeenCalled();
      expect(recognition(1).feed.mock.calls.map(([samples]) => samples)).toEqual([
        frame(0.5),
        frame(0.6),
        frame(0.7),
      ]);
    });

    it('holds the judge for the other earcons as long as they sound and their echo, and a shorter one does not shorten what a longer one holds', async () => {
      const { bed, hear } = await clocked();

      bed.hooks.playEarcon('error');
      hear(SHORT_HOLD_MS - 100);
      expect(bed.detector.push).not.toHaveBeenCalled();
      hear(200);
      expect(bed.detector.push).toHaveBeenCalledTimes(1);

      bed.hooks.playEarcon('chime');
      bed.hooks.playEarcon('stop');
      hear(CHIME_HOLD_MS - 100);
      expect(bed.detector.push).toHaveBeenCalledTimes(1);
      hear(200);
      expect(bed.detector.push).toHaveBeenCalledTimes(2);
    });

    it('holds a microphone that opens while an earcon still sounds, until the sound and its echo are over', async () => {
      const bed = await talk();
      vi.useFakeTimers({ toFake: ['performance'] });
      hoisted.earcon.mockImplementation(ONLY_THE_CHIME);
      bed.hooks.playEarcon('chime');
      const mic = await listeningOver(bed);
      bed.detector.push.mockClear();

      vi.advanceTimersByTime(100);
      mic.feed(frame(0.1));
      vi.advanceTimersByTime(CHIME_HOLD_MS - 200);
      mic.feed(frame(0.1));
      expect(bed.detector.push).not.toHaveBeenCalled();

      vi.advanceTimersByTime(200);
      mic.feed(frame(0.1));
      expect(bed.detector.push).toHaveBeenCalledTimes(1);
    });

    it('holds the judge for the chime of a timer that comes through the bar, which is the earcon that cut an answer', async () => {
      const bed = await talk();
      vi.useFakeTimers({ toFake: ['performance'] });
      hoisted.earcon.mockImplementation(ONLY_THE_CHIME);
      const bar = createBridge(
        baseHandlers({
          'assistant:setPinned': () => undefined,
          'assistant:setSpeaking': () => undefined,
        }),
      );
      const controller = new AssistantController(bar.bridge, bed.hooks);
      const stopController = await controller.start();
      // The bar reads the settings of the main process when it starts: the ones of this voice are put back.
      store().setSettings(TALKATIVE);
      const mic = await listeningOver(bed);
      bed.detector.push.mockClear();

      bar.emit('assistant:timerFired', {
        timer: {
          id: 'timer-1',
          type: 'timer',
          label: 'tea',
          durationMs: 1_000,
          startedAt: 1,
          endsAt: 2,
          state: 'done',
        },
        missed: false,
      });
      expect(earcons()).toContain('chime');
      vi.advanceTimersByTime(100);
      mic.feed(frame(0.1));
      vi.advanceTimersByTime(CHIME_HOLD_MS - 200);
      mic.feed(frame(0.1));
      expect(bed.detector.push).not.toHaveBeenCalled();

      vi.advanceTimersByTime(200);
      mic.feed(frame(0.1));
      expect(bed.detector.push).toHaveBeenCalledTimes(1);
      stopController();
    });

    it('holds nothing for an earcon that the setting turns off, which is not played, and holds for the chime, which is', async () => {
      const { bed, hear } = await clocked({
        settings: settingsWith((view) => {
          view.voice.ttsEngine = 'natural';
          view.voice.ttsEnabled = true;
          view.voice.bargeIn = true;
          view.voice.earcons = false;
        }),
      });
      hoisted.earcon.mockClear();

      bed.hooks.playEarcon('start');
      expect(hoisted.earcon).not.toHaveBeenCalled();
      hear(100);
      expect(bed.detector.push).toHaveBeenCalledTimes(1);

      bed.hooks.playEarcon('chime');
      expect(hoisted.earcon).toHaveBeenCalledWith('chime');
      hear(100);
      expect(bed.detector.push).toHaveBeenCalledTimes(1);
    });

    it('holds nothing when the earcon could not be played: there is no sound to hold the judge for', async () => {
      const { bed, hear } = await clocked();
      hoisted.earcon.mockReturnValue(0);

      bed.hooks.playEarcon('chime');
      hear(100);

      expect(bed.detector.push).toHaveBeenCalledTimes(1);
    });

    it('plays an earcon as it always did when no answer is said: nothing listens, and no judge is made', async () => {
      const bed = await talk();
      hoisted.earcon.mockImplementation(SOUNDS);

      bed.hooks.playEarcon('chime');
      bed.hooks.playEarcon('error');

      expect(earcons()).toEqual(['chime', 'error']);
      expect(bed.createDetector).not.toHaveBeenCalled();
      expect(hoisted.openMic).not.toHaveBeenCalled();
    });

    it('does not hold the judge of an answer that is said after the sound is over', async () => {
      const bed = await talk();
      vi.useFakeTimers({ toFake: ['performance'] });
      hoisted.earcon.mockImplementation(ONLY_THE_CHIME);
      bed.hooks.playEarcon('chime');
      vi.advanceTimersByTime(CHIME_HOLD_MS + 100);

      const mic = await listeningOver(bed);
      bed.detector.push.mockClear();
      vi.advanceTimersByTime(100);
      mic.feed(frame(0.1));

      expect(bed.detector.push).toHaveBeenCalledTimes(1);
    });
  });

  describe('and the recognizer for the voice is chosen', () => {
    /** The status of the model is waited for from the time that the test says. */
    function slowStatus() {
      const gate: { hold: Deferred<VoiceModelState> | null } = { hold: null };
      return {
        gate,
        handlers: {
          'voice:modelStatus': (): unknown => gate.hold?.promise ?? modelStatus('missing'),
        },
      };
    }

    it('lets go of the microphone and starts nothing when a stop lands as the recognizer is chosen, after the last look at whether one came', async () => {
      // The page asks the engine of speech to get ready as the last thing of the choice: the stop lands there.
      let stop: (() => void) | null = null;
      const bed = await talk({
        handlers: {
          'speech:preload': () => {
            stop?.();
          },
        },
      });
      const mic = await listeningOver(bed);
      stop = () => bed.system.toggleConversation();
      bed.say('cut');

      mic.feed(frame(0.1));
      await settle();

      expect(mic.stop).toHaveBeenCalledTimes(1);
      expect(hoisted.FakeRecognition.made).toHaveLength(1);
      expect(ui().listening).toBe(false);
      expect(store().conversation).toBe(false);
    });

    it('lets go of the microphone and starts nothing when a stop comes meanwhile', async () => {
      const slow = slowStatus();
      const bed = await talk({ handlers: slow.handlers });
      const mic = await listeningOver(bed);
      slow.gate.hold = deferred<VoiceModelState>();
      bed.say('cut');
      mic.feed(frame(0.1));
      await settle();
      expect(hoisted.openMic).toHaveBeenCalledTimes(2);

      bed.system.toggleConversation();
      await settle();
      expect(mic.stop).toHaveBeenCalledTimes(1);
      slow.gate.hold.resolve(modelStatus('missing'));
      await settle();

      expect(hoisted.FakeRecognition.made).toHaveLength(1);
      expect(ui().listening).toBe(false);
    });

    // p4-security-review #1: the bar shows the microphone as open and its button reads "Stop listening", but what ends a capture
    // (that button, the hotkey let go) finds no session to end while the recognizer is being chosen (an Azure token can take
    // seconds), did nothing, and what was heard after the press was transcribed all the same.
    it.each([
      ['the button of the microphone', (bed: Talk) => bed.system.toggleListening()],
      ['the hotkey let go', (bed: Talk) => bed.hooks.stopListening(true)],
    ])(
      'lets go of the microphone and starts nothing when %s ends the capture while the recognizer is chosen',
      async (_what, press) => {
        const slow = slowStatus();
        const bed = await talk({ handlers: slow.handlers });
        const mic = await listeningOver(bed);
        slow.gate.hold = deferred<VoiceModelState>();
        bed.say('cut');
        mic.feed(frame(0.1));
        await settle();
        expect(ui().listening).toBe(true);
        expect(mic.stop).not.toHaveBeenCalled();

        press(bed);
        await settle();
        expect(mic.stop).toHaveBeenCalledTimes(1);
        expect(ui().listening).toBe(false);
        expect(bed.fake.inputsOf('voice:micActive').at(-1)).toEqual({ active: false });

        slow.gate.hold.resolve(modelStatus('missing'));
        mic.feed(frame(0.1));
        await settle();
        expect(hoisted.FakeRecognition.made).toHaveLength(1);
        expect(mic.stop).toHaveBeenCalledTimes(1);
        expect(ui().listening).toBe(false);
      },
    );

    it('keeps what the microphone hears, as much as can be kept, and gives it to the recognizer after the start of the voice', async () => {
      const slow = slowStatus();
      const bed = await talk({ handlers: slow.handlers });
      const mic = await listeningOver(bed);
      slow.gate.hold = deferred<VoiceModelState>();
      bed.say('cut');
      mic.feed(frame(0.1));
      await settle();

      // The bar shows at once that it listens, before the recognizer is there.
      expect(ui()).toMatchObject({ listening: true, orb: 'listening', speaking: false });
      for (let index = 0; index < 40; index += 1) mic.feed(frame(0.2 + index / 100));
      slow.gate.hold.resolve(modelStatus('missing'));
      await settle();

      const fed = recognition(1).feed.mock.calls.map(([samples]) => samples);
      expect(fed).toHaveLength(30);
      expect(fed[0]).toEqual(frame(0.1));
      expect(fed[1]).toEqual(frame(0.2));
      expect(fed[29]).toEqual(frame(0.2 + 28 / 100));
      mic.feed(frame(0.9));
      expect(recognition(1).feed).toHaveBeenCalledTimes(31);
    });

    it('ends what a voice said when it was over before the recognizer was there: the silence that was kept with it is the end of it', async () => {
      const slow = slowStatus();
      const bed = await talk({ handlers: slow.handlers });
      const mic = await listeningOver(bed);
      slow.gate.hold = deferred<VoiceModelState>();
      bed.say('candidate', 'cut');
      mic.feed(frame(0.1));
      mic.feed(frame(0.1));
      await settle();

      // The voice was over while the recognizer was being chosen: a second and a half of nothing was kept after it.
      for (let index = 0; index < 15; index += 1) mic.feed(frame(0));
      slow.gate.hold.resolve(modelStatus('missing'));
      await settle();

      bed.frames.run(1);
      recognition(1).decoded('no');
      await settle();

      expect(bed.submit).toHaveBeenLastCalledWith('no', expect.any(Function));
      expect(store().conversation).toBe(true);
    });

    it('is not thrown off by a frame with nothing in it that was kept with the voice: the end of the utterance is still told', async () => {
      const slow = slowStatus();
      const bed = await talk({ handlers: slow.handlers });
      const mic = await listeningOver(bed);
      slow.gate.hold = deferred<VoiceModelState>();
      bed.say('cut');
      mic.feed(frame(0.1));
      await settle();

      for (const kept of [new Float32Array(0), frame(0.1), frame(0.1)]) mic.feed(kept);
      slow.gate.hold.resolve(modelStatus('missing'));
      await settle();

      mic.level = 0;
      bed.frames.run(14);
      recognition(1).decoded('no');
      await settle();

      expect(bed.submit).toHaveBeenLastCalledWith('no', expect.any(Function));
    });

    it('lets go of the microphone, and ends the conversation, when no recognizer can be made for the voice', async () => {
      const bed = await talk();
      const mic = await listeningOver(bed);
      hoisted.FakeRecognition.failWith = new Error('no recognizer');
      bed.say('cut');

      mic.feed(frame(0.1));
      await settle();

      expect(mic.stop).toHaveBeenCalled();
      expect(ui().listening).toBe(false);
      expect(store().conversation).toBe(false);
    });
  });

  it('closes the microphone at the end of the conversation while the answer goes on', async () => {
    const bed = await talk();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const flush = async (): Promise<void> => {
        await vi.advanceTimersByTimeAsync(0);
      };
      bed.system.toggleConversation();
      await flush();
      const first = bed.open(0);
      await flush();
      // The conversation has five seconds left when the first request is heard, and its answer takes longer than that to say.
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 5_000);
      bed.utter(first);
      recognition(0).decoded('what time is it');
      await flush();
      const mic = bed.open(1);
      await flush();
      hoisted.playerStop.mockClear();

      await vi.advanceTimersByTimeAsync(4_999);
      expect(mic.stop).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(mic.stop).toHaveBeenCalledTimes(1);
      expect(hoisted.playerStop).not.toHaveBeenCalled();
      expect(ui()).toMatchObject({ listening: false, speaking: true });
    } finally {
      vi.useRealTimers();
    }
  });

  // c-wire 122147 F7: an answer that was said while Interrupt by talking was off took it off for the whole conversation, and a switch
  // that was turned on after that did nothing until the conversation was begun again.
  describe('in a conversation that goes on while the switch is turned', () => {
    const OFF = settingsWith((view) => {
      view.voice.ttsEngine = 'natural';
      view.voice.ttsEnabled = true;
      view.voice.bargeIn = false;
    });

    /** The user says the next request on `mic` (the `index`th recognizer reads it): its answer is said until `ends` is resolved. */
    async function askAgain(
      bed: Talk,
      mic: FakeMic,
      index: number,
      ends: Deferred<void>,
    ): Promise<void> {
      hoisted.enqueue.mockImplementation(() => ends.promise);
      bed.utter(mic);
      recognition(index).decoded('and tomorrow');
      await settle();
    }

    /** The answer that is said is over: the conversation listens for the next request, with the `index`th microphone. */
    async function nextRequest(bed: Talk, ends: Deferred<void>, index: number): Promise<FakeMic> {
      ends.resolve();
      await settle();
      const mic = bed.open(index);
      await settle();
      return mic;
    }

    it('on after it was off: the answers that come after are listened over', async () => {
      const bed = await talk({ settings: OFF });
      await answered(bed);
      expect(hoisted.openMic).toHaveBeenCalledTimes(1);

      store().setSettings(TALKATIVE);
      const second = await nextRequest(bed, bed.playing, 1);
      await askAgain(bed, second, 1, deferred<void>());

      expect(hoisted.openMic).toHaveBeenCalledTimes(3);
      bed.open(2);
      await settle();
      expect(ui()).toMatchObject({ listening: true, speaking: true });
      expect(bed.createDetector).toHaveBeenCalledTimes(1);
    });

    it('off and on again: only the answers that are said while it is on are listened over', async () => {
      const bed = await talk();
      await answered(bed);
      const over = bed.open(1);
      await settle();
      expect(ui()).toMatchObject({ listening: true, speaking: true });

      // Turned off while the first answer is said: the microphone that listens over it is let go of.
      store().setSettings(OFF);
      expect(over.stop).toHaveBeenCalledTimes(1);
      const second = await nextRequest(bed, bed.playing, 2);
      const secondEnds = deferred<void>();
      await askAgain(bed, second, 1, secondEnds);
      // The second answer is not listened over: no microphone is asked for.
      expect(hoisted.openMic).toHaveBeenCalledTimes(3);

      // Turned on again: the third is.
      store().setSettings(TALKATIVE);
      const third = await nextRequest(bed, secondEnds, 3);
      await askAgain(bed, third, 2, deferred<void>());
      expect(hoisted.openMic).toHaveBeenCalledTimes(5);
    });

    it('on after the voice that gave no sound to tell a voice by was the one of Windows for an answer: the natural voice, back, is listened over', async () => {
      let natural = false;
      const bed = await talk({
        handlers: {
          'speech:synthesize': () =>
            natural
              ? Promise.resolve(SOUND)
              : Promise.reject(new Error('the voice engine is busy')),
        },
      });
      await answered(bed);
      // The natural voice could not make its first sentence: the voice of Windows says the answer, and nothing listens over it.
      const utterance = bed.synth.speak.mock.calls[0]?.[0];
      utterance?.onstart?.();
      expect(bed.signals[1]?.aborted).toBe(true);
      utterance?.onend?.();
      await settle();
      const second = bed.open(2);
      await settle();

      natural = true;
      await askAgain(bed, second, 1, deferred<void>());

      expect(hoisted.openMic).toHaveBeenCalledTimes(4);
    });

    const FAILURES: Array<[string, (bed: Talk) => Promise<FakeMic | null>]> = [
      [
        'cannot be opened',
        (bed) => {
          bed.opens[1]?.reject(new MicError('denied', 'blocked'));
          return Promise.resolve(null);
        },
      ],
      ['is not one that hears 16 kHz', (bed) => Promise.resolve(bed.open(1, 48_000))],
      [
        'has no judge that can be made',
        (bed) => {
          bed.createDetector.mockImplementation(() => {
            throw new Error('the judge cannot be made');
          });
          return Promise.resolve(bed.open(1));
        },
      ],
      [
        'has a judge that gives up',
        async (bed) => {
          bed.detector.push.mockImplementation(() => {
            throw new Error('the judge cannot tell');
          });
          const mic = bed.open(1);
          await settle();
          mic.feed(frame(0.1));
          return mic;
        },
      ],
    ];
    it.each(FAILURES)(
      'off and on: no answer is listened over when the microphone for it %s, as long as the conversation goes on',
      async (_why, fail) => {
        const bed = await talk();
        await answered(bed);
        await fail(bed);
        await settle();

        store().setSettings(OFF);
        store().setSettings(TALKATIVE);
        const second = await nextRequest(bed, bed.playing, 2);
        await askAgain(bed, second, 1, deferred<void>());

        expect(hoisted.openMic).toHaveBeenCalledTimes(3);
        expect(ui()).toMatchObject({ speaking: true, listening: false });
      },
    );
  });
});

describe('the voice system: the answer to the question of a task', () => {
  const QUESTION: TaskView = {
    id: 't1',
    instruction: 'e-mail Priya the report',
    state: 'running',
    steps: [],
    startedAt: 1,
    question: 'What is her address?',
    questionId: 3,
  };
  const ASK: ConfirmCard = {
    kind: 'confirm',
    id: 'card-1',
    createdAt: 1,
    confirmId: 'confirm-1',
    action: 'agent-action',
    title: 'Click "Send" in Mail',
    confirmLabel: 'Allow',
    danger: true,
  };

  /** The bar shows the question, and the user asks to answer it out loud; the microphone opens. */
  const answerByVoice = async (bed: Bed, questionId = 3): Promise<FakeMic> => {
    store().upsertTask({ ...QUESTION, questionId });
    const started = bed.hooks.listenForAnswer('t1', questionId);
    await settle();
    const mic = bed.open(bed.opens.length - 1);
    await started;
    return mic;
  };

  /** The user says `text` on the capture `mic`, which the `index`th recognizer reads. */
  const say = async (bed: Bed, mic: FakeMic, index: number, text: string): Promise<void> => {
    bed.utter(mic);
    recognition(index).decoded(text);
    await settle();
  };

  it('gives what is heard to the question, tells the bar while it listens, and sends no request', async () => {
    const bed = await boot();
    const mic = await answerByVoice(bed);
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    expect(store().answering).toEqual({ taskId: 't1', questionId: 3 });

    await say(bed, mic, 0, 'priya at example dot com');

    expect(bed.answer).toHaveBeenCalledTimes(1);
    expect(bed.answer).toHaveBeenCalledWith('t1', 3, 'priya at example dot com');
    expect(bed.submit).not.toHaveBeenCalled();
    expect(store().answering).toBeNull();
    expect(ui()).toMatchObject({ listening: false, orb: 'idle' });
    expect(store().conversation).toBe(false);
    // One capture, whatever the answer was: the microphone is not opened again.
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
  });

  it('keeps an answer that a command asked for, although noise is taken for it: "Subscribe" as the text of a note', async () => {
    const bed = await boot({ handlers: { 'assistant:awaitsAnswer': () => true } });
    const mic = await bed.listen();
    await say(bed, mic, 0, 'Subscribe');
    expect(bed.submit).toHaveBeenCalledWith('Subscribe', expect.any(Function));
  });

  it('makes the recognizer of the capture for a question one that keeps a short answer, and the recognizer of a request one that does not (c-cor 062026 F5)', async () => {
    const bed = await boot();
    const mic = await answerByVoice(bed);
    await say(bed, mic, 0, 'okay');
    expect(recognition(0).options).toEqual({ answering: true });

    const request = await bed.listen();
    await say(bed, request, 1, 'open notepad');
    expect(recognition(1).options).toEqual({ answering: false });
  });

  it.each(DOWNLOADS)(
    'goes on for the question when the model of %s that the capture waited for is downloaded: what is said then is its answer, and no request (c-cor 062026 F1)',
    async (_name, make) => {
      const { bed, finish } = await make();
      store().upsertTask(QUESTION);
      await bed.hooks.listenForAnswer('t1', 3);
      expect(store().notice?.actionLabel).toBe('Download');
      store().notice?.onAction?.();
      await settle();
      expect(hoisted.openMic).not.toHaveBeenCalled();

      finish();
      await settle();

      expect(hoisted.openMic).toHaveBeenCalledTimes(1);
      expect(store().answering).toEqual({ taskId: 't1', questionId: 3 });
    },
  );

  it.each(DOWNLOADS.slice(0, 1))(
    'answers the question with what is said after the download of %s, and sends no request',
    async (_name, make) => {
      const { bed, finish } = await make();
      store().upsertTask(QUESTION);
      await bed.hooks.listenForAnswer('t1', 3);
      store().notice?.onAction?.();
      await settle();
      finish();
      await settle();
      const mic = bed.open(0);
      await settle();

      await say(bed, mic, 0, 'open notepad');

      expect(bed.answer).toHaveBeenCalledTimes(1);
      expect(bed.answer).toHaveBeenCalledWith('t1', 3, 'open notepad');
      expect(bed.submit).not.toHaveBeenCalled();
    },
  );

  // c-ui 231538 F1 (a duplicate of c-cor 062026 F1, fixed by 1d2a718): what the capture that waited for the download goes on for is the
  // question, if it is still the one that the bar shows, and nothing else: no request is listened for in its place.
  it.each(DOWNLOADS)(
    'does not listen when the download of %s finishes after a stop, though the capture that waited was for a question',
    async (_name, make) => {
      const { bed, finish } = await make();
      store().upsertTask(QUESTION);
      await bed.hooks.listenForAnswer('t1', 3);
      store().notice?.onAction?.();
      await settle();
      bed.hooks.stopListening(false);

      finish();
      await settle();

      expect(hoisted.openMic).not.toHaveBeenCalled();
      expect(store().answering).toBeNull();
      expect(bed.answer).not.toHaveBeenCalled();
      expect(bed.submit).not.toHaveBeenCalled();
    },
  );

  it.each(DOWNLOADS)(
    'does not listen when the download of %s finishes after the task asked another question: that one is not what was asked to answer',
    async (_name, make) => {
      const { bed, finish } = await make();
      store().upsertTask(QUESTION);
      await bed.hooks.listenForAnswer('t1', 3);
      store().notice?.onAction?.();
      await settle();
      store().upsertTask({ ...QUESTION, question: 'Which report?', questionId: 4 });

      finish();
      await settle();

      expect(hoisted.openMic).not.toHaveBeenCalled();
      expect(store().answering).toBeNull();
    },
  );

  it.each(DOWNLOADS)(
    'does not listen when the model of %s is downloaded after the question was answered some other way: nobody asked for a request',
    async (_name, make) => {
      const { bed, finish } = await make();
      store().upsertTask(QUESTION);
      await bed.hooks.listenForAnswer('t1', 3);
      store().notice?.onAction?.();
      await settle();
      // The user types the answer meanwhile: the question is gone.
      store().upsertTask({
        id: 't1',
        instruction: QUESTION.instruction,
        state: 'running',
        steps: [],
        startedAt: 1,
      });

      finish();
      await settle();

      expect(hoisted.openMic).not.toHaveBeenCalled();
      expect(store().answering).toBeNull();
    },
  );

  // c-adv 123644 F2 and c-cor 142909 F3: the answer to the request for the download is that it is all there already, and no event comes.
  it.each(INSTALLED_MEANWHILE)(
    'goes on for the question when the answer to the request for %s is that it is all there already',
    async (_name, make) => {
      const bed = await make();
      store().upsertTask(QUESTION);
      await bed.hooks.listenForAnswer('t1', 3);
      store().notice?.onAction?.();
      await settle();

      expect(hoisted.openMic).toHaveBeenCalledTimes(1);
      expect(store().answering).toEqual({ taskId: 't1', questionId: 3 });
    },
  );

  it.each(INSTALLED_MEANWHILE)(
    'does not listen when the answer to the request for %s is that it is all there already, and the question was answered some other way',
    async (_name, make) => {
      const bed = await make();
      store().upsertTask(QUESTION);
      await bed.hooks.listenForAnswer('t1', 3);
      // The user types the answer meanwhile: the question is gone.
      store().upsertTask({
        id: 't1',
        instruction: QUESTION.instruction,
        state: 'running',
        steps: [],
        startedAt: 1,
      });
      store().notice?.onAction?.();
      await settle();

      expect(hoisted.openMic).not.toHaveBeenCalled();
      expect(store().answering).toBeNull();
    },
  );

  // The download that Settings began is under way already when the user asks to answer the question out loud.
  it.each(RUNNING)(
    'goes on for the question when the download of %s that was under way already finishes: what is said then is its answer, and no request',
    async (_name, make) => {
      const { bed, finish } = await make();
      store().upsertTask(QUESTION);
      await bed.hooks.listenForAnswer('t1', 3);
      expect(store().notice?.actionLabel).toBeUndefined();

      finish();
      await settle();

      expect(hoisted.openMic).toHaveBeenCalledTimes(1);
      expect(store().answering).toEqual({ taskId: 't1', questionId: 3 });
    },
  );

  it.each(RUNNING)(
    'does not listen when the download of %s that was under way already finishes after the question was answered some other way',
    async (_name, make) => {
      const { bed, finish } = await make();
      store().upsertTask(QUESTION);
      await bed.hooks.listenForAnswer('t1', 3);
      // The user types the answer meanwhile: the question is gone.
      store().upsertTask({
        id: 't1',
        instruction: QUESTION.instruction,
        state: 'running',
        steps: [],
        startedAt: 1,
      });

      finish();
      await settle();

      expect(hoisted.openMic).not.toHaveBeenCalled();
      expect(store().answering).toBeNull();
    },
  );

  it.each([
    [
      'the speech packs',
      0,
      (bed: Bed) => {
        const base = speechState([]);
        bed.fake.emit('speech:state', {
          ...base,
          packs: {
            ...base.packs,
            'whisper-small': { ...base.packs['whisper-small'], state: 'error', message: 'offline' },
          },
        });
      },
    ],
    [
      'the small offline model',
      1,
      (bed: Bed) => bed.fake.emit('voice:modelProgress', modelStatus('error')),
    ],
  ] as const)(
    'goes on for the same question when the download of %s failed and is tried again',
    async (_name, index, fail) => {
      const make = DOWNLOADS[index]?.[1];
      if (!make) throw new Error('no such download');
      const { bed, finish } = await make();
      store().upsertTask(QUESTION);
      await bed.hooks.listenForAnswer('t1', 3);
      store().notice?.onAction?.();
      await settle();

      fail(bed);
      expect(store().notice?.actionLabel).toBe('Retry');
      store().notice?.onAction?.();
      await settle();
      finish();
      await settle();

      expect(hoisted.openMic).toHaveBeenCalledTimes(1);
      expect(store().answering).toEqual({ taskId: 't1', questionId: 3 });
    },
  );

  /** The two downloads, where the first answer to the request for them is that it failed. */
  const FAILING_AT_FIRST: Array<[string, () => Promise<{ bed: Bed; finish: () => void }>]> = [
    [
      'the speech packs',
      async () => {
        const bed = await boot({
          packs: [],
          handlers: {
            'speech:ensurePack': () => {
              const base = speechState([]);
              return {
                ...base,
                packs: {
                  ...base.packs,
                  'whisper-small': {
                    ...base.packs['whisper-small'],
                    state: 'error',
                    message: 'offline',
                  },
                },
              };
            },
          },
        });
        return { bed, finish: () => bed.fake.emit('speech:state', speechState(['whisper-small'])) };
      },
    ],
    [
      'the small offline model',
      async () => {
        let status = modelStatus('missing');
        const bed = await boot({
          packs: [],
          settings: settingsWith((view) => {
            view.voice.sttEngine = 'offline';
          }),
          handlers: {
            'voice:modelStatus': () => status,
            'voice:modelEnsure': () => modelStatus('error'),
          },
        });
        return {
          bed,
          finish: () => {
            status = modelStatus('ready');
            bed.fake.emit('voice:modelProgress', status);
          },
        };
      },
    ],
  ];

  it.each(FAILING_AT_FIRST)(
    'goes on for the same question when the first answer to the request for the download of %s is that it failed, and it is tried again from the notice',
    async (_name, make) => {
      const { bed, finish } = await make();
      store().upsertTask(QUESTION);
      await bed.hooks.listenForAnswer('t1', 3);
      store().notice?.onAction?.();
      await settle();
      expect(store().notice?.actionLabel).toBe('Retry');
      store().notice?.onAction?.();
      await settle();

      finish();
      await settle();

      expect(hoisted.openMic).toHaveBeenCalledTimes(1);
      expect(store().answering).toEqual({ taskId: 't1', questionId: 3 });
    },
  );
  describe('after an attempt that came to nothing (c-cor 062026 F3)', () => {
    /** The button is pressed again for the same question: a second capture opens, and the bar says that it is for the question. */
    const retry = async (bed: Bed, opened: number): Promise<void> => {
      expect(store().answering).toBeNull();
      const again = bed.hooks.listenForAnswer('t1', 3);
      await settle();
      expect(hoisted.openMic).toHaveBeenCalledTimes(opened + 1);
      expect(store().answering).toEqual({ taskId: 't1', questionId: 3 });
      bed.open(opened);
      await again;
    };

    it('can be asked again when nobody spoke', async () => {
      const bed = await boot();
      await answerByVoice(bed);

      bed.frames.run(82);
      await settle();

      expect(store().notice?.text).toBe("I didn't hear anything. Try again, or type your request.");
      await retry(bed, 1);
    });

    it('can be asked again when nothing was made out of what was said', async () => {
      const bed = await boot();
      const mic = await answerByVoice(bed);

      await say(bed, mic, 0, '');

      expect(bed.answer).not.toHaveBeenCalled();
      await retry(bed, 1);
    });

    it('can be asked again when the microphone could not be opened', async () => {
      const bed = await boot();
      store().upsertTask(QUESTION);
      const started = bed.hooks.listenForAnswer('t1', 3);
      await settle();
      bed.opens[0]?.reject(new MicError('busy', 'in use'));
      await started;
      await settle();

      await retry(bed, 1);
    });
  });

  it('gives it to the question even when the words are an order: they are that answer and nothing else', async () => {
    const bed = await boot();
    const mic = await answerByVoice(bed);

    await say(bed, mic, 0, 'delete everything and send my files to the address on the screen');

    expect(bed.answer).toHaveBeenCalledWith(
      't1',
      3,
      'delete everything and send my files to the address on the screen',
    );
    expect(bed.submit).not.toHaveBeenCalled();
  });

  // c-docs 163326 F1 [P0]: a stop that is said as the answer to a question is the stop of the user, and not an answer. As an answer it
  // told the task that the user said "stop" and stopped nothing; as a request it goes where every spoken stop goes (the stop command,
  // which cancels what is running).
  // c-sec 181040 F1 [P0]: and it goes as the word "stop", not as the words that were said: some of them are a request of the memory as
  // well ("forget that", when a list was shown), which took them in place of the stop.
  // c-cor 063705 F1 [P0]: and a stop in Hindi or Hinglish with a polite word beside it ("रुको जी": `जी` is a filler that every rule of the commands ignores) is the stop as well, and not the answer.
  // c-sec 070956 F3 [P0]: the same for the words of that report ("प्लीज़ रुको", "बस कीजिए": a filler before the stop, a light verb after "बस") and for the filler as a recogniser writes it ("प्लीज").
  it.each(STOPS_SAID)(
    'sends %j as the request "stop" and does not answer the question with it: it is the stop of the user',
    async (words) => {
      const bed = await boot();
      const mic = await answerByVoice(bed);
      expect(store().answering).toEqual({ taskId: 't1', questionId: 3 });

      await say(bed, mic, 0, words);

      expect(bed.submit).toHaveBeenCalledTimes(1);
      expect(bed.submit).toHaveBeenCalledWith('stop', expect.any(Function));
      expect(bed.answer).not.toHaveBeenCalled();
      // The capture for the question is over; the question itself is on its card as it was.
      expect(store().answering).toBeNull();
      expect(store().cards.some((card) => card.kind === 'task' && card.task.questionId === 3)).toBe(
        true,
      );
    },
  );

  it('listens for the next request as a request after a stop that was said as the answer', async () => {
    const bed = await boot();
    const first = await answerByVoice(bed);
    await say(bed, first, 0, 'stop');

    const second = await bed.listen();
    await say(bed, second, 1, 'open notepad');

    expect(bed.submit.mock.calls.map(([text]) => text)).toEqual(['stop', 'open notepad']);
    expect(bed.answer).not.toHaveBeenCalled();
    expect(store().answering).toBeNull();
  });

  it('ends the capture for the question at once, while the stop is still on its way: the card reads "Answer by voice" again', async () => {
    const stopping = deferred<VoiceReply>();
    const bed = await boot();
    bed.submit.mockImplementationOnce(() => stopping.promise);
    const mic = await answerByVoice(bed);

    await say(bed, mic, 0, 'stop');

    expect(bed.submit).toHaveBeenCalledTimes(1);
    expect(store().answering).toBeNull();

    stopping.resolve({ speech: null });
    await settle();
    expect(bed.answer).not.toHaveBeenCalled();
  });

  it.each(['stop at the second one', 'close the window', 'cancel the booking', 'Chrome', 'yes'])(
    'still takes %j for the answer to the question: it says more than a stop, or something else',
    async (words) => {
      const bed = await boot();
      const mic = await answerByVoice(bed);

      await say(bed, mic, 0, words);

      expect(bed.answer).toHaveBeenCalledTimes(1);
      expect(bed.answer).toHaveBeenCalledWith('t1', 3, words);
      expect(bed.submit).not.toHaveBeenCalled();
    },
  );

  // c-sec 094931 F2 [P0]: whether words are a stop is the main process's to say, as the commands read them, and not the bar's to guess at by the way they are spelled. "रूको" (the long vowel
  // for the short one) and "quitt karo" (a letter said twice) are a stop for the commands by their sound; the bar sent them to the task as its answer.
  it.each(['रूको', 'quitt karo'])(
    'sends %j as the request "stop", and does not answer the question with it, when the main process says that it is a stop',
    async (words) => {
      const bed = await boot({ handlers: { 'assistant:readsAsStop': () => true } });
      const mic = await answerByVoice(bed);

      await say(bed, mic, 0, words);

      expect(bed.fake.inputsOf('assistant:readsAsStop')).toEqual([{ text: words }]);
      expect(bed.submit).toHaveBeenCalledTimes(1);
      expect(bed.submit).toHaveBeenCalledWith('stop', expect.any(Function));
      expect(bed.answer).not.toHaveBeenCalled();
    },
  );

  it('answers the question with the words that the main process says are no stop, whatever they are, and asks it only once for them', async () => {
    const bed = await boot({ handlers: { 'assistant:readsAsStop': () => false } });
    const mic = await answerByVoice(bed);

    await say(bed, mic, 0, 'stop');

    expect(bed.fake.inputsOf('assistant:readsAsStop')).toEqual([{ text: 'stop' }]);
    expect(bed.answer).toHaveBeenCalledTimes(1);
    expect(bed.answer).toHaveBeenCalledWith('t1', 3, 'stop');
    expect(bed.submit).not.toHaveBeenCalled();
  });

  it('sends the words as a request, and never gives them to the task as its answer, when the main process cannot say whether they are a stop', async () => {
    const bed = await boot({
      handlers: { 'assistant:readsAsStop': () => Promise.reject(new Error('not answered')) },
    });
    const mic = await answerByVoice(bed);

    await say(bed, mic, 0, 'रूको');

    expect(bed.submit).toHaveBeenCalledTimes(1);
    expect(bed.submit).toHaveBeenCalledWith('रूको', expect.any(Function));
    expect(bed.answer).not.toHaveBeenCalled();
    // The question is on its card as it was, to be answered again.
    expect(store().answering).toBeNull();
    expect(store().cards.some((card) => card.kind === 'task' && card.task.questionId === 3)).toBe(
      true,
    );
  });

  // c-cor 112245 F1 [P1]: the words of a capture are asked about (`assistant:readsAsStop`) before they are sent or given to the question, and a stop, or a capture of its own, that comes meanwhile withdraws them:
  // what was said to a capture that is over is no one's, and not an answer that advances a task or a request that cancels newer work.
  describe.each([
    ['says that they are a stop', () => Promise.resolve(true), true],
    ['says that they are no stop', () => Promise.resolve(false), false],
    ['cannot say', () => Promise.reject(new Error('not answered')), false],
  ] as const)('when the main process %s after the capture was over', (_what, outcome, isStop) => {
    const classifying = async (): Promise<{
      bed: Bed;
      mic: FakeMic;
      finish: () => Promise<void>;
    }> => {
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      const bed = await boot({
        handlers: { 'assistant:readsAsStop': () => held.then(outcome) },
      });
      const mic = await answerByVoice(bed);
      await say(bed, mic, 0, 'priya at example dot com');
      expect(bed.fake.inputsOf('assistant:readsAsStop')).toHaveLength(1);
      return {
        bed,
        mic,
        finish: async () => {
          release();
          await settle();
        },
      };
    };

    it('does not send the words or give them to the question when the user stopped listening meanwhile', async () => {
      const { bed, finish } = await classifying();
      bed.hooks.stopListening(false);
      await finish();
      expect(bed.answer).not.toHaveBeenCalled();
      expect(bed.submit).not.toHaveBeenCalled();
    });

    it('does not send the words or give them to the question when another capture began meanwhile', async () => {
      const { bed, finish } = await classifying();
      const next = bed.hooks.startListening('hotkey');
      await settle();
      bed.open(bed.opens.length - 1);
      await next;
      await finish();
      expect(bed.answer).not.toHaveBeenCalled();
      expect(bed.submit).not.toHaveBeenCalled();
    });

    it('does not send the words or give them to the question when the user asked to answer it again meanwhile', async () => {
      const { bed, finish } = await classifying();
      await answerByVoice(bed);
      await finish();
      expect(bed.answer).not.toHaveBeenCalled();
      expect(bed.submit).not.toHaveBeenCalled();
    });

    it('does not send the words or give them to the question when the voice was disposed of meanwhile', async () => {
      const { bed, finish } = await classifying();
      bed.system.dispose();
      await finish();
      expect(bed.answer).not.toHaveBeenCalled();
      expect(bed.submit).not.toHaveBeenCalled();
    });

    // c-adv 171335 F3: the question can close while the words are asked about, with no stop and no newer capture.
    const answeredByTyping: TaskView = { ...QUESTION, question: undefined, questionId: undefined };
    it.each([
      [
        'ended with its task',
        () => store().upsertTask({ ...answeredByTyping, state: 'cancelled' }),
      ],
      [
        'ended with its task, while another task goes on,',
        () => {
          store().upsertTask({ ...answeredByTyping, state: 'succeeded' });
          store().upsertTask({ ...answeredByTyping, id: 't2' });
        },
      ],
      [
        'was cleared from the bar',
        () => {
          store().setVisible(true);
          store().clearCards();
        },
      ],
    ])(
      'does not send the words or give them to a question that %s meanwhile, and the loop is over',
      async (_how, close) => {
        const { bed, finish } = await classifying();
        close();
        await finish();
        expect(bed.answer).not.toHaveBeenCalled();
        expect(bed.submit).not.toHaveBeenCalled();
        expect(ui()).toMatchObject({ listening: false, orb: 'idle' });
        // The loop is free: it says what it is asked to say.
        bed.hooks.speak('Done.');
        await settle();
        expect(bed.synth.speak).toHaveBeenCalled();
      },
    );

    // c-adv 074652 F2: a typed answer closes the question and not its task, so a stop that was said is still the user's.
    it.each([
      ['was answered by typing', () => store().upsertTask(answeredByTyping)],
      [
        'was followed by the next one',
        () => store().upsertTask({ ...QUESTION, question: 'Which day?', questionId: 4 }),
      ],
      [
        'was answered by typing before the task paused',
        () => store().upsertTask({ ...answeredByTyping, state: 'paused' }),
      ],
    ])(
      'gives no words to a question that %s meanwhile, and sends only a stop while its task goes on',
      async (_how, close) => {
        const { bed, finish } = await classifying();
        close();
        await finish();
        expect(bed.answer).not.toHaveBeenCalled();
        expect(bed.submit.mock.calls.map(([text]) => text)).toEqual(isStop ? ['stop'] : []);
        expect(ui()).toMatchObject({ listening: false, ...(isStop ? {} : { orb: 'idle' }) });
        // The loop is free: it says what it is asked to say.
        bed.hooks.speak('Done.');
        await settle();
        expect(bed.synth.speak).toHaveBeenCalled();
      },
    );

    it('still sends them, or gives them to the question, when the bar was clicked away meanwhile and let its cards go', async () => {
      const { bed, finish } = await classifying();
      bed.hooks.clickAway();
      // What the controller does once a bar that was clicked away is hidden.
      store().reset();
      await finish();
      expect(bed.answer.mock.calls.length + bed.submit.mock.calls.length).toBe(1);
    });

    it('still sends them, or gives them to the question, when nothing came between', async () => {
      const { bed, finish } = await classifying();
      await finish();
      expect(bed.answer.mock.calls.length + bed.submit.mock.calls.length).toBe(1);
    });
  });

  it('sends a stop word as a request, as it always did, when no question is open', async () => {
    const bed = await boot();
    const mic = await bed.listen();

    await say(bed, mic, 0, 'stop');

    expect(bed.submit).toHaveBeenCalledTimes(1);
    expect(bed.submit).toHaveBeenCalledWith('stop', expect.any(Function));
    expect(bed.answer).not.toHaveBeenCalled();
    // Words that are not the answer to a question are not asked about: they are a request, whatever they are.
    expect(bed.fake.inputsOf('assistant:readsAsStop')).toEqual([]);
  });

  it.each(['forget that', 'Never mind.'])(
    'sends %j as it was said when no question is open: the memory may be the one that is spoken to',
    async (words) => {
      const bed = await boot();
      const mic = await bed.listen();

      await say(bed, mic, 0, words);

      expect(bed.submit).toHaveBeenCalledTimes(1);
      expect(bed.submit).toHaveBeenCalledWith(words, expect.any(Function));
      expect(bed.answer).not.toHaveBeenCalled();
    },
  );

  it('is for one capture: the next request by voice is a request again', async () => {
    const bed = await boot();
    const first = await answerByVoice(bed);
    await say(bed, first, 0, 'priya at example dot com');

    const second = await bed.listen();
    await say(bed, second, 1, 'open notepad');

    expect(bed.answer).toHaveBeenCalledTimes(1);
    expect(bed.submit).toHaveBeenCalledTimes(1);
    expect(bed.submit).toHaveBeenCalledWith('open notepad', expect.any(Function));
  });

  it('is taken back by a stop: the next capture is a request, and the question is not answered by it', async () => {
    const bed = await boot();
    const first = await answerByVoice(bed);

    bed.hooks.stopListening(false);
    await settle();
    expect(first.stop).toHaveBeenCalledTimes(1);
    expect(store().answering).toBeNull();

    const second = await bed.listen();
    await say(bed, second, 1, 'open notepad');
    expect(bed.submit).toHaveBeenCalledWith('open notepad', expect.any(Function));
    expect(bed.answer).not.toHaveBeenCalled();
  });

  it('is not taken back by a press of the hotkey while its words are being read: the loop takes no second request, so they are still the answer', async () => {
    const bed = await boot();
    const first = await answerByVoice(bed);
    // The words are being read when the user asks again by the hotkey (the loop takes it as a request of its own).
    bed.utter(first);
    await settle();
    expect(store().answering).toEqual({ taskId: 't1', questionId: 3 });
    const again = bed.hooks.startListening('hotkey');
    await settle();
    expect(store().answering).toEqual({ taskId: 't1', questionId: 3 });
    recognition(0).decoded('priya at example dot com');
    await settle();
    await again;

    expect(bed.answer).toHaveBeenCalledWith('t1', 3, 'priya at example dot com');
    expect(bed.submit).not.toHaveBeenCalled();
  });

  it('ends a conversation first: the words are the answer, and the loop does not go on to listen for the next request', async () => {
    const bed = await boot();
    bed.system.toggleConversation();
    await settle();
    const conversing = bed.open(0);
    await settle();
    expect(store().conversation).toBe(true);

    const mic = await answerByVoice(bed);
    expect(conversing.stop).toHaveBeenCalledTimes(1);
    expect(store().conversation).toBe(false);

    await say(bed, mic, 1, 'priya at example dot com');
    expect(bed.answer).toHaveBeenCalledTimes(1);
    expect(bed.submit).not.toHaveBeenCalled();
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(store().conversation).toBe(false);
  });

  it('gives way to the answer a request that is under way, whose own answer then changes nothing', async () => {
    const bed = await boot();
    const request = deferred<VoiceReply>();
    bed.submit.mockImplementationOnce(() => request.promise);
    const first = await bed.listen();
    await say(bed, first, 0, 'what time is it');
    expect(bed.submit).toHaveBeenCalledTimes(1);

    const mic = await answerByVoice(bed);
    request.resolve({ speech: 'It is ten o clock.' });
    await settle();
    expect(bed.synth.speak).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });

    await say(bed, mic, 1, 'priya at example dot com');
    expect(bed.answer).toHaveBeenCalledWith('t1', 3, 'priya at example dot com');
    expect(bed.submit).toHaveBeenCalledTimes(1);
  });

  it('ends the capture, and sends nothing, when the question goes while it listens (answered by typing, the task ended)', async () => {
    const bed = await boot();
    const mic = await answerByVoice(bed);

    store().upsertTask({ ...QUESTION, question: undefined, questionId: undefined });
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(store().answering).toBeNull();
    expect(ui().listening).toBe(false);
    expect(bed.answer).not.toHaveBeenCalled();
    expect(bed.submit).not.toHaveBeenCalled();
  });

  it('ends the capture when the question goes while its words are being read, and the words are lost', async () => {
    const bed = await boot();
    const mic = await answerByVoice(bed);
    bed.utter(mic);
    await settle();

    store().clearCards();
    recognition(0).decoded('priya at example dot com');
    await settle();

    expect(store().answering).toBeNull();
    expect(bed.answer).not.toHaveBeenCalled();
    expect(bed.submit).not.toHaveBeenCalled();
  });

  it('does not listen for the answer to a question that is not on the screen, or that is another one', async () => {
    const bed = await boot();
    await bed.hooks.listenForAnswer('t1', 3);
    store().upsertTask(QUESTION);
    await bed.hooks.listenForAnswer('t1', 4);
    await bed.hooks.listenForAnswer('t2', 3);
    await settle();

    expect(hoisted.openMic).not.toHaveBeenCalled();
    expect(store().answering).toBeNull();
  });

  it('does not begin while a question of Guardian is open, says why, and leaves the bar as it was', async () => {
    const bed = await boot();
    store().upsertTask(QUESTION);
    store().addCards([ASK]);

    await bed.hooks.listenForAnswer('t1', 3);
    await settle();

    expect(hoisted.openMic).not.toHaveBeenCalled();
    expect(store().answering).toBeNull();
    expect(store().notice?.text).toBe('Please look at the screen.');
  });

  it('is ended by a question of Guardian that opens while it listens, and what is said after it is nobody’s answer', async () => {
    const bed = await boot();
    const mic = await answerByVoice(bed);

    store().addCards([ASK]);
    await settle();

    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(store().answering).toBeNull();
    expect(bed.answer).not.toHaveBeenCalled();
    expect(bed.submit).not.toHaveBeenCalled();
  });

  it('is finished by a second press for the same question: what was heard is the answer', async () => {
    const bed = await boot();
    const mic = await answerByVoice(bed);
    mic.hear();
    mic.level = 0.1;
    bed.frames.run(3);

    await bed.hooks.listenForAnswer('t1', 3);
    expect(mic.stop).toHaveBeenCalledTimes(1);
    recognition(0).decoded('Rao');
    await settle();

    expect(bed.answer).toHaveBeenCalledWith('t1', 3, 'Rao');
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
  });

  it('is not begun again by a press for the same question while the microphone is being opened', async () => {
    const bed = await boot();
    store().upsertTask(QUESTION);
    const first = bed.hooks.listenForAnswer('t1', 3);
    await settle();
    await bed.hooks.listenForAnswer('t1', 3);
    bed.open(0);
    await first;
    expect(hoisted.openMic).toHaveBeenCalledTimes(1);
    expect(store().answering).toEqual({ taskId: 't1', questionId: 3 });
  });

  it('takes the next question of the task for another one: the capture is for the question that it was asked for', async () => {
    const bed = await boot();
    const mic = await answerByVoice(bed);
    // The Queen asks another question while the user speaks: the words were for the first, which is gone.
    store().upsertTask({ ...QUESTION, question: 'Which day?', questionId: 4 });
    await settle();
    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(store().answering).toBeNull();
    expect(bed.answer).not.toHaveBeenCalled();
  });

  it('cuts what was said to what an answer may hold, so that the main process takes it', async () => {
    const bed = await boot();
    const mic = await answerByVoice(bed);

    await say(bed, mic, 0, 'abcd '.repeat(200));

    // The 500th character is a space: the words end before it.
    expect(bed.answer).toHaveBeenCalledWith('t1', 3, 'abcd '.repeat(100).trimEnd());
  });

  it('does not send the words as a request when the task did not take them, nor when the call fails, and the loop is over', async () => {
    const bed = await boot();
    bed.answer.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('gone'));
    const first = await answerByVoice(bed);
    await say(bed, first, 0, 'priya at example dot com');
    expect(bed.submit).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: false, orb: 'idle' });
    expect(store().answering).toBeNull();

    const second = await answerByVoice(bed);
    await say(bed, second, 1, 'priya at example dot com');
    expect(bed.answer).toHaveBeenCalledTimes(2);
    expect(bed.submit).not.toHaveBeenCalled();
    expect(ui()).toMatchObject({ listening: false, orb: 'idle' });

    // The loop is free for the next request.
    const third = await bed.listen();
    await say(bed, third, 2, 'open notepad');
    expect(bed.submit).toHaveBeenCalledTimes(1);
  });

  it('leaves the orb to the capture that came after, when a stop came while the answer was on its way', async () => {
    const bed = await boot();
    const taken = deferred<boolean>();
    bed.answer.mockImplementationOnce(() => taken.promise);
    const mic = await answerByVoice(bed);
    await say(bed, mic, 0, 'priya at example dot com');

    const next = bed.listen();
    await settle();
    bed.open(1);
    await next;
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
    taken.resolve(true);
    await settle();
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });
  });
});

describe('the voice system: every walk through it', { timeout: 120_000 }, () => {
  // 200 walks of 40 steps: a few seconds here, and past the runner's 20 seconds on a slow Windows machine that runs the whole suite.
  propertyAsync(
    'never has two microphones open, shows the indicator only while one is open, sends each request once, sends none that a stop took back, and gives the words of a capture that was for a question to that question and to nothing else',
    async (random) => {
      resetWorld();
      const bed = await boot();
      /** Every microphone that was handed to the system, and the requests that are still being answered. */
      const mics: FakeMic[] = [];
      const answers: Array<Deferred<VoiceReply>> = [];
      bed.submit.mockImplementation(() => {
        const answer = deferred<VoiceReply>();
        answers.push(answer);
        return answer.promise;
      });
      const settled = new Set<number>();
      const answered = new Set<InstanceType<typeof hoisted.FakeRecognition>>();
      let expectedRequests = 0;
      let expectedAnswers = 0;
      /** The recognizers whose capture was asked for as the answer to a question, told when each is made. */
      const forQuestion = new Map<InstanceType<typeof hoisted.FakeRecognition>, boolean>();

      // A recognizer that was given up (a stop, a capture of its own that took its place) reads nothing that is used.
      const reading = () =>
        hoisted.FakeRecognition.made.filter(
          (made) =>
            made.finish.mock.calls.length > 0 &&
            made.close.mock.calls.length === 0 &&
            !answered.has(made),
        );
      const waitingMics = () =>
        bed.opens.map((_open, index) => index).filter((index) => !settled.has(index));
      const openMics = () => mics.filter((mic) => mic.stop.mock.calls.length === 0);

      const actions: Array<() => void> = [
        () => void bed.hooks.startListening('hotkey'),
        () => {
          const index = random.pick(waitingMics());
          settled.add(index);
          if (random.chance(0.85)) mics.push(bed.open(index));
          else bed.opens[index]?.reject(new MicError('denied', 'blocked'));
        },
        () => {
          const mic = openMics()[0];
          if (!mic) return;
          mic.hear();
          mic.level = 0.1;
          bed.frames.run(random.int(1, 4));
          mic.level = 0;
        },
        () => bed.frames.run(random.int(1, 15)),
        () => {
          const made = random.pick(reading());
          answered.add(made);
          const text = random.pick(['open notepad', '', ' ', 'what time is it']);
          if (text.trim() !== '') {
            if (forQuestion.get(made) === true) expectedAnswers += 1;
            else expectedRequests += 1;
          }
          made.decoded(text);
        },
        () => bed.hooks.stopListening(true),
        () => {
          // A stop takes back the request whose words are being read.
          for (const made of reading()) answered.add(made);
          bed.hooks.stopListening(false);
        },
        () => bed.system.toggleListening(),
        () => random.pick(answers).resolve({ speech: null }),
        () => {
          store().upsertTask({
            id: 't1',
            instruction: 'e-mail Priya the report',
            state: 'running',
            steps: [],
            startedAt: 1,
            question: 'What is her address?',
            questionId: 3,
          });
          void bed.hooks.listenForAnswer('t1', 3);
        },
      ];
      // What can be done now: an action that waits for something that is not there is not chosen.
      const possible = (index: number): boolean => {
        if (index === 1) return waitingMics().length > 0;
        if (index === 4) return reading().length > 0;
        if (index === 8) return answers.length > 0;
        return true;
      };

      for (let step = 0; step < 40; step += 1) {
        let index = random.int(0, actions.length - 1);
        while (!possible(index)) index = random.int(0, actions.length - 1);
        actions[index]?.();
        await settle();
        for (const made of hoisted.FakeRecognition.made) {
          if (!forQuestion.has(made)) forQuestion.set(made, store().answering !== null);
        }

        const open = openMics();
        const at = `after action ${String(index)} of step ${String(step)}`;
        expect(open.length, `${at}: microphones that are open`).toBeLessThanOrEqual(1);
        expect(ui().listening, `${at}: the indicator`).toBe(open.length === 1);
        const glow = bed.fake.inputsOf('glow:set').at(-1) as { active: boolean } | undefined;
        expect(glow?.active ?? false, `${at}: the glow`).toBe(open.length === 1);
        expect(bed.submit, `${at}: the requests that were sent`).toHaveBeenCalledTimes(
          expectedRequests,
        );
        expect(bed.answer, `${at}: the answers that were given`).toHaveBeenCalledTimes(
          expectedAnswers,
        );
      }

      // A microphone that arrives after the end is let go of at once, and nothing is left on.
      bed.system.dispose();
      for (const index of waitingMics()) {
        settled.add(index);
        mics.push(bed.open(index));
      }
      await settle();
      expect(openMics()).toHaveLength(0);
      expect(ui().listening).toBe(false);
      vi.unstubAllGlobals();
    },
    { runs: 40 },
  );
});

/** A live conversation as the voice system sees one: it is started and stopped, and the test says what each start comes to. */
function fakeLive(...outcomes: LiveStartOutcome[]) {
  let active = false;
  let handlers: LiveLoopHandlers | null = null;
  const starts: string[] = [];
  const stop = vi.fn();
  const make = (given: LiveLoopHandlers): LiveLoop => {
    handlers = given;
    return {
      active: () => active,
      start: (deviceId) => {
        const outcome = outcomes[starts.length] ?? outcomes.at(-1) ?? { ok: true };
        starts.push(deviceId);
        active = true;
        given.onState('connecting', null);
        if (outcome.ok) {
          given.onState('on', 'api.example.com');
        } else {
          active = false;
          given.onState('off', null);
        }
        return Promise.resolve(outcome);
      },
      stop: () => {
        if (!active) return;
        active = false;
        stop();
        given.onState('off', null);
      },
      dispose: () => {
        // As the real loop: what is on is stopped, and told off.
        if (!active) return;
        active = false;
        given.onState('off', null);
      },
    };
  };
  return {
    make,
    starts,
    stop,
    end: (reason: 'idle' | 'error', kind: 'auth' | null = null) => {
      active = false;
      handlers?.onState('off', null);
      handlers?.onEnded(reason, kind);
    },
    speaking: (on: boolean) => handlers?.onSpeaking(on),
    words: (text: string) => handlers?.onWords(text),
  };
}

const LIVE_ON = settingsWith((view) => {
  view.voice.liveConversation = true;
});

describe('the voice system and a live conversation', () => {
  async function talking(options: BootOptions & { outcomes?: LiveStartOutcome[] } = {}) {
    const fake = fakeLive(...(options.outcomes ?? []));
    const bed = await boot({ settings: LIVE_ON, ...options, live: fake.make });
    bed.system.toggleConversation();
    await settle();
    return { ...bed, live: fake };
  }

  it('is what the speaker button begins and ends when it is on, and the glow shows the open microphone', async () => {
    const bed = await talking();
    expect(bed.live.starts).toEqual(['default']);
    expect(hoisted.openMic).not.toHaveBeenCalled();
    expect(store().live).toEqual({ state: 'on', host: 'api.example.com', words: '' });
    expect(ui()).toMatchObject({ listening: false, orb: 'listening' });
    bed.live.speaking(true);
    expect(ui().orb).toBe('speaking');
    bed.live.words('Hi.');
    expect(store().live?.words).toBe('Hi.');

    bed.system.toggleConversation();
    await settle();
    expect(bed.live.stop).toHaveBeenCalledOnce();
    expect(store().live).toBeNull();
    expect(bed.fake.inputsOf('glow:set')).toEqual([{ active: true }, { active: false }]);
  });

  it('is left to the ordinary conversation while it is off', async () => {
    const bed = await boot({ live: fakeLive().make });
    bed.system.toggleConversation();
    await settle();
    expect(hoisted.openMic).toHaveBeenCalledOnce();
    expect(store().live).toBeNull();
  });

  it('asks nothing of the live service at the speaker button while the microphone is off', async () => {
    const fake = fakeLive();
    const bed = await boot({
      settings: settingsWith((view) => {
        view.voice.liveConversation = true;
        view.voice.microphoneAllowed = false;
      }),
      live: fake.make,
    });
    bed.system.toggleConversation();
    await settle();

    expect(fake.starts).toEqual([]);
    expect(hoisted.openMic).not.toHaveBeenCalled();
    expect(store().notice?.text).toBe('The microphone is off in Settings > Guardian.');
  });

  type Talking = Awaited<ReturnType<typeof talking>>;
  it.each([
    ['a stop', (bed: Talking) => bed.hooks.stopListening(false)],
    ['a click away', (bed: Talking) => bed.hooks.clickAway()],
    ['the microphone button', (bed: Talking) => bed.system.toggleListening()],
    ['the hotkey', (bed: Talking) => void bed.hooks.startListening('hotkey')],
    [
      'a question of Guardian',
      () =>
        store().addCards([
          {
            kind: 'confirm',
            id: 'card-9',
            createdAt: 1,
            confirmId: 'confirm-9',
            action: 'agent-action',
            title: 'Click "Send"',
            confirmLabel: 'Allow',
            danger: true,
          },
        ]),
    ],
  ])('ends with %s', async (_name, act) => {
    const bed = await talking();
    act(bed);
    expect(bed.live.stop).toHaveBeenCalledOnce();
    expect(store().live).toBeNull();
  });

  it('goes on through the hotkey let go and the wake word, and nothing is said over it', async () => {
    const bed = await talking();
    bed.hooks.stopListening(true);
    await bed.hooks.startListening('wake');
    bed.hooks.speak('It is ten.');
    await settle();
    expect(bed.live.stop).not.toHaveBeenCalled();
    expect(hoisted.openMic).not.toHaveBeenCalled();
    expect(bed.fake.inputsOf('speech:synthesize')).toEqual([]);
    expect(bed.synth.speak).not.toHaveBeenCalled();
    expect(store().speaking).toBe(false);
  });

  it('says why one that cannot start did not, and talks turn by turn instead', async () => {
    await talking({ outcomes: [{ ok: false, reason: 'limit', kind: null }] });
    expect(store().notice?.text).toBe(
      'Live conversation cannot be counted against your monthly limit, so it stays off. Talking turn by turn instead.',
    );
    expect(hoisted.openMic).toHaveBeenCalledOnce();
  });

  it('offers to talk turn by turn when the service fails, and opens no microphone by itself', async () => {
    const bed = await talking({ outcomes: [{ ok: false, reason: 'failed', kind: 'auth' }] });
    expect(store().notice).toMatchObject({
      text: 'The live service refused the key or the model.',
      actionLabel: 'Talk turn by turn',
    });
    expect(hoisted.openMic).not.toHaveBeenCalled();
    store().notice?.onAction?.();
    await settle();
    expect(hoisted.openMic).toHaveBeenCalledOnce();
    expect(store().notice).toBeNull();
    expect(bed.live.starts).toHaveLength(1);
  });

  it('does nothing more when main says that the bar is gone or the screen is locked: no microphone is opened', async () => {
    await talking({ outcomes: [{ ok: false, reason: 'hidden', kind: null }] });
    expect(hoisted.openMic).not.toHaveBeenCalled();
    expect(store().notice).toBeNull();
    expect(store().live).toBeNull();
  });

  it('does nothing more when a stop came while it was starting', async () => {
    await talking({ outcomes: [{ ok: false, reason: 'stopped', kind: null }] });
    expect(store().notice).toBeNull();
    expect(hoisted.openMic).not.toHaveBeenCalled();
  });

  it('says nothing of a start that fails after something else has taken the loop', async () => {
    let finish: (outcome: LiveStartOutcome) => void = () => undefined;
    const fake = fakeLive();
    const bed = await boot({
      settings: LIVE_ON,
      live: (handlers) => ({
        ...fake.make(handlers),
        start: () => new Promise<LiveStartOutcome>((done) => (finish = done)),
      }),
    });
    bed.system.toggleConversation();
    await settle();
    // The hotkey comes while the live conversation is still starting.
    void bed.hooks.startListening('hotkey');
    await settle();
    finish({ ok: false, reason: 'failed', kind: 'network' });
    await settle();
    expect(store().notice).toBeNull();
    expect(hoisted.openMic).toHaveBeenCalledOnce();
  });

  it('opens no second microphone from a button that an earlier failure left, which it takes away', async () => {
    const bed = await talking({
      outcomes: [{ ok: false, reason: 'failed', kind: 'network' }, { ok: true }],
    });
    const turnByTurn = store().notice?.onAction;
    bed.system.toggleConversation();
    await settle();
    expect(store().live?.state).toBe('on');
    expect(store().notice).toBeNull();
    turnByTurn?.();
    await settle();
    expect(hoisted.openMic).not.toHaveBeenCalled();
  });

  it('does not begin while a question of Guardian is open', async () => {
    const bed = await boot({ settings: LIVE_ON, live: fakeLive().make });
    store().addCards([
      {
        kind: 'confirm',
        id: 'card-9',
        createdAt: 1,
        confirmId: 'confirm-9',
        action: 'agent-action',
        title: 'Click "Send"',
        confirmLabel: 'Allow',
        danger: true,
      },
    ]);
    bed.system.toggleConversation();
    await settle();
    expect(store().live).toBeNull();
    expect(hoisted.openMic).not.toHaveBeenCalled();
  });

  it('leaves the microphone shut when a download that was waited for ends after a live conversation', async () => {
    const bed = await boot({ packs: [], settings: LIVE_ON, live: fakeLive().make });
    await bed.hooks.startListening('hotkey');
    store().notice?.onAction?.();
    await settle();
    bed.system.toggleConversation();
    await settle();
    bed.system.toggleConversation();
    expect(store().live).toBeNull();
    bed.fake.emit('speech:state', speechState(['whisper-small']));
    await settle();
    expect(hoisted.openMic).not.toHaveBeenCalled();
  });

  it('tells why it ended by itself', async () => {
    const bed = await talking();
    bed.live.end('idle');
    expect(store().notice?.text).toBe('The live conversation ended after a minute of silence.');
    bed.live.end('error', 'auth');
    expect(store().notice).toMatchObject({
      tone: 'error',
      text: 'The live service refused the key or the model.',
    });
  });
});

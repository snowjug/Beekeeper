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
import { useAssistantStore, type AssistantSettings } from '@renderer/assistant/store';
import type { AzureSpeakOptions } from '@renderer/assistant/voice/azure';
import { createVoiceSystem, type VoiceSystem } from '@renderer/assistant/voice/system';
import { MIC_ERROR_HELP, MicError, type MicSession } from '@renderer/lib/voice/mic';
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
    openMic: vi.fn<(deviceId: string) => Promise<MicSession>>(),
    earcon: vi.fn<(kind: string) => void>(),
    earconsDispose: vi.fn<() => void>(),
    enqueue: vi.fn<() => Promise<void>>(),
    playerStop: vi.fn<() => void>(),
    playerDispose: vi.fn<() => Promise<void>>(),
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

interface BootOptions {
  settings?: AssistantSettings;
  /** Speech packs that are downloaded: Whisper and the natural voice unless said otherwise. */
  packs?: readonly SpeechPackId[];
  /** Windows voices that are installed when the page starts. */
  voices?: SpeechSynthesisVoice[];
  handlers?: Record<string, Handler>;
}

/** The voice system on a fake bridge, a fake microphone that opens when the test says so, and frames that run when it says so. */
async function boot(options: BootOptions = {}) {
  const frames = installFrames();
  const synth = installSpeechSynthesis(options.voices ?? [ZIRA]);
  const opens: Array<Deferred<MicSession>> = [];
  hoisted.openMic.mockImplementation(() => {
    const gate = deferred<MicSession>();
    opens.push(gate);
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
    ...options.handlers,
  });
  store().setSettings(options.settings ?? VIEW);
  const submit = vi.fn<(text: string, superseded: () => boolean) => Promise<VoiceReply>>(() =>
    Promise.resolve({ speech: null }),
  );
  const answer = vi.fn<(taskId: string, questionId: number, text: string) => Promise<boolean>>(() =>
    Promise.resolve(true),
  );
  const system = createVoiceSystem({ bridge: fake.bridge, submit, answer });
  systems.push(system);
  await settle();

  /** Lets the microphone that the `index`th `openMic` asked for open. */
  const open = (index = 0): FakeMic => {
    const gate = opens[index];
    if (!gate) throw new Error(`openMic was not asked ${index + 1} times`);
    const mic = fakeMic();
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
    expect(hoisted.openMic).toHaveBeenCalledWith('default');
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

      expect(bed.answer).toHaveBeenCalledWith('t1', 3, 'open notepad');
      expect(bed.submit).not.toHaveBeenCalled();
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

describe('the voice system: every walk through it', () => {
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

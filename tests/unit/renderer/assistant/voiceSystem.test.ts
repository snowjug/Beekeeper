import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  SpeechTokenResult,
  SpeechState,
  SynthesizeResult,
  VoiceModelState,
} from '@shared/ipc/types';
import type { SettingsView } from '@shared/settings';
import type { SpeechPackId } from '@shared/speech/packs';
import { useAssistantStore } from '@renderer/assistant/store';
import type { AzureSpeakOptions } from '@renderer/assistant/voice/azure';
import { createVoiceSystem, type VoiceSystem } from '@renderer/assistant/voice/system';
import { MIC_ERROR_HELP, MicError, type MicSession } from '@renderer/lib/voice/mic';
import { propertyAsync } from '../../support/property';
import { createBridge, VIEW, type Handler } from './support';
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
  view.secrets.speechKey = 'ab****';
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
  settings?: SettingsView;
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
  const submit = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  const system = createVoiceSystem({ bridge: fake.bridge, submit });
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
  return { system, hooks: system.hooks, fake, submit, frames, synth, opens, open, listen, utter };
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
    expect(bed.submit).toHaveBeenCalledWith('open notepad');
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
    const answer = deferred();
    bed.submit.mockImplementationOnce(() => answer.promise);
    const first = await bed.listen();
    bed.utter(first);
    recognition().decoded('what time is it');
    await settle();
    expect(bed.submit).toHaveBeenCalledTimes(1);

    const second = await bed.listen();
    expect(hoisted.openMic).toHaveBeenCalledTimes(2);
    expect(ui()).toMatchObject({ listening: true, orb: 'listening' });

    answer.resolve();
    await settle();
    expect(ui().listening).toBe(true);
    expect(second.stop).not.toHaveBeenCalled();

    bed.utter(second);
    recognition(1).decoded('and tomorrow');
    await settle();
    expect(bed.submit).toHaveBeenCalledTimes(2);
    expect(bed.submit).toHaveBeenLastCalledWith('and tomorrow');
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
    expect(bed.submit).toHaveBeenCalledWith('open notepad');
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
    expect(bed.submit).toHaveBeenCalledWith('what time is it');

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
    expect(bed.submit).toHaveBeenCalledWith('what time is it');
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

describe('the voice system: every walk through it', () => {
  propertyAsync(
    'never has two microphones open, shows the indicator only while one is open, sends each request once, and sends none that a stop took back',
    async (random) => {
      resetWorld();
      const bed = await boot();
      /** Every microphone that was handed to the system, and the requests that are still being answered. */
      const mics: FakeMic[] = [];
      const answers: Array<Deferred<void>> = [];
      bed.submit.mockImplementation(() => {
        const answer = deferred();
        answers.push(answer);
        return answer.promise;
      });
      const settled = new Set<number>();
      const answered = new Set<InstanceType<typeof hoisted.FakeRecognition>>();
      let expectedRequests = 0;

      const reading = () =>
        hoisted.FakeRecognition.made.filter(
          (made) => made.finish.mock.calls.length > 0 && !answered.has(made),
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
          if (text.trim() !== '') expectedRequests += 1;
          made.decoded(text);
        },
        () => bed.hooks.stopListening(true),
        () => {
          // A stop takes back the request whose words are being read.
          for (const made of reading()) answered.add(made);
          bed.hooks.stopListening(false);
        },
        () => bed.system.toggleListening(),
        () => random.pick(answers).resolve(),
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

        const open = openMics();
        const at = `after action ${String(index)} of step ${String(step)}`;
        expect(open.length, `${at}: microphones that are open`).toBeLessThanOrEqual(1);
        expect(ui().listening, `${at}: the indicator`).toBe(open.length === 1);
        const glow = bed.fake.inputsOf('glow:set').at(-1) as { active: boolean } | undefined;
        expect(glow?.active ?? false, `${at}: the glow`).toBe(open.length === 1);
        expect(bed.submit, `${at}: the requests that were sent`).toHaveBeenCalledTimes(
          expectedRequests,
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

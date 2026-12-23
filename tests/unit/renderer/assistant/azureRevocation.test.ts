import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpeechTokenResult } from '@shared/ipc/types';
import { silentLogger } from '@shared/logger';
import { SettingsSchema } from '@shared/settings';
import { useAssistantStore, type AssistantSettings } from '@renderer/assistant/store';
import { createVoiceSystem, type VoiceSystem } from '@renderer/assistant/voice/system';
import { createBridge } from './support';
import {
  ZIRA,
  deferred,
  installSpeechSynthesis,
  settingsWith,
  settle,
  speechState,
  type FakeSpeechSynthesis,
} from './voiceSupport';

const hoisted = vi.hoisted(() => ({
  azureSpeak: vi.fn<(...input: unknown[]) => void>(),
  azureCancel: vi.fn<() => void>(),
}));

vi.mock('@renderer/assistant/voice/azure', () => ({
  AzureRecognitionSession: class {},
  AzureSpeaker: class {
    speak = hoisted.azureSpeak;
    cancel = hoisted.azureCancel;
  },
  loadSpeechSdk: () => Promise.resolve({}),
}));

/** The token broker of the main process, as far as the page needs it. */
interface TokenBroker {
  speechToken(): Promise<SpeechTokenResult | null>;
}

/**
 * The real token broker of the main process (`AiService`), loaded by a name that is not a literal: the tests of the page are compiled without
 * the types of Node, which the rest of what that module names needs, and what it needs to run is little.
 */
const MAIN_AI_SERVICE = '@main/ai/aiService';
async function realBroker(deps: unknown): Promise<TokenBroker> {
  const loaded = (await import(/* @vite-ignore */ MAIN_AI_SERVICE)) as {
    AiService: new (deps: unknown) => TokenBroker;
  };
  return new loaded.AiService(deps);
}

const REPLY = 'This reply must not be uploaded after permission is revoked.';

/** The settings of the page while Azure Speech is wanted: its switch is on, its key is saved, and its voice is the one that is chosen. */
const WANTED = settingsWith((view) => {
  view.ai.useAzureSpeech = true;
  view.keysSaved.speechKey = true;
  view.voice.ttsEngine = 'azure';
});

const systems: VoiceSystem[] = [];
let synth: FakeSpeechSynthesis;

beforeEach(() => {
  hoisted.azureSpeak.mockReset();
  hoisted.azureCancel.mockReset();
  useAssistantStore.getState().reset();
  // The system voice has a voice to speak with: a reply that is handed to it is then heard in `synth.speak`.
  synth = installSpeechSynthesis([ZIRA]);
});

afterEach(() => {
  for (const system of systems.splice(0)) system.dispose();
  vi.unstubAllGlobals();
});

/**
 * A reply is being said with the voice of Azure, and the request for its token is on its way to Azure: the real broker of the main process
 * (with the settings and the key that the user changes in the middle of it), the real voice system, and a spied `AzureSpeaker`. `handed` is
 * what the broker handed over to the page, in order.
 */
async function replyWaitingForItsToken() {
  const response = deferred<Response>();
  const settings = SettingsSchema.parse({
    ai: { useAzureSpeech: true, speechRegion: 'westeurope' },
  });
  const key: { saved: string | null } = { saved: 'test-key' };
  const fetch = vi.fn<typeof globalThis.fetch>(() => response.promise);
  const ai = await realBroker({
    client: { test: () => Promise.resolve({ ok: false, message: 'unused' }) },
    chat: {
      isAvailable: () => false,
      first: () => null,
      firstModel: () => '',
      async *run() {},
      test: () => Promise.resolve({ ok: false, message: 'unused' }),
    },
    fetch,
    settings: () => settings,
    keys: { get: () => key.saved },
    env: {},
    logger: silentLogger,
  });
  const handed: Array<SpeechTokenResult | null> = [];
  const fake = createBridge({
    'speech:status': () => speechState([]),
    'ai:speechToken': async () => {
      const token = await ai.speechToken();
      handed.push(token);
      return token;
    },
  });
  useAssistantStore.getState().setSettings(WANTED);
  const system = createVoiceSystem({
    bridge: fake.bridge,
    submit: () => Promise.resolve({ speech: null }),
    answer: () => Promise.resolve(false),
  });
  systems.push(system);

  system.hooks.speak(REPLY);
  await settle();
  expect(fake.inputsOf('ai:speechToken')).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(1);

  return {
    handed,
    /** The user changes the settings of the main process and of the page, as Settings does. */
    change(main: (current: typeof settings, saved: typeof key) => void, page: AssistantSettings) {
      main(settings, key);
      useAssistantStore.getState().setSettings(page);
    },
    /** Azure answers the request for the token. */
    async answer() {
      response.resolve(new Response('test-token'));
      await settle();
    },
  };
}

describe('Azure Speech that is taken back while the reply waits for its token, with the real broker of the token and the real voice system (c-adv 213635 F1)', () => {
  it('does not upload reply text after Azure Speech is disabled during token preparation, and says nothing: no other voice takes the reply over', async () => {
    const waiting = await replyWaitingForItsToken();

    waiting.change(
      (settings) => {
        settings.ai.useAzureSpeech = false;
      },
      settingsWith((view) => {
        view.ai.useAzureSpeech = false;
        view.keysSaved.speechKey = true;
        view.voice.ttsEngine = 'azure';
      }),
    );
    await waiting.answer();

    expect(hoisted.azureSpeak).not.toHaveBeenCalled();
    expect(synth.speak).not.toHaveBeenCalled();
    // The broker did not hand the token over either: what is handed over is what is allowed when it is handed over.
    expect(waiting.handed).toEqual([null]);
  });

  it('does not upload reply text after the key of Azure Speech is deleted', async () => {
    const waiting = await replyWaitingForItsToken();

    waiting.change(
      (_settings, key) => {
        key.saved = null;
      },
      settingsWith((view) => {
        view.ai.useAzureSpeech = true;
        view.keysSaved.speechKey = false;
        view.voice.ttsEngine = 'azure';
      }),
    );
    await waiting.answer();

    expect(hoisted.azureSpeak).not.toHaveBeenCalled();
    expect(synth.speak).not.toHaveBeenCalled();
    expect(waiting.handed).toEqual([null]);
  });

  it('does not upload reply text after the voice is changed to the system voice, which the broker cannot know: the page withdraws the reply', async () => {
    const waiting = await replyWaitingForItsToken();

    waiting.change(
      () => undefined,
      settingsWith((view) => {
        view.ai.useAzureSpeech = true;
        view.keysSaved.speechKey = true;
        view.voice.ttsEngine = 'system';
      }),
    );
    await waiting.answer();

    expect(hoisted.azureSpeak).not.toHaveBeenCalled();
    expect(synth.speak).not.toHaveBeenCalled();
    expect(waiting.handed).toEqual([expect.objectContaining({ token: 'test-token' })]);
  });

  it('does not upload reply text when the switch is turned off and on again before the token arrives: the reply that was asked for before is withdrawn for good, though the broker hands the token over, as the switch is on', async () => {
    const waiting = await replyWaitingForItsToken();

    waiting.change(
      (settings) => {
        settings.ai.useAzureSpeech = false;
      },
      settingsWith((view) => {
        view.ai.useAzureSpeech = false;
        view.keysSaved.speechKey = true;
        view.voice.ttsEngine = 'azure';
      }),
    );
    waiting.change((settings) => {
      settings.ai.useAzureSpeech = true;
    }, WANTED);
    await waiting.answer();

    expect(waiting.handed).toEqual([expect.objectContaining({ token: 'test-token' })]);
    expect(hoisted.azureSpeak).not.toHaveBeenCalled();
    expect(synth.speak).not.toHaveBeenCalled();
  });

  it('uploads the reply when nothing was taken back: the control that the setup sends it', async () => {
    const waiting = await replyWaitingForItsToken();

    await waiting.answer();

    expect(hoisted.azureSpeak).toHaveBeenCalledTimes(1);
    expect(hoisted.azureSpeak.mock.calls[0]?.[2]).toBe(REPLY);
    expect(waiting.handed).toEqual([expect.objectContaining({ token: 'test-token' })]);
  });
});

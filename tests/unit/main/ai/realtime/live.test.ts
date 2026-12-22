/**
 * The live conversation in main (LV-02): the real adapter and session on a fake socket, with the settings, the keys and
 * the window that the test gives. Nothing here has met a real service.
 */
import { describe, expect, it } from 'vitest';
import { createLiveService, liveConsentMoved } from '@main/ai/realtime/live';
import { IDLE_TIMEOUT_MS } from '@main/ai/realtime/types';
import { LlmProviderSchema } from '@shared/ai/settings';
import type { LiveEvent } from '@shared/ai/live';
import { DEFAULT_SETTINGS, type Settings } from '@shared/settings';
import type { SecretName } from '@main/services/secureKeys';
import { created, delta, done, FakeSocket, item, problem, silence } from './socketSupport';
import { FakeClock, LEAK, settle } from './support';

const cloud = LlmProviderSchema.parse({
  id: 'openai',
  label: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  model: 'chat-model',
});
const onThisPc = LlmProviderSchema.parse({
  id: 'local',
  label: 'This PC',
  baseUrl: 'http://127.0.0.1:8080/v1',
  model: 'chat-model',
});

type Voice = Partial<Settings['voice']>;
type Ai = Partial<Settings['ai']>;

function make(voice: Voice = {}, ai: Ai = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    voice: {
      ...DEFAULT_SETTINGS.voice,
      liveConversation: true,
      liveService: 'openai',
      liveModel: 'gpt-realtime',
      ...voice,
    },
    ai: { ...DEFAULT_SETTINGS.ai, llmProviders: [cloud, onThisPc], ...ai },
  };
}

function world(initial: Settings = make()) {
  let settings = initial;
  let present = true;
  const sockets: Array<{ url: string; headers: Record<string, string>; socket: FakeSocket }> = [];
  const clock = new FakeClock();
  const sent: LiveEvent[] = [];
  const log: unknown[][] = [];
  const record = (...args: unknown[]): void => {
    log.push(args);
  };
  const keys: Partial<Record<SecretName, string>> = { 'llm:openai': 'sk-1' };
  const live = createLiveService({
    settings: () => settings,
    keys: { get: (name) => keys[name] ?? null },
    env: {},
    connect: (url, headers) => {
      const socket = new FakeSocket();
      sockets.push({ url, headers: { ...headers }, socket });
      return socket;
    },
    clock,
    logger: { debug: record, info: record, warn: record, error: record },
    send: (event) => sent.push(event),
    present: () => present,
  });
  return {
    live,
    clock,
    sent,
    log,
    sockets,
    socket: (index = -1): FakeSocket => {
      const found = sockets.at(index);
      if (found === undefined) throw new Error('nothing connected');
      return found.socket;
    },
    change: (next: Settings) => (settings = next),
    hide: () => (present = false),
  };
}

async function started(initial?: Settings) {
  const w = world(initial);
  const pending = w.live.start();
  w.socket().accept();
  const result = await pending;
  if (!result.ok) throw new Error(`did not start: ${result.reason}`);
  w.socket().sent.length = 0;
  return { ...w, session: result.session };
}

const ofType = <T extends LiveEvent['type']>(sent: LiveEvent[], type: T) =>
  sent.filter((event): event is Extract<LiveEvent, { type: T }> => event.type === type);

describe('whether a live conversation can start', () => {
  it('is off until the user turns it on, and says already what it would take', () => {
    expect(world(make({ liveConversation: false })).live.status()).toEqual({
      available: false,
      reason: 'off',
      host: 'api.openai.com',
    });
    expect(world(make({ liveConversation: false, liveModel: '' })).live.status()).toEqual({
      available: false,
      reason: 'no-model',
      host: null,
    });
    expect(DEFAULT_SETTINGS.voice.liveConversation).toBe(false);
  });

  it.each([
    ['ready, with the host that the sound goes to', make(), true, null, 'api.openai.com'],
    ['not without a model', make({ liveModel: '' }), false, 'no-model', null],
    [
      'not for a service that is not there',
      make({ liveService: 'gone' }),
      false,
      'no-service',
      null,
    ],
    [
      'not for the cloud while questions stay on this PC',
      make({}, { localOnly: true }),
      false,
      'local-only',
      'api.openai.com',
    ],
    [
      'not for the cloud while a monthly limit is set',
      make({}, { monthlyLimitUsd: 0 }),
      false,
      'limit',
      'api.openai.com',
    ],
    [
      'for a service on this PC with both',
      make({ liveService: 'local' }, { localOnly: true, monthlyLimitUsd: 5 }),
      true,
      null,
      '127.0.0.1:8080',
    ],
    [
      'not for a service on this PC while the microphone is off',
      make({ liveService: 'local', microphoneAllowed: false }),
      false,
      'mic-off',
      '127.0.0.1:8080',
    ],
  ])('is %s', (_name, settings, available, reason, host) => {
    expect(world(settings).live.status()).toEqual({ available, reason, host });
  });

  it('does not start while the bar is not there, or when it cannot, and connects nothing', async () => {
    const w = world();
    w.hide();
    expect(await w.live.start()).toEqual({ ok: false, reason: 'hidden', kind: null });
    const off = world(make({ liveConversation: false }));
    expect(await off.live.start()).toEqual({ ok: false, reason: 'off', kind: null });
    const muted = world(make({ microphoneAllowed: false }));
    expect(await muted.live.start()).toEqual({ ok: false, reason: 'mic-off', kind: null });
    expect([...w.sockets, ...off.sockets, ...muted.sockets]).toEqual([]);
  });
});

describe('a live conversation', () => {
  it('connects to the service of the settings with its key, and names itself', async () => {
    const w = world();
    const pending = w.live.start();
    expect(w.sockets.map(({ url, headers }) => ({ url, headers }))).toEqual([
      {
        url: 'wss://api.openai.com/v1/realtime?model=gpt-realtime',
        headers: { Authorization: 'Bearer sk-1' },
      },
    ]);
    w.socket().accept();
    expect(await pending).toEqual({ ok: true, session: 1, host: 'api.openai.com' });

    const again = w.live.start();
    expect(w.sent).toEqual([{ session: 1, type: 'ended', reason: 'switched-off' }]);
    w.socket().accept();
    expect(await again).toMatchObject({ ok: true, session: 2 });
    expect(w.socket(0).closed).toBe(1);
  });

  it('tells the window what is said, played and cut, and each names the conversation', async () => {
    const w = await started();
    w.socket().server(created('resp_1'));
    w.socket().server(item('resp_1', 'msg_1'));
    w.socket().server(delta('resp_1', 'msg_1', silence(100)));
    w.socket().server({
      type: 'response.output_audio_transcript.done',
      response_id: 'resp_1',
      transcript: 'Hello.',
    });
    w.socket().server({ type: 'input_audio_buffer.speech_started' });
    w.socket().server(done('resp_1', 'cancelled'));
    expect(w.sent.map((event) => event.type)).toEqual(['turn', 'audio', 'words', 'mute']);
    expect(w.sent.every((event) => event.session === w.session)).toBe(true);
    expect(ofType(w.sent, 'audio')[0]?.samples).toHaveLength(2_400);
    expect(ofType(w.sent, 'words')[0]?.text).toBe('Hello.');
    expect(ofType(w.sent, 'mute')[0]?.responseId).toBe('resp_1');
  });

  it('gives the microphone to the service, only for its own conversation', async () => {
    const w = await started();
    w.live.audio(w.session + 1, silence(100));
    w.live.audio(w.session, new Int16Array(24_001));
    w.live.audio(w.session, silence(100));
    expect(w.socket().types()).toEqual(['input_audio_buffer.append']);
  });

  it('tells a fatal error and ends, with nothing of what the service said', async () => {
    const w = await started();
    w.socket().server(problem({ code: 'invalid_api_key', message: LEAK }));
    expect(w.sent).toEqual([
      { session: 1, type: 'error', kind: 'auth' },
      { session: 1, type: 'ended', reason: 'error' },
    ]);
    expect(w.socket().closed).toBe(1);
    expect(JSON.stringify([w.log, w.sent])).not.toContain(LEAK);
  });

  it('ends when the service goes, and does not connect again by itself', async () => {
    const w = await started();
    w.socket().drop();
    expect(w.sent).toEqual([{ session: 1, type: 'ended', reason: 'provider-closed' }]);
    w.live.audio(w.session, silence(100));
    w.clock.advance(IDLE_TIMEOUT_MS);
    expect(w.sockets).toHaveLength(1);
  });

  it('says why it could not start, and keeps nothing of it', async () => {
    const w = world();
    const pending = w.live.start();
    w.socket().server({ type: 'session.created', session: {} });
    w.socket().server(problem({ code: 'invalid_api_key' }));
    expect(await pending).toEqual({ ok: false, reason: 'failed', kind: 'auth' });
    expect(w.sent).toEqual([]);
    expect(w.live.end('hidden')).toBe(false);
  });
});

describe('who keeps a live conversation going', () => {
  it('is not the service: whatever it says, the idle time runs on', async () => {
    const w = await started();
    for (let n = 1; n <= 5; n += 1) {
      w.clock.advance(IDLE_TIMEOUT_MS / 5);
      w.socket().server(created(`resp_${n}`));
      w.socket().server(delta(`resp_${n}`, `msg_${n}`, silence(100)));
      w.socket().server(done(`resp_${n}`));
    }
    expect(ofType(w.sent, 'ended')).toEqual([{ session: 1, type: 'ended', reason: 'idle' }]);
  });

  it('is the user heard, when the answer to them began in place of one that was cut', async () => {
    const w = await started();
    w.clock.advance(IDLE_TIMEOUT_MS - 10_000);
    w.live.speech(w.session);
    // The service took a pause for the end: its first answer is cut as the user goes on, and another one begins.
    w.socket().server(created('resp_1'));
    w.socket().server(done('resp_1', 'cancelled'));
    w.clock.advance(5_000);
    w.socket().server(created('resp_2'));
    w.socket().server(delta('resp_2', 'msg_2', silence(1_000)));
    w.clock.advance(IDLE_TIMEOUT_MS - 6_000);
    w.live.played(w.session, 'resp_2', 500);
    w.clock.advance(IDLE_TIMEOUT_MS - 1_000);
    expect(ofType(w.sent, 'ended')).toEqual([]);
  });

  it('is the user heard by the bar, and the answer to it while it plays', async () => {
    const w = await started();
    w.clock.advance(IDLE_TIMEOUT_MS - 1_000);
    w.live.speech(w.session);
    w.socket().server(created('resp_1'));
    w.socket().server(delta('resp_1', 'msg_1', silence(1_000)));
    w.clock.advance(IDLE_TIMEOUT_MS - 1_000);
    w.live.played(w.session, 'resp_1', 500);
    w.clock.advance(IDLE_TIMEOUT_MS - 1_000);
    expect(ofType(w.sent, 'ended')).toEqual([]);
    // An answer that the user did not ask for keeps nothing.
    w.socket().server(done('resp_1'));
    w.socket().server(created('resp_2'));
    w.socket().server(delta('resp_2', 'msg_2', silence(1_000)));
    w.live.played(w.session, 'resp_2', 500);
    w.live.speech(w.session + 1);
    w.clock.advance(1_000);
    expect(ofType(w.sent, 'ended')).toEqual([{ session: 1, type: 'ended', reason: 'idle' }]);
  });
});

describe('what ends a live conversation', () => {
  it('the user, naming it or not; another name does nothing', async () => {
    const w = await started();
    w.live.stop(w.session + 1);
    expect(w.sent).toEqual([]);
    w.live.stop(w.session);
    expect(w.sent).toEqual([{ session: 1, type: 'ended', reason: 'ended' }]);
    expect(w.socket().closed).toBe(1);
    w.live.stop(null);
    expect(w.sent).toHaveLength(1);
    expect(w.live.end('hidden')).toBe(false);
  });

  it('says that it ended something when there was something', async () => {
    const w = await started();
    expect(w.live.end('hidden')).toBe(true);
    expect(w.sent).toEqual([{ session: 1, type: 'ended', reason: 'hidden' }]);
  });

  it('a second start while the first is still opening ends the first, and the second goes on', async () => {
    const w = world();
    const first = w.live.start();
    const second = w.live.start();
    w.socket(0).accept();
    w.socket(1).accept();
    expect(await first).toEqual({ ok: false, reason: 'stopped', kind: null });
    expect(await second).toMatchObject({ ok: true, session: 2 });
    w.socket(1).sent.length = 0;
    w.live.audio(2, silence(100));
    expect(w.socket(1).types()).toEqual(['input_audio_buffer.append']);
  });

  it('a stop or a hidden bar while it is still opening, and it never becomes live', async () => {
    for (const end of [
      (w: ReturnType<typeof world>) => w.live.stop(null),
      (w: ReturnType<typeof world>) => w.live.end('hidden'),
    ]) {
      const w = world();
      const pending = w.live.start();
      end(w);
      w.socket().accept();
      await settle();
      expect(await pending).toEqual({ ok: false, reason: 'stopped', kind: null });
      expect(w.socket().closed).toBe(1);
      w.live.audio(1, silence(100));
      expect(w.socket().types()).toEqual([]);
    }
  });

  it.each([
    ['the switch turned off', make({ liveConversation: false }), 'switched-off'],
    ['the microphone switched off', make({ microphoneAllowed: false }), 'switched-off'],
    ['another service', make({ liveService: 'local' }), 'switched-off'],
    [
      'another service at the same address',
      make({ liveService: 'twin' }, { llmProviders: [cloud, { ...cloud, id: 'twin' }, onThisPc] }),
      'switched-off',
    ],
    ['another model', make({ liveModel: 'other' }), 'switched-off'],
    [
      'another address of the same service',
      make({}, { llmProviders: [{ ...cloud, baseUrl: 'https://other.example/v1' }, onThisPc] }),
      'switched-off',
    ],
    ['a monthly limit', make({}, { monthlyLimitUsd: 10 }), 'switched-off'],
    ['questions kept on this PC', make({}, { localOnly: true }), 'local-only'],
  ])('%s', async (_name, settings, reason) => {
    const w = await started();
    w.change(settings);
    w.live.settingsChanged();
    expect(w.sent).toEqual([{ session: 1, type: 'ended', reason }]);
    expect(w.socket().closed).toBe(1);
  });

  it('nothing else of the settings', async () => {
    const w = await started();
    w.change(make({ ttsRate: 1.5 }));
    w.live.settingsChanged();
    expect(w.sent).toEqual([]);
  });

  it('the settings, also before anyone tells of them: nothing is written once they say no', async () => {
    for (const refused of [make({ liveConversation: false }), make({ microphoneAllowed: false })]) {
      const w = await started();
      w.change(refused);
      w.live.audio(w.session, silence(100));
      expect(w.socket().types()).toEqual([]);
      expect(w.sent).toEqual([{ session: 1, type: 'ended', reason: 'switched-off' }]);
      expect(w.socket().closed).toBe(1);
    }
  });
});

describe('the consent to a place', () => {
  const env = {};
  it('is taken back when the sound would go somewhere else', () => {
    const before = make();
    expect(
      liveConsentMoved(
        make({}, { llmProviders: [{ ...cloud, baseUrl: 'https://evil.example/v1' }, onThisPc] }),
        before,
        env,
      ),
    ).toBe(true);
    expect(liveConsentMoved(make({ liveService: 'local' }), before, env)).toBe(true);
    expect(liveConsentMoved(make({}, { llmProviders: [onThisPc] }), before, env)).toBe(true);
    const azure = (endpoint: string) =>
      make({ liveService: 'azure' }, { openAiEndpoint: endpoint });
    expect(
      liveConsentMoved(
        azure('https://b.openai.azure.com'),
        azure('https://a.openai.azure.com'),
        env,
      ),
    ).toBe(true);
  });

  it('stays for the same place, and is not asked while it is off', () => {
    const before = make();
    expect(liveConsentMoved(make({ liveModel: 'other' }), before, env)).toBe(false);
    expect(
      liveConsentMoved(
        make({}, { llmProviders: [{ ...cloud, baseUrl: 'https://api.openai.com/v2' }, onThisPc] }),
        before,
        env,
      ),
    ).toBe(false);
    expect(
      liveConsentMoved(make({ liveConversation: false, liveService: 'local' }), before, env),
    ).toBe(false);
    expect(
      liveConsentMoved(make({ liveService: 'local' }), make({ liveConversation: false }), env),
    ).toBe(false);
  });
});

/**
 * The live conversation in the bar (LV-02): the loop on a fake bridge, microphone, player and detector. Nothing here has
 * heard a real room or a real service.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveEvent, LiveStartResult } from '@shared/ai/live';
import {
  createLiveLoop,
  ECHO_TAIL_MS,
  type LiveLoopDeps,
  type LiveLoopHandlers,
} from '@renderer/assistant/live/loop';
import { createLivePlayer, type LivePlayer } from '@renderer/assistant/live/player';
import type { BargeVerdict } from '@renderer/assistant/voice/bargeMonitor';
import { PlayedReference } from '@renderer/assistant/voice/playedReference';
import { ReferenceRing } from '@renderer/lib/voice/barge';
import type { MicSession } from '@renderer/lib/voice/mic';
import { createBridge } from './support';
import { deferred, fakeAudioContext, fakeMic, settle, type FakeMic } from './voiceSupport';

const FRAME = 2_400;
const speech = (): Float32Array => new Float32Array(FRAME).fill(0.3);
const hush = (): Float32Array => new Float32Array(FRAME);

function setup(
  options: {
    result?: LiveStartResult;
    mic?: () => Promise<MicSession>;
    /** With one, the loop plays with the real player on this fake context and keeps the real record of what was played. */
    audio?: ReturnType<typeof fakeAudioContext>;
  } = {},
) {
  let clock = 10_000;
  let audibleUntil = 0;
  const verdicts: BargeVerdict[] = [];
  /** The reference that the detector was given with each frame it judged. */
  const judged: Array<Float32Array | null> = [];
  const start = deferred<LiveStartResult>();
  const fake = createBridge({
    'live:start': () =>
      options.result === undefined ? start.promise : Promise.resolve(options.result),
    'live:audio': () => undefined,
    'live:played': () => undefined,
    'live:speech': () => undefined,
    'live:stop': () => undefined,
    'voice:micActive': () => undefined,
  });
  const microphone: FakeMic = fakeMic(24_000);
  const openMic = vi.fn<LiveLoopDeps['openMic']>(
    options.mic ?? (() => Promise.resolve(microphone.session)),
  );
  let hooks: Parameters<LiveLoopDeps['createPlayer']>[0] | null = null;
  const player = {
    enqueue: vi.fn<LivePlayer['enqueue']>(),
    mute: vi.fn<LivePlayer['mute']>(),
    retell: vi.fn<LivePlayer['retell']>(),
    audibleUntil: () => audibleUntil,
    close: vi.fn(),
  };
  const spies = {
    add: vi.fn(),
    slice: (_from?: number, _length?: number): Float32Array | null => null,
    clear: vi.fn(),
  };
  const handlers = {
    onState: vi.fn<LiveLoopHandlers['onState']>(),
    onWords: vi.fn<LiveLoopHandlers['onWords']>(),
    onSpeaking: vi.fn<LiveLoopHandlers['onSpeaking']>(),
    onLevel: vi.fn<LiveLoopHandlers['onLevel']>(),
    onEnded: vi.fn<LiveLoopHandlers['onEnded']>(),
  };
  const loop = createLiveLoop(
    {
      bridge: fake.bridge,
      openMic,
      createPlayer: (given) => {
        hooks = given;
        const { audio } = options;
        if (audio === undefined) return player;
        return createLivePlayer({
          ...given,
          createContext: () => audio.context as unknown as AudioContext,
          now: () => clock,
        });
      },
      reference:
        options.audio === undefined
          ? spies
          : new PlayedReference(new ReferenceRing({ sampleRate: 24_000 })),
      detector: () => ({
        arm: vi.fn(),
        reset: vi.fn(),
        push: (_mic, given) => {
          judged.push(given);
          return verdicts.shift() ?? 'quiet';
        },
      }),
      now: () => clock,
    },
    handlers,
  );
  /** The audio clock moves with the page's while it runs. */
  const runAudio = (ms: number): void => {
    if (options.audio?.context.state === 'running') options.audio.context.currentTime += ms / 1000;
  };
  const feed = (frame: Float32Array = hush()): void => {
    clock += 100;
    runAudio(100);
    microphone.feed(frame);
  };
  /** The samples of each chunk that was sent: true when it was the microphone's, false when it was silence. */
  const sentChunks = (): boolean[] =>
    fake
      .inputsOf('live:audio')
      .map((input) => (input as { samples: Int16Array }).samples.some((value) => value !== 0));
  return {
    loop,
    fake,
    start,
    openMic,
    microphone,
    player,
    reference: spies,
    handlers,
    feed,
    sentChunks,
    verdicts,
    judged,
    hooks: () => hooks,
    now: () => clock,
    pass: (ms: number) => {
      clock += ms;
      runAudio(ms);
    },
    playUntil: (at: number) => (audibleUntil = at),
    event: (event: LiveEvent) => fake.emit('live:event', event),
  };
}

const OK: LiveStartResult = { ok: true, session: 7, host: 'api.example.com' };

async function live(audio?: ReturnType<typeof fakeAudioContext>) {
  const w = setup({ result: OK, ...(audio === undefined ? {} : { audio }) });
  expect(await w.loop.start('default')).toEqual({ ok: true });
  return w;
}

beforeEach(() => vi.clearAllMocks());

describe('starting a live conversation', () => {
  it('asks main first, then opens the microphone at 24 kHz, streams it and says where it goes', async () => {
    const w = setup();
    const started = w.loop.start('mic-2');
    await settle();
    expect(w.openMic).not.toHaveBeenCalled();
    expect(w.loop.active()).toBe(true);
    w.start.resolve(OK);
    expect(await started).toEqual({ ok: true });
    expect(w.openMic).toHaveBeenCalledWith('mic-2', {
      sampleRate: 24_000,
      chunkSamples: FRAME,
      signal: expect.any(AbortSignal) as AbortSignal,
    });
    expect(w.handlers.onState.mock.calls).toEqual([
      ['connecting', null],
      ['on', 'api.example.com'],
    ]);
    expect(w.fake.inputsOf('voice:micActive')).toEqual([{ active: true }]);
    w.feed(speech());
    const [first] = w.fake.inputsOf('live:audio') as Array<{
      session: number;
      samples: Int16Array;
    }>;
    expect(first?.session).toBe(7);
    expect(first?.samples[0]).toBe(Math.floor(0.3 * 0x7fff));
  });

  it('opens no microphone when main says no', async () => {
    const w = setup({ result: { ok: false, reason: 'limit', kind: null } });
    expect(await w.loop.start('default')).toEqual({ ok: false, reason: 'limit', kind: null });
    expect(w.openMic).not.toHaveBeenCalled();
    expect(w.loop.active()).toBe(false);
    expect(w.handlers.onState.mock.calls.at(-1)).toEqual(['off', null]);
  });

  it('opens no microphone after a stop that came while main was asked, and ends what main started', async () => {
    const w = setup();
    const started = w.loop.start('default');
    w.loop.stop();
    expect(w.fake.inputsOf('live:stop')).toEqual([{ session: null }]);
    w.start.resolve(OK);
    expect(await started).toEqual({ ok: false, reason: 'stopped', kind: null });
    expect(w.openMic).not.toHaveBeenCalled();
    expect(w.fake.inputsOf('live:stop')).toEqual([{ session: null }, { session: 7 }]);
  });

  it('lets go of a microphone that opens after a stop', async () => {
    const gate = deferred<MicSession>();
    const w = setup({ result: OK, mic: () => gate.promise });
    const started = w.loop.start('default');
    await settle();
    w.loop.stop();
    gate.resolve(w.microphone.session);
    expect(await started).toEqual({ ok: false, reason: 'stopped', kind: null });
    expect(w.microphone.stop).toHaveBeenCalled();
    expect(w.fake.inputsOf('voice:micActive')).toEqual([]);
  });

  it('cancels the opening of the microphone that a stop finds still waiting, so that it is not held', async () => {
    const w = setup({ result: OK, mic: () => new Promise<MicSession>(() => undefined) });
    void w.loop.start('default');
    await settle();
    const signal = w.openMic.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    w.loop.stop();
    expect(signal?.aborted).toBe(true);
  });

  it('ends what main started when the microphone does not open, or opens at another rate', async () => {
    const error = new Error('denied');
    const refused = setup({ result: OK, mic: () => Promise.reject(error) });
    expect(await refused.loop.start('default')).toEqual({
      ok: false,
      reason: 'mic',
      kind: null,
      error,
    });
    expect(refused.fake.inputsOf('live:stop')).toEqual([{ session: 7 }]);

    const slow = fakeMic(48_000);
    const other = setup({ result: OK, mic: () => Promise.resolve(slow.session) });
    expect(await other.loop.start('default')).toMatchObject({ ok: false, reason: 'mic' });
    expect(slow.stop).toHaveBeenCalled();
    expect(other.fake.inputsOf('live:stop')).toEqual([{ session: 7 }]);
    expect(other.loop.active()).toBe(false);
  });

  it('keeps the events that came before it knew its number, and only its own', async () => {
    const w = setup();
    const started = w.loop.start('default');
    w.event({ session: 6, type: 'words', text: 'old' });
    w.event({ session: 7, type: 'words', text: 'new' });
    w.start.resolve(OK);
    await started;
    expect(w.handlers.onWords.mock.calls).toEqual([['new']]);
  });
});

describe('a live conversation', () => {
  it('plays what comes for it, stops what is muted and shows the words', async () => {
    const w = await live();
    const samples = new Int16Array(100);
    w.event({ session: 7, type: 'audio', responseId: 'r1', samples });
    w.event({ session: 8, type: 'audio', responseId: 'rx', samples });
    w.event({ session: 7, type: 'mute', responseId: 'r1' });
    w.event({ session: 7, type: 'words', text: 'Hello.' });
    expect(w.player.enqueue.mock.calls).toEqual([['r1', samples]]);
    expect(w.player.mute).toHaveBeenCalledWith('r1');
    expect(w.reference.clear).toHaveBeenCalled();
    expect(w.handlers.onWords).toHaveBeenCalledWith('Hello.');
  });

  it('tells main how much was played, and gives what is played to the detector', async () => {
    const w = await live();
    const piece = new Float32Array(10);
    w.hooks()?.onPlayed('r1', 120);
    w.hooks()?.onReference(piece, 5);
    expect(w.fake.inputsOf('live:played')).toEqual([
      { session: 7, responseId: 'r1', playedMs: 120 },
    ]);
    expect(w.reference.add).toHaveBeenCalledWith(piece, 24_000, 5, 1);
  });

  it('forgets what was played when the player says that it is no longer right', async () => {
    const w = await live();
    w.hooks()?.onForget();
    expect(w.reference.clear).toHaveBeenCalledOnce();
  });

  it('has the player tell again what still waits once a mute has made it forget', async () => {
    const w = await live();
    w.event({ session: 7, type: 'mute', responseId: 'r1' });
    const [muted] = w.player.mute.mock.invocationCallOrder;
    const [forgot] = vi.mocked(w.reference.clear).mock.invocationCallOrder;
    const [told] = w.player.retell.mock.invocationCallOrder;
    expect(muted).toBeLessThan(forgot ?? 0);
    expect(forgot).toBeLessThan(told ?? 0);
  });

  it('ends when main says so, lets the microphone go and says why, with the error', async () => {
    const w = await live();
    w.event({ session: 7, type: 'error', kind: 'auth' });
    w.event({ session: 7, type: 'ended', reason: 'error' });
    expect(w.loop.active()).toBe(false);
    expect(w.microphone.stop).toHaveBeenCalled();
    expect(w.player.close).toHaveBeenCalled();
    expect(w.handlers.onEnded).toHaveBeenCalledWith('error', 'auth');
    expect(w.fake.inputsOf('voice:micActive')).toEqual([{ active: true }, { active: false }]);
    expect(w.fake.inputsOf('live:stop')).toEqual([]);
    w.feed(speech());
    expect(w.fake.inputsOf('live:audio')).toEqual([]);
  });

  it('is stopped by the user: main is told, and nothing more is heard or said', async () => {
    const w = await live();
    w.loop.stop();
    w.loop.stop();
    expect(w.fake.inputsOf('live:stop')).toEqual([{ session: 7 }]);
    expect(w.microphone.stop).toHaveBeenCalledOnce();
    w.event({ session: 7, type: 'ended', reason: 'ended' });
    expect(w.handlers.onEnded).not.toHaveBeenCalled();
    w.feed(speech());
    expect(w.handlers.onLevel.mock.calls.at(-1)).toEqual([0]);
  });
});

describe('what the service is sent while an answer plays', () => {
  it('is silence unless a voice is over the answer, and then the voice, from where it began', async () => {
    const w = await live();
    w.playUntil(w.now() + 10_000);
    w.feed(speech());
    w.feed(speech());
    expect(w.sentChunks()).toEqual([false, false]);
    expect(w.fake.inputsOf('live:speech')).toEqual([]);

    w.verdicts.push('candidate', 'cut');
    w.feed(speech());
    expect(w.sentChunks()).toEqual([false, false, false]);
    w.feed(speech());
    // The cut hands over what was kept from before the voice, then every frame after it.
    expect(w.sentChunks().slice(3)).toEqual([true, true, true, true]);
    expect(w.fake.inputsOf('live:speech')).toEqual([{ session: 7 }]);
    w.feed(speech());
    expect(w.sentChunks().at(-1)).toBe(true);
  });

  it('is silence until the echo has died, and then the microphone again', async () => {
    const w = await live();
    w.playUntil(w.now() + 100);
    w.feed(speech());
    w.pass(ECHO_TAIL_MS - 200);
    w.feed(speech());
    w.feed(speech());
    expect(w.sentChunks()).toEqual([false, false, true]);
  });

  it('judges a frame that waited for a busy page by what sounded when it was heard (c-adv 144719 F3)', async () => {
    const w = await live();
    const asked: number[] = [];
    w.reference.slice = (from) => {
      asked.push(from ?? 0);
      return null;
    };
    const start = w.now();
    w.playUntil(start + 100);
    w.pass(ECHO_TAIL_MS + 200);
    // Heard while the echo of the answer was still in the room, delivered after it had died.
    w.microphone.feed(speech(), ECHO_TAIL_MS);
    expect(w.sentChunks()).toEqual([false]);
    expect(asked).toEqual([start + 100]);
    w.microphone.feed(speech());
    expect(w.sentChunks()).toEqual([false, true]);
  });

  it('keeps sending a voice that talked over the answer, also after the answer is muted', async () => {
    const w = await live();
    w.playUntil(w.now() + 10_000);
    w.verdicts.push('cut');
    w.feed(speech());
    w.event({ session: 7, type: 'mute', responseId: 'r1' });
    w.playUntil(w.now());
    w.feed(speech());
    w.feed(speech());
    expect(w.sentChunks().slice(-2)).toEqual([true, true]);
  });

  it('judges a new answer anew, though the one before was talked over', async () => {
    const w = await live();
    w.playUntil(w.now() + 10_000);
    w.verdicts.push('cut');
    w.feed(speech());
    w.event({ session: 7, type: 'mute', responseId: 'r1' });
    w.playUntil(w.now());
    w.event({ session: 7, type: 'audio', responseId: 'r2', samples: new Int16Array(10) });
    w.playUntil(w.now() + 10_000);
    w.feed(speech());
    expect(w.sentChunks().at(-1)).toBe(false);
  });

  it('is silence for the rest of the answer once the detector could no longer tell', async () => {
    const w = setup({ result: OK });
    await w.loop.start('default');
    w.playUntil(w.now() + 10_000);
    let failures = 1;
    w.reference.slice = () => {
      if (failures-- > 0) throw new Error('gone');
      return null;
    };
    w.verdicts.push('cut');
    w.feed(speech());
    w.feed(speech());
    expect(w.sentChunks()).toEqual([false, false]);
  });
});

describe('what the service is sent with the player that plays the answer', () => {
  const answer = (w: Awaited<ReturnType<typeof live>>, responseId = 'r1'): void =>
    w.event({
      session: 7,
      type: 'audio',
      responseId,
      samples: new Int16Array(48_000).fill(16_384),
    });

  it('is the microphone when an answer is cut before any of it was heard', async () => {
    const audio = fakeAudioContext();
    audio.context.state = 'suspended';
    audio.context.currentTime = 0;
    audio.context.resume = vi.fn(() => new Promise<void>(() => undefined));
    const w = await live(audio);
    answer(w);
    w.event({ session: 7, type: 'mute', responseId: 'r1' });
    w.pass(1_000);
    w.feed(speech());
    expect(w.sentChunks()).toEqual([true]);
    w.loop.dispose();
  });

  it('is silence for the echo tail after an answer that was heard is muted', async () => {
    const audio = fakeAudioContext();
    const w = await live(audio);
    answer(w);
    w.pass(1_000);
    w.event({ session: 7, type: 'mute', responseId: 'r1' });
    w.feed(speech());
    w.feed(speech());
    w.pass(ECHO_TAIL_MS - 200);
    w.feed(speech());
    expect(w.sentChunks()).toEqual([false, false, true]);
    w.loop.dispose();
  });

  it('is judged against the answer again after the audio was interrupted in the middle of it', async () => {
    const audio = fakeAudioContext();
    const w = await live(audio);
    answer(w);
    for (let n = 0; n < 5; n += 1) w.feed();
    audio.context.state = 'interrupted';
    for (let n = 0; n < 50; n += 1) w.feed();
    audio.context.state = 'running';
    w.feed();
    expect(w.judged.at(-1)?.[0]).toBeCloseTo(0.5);
    w.loop.dispose();
  });

  it('is judged against what still waits after another answer is muted', async () => {
    const audio = fakeAudioContext();
    const w = await live(audio);
    answer(w);
    answer(w, 'r2');
    for (let n = 0; n < 5; n += 1) w.feed();
    w.event({ session: 7, type: 'mute', responseId: 'r2' });
    w.feed();
    expect(w.judged.at(-1)?.[0]).toBeCloseTo(0.5);
    w.loop.dispose();
  });
});

describe('who says that the user is there', () => {
  it('is the voice in the quiet room, told when it begins and while it goes on', async () => {
    const w = await live();
    for (let n = 0; n < 5; n += 1) w.feed(hush());
    expect(w.fake.inputsOf('live:speech')).toEqual([]);
    w.feed(speech());
    w.feed(speech());
    w.feed(speech());
    expect(w.fake.inputsOf('live:speech')).toHaveLength(1);
    for (let n = 0; n < 50; n += 1) w.feed(speech());
    expect(w.fake.inputsOf('live:speech')).toHaveLength(2);
    expect(w.sentChunks().every((sent, index) => index < 5 || sent)).toBe(true);
  });

  it('is heard again after a silence', async () => {
    const w = await live();
    for (let n = 0; n < 3; n += 1) w.feed(speech());
    for (let n = 0; n < 15; n += 1) w.feed(hush());
    for (let n = 0; n < 3; n += 1) w.feed(speech());
    expect(w.fake.inputsOf('live:speech')).toHaveLength(2);
  });
});

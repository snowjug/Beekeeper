import { describe, expect, it } from 'vitest';
import type { RealtimeSession } from '@main/ai/realtime/session';
import {
  IDLE_TIMEOUT_MS,
  MAX_BUFFERED_INPUT_MS,
  MAX_CHUNK_MS,
  MAX_INPUT_AGE_MS,
  MAX_QUEUED_OUTPUT_MS,
  MAX_REMEMBERED_ANSWERS,
  MAX_SESSION_MS,
  MAX_TRANSCRIPT_CHARS,
  RealtimeFailure,
  type RealtimeEvent,
} from '@main/ai/realtime/types';
import {
  audio,
  chunk,
  ended,
  eventsOf,
  expectLogOfKindsAndCounts,
  LEAK,
  openLive,
  setup,
  started,
  words,
  type FakeConnection,
  type World,
} from './support';

describe('opening a session', () => {
  it('is refused when the user did not activate it, and nothing is sent', async () => {
    const world = setup({ consent: false });
    expect(await world.session.open()).toEqual({ ok: false, reason: 'not-activated' });
    expect(world.provider.opens).toHaveLength(0);
    expect(world.session.stats().state).toBe('idle');
    expect(world.clock.pending).toBe(0);
  });

  it('is refused for a provider that is not on this PC while the questions have to stay on it, and says that it is that', async () => {
    const world = setup({ local: false, localOnly: true });
    expect(await world.session.open()).toEqual({ ok: false, reason: 'local-only' });
    expect(world.provider.opens).toHaveLength(0);
    expect(world.clock.pending).toBe(0);
  });

  it('is allowed for a provider on this PC under that rule, and for one that is not when the rule is off', async () => {
    const onThisPc = setup({ local: true, localOnly: true });
    expect((await onThisPc.session.open()).ok).toBe(true);
    const inTheCloud = setup({ local: false, localOnly: false });
    expect((await inTheCloud.session.open()).ok).toBe(true);
  });

  it('says that it was not activated when that and the other rule are both broken', async () => {
    const world = setup({ local: false, localOnly: true, consent: false });
    expect(await world.session.open()).toEqual({ ok: false, reason: 'not-activated' });
  });

  it('is one session at a time: a second open while one is opening or live is refused as busy', async () => {
    const world = setup();
    world.provider.mode = 'later';
    const first = world.session.open();
    expect(await world.session.open()).toEqual({ ok: false, reason: 'busy' });
    world.provider.deliver();
    expect((await first).ok).toBe(true);
    expect(await world.session.open()).toEqual({ ok: false, reason: 'busy' });
    expect(world.provider.opens).toHaveLength(1);
    expect(world.provider.live).toHaveLength(1);
  });

  it('fails without a word of what the provider said: a typed failure keeps its kind and any other is a network failure', async () => {
    const world = setup();
    world.provider.mode = { reject: new RealtimeFailure('auth') };
    expect(await world.session.open()).toEqual({ ok: false, reason: 'failed', kind: 'auth' });
    world.provider.mode = { reject: new Error(`it said ${LEAK}`) };
    expect(await world.session.open()).toEqual({ ok: false, reason: 'failed', kind: 'network' });
    expect(JSON.stringify(world.calls)).not.toContain(LEAK);
    // The session is still the user's: it can be tried again, or ended.
    expect(world.session.stats().state).toBe('lost');
  });

  it('hands the negotiated format to the caller', async () => {
    const world = setup();
    world.provider.negotiated = { encoding: 'pcm16', channels: 1, sampleRate: 16_000 };
    expect(await world.session.open()).toEqual({
      ok: true,
      format: { encoding: 'pcm16', channels: 1, sampleRate: 16_000 },
    });
  });

  it('refuses a format that is not PCM16 in one channel: the connection is closed and the session ends', async () => {
    const world = setup();
    world.provider.negotiated = {
      encoding: 'pcm16',
      channels: 2 as unknown as 1,
      sampleRate: 24_000,
    };
    expect(await world.session.open()).toEqual({ ok: false, reason: 'failed', kind: 'protocol' });
    expect(world.provider.connections[0]?.closes).toEqual(['error']);
    expect(world.session.stats().state).toBe('closed');
    expect(world.clock.pending).toBe(0);
  });
});

describe('a connection that arrives late', () => {
  const ways: Array<[string, (session: RealtimeSession) => void]> = [
    ['revoke', (session) => session.revoke('switched-off')],
    ['close', (session) => session.close()],
  ];

  it.each(ways)(
    'is closed at once when the session was ended by %s, and never used',
    async (_how, end) => {
      const world = setup();
      world.provider.mode = 'later';
      const opening = world.session.open();
      end(world.session);
      const connection = world.provider.deliver();
      expect(await opening).toEqual({ ok: false, reason: 'closed' });
      expect(connection.closes).toEqual(['stale']);
      world.session.sendAudio(chunk(100));
      connection.emit(started('a'));
      connection.emit(audio('a', 0));
      expect(connection.writes).toEqual([]);
      expect(connection.listenerCount).toBe(0);
      expect(world.session.stats()).toMatchObject({ state: 'closed', outputQueuedMs: 0 });
      expect(world.provider.live).toHaveLength(0);
    },
  );

  it('is closed at once when the idle time ran out while it was opening', async () => {
    const world = setup();
    world.provider.mode = 'later';
    const opening = world.session.open();
    world.clock.advance(IDLE_TIMEOUT_MS);
    const connection = world.provider.deliver();
    expect(await opening).toEqual({ ok: false, reason: 'closed' });
    expect(connection.closes).toEqual(['stale']);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'idle' }]);
  });

  it('is closed at once when the maximum length ran out while it was opening, even if no timer ran', async () => {
    const world = setup();
    world.provider.mode = 'later';
    const opening = world.session.open();
    world.clock.skip(MAX_SESSION_MS + 1);
    const connection = world.provider.deliver();
    expect(await opening).toEqual({ ok: false, reason: 'closed' });
    expect(connection.closes).toEqual(['stale']);
    expect(connection.writes).toEqual([]);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'deadline' }]);
  });

  it('is not waited for when the session ends: the signal of the open is aborted', async () => {
    const world = setup();
    world.provider.mode = 'later';
    const opening = world.session.open();
    expect(world.provider.opens[0]?.signal.aborted).toBe(false);
    world.session.revoke('hidden');
    expect(world.provider.opens[0]?.signal.aborted).toBe(true);
    world.provider.fail(new RealtimeFailure('network'));
    expect(await opening).toEqual({ ok: false, reason: 'closed' });
  });
});

describe('the microphone', () => {
  it('is queued while the connection opens, and sent in order once it is live', async () => {
    const world = setup();
    world.provider.mode = 'later';
    const opening = world.session.open();
    world.session.sendAudio(chunk(100, 1));
    world.session.sendAudio(chunk(100, 2));
    expect(world.session.stats().inputQueuedMs).toBe(200);
    const connection = world.provider.deliver();
    await opening;
    world.session.sendAudio(chunk(100, 3));
    expect(connection.audioValues).toEqual([1, 2, 3]);
    expect(world.session.stats().inputQueuedMs).toBe(0);
  });

  it('discards the oldest audio when more than the cap waits for the connection, counts it and says so', async () => {
    const world = setup();
    world.provider.mode = 'later';
    const opening = world.session.open();
    for (let value = 1; value <= 25; value += 1) world.session.sendAudio(chunk(100, value));
    expect(world.session.stats().inputQueuedMs).toBe(MAX_BUFFERED_INPUT_MS);
    const connection = world.provider.deliver();
    await opening;
    expect(connection.audioValues).toEqual(Array.from({ length: 20 }, (_unused, i) => i + 6));
    const overflow = eventsOf(world, 'overflow');
    expect(overflow).toHaveLength(5);
    expect(overflow[0]).toEqual({
      type: 'overflow',
      side: 'input',
      cause: 'full',
      discardedMs: 100,
      totalDiscardedMs: 100,
    });
    expect(overflow.at(-1)?.totalDiscardedMs).toBe(500);
    expect(world.session.stats().discardedInputMs).toBe(500);
  });

  it('does not send audio that waited longer than the age limit for a slow open', async () => {
    const world = setup();
    world.provider.mode = 'later';
    const opening = world.session.open();
    world.session.sendAudio(chunk(100, 1));
    world.clock.advance(MAX_INPUT_AGE_MS + 1);
    world.session.sendAudio(chunk(100, 2));
    const connection = world.provider.deliver();
    await opening;
    expect(connection.audioValues).toEqual([2]);
    expect(eventsOf(world, 'overflow')).toEqual([
      { type: 'overflow', side: 'input', cause: 'old', discardedMs: 100, totalDiscardedMs: 100 },
    ]);
  });

  it('never replays audio after a connection was lost and opened again', async () => {
    const world = setup();
    const first = await openLive(world);
    world.session.sendAudio(chunk(100, 1));
    first.emit({ type: 'closed' });
    expect(world.session.stats().state).toBe('lost');
    expect(eventsOf(world, 'disconnected')).toEqual([
      { type: 'disconnected', reason: 'provider-closed' },
    ]);
    // What the microphone says while there is no connection is lost, not kept for the next one.
    world.session.sendAudio(chunk(100, 2));
    world.provider.mode = 'later';
    const reopening = world.session.open();
    world.session.sendAudio(chunk(100, 3));
    const second = world.provider.deliver();
    expect((await reopening).ok).toBe(true);
    world.session.sendAudio(chunk(100, 4));
    expect(first.audioValues).toEqual([1]);
    expect(second.audioValues).toEqual([3, 4]);
    expect(world.provider.live).toEqual([second]);
  });

  it('never replays audio after a stall: what the transport could not take is dropped, and not kept to be sent later', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.stalled = true;
    world.session.sendAudio(chunk(100, 1));
    world.session.sendAudio(chunk(100, 2));
    connection.stalled = false;
    world.session.sendAudio(chunk(100, 3));
    expect(
      connection.writes.map((write) =>
        write.kind === 'audio' ? [write.samples[0], write.accepted] : null,
      ),
    ).toEqual([
      [1, false],
      [2, false],
      [3, true],
    ]);
    expect(eventsOf(world, 'overflow').map((event) => event.cause)).toEqual(['stalled', 'stalled']);
    expect(world.session.stats()).toMatchObject({ discardedInputMs: 200, inputQueuedMs: 0 });
  });

  it('takes no chunk longer than the limit, and says so', async () => {
    const world = setup();
    const connection = await openLive(world);
    world.session.sendAudio(chunk(MAX_CHUNK_MS + 100));
    expect(connection.writes).toEqual([]);
    expect(eventsOf(world, 'overflow')).toEqual([
      {
        type: 'overflow',
        side: 'input',
        cause: 'oversize',
        discardedMs: MAX_CHUNK_MS + 100,
        totalDiscardedMs: MAX_CHUNK_MS + 100,
      },
    ]);
  });

  it('copies what it queues: a caller that reuses its buffer does not change what is sent', async () => {
    const world = setup();
    world.provider.mode = 'later';
    const opening = world.session.open();
    const buffer = chunk(100, 7);
    world.session.sendAudio(buffer);
    buffer.fill(9);
    const connection = world.provider.deliver();
    await opening;
    expect(connection.audioValues).toEqual([7]);
  });

  it('is not taken before the session is asked to open, nor after it has ended', async () => {
    const world = setup();
    world.session.sendAudio(chunk(100));
    expect(world.session.stats().inputQueuedMs).toBe(0);
    const connection = await openLive(world);
    world.session.close();
    world.session.sendAudio(chunk(100));
    expect(connection.writes).toEqual([]);
  });
});

describe('the audio of answers', () => {
  it('is handed over in order, with the duration that the session counted', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit(audio('a', 0, 100));
    connection.emit(audio('a', 1, 200));
    expect(world.session.stats().outputQueuedMs).toBe(300);
    expect(eventsOf(world, 'audio').map((event) => event.queuedMs)).toEqual([100, 300]);
    expect(world.session.takeAudio()).toMatchObject({
      responseId: 'a',
      sequence: 0,
      durationMs: 100,
    });
    expect(world.session.takeAudio()).toMatchObject({
      responseId: 'a',
      sequence: 1,
      durationMs: 200,
    });
    expect(world.session.takeAudio()).toBeNull();
    expect(world.session.stats().outputQueuedMs).toBe(0);
  });

  it('discards the oldest when more than the cap waits to be played, counts it and says so', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('a'));
    for (let sequence = 0; sequence < 320; sequence += 1) connection.emit(audio('a', sequence));
    expect(world.session.stats()).toMatchObject({
      outputQueuedMs: MAX_QUEUED_OUTPUT_MS,
      discardedOutputMs: 2_000,
    });
    expect(world.session.takeAudio()?.sequence).toBe(20);
    const overflow = eventsOf(world, 'overflow');
    expect(overflow).toHaveLength(20);
    expect(overflow[0]).toMatchObject({ side: 'output', cause: 'full', discardedMs: 100 });
    expect(overflow.at(-1)?.totalDiscardedMs).toBe(2_000);
  });

  it('is counted by what the samples hold, not by what the provider says', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit({
      ...(audio('a', 0, 100) as Extract<RealtimeEvent, { type: 'audio' }>),
      durationMs: 10_000,
    });
    expect(world.session.stats().outputQueuedMs).toBe(100);
    expect(world.session.takeAudio()?.durationMs).toBe(100);
  });

  it('copies what it queues: a provider that reuses its buffer does not change what is played', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('a'));
    const event = audio('a', 0, 100, 5) as Extract<RealtimeEvent, { type: 'audio' }>;
    connection.emit(event);
    event.samples.fill(8);
    expect(world.session.takeAudio()?.samples[0]).toBe(5);
  });

  it.each([
    [
      'belongs to an answer that was never started',
      (): RealtimeEvent[] => [audio('ghost', 0)],
      'protocol',
    ],
    [
      'is out of sequence',
      (): RealtimeEvent[] => [started('a'), audio('a', 0), audio('a', 2)],
      'protocol',
    ],
    [
      'comes twice',
      (): RealtimeEvent[] => [started('a'), audio('a', 0), audio('a', 0)],
      'protocol',
    ],
    [
      'comes after the end of its answer',
      (): RealtimeEvent[] => [started('a'), audio('a', 0), ended('a'), audio('a', 1)],
      'protocol',
    ],
    [
      'is longer than a chunk may be',
      (): RealtimeEvent[] => [started('a'), audio('a', 0, MAX_CHUNK_MS + 100)],
      'overflow',
    ],
    [
      'is not made of samples',
      (): RealtimeEvent[] => [
        started('a'),
        {
          type: 'audio',
          responseId: 'a',
          sequence: 0,
          samples: [1, 2] as unknown as Int16Array,
          durationMs: 1,
        },
      ],
      'protocol',
    ],
    [
      'comes while another answer goes on',
      (): RealtimeEvent[] => [started('a'), started('b')],
      'protocol',
    ],
  ])('ends the session when it %s', async (_what, script, kind) => {
    const world = setup();
    const connection = await openLive(world);
    for (const event of script()) connection.emit(event);
    expect(eventsOf(world, 'error')).toEqual([{ type: 'error', kind }]);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'error' }]);
    expect(connection.closes).toEqual(['error']);
    expect(world.session.stats()).toMatchObject({ state: 'closed', outputQueuedMs: 0 });
  });
});

describe('deadlines', () => {
  function closedAt(world: ReturnType<typeof setup>): () => number | null {
    let at: number | null = null;
    world.session.onEvent((event) => {
      if (event.type === 'closed') at = world.clock.now();
    });
    return () => at;
  }

  it('end the session at its maximum length however busy it is, and a touch does not extend it', async () => {
    const world = setup();
    const closed = closedAt(world);
    await openLive(world);
    const openedAt = world.clock.now();
    for (let step = 0; step < 20; step += 1) {
      world.clock.advance(30_000);
      world.session.touch();
    }
    expect(closed()).toBe(openedAt + MAX_SESSION_MS);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'deadline' }]);
  });

  it.each(['the microphone', 'the audio of an answer', 'the words of the provider'])(
    'end the session when it is idle: %s does not count as activity',
    async (activity) => {
      const world = setup();
      const closed = closedAt(world);
      const connection = await openLive(world);
      const openedAt = world.clock.now();
      connection.emit(started('a'));
      for (let step = 0; step < 12; step += 1) {
        if (activity === 'the microphone') world.session.sendAudio(chunk(100));
        else if (activity === 'the audio of an answer') connection.emit(audio('a', step));
        else connection.emit(words('noise', false));
        world.clock.advance(5_000);
      }
      expect(closed()).toBe(openedAt + IDLE_TIMEOUT_MS);
      expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'idle' }]);
    },
  );

  it('are put off by a touch of the user, which is the only thing that does', async () => {
    const world = setup();
    const closed = closedAt(world);
    await openLive(world);
    const openedAt = world.clock.now();
    world.clock.advance(50_000);
    world.session.touch();
    world.clock.advance(IDLE_TIMEOUT_MS - 1);
    expect(world.session.stats().state).toBe('live');
    world.clock.advance(1);
    expect(closed()).toBe(openedAt + 50_000 + IDLE_TIMEOUT_MS);
  });

  it('do not start again when a connection is opened again: the session has the time it had', async () => {
    const world = setup();
    const closed = closedAt(world);
    const first = await openLive(world);
    const openedAt = world.clock.now();
    world.clock.advance(IDLE_TIMEOUT_MS - 10_000);
    first.emit({ type: 'closed' });
    expect((await world.session.open()).ok).toBe(true);
    world.clock.advance(10_000);
    expect(closed()).toBe(openedAt + IDLE_TIMEOUT_MS);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'idle' }]);
  });

  it('are not put off by a clock that is throttled: the next call sees that the time is over, and writes nothing', async () => {
    const world = setup();
    const connection = await openLive(world);
    world.clock.skip(MAX_SESSION_MS + 1);
    expect(world.session.stats().state).toBe('live');
    world.session.sendAudio(chunk(100));
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'deadline' }]);
    expect(connection.writes).toEqual([]);
    expect(connection.closes).toEqual(['deadline']);
  });

  it('are enforced when the provider is the next to speak: its words are not handed over after the idle time', async () => {
    const world = setup();
    const connection = await openLive(world);
    world.clock.skip(IDLE_TIMEOUT_MS + 1);
    connection.emit(words('late'));
    expect(eventsOf(world, 'transcript')).toEqual([]);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'idle' }]);
  });

  it('cannot be put off by touching a session whose time was already over', async () => {
    const world = setup();
    await openLive(world);
    world.clock.skip(IDLE_TIMEOUT_MS + 1);
    world.session.touch();
    expect(world.session.stats().state).toBe('closed');
  });

  it.each([
    ['close', (session: RealtimeSession): void => session.close()],
    ['revoke', (session: RealtimeSession): void => session.revoke('hidden')],
  ])('leave no timer behind when the session ends by %s', async (_how, end) => {
    const world = setup();
    await openLive(world);
    expect(world.clock.pending).toBeGreaterThan(0);
    end(world.session);
    expect(world.clock.pending).toBe(0);
  });
});

describe('revoking a session', () => {
  it('closes the connection at once, clears every buffer and every timer, and says why once', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit(audio('a', 0, 500));
    world.session.revoke('hidden');
    expect(connection.closes).toEqual(['hidden']);
    expect(world.session.stats()).toMatchObject({
      state: 'closed',
      outputQueuedMs: 0,
      inputQueuedMs: 0,
      answers: 0,
    });
    expect(world.clock.pending).toBe(0);
    expect(connection.listenerCount).toBe(0);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'hidden' }]);
  });

  it('discards the audio that waited for an open, so that nothing unsent is left to be sent', async () => {
    const world = setup();
    world.provider.mode = 'later';
    const opening = world.session.open();
    world.session.sendAudio(chunk(100, 1));
    world.session.revoke('switched-off');
    expect(world.session.stats().inputQueuedMs).toBe(0);
    const connection = world.provider.deliver();
    await opening;
    expect(connection.writes).toEqual([]);
  });

  it('writes nothing afterwards: no audio, no interrupt, no truncate', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit(audio('a', 0, 1_000));
    world.session.takeAudio();
    world.session.ackPlayed('a', 500);
    world.session.revoke('switched-off');
    world.session.sendAudio(chunk(100));
    world.session.interrupt();
    world.session.ackPlayed('a', 900);
    world.session.touch();
    expect(connection.writes).toEqual([]);
    expect(world.trace).toEqual([]);
    expect(world.session.takeAudio()).toBeNull();
  });

  it('ignores what the provider says late, whatever it is', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('a'));
    world.session.revoke('hidden');
    const logged = world.calls.length;
    const late: RealtimeEvent[] = [
      started('b'),
      audio('b', 0),
      words(LEAK),
      { type: 'tool-call' },
      { type: 'error', kind: 'auth' },
      { type: 'interrupted', responseId: 'a' },
      { type: 'closed' },
    ];
    for (const event of late) connection.emitLate(event);
    expect(world.session.stats()).toMatchObject({ outputQueuedMs: 0, state: 'closed' });
    expect(connection.writes).toEqual([]);
    expect(connection.closes).toEqual(['hidden']);
    expect(world.calls).toHaveLength(logged);
  });

  it('is final: the session cannot be opened again, and a second revoke changes nothing', async () => {
    const world = setup();
    await openLive(world);
    world.session.revoke('local-only');
    const logged = world.calls.length;
    world.session.revoke('hidden');
    world.session.close();
    expect(world.calls).toHaveLength(logged);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'local-only' }]);
    expect(await world.session.open()).toEqual({ ok: false, reason: 'closed' });
    expect(world.provider.opens).toHaveLength(1);
  });

  it('stops the writes when local-only is switched on during a connection to a provider that is not on this PC, without a word from the owner', async () => {
    const world = setup({ local: false });
    const connection = await openLive(world);
    world.session.sendAudio(chunk(100, 1));
    world.policy.localOnly = true;
    world.session.sendAudio(chunk(100, 2));
    expect(connection.audioValues).toEqual([1]);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'local-only' }]);
    expect(connection.closes).toEqual(['local-only']);
    expect(world.provider.live).toHaveLength(0);
  });

  it('stops the writes when the user switches it off during a connection', async () => {
    const world = setup();
    const connection = await openLive(world);
    world.policy.consent = false;
    world.session.sendAudio(chunk(100));
    expect(connection.writes).toEqual([]);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'switched-off' }]);
  });

  it('writes nothing to cut an answer once the settings no longer allow the session', async () => {
    const world = setup({ local: false });
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit(audio('a', 0));
    world.policy.localOnly = true;
    world.session.interrupt();
    expect(connection.writes).toEqual([]);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'local-only' }]);
  });

  it('writes nothing about a cut that the provider announced once the settings no longer allow the session', async () => {
    const world = setup({ local: false });
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit(audio('a', 0));
    world.policy.localOnly = true;
    connection.emit({ type: 'interrupted', responseId: 'a' });
    expect(connection.writes).toEqual([]);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'local-only' }]);
  });

  it('keeps nothing of what the microphone says while the connection opens once the user switched it off', async () => {
    const world = setup();
    world.provider.mode = 'later';
    const opening = world.session.open();
    world.policy.consent = false;
    world.session.sendAudio(chunk(100, 1));
    expect(world.session.stats()).toMatchObject({ state: 'closed', inputQueuedMs: 0 });
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'switched-off' }]);
    const connection = world.provider.deliver();
    expect(await opening).toEqual({ ok: false, reason: 'closed' });
    expect(connection.writes).toEqual([]);
  });

  it('goes on when local-only is switched on and the provider is on this PC', async () => {
    const world = setup({ local: true });
    const connection = await openLive(world);
    world.policy.localOnly = true;
    world.session.sendAudio(chunk(100));
    expect(connection.audioValues).toEqual([1]);
    expect(world.session.stats().state).toBe('live');
  });

  it('is not heard of by a listener that was taken away, and a listener that throws does not stop the others', async () => {
    const world = setup();
    const calls: string[] = [];
    const stop = world.session.onEvent(() => calls.push('removed'));
    stop();
    world.session.onEvent(() => {
      throw new Error(`a listener broke: ${LEAK}`);
    });
    world.session.onEvent((event) => calls.push(event.type));
    await openLive(world);
    world.session.close();
    expect(calls).toEqual(['closed']);
    expect(JSON.stringify(world.calls)).not.toContain(LEAK);
  });
});

describe('telling the listeners of a session that ends in the middle of it', () => {
  it('does not tell a transcript to a listener after the session closed because of another listener: it is told that it closed, and nothing after it', async () => {
    const world = setup();
    const connection = await openLive(world);
    const first: string[] = [];
    const last: string[] = [];
    world.session.onEvent((event) => first.push(event.type));
    world.session.onEvent((event) => {
      if (event.type === 'transcript') world.session.revoke('hidden');
    });
    world.session.onEvent((event) => last.push(event.type));

    connection.emit(words('late private words'));

    expect(eventsOf(world, 'closed')).toHaveLength(1);
    expect(first).toEqual(['transcript', 'closed']);
    expect(last).toEqual(['closed']);
  });

  it('does not tell what the connection said after it was lost because of a listener, and tells the loss', async () => {
    const world = setup();
    const connection = await openLive(world);
    const last: string[] = [];
    world.session.onEvent((event) => {
      if (event.type === 'transcript') {
        // The transport breaks under what this listener sends: the session loses the connection, in the middle of the broadcast.
        connection.failOn = 'audio';
        world.session.sendAudio(chunk(20));
      }
    });
    world.session.onEvent((event) => last.push(event.type));

    connection.emit(words('words of the connection that is gone'));

    expect(last).toEqual(['error', 'disconnected']);
    expect(world.session.stats().state).toBe('lost');
  });

  it('does not tell that the connection was lost after it told that the session closed, when a listener closes the session on the news', async () => {
    const world = setup();
    const connection = await openLive(world);
    const last: string[] = [];
    world.session.onEvent((event) => {
      if (event.type === 'disconnected') world.session.revoke('hidden');
    });
    world.session.onEvent((event) => last.push(event.type));

    connection.emit({ type: 'closed' });

    expect(last).toEqual(['closed']);
  });

  it('still tells that the connection was lost to the listeners that are left when a listener opens another connection at once', async () => {
    const world = setup();
    const connection = await openLive(world);
    const last: string[] = [];
    world.session.onEvent((event) => {
      if (event.type === 'disconnected') void world.session.open();
    });
    world.session.onEvent((event) => last.push(event.type));

    connection.emit({ type: 'closed' });

    expect(last).toEqual(['disconnected']);
  });
});

describe('a connection whose hooks throw', () => {
  it('is closed, and the session says that it could not open, when it cannot be listened to: no orphan connection is left live', async () => {
    const world = setup();
    world.provider.mode = 'later';
    const opening = world.session.open();
    const connection = world.provider.deliver();
    connection.onEvent = () => {
      throw new Error(`the subscription failed: ${LEAK}`);
    };

    const outcome = await opening;

    expect(outcome).toEqual({ ok: false, reason: 'failed', kind: 'network' });
    expect(world.session.stats().state).toBe('lost');
    expect(connection.closed).toBe(true);
    expectLogOfKindsAndCounts(world);
    // The session is still the user's: it can be ended.
    world.session.close();
    expect(world.session.stats().state).toBe('closed');
  });

  it('is closed, and every buffer and timer cleared, when a session is revoked and the connection throws as it stops being listened to', async () => {
    const world = setup();
    world.provider.mode = 'later';
    const opening = world.session.open();
    const connection = world.provider.deliver();
    const subscribe = connection.onEvent.bind(connection);
    connection.onEvent = (listener) => {
      const stop = subscribe(listener);
      return () => {
        stop();
        throw new Error(`unsubscribing failed: ${LEAK}`);
      };
    };
    await opening;
    connection.emit(started('a'));
    connection.emit(audio('a', 0));
    expect(world.session.stats().outputQueuedMs).toBeGreaterThan(0);

    expect(() => world.session.revoke('hidden')).not.toThrow();

    expect(connection.closed).toBe(true);
    expect(world.clock.pending).toBe(0);
    expect(world.session.stats().outputQueuedMs).toBe(0);
    expect(world.session.stats().state).toBe('closed');
    expectLogOfKindsAndCounts(world);
  });
});

describe('interrupting an answer', () => {
  async function playing(options: Parameters<typeof setup>[0] = {}) {
    const world = setup(options);
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit(audio('a', 0, 1_000));
    connection.emit(audio('a', 1, 1_000));
    connection.emit(audio('a', 2, 1_000));
    return { world, connection };
  }

  it('mutes at once, cancels the answer and tells the provider what was played, in that order', async () => {
    const { world, connection } = await playing();
    world.session.takeAudio();
    world.session.ackPlayed('a', 400);
    world.session.interrupt();
    expect(world.trace).toEqual(['mute:a', 'cancel:a', 'truncate:a:400']);
    expect(connection.writes.map((write) => write.kind)).toEqual(['cancel', 'truncate']);
    expect(eventsOf(world, 'interrupted')).toEqual([
      { type: 'interrupted', responseId: 'a', playedMs: 400 },
    ]);
  });

  it('throws away what was queued, so that nothing of the cut answer reaches the player afterwards', async () => {
    const { world } = await playing();
    expect(world.session.stats().outputQueuedMs).toBe(3_000);
    world.session.interrupt();
    expect(world.session.stats().outputQueuedMs).toBe(0);
    expect(world.session.takeAudio()).toBeNull();
  });

  it('counts nothing that was only queued or handed over to the player', async () => {
    const { world } = await playing();
    world.session.takeAudio();
    world.session.interrupt();
    expect(world.trace).toContain('truncate:a:0');
  });

  it('never counts more than the player was handed, however much it says it played', async () => {
    const { world } = await playing();
    world.session.takeAudio();
    world.session.ackPlayed('a', 5_000);
    world.session.interrupt();
    expect(world.trace).toContain('truncate:a:1000');
  });

  it('does not take back what the player already said it played', async () => {
    const { world } = await playing();
    world.session.takeAudio();
    world.session.ackPlayed('a', 800);
    world.session.ackPlayed('a', 200);
    world.session.interrupt();
    expect(world.trace).toContain('truncate:a:800');
  });

  it('does not count an acknowledgement that is not a time', async () => {
    const { world } = await playing();
    world.session.takeAudio();
    world.session.ackPlayed('a', Number.NaN);
    world.session.ackPlayed('a', -5);
    world.session.ackPlayed('a', Number.POSITIVE_INFINITY);
    world.session.ackPlayed('nobody', 100);
    world.session.interrupt();
    expect(world.trace).toContain('truncate:a:0');
  });

  it('tells the provider whole milliseconds, rounded down, for a rate that does not divide a millisecond', async () => {
    const world = setup();
    world.provider.negotiated = { encoding: 'pcm16', channels: 1, sampleRate: 44_100 };
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit({
      type: 'audio',
      responseId: 'a',
      sequence: 0,
      samples: new Int16Array(1_000),
      durationMs: 0,
    });
    const taken = world.session.takeAudio();
    expect(taken?.durationMs).toBeCloseTo(22.6757, 3);
    world.session.ackPlayed('a', taken?.durationMs ?? 0);
    world.session.interrupt();
    expect(world.trace).toContain('truncate:a:22');
    expect(eventsOf(world, 'interrupted')).toEqual([
      { type: 'interrupted', responseId: 'a', playedMs: 22 },
    ]);
  });

  it('does not touch anything else: a task and a confirmation are left as they were', async () => {
    // What the owner has besides the answer. The session is given one way to reach it, the call that mutes the answer.
    const owner = {
      task: { state: 'running' },
      confirmation: { state: 'pending' },
      muted: [] as string[],
    };
    const world = setup({ onInterrupt: (responseId) => owner.muted.push(responseId) });
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit(audio('a', 0, 1_000));
    world.session.interrupt();
    expect(owner).toEqual({
      task: { state: 'running' },
      confirmation: { state: 'pending' },
      muted: ['a'],
    });
    expect(world.trace).toEqual(['mute:a', 'cancel:a', 'truncate:a:0']);
  });

  it('goes on after an interruption: the session stays open, the microphone is sent, the clocks are the ones it had', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit(audio('a', 0, 1_000));
    world.session.interrupt();
    expect(connection.closes).toEqual([]);
    expect(world.session.stats().state).toBe('live');
    expect(eventsOf(world, 'closed')).toEqual([]);
    world.session.sendAudio(chunk(100, 9));
    expect(connection.audioValues).toEqual([9]);
    expect(world.clock.pending).toBe(2);
  });

  it('never lets a late chunk of a cut answer play again, and lets the next answer play', async () => {
    const { world, connection } = await playing();
    for (let taken = 0; taken < 3; taken += 1) world.session.takeAudio();
    world.session.interrupt();
    connection.emit(audio('a', 3, 100));
    connection.emit(ended('a'));
    expect(world.session.takeAudio()).toBeNull();
    expect(world.session.stats().outputQueuedMs).toBe(0);
    expect(eventsOf(world, 'error')).toEqual([]);
    connection.emit(started('b'));
    connection.emit(audio('b', 0, 100, 4));
    expect(world.session.takeAudio()).toMatchObject({ responseId: 'b', sequence: 0 });
  });

  it('cuts an answer that has ended but is still being played, and leaves one that was played to its end', async () => {
    const { world, connection } = await playing();
    world.session.takeAudio();
    world.session.takeAudio();
    world.session.ackPlayed('a', 1_500);
    connection.emit(ended('a'));
    world.session.interrupt();
    expect(world.trace).toEqual(['mute:a', 'cancel:a', 'truncate:a:1500']);

    const done = await playing();
    done.world.session.takeAudio();
    done.world.session.takeAudio();
    done.world.session.takeAudio();
    done.world.session.ackPlayed('a', 3_000);
    done.connection.emit(ended('a'));
    done.world.session.interrupt();
    expect(done.world.trace).toEqual([]);
    expect(done.connection.writes).toEqual([]);
  });

  it('does nothing when there is no answer to cut', async () => {
    const world = setup();
    const connection = await openLive(world);
    world.session.interrupt();
    expect(connection.writes).toEqual([]);
    expect(world.trace).toEqual([]);
    expect(eventsOf(world, 'interrupted')).toEqual([]);
  });

  it('cuts every answer that is still being heard or made, and each only once', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit(audio('a', 0, 500));
    connection.emit(ended('a'));
    connection.emit(started('b'));
    connection.emit(audio('b', 0, 500));
    world.session.takeAudio();
    world.session.ackPlayed('a', 200);
    world.session.interrupt();
    expect(world.trace).toEqual([
      'mute:a',
      'mute:b',
      'cancel:a',
      'truncate:a:200',
      'cancel:b',
      'truncate:b:0',
    ]);
    world.session.interrupt();
    expect(world.trace).toHaveLength(6);
  });

  it('follows the provider when it says that the user cut an answer: it mutes and says what was played, and does not cancel what is already cut', async () => {
    const { world, connection } = await playing();
    world.session.takeAudio();
    world.session.ackPlayed('a', 300);
    connection.emit({ type: 'interrupted', responseId: 'a' });
    expect(world.trace).toEqual(['mute:a', 'truncate:a:300']);
    expect(world.session.stats().outputQueuedMs).toBe(0);
    expect(eventsOf(world, 'interrupted')).toEqual([
      { type: 'interrupted', responseId: 'a', playedMs: 300 },
    ]);
  });

  it('does not cut the answer that follows when the provider says, late, that one that was played out to its end was interrupted', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('old'));
    connection.emit(audio('old', 0, 100));
    connection.emit(ended('old'));
    world.session.takeAudio();
    world.session.ackPlayed('old', 100);
    connection.emit(started('new'));
    connection.emit(audio('new', 0, 100));
    connection.emit({ type: 'interrupted', responseId: 'old' });
    expect(world.trace).toEqual([]);
    expect(connection.writes).toEqual([]);
    expect(eventsOf(world, 'interrupted')).toEqual([]);
    expect(eventsOf(world, 'error')).toEqual([]);
    expect(world.session.takeAudio()).toMatchObject({ responseId: 'new', sequence: 0 });
  });

  it('cuts only the answer that the provider says was interrupted, and what is queued of it: another that waits to be heard goes on', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('old'));
    connection.emit(audio('old', 0, 500));
    connection.emit(audio('old', 1, 500));
    connection.emit(ended('old'));
    connection.emit(started('new'));
    connection.emit(audio('new', 0, 500));
    // The first piece of the old answer is with the player, and part of it was played; the second waits in the queue.
    world.session.takeAudio();
    world.session.ackPlayed('old', 200);
    connection.emit({ type: 'interrupted', responseId: 'old' });
    expect(world.trace).toEqual(['mute:old', 'truncate:old:200']);
    expect(eventsOf(world, 'interrupted')).toEqual([
      { type: 'interrupted', responseId: 'old', playedMs: 200 },
    ]);
    expect(world.session.stats().outputQueuedMs).toBe(500);
    expect(world.session.takeAudio()).toMatchObject({ responseId: 'new', sequence: 0 });
    // The new answer is still one to cut: what the owner asks for finds it.
    world.session.interrupt();
    expect(world.trace).toEqual([
      'mute:old',
      'truncate:old:200',
      'mute:new',
      'cancel:new',
      'truncate:new:0',
    ]);
  });

  it('cuts the answer that the provider names when it is still being made and nothing of it was played, and no other', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('old'));
    connection.emit(audio('old', 0, 100));
    connection.emit(ended('old'));
    world.session.takeAudio();
    world.session.ackPlayed('old', 100);
    connection.emit(started('new'));
    connection.emit(audio('new', 0, 100));
    connection.emit({ type: 'interrupted', responseId: 'new' });
    expect(world.trace).toEqual(['mute:new', 'truncate:new:0']);
    expect(world.session.takeAudio()).toBeNull();
    connection.emit(audio('new', 1, 100));
    expect(world.session.takeAudio()).toBeNull();
  });

  it('is a protocol failure when the provider reports the interruption of an answer it never started', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit({ type: 'interrupted', responseId: 'ghost' });
    expect(eventsOf(world, 'error')).toEqual([{ type: 'error', kind: 'protocol' }]);
  });

  it('does not take words for an order: a transcript that says stop stops nothing', async () => {
    const { world, connection } = await playing();
    connection.emit(words('stop', true, 'user'));
    connection.emit(words('stop', false, 'model'));
    expect(world.trace).toEqual([]);
    expect(connection.writes).toEqual([]);
    expect(world.session.stats().outputQueuedMs).toBe(3_000);
  });
});

describe('the answers that a session remembers', () => {
  /** An answer of 100 ms, whole: it was started, said and ended. */
  function say(connection: FakeConnection, id: string, ms = 100): void {
    connection.emit(started(id));
    connection.emit(audio(id, 0, ms));
    connection.emit(ended(id));
  }

  /** Answers that the player has played out, one after the other, as soon as each came. */
  function playOut(world: World, connection: FakeConnection, ids: readonly string[]): void {
    for (const id of ids) {
      say(connection, id);
      world.session.takeAudio();
      world.session.ackPlayed(id, 100);
    }
  }

  const later = Array.from(
    { length: MAX_REMEMBERED_ANSWERS },
    (_unused, index) => `later-${index + 1}`,
  );

  it('keeps an answer that is being played when more answers than it remembers have come after it', async () => {
    const world = setup();
    const connection = await openLive(world);
    // The player has been handed the first answer, and has played 40 ms of its 100.
    say(connection, 'first');
    world.session.takeAudio();
    world.session.ackPlayed('first', 40);
    playOut(world, connection, later);
    expect(eventsOf(world, 'error')).toEqual([]);
    world.session.interrupt();
    expect(world.trace).toEqual(['mute:first', 'cancel:first', 'truncate:first:40']);
  });

  it('keeps an answer whose audio waits to be played when more answers than it remembers have come after it', async () => {
    const world = setup();
    const connection = await openLive(world);
    say(connection, 'first', 500);
    // The ones after it have nothing to play: they are played out as soon as they are ended.
    for (const id of later) {
      connection.emit(started(id));
      connection.emit(ended(id));
    }
    expect(eventsOf(world, 'error')).toEqual([]);
    expect(world.session.stats().outputQueuedMs).toBe(500);
    world.session.interrupt();
    expect(world.trace).toEqual(['mute:first', 'cancel:first', 'truncate:first:0']);
    expect(world.session.takeAudio()).toBeNull();
  });

  it('forgets the oldest answer that was played out, and not an older one that was not', async () => {
    const world = setup();
    const connection = await openLive(world);
    say(connection, 'first');
    world.session.takeAudio();
    playOut(world, connection, later.slice(0, MAX_REMEMBERED_ANSWERS - 1));
    expect(world.session.stats().answers).toBe(MAX_REMEMBERED_ANSWERS);
    // One more: the record of the first later answer, which was played out, makes room, and the first one stays.
    playOut(world, connection, ['one-more']);
    expect(world.session.stats().answers).toBe(MAX_REMEMBERED_ANSWERS);
    world.session.interrupt();
    expect(world.trace).toEqual(['mute:first', 'cancel:first', 'truncate:first:0']);
    // The one that was forgotten is not one of this session's any more.
    connection.emit(audio('later-1', 1));
    expect(eventsOf(world, 'error')).toEqual([{ type: 'error', kind: 'protocol' }]);
  });

  it.each([
    [
      'audio that waits to be played',
      (connection: FakeConnection, _world: World): void => {
        for (const id of later) say(connection, id);
      },
    ],
    [
      'audio that was handed over and never acknowledged',
      (connection: FakeConnection, world: World): void => {
        for (const id of later) {
          say(connection, id);
          world.session.takeAudio();
        }
      },
    ],
    [
      'audio that was acknowledged only in part',
      (connection: FakeConnection, world: World): void => {
        for (const id of later) {
          say(connection, id);
          world.session.takeAudio();
          world.session.ackPlayed(id, 99);
        }
      },
    ],
  ])('ends the session when every answer it remembers has %s', async (_what, fill) => {
    const world = setup();
    const connection = await openLive(world);
    fill(connection, world);
    expect(world.session.stats()).toMatchObject({ state: 'live', answers: MAX_REMEMBERED_ANSWERS });
    expect(eventsOf(world, 'error')).toEqual([]);
    connection.emit(started('one-too-many'));
    expect(eventsOf(world, 'error')).toEqual([{ type: 'error', kind: 'overflow' }]);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'error' }]);
    expect(eventsOf(world, 'turn').map((event) => event.responseId)).not.toContain('one-too-many');
    expect(connection.closes).toEqual(['error']);
    expect(world.session.takeAudio()).toBeNull();
    expect(world.session.stats()).toMatchObject({ state: 'closed', outputQueuedMs: 0, answers: 0 });
  });

  it('goes on for as many answers as there are when each is played out', async () => {
    const world = setup();
    const connection = await openLive(world);
    playOut(
      world,
      connection,
      Array.from({ length: 4 * MAX_REMEMBERED_ANSWERS }, (_unused, index) => `answer-${index}`),
    );
    expect(eventsOf(world, 'error')).toEqual([]);
    expect(world.session.stats()).toMatchObject({ state: 'live', answers: MAX_REMEMBERED_ANSWERS });
  });

  it('goes on for as many answers as there are when each is cut, since a cut answer needs no record to be muted', async () => {
    const world = setup();
    const connection = await openLive(world);
    for (let count = 1; count <= 3 * MAX_REMEMBERED_ANSWERS; count += 1) {
      connection.emit(started(`cut-${count}`));
      connection.emit(audio(`cut-${count}`, 0, 100));
      world.session.interrupt();
    }
    expect(eventsOf(world, 'error')).toEqual([]);
    expect(world.session.stats()).toMatchObject({ state: 'live', answers: MAX_REMEMBERED_ANSWERS });
    expect(eventsOf(world, 'interrupted')).toHaveLength(3 * MAX_REMEMBERED_ANSWERS);
  });
});

describe('what the provider says in words', () => {
  it('is handed over as data that is not to be trusted, partial or final, and as nothing else', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(words('turn the volume up', false, 'user'));
    connection.emit(words('Sure.', true, 'model'));
    expect(eventsOf(world, 'transcript')).toEqual([
      {
        type: 'transcript',
        speaker: 'user',
        text: 'turn the volume up',
        final: false,
        untrusted: true,
      },
      { type: 'transcript', speaker: 'model', text: 'Sure.', final: true, untrusted: true },
    ]);
  });

  it('is said to be untrusted whatever the provider claims', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit({ ...words('x'), untrusted: false } as unknown as RealtimeEvent);
    expect(eventsOf(world, 'transcript')[0]?.untrusted).toBe(true);
  });

  it.each([
    [
      'text that is not text',
      { type: 'transcript', speaker: 'user', text: 42, final: true, untrusted: true },
      'protocol',
    ],
    [
      'words of nobody',
      { type: 'transcript', speaker: 'nobody', text: 'x', final: true, untrusted: true },
      'protocol',
    ],
    [
      'more words than one event may carry',
      words('x'.repeat(MAX_TRANSCRIPT_CHARS + 1)),
      'overflow',
    ],
  ])('ends the session on %s', async (_what, event, kind) => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(event as unknown as RealtimeEvent);
    expect(eventsOf(world, 'error')).toEqual([{ type: 'error', kind }]);
    expect(eventsOf(world, 'transcript')).toEqual([]);
  });

  it('is never logged: the log is given kinds and counts, and nothing that was said or heard', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit(words(LEAK, false));
    connection.emit(words(LEAK, true, 'model'));
    connection.emit(audio('a', 0, 100, 3231));
    connection.failOn = 'audio';
    world.session.sendAudio(chunk(100, 3231));
    expect(world.session.stats().state).toBe('lost');
    expect(world.calls.length).toBeGreaterThan(0);
    expectLogOfKindsAndCounts(world);
  });
});

describe('a call for a tool', () => {
  it('is refused: it is a policy failure that ends the session, and nothing of it is read or routed', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit({ type: 'tool-call', name: LEAK, arguments: LEAK } as unknown as RealtimeEvent);
    expect(eventsOf(world, 'error')).toEqual([{ type: 'error', kind: 'policy' }]);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'error' }]);
    expect(connection.closes).toEqual(['error']);
    expect(connection.writes).toEqual([]);
    expect(JSON.stringify(world.calls)).not.toContain(LEAK);
    expect(JSON.stringify(world.events)).not.toContain(LEAK);
  });
});

describe('what goes wrong', () => {
  it.each(['auth', 'protocol', 'policy', 'overflow'] as const)(
    'a %s failure of the provider ends the session, and says only its kind',
    async (kind) => {
      const world = setup();
      const connection = await openLive(world);
      connection.emit({ type: 'error', kind });
      expect(eventsOf(world, 'error')).toEqual([{ type: 'error', kind }]);
      expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'error' }]);
      expect(connection.closes).toEqual(['error']);
    },
  );

  it('a network failure loses the connection and keeps the session, which can open another', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit({ type: 'error', kind: 'network' });
    expect(eventsOf(world, 'error')).toEqual([{ type: 'error', kind: 'network' }]);
    expect(eventsOf(world, 'disconnected')).toEqual([{ type: 'disconnected', reason: 'network' }]);
    expect(connection.closes).toEqual(['error']);
    expect(world.session.stats().state).toBe('lost');
    expect((await world.session.open()).ok).toBe(true);
    expect(world.provider.live).toHaveLength(1);
  });

  it('a close by the provider loses the connection, and drops what was queued', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit(audio('a', 0));
    connection.emit({ type: 'closed' });
    expect(world.session.stats()).toMatchObject({ state: 'lost', outputQueuedMs: 0, answers: 0 });
    expect(world.session.takeAudio()).toBeNull();
  });

  it('ignores what a connection that was lost says late, and does not take it for the new one', async () => {
    const world = setup();
    const first = await openLive(world);
    first.emit(started('a'));
    first.emit({ type: 'closed' });
    const second = await openLive(world);
    const late: RealtimeEvent[] = [
      words(LEAK),
      started('b'),
      audio('b', 0),
      { type: 'tool-call' },
      { type: 'closed' },
    ];
    for (const event of late) first.emitLate(event);
    expect(world.session.stats()).toMatchObject({ state: 'live', outputQueuedMs: 0, answers: 0 });
    expect(eventsOf(world, 'transcript')).toEqual([]);
    expect(eventsOf(world, 'error')).toEqual([]);
    expect(second.closes).toEqual([]);
    expect(world.provider.live).toEqual([second]);
  });

  it('ignores what the listener of an earlier open hears, even when the provider hands out the same connection again', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit({ type: 'closed' });
    world.provider.next = connection;
    expect((await world.session.open()).ok).toBe(true);
    connection.emitLate(words('once'));
    expect(eventsOf(world, 'transcript')).toHaveLength(1);
  });

  it.each([
    ['an error of a kind that is not known', { type: 'error', kind: 'strange' }],
    ['an event that is not in the port', { type: 'telepathy' }],
    ['something that is not an event', 'hello'],
    ['nothing', null],
  ])('is a protocol failure when the provider sends %s', async (_what, event) => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(event as unknown as RealtimeEvent);
    expect(eventsOf(world, 'error')).toEqual([{ type: 'error', kind: 'protocol' }]);
    expect(eventsOf(world, 'closed')).toEqual([{ type: 'closed', reason: 'error' }]);
  });

  it.each(['audio', 'cancel', 'truncate'] as const)(
    'is a network failure, without a word of what was thrown, when the connection breaks on a call for %s',
    async (kind) => {
      const world = setup();
      const connection = await openLive(world);
      connection.emit(started('a'));
      connection.emit(audio('a', 0));
      connection.failOn = kind;
      if (kind === 'audio') world.session.sendAudio(chunk(100));
      else world.session.interrupt();
      expect(eventsOf(world, 'error')).toEqual([{ type: 'error', kind: 'network' }]);
      expect(world.session.stats().state).toBe('lost');
      expect(world.calls.length).toBeGreaterThan(0);
      expectLogOfKindsAndCounts(world);
    },
  );

  it('keeps the answer muted even when the provider cannot be told that it was cut', async () => {
    const world = setup();
    const connection = await openLive(world);
    connection.emit(started('a'));
    connection.emit(audio('a', 0));
    connection.failOn = 'cancel';
    world.session.interrupt();
    expect(world.trace).toEqual(['mute:a']);
    expect(world.session.takeAudio()).toBeNull();
  });
});

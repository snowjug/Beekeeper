/**
 * What the tests of the real-time session share: a clock that the test moves, a provider and a connection that play what the
 * test tells them to and remember everything they were told, and a world that puts a session on them.
 */
import { expect } from 'vitest';
import type { Logger } from '@shared/logger';
import {
  createRealtimeSession,
  type RealtimeClock,
  type RealtimeSession,
  type RealtimeSessionEvent,
  type TimerHandle,
} from '@main/ai/realtime/session';
import {
  CHUNK_MS,
  DEFAULT_AUDIO_FORMAT,
  type AudioFormat,
  type CloseReason,
  type RealtimeConnection,
  type RealtimeEvent,
  type RealtimeOptions,
  type RealtimeProvider,
} from '@main/ai/realtime/types';

/** Words that are in the audio and in what a provider throws: they must never turn up in a log. */
export const LEAK = 'LEAKED-WORDS-1f3a';

export class FakeClock implements RealtimeClock {
  private current = 1_000_000;
  private nextId = 1;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();

  now(): number {
    return this.current;
  }

  setTimeout(callback: () => void, ms: number): number {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.set(id, { at: this.current + ms, callback });
    return id;
  }

  clearTimeout(handle: TimerHandle): void {
    if (typeof handle === 'number') this.timers.delete(handle);
  }

  /** Time passes, and every timer that is due runs at its own moment, earliest first. */
  advance(ms: number): void {
    const target = this.current + ms;
    for (let fired = 0; ; fired += 1) {
      // A timer that sets itself again with no time to wait would never let the clock go on.
      if (fired > 1_000) {
        throw new Error('a timer sets itself again and again without time passing');
      }
      let due: { id: number; at: number; callback: () => void } | undefined;
      for (const [id, timer] of this.timers) {
        if (timer.at <= target && (due === undefined || timer.at < due.at)) due = { id, ...timer };
      }
      if (due === undefined) break;
      this.timers.delete(due.id);
      this.current = Math.max(this.current, due.at);
      due.callback();
    }
    this.current = target;
  }

  /** Time passes and no timer runs: a process that is throttled, or asleep. */
  skip(ms: number): void {
    this.current += ms;
  }

  get pending(): number {
    return this.timers.size;
  }
}

export type Write =
  | { kind: 'audio'; samples: Int16Array; accepted: boolean }
  | { kind: 'cancel'; responseId: string }
  | { kind: 'truncate'; responseId: string; playedMs: number };

type Listener = (event: RealtimeEvent) => void;

export class FakeConnection implements RealtimeConnection {
  /** Everything that was sent to the provider, in order, also after the connection was closed. */
  readonly writes: Write[] = [];
  readonly closes: CloseReason[] = [];
  /** The transport is full: audio is refused. */
  stalled = false;
  /** The next call of this kind throws an error that carries the leak. */
  failOn: Write['kind'] | null = null;
  private readonly listeners = new Set<Listener>();
  private readonly everRegistered: Listener[] = [];
  private held: RealtimeEvent[] = [];

  constructor(
    readonly format: AudioFormat,
    private readonly trace: string[],
  ) {}

  get closed(): boolean {
    return this.closes.length > 0;
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

  sendAudio(samples: Int16Array): boolean {
    if (this.failOn === 'audio') throw new Error(`the transport broke: ${LEAK}`);
    const accepted = !this.stalled;
    this.writes.push({ kind: 'audio', samples, accepted });
    return accepted;
  }

  cancelResponse(responseId: string): void {
    if (this.failOn === 'cancel') throw new Error(`the transport broke: ${LEAK}`);
    this.writes.push({ kind: 'cancel', responseId });
    this.trace.push(`cancel:${responseId}`);
  }

  truncate(responseId: string, playedMs: number): void {
    if (this.failOn === 'truncate') throw new Error(`the transport broke: ${LEAK}`);
    this.writes.push({ kind: 'truncate', responseId, playedMs });
    this.trace.push(`truncate:${responseId}:${playedMs}`);
  }

  close(reason: CloseReason): void {
    this.closes.push(reason);
  }

  onEvent(listener: Listener): () => void {
    this.listeners.add(listener);
    this.everRegistered.push(listener);
    const held = this.held;
    this.held = [];
    for (const event of held) listener(event);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** What the provider says, to whoever listens now. */
  emit(event: RealtimeEvent): void {
    if (this.listeners.size === 0) {
      this.held.push(event);
      return;
    }
    for (const listener of [...this.listeners]) listener(event);
  }

  /** What a provider says after it was told to stop: it reaches a listener that was already given up on. */
  emitLate(event: RealtimeEvent): void {
    for (const listener of this.everRegistered) listener(event);
  }

  get audioValues(): number[] {
    return this.writes.flatMap((write) => (write.kind === 'audio' ? [write.samples[0] ?? 0] : []));
  }
}

export class FakeProvider implements RealtimeProvider {
  readonly connections: FakeConnection[] = [];
  readonly opens: Array<{ options: RealtimeOptions; signal: AbortSignal }> = [];
  /** What this provider negotiates instead of what it was asked for. */
  negotiated: AudioFormat | null = null;
  /** Whether an open answers at once, when the test says so, or fails with what is given here. */
  mode: 'now' | 'later' | { reject: Error } = 'now';
  /** What this provider hands out at the next open instead of a new connection: one that it already gave. */
  next: FakeConnection | null = null;
  private readonly pending: Array<{
    options: RealtimeOptions;
    resolve: (connection: FakeConnection) => void;
    reject: (error: Error) => void;
  }> = [];

  constructor(
    readonly local: boolean,
    private readonly trace: string[],
  ) {}

  open(options: RealtimeOptions, signal: AbortSignal): Promise<RealtimeConnection> {
    this.opens.push({ options, signal });
    if (this.next !== null) {
      const again = this.next;
      this.next = null;
      return Promise.resolve(again);
    }
    if (typeof this.mode === 'object') return Promise.reject(this.mode.reject);
    if (this.mode === 'now') return Promise.resolve(this.make(options));
    return new Promise<FakeConnection>((resolve, reject) => {
      this.pending.push({ options, resolve, reject });
    });
  }

  /** The open that was held back arrives. */
  deliver(): FakeConnection {
    const next = this.pending.shift();
    if (next === undefined) throw new Error('no open is waiting');
    const connection = this.make(next.options);
    next.resolve(connection);
    return connection;
  }

  /** The open that was held back fails. */
  fail(error: Error): void {
    const next = this.pending.shift();
    if (next === undefined) throw new Error('no open is waiting');
    next.reject(error);
  }

  /** The connections that were opened and not closed. */
  get live(): FakeConnection[] {
    return this.connections.filter((connection) => !connection.closed);
  }

  /** How many opens are held back. */
  get waiting(): number {
    return this.pending.length;
  }

  private make(options: RealtimeOptions): FakeConnection {
    const connection = new FakeConnection(this.negotiated ?? options.format, this.trace);
    this.connections.push(connection);
    return connection;
  }
}

export interface World {
  clock: FakeClock;
  provider: FakeProvider;
  /** What the settings say right now: the session asks again whenever it writes. */
  policy: { consent: boolean; localOnly: boolean };
  /** What the logger was given, call by call. */
  calls: unknown[][];
  /** The order in which the answer was muted, cancelled and truncated. */
  trace: string[];
  session: RealtimeSession;
  events: RealtimeSessionEvent[];
}

export function setup(
  options: {
    local?: boolean;
    consent?: boolean;
    localOnly?: boolean;
    /** What the owner does when an answer is muted: the world records the call whatever this does. */
    onInterrupt?: (responseId: string) => void;
  } = {},
): World {
  const clock = new FakeClock();
  const trace: string[] = [];
  const provider = new FakeProvider(options.local ?? true, trace);
  const policy = { consent: options.consent ?? true, localOnly: options.localOnly ?? false };
  const calls: unknown[][] = [];
  const record = (...args: unknown[]): void => {
    calls.push(args);
  };
  const logger: Logger = { debug: record, info: record, warn: record, error: record };
  const session = createRealtimeSession({
    provider,
    allowed: () => ({ ...policy }),
    clock,
    logger,
    onInterrupt: (responseId) => {
      trace.push(`mute:${responseId}`);
      options.onInterrupt?.(responseId);
    },
  });
  const events: RealtimeSessionEvent[] = [];
  session.onEvent((event) => events.push(event));
  return { clock, provider, policy, calls, trace, session, events };
}

/** Lets what is waiting on a promise run. */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

/** Opens the session on a connection that answers at once, and returns that connection. */
export async function openLive(world: World): Promise<FakeConnection> {
  const result = await world.session.open();
  expect(result.ok).toBe(true);
  const connection = world.provider.connections.at(-1);
  if (connection === undefined) throw new Error('the provider opened no connection');
  return connection;
}

/** A chunk of audio of `ms` milliseconds whose samples all say `value`. */
export function chunk(
  ms: number,
  value = 1,
  rate: number = DEFAULT_AUDIO_FORMAT.sampleRate,
): Int16Array {
  return new Int16Array(Math.round((ms * rate) / 1000)).fill(value);
}

export const started = (responseId: string): RealtimeEvent => ({
  type: 'turn',
  phase: 'started',
  responseId,
});

export const ended = (responseId: string): RealtimeEvent => ({
  type: 'turn',
  phase: 'ended',
  responseId,
});

export const audio = (
  responseId: string,
  sequence: number,
  ms = CHUNK_MS,
  value = 1,
): RealtimeEvent => ({
  type: 'audio',
  responseId,
  sequence,
  samples: chunk(ms, value),
  durationMs: ms,
});

export const words = (
  text: string,
  final = true,
  speaker: 'user' | 'model' = 'user',
): RealtimeEvent => ({ type: 'transcript', speaker, text, final, untrusted: true });

export function eventsOf<T extends RealtimeSessionEvent['type']>(
  world: World,
  type: T,
): Array<Extract<RealtimeSessionEvent, { type: T }>> {
  return world.events.filter(
    (event): event is Extract<RealtimeSessionEvent, { type: T }> => event.type === type,
  );
}

/** What the logger was given is a kind or a count: a string or a number, never an object, an error, audio or words. */
export function expectLogOfKindsAndCounts(world: World): void {
  expect(JSON.stringify(world.calls)).not.toContain(LEAK);
  for (const argument of world.calls.flat()) {
    expect(['string', 'number']).toContain(typeof argument);
  }
}

/**
 * A session of real-time speech, on any provider of the port (types.ts): the one place that holds every rule about it, so that
 * a provider cannot break one. It starts only when the user turned it on and the setting that keeps questions on this PC
 * allows that provider; it holds bounded memory in both directions, never replays what the microphone said; it ends by itself
 * after a time that nothing but the user can put off; it is switched off by `revoke` at once, and then writes nothing and hears
 * nothing; an interruption cuts one answer and nothing else; what a provider says in words is data and is never acted on, and a
 * call of a tool is refused. The log is given kinds and counts, never audio and never words.
 *
 * The state is moved by calls from the owner and by events from the connection, and every move that makes older work out of
 * date (a new open, the loss of the connection, the end of the session) counts an epoch: what comes back from before it, a
 * connection that arrives late or an event of one that was given up on, finds the epoch changed and is let go.
 */
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import {
  DEFAULT_AUDIO_FORMAT,
  IDLE_TIMEOUT_MS,
  MAX_BUFFERED_INPUT_MS,
  MAX_CHUNK_MS,
  MAX_INPUT_AGE_MS,
  MAX_QUEUED_OUTPUT_MS,
  MAX_REMEMBERED_ANSWERS,
  MAX_SESSION_MS,
  MAX_TRANSCRIPT_CHARS,
  REALTIME_ERROR_KINDS,
  RealtimeFailure,
  type AudioFormat,
  type CloseReason,
  type RealtimeConnection,
  type RealtimeErrorKind,
  type RealtimeEvent,
  type RealtimeProvider,
  type RevokeReason,
} from './types';

export type TimerHandle = number | object;

/** Time, as the session is given it: a test moves it, and nothing of the page (no animation frame) is in it. */
export interface RealtimeClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

export interface RealtimeSessionDeps {
  provider: RealtimeProvider;
  /**
   * What the settings say right now, asked again whenever something is written. `consent` is the explicit turning on of this
   * session by the user; `localOnly` is the setting that keeps questions on this PC (true: it is on).
   */
  allowed: () => { localOnly: boolean; consent: boolean };
  clock: RealtimeClock;
  logger: Logger;
  /** The owner mutes its own player: called at once, before anything else is done, for each answer that is cut. */
  onInterrupt: (responseId: string) => void;
}

export interface OpenOptions {
  /** What the owner can send and play. */
  format?: AudioFormat;
}

export type OpenRefusal = 'not-activated' | 'local-only' | 'busy' | 'closed' | 'expired';

export type OpenResult =
  | { ok: true; format: AudioFormat }
  /** Refused: nothing was sent. */
  | { ok: false; reason: OpenRefusal }
  | { ok: false; reason: 'failed'; kind: RealtimeErrorKind };

/** A piece of the audio of an answer, to be played. */
export interface OutputChunk {
  responseId: string;
  sequence: number;
  samples: Int16Array;
  /** What the samples hold, at the negotiated rate. */
  durationMs: number;
}

export type DiscardCause = 'full' | 'old' | 'stalled' | 'oversize' | 'format';

export type RealtimeSessionEvent =
  /** Words of the user or of the model. Data: shown, never obeyed, never sent anywhere by the session. */
  | { type: 'transcript'; speaker: 'user' | 'model'; text: string; final: boolean; untrusted: true }
  /** Audio of an answer is waiting: it is taken with `takeAudio`. */
  | { type: 'audio'; responseId: string; queuedMs: number }
  | { type: 'turn'; phase: 'started' | 'ended'; responseId: string }
  /** An answer was cut. `playedMs` is how much of it was played, as far as the player said. */
  | { type: 'interrupted'; responseId: string; playedMs: number }
  /** Audio was discarded, and how much so far. */
  | {
      type: 'overflow';
      side: 'input' | 'output';
      cause: DiscardCause;
      discardedMs: number;
      totalDiscardedMs: number;
    }
  | { type: 'error'; kind: RealtimeErrorKind }
  /** The connection is gone and the session is not: the owner may open another. */
  | { type: 'disconnected'; reason: 'network' | 'provider-closed' }
  | { type: 'closed'; reason: CloseReason };

export interface SessionStats {
  state: 'idle' | 'opening' | 'live' | 'lost' | 'closed';
  inputQueuedMs: number;
  outputQueuedMs: number;
  discardedInputMs: number;
  discardedOutputMs: number;
  /** How many answers are remembered. */
  answers: number;
}

export interface RealtimeSession {
  /** Opens a connection. Refused, with nothing sent, unless the user turned it on and the settings allow the provider. */
  open(options?: OpenOptions): Promise<OpenResult>;
  /**
   * Audio of the microphone: at the rate that was asked for in `open` until the connection is live, then at the rate that
   * `open` gave. While the connection opens it waits, within a cap, and is sent only if it is still recent; once it is live,
   * what the connection cannot take is dropped. Audio is never replayed: not after a stall and not on another connection.
   */
  sendAudio(samples: Int16Array): void;
  /** The next piece of audio to play, or null. */
  takeAudio(): OutputChunk | null;
  /**
   * The player says how much of an answer it has played so far (a total, in milliseconds of that answer). Its last word on
   * an answer is the total that it was handed: an answer that was not played out to the end is still one to cut, and is
   * remembered, as far as the session can remember it (see `MAX_REMEMBERED_ANSWERS`).
   */
  ackPlayed(responseId: string, playedMs: number): void;
  /** Cuts the answers that are still heard or made, and nothing else. */
  interrupt(): void;
  /** The user did something on purpose: the idle time starts again. Nothing else may call it. */
  touch(): void;
  /** The user switched it off, or the setting that keeps questions on this PC was switched on, or the window was hidden. */
  revoke(reason: RevokeReason): void;
  /** The owner ends it. */
  close(): void;
  onEvent(listener: (event: RealtimeSessionEvent) => void): () => void;
  stats(): SessionStats;
}

type State = SessionStats['state'];
type Listener = (event: RealtimeSessionEvent) => void;

interface Answer {
  id: string;
  state: 'active' | 'ended' | 'cancelled';
  nextSequence: number;
  /** Samples of it that wait in the queue. */
  queuedSamples: number;
  /** Milliseconds of it that were handed to the player, and that the player said it played. */
  handedMs: number;
  playedMs: number;
}

interface QueuedInput {
  samples: Int16Array;
  at: number;
}

const isErrorKind = (value: unknown): value is RealtimeErrorKind =>
  REALTIME_ERROR_KINDS.some((kind) => kind === value);

/** What the log of a session says, each a fixed text: it is given these, and kinds and counts, and nothing else. */
type NotePhrase = 'could not open' | 'opened' | 'closed' | 'disconnected' | 'failed';

const usableFormat = (format: unknown): format is AudioFormat => {
  if (typeof format !== 'object' || format === null) return false;
  const { encoding, channels, sampleRate } = format as Partial<AudioFormat>;
  return (
    encoding === 'pcm16' &&
    channels === 1 &&
    typeof sampleRate === 'number' &&
    Number.isInteger(sampleRate) &&
    sampleRate >= 8_000 &&
    sampleRate <= 96_000
  );
};

const msOf = (samples: number, rate: number): number => (samples * 1000) / rate;
const samplesIn = (ms: number, rate: number): number => Math.floor((ms * rate) / 1000);
const validId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= 128;

/**
 * Whether an answer may still be heard, or has audio that waits to be played: what an interruption has to cut. A record
 * of any other answer (one that was played out as far as it was handed over, or that was cut already) is not needed to
 * mute or to truncate anything, and is the only kind that may be forgotten.
 */
const unfinished = (answer: Answer): boolean =>
  answer.state !== 'cancelled' &&
  (answer.state === 'active' || answer.queuedSamples > 0 || answer.playedMs < answer.handedMs);

class Session implements RealtimeSession {
  private state: State = 'idle';
  private epoch = 0;
  private connection: RealtimeConnection | null = null;
  private unsubscribe: (() => void) | null = null;
  private opening: AbortController | null = null;
  private requested: AudioFormat = DEFAULT_AUDIO_FORMAT;
  private format: AudioFormat = DEFAULT_AUDIO_FORMAT;
  private input: QueuedInput[] = [];
  private inputSamples = 0;
  private output: Array<{ chunk: OutputChunk; answerId: string }> = [];
  private outputSamples = 0;
  private answers: Answer[] = [];
  private discardedInputMs = 0;
  private discardedOutputMs = 0;
  private sessionEndsAt: number | null = null;
  private idleEndsAt: number | null = null;
  private sessionTimer: TimerHandle | null = null;
  private idleTimer: TimerHandle | null = null;
  private readonly listeners = new Set<Listener>();

  constructor(private readonly deps: RealtimeSessionDeps) {}

  onEvent(listener: Listener): () => void {
    if (this.state === 'closed') return () => undefined;
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  stats(): SessionStats {
    return {
      state: this.state,
      inputQueuedMs: msOf(this.inputSamples, this.requested.sampleRate),
      outputQueuedMs: msOf(this.outputSamples, this.format.sampleRate),
      discardedInputMs: this.discardedInputMs,
      discardedOutputMs: this.discardedOutputMs,
      answers: this.answers.length,
    };
  }

  // ---- opening ---------------------------------------------------------------------------------------------------------

  async open(options: OpenOptions = {}): Promise<OpenResult> {
    if (this.state === 'closed') return { ok: false, reason: 'closed' };
    if (!this.alive()) return { ok: false, reason: 'expired' };
    if (this.state === 'opening' || this.state === 'live') return { ok: false, reason: 'busy' };
    const allowed = this.deps.allowed();
    if (!allowed.consent) return { ok: false, reason: 'not-activated' };
    if (allowed.localOnly && !this.deps.provider.local) return { ok: false, reason: 'local-only' };

    this.state = 'opening';
    this.epoch += 1;
    const mine = this.epoch;
    this.requested = usableFormat(options.format) ? options.format : DEFAULT_AUDIO_FORMAT;
    const abort = new AbortController();
    this.opening = abort;
    if (this.sessionEndsAt === null) this.startClocks();

    let connection: RealtimeConnection;
    try {
      connection = await this.deps.provider.open({ format: this.requested }, abort.signal);
    } catch (error) {
      if (this.epoch !== mine) return { ok: false, reason: 'closed' };
      const kind = error instanceof RealtimeFailure ? error.kind : 'network';
      this.opening = null;
      this.state = 'lost';
      this.clearBuffers();
      this.note('could not open', kind);
      return { ok: false, reason: 'failed', kind };
    }

    // The session may have ended, or its time run out, while the provider was opening: the connection is let go.
    if (this.epoch !== mine || !this.alive()) {
      this.closeQuietly(connection, 'stale');
      return { ok: false, reason: 'closed' };
    }
    if (!usableFormat(connection.format)) {
      this.closeQuietly(connection, 'error');
      this.fail('protocol');
      return { ok: false, reason: 'failed', kind: 'protocol' };
    }

    this.opening = null;
    this.connection = connection;
    this.format = connection.format;
    this.state = 'live';
    let stop: () => void;
    try {
      stop = connection.onEvent((event) => this.onProviderEvent(connection, mine, event));
    } catch (error) {
      // A connection that cannot be listened to is of no use, and is not left open: the session is as it is after any other
      // failure to open, and the owner may try again.
      this.deps.logger.warn(
        'Real-time speech: the connection could not be listened to',
        failureForLog(error),
      );
      if (this.connection === connection && this.epoch === mine) {
        this.connection = null;
        this.state = 'lost';
        this.clearBuffers();
      }
      this.closeQuietly(connection, 'error');
      return { ok: false, reason: 'failed', kind: 'network' };
    }
    if (this.connection === connection && this.epoch === mine) this.unsubscribe = stop;
    else this.stopListening(stop);
    if (this.epoch === mine) {
      this.note('opened', this.format.sampleRate);
      this.flushInput(connection);
    }
    return this.openOutcome();
  }

  /** Read from the state as it is now: an event that came while the connection was being set up may have ended it. */
  private openOutcome(): OpenResult {
    if (this.state === 'live') return { ok: true, format: this.format };
    return this.state === 'closed'
      ? { ok: false, reason: 'closed' }
      : { ok: false, reason: 'failed', kind: 'network' };
  }

  // ---- what goes out ---------------------------------------------------------------------------------------------------

  sendAudio(samples: Int16Array): void {
    if (!this.alive()) return;
    if (this.state !== 'opening' && this.state !== 'live') return;
    if (!(samples instanceof Int16Array) || samples.length === 0) return;
    const rate = this.state === 'live' ? this.format.sampleRate : this.requested.sampleRate;
    const ms = msOf(samples.length, rate);
    if (ms > MAX_CHUNK_MS) {
      this.discardInput(ms, 'oversize');
      return;
    }
    if (this.state === 'opening') {
      if (!this.permitted()) return;
      // What the caller says now is for the connection that is being opened, not for a later one: it waits here, within a
      // cap, and is sent only if it is still recent when the connection is live.
      this.input.push({ samples: samples.slice(), at: this.deps.clock.now() });
      this.inputSamples += samples.length;
      this.trimInput();
      return;
    }
    // A connection that cannot take a chunk now does not keep it: it is dropped, and never sent when the transport is free.
    if (this.call((connection) => connection.sendAudio(samples)) === false) {
      this.discardInput(ms, 'stalled');
    }
  }

  private trimInput(): void {
    const cap = samplesIn(MAX_BUFFERED_INPUT_MS, this.requested.sampleRate);
    let dropped = 0;
    while (this.inputSamples > cap && this.input.length > 0) {
      const oldest = this.input.shift();
      if (oldest === undefined) break;
      this.inputSamples -= oldest.samples.length;
      dropped += msOf(oldest.samples.length, this.requested.sampleRate);
    }
    if (dropped > 0) this.discardInput(dropped, 'full');
  }

  private flushInput(connection: RealtimeConnection): void {
    const waiting = this.input;
    const rate = this.requested.sampleRate;
    this.input = [];
    this.inputSamples = 0;
    const now = this.deps.clock.now();
    for (const item of waiting) {
      if (this.connection !== connection || this.state !== 'live') return;
      const ms = msOf(item.samples.length, rate);
      if (rate !== this.format.sampleRate) this.discardInput(ms, 'format');
      else if (now - item.at > MAX_INPUT_AGE_MS) this.discardInput(ms, 'old');
      else if (this.call((live) => live.sendAudio(item.samples)) === false) {
        this.discardInput(ms, 'stalled');
      }
    }
  }

  private discardInput(ms: number, cause: DiscardCause): void {
    this.discardedInputMs += ms;
    this.emit({
      type: 'overflow',
      side: 'input',
      cause,
      discardedMs: ms,
      totalDiscardedMs: this.discardedInputMs,
    });
  }

  // ---- what comes in ---------------------------------------------------------------------------------------------------

  private onProviderEvent(
    connection: RealtimeConnection,
    mine: number,
    event: RealtimeEvent,
  ): void {
    // An event of a connection that was given up on, or of an older one, is ignored whatever it says.
    if (this.connection !== connection || this.epoch !== mine || this.state !== 'live') return;
    if (!this.alive()) return;
    if (typeof event !== 'object' || event === null) {
      this.fail('protocol');
      return;
    }
    switch (event.type) {
      case 'transcript':
        this.onTranscript(event);
        return;
      case 'audio':
        this.onAudio(event);
        return;
      case 'turn':
        this.onTurn(event);
        return;
      case 'interrupted':
        this.onInterrupted(event);
        return;
      case 'tool-call':
        // Tools come later, through the Queen and Guardian only: a provider that asks for one is not trusted any more.
        this.fail('policy');
        return;
      case 'error':
        this.fail(isErrorKind(event.kind) ? event.kind : 'protocol');
        return;
      case 'closed':
        this.lose('provider-closed');
        return;
      default:
        this.fail('protocol');
    }
  }

  private onTranscript(event: Extract<RealtimeEvent, { type: 'transcript' }>): void {
    const speaker = event.speaker;
    if (
      typeof event.text !== 'string' ||
      typeof event.final !== 'boolean' ||
      (speaker !== 'user' && speaker !== 'model')
    ) {
      this.fail('protocol');
      return;
    }
    if (event.text.length > MAX_TRANSCRIPT_CHARS) {
      this.fail('overflow');
      return;
    }
    // Whatever the provider says of it, this is not to be trusted: the flag is the session's.
    this.emit({
      type: 'transcript',
      speaker,
      text: event.text,
      final: event.final,
      untrusted: true,
    });
  }

  private onTurn(event: Extract<RealtimeEvent, { type: 'turn' }>): void {
    if (!validId(event.responseId) || (event.phase !== 'started' && event.phase !== 'ended')) {
      this.fail('protocol');
      return;
    }
    const answer = this.find(event.responseId);
    if (event.phase === 'started') {
      if (answer !== undefined) {
        // A start that comes again for an answer that was cut is late; for any other it is not allowed.
        if (answer.state !== 'cancelled') this.fail('protocol');
        return;
      }
      if (this.answers.some((known) => known.state === 'active')) {
        this.fail('protocol');
        return;
      }
      // A record is forgotten only when nothing of its answer is left to cut: the audio of one that is queued or being
      // played could then no longer be muted, truncated or counted. When every record is of such an answer, the provider
      // has begun more answers than a player can have in hand, and it is not one to go on with.
      if (this.answers.length >= MAX_REMEMBERED_ANSWERS) {
        const forgotten = this.answers.findIndex((known) => !unfinished(known));
        if (forgotten < 0) {
          this.fail('overflow');
          return;
        }
        this.answers.splice(forgotten, 1);
      }
      this.answers.push({
        id: event.responseId,
        state: 'active',
        nextSequence: 0,
        queuedSamples: 0,
        handedMs: 0,
        playedMs: 0,
      });
      this.emit({ type: 'turn', phase: 'started', responseId: event.responseId });
      return;
    }
    if (answer === undefined || answer.state === 'ended') {
      this.fail('protocol');
      return;
    }
    if (answer.state === 'cancelled') return;
    answer.state = 'ended';
    this.emit({ type: 'turn', phase: 'ended', responseId: event.responseId });
  }

  private onAudio(event: Extract<RealtimeEvent, { type: 'audio' }>): void {
    const answer = this.find(event.responseId);
    if (answer === undefined) {
      this.fail('protocol');
      return;
    }
    // A chunk of an answer that was cut is late: it is dropped, and the answer never starts playing again.
    if (answer.state === 'cancelled') return;
    if (
      answer.state === 'ended' ||
      !Number.isInteger(event.sequence) ||
      event.sequence !== answer.nextSequence ||
      !(event.samples instanceof Int16Array)
    ) {
      this.fail('protocol');
      return;
    }
    const rate = this.format.sampleRate;
    const length = event.samples.length;
    // What the chunk holds is what is counted, whatever duration the provider claims for it.
    const ms = msOf(length, rate);
    if (ms > MAX_CHUNK_MS) {
      this.fail('overflow');
      return;
    }
    answer.nextSequence += 1;
    if (length === 0) return;
    this.output.push({
      chunk: {
        responseId: answer.id,
        sequence: event.sequence,
        samples: event.samples.slice(),
        durationMs: ms,
      },
      answerId: answer.id,
    });
    this.outputSamples += length;
    answer.queuedSamples += length;
    const cap = samplesIn(MAX_QUEUED_OUTPUT_MS, rate);
    let dropped = 0;
    while (this.outputSamples > cap && this.output.length > 0) {
      const oldest = this.output.shift();
      if (oldest === undefined) break;
      const size = oldest.chunk.samples.length;
      this.outputSamples -= size;
      const owner = this.find(oldest.answerId);
      if (owner !== undefined) owner.queuedSamples -= size;
      dropped += msOf(size, rate);
    }
    if (dropped > 0) {
      this.discardedOutputMs += dropped;
      this.emit({
        type: 'overflow',
        side: 'output',
        cause: 'full',
        discardedMs: dropped,
        totalDiscardedMs: this.discardedOutputMs,
      });
    }
    this.emit({ type: 'audio', responseId: answer.id, queuedMs: msOf(this.outputSamples, rate) });
  }

  private onInterrupted(event: Extract<RealtimeEvent, { type: 'interrupted' }>): void {
    const answer = validId(event.responseId) ? this.find(event.responseId) : undefined;
    if (answer === undefined) {
      this.fail('protocol');
      return;
    }
    // The provider names the answer that was interrupted: that one is cut and no other. What it says late of one that was played
    // out to its end, or cut already, is about nothing that is left to cut, and the answer that came after it is left alone.
    if (!unfinished(answer)) return;
    // The provider has cut it already: only the owner is muted, and the provider is told what was played.
    this.cut(false, [answer]);
  }

  // ---- what is played --------------------------------------------------------------------------------------------------

  takeAudio(): OutputChunk | null {
    if (!this.alive() || this.state !== 'live') return null;
    const next = this.output.shift();
    if (next === undefined) return null;
    this.outputSamples -= next.chunk.samples.length;
    const answer = this.find(next.answerId);
    if (answer !== undefined) {
      answer.queuedSamples -= next.chunk.samples.length;
      answer.handedMs += next.chunk.durationMs;
    }
    return next.chunk;
  }

  ackPlayed(responseId: string, playedMs: number): void {
    if (!this.alive() || this.state !== 'live') return;
    const answer = validId(responseId) ? this.find(responseId) : undefined;
    if (answer === undefined || answer.state === 'cancelled') return;
    if (typeof playedMs !== 'number' || !Number.isFinite(playedMs) || playedMs < 0) return;
    // Never more than what was handed over: audio that was not played is not counted, however it is acknowledged.
    answer.playedMs = Math.max(answer.playedMs, Math.min(playedMs, answer.handedMs));
  }

  interrupt(): void {
    if (!this.alive() || this.state !== 'live') return;
    this.cut(true);
  }

  /**
   * Cuts the answers that are given, or every answer that is still being heard or made: the owner is muted, what is queued of
   * them is thrown away (and nothing that is queued of another), and then the provider is told, answer by answer, to stop it
   * (unless it stopped it itself) and what was played of it. The session stays as it is: the microphone, the clocks and the
   * connection are not touched.
   */
  private cut(cancelRemote: boolean, only?: readonly Answer[]): void {
    const targets = only ?? this.answers.filter(unfinished);
    if (targets.length === 0) return;
    for (const answer of targets) this.mute(answer.id);
    const ids = new Set(targets.map((answer) => answer.id));
    this.output = this.output.filter((queued) => !ids.has(queued.answerId));
    this.outputSamples = this.output.reduce(
      (total, queued) => total + queued.chunk.samples.length,
      0,
    );
    for (const answer of targets) answer.queuedSamples = 0;
    for (const answer of targets) answer.state = 'cancelled';
    for (const answer of targets) {
      this.emit({
        type: 'interrupted',
        responseId: answer.id,
        playedMs: Math.floor(answer.playedMs),
      });
    }
    for (const answer of targets) {
      if (cancelRemote) this.call((connection) => connection.cancelResponse(answer.id));
      this.call((connection) => connection.truncate(answer.id, Math.floor(answer.playedMs)));
    }
  }

  private mute(responseId: string): void {
    try {
      this.deps.onInterrupt(responseId);
    } catch (error) {
      this.deps.logger.warn('Real-time speech: the owner failed to mute', failureForLog(error));
    }
  }

  // ---- time and the end ------------------------------------------------------------------------------------------------

  touch(): void {
    if (!this.alive() || this.idleEndsAt === null) return;
    this.idleEndsAt = this.deps.clock.now() + IDLE_TIMEOUT_MS;
    this.armClocks();
  }

  revoke(reason: RevokeReason): void {
    this.finish(reason);
  }

  close(): void {
    this.finish('ended');
  }

  /**
   * Whether the session is still within its time. Asked at every call, so that a timer that did not run (a throttled process)
   * cannot give it more time: the first call after the time is over ends it.
   */
  private alive(): boolean {
    if (this.state === 'closed') return false;
    const now = this.deps.clock.now();
    if (this.sessionEndsAt !== null && now >= this.sessionEndsAt) {
      this.finish('deadline');
      return false;
    }
    if (this.idleEndsAt !== null && now >= this.idleEndsAt) {
      this.finish('idle');
      return false;
    }
    return true;
  }

  private startClocks(): void {
    const now = this.deps.clock.now();
    this.sessionEndsAt = now + MAX_SESSION_MS;
    this.idleEndsAt = now + IDLE_TIMEOUT_MS;
    this.armClocks();
  }

  private armClocks(): void {
    this.clearTimers();
    const now = this.deps.clock.now();
    if (this.sessionEndsAt !== null) {
      this.sessionTimer = this.deps.clock.setTimeout(
        () => this.onTimer(),
        Math.max(0, this.sessionEndsAt - now),
      );
    }
    if (this.idleEndsAt !== null) {
      this.idleTimer = this.deps.clock.setTimeout(
        () => this.onTimer(),
        Math.max(0, this.idleEndsAt - now),
      );
    }
  }

  private onTimer(): void {
    // Both timers are set again from the deadlines, so that none is left behind when the session ends.
    this.clearTimers();
    if (this.alive()) this.armClocks();
  }

  private clearTimers(): void {
    if (this.sessionTimer !== null) this.deps.clock.clearTimeout(this.sessionTimer);
    if (this.idleTimer !== null) this.deps.clock.clearTimeout(this.idleTimer);
    this.sessionTimer = null;
    this.idleTimer = null;
  }

  /** The end of the session: the connection is closed at once, every buffer and timer is cleared, and nothing is written after. */
  private finish(reason: CloseReason): void {
    if (this.state === 'closed') return;
    this.epoch += 1;
    this.state = 'closed';
    this.dropConnection(reason);
    this.clearBuffers();
    this.clearTimers();
    this.note(
      'closed',
      reason,
      Math.round(this.discardedInputMs),
      Math.round(this.discardedOutputMs),
    );
    this.emit({ type: 'closed', reason });
    this.listeners.clear();
  }

  /** The connection is gone and the session goes on: the owner may open another. Nothing of the old one is kept. */
  private lose(why: 'network' | 'provider-closed'): void {
    if (this.state !== 'live') return;
    this.epoch += 1;
    this.state = 'lost';
    this.dropConnection(why === 'network' ? 'error' : 'provider-closed');
    this.clearBuffers();
    this.note('disconnected', why);
    this.emit({ type: 'disconnected', reason: why });
  }

  private fail(kind: RealtimeErrorKind): void {
    if (this.state === 'closed') return;
    this.note('failed', kind);
    this.emit({ type: 'error', kind });
    if (kind === 'network') this.lose('network');
    else this.finish('error');
  }

  // ---- the connection --------------------------------------------------------------------------------------------------

  /**
   * The one way to write to the connection: the settings are asked first, so that nothing is written once they do not allow
   * the session, whoever asks. A connection that throws is a network failure; its message is never read.
   */
  private call<T>(use: (connection: RealtimeConnection) => T): T | undefined {
    const connection = this.connection;
    if (connection === null || this.state !== 'live') return undefined;
    if (!this.permitted()) return undefined;
    try {
      return use(connection);
    } catch (error) {
      this.deps.logger.warn('Real-time speech: the connection failed', failureForLog(error));
      this.fail('network');
      return undefined;
    }
  }

  private dropConnection(reason: CloseReason): void {
    this.opening?.abort();
    this.opening = null;
    // What is held is let go of before it is asked to stop, so that a hook that throws cannot keep the connection: the session
    // is over for it whatever the adapter does.
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = null;
    const connection = this.connection;
    this.connection = null;
    if (unsubscribe !== null) this.stopListening(unsubscribe);
    if (connection !== null) this.closeQuietly(connection, reason);
  }

  private stopListening(stop: () => void): void {
    try {
      stop();
    } catch (error) {
      this.deps.logger.warn(
        'Real-time speech: stopping the listening failed',
        failureForLog(error),
      );
    }
  }

  private closeQuietly(connection: RealtimeConnection, reason: CloseReason): void {
    try {
      connection.close(reason);
    } catch (error) {
      this.deps.logger.warn('Real-time speech: closing failed', failureForLog(error));
    }
  }

  private clearBuffers(): void {
    this.input = [];
    this.inputSamples = 0;
    this.output = [];
    this.outputSamples = 0;
    this.answers = [];
  }

  /** Whether the settings still allow this session; if they do not, it ends before anything is written. */
  private permitted(): boolean {
    const allowed = this.deps.allowed();
    if (!allowed.consent) {
      this.finish('switched-off');
      return false;
    }
    if (allowed.localOnly && !this.deps.provider.local) {
      this.finish('local-only');
      return false;
    }
    return true;
  }

  private find(responseId: string): Answer | undefined {
    return this.answers.find((answer) => answer.id === responseId);
  }

  private emit(event: RealtimeSessionEvent): void {
    const epoch = this.epoch;
    const news = event.type === 'error' || event.type === 'disconnected';
    for (const listener of [...this.listeners]) {
      // A listener ended the session, or moved it to another connection: what was being told is of the one before. The
      // listeners that were left have been told of the end already (a closed session says nothing after it was told closed),
      // and the news that the connection was lost is still theirs while the session lives, not the words that it had.
      if (this.epoch !== epoch && (this.state === 'closed' || !news)) return;
      try {
        listener(event);
      } catch (error) {
        this.deps.logger.warn('Real-time speech: a listener failed', failureForLog(error));
      }
    }
  }

  /** The log is given a fixed phrase, kinds and counts: never audio and never words. The types hold it to that. */
  private note(
    phrase: NotePhrase,
    ...facts: Array<RealtimeErrorKind | CloseReason | number>
  ): void {
    this.deps.logger.info(`Real-time speech: ${phrase}`, ...facts);
  }
}

export function createRealtimeSession(deps: RealtimeSessionDeps): RealtimeSession {
  return new Session(deps);
}

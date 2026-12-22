/**
 * A real-time speech provider of the OpenAI Realtime protocol (the generally available one, as OpenAI and Azure OpenAI
 * speak it) over a WebSocket that is given to it (LV-02). It turns the server's events into the port's (types.ts) and the
 * port's calls into the client's events; every rule about a session is in session.ts. What the server sends is bounded and
 * checked, what it says in words is data, and none of its error messages goes into a log.
 */
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import type { RealtimeClock, TimerHandle } from './session';
import {
  DEFAULT_AUDIO_FORMAT,
  MAX_TRANSCRIPT_CHARS,
  RealtimeFailure,
  type AudioFormat,
  type CloseReason,
  type RealtimeConnection,
  type RealtimeErrorKind,
  type RealtimeEvent,
  type RealtimeProvider,
} from './types';

/** What the adapter needs of a WebSocket. One listener of each kind: the adapter's. */
export interface RealtimeSocket {
  send(data: string): void;
  close(): void;
  readonly bufferedAmount: number;
  onOpen(listener: () => void): void;
  onMessage(listener: (data: unknown) => void): void;
  onClose(listener: () => void): void;
  onError(listener: () => void): void;
}

export type ConnectRealtime = (
  url: string,
  headers: Readonly<Record<string, string>>,
) => RealtimeSocket;

export interface OpenAiRealtimeConfig {
  url: string;
  headers: Readonly<Record<string, string>>;
  local: boolean;
}

export interface OpenAiRealtimeDeps {
  connect: ConnectRealtime;
  clock: RealtimeClock;
  logger: Logger;
}

export const LIVE_INSTRUCTIONS =
  'You are Beekeeper, a voice assistant on the user’s PC, in a live spoken conversation. ' +
  'Answer briefly and naturally, as a person speaks. In this conversation you cannot see the screen, ' +
  'open or read anything, or do anything on the PC: when the user asks for an action, say that they can ' +
  'ask for it in the Beekeeper bar.';

export const OPEN_TIMEOUT_MS = 10_000;
/** A message of the server past this is not a piece of a conversation. */
export const MAX_MESSAGE_CHARS = 2 * 1024 * 1024;
/** While the socket holds more than this unsent (about four seconds of the microphone), audio is dropped. */
export const MAX_SOCKET_BUFFER_BYTES = 256 * 1024;
/** Errors of the server that are not fatal, past which it is taken to be broken. */
export const MAX_IGNORED_ERRORS = 20;
/** The answers that are kept in mind: fewer than the session keeps, so that it knows every one that is named to it. */
const MAX_TRACKED_ANSWERS = 8;
/** A piece of audio longer than this is cut (the session refuses one over a second). */
const PIECE_SAMPLES = DEFAULT_AUDIO_FORMAT.sampleRate / 2;
const RATE = DEFAULT_AUDIO_FORMAT.sampleRate;
/** The ids of the events that cut: an error that names one answers a cut that came too late, which is harmless. */
const CUT_ID = 'bk-cut-';

type Json = Record<string, unknown>;

interface Answer {
  done: boolean;
  sequence: number;
  /** The samples of each audio item of the answer, in order: a truncate is told per item. */
  items: Map<string, number>;
}

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const idOf = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : null;
const isToolItem = (value: unknown): boolean =>
  isRecord(value) &&
  (value['type'] === 'function_call' ||
    value['type'] === 'mcp_call' ||
    value['type'] === 'mcp_approval_request');

/** A message of the server as an event, or null when it is not one. */
function parse(data: unknown): (Json & { type: string }) | null {
  if (typeof data !== 'string' || data.length > MAX_MESSAGE_CHARS) return null;
  try {
    const value: unknown = JSON.parse(data);
    return isRecord(value) && typeof value['type'] === 'string'
      ? (value as Json & { type: string })
      : null;
  } catch {
    return null;
  }
}

/** The kind of an error that ends a session, or null for one that it goes on after. */
function fatalKind(error: unknown): RealtimeErrorKind | null {
  if (!isRecord(error)) return null;
  const { type, code } = error;
  if (code === 'invalid_api_key' || type === 'authentication_error') return 'auth';
  if (type === 'permission_error') return 'auth';
  if (code === 'insufficient_quota') return 'policy';
  if (code === 'session_expired') return 'network';
  return null;
}

/** The kind of an answer that failed. */
function failureKind(details: unknown): RealtimeErrorKind {
  const error = isRecord(details) ? details['error'] : undefined;
  const fatal = fatalKind(error);
  if (fatal !== null) return fatal;
  if (
    isRecord(error) &&
    (error['type'] === 'server_error' || error['code'] === 'rate_limit_exceeded')
  ) {
    return 'network';
  }
  return 'protocol';
}

function decodePcm16(base64: string): Int16Array {
  const bytes = Buffer.from(base64, 'base64');
  const samples = new Int16Array(Math.floor(bytes.length / 2));
  for (let i = 0; i < samples.length; i += 1) samples[i] = bytes.readInt16LE(i * 2);
  return samples;
}

const sessionUpdate = (): Json => ({
  type: 'session.update',
  event_id: 'bk-session',
  session: {
    type: 'realtime',
    instructions: LIVE_INSTRUCTIONS,
    output_modalities: ['audio'],
    max_output_tokens: 4096,
    audio: {
      input: {
        format: { type: 'audio/pcm', rate: RATE },
        turn_detection: { type: 'server_vad', create_response: true, interrupt_response: true },
      },
      output: { format: { type: 'audio/pcm', rate: RATE } },
    },
    tools: [],
    tool_choice: 'none',
  },
});

class Connection implements RealtimeConnection {
  readonly format: AudioFormat = { ...DEFAULT_AUDIO_FORMAT };
  private phase: 'connecting' | 'configuring' | 'open' | 'closed' = 'connecting';
  /** This side closed it: nothing is said after. */
  private discarded = false;
  private opening: { resolve(): void; reject(kind: RealtimeErrorKind): void } | null = null;
  private readonly answers = new Map<string, Answer>();
  private readonly listeners = new Set<(event: RealtimeEvent) => void>();
  private held: RealtimeEvent[] | null = [];
  private cuts = 0;
  private ignored = 0;

  constructor(
    private readonly socket: RealtimeSocket,
    private readonly deps: OpenAiRealtimeDeps,
  ) {
    socket.onOpen(() => undefined);
    socket.onMessage((data) => this.receive(data));
    socket.onClose(() => this.lost());
    socket.onError(() => {
      if (this.phase !== 'open') this.refuse('network');
    });
  }

  /** Resolves when the server took the session that was asked for. */
  ready(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      // Refused before anyone waited for it: nothing else would ever settle this.
      if (this.phase === 'closed') {
        reject(new RealtimeFailure('network'));
        return;
      }
      const timer: TimerHandle = this.deps.clock.setTimeout(
        () => this.refuse('network'),
        OPEN_TIMEOUT_MS,
      );
      const abort = (): void => this.refuse('network');
      signal.addEventListener('abort', abort, { once: true });
      const settle = (): void => {
        this.deps.clock.clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        this.opening = null;
      };
      this.opening = {
        resolve: () => {
          settle();
          resolve();
        },
        reject: (kind) => {
          settle();
          reject(new RealtimeFailure(kind));
        },
      };
    });
  }

  private refuse(kind: RealtimeErrorKind): void {
    if (this.phase !== 'connecting' && this.phase !== 'configuring') return;
    this.phase = 'closed';
    this.discarded = true;
    this.shut();
    this.opening?.reject(kind);
  }

  private lost(): void {
    if (this.phase === 'connecting' || this.phase === 'configuring') {
      this.refuse('network');
      return;
    }
    if (this.phase !== 'open') return;
    this.phase = 'closed';
    this.emit({ type: 'closed' });
  }

  private shut(): void {
    try {
      this.socket.close();
    } catch (error) {
      this.deps.logger.warn('Real-time speech: closing the socket failed', failureForLog(error));
    }
  }

  private receive(data: unknown): void {
    if (this.phase === 'closed') return;
    const message = parse(data);
    if (this.phase === 'open') {
      if (message === null) this.emit({ type: 'error', kind: 'protocol' });
      else this.event(message);
      return;
    }
    if (message === null) {
      this.refuse('protocol');
    } else if (message.type === 'session.created' && this.phase === 'connecting') {
      this.phase = 'configuring';
      this.configure();
    } else if (message.type === 'session.updated' && this.phase === 'configuring') {
      this.phase = 'open';
      this.opening?.resolve();
    } else if (message.type === 'error') {
      this.refuse(fatalKind(message['error']) ?? 'protocol');
    }
  }

  /** A throw here would escape into the socket's listener. */
  private configure(): void {
    try {
      this.send(sessionUpdate());
    } catch (error) {
      this.deps.logger.warn(
        'Real-time speech: the session could not be asked for',
        failureForLog(error),
      );
      this.refuse('network');
    }
  }

  private event(message: Json & { type: string }): void {
    switch (message.type) {
      case 'response.created':
        this.began(message);
        return;
      case 'response.output_item.added':
        if (isToolItem(message['item'])) this.emit({ type: 'tool-call' });
        return;
      case 'response.output_audio.delta':
        this.audio(message);
        return;
      case 'response.output_audio_transcript.done':
        this.words(message);
        return;
      case 'response.done':
        this.ended(message);
        return;
      case 'input_audio_buffer.speech_started':
        // Whatever still plays or comes of an answer is spoken over; the session knows which have nothing left to cut.
        for (const responseId of [...this.answers.keys()].reverse()) {
          this.emit({ type: 'interrupted', responseId });
        }
        return;
      case 'error':
        this.problem(message['error']);
        return;
    }
  }

  private began(message: Json): void {
    const response = message['response'];
    const id = idOf(isRecord(response) ? response['id'] : undefined);
    if (id === null || this.answers.has(id)) return;
    this.answers.set(id, { done: false, sequence: 0, items: new Map() });
    for (const oldest of this.answers.keys()) {
      if (this.answers.size <= MAX_TRACKED_ANSWERS) break;
      this.answers.delete(oldest);
    }
    this.emit({ type: 'turn', phase: 'started', responseId: id });
  }

  private answerOf(value: unknown): [string, Answer] | null {
    const id = idOf(value);
    const answer = id === null ? undefined : this.answers.get(id);
    return id === null || answer === undefined ? null : [id, answer];
  }

  private audio(message: Json): void {
    const found = this.answerOf(message['response_id']);
    if (found === null || found[1].done) return;
    const [responseId, answer] = found;
    const delta = message['delta'];
    if (typeof delta !== 'string') {
      this.emit({ type: 'error', kind: 'protocol' });
      return;
    }
    const samples = decodePcm16(delta);
    const item = idOf(message['item_id']) ?? '';
    answer.items.set(item, (answer.items.get(item) ?? 0) + samples.length);
    for (let start = 0; start < samples.length; start += PIECE_SAMPLES) {
      const piece = samples.slice(start, start + PIECE_SAMPLES);
      const sequence = answer.sequence;
      answer.sequence += 1;
      this.emit({
        type: 'audio',
        responseId,
        sequence,
        samples: piece,
        durationMs: (piece.length * 1000) / RATE,
      });
      if (this.discarded) return;
    }
  }

  private words(message: Json): void {
    const transcript = message['transcript'];
    if (this.answerOf(message['response_id']) === null || typeof transcript !== 'string') return;
    // Cut to what an event may carry, never in the middle of a character.
    const text = transcript.slice(0, MAX_TRANSCRIPT_CHARS).replace(/[\uD800-\uDBFF]$/u, '');
    if (text === '') return;
    this.emit({ type: 'transcript', speaker: 'model', text, final: true, untrusted: true });
  }

  private ended(message: Json): void {
    const response = message['response'];
    if (!isRecord(response)) return;
    const found = this.answerOf(response['id']);
    if (found === null || found[1].done) return;
    const [responseId, answer] = found;
    answer.done = true;
    const output = response['output'];
    if (Array.isArray(output) && output.some(isToolItem)) {
      this.emit({ type: 'tool-call' });
    } else if (response['status'] === 'failed') {
      this.emit({ type: 'error', kind: failureKind(response['status_details']) });
    } else {
      this.emit({ type: 'turn', phase: 'ended', responseId });
    }
  }

  private problem(error: unknown): void {
    const culprit = isRecord(error) ? error['event_id'] : undefined;
    if (typeof culprit === 'string' && culprit.startsWith(CUT_ID)) return;
    const kind = fatalKind(error);
    if (kind !== null) {
      this.emit({ type: 'error', kind });
      return;
    }
    this.ignored += 1;
    if (this.ignored > MAX_IGNORED_ERRORS) this.emit({ type: 'error', kind: 'protocol' });
    else this.deps.logger.warn('Real-time speech: the service reported a problem', this.ignored);
  }

  private send(message: Json): void {
    this.socket.send(JSON.stringify(message));
  }

  sendAudio(samples: Int16Array): boolean {
    if (this.phase !== 'open' || this.socket.bufferedAmount > MAX_SOCKET_BUFFER_BYTES) {
      return false;
    }
    const bytes = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
    this.send({ type: 'input_audio_buffer.append', audio: bytes.toString('base64') });
    return true;
  }

  cancelResponse(responseId: string): void {
    const answer = this.answers.get(responseId);
    if (this.phase !== 'open' || answer === undefined || answer.done) return;
    this.cuts += 1;
    this.send({
      type: 'response.cancel',
      response_id: responseId,
      event_id: `${CUT_ID}${this.cuts}`,
    });
  }

  truncate(responseId: string, playedMs: number): void {
    const answer = this.answers.get(responseId);
    if (this.phase !== 'open' || answer === undefined) return;
    let left = Math.max(0, Math.floor(playedMs));
    for (const [item, samples] of answer.items) {
      const length = Math.floor((samples * 1000) / RATE);
      if (left >= length) {
        left -= length;
        continue;
      }
      if (item !== '') {
        this.cuts += 1;
        this.send({
          type: 'conversation.item.truncate',
          item_id: item,
          content_index: 0,
          audio_end_ms: left,
          event_id: `${CUT_ID}${this.cuts}`,
        });
      }
      left = 0;
    }
  }

  close(_reason: CloseReason): void {
    if (this.discarded) return;
    this.discarded = true;
    this.phase = 'closed';
    this.held = null;
    this.listeners.clear();
    this.shut();
  }

  onEvent(listener: (event: RealtimeEvent) => void): () => void {
    this.listeners.add(listener);
    const held = this.held;
    this.held = null;
    for (const event of held ?? []) {
      if (this.discarded) break;
      this.tell(listener, event);
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: RealtimeEvent): void {
    if (this.discarded) return;
    if (this.held !== null) {
      this.held.push(event);
      return;
    }
    for (const listener of [...this.listeners]) this.tell(listener, event);
  }

  private tell(listener: (event: RealtimeEvent) => void, event: RealtimeEvent): void {
    try {
      listener(event);
    } catch (error) {
      this.deps.logger.warn('Real-time speech: a listener failed', failureForLog(error));
    }
  }
}

export function createOpenAiRealtimeProvider(
  config: OpenAiRealtimeConfig,
  deps: OpenAiRealtimeDeps,
): RealtimeProvider {
  return {
    local: config.local,
    async open(_options, signal) {
      if (signal.aborted) throw new RealtimeFailure('network');
      let connection: Connection;
      try {
        connection = new Connection(deps.connect(config.url, config.headers), deps);
      } catch (error) {
        deps.logger.warn('Real-time speech: the socket could not be made', failureForLog(error));
        throw new RealtimeFailure('network');
      }
      await connection.ready(signal);
      return connection;
    },
  };
}

/**
 * The port of a real-time speech-to-speech provider: the audio of the user goes in as it is spoken, and the audio of the
 * answer and the words of both come out as they are produced. Nothing here knows a vendor, a socket or Electron: an adapter
 * (a later slice) makes a provider of one protocol, and the session (session.ts) holds every rule that does not depend on
 * it. Everything that a provider says is untrusted data: audio is played and never run, words are shown and never obeyed,
 * and a call of a tool is refused.
 */

/** What both directions are made of: 16-bit signed samples, one channel, at a rate that is negotiated. */
export interface AudioFormat {
  encoding: 'pcm16';
  channels: 1;
  sampleRate: number;
}

export const DEFAULT_AUDIO_FORMAT: AudioFormat = {
  encoding: 'pcm16',
  channels: 1,
  sampleRate: 24_000,
};

/** The duration of a chunk of audio that the microphone and the player work in, as a rule. */
export const CHUNK_MS = 100;
/** The longest chunk that is taken in either direction: a longer one is not a piece of a stream but a way to fill the memory. */
export const MAX_CHUNK_MS = 1_000;
/** The audio of the microphone that waits for the connection to open: past this the oldest is discarded. */
export const MAX_BUFFERED_INPUT_MS = 2_000;
/** Audio of the microphone that waited longer than this when the connection opened is not sent: it is old. */
export const MAX_INPUT_AGE_MS = 1_000;
/** The audio of answers that waits to be played: past this the oldest is discarded. */
export const MAX_QUEUED_OUTPUT_MS = 30_000;
/** The most words that one event of a provider may carry. */
export const MAX_TRANSCRIPT_CHARS = 4_000;
/** A session ends this long after it was opened, however busy it is. */
export const MAX_SESSION_MS = 10 * 60_000;
/** A session ends this long after the last thing the user did on purpose: audio and what a provider says do not count. */
export const IDLE_TIMEOUT_MS = 60_000;
/**
 * How many answers a session remembers at once. One that is still queued or being played is never forgotten, so that it
 * can always be cut: a provider that begins more answers than this while none of them is played out ends the session
 * (an `overflow`). An event about an answer that was forgotten is not one of this session's.
 */
export const MAX_REMEMBERED_ANSWERS = 32;

/** How a provider failed. Never a word of what it said: that may be what the user said. */
export type RealtimeErrorKind = 'auth' | 'network' | 'protocol' | 'policy' | 'overflow';

export const REALTIME_ERROR_KINDS: readonly RealtimeErrorKind[] = [
  'auth',
  'network',
  'protocol',
  'policy',
  'overflow',
];

/** What a provider rejects `open` with when it knows how it failed; anything else is taken for a network failure. */
export class RealtimeFailure extends Error {
  constructor(readonly kind: RealtimeErrorKind) {
    super(`Real-time speech failed (${kind}).`);
    this.name = 'RealtimeFailure';
  }
}

/** Why the user switched a session off. */
export type RevokeReason = 'switched-off' | 'local-only' | 'hidden';

/** Why a connection was closed by this side. */
export type CloseReason =
  RevokeReason | 'ended' | 'deadline' | 'idle' | 'error' | 'provider-closed' | 'stale';

/** What a provider tells a session. */
export type RealtimeEvent =
  /** Words of the user or of the model, partial or final. Always data: they are shown, never obeyed. */
  | { type: 'transcript'; speaker: 'user' | 'model'; text: string; final: boolean; untrusted: true }
  /** A piece of the audio of an answer. The duration is what the provider says: a session counts what the samples hold. */
  | {
      type: 'audio';
      responseId: string;
      sequence: number;
      samples: Int16Array;
      durationMs: number;
    }
  /** An answer started (its id is announced) or ended (nothing more of it will come). */
  | { type: 'turn'; phase: 'started' | 'ended'; responseId: string }
  /** The provider cut an answer short, because the user spoke over it. */
  | { type: 'interrupted'; responseId: string }
  /** The model asked for a tool. It is carried only to be refused: its name and its arguments are not read. */
  | { type: 'tool-call' }
  | { type: 'error'; kind: RealtimeErrorKind }
  /** The provider ended the connection. */
  | { type: 'closed' };

export interface RealtimeConnection {
  /** What was negotiated, for both directions. */
  readonly format: AudioFormat;
  /**
   * Audio of the microphone, at the rate of `format`. Never blocks. False means that the transport cannot take it now: the
   * chunk was not sent and the connection does not keep it.
   */
  sendAudio(samples: Int16Array): boolean;
  /** Cuts one answer: it says nothing of a task. A provider ignores it for an answer that has ended. */
  cancelResponse(responseId: string): void;
  /** Tells the provider how much of an answer was PLAYED, so that what it remembers is what the user heard. */
  truncate(responseId: string, playedMs: number): void;
  /** Ends the connection. Calling it again is harmless. */
  close(reason: CloseReason): void;
  /**
   * Events come in the order they happened, to the listeners registered. What happens before the first listener is
   * registered is held and delivered to it, in order. Returns what stops the listener.
   */
  onEvent(listener: (event: RealtimeEvent) => void): () => void;
}

export interface RealtimeOptions {
  /** What the caller can send and play. A provider may negotiate another rate: the connection says which. */
  format: AudioFormat;
}

export interface RealtimeProvider {
  /** Nothing leaves this PC when this is true. A session refuses a provider that is not local while questions must stay here. */
  readonly local: boolean;
  /** Rejects with a `RealtimeFailure` when it knows how it failed. The signal is aborted when the result is no longer wanted. */
  open(options: RealtimeOptions, signal: AbortSignal): Promise<RealtimeConnection>;
}

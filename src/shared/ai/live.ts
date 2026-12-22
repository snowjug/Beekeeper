/**
 * What the windows are told of a live conversation (LV-02). The main process holds the session and its rules
 * (main/ai/realtime/live.ts); the bar plays, shows and listens.
 */

/** Why a live conversation cannot start now. */
export type LiveUnavailable =
  | 'off'
  | 'mic-off'
  | 'no-service'
  | 'no-model'
  | 'bad-address'
  | 'no-key'
  | 'local-only'
  | 'limit'
  | 'hidden';

export interface LiveStatus {
  available: boolean;
  reason: LiveUnavailable | null;
  /** The host that the microphone's sound would go to, when there is one. */
  host: string | null;
}

export type LiveErrorKind = 'auth' | 'network' | 'protocol' | 'policy' | 'overflow';

export type LiveStartResult =
  | { ok: true; session: number; host: string }
  | { ok: false; reason: LiveUnavailable | 'failed' | 'stopped'; kind: LiveErrorKind | null };

export type LiveEndReason =
  | 'switched-off'
  | 'local-only'
  | 'hidden'
  | 'ended'
  | 'deadline'
  | 'idle'
  | 'error'
  | 'network'
  | 'provider-closed'
  | 'stale';

/** Every event names its conversation, so that one that was ended says nothing to the next. */
export type LiveEvent = { session: number } & (
  | { type: 'audio'; responseId: string; samples: Int16Array }
  /** Stop playing this answer now: it was spoken over, or cut. */
  | { type: 'mute'; responseId: string }
  | { type: 'turn'; phase: 'started' | 'ended'; responseId: string }
  /** What the model said, whole. It is data: shown as text and never obeyed. */
  | { type: 'words'; text: string }
  | { type: 'error'; kind: LiveErrorKind }
  | { type: 'ended'; reason: LiveEndReason }
);

/** Every chunk of the microphone that main takes, at most (one second at 24 kHz). */
export const MAX_LIVE_CHUNK_SAMPLES = 24_000;
/** The rate of the audio of a live conversation, both ways. */
export const LIVE_SAMPLE_RATE = 24_000;

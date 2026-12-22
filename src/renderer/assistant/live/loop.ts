/**
 * A live conversation in the bar (LV-02): asks main to start one, opens the microphone only once it did, streams it, plays
 * what comes back and listens on this PC for the user. While an answer plays (and a little after), silence is sent unless the
 * on-device detector, which is given what is played, says that a person is over it: the room's echo of the answer is not sent
 * back to the service. Only that detector and the one of the quiet room say that the user spoke. Every stop moves an epoch,
 * so that a start that was on its way opens no microphone.
 */
import type { LiveEndReason, LiveErrorKind, LiveEvent, LiveUnavailable } from '@shared/ai/live';
import { LIVE_SAMPLE_RATE } from '@shared/ai/live';
import type { Bridge } from '@shared/ipc/bridge';
import { EndpointDetector } from '@renderer/lib/voice/vad';
import type { MicSession, OpenMicOptions } from '@renderer/lib/voice/mic';
import {
  BARGE_MONITOR_DEFAULTS,
  BargeMonitor,
  type BargeDetectorLike,
  type ReferenceTap,
} from '../voice/bargeMonitor';
import type { LivePlayer, LivePlayerDeps } from './player';
import { toPcm16 } from './pcm';

/** How long after the answer has played the microphone is still taken to hear it. */
export const ECHO_TAIL_MS = 300;
/** While the user goes on speaking, this often main is told that they still do. */
const SPEAKING_REPORT_MS = 5_000;
/** Events that came for a conversation before its number was known. */
const MAX_EARLY_EVENTS = 100;
export const LIVE_CHUNK_SAMPLES = LIVE_SAMPLE_RATE / 10;

export type LiveStartOutcome =
  | { ok: true }
  | {
      ok: false;
      reason: LiveUnavailable | 'failed' | 'stopped' | 'mic';
      kind: LiveErrorKind | null;
      /** Why the microphone did not open, for the notice about it. */
      error?: unknown;
    };

export interface LiveLoopHandlers {
  /** The conversation is being connected, is on, or is over. */
  onState: (state: 'connecting' | 'on' | 'off', host: string | null) => void;
  /** The words of an answer, whole: data, shown as text. */
  onWords: (text: string) => void;
  /** An answer is heard now, or no more. */
  onSpeaking: (speaking: boolean) => void;
  /** The loudness of the microphone, 0..1. */
  onLevel: (level: number) => void;
  /** It ended on its own or was ended from outside (not by `stop` here). */
  onEnded: (reason: LiveEndReason, error: LiveErrorKind | null) => void;
}

export interface LiveLoopDeps {
  bridge: Bridge<'assistant'>;
  openMic: (deviceId: string, options: OpenMicOptions) => Promise<MicSession>;
  createPlayer: (
    hooks: Pick<LivePlayerDeps, 'onPlayed' | 'onReference' | 'onForget'>,
  ) => LivePlayer;
  /** What was played, at `LIVE_SAMPLE_RATE`, for the detector of a voice over it. */
  reference: ReferenceTap & {
    add: (samples: Float32Array, sampleRate: number, startMs: number, level: number) => void;
  };
  /** The judge of a voice over the answer, at `LIVE_SAMPLE_RATE`. */
  detector: () => BargeDetectorLike;
  now: () => number;
}

export interface LiveLoop {
  active(): boolean;
  start(deviceId: string): Promise<LiveStartOutcome>;
  stop(): void;
  dispose(): void;
}

const rmsOf = (samples: Float32Array): number => {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return samples.length === 0 ? 0 : Math.sqrt(sum / samples.length);
};

export function createLiveLoop(deps: LiveLoopDeps, handlers: LiveLoopHandlers): LiveLoop {
  const { bridge } = deps;
  let state: 'off' | 'connecting' | 'on' = 'off';
  let epoch = 0;
  let session: number | null = null;
  let mic: MicSession | null = null;
  /** Ends a microphone that is still being opened: nothing holds it yet, so only this can let it go. */
  let opening: AbortController | null = null;
  let player: LivePlayer | null = null;
  let lastError: LiveErrorKind | null = null;
  let early: LiveEvent[] = [];
  // The echo gate: a monitor while an answer plays, open once a voice is over it.
  let monitor: BargeMonitor | null = null;
  let gateOpen = false;
  let monitorLost = false;
  let speaking = false;
  let heard = false;
  let reportedAt = 0;
  const quietRoom = new EndpointDetector({
    silenceMs: 1_200,
    maxUtteranceMs: Number.POSITIVE_INFINITY,
    noSpeechMs: Number.POSITIVE_INFINITY,
    minSpeechMs: 200,
  });

  const quietly = (call: Promise<unknown>): void => void call.catch(() => undefined);

  const send = (samples: Float32Array): void => {
    if (session === null) return;
    quietly(bridge.invoke('live:audio', { session, samples: toPcm16(samples) }));
  };

  const userSpoke = (): void => {
    if (session === null) return;
    reportedAt = deps.now();
    quietly(bridge.invoke('live:speech', { session }));
  };

  const setSpeaking = (next: boolean): void => {
    if (speaking === next) return;
    speaking = next;
    handlers.onSpeaking(next);
  };

  const resetGate = (): void => {
    monitor = null;
    gateOpen = false;
    monitorLost = false;
  };

  const overAnswer = (samples: Float32Array, ageMs: number): void => {
    if (gateOpen) {
      send(samples);
      return;
    }
    if (!monitorLost) {
      monitor ??= new BargeMonitor({
        ...BARGE_MONITOR_DEFAULTS,
        detector: deps.detector(),
        ring: deps.reference,
        now: deps.now,
        onCut: (frames) => {
          gateOpen = true;
          monitor = null;
          for (const frame of frames) send(frame);
          userSpoke();
        },
        onLost: () => {
          monitor = null;
          monitorLost = true;
        },
      });
      monitor.feed(samples, ageMs);
    }
    if (!gateOpen) send(new Float32Array(samples.length));
  };

  const inTheQuiet = (samples: Float32Array, level: number): void => {
    resetGate();
    const found = quietRoom.push(level, (samples.length * 1000) / LIVE_SAMPLE_RATE);
    if (found === 'speech-start') {
      heard = true;
      userSpoke();
    } else if (found !== 'none') {
      heard = false;
      quietRoom.reset();
    } else if (
      heard &&
      level > quietRoom.threshold &&
      deps.now() - reportedAt >= SPEAKING_REPORT_MS
    ) {
      userSpoke();
    }
    send(samples);
  };

  const onFrame = (samples: Float32Array, ageMs = 0): void => {
    if (state !== 'on') return;
    const level = rmsOf(samples);
    handlers.onLevel(Math.min(1, level * 4));
    const playing = player !== null && player.audibleUntil() > deps.now();
    setSpeaking(playing);
    // A frame that waited for a busy page is judged by what sounded when it was heard.
    if (player !== null && player.audibleUntil() + ECHO_TAIL_MS > deps.now() - ageMs) {
      heard = false;
      quietRoom.reset();
      overAnswer(samples, ageMs);
    } else {
      inTheQuiet(samples, level);
    }
  };

  const release = (): void => {
    session = null;
    early = [];
    resetGate();
    heard = false;
    quietRoom.reset();
    opening?.abort();
    opening = null;
    const open = mic;
    mic = null;
    if (open !== null) {
      open.stop();
      quietly(bridge.invoke('voice:micActive', { active: false }));
    }
    player?.close();
    player = null;
    deps.reference.clear();
    setSpeaking(false);
    handlers.onLevel(0);
    if (state !== 'off') {
      state = 'off';
      handlers.onState('off', null);
    }
  };

  const onEvent = (event: LiveEvent): void => {
    if (session === null) {
      if (state === 'connecting' && early.length < MAX_EARLY_EVENTS) early.push(event);
      return;
    }
    if (event.session !== session) return;
    switch (event.type) {
      case 'audio':
        // A new answer: whether a voice is over it is judged anew.
        if (player !== null && player.audibleUntil() <= deps.now()) resetGate();
        player?.enqueue(event.responseId, event.samples);
        setSpeaking(player !== null && player.audibleUntil() > deps.now());
        return;
      case 'mute':
        player?.mute(event.responseId);
        // What was not played must not be taken for what is heard back; what still waits is told again.
        deps.reference.clear();
        player?.retell();
        // Someone who is talking over it goes on being sent: the gate that they opened stays open.
        if (!gateOpen) resetGate();
        return;
      case 'words':
        handlers.onWords(event.text);
        return;
      case 'error':
        lastError = event.kind;
        return;
      case 'ended': {
        const error = lastError;
        epoch += 1;
        release();
        handlers.onEnded(event.reason, error);
        return;
      }
      case 'turn':
        return;
    }
  };

  const unsubscribe = bridge.on('live:event', onEvent);

  const stop = (): void => {
    if (state === 'off') return;
    epoch += 1;
    quietly(bridge.invoke('live:stop', { session }));
    release();
  };

  return {
    active: () => state !== 'off',

    async start(deviceId) {
      if (state !== 'off') return { ok: false, reason: 'stopped', kind: null };
      epoch += 1;
      const mine = epoch;
      state = 'connecting';
      lastError = null;
      early = [];
      handlers.onState('connecting', null);
      const result = await bridge
        .invoke('live:start')
        .catch(() => ({ ok: false, reason: 'failed', kind: 'network' }) as const);
      if (epoch !== mine) {
        if (result.ok) quietly(bridge.invoke('live:stop', { session: result.session }));
        return { ok: false, reason: 'stopped', kind: null };
      }
      if (!result.ok) {
        release();
        return { ok: false, reason: result.reason, kind: result.kind };
      }
      const missed = early.filter((event) => event.session === result.session);
      early = [];
      session = result.session;
      player = deps.createPlayer({
        onPlayed: (responseId, playedMs) => {
          if (session !== null) {
            quietly(bridge.invoke('live:played', { session, responseId, playedMs }));
          }
        },
        onReference: (samples, startMs) =>
          deps.reference.add(samples, LIVE_SAMPLE_RATE, startMs, 1),
        onForget: () => deps.reference.clear(),
      });
      for (const event of missed) onEvent(event);
      if (epoch !== mine) return { ok: false, reason: 'stopped', kind: null };

      let opened: MicSession;
      try {
        opening = new AbortController();
        opened = await deps.openMic(deviceId, {
          sampleRate: LIVE_SAMPLE_RATE,
          chunkSamples: LIVE_CHUNK_SAMPLES,
          signal: opening.signal,
        });
      } catch (error) {
        if (epoch !== mine) return { ok: false, reason: 'stopped', kind: null };
        stop();
        return { ok: false, reason: 'mic', kind: null, error };
      }
      // Stopped while the microphone was opening, or one that will not give the rate that the service takes.
      if (epoch !== mine || opened.sampleRate !== LIVE_SAMPLE_RATE) {
        opened.stop();
        if (epoch !== mine) return { ok: false, reason: 'stopped', kind: null };
        stop();
        return { ok: false, reason: 'mic', kind: null };
      }
      mic = opened;
      state = 'on';
      quietly(bridge.invoke('voice:micActive', { active: true }));
      opened.onSamples((samples, _rate, ageMs) => onFrame(samples, ageMs));
      handlers.onState('on', result.host);
      return { ok: true };
    },

    stop,

    dispose() {
      stop();
      unsubscribe();
    },
  };
}

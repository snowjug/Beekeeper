/**
 * Plays the audio of a live conversation (LV-02) as it streams in, answer by answer, and says how much of each was played,
 * which main tells the service when the user talks over it. An answer that is muted stops at once and nothing more of it is
 * played. What is played is also handed to whoever listens for a voice over it.
 */
import { LIVE_SAMPLE_RATE } from '@shared/ai/live';
import { toFloat32 } from './pcm';

/** How far ahead of now a piece is scheduled, so that the next one is there before it ends. */
const LEAD_SECONDS = 0.05;
/** Past this much audio that waits, the next pieces are not taken: a service that sends faster than it speaks fills nothing. */
export const MAX_UNPLAYED_SECONDS = 120;
/** How often what was played is told. */
export const REPORT_MS = 100;

export interface LivePlayerDeps {
  createContext: () => AudioContext;
  /** The clock of the page, in milliseconds. */
  now: () => number;
  /** How much of an answer has been played, in milliseconds: exactly all that came of it once none waits. */
  onPlayed: (responseId: string, playedMs: number) => void;
  /** A piece that is scheduled to sound from `startMs` (the clock of the page). */
  onReference: (samples: Float32Array, startMs: number) => void;
}

export interface LivePlayer {
  enqueue(responseId: string, samples: Int16Array): void;
  mute(responseId: string): void;
  /** When the last of what is scheduled ends, on the clock of the page; in the past when nothing is. */
  audibleUntil(): number;
  close(): void;
}

interface Clip {
  responseId: string;
  source: AudioBufferSourceNode;
  start: number;
  duration: number;
  ms: number;
}

export function createLivePlayer(deps: LivePlayerDeps): LivePlayer {
  let context: AudioContext | null = null;
  let clips: Clip[] = [];
  /** When the next piece begins, in the context's seconds. */
  let next = 0;
  /** Pieces scheduled while the audio did not run: when they are heard is known once it does. */
  let unheard: Array<{ responseId: string; samples: Float32Array; start: number }> = [];
  /** Milliseconds of each answer that were played out. */
  const finished = new Map<string, number>();
  const reported = new Map<string, number>();
  const muted = new Set<string>();
  let timer: ReturnType<typeof setInterval> | null = null;

  const stopClip = (clip: Clip): void => {
    try {
      clip.source.stop();
    } catch {
      // It has ended.
    }
    clip.source.disconnect();
  };

  const stopTimer = (): void => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };

  const tellHeard = (samples: Float32Array, start: number): void => {
    if (context !== null) {
      deps.onReference(samples, deps.now() + (start - context.currentTime) * 1000);
    }
  };

  const startedUp = (): void => {
    if (context?.state !== 'running') return;
    for (const piece of unheard) tellHeard(piece.samples, piece.start);
    unheard = [];
  };

  const tick = (): void => {
    if (context === null) return;
    startedUp();
    const at = context.currentTime;
    const touched = new Set<string>();
    clips = clips.filter((clip) => {
      touched.add(clip.responseId);
      if (at < clip.start + clip.duration) return true;
      finished.set(clip.responseId, (finished.get(clip.responseId) ?? 0) + clip.ms);
      return false;
    });
    for (const responseId of touched) {
      const waiting = clips.filter((clip) => clip.responseId === responseId);
      const done = finished.get(responseId) ?? 0;
      const played =
        waiting.length === 0
          ? // All of it: rounded up, so that a sum of fractions is never a hair short of what main counts.
            Math.ceil(done)
          : Math.floor(
              waiting.reduce(
                (total, clip) =>
                  total + Math.max(0, Math.min(at - clip.start, clip.duration)) * 1000,
                done,
              ),
            );
      if (played > 0 && played !== reported.get(responseId)) {
        reported.set(responseId, played);
        deps.onPlayed(responseId, played);
      }
    }
    if (clips.length === 0) stopTimer();
  };

  return {
    enqueue(responseId, samples) {
      if (muted.has(responseId) || samples.length === 0) return;
      context ??= deps.createContext();
      if (context.state === 'suspended') {
        void context.resume().then(startedUp, () => undefined);
      }
      const at = context.currentTime;
      if (next - at > MAX_UNPLAYED_SECONDS) return;
      const floats = toFloat32(samples);
      const buffer = context.createBuffer(1, floats.length, LIVE_SAMPLE_RATE);
      buffer.getChannelData(0).set(floats);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      const start = Math.max(at + LEAD_SECONDS, next);
      source.start(start);
      next = start + buffer.duration;
      clips.push({
        responseId,
        source,
        start,
        duration: buffer.duration,
        ms: (samples.length * 1000) / LIVE_SAMPLE_RATE,
      });
      if (context.state === 'running') tellHeard(floats, start);
      else unheard.push({ responseId, samples: floats, start });
      timer ??= setInterval(tick, REPORT_MS);
    },

    mute(responseId) {
      muted.add(responseId);
      finished.delete(responseId);
      reported.delete(responseId);
      const cut = clips.filter((clip) => clip.responseId === responseId);
      // Nothing of it waits: what is heard does not change.
      if (cut.length === 0) return;
      for (const clip of cut) stopClip(clip);
      clips = clips.filter((clip) => clip.responseId !== responseId);
      unheard = unheard.filter((piece) => piece.responseId !== responseId);
      next = clips.reduce((latest, clip) => Math.max(latest, clip.start + clip.duration), 0);
      if (clips.length === 0) stopTimer();
    },

    // Told from the clock of the audio: while the audio does not run, what waits is still to be heard.
    audibleUntil: () => (context === null ? 0 : deps.now() + (next - context.currentTime) * 1000),

    close() {
      stopTimer();
      for (const clip of clips) stopClip(clip);
      clips = [];
      unheard = [];
      next = 0;
      void context?.close().catch(() => undefined);
      context = null;
    },
  };
}

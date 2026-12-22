/**
 * Plays the audio of a live conversation (LV-02) as it streams in, answer by answer, and says how much of each was played,
 * which main tells the service when the user talks over it. An answer that is muted stops at once and nothing more of it is
 * played. What is played is also handed to whoever listens for a voice over it.
 *
 * There are two clocks: the audio's (the context's seconds) and the page's (milliseconds). While the audio runs they differ
 * by a constant; a suspension or an interruption holds the audio's alone, and the difference grows. It is taken only while the
 * audio moves, so that what was heard stays where it was on the page's clock, and what was told of what still waits is told
 * again when the difference has changed.
 */
import { LIVE_SAMPLE_RATE } from '@shared/ai/live';
import { toFloat32 } from './pcm';

/** How far ahead of now a piece is scheduled, so that the next one is there before it ends. */
const LEAD_SECONDS = 0.05;
/** Past this much audio that waits, the next pieces are not taken: a service that sends faster than it speaks fills nothing. */
export const MAX_UNPLAYED_SECONDS = 120;
/** How often what was played is told. */
export const REPORT_MS = 100;
/** A change of the difference between the clocks by more than this has what was told of what waits told again. */
const RETIME_MS = 100;
/** A frame of the microphone, which began this long before it is judged: what was played in it is told again with the rest. */
const FRAME_SECONDS = 0.1;
/** Once the audio's clock has stood still for longer than this, what waits on it is no longer taken to be about to sound. */
export const MAX_STALL_MS = 10_000;

export interface LivePlayerDeps {
  createContext: () => AudioContext;
  /** The clock of the page, in milliseconds. */
  now: () => number;
  /** How much of an answer has been played, in milliseconds: exactly all that came of it once none waits. */
  onPlayed: (responseId: string, playedMs: number) => void;
  /** A piece that is scheduled to sound from `startMs` (the clock of the page). */
  onReference: (samples: Float32Array, startMs: number) => void;
  /** The times that were told no longer hold: they are to be forgotten, and what waits is told again. */
  onForget: () => void;
}

export interface LivePlayer {
  enqueue(responseId: string, samples: Int16Array): void;
  mute(responseId: string): void;
  /** Tells again what waits to be heard, to a listener that has forgotten it. */
  retell(): void;
  /**
   * On the clock of the page: when what waits will have been heard; with nothing waiting (or audio that has stood still for
   * too long), when the last sound that was heard ended, which is long ago when none was.
   */
  audibleUntil(): number;
  close(): void;
}

interface Clip {
  responseId: string;
  source: AudioBufferSourceNode;
  start: number;
  duration: number;
  ms: number;
  samples: Float32Array;
  /** The difference between the clocks with which it was told to the listener; null while it is not told. */
  told: number | null;
}

export function createLivePlayer(deps: LivePlayerDeps): LivePlayer {
  let context: AudioContext | null = null;
  let clips: Clip[] = [];
  /** When the next piece begins, in the context's seconds. */
  let next = 0;
  /** The page's clock less the audio's, in milliseconds, as of when the audio last ran. */
  let offset = 0;
  /** The audio's clock when it was last read (-1 before), whether it ran then, and when (page) it was last seen to move. */
  let seen = -1;
  let ran = false;
  let movedAt = 0;
  /** When the last sound that was in fact heard ended, on the page's clock. */
  let heardUntil = Number.NEGATIVE_INFINITY;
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

  /** Reads the audio's clock and notes what has been heard up to there; says where it was when it was read before. */
  const look = (): number => {
    const from = seen;
    if (context === null) return from;
    const at = context.currentTime;
    const running = context.state === 'running';
    const moved = at > from;
    const resumed = running && !ran;
    if (from < 0 || (running && (moved || resumed))) offset = deps.now() - at * 1000;
    if (moved || resumed) movedAt = deps.now();
    if (moved) {
      for (const clip of clips) {
        const end = clip.start + clip.duration;
        if (clip.start < at && end > from) {
          heardUntil = Math.max(heardUntil, offset + Math.min(at, end) * 1000);
        }
      }
    }
    seen = at;
    ran = running;
    return from;
  };

  /**
   * While the audio runs, tells what waits from `from` of its clock on and when it will sound; all of it anew when the clocks
   * have moved apart.
   */
  const tell = (from: number): void => {
    if (context?.state !== 'running') return;
    if (clips.some((clip) => clip.told !== null && Math.abs(offset - clip.told) > RETIME_MS)) {
      deps.onForget();
      for (const clip of clips) clip.told = null;
    }
    for (const clip of clips) {
      if (clip.told !== null) continue;
      clip.told = offset;
      const skip = Math.max(0, Math.floor((from - clip.start) * LIVE_SAMPLE_RATE));
      if (skip >= clip.samples.length) continue;
      const startMs = offset + clip.start * 1000 + (skip * 1000) / LIVE_SAMPLE_RATE;
      deps.onReference(clip.samples.subarray(skip), startMs);
    }
  };

  const sync = (): void => tell(look());

  const tick = (): void => {
    if (context === null) return;
    sync();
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
        void context.resume().then(sync, () => undefined);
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
      // How long the audio has stood still counts from when there is something to hear.
      if (clips.length === 0) movedAt = deps.now();
      clips.push({
        responseId,
        source,
        start,
        duration: buffer.duration,
        ms: (samples.length * 1000) / LIVE_SAMPLE_RATE,
        samples: floats,
        told: null,
      });
      sync();
      timer ??= setInterval(tick, REPORT_MS);
    },

    mute(responseId) {
      muted.add(responseId);
      finished.delete(responseId);
      reported.delete(responseId);
      const cut = clips.filter((clip) => clip.responseId === responseId);
      // Nothing of it waits: what is heard does not change.
      if (cut.length === 0) return;
      // What was heard of it is noted before it stops.
      look();
      for (const clip of cut) stopClip(clip);
      clips = clips.filter((clip) => clip.responseId !== responseId);
      next = clips.reduce((latest, clip) => Math.max(latest, clip.start + clip.duration), 0);
      if (clips.length === 0) stopTimer();
    },

    retell() {
      for (const clip of clips) clip.told = null;
      tell(look() - FRAME_SECONDS);
    },

    audibleUntil() {
      sync();
      if (context !== null) {
        const left = next - context.currentTime;
        // What waits is still to be heard, also while the audio is held for a moment.
        if (left > 0 && deps.now() - movedAt <= MAX_STALL_MS) return deps.now() + left * 1000;
      }
      return heardUntil;
    },

    close() {
      stopTimer();
      for (const clip of clips) stopClip(clip);
      clips = [];
      next = 0;
      seen = -1;
      ran = false;
      heardUntil = Number.NEGATIVE_INFINITY;
      void context?.close().catch(() => undefined);
      context = null;
    },
  };
}

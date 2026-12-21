import type { SynthesizeResult } from '@shared/ipc/types';

/** Length of the fade applied to the start and end of every clip to avoid clicks. */
const FADE_SECONDS = 0.008;

interface ScheduledClip {
  source: AudioBufferSourceNode;
  gain: GainNode;
  finish: () => void;
}

/**
 * What is played, told as it is scheduled: the samples of the clip (as the decoder gave them: before the volume, the fades and
 * what the speakers do), their rate, the time in the clock of the page (`performance.now()`) at which the clip is scheduled to
 * begin, and the volume that it is played at. Whoever listens for a voice over the answer needs it to tell the answer, as the
 * microphone hears it back, from a voice. It is for one thing only: nothing is kept past what it needs, and a tap that fails
 * changes nothing of what is played.
 */
export type PlayedTap = (
  samples: Float32Array,
  sampleRate: number,
  startMs: number,
  level: number,
) => void;

export interface SpeechPlayerOptions {
  onPlayed?: PlayedTap;
}

/**
 * Plays synthesised speech (float PCM from the on-device voice, mp3 from ElevenLabs) through one
 * AudioContext. Clips are scheduled back to back, so a reply that is rendered sentence by sentence
 * sounds continuous while the next sentence is still being synthesised.
 */
export class SpeechPlayer {
  private context: AudioContext | null = null;
  private readonly clips = new Set<ScheduledClip>();
  private nextStart = 0;
  /** Counts the stops: a clip that was still being prepared when one came does not play. */
  private generation = 0;
  /**
   * The place in line of the clip that is asked for next: clips take their time on the speakers in the order in which they were
   * asked for, however long each one takes to decode (an mp3 of a long sentence is decoded after that of a short one that was
   * asked for later). A clip leaves the line when it has its time, and not when it has played: the others are not held to it.
   */
  private line: Promise<void> = Promise.resolve();

  constructor(private readonly options: SpeechPlayerOptions = {}) {}

  /** True while anything is playing or scheduled. */
  get speaking(): boolean {
    return this.clips.size > 0;
  }

  /**
   * Schedules a clip after everything already queued, in the order in which the clips were asked for. Resolves when this clip
   * has finished playing (or was stopped), and rejects when the audio cannot be decoded.
   */
  async enqueue(result: SynthesizeResult, volume = 1): Promise<void> {
    const generation = this.generation;
    // The place is taken now, before anything is waited for.
    const before = this.line;
    let leave: () => void = () => undefined;
    this.line = new Promise<void>((resolve) => {
      leave = resolve;
    });
    try {
      const context = await this.ensureContext();
      const buffer = await this.decode(context, result);
      await before;
      if (generation !== this.generation) return;

      const source = context.createBufferSource();
      source.buffer = buffer;
      const gain = context.createGain();
      source.connect(gain);
      gain.connect(context.destination);

      const startAt = Math.max(context.currentTime + 0.02, this.nextStart);
      const endAt = startAt + buffer.duration;
      this.nextStart = endAt;
      const level = Math.min(Math.max(volume, 0), 1.5);
      this.tell(result, buffer, (startAt - context.currentTime) * 1000, level);
      gain.gain.setValueAtTime(0, startAt);
      gain.gain.linearRampToValueAtTime(level, startAt + FADE_SECONDS);
      gain.gain.setValueAtTime(level, Math.max(startAt + FADE_SECONDS, endAt - FADE_SECONDS));
      gain.gain.linearRampToValueAtTime(0, endAt);

      return new Promise<void>((resolve) => {
        let done = false;
        const clip: ScheduledClip = {
          source,
          gain,
          finish: () => {
            if (done) return;
            done = true;
            this.clips.delete(clip);
            if (this.clips.size === 0) this.nextStart = 0;
            source.disconnect();
            gain.disconnect();
            resolve();
          },
        };
        this.clips.add(clip);
        source.onended = clip.finish;
        source.start(startAt);
      });
    } finally {
      // The place is given up when the clip before it has given up its own: a clip that fails (its audio cannot be decoded) does not
      // let the ones behind it go ahead of one that is still being decoded in front of it.
      void before.then(leave);
    }
  }

  /** Plays one clip now (everything queued before it is stopped). */
  async play(result: SynthesizeResult, volume = 1): Promise<void> {
    this.stop();
    await this.enqueue(result, volume);
  }

  /**
   * Stops everything that is playing or queued, and every clip that is still being prepared: such a clip plays nothing when it is
   * done. The promises of the clips that were scheduled resolve; one that is still being decoded resolves when its decoder is
   * done, for a decoder is not stopped (whoever waits for clips must not wait for those: `NaturalSpeaker` does not).
   */
  stop(): void {
    this.generation += 1;
    // A clip of before the stop that is still being decoded is not waited for by the ones that come after it.
    this.line = Promise.resolve();
    for (const clip of [...this.clips]) {
      try {
        clip.source.stop();
      } catch {
        // Already stopped or never started.
      }
      clip.finish();
    }
    this.nextStart = 0;
  }

  /** Releases the audio device (the next clip creates a new context). */
  async dispose(): Promise<void> {
    this.stop();
    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') await context.close();
  }

  private async ensureContext(): Promise<AudioContext> {
    this.context ??= new AudioContext({ latencyHint: 'interactive' });
    if (this.context.state === 'suspended') await this.context.resume();
    return this.context;
  }

  /** Tells the tap what is about to be played; a tap that fails, or a buffer that cannot be read, changes nothing of the sound. */
  private tell(
    result: SynthesizeResult,
    buffer: AudioBuffer,
    startsInMs: number,
    level: number,
  ): void {
    const tap = this.options.onPlayed;
    if (tap === undefined) return;
    try {
      if (result.format === 'mp3') {
        // What was decoded is what is played, at the rate of the decoded buffer.
        if (typeof buffer.getChannelData !== 'function') return;
        tap(buffer.getChannelData(0), buffer.sampleRate, performance.now() + startsInMs, level);
      } else {
        tap(
          new Float32Array(result.data),
          result.sampleRate,
          performance.now() + startsInMs,
          level,
        );
      }
    } catch {
      // What the sound is told to is none of its business.
    }
  }

  private async decode(context: AudioContext, result: SynthesizeResult): Promise<AudioBuffer> {
    if (result.format === 'mp3') {
      // decodeAudioData detaches the buffer it is given.
      return context.decodeAudioData(result.data.slice(0));
    }
    const samples = new Float32Array(result.data);
    const buffer = context.createBuffer(1, samples.length, result.sampleRate);
    buffer.copyToChannel(samples, 0);
    return buffer;
  }
}

import type { InvokeInput } from '@shared/ipc/schemas';
import type { SynthesizeResult } from '@shared/ipc/types';
import { speechChunks, type LangRun } from '@shared/speech/text';
import { SpeechPlayer, type PlayedTap } from '@renderer/lib/voice/player';

export interface NaturalSpeakOptions {
  onStart: () => void;
  onBoundary: () => void;
  onEnd: () => void;
}

/** How many sentences are synthesised ahead of the one that is playing. */
const LOOKAHEAD = 2;

/** The only thing the natural speaker needs from a window's bridge. */
export interface SynthesisBridge {
  invoke(
    channel: 'speech:synthesize',
    input: InvokeInput<'speech:synthesize'>,
  ): Promise<SynthesizeResult>;
}

/**
 * Speaks a reply with the on-device natural voice (or ElevenLabs). The reply is cut into sentences
 * (and language runs, so Hindi and English parts use the right voice model); the first sentence
 * starts playing as soon as it is ready while the next ones are still being rendered, which keeps
 * the delay before the first word short even for long answers.
 */
export class NaturalSpeaker {
  private readonly player: SpeechPlayer;
  private generation = 0;
  private onEnd: (() => void) | null = null;

  get speaking(): boolean {
    return this.onEnd !== null;
  }

  /** `onPlayed` is told what is played, as it is scheduled (see `PlayedTap`). */
  constructor(
    private readonly bridge: SynthesisBridge,
    options: { onPlayed?: PlayedTap } = {},
  ) {
    this.player = new SpeechPlayer(
      options.onPlayed === undefined ? {} : { onPlayed: options.onPlayed },
    );
  }

  /**
   * Resolves when the whole reply has been spoken (or was cancelled). Rejects only when the very
   * first sentence could not be synthesised, or could not be played (its audio cannot be decoded),
   * so the caller can fall back to another voice; that voice then owns the callbacks, and the end of
   * the speech is not reported by this one. A first sentence that cannot be played is told at once:
   * the sentences that are still being made are not waited for, as the other voice has to begin.
   */
  async speak(text: string, options: NaturalSpeakOptions): Promise<void> {
    this.cancel();
    const chunks = speechChunks(text);
    if (chunks.length === 0) return;

    const generation = ++this.generation;
    this.onEnd = options.onEnd;
    const pending: Array<Promise<SynthesizeResult> | undefined> = [];
    const request = (index: number): Promise<SynthesizeResult> | undefined => {
      const chunk: LangRun | undefined = chunks[index];
      if (!chunk) return undefined;
      pending[index] ??= this.bridge.invoke('speech:synthesize', {
        text: chunk.text,
        lang: chunk.lang,
      });
      return pending[index];
    };
    for (let index = 0; index < Math.min(LOOKAHEAD, chunks.length); index += 1) {
      const started = request(index);
      // A failure is reported through the awaited result below; never leave it unhandled.
      started?.catch(() => undefined);
    }

    const playing: Array<Promise<void>> = [];
    // The first sentence cannot be played: what is queued behind it is not said, and another voice says all of it.
    const first: { failed: boolean; error: unknown } = { failed: false, error: undefined };
    // What waits for a sentence to be made is let go when the first cannot be played (it is told nothing, as it is when there is no
    // sentence left): the other voice has to begin, and the sentences that are still being made are not waited for.
    let firstFailed: () => void = () => undefined;
    const failure = new Promise<undefined>((resolve) => {
      firstFailed = () => resolve(undefined);
    });
    try {
      for (let index = 0; index < chunks.length; index += 1) {
        const result = await Promise.race([request(index), failure]);
        if (!result) break;
        if (generation !== this.generation) return;
        if (first.failed) break;
        const next = request(index + LOOKAHEAD);
        next?.catch(() => undefined);
        if (index === 0) options.onStart();
        else options.onBoundary();
        const clip = this.player.enqueue(result);
        // A failure is told once everything that was queued has played or failed, below; never leave it unhandled.
        clip.catch(() => undefined);
        if (index === 0) {
          clip.catch((error: unknown) => {
            if (generation !== this.generation || first.failed) return;
            first.failed = true;
            first.error = error;
            this.player.stop();
            firstFailed();
          });
        }
        playing.push(clip);
      }
    } catch (error) {
      if (generation !== this.generation) return;
      if (playing.length === 0) {
        // Nothing was played, and the caller falls back to another voice, which owns the callbacks from here on: the end is told
        // by that voice when it has said the words, and not now, or whoever waits for the end starts listening over it.
        this.onEnd = null;
        throw error;
      }
      // A later sentence failed: finish what already plays, skip the rest.
    }

    // The end is told when every clip has played or failed: one that fails does not end the speech while the others go on. When the first one fails the wait is over at once: the player does not settle a clip
    // that it was still decoding when it was stopped (a decoder is not stopped), and the other voice must not wait for a decoder that may be slow or never answer. What such a clip gives later is not
    // played (the stop is past), and a failure of it is handled where it was queued.
    await Promise.race([Promise.allSettled(playing), failure]);
    if (generation !== this.generation) return;
    if (first.failed) {
      this.onEnd = null;
      throw first.error;
    }
    this.finishIfCurrent(generation);
  }

  /** Stops speaking at once; the end callback still fires once. */
  cancel(): void {
    const end = this.onEnd;
    this.generation += 1;
    this.onEnd = null;
    this.player.stop();
    end?.();
  }

  async dispose(): Promise<void> {
    this.cancel();
    await this.player.dispose();
  }

  private finishIfCurrent(generation: number): void {
    if (generation !== this.generation) return;
    const end = this.onEnd;
    this.onEnd = null;
    end?.();
  }
}

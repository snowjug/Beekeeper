/**
 * Requests that are under way, each ended on its own when what allowed them stops: the switch of a feature is turned off, or read-only mode is turned on. A request that looks at the switch and at the mode once,
 * before its first await, goes on after either has turned (c-sec 202915 F1): it is worked on with the signal that this makes instead, which ends when the signal of the caller does and when `halt` is told,
 * and says which of the two did. The request looks at the policy again right before each thing that it changes, as well: this is what ends a call that is waiting for a window, a program or a file.
 */

/** What a signal ends with when it was ended by `halt`: the reason that was told. */
class Halted extends Error {
  constructor(
    readonly why: string,
    words: string,
  ) {
    super(words);
    this.name = 'Halted';
  }
}

export interface Supervisor<Why extends string> {
  /** Ends every request that is under way, with this reason. */
  halt: (why: Why) => void;
  /**
   * Works on a request with a signal that ends when the caller's does and when `halt` is told. `haltedBy` says which reason ended it: null when nothing did (the caller's stop is not a halt).
   */
  run: <T>(
    signal: AbortSignal,
    work: (signal: AbortSignal, haltedBy: () => Why | null) => Promise<T>,
  ) => Promise<T>;
}

/** `words` says each reason in a sentence, for the reason of the signal that the calls underneath see. */
export function createSupervisor<Why extends string>(
  words: Readonly<Record<Why, string>>,
): Supervisor<Why> {
  const running = new Set<AbortController>();
  return {
    halt(why) {
      for (const own of running) own.abort(new Halted(why, words[why]));
    },
    async run(signal, work) {
      const own = new AbortController();
      running.add(own);
      try {
        return await work(AbortSignal.any([signal, own.signal]), () =>
          own.signal.reason instanceof Halted ? (own.signal.reason.why as Why) : null,
        );
      } finally {
        running.delete(own);
      }
    },
  };
}

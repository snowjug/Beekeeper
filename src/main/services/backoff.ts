import type { ClearTimer, SetTimer } from './timers';

/** The wait before the first look, and the longest wait between two looks. */
export const FIRST_LOOK_MS = 1_000;
export const LONGEST_LOOK_MS = 30_000;

/** A look that is waited for is no reason for the process to stay. */
const unrefTimer: SetTimer = (run, ms) => {
  const handle = setTimeout(run, ms);
  handle.unref();
  return handle;
};

const clearUnrefTimer: ClearTimer = (handle) => {
  clearTimeout(handle as NodeJS.Timeout);
};

export interface BackoffOptions {
  /** Looks at what is waited for, and says whether it is done: no look is made after it says so. */
  look: () => boolean;
  setTimer?: SetTimer;
  clearTimer?: ClearTimer;
}

/**
 * Looks again, by itself, at what could not be done and is to be done when it can (a file that a program has open, which it lets go of a moment later). The first look is after a
 * second and each one after it is as late again as the one before, to half a minute, so that a lock that lasts a minute is looked at five or six times and one that lasts an hour at
 * most twice a minute: never a storm of reads. A look is not waited for twice, and none is made once a look says that it is done or the looks are cancelled.
 */
export class Backoff {
  private handle: unknown = null;
  /** The waits made since the looks began (or began again): the next one is as long again as the last. */
  private waits = 0;
  /** Goes up at every cancel, so that a look that is under way knows that it was cancelled while it looked. */
  private round = 0;
  private readonly setTimer: SetTimer;
  private readonly clearTimer: ClearTimer;

  constructor(private readonly options: BackoffOptions) {
    this.setTimer = options.setTimer ?? unrefTimer;
    this.clearTimer = options.clearTimer ?? clearUnrefTimer;
  }

  /** Whether a look is waited for. */
  get waiting(): boolean {
    return this.handle !== null;
  }

  /** Asks for a look after the next wait. A look that is waited for already is not waited for again, and its wait is not shortened: asking often does not look often. */
  arm(): void {
    if (this.handle !== null) return;
    const wait = Math.min(FIRST_LOOK_MS * 2 ** this.waits, LONGEST_LOOK_MS);
    this.waits += 1;
    this.handle = this.setTimer(() => {
      this.handle = null;
      const round = this.round;
      let done = false;
      try {
        done = this.options.look();
      } finally {
        // A look that cancelled the looks (or asked for another) has said what it wanted: nothing is asked in its name.
        if (this.round === round) {
          if (done) this.cancel();
          else this.arm();
        }
      }
    }, wait);
  }

  /** No more looks, and the next ones begin from the first wait again. */
  cancel(): void {
    this.round += 1;
    if (this.handle !== null) this.clearTimer(this.handle);
    this.handle = null;
    this.waits = 0;
  }
}

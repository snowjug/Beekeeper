/**
 * The daily tidying of what Beekeeper learned (ME-13): a timer that looks, a few minutes after the program starts and then every hour, whether a day has passed since what was learned was
 * tidied, and tidies it when it has. It exists ONLY while learning is on: while it is off there is no timer, nothing is read and nothing is done, and turning learning on sets it. It never
 * keeps the program alive (the timer is not waited for), and what it does is a change of the sealed document like any other, so the end of the program waits for it as it waits for them.
 *
 * It is told in fixed words when it could not, and no more: what the disk would not keep is already said in the log by the store. A tidying that fails is tried again later and later (an
 * hour, two, four, and a day at the most), and one that is made starts it over, so that a disk that is full does not make Beekeeper try every hour for ever.
 */
import { failureForLog } from '@shared/failure';
import type { TidyResult } from '@shared/hive/extras/learned';
import type { Logger } from '@shared/logger';

export const DAILY = {
  /** How long after the start, or after learning was turned on, the first look is. */
  first: 2 * 60_000,
  /** How long between two looks. */
  every: 60 * 60_000,
  /** The longest between two tries of a tidying that fails. */
  slowest: 24 * 60 * 60_000,
} as const;

/** What the timer is made of: the program's own timers, or the ones that a test fires by hand. */
export interface Timers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** The timers of the program: they do not keep it alive. */
export const SYSTEM_TIMERS: Timers = {
  set: (callback, ms) => {
    const timer = setTimeout(callback, ms);
    timer.unref();
    return timer;
  },
  clear: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export interface DailyTidyDeps {
  /** Whether learning is on: the one thing that is looked at before anything is read. */
  enabled: () => boolean;
  /** Whether a day has passed since the last tidying (nothing is read for it while learning is off or in a private session). */
  due: () => boolean;
  /** Does the tidying. */
  run: () => Promise<TidyResult>;
  timers: Timers;
  logger: Logger;
}

/** What a refusal that is the disk's is: the file could not be had or kept, and trying again at once would be to ask the same of it. */
const DISK = new Set(['write-failed', 'unknown-outcome', 'unavailable', 'locked', 'damaged']);

export class DailyTidy {
  private handle: unknown = null;
  private started = false;
  /** A look is under way: the next timer is set when it is over, and not before. */
  private looking = false;
  private failures = 0;

  constructor(private readonly deps: DailyTidyDeps) {}

  /** Begins to look, when learning is on. More than once is no more than once. */
  start(): void {
    this.started = true;
    this.arm(DAILY.first);
  }

  /** Ends it: no timer is left, and one that goes off after this does nothing. */
  stop(): void {
    this.started = false;
    this.disarm();
  }

  /** The switch of learning was turned: a timer is set when it is on, and none is left when it is off. */
  modeChanged(): void {
    if (!this.started) return;
    if (this.deps.enabled()) this.arm(DAILY.first);
    else this.disarm();
  }

  private arm(ms: number): void {
    if (!this.started || this.looking || this.handle !== null || !this.deps.enabled()) return;
    this.handle = this.deps.timers.set(() => {
      void this.look();
    }, ms);
  }

  private disarm(): void {
    if (this.handle === null) return;
    this.deps.timers.clear(this.handle);
    this.handle = null;
  }

  private async look(): Promise<void> {
    this.handle = null;
    if (!this.started || !this.deps.enabled()) return;
    this.looking = true;
    try {
      if (this.deps.due()) {
        const result = await this.deps.run();
        this.failures = !result.ok && DISK.has(result.reason) ? this.failures + 1 : 0;
      } else {
        this.failures = 0;
      }
    } catch (error) {
      this.failures += 1;
      this.deps.logger.warn(
        'The daily tidying of what was learned could not be made',
        failureForLog(error),
      );
    } finally {
      this.looking = false;
    }
    this.arm(Math.min(DAILY.slowest, DAILY.every * 2 ** this.failures));
  }
}

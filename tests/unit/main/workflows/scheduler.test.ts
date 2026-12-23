import { describe, expect, it } from 'vitest';
import {
  nextDue as realNextDue,
  SCHEDULE_LIMITS,
  type Schedule,
} from '@shared/hive/workflowSchedule';
import {
  SCHEDULER_GRACE_MS,
  WorkflowScheduler,
  type ScheduleDue,
  type WorkflowSchedulerDeps,
} from '@main/workflows/scheduler';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MAX_TIMEOUT = 2_147_483_647;

const at = (iso: string): number => Date.parse(iso);
/** Wednesday 2026-06-10, five in the morning in UTC. */
const START = at('2026-06-10T05:00:00Z');

const daily = (id: string, time: string, workflowId = `wf-${id}`): Schedule => ({
  id,
  workflowId,
  kind: 'daily',
  at: time,
  paused: false,
});
const weekly = (id: string, days: number[], time: string): Schedule => ({
  id,
  workflowId: `wf-${id}`,
  kind: 'weekly',
  at: time,
  days,
  paused: false,
});
const every = (id: string, minutes: number): Schedule => ({
  id,
  workflowId: `wf-${id}`,
  kind: 'every',
  every: minutes,
  paused: false,
});

interface Queued {
  at: number;
  run: () => void;
}

/** The clock and the timers of the tests: time moves only when a test moves it, and a timer runs only when the time has come. */
class FakeTimers {
  time: number;
  /** Every delay that a timer was asked for. */
  readonly delays: number[] = [];
  /** Every call of clearTimer, with the handle that it was given. */
  readonly clears: unknown[] = [];
  /** The handles that were cleared, with their callbacks, so that a test can run one that the system had already queued. */
  readonly cleared: { handle: unknown; run: () => void }[] = [];
  private readonly queue = new Map<number, Queued>();
  private serial = 0;

  constructor(start: number) {
    this.time = start;
  }

  readonly now = (): number => this.time;

  readonly setTimer = (run: () => void, ms: number): unknown => {
    this.serial += 1;
    this.delays.push(ms);
    this.queue.set(this.serial, { at: this.time + ms, run });
    return this.serial;
  };

  readonly clearTimer = (handle: unknown): void => {
    this.clears.push(handle);
    const queued = this.queue.get(handle as number);
    if (queued === undefined) return;
    this.cleared.push({ handle, run: queued.run });
    this.queue.delete(handle as number);
  };

  get pending(): number {
    return this.queue.size;
  }

  /** When the timers that wait will run, in order. */
  waiting(): number[] {
    return [...this.queue.values()].map((queued) => queued.at).sort((a, b) => a - b);
  }

  /** Moves the time forward to `target`, running every timer that comes due on the way, in order, each at its own time. */
  advanceTo(target: number): void {
    for (let runs = 0; ; runs += 1) {
      if (runs > 20_000) throw new Error('the timers do not stop');
      let first: [number, Queued] | undefined;
      for (const entry of this.queue) {
        if (entry[1].at <= target && (first === undefined || entry[1].at < first[1].at)) {
          first = entry;
        }
      }
      if (first === undefined) break;
      this.queue.delete(first[0]);
      this.time = Math.max(this.time, first[1].at);
      first[1].run();
    }
    this.time = Math.max(this.time, target);
  }

  advanceBy(ms: number): void {
    this.advanceTo(this.time + ms);
  }

  /** The machine sleeps: the time goes on and no timer runs. */
  sleep(ms: number): void {
    this.time += ms;
  }

  /** The machine wakes: the timers that are overdue run now, one after the other, at the time that it is. */
  wake(): void {
    const overdue = [...this.queue.entries()]
      .filter((entry) => entry[1].at <= this.time)
      .sort((a, b) => a[1].at - b[1].at);
    for (const [handle, queued] of overdue) {
      if (!this.queue.delete(handle)) continue;
      queued.run();
    }
  }

  /** The timer that waits fires a little before its time, as a timer of the system may when its clock and the wall clock differ. */
  fireEarly(ms: number): void {
    const first = [...this.queue.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (first === undefined) throw new Error('no timer waits');
    this.queue.delete(first[0]);
    this.time = first[1].at - ms;
    first[1].run();
  }
}

interface Harness {
  clock: FakeTimers;
  scheduler: WorkflowScheduler;
  offers: ScheduleDue[];
  missed: [string, number][];
  logged: unknown[][];
  state: { private: boolean; enabled: boolean; epoch: number; zone: string; reads: number };
}

function setup(
  options: {
    start?: number;
    zone?: string;
    enabled?: boolean;
    epoch?: number;
    deps?: Partial<WorkflowSchedulerDeps>;
  } = {},
): Harness {
  const clock = new FakeTimers(options.start ?? START);
  const state = {
    private: false,
    enabled: options.enabled ?? true,
    epoch: options.epoch ?? 0,
    zone: options.zone ?? 'UTC',
    /** How many times the scheduler asked the program for anything, or handed it a timer. */
    reads: 0,
  };
  const offers: ScheduleDue[] = [];
  const missed: [string, number][] = [];
  const logged: unknown[][] = [];
  const scheduler = new WorkflowScheduler({
    now: () => {
      state.reads += 1;
      return clock.now();
    },
    timeZone: () => {
      state.reads += 1;
      return state.zone;
    },
    setTimer: (run, ms) => {
      state.reads += 1;
      return clock.setTimer(run, ms);
    },
    clearTimer: (handle) => {
      state.reads += 1;
      clock.clearTimer(handle);
    },
    isPrivate: () => {
      state.reads += 1;
      return state.private;
    },
    epoch: () => {
      state.reads += 1;
      return state.epoch;
    },
    enabled: () => {
      state.reads += 1;
      return state.enabled;
    },
    offer: (due) => {
      offers.push(due);
    },
    onMissed: (scheduleId, dueAt) => {
      missed.push([scheduleId, dueAt]);
    },
    logger: {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: (...args) => {
        logged.push(args);
      },
    },
    ...options.deps,
  });
  return { clock, scheduler, offers, missed, logged, state };
}

const due = (scheduleId: string, time: string, workflowId = `wf-${scheduleId}`): ScheduleDue => ({
  scheduleId,
  workflowId,
  at: at(time),
});

/** What a log would hold, as text: an error that was handed to the logger whole shows its message here, which JSON.stringify would not. */
const loggedText = (entries: unknown[][]): string =>
  entries
    .flat()
    .map((part) => String(part))
    .join(' | ');

describe('what is waited for', () => {
  it('arms nothing while there is nothing to wait for', () => {
    const { clock, scheduler } = setup();
    expect(clock.pending).toBe(0);
    scheduler.set([]);
    expect(clock.pending).toBe(0);
    scheduler.set([{ ...daily('a', '08:00'), paused: true }]);
    expect(clock.pending).toBe(0);
    scheduler.rearm();
    expect(clock.pending).toBe(0);
  });

  it('arms nothing while the switch is off, and arms when it is on and rearm() is asked', () => {
    const { clock, scheduler, state, offers } = setup({ enabled: false });
    scheduler.set([daily('a', '08:00')]);
    expect(clock.pending).toBe(0);
    state.enabled = true;
    scheduler.rearm();
    expect(clock.waiting()).toEqual([at('2026-06-10T08:00:00Z')]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toEqual([due('a', '2026-06-10T08:00:00Z')]);
  });

  it('arms one timer, for the earliest of the schedules, at its time', () => {
    const { clock, scheduler } = setup();
    scheduler.set([daily('a', '09:30'), daily('b', '08:00'), weekly('c', [3], '12:00')]);
    expect(clock.pending).toBe(1);
    expect(clock.delays).toEqual([3 * HOUR]);
  });

  it('keeps one timer at a time through everything it does', () => {
    const { clock, scheduler } = setup();
    scheduler.set([daily('a', '08:00'), daily('b', '08:00'), every('c', 5)]);
    for (let step = 0; step < 40; step += 1) {
      clock.advanceBy(7 * MINUTE + step * 13 * SECOND);
      expect(clock.pending).toBeLessThanOrEqual(1);
      if (step === 10) scheduler.rearm();
      if (step === 20) scheduler.set([daily('a', '08:00'), every('c', 5)]);
      expect(clock.pending).toBeLessThanOrEqual(1);
    }
  });

  it('does not arm a schedule that is not valid, however it came', () => {
    const { clock, scheduler, offers } = setup();
    const result = scheduler.set([
      every('fast', 1),
      { ...daily('late', '25:00') },
      { ...daily('ok', '08:00') },
    ]);
    expect(result).toEqual({ kept: 1, ignored: 2 });
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers.map((offer) => offer.scheduleId)).toEqual(['ok']);
  });
});

describe('offering at the time', () => {
  it('offers at the time that is due, once, with the schedule, the workflow and the time that was due', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00', 'wf-morning')]);
    clock.advanceTo(at('2026-06-10T07:59:59.999Z'));
    expect(offers).toEqual([]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toEqual([due('a', '2026-06-10T08:00:00Z', 'wf-morning')]);
    clock.advanceTo(at('2026-06-10T23:59:00Z'));
    expect(offers).toHaveLength(1);
    expect(clock.waiting()).toEqual([at('2026-06-11T08:00:00Z')]);
  });

  it('goes on day after day, and the weekly and the every schedules with it', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00'), weekly('b', [5], '09:00'), every('c', 360)]);
    clock.advanceTo(at('2026-06-13T00:00:00Z'));
    const of = (id: string): number[] =>
      offers.filter((offer) => offer.scheduleId === id).map((offer) => offer.at);
    expect(of('a')).toEqual([
      at('2026-06-10T08:00:00Z'),
      at('2026-06-11T08:00:00Z'),
      at('2026-06-12T08:00:00Z'),
    ]);
    expect(of('b')).toEqual([at('2026-06-12T09:00:00Z')]);
    expect(of('c')).toEqual([
      at('2026-06-10T06:00:00Z'),
      at('2026-06-10T12:00:00Z'),
      at('2026-06-10T18:00:00Z'),
      at('2026-06-11T00:00:00Z'),
      at('2026-06-11T06:00:00Z'),
      at('2026-06-11T12:00:00Z'),
      at('2026-06-11T18:00:00Z'),
      at('2026-06-12T00:00:00Z'),
      at('2026-06-12T06:00:00Z'),
      at('2026-06-12T12:00:00Z'),
      at('2026-06-12T18:00:00Z'),
      at('2026-06-13T00:00:00Z'),
    ]);
    // A timer that has run is not cleared: nothing was cleared in these days.
    expect(clock.clears).toEqual([]);
  });

  it('does not offer when its timer runs a little early, and waits for the rest', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00')]);
    clock.fireEarly(10);
    expect(offers).toEqual([]);
    expect(clock.waiting()).toEqual([at('2026-06-10T08:00:00Z')]);
    expect(clock.delays.at(-1)).toBe(10);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toEqual([due('a', '2026-06-10T08:00:00Z')]);
  });

  it('does not offer for a time that came while it was being set: the first time is after now', () => {
    const { clock, scheduler, offers } = setup({ start: at('2026-06-10T08:00:00Z') });
    scheduler.set([daily('a', '08:00')]);
    clock.advanceBy(10 * SECOND);
    expect(offers).toEqual([]);
    expect(clock.waiting()).toEqual([at('2026-06-11T08:00:00Z')]);
  });

  it('gives each offer a copy that nobody else holds', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00')]);
    clock.advanceTo(at('2026-06-11T08:00:00Z'));
    expect(offers).toHaveLength(2);
    expect(offers[0]).not.toBe(offers[1]);
  });
});

describe('a stop', () => {
  it('between the arming and the due time: nothing is offered, and nothing until resume()', () => {
    const { clock, scheduler, offers, state } = setup();
    scheduler.set([daily('a', '08:00')]);
    state.epoch += 1;
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toEqual([]);
    expect(scheduler.isPaused()).toBe(true);
    expect(clock.pending).toBe(0);
    clock.advanceTo(at('2026-06-12T09:00:00Z'));
    expect(offers).toEqual([]);
    scheduler.resume();
    expect(scheduler.isPaused()).toBe(false);
    clock.advanceTo(at('2026-06-13T09:00:00Z'));
    expect(offers).toEqual([due('a', '2026-06-13T08:00:00Z')]);
  });

  it('is remembered when it comes with a private session, or with the switch off', () => {
    for (const closed of ['private', 'enabled'] as const) {
      const { clock, scheduler, offers, state } = setup();
      scheduler.set([daily('a', '08:00')]);
      state.epoch += 1;
      if (closed === 'private') state.private = true;
      else state.enabled = false;
      clock.advanceTo(at('2026-06-10T08:00:00Z'));
      state.private = false;
      state.enabled = true;
      scheduler.rearm();
      clock.advanceTo(at('2026-06-12T09:00:00Z'));
      expect(offers, closed).toEqual([]);
      expect(scheduler.isPaused(), closed).toBe(true);
    }
  });

  it('is not lifted by set() or rearm(): only resume() lifts it', () => {
    const { clock, scheduler, offers, state } = setup();
    scheduler.set([daily('a', '08:00')]);
    state.epoch += 1;
    scheduler.rearm();
    expect(clock.pending).toBe(0);
    expect(scheduler.isPaused()).toBe(true);
    scheduler.set([daily('a', '08:00'), daily('b', '09:00')]);
    expect(clock.pending).toBe(0);
    clock.advanceTo(at('2026-06-11T10:00:00Z'));
    expect(offers).toEqual([]);
    scheduler.resume();
    expect(clock.pending).toBe(1);
  });

  it('is seen by isPaused() at once, before any time comes due', () => {
    const { scheduler, state } = setup();
    scheduler.set([daily('a', '08:00')]);
    expect(scheduler.isPaused()).toBe(false);
    state.epoch += 1;
    expect(scheduler.isPaused()).toBe(true);
  });

  it('is remembered: the number being what it was again does not lift it, only resume() does', () => {
    const { clock, scheduler, offers, state } = setup();
    scheduler.set([daily('a', '08:00')]);
    state.epoch += 1;
    expect(scheduler.isPaused()).toBe(true);
    state.epoch -= 1;
    expect(scheduler.isPaused()).toBe(true);
    clock.advanceTo(at('2026-06-11T09:00:00Z'));
    expect(offers).toEqual([]);
    scheduler.resume();
    expect(scheduler.isPaused()).toBe(false);
  });

  it('is told by isPaused() without a throw when the epoch cannot be read', () => {
    let throwing = false;
    const { scheduler } = setup({
      deps: {
        epoch: () => {
          if (throwing) throw new Error('SECRET-TEXT');
          return 0;
        },
      },
    });
    throwing = true;
    expect(scheduler.isPaused()).toBe(false);
    scheduler.pause();
    expect(scheduler.isPaused()).toBe(true);
  });

  it('is the epoch as it was when the scheduler was made, and as it is when resume() is called', () => {
    const { clock, scheduler, offers, state } = setup({ epoch: 41 });
    scheduler.set([daily('a', '08:00')]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toHaveLength(1);
    state.epoch = 42;
    scheduler.pause();
    scheduler.resume();
    clock.advanceTo(at('2026-06-11T08:00:00Z'));
    expect(offers).toHaveLength(2);
    state.epoch = 43;
    clock.advanceTo(at('2026-06-12T08:00:00Z'));
    expect(offers).toHaveLength(2);
  });
});

describe('a private session', () => {
  it('at the time that is due: no offer, and the offer is skipped, not delayed', () => {
    const { clock, scheduler, offers, missed, state } = setup();
    scheduler.set([daily('a', '08:00')]);
    clock.advanceTo(at('2026-06-10T07:59:00Z'));
    state.private = true;
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    state.private = false;
    clock.advanceTo(at('2026-06-10T08:01:30Z'));
    expect(offers).toEqual([]);
    expect(missed).toEqual([]);
    clock.advanceTo(at('2026-06-11T08:00:00Z'));
    expect(offers).toEqual([due('a', '2026-06-11T08:00:00Z')]);
  });

  it('is read at the due time, so a session that began and ended between two times changes nothing', () => {
    const { clock, scheduler, offers, state } = setup();
    scheduler.set([daily('a', '08:00')]);
    state.private = true;
    clock.advanceTo(at('2026-06-10T06:00:00Z'));
    state.private = false;
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toHaveLength(1);
  });

  it('leaves no trace: nothing is logged and nobody is told of a time that was missed in it', () => {
    const { clock, scheduler, offers, missed, logged, state } = setup();
    scheduler.set([daily('a', '08:00')]);
    state.private = true;
    clock.sleep(4 * HOUR);
    clock.wake();
    expect(offers).toEqual([]);
    expect(missed).toEqual([]);
    expect(logged).toEqual([]);
  });
});

describe('the switch', () => {
  it('turned off at the due time: no offer, and nobody is told of a missed time', () => {
    const { clock, scheduler, offers, missed, state } = setup();
    scheduler.set([daily('a', '08:00')]);
    state.enabled = false;
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toEqual([]);
    expect(clock.pending).toBe(0);
    clock.sleep(5 * DAY);
    scheduler.rearm();
    expect(missed).toEqual([]);
    state.enabled = true;
    scheduler.rearm();
    clock.advanceBy(DAY);
    expect(offers).toHaveLength(1);
  });
});

describe('a schedule that is on hold', () => {
  it('is kept and never offered, while the others are', () => {
    const { clock, scheduler, offers } = setup();
    expect(scheduler.set([{ ...daily('a', '08:00'), paused: true }, daily('b', '08:00')])).toEqual({
      kept: 2,
      ignored: 0,
    });
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers.map((offer) => offer.scheduleId)).toEqual(['b']);
    scheduler.set([daily('a', '08:00'), daily('b', '08:00')]);
    clock.advanceTo(at('2026-06-11T08:00:00Z'));
    expect(offers.map((offer) => offer.scheduleId)).toEqual(['b', 'a', 'b']);
  });
});

describe('a wake that is late', () => {
  it('after more than 2 minutes: the time is skipped and reported, and the next is armed from now', () => {
    const { clock, scheduler, offers, missed } = setup();
    scheduler.set([daily('a', '08:00')]);
    clock.sleep(3 * HOUR + 2 * MINUTE + 1);
    clock.wake();
    expect(offers).toEqual([]);
    expect(missed).toEqual([['a', at('2026-06-10T08:00:00Z')]]);
    expect(clock.waiting()).toEqual([at('2026-06-11T08:00:00Z')]);
    clock.advanceTo(at('2026-06-11T08:00:00Z'));
    expect(offers).toEqual([due('a', '2026-06-11T08:00:00Z')]);
    expect(missed).toHaveLength(1);
  });

  it('at exactly 2 minutes: it is still offered; one millisecond more and it is skipped', () => {
    expect(SCHEDULER_GRACE_MS).toBe(2 * MINUTE);
    const onTime = setup();
    onTime.scheduler.set([daily('a', '08:00')]);
    onTime.clock.sleep(3 * HOUR + SCHEDULER_GRACE_MS);
    onTime.clock.wake();
    expect(onTime.offers).toEqual([due('a', '2026-06-10T08:00:00Z')]);
    expect(onTime.missed).toEqual([]);

    const late = setup();
    late.scheduler.set([daily('a', '08:00')]);
    late.clock.sleep(3 * HOUR + SCHEDULER_GRACE_MS + 1);
    late.clock.wake();
    expect(late.offers).toEqual([]);
    expect(late.missed).toEqual([['a', at('2026-06-10T08:00:00Z')]]);
  });

  it('is judged for each schedule by how late its own time is', () => {
    const { clock, scheduler, offers, missed } = setup();
    scheduler.set([daily('a', '08:00'), daily('b', '08:02'), daily('c', '08:03')]);
    clock.sleep(3 * HOUR + 3 * MINUTE + 30 * SECOND);
    clock.wake();
    expect(offers).toEqual([due('b', '2026-06-10T08:02:00Z'), due('c', '2026-06-10T08:03:00Z')]);
    expect(missed).toEqual([['a', at('2026-06-10T08:00:00Z')]]);
    expect(clock.waiting()).toEqual([at('2026-06-11T08:00:00Z')]);
  });

  it('does not offer what was due a whole day ago, and skips every time that passed in a long sleep', () => {
    const { clock, scheduler, offers, missed } = setup();
    scheduler.set([daily('a', '08:00'), every('e', 30)]);
    clock.sleep(5 * DAY + 2 * HOUR);
    clock.wake();
    expect(offers).toEqual([]);
    expect(missed.map(([id]) => id).sort()).toEqual(['a', 'e']);
    expect(clock.pending).toBe(1);
    expect(clock.waiting()[0]).toBeGreaterThan(clock.now());
  });

  it('after a resume from sleep, rearm() offers what is still within the 2 minutes and skips the rest', () => {
    const within = setup();
    within.scheduler.set([daily('a', '08:00')]);
    within.clock.sleep(3 * HOUR + MINUTE);
    within.scheduler.rearm();
    expect(within.offers).toEqual([due('a', '2026-06-10T08:00:00Z')]);
    expect(within.clock.waiting()).toEqual([at('2026-06-11T08:00:00Z')]);
    within.clock.advanceTo(at('2026-06-11T08:00:00Z'));
    expect(within.offers).toHaveLength(2);

    const over = setup();
    over.scheduler.set([daily('a', '08:00')]);
    over.clock.sleep(3 * HOUR + 2 * MINUTE + 1);
    over.scheduler.rearm();
    expect(over.offers).toEqual([]);
    expect(over.missed).toEqual([['a', at('2026-06-10T08:00:00Z')]]);
    expect(over.clock.waiting()).toEqual([at('2026-06-11T08:00:00Z')]);
  });

  it('that wakes the old timer after rearm() has already offered: the time is not offered twice', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00')]);
    clock.sleep(3 * HOUR + MINUTE);
    scheduler.rearm();
    clock.wake();
    expect(offers).toHaveLength(1);
  });

  it('after the clock was put back: nothing is offered early, and the time that is due is waited for', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00')]);
    clock.advanceTo(at('2026-06-10T07:30:00Z'));
    clock.time = at('2026-06-10T06:00:00Z');
    scheduler.rearm();
    expect(clock.waiting()).toEqual([at('2026-06-10T08:00:00Z')]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toHaveLength(1);
  });

  // c-cor 083709 F3 (P1): after an offer at 08:00 the clock is put back to 07:59 (a correction of Windows) and the times are worked out again: 08:00 was due once more, and offered twice.
  describe('after the clock was put back behind a time that was dealt with', () => {
    it('does not offer the time that was offered again, and waits for the next day', () => {
      const { clock, scheduler, offers } = setup();
      scheduler.set([daily('a', '08:00')]);
      clock.advanceTo(at('2026-06-10T08:00:00Z'));
      expect(offers).toEqual([due('a', '2026-06-10T08:00:00Z')]);

      clock.time = at('2026-06-10T07:59:00Z');
      scheduler.rearm();
      expect(clock.waiting()).toEqual([at('2026-06-11T08:00:00Z')]);
      clock.advanceTo(at('2026-06-10T08:30:00Z'));

      expect(offers).toHaveLength(1);
      clock.advanceTo(at('2026-06-11T08:00:00Z'));
      expect(offers).toEqual([due('a', '2026-06-10T08:00:00Z'), due('a', '2026-06-11T08:00:00Z')]);
    });

    it('does not deal with a time that was skipped again either', () => {
      const { clock, scheduler, offers, missed } = setup();
      scheduler.set([daily('a', '08:00')]);
      clock.sleep(3 * HOUR + 3 * MINUTE);
      clock.wake();
      expect(missed).toEqual([['a', at('2026-06-10T08:00:00Z')]]);

      clock.time = at('2026-06-10T07:59:00Z');
      scheduler.rearm();
      clock.advanceTo(at('2026-06-10T08:30:00Z'));

      expect(offers).toEqual([]);
      expect(missed).toHaveLength(1);
    });

    it('works the next time of a schedule that repeats out from the last time that was dealt with, and not from the clock that went back', () => {
      const { clock, scheduler, offers } = setup();
      scheduler.set([every('e', 10)]);
      clock.advanceTo(START + 10 * MINUTE);
      expect(offers).toEqual([due('e', '2026-06-10T05:10:00Z')]);

      clock.time = START;
      scheduler.rearm();

      expect(clock.waiting()).toEqual([START + 20 * MINUTE]);
      clock.advanceTo(START + 19 * MINUTE);
      expect(offers).toHaveLength(1);
    });

    it('keeps what was dealt with when the same list is handed in again, and begins afresh with a schedule that was changed', () => {
      const { clock, scheduler, offers } = setup();
      scheduler.set([daily('a', '08:00')]);
      clock.advanceTo(at('2026-06-10T08:00:00Z'));
      clock.time = at('2026-06-10T07:59:00Z');

      scheduler.set([daily('a', '08:00')]);
      clock.advanceTo(at('2026-06-10T08:30:00Z'));
      expect(offers).toHaveLength(1);

      clock.time = at('2026-06-10T07:50:00Z');
      scheduler.set([daily('a', '07:55')]);
      clock.advanceTo(at('2026-06-10T07:55:00Z'));
      expect(offers).toEqual([due('a', '2026-06-10T08:00:00Z'), due('a', '2026-06-10T07:55:00Z')]);
    });
  });
});

describe('a change of the zone', () => {
  it('moves the next time to the clock of the new zone when rearm() is asked', () => {
    const { clock, scheduler, offers, state } = setup({ zone: 'America/New_York' });
    scheduler.set([daily('a', '08:00')]);
    expect(clock.waiting()).toEqual([at('2026-06-10T12:00:00Z')]);
    state.zone = 'Europe/London';
    scheduler.rearm();
    expect(clock.pending).toBe(1);
    expect(clock.waiting()).toEqual([at('2026-06-10T07:00:00Z')]);
    clock.advanceTo(at('2026-06-10T12:00:00Z'));
    expect(offers).toEqual([due('a', '2026-06-10T07:00:00Z')]);
  });

  it('reads the zone each time that it works out a time, so the next day is on the new clock', () => {
    const { clock, scheduler, offers, state } = setup({ zone: 'America/New_York' });
    scheduler.set([daily('a', '08:00')]);
    clock.advanceTo(at('2026-06-10T12:00:00Z'));
    state.zone = 'Asia/Kolkata';
    clock.advanceTo(at('2026-06-12T12:00:00Z'));
    expect(offers.map((offer) => offer.at)).toEqual([
      at('2026-06-10T12:00:00Z'),
      at('2026-06-11T12:00:00Z'),
      at('2026-06-12T02:30:00Z'),
    ]);
  });

  it('is seen at the end of a wait that is cut, and the time of the new zone is offered, not that of the old one (c-cor 142657 F3)', () => {
    const { clock, scheduler, offers, state } = setup({ deps: { maxWaitMs: MINUTE } });
    scheduler.set([daily('a', '08:00')]);
    // London is an hour ahead of UTC in June.
    state.zone = 'Europe/London';
    clock.advanceTo(at('2026-06-10T09:00:00Z'));
    expect(offers).toEqual([due('a', '2026-06-10T07:00:00Z')]);
  });

  it('offers at that look a time that the new zone made due within the grace', () => {
    const { clock, scheduler, offers, state } = setup({ deps: { maxWaitMs: MINUTE } });
    scheduler.set([daily('a', '08:00')]);
    clock.advanceTo(at('2026-06-10T07:00:30Z'));
    state.zone = 'Europe/London';
    clock.advanceBy(MINUTE);
    expect(offers).toEqual([due('a', '2026-06-10T07:00:00Z')]);
  });

  it('offers nothing at the old time when the zone changed just before it was due (c-adv 182814 F5)', () => {
    const { clock, scheduler, offers, state } = setup({ deps: { maxWaitMs: MINUTE } });
    scheduler.set([daily('a', '08:00')]);
    clock.advanceTo(at('2026-06-10T07:59:30Z'));
    // Four hours behind UTC in June: eight there is noon here.
    state.zone = 'America/New_York';
    clock.advanceTo(at('2026-06-10T11:59:00Z'));
    expect(offers).toEqual([]);
    clock.advanceTo(at('2026-06-10T12:00:00Z'));
    expect(offers).toEqual([due('a', '2026-06-10T12:00:00Z')]);
  });

  it.each([
    // London is an hour ahead of UTC in June: seven here is eight there, so the time of the new zone came while it slept.
    ['Europe/London', '2026-06-10T07:01:00Z', [due('a', '2026-06-10T07:00:00Z')]],
    // New York is four hours behind: eight here is four there, and eight there is still to come.
    ['America/New_York', '2026-06-10T08:01:00Z', []],
  ])(
    'works the zone of %s out before what is overdue at a wake (c-cor 190624 F1)',
    (zone, wokeAt, offered) => {
      const { clock, scheduler, offers, state } = setup();
      scheduler.set([daily('a', '08:00')]);
      clock.advanceTo(at('2026-06-10T06:00:00Z'));
      clock.sleep(at(wokeAt) - clock.now());
      state.zone = zone;
      scheduler.rearm();
      expect(offers).toEqual(offered);
    },
  );

  it.each([
    // Sixteen hours ahead: eight of that day is long past in Tokyo, so it is offered as it was due.
    ['America/Los_Angeles', 'Asia/Tokyo', '2026-06-10T15:00:00Z'],
    // Sixteen hours behind: eight of that day is still to come in Los Angeles, and is waited for.
    ['Asia/Tokyo', 'America/Los_Angeles', '2026-06-11T15:00:00Z'],
  ])(
    'keeps to the day of a time after a move of more than half a day, from %s to %s (c-win 225700 F1)',
    (from, to, offeredAt) => {
      const { clock, scheduler, offers, state } = setup({ zone: from });
      scheduler.set([daily('a', '08:00')]);
      state.zone = to;
      clock.advanceTo(at(offeredAt));
      expect(offers.map((offer) => offer.at)).toEqual([at(offeredAt)]);
    },
  );

  it.each([daily('a', '02:30'), weekly('a', [0], '02:30')])(
    'keeps the time of a $kind schedule on the day of a time that the old clock skipped, and not the time that it jumped to (c-win 005756 F1)',
    (schedule) => {
      // New York skips 02:00 to 02:59 on 8 March 2026 (a Sunday), so 02:30 is due there at 07:00Z, as 03:00. Phoenix does not jump: 02:30 there is 09:30Z.
      const { clock, scheduler, offers, state } = setup({
        zone: 'America/New_York',
        start: at('2026-03-08T06:00:00Z'),
        deps: { maxWaitMs: MINUTE },
      });
      scheduler.set([schedule]);
      clock.advanceTo(at('2026-03-08T06:59:30Z'));
      state.zone = 'America/Phoenix';
      clock.advanceTo(at('2026-03-08T10:00:00Z'));
      expect(offers.map((offer) => offer.at)).toEqual([at('2026-03-08T09:30:00Z')]);
    },
  );

  it.each([daily('a', '23:30'), weekly('a', [6], '23:30')])(
    'keeps the day of a $kind time that the old clock skipped into the next day (c-cor 012134 F1)',
    (schedule) => {
      // Nuuk skips from 22:59:59 on Saturday 28 March 2026 to midnight, so 23:30 of that day is due at 01:00Z on the 29th. In Noronha, 23:30 of that Saturday is 01:30Z.
      const { clock, scheduler, offers, state } = setup({
        zone: 'America/Nuuk',
        start: at('2026-03-29T00:00:00Z'),
        deps: { maxWaitMs: MINUTE },
      });
      scheduler.set([schedule]);
      clock.advanceTo(at('2026-03-29T00:59:30Z'));
      state.zone = 'America/Noronha';
      clock.advanceTo(at('2026-03-29T02:00:00Z'));
      expect(offers.map((offer) => offer.at)).toEqual([at('2026-03-29T01:30:00Z')]);
    },
  );

  it('keeps the day of a time when a whole day before it was skipped (c-adv 032255 F2)', () => {
    // Apia skipped Friday 30 December 2011, so midnight of that day and of the Saturday are the one instant 10:00Z. In Pago Pago, that Saturday begins at 11:00Z of the 31st.
    const { clock, scheduler, offers, state } = setup({
      zone: 'Pacific/Apia',
      start: at('2011-12-30T09:59:30Z'),
      deps: { maxWaitMs: MINUTE },
    });
    scheduler.set([weekly('a', [6], '00:00')]);
    state.zone = 'Pacific/Pago_Pago';
    clock.advanceTo(at('2011-12-30T12:00:00Z'));
    expect(offers).toEqual([]);
    clock.advanceTo(at('2011-12-31T11:00:00Z'));
    expect(offers.map((offer) => offer.at)).toEqual([at('2011-12-31T11:00:00Z')]);
  });

  it.each([daily('a', '00:00'), weekly('a', [5], '00:00'), weekly('a', [5, 6], '00:00')])(
    'takes a time that a skipped day shares with the next one for the earlier of them that is chosen, for a $kind time (c-cor 050411 F1)',
    (schedule) => {
      const { clock, scheduler, offers, state } = setup({
        zone: 'Pacific/Apia',
        start: at('2011-12-30T09:59:30Z'),
        deps: { maxWaitMs: MINUTE },
      });
      scheduler.set([schedule]);
      state.zone = 'Pacific/Pago_Pago';
      clock.advanceTo(at('2011-12-30T10:59:00Z'));
      expect(offers).toEqual([]);
      clock.advanceTo(at('2011-12-30T11:00:00Z'));
      expect(offers.map((offer) => offer.at)).toEqual([at('2011-12-30T11:00:00Z')]);
    },
  );

  it('keeps the day that a change of the zone held a time for, at a wake and at every rearm() after it (c-adv 011118 F3)', () => {
    // Kiritimati is 25 hours ahead of Pago Pago: 08:00 on 11 June is 18:00Z of the 10th in the one, and 19:00Z of the 11th in the other.
    const { clock, scheduler, offers, state } = setup({
      zone: 'Pacific/Kiritimati',
      start: at('2026-06-10T17:59:30Z'),
    });
    scheduler.set([daily('a', '08:00')]);
    clock.sleep(at('2026-06-10T18:00:30Z') - clock.now());
    state.zone = 'Pacific/Pago_Pago';
    scheduler.rearm();
    clock.advanceTo(at('2026-06-10T18:30:00Z'));
    scheduler.rearm();
    scheduler.set([daily('a', '08:00')]);
    clock.advanceTo(at('2026-06-11T18:59:00Z'));
    expect(offers).toEqual([]);
    clock.advanceTo(at('2026-06-12T19:00:00Z'));
    expect(offers.map((offer) => offer.at)).toEqual([
      at('2026-06-11T19:00:00Z'),
      at('2026-06-12T19:00:00Z'),
    ]);
  });

  it('lets go of the held time at the next change of the zone, and works the times out in the new one', () => {
    const { clock, scheduler, offers, state } = setup({
      zone: 'Pacific/Kiritimati',
      start: at('2026-06-10T17:59:30Z'),
    });
    scheduler.set([daily('a', '08:00')]);
    clock.sleep(at('2026-06-10T18:00:30Z') - clock.now());
    state.zone = 'Pacific/Pago_Pago';
    scheduler.rearm();
    state.zone = 'Pacific/Kiritimati';
    scheduler.rearm();
    clock.advanceTo(at('2026-06-11T18:00:00Z'));
    expect(offers.map((offer) => offer.at)).toEqual([
      at('2026-06-10T18:00:00Z'),
      at('2026-06-11T18:00:00Z'),
    ]);
  });

  it('offers a time of every few minutes as it was due after a change of the zone, for it knows no zone', () => {
    const { clock, scheduler, offers, state } = setup({ zone: 'Asia/Tokyo' });
    scheduler.set([every('e', 5)]);
    state.zone = 'America/Los_Angeles';
    clock.advanceTo(at('2026-06-10T05:05:00Z'));
    expect(offers.map((offer) => offer.at)).toEqual([at('2026-06-10T05:05:00Z')]);
  });

  it('offers nothing and does not stop when the zone is not one that is known', () => {
    const { clock, scheduler, offers, state } = setup();
    state.zone = 'Not/AZone';
    scheduler.set([daily('a', '08:00'), every('e', 5)]);
    expect(clock.pending).toBe(0);
    state.zone = 'UTC';
    scheduler.rearm();
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers.some((offer) => offer.scheduleId === 'a')).toBe(true);
  });
});

describe('schedules that are due at the same minute', () => {
  it('are all offered once, in the order of their ids, whatever the order of the list', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([
      daily('c', '08:00'),
      daily('B', '08:00'),
      daily('a', '08:00'),
      daily('z', '09:00'),
    ]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers.map((offer) => offer.scheduleId)).toEqual(['B', 'a', 'c']);
    clock.advanceTo(at('2026-06-11T08:00:00Z'));
    expect(offers.map((offer) => offer.scheduleId)).toEqual(['B', 'a', 'c', 'z', 'B', 'a', 'c']);
  });

  it('are offered in the order of their times first, when a wake finds several that are due', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:01'), daily('b', '08:00')]);
    clock.sleep(3 * HOUR + 90 * SECOND);
    clock.wake();
    expect(offers.map((offer) => offer.scheduleId)).toEqual(['b', 'a']);
  });

  it('are offered once each when the same workflow has two of them', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00', 'wf-same'), daily('b', '08:00', 'wf-same')]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toEqual([
      due('a', '2026-06-10T08:00:00Z', 'wf-same'),
      due('b', '2026-06-10T08:00:00Z', 'wf-same'),
    ]);
  });
});

describe('replacing the list', () => {
  it('clears the old timer: the old schedule is not offered, the new one is, once', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('old', '08:00')]);
    scheduler.set([daily('new', '08:00')]);
    expect(clock.pending).toBe(1);
    expect(clock.clears).toEqual([1]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toEqual([due('new', '2026-06-10T08:00:00Z')]);
  });

  it('does not offer twice when the callback of the old timer runs anyway, as one that was already queued', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00')]);
    scheduler.set([daily('a', '08:00')]);
    clock.time = at('2026-06-10T08:00:00Z');
    for (const stale of clock.cleared) stale.run();
    expect(offers).toEqual([]);
    clock.wake();
    expect(offers).toEqual([due('a', '2026-06-10T08:00:00Z')]);
    for (const stale of clock.cleared) stale.run();
    expect(offers).toHaveLength(1);
  });

  it('with an empty list, stops everything', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00')]);
    scheduler.set([]);
    expect(clock.pending).toBe(0);
    clock.advanceTo(at('2026-06-12T00:00:00Z'));
    expect(offers).toEqual([]);
  });

  it('keeps at most 20 schedules, the first of the list, and ignores the rest and what is not valid or is repeated', () => {
    expect(SCHEDULE_LIMITS.schedules).toBe(20);
    const { clock, scheduler, offers } = setup();
    const list: Schedule[] = Array.from({ length: 21 }, (_unused, index) =>
      daily(`s${String(index).padStart(2, '0')}`, '08:00'),
    );
    expect(scheduler.set(list)).toEqual({ kept: 20, ignored: 1 });
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toHaveLength(20);
    expect(offers.map((offer) => offer.scheduleId)).not.toContain('s20');
    expect(offers.map((offer) => offer.scheduleId)).toContain('s19');

    const mixed = setup();
    expect(
      mixed.scheduler.set([
        daily('a', '08:00', 'wf-first'),
        daily('a', '09:00', 'wf-second'),
        every('b', 4),
        every('c', 5),
      ]),
    ).toEqual({ kept: 2, ignored: 2 });
    mixed.clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(mixed.offers.filter((offer) => offer.scheduleId === 'a')).toEqual([
      due('a', '2026-06-10T08:00:00Z', 'wf-first'),
    ]);
  });

  it('counts the 20 after the schedules that are not valid or repeated are left out', () => {
    const { scheduler } = setup();
    const list: Schedule[] = [every('bad', 1), daily('rep', '08:00'), daily('rep', '09:00')];
    for (let index = 0; index < 20; index += 1) list.push(daily(`ok${index}`, '10:00'));
    expect(scheduler.set(list)).toEqual({ kept: 20, ignored: 3 });
  });

  it('is not changed by the list that it was given being changed afterwards', () => {
    const { clock, scheduler, offers } = setup();
    const list = [daily('a', '08:00')];
    scheduler.set(list);
    list.length = 0;
    list.push(daily('x', '07:00'));
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers.map((offer) => offer.scheduleId)).toEqual(['a']);
  });
});

describe('a wait that is longer than a timer can be', () => {
  it('is cut in pieces, and the offer is made when the whole of it has passed', () => {
    const month = 40 * DAY;
    const { clock, scheduler, offers } = setup({
      deps: { nextDue: (_schedule, after) => after + month },
    });
    scheduler.set([daily('a', '08:00')]);
    const started = clock.now();
    expect(clock.delays).toEqual([MAX_TIMEOUT]);
    clock.advanceTo(started + MAX_TIMEOUT);
    expect(offers).toEqual([]);
    expect(clock.delays).toEqual([MAX_TIMEOUT, month - MAX_TIMEOUT]);
    clock.advanceTo(started + month - 1);
    expect(offers).toEqual([]);
    clock.advanceTo(started + month);
    expect(offers).toEqual([{ scheduleId: 'a', workflowId: 'wf-a', at: started + month }]);
  });

  it('is one piece when it is exactly as long as a timer can be, and two when it is a millisecond more', () => {
    for (const [extra, delays] of [
      [0, 1],
      [1, 2],
    ] as const) {
      let asked = 0;
      const { clock, scheduler, offers } = setup({
        deps: {
          nextDue: (_schedule, after) => {
            asked += 1;
            return asked === 1 ? after + MAX_TIMEOUT + extra : null;
          },
        },
      });
      scheduler.set([daily('a', '08:00')]);
      clock.advanceBy(MAX_TIMEOUT + extra);
      expect(offers, `${extra}`).toHaveLength(1);
      expect(clock.delays.length, `${extra}`).toBe(delays);
      expect(Math.max(...clock.delays)).toBeLessThanOrEqual(MAX_TIMEOUT);
    }
  });

  it('is never asked of a timer as a negative or a fractional time', () => {
    const { clock, scheduler } = setup();
    scheduler.set([daily('a', '08:00'), every('b', 5), weekly('c', [0], '00:00')]);
    clock.advanceTo(at('2026-06-14T00:00:00Z'));
    for (const delay of clock.delays) {
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThanOrEqual(MAX_TIMEOUT);
      expect(Number.isInteger(delay)).toBe(true);
    }
  });
});

describe('dispose', () => {
  it('clears the timer, offers nothing after it, and ignores every later call', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00')]);
    scheduler.dispose();
    expect(clock.pending).toBe(0);
    expect(clock.clears).toEqual([1]);
    clock.advanceTo(at('2026-06-10T09:00:00Z'));
    expect(offers).toEqual([]);
    expect(scheduler.set([daily('b', '10:00')])).toEqual({ kept: 0, ignored: 1 });
    scheduler.rearm();
    scheduler.resume();
    scheduler.pause();
    expect(clock.pending).toBe(0);
    clock.advanceTo(at('2026-06-11T12:00:00Z'));
    expect(offers).toEqual([]);
  });

  it('asks the program for nothing and gives it no timer once it is disposed', () => {
    const { scheduler, state } = setup();
    scheduler.set([daily('a', '08:00')]);
    scheduler.dispose();
    state.reads = 0;
    scheduler.set([daily('b', '10:00')]);
    scheduler.rearm();
    scheduler.resume();
    scheduler.pause();
    scheduler.dispose();
    expect(state.reads).toBe(0);
  });

  it('a callback that was already queued does nothing, and dispose twice is no harm', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00')]);
    scheduler.dispose();
    clock.time = at('2026-06-10T08:00:00Z');
    for (const stale of clock.cleared) stale.run();
    scheduler.dispose();
    expect(offers).toEqual([]);
    expect(clock.pending).toBe(0);
  });

  it('called by an offer stops the offers that follow it in the same minute', () => {
    const holder: { scheduler?: WorkflowScheduler } = {};
    const { clock, scheduler, offers } = setup({
      deps: {
        offer: (offered) => {
          offers.push(offered);
          holder.scheduler?.dispose();
        },
      },
    });
    holder.scheduler = scheduler;
    scheduler.set([daily('a', '08:00'), daily('b', '08:00')]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers.map((offer) => offer.scheduleId)).toEqual(['a']);
    expect(clock.pending).toBe(0);
  });
});

describe('what goes wrong', () => {
  it('an offer that throws does not stop the others of the minute, nor the next day, and the log says no word of it', () => {
    const calls: string[] = [];
    const { clock, scheduler, logged } = setup({
      deps: {
        offer: (offered) => {
          calls.push(offered.scheduleId);
          if (offered.scheduleId === 'a') {
            throw Object.assign(new Error('SECRET-TEXT of the user'), { code: 'EBROKEN' });
          }
        },
      },
    });
    scheduler.set([daily('a', '08:00'), daily('b', '08:00')]);
    clock.advanceTo(at('2026-06-11T08:00:00Z'));
    expect(calls).toEqual(['a', 'b', 'a', 'b']);
    expect(logged).toHaveLength(2);
    expect(loggedText(logged)).not.toContain('SECRET');
    expect(loggedText(logged)).toContain('EBROKEN');
  });

  it('an offer that throws leaves the schedule going: the next time is armed', () => {
    const { clock, scheduler } = setup({
      deps: {
        offer: () => {
          throw new Error('no');
        },
      },
    });
    scheduler.set([daily('a', '08:00')]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(clock.waiting()).toEqual([at('2026-06-11T08:00:00Z')]);
  });

  it('a call that says a time was missed and throws does not stop the scheduling', () => {
    const { clock, scheduler, offers, logged } = setup({
      deps: {
        onMissed: () => {
          throw new Error('SECRET-TEXT');
        },
      },
    });
    scheduler.set([daily('a', '08:00'), daily('b', '08:00')]);
    clock.sleep(4 * HOUR);
    clock.wake();
    expect(logged).toHaveLength(2);
    expect(loggedText(logged)).not.toContain('SECRET');
    clock.advanceTo(at('2026-06-11T08:00:00Z'));
    expect(offers.map((offer) => offer.scheduleId)).toEqual(['a', 'b']);
  });

  it('a question to the program that throws gives no offer, is logged without its words, and the scheduling goes on', () => {
    const fine = { isPrivate: false, epoch: 0, enabled: true } as const;
    for (const broken of ['isPrivate', 'epoch', 'enabled'] as const) {
      let throwing = false;
      const harness = setup({
        deps: {
          [broken]: () => {
            if (throwing) throw new Error('SECRET-TEXT');
            return fine[broken];
          },
        },
      });
      harness.scheduler.set([daily('a', '08:00')]);
      throwing = true;
      harness.clock.advanceTo(at('2026-06-10T08:00:00Z'));
      expect(harness.offers, broken).toEqual([]);
      expect(loggedText(harness.logged), broken).not.toContain('SECRET');
      throwing = false;
      harness.scheduler.rearm();
      harness.clock.advanceTo(at('2026-06-11T08:00:00Z'));
      expect(harness.offers, broken).toHaveLength(1);
    }
  });

  it('a zone that cannot be read: the time that is due is still offered, and the next is armed when it can be read', () => {
    let throwing = false;
    const { clock, scheduler, offers, logged } = setup({
      deps: {
        timeZone: () => {
          if (throwing) throw new Error('SECRET-TEXT');
          return 'UTC';
        },
      },
    });
    scheduler.set([daily('a', '08:00')]);
    throwing = true;
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toEqual([due('a', '2026-06-10T08:00:00Z')]);
    expect(clock.pending).toBe(0);
    expect(loggedText(logged)).not.toContain('SECRET');
    throwing = false;
    scheduler.rearm();
    clock.advanceTo(at('2026-06-11T08:00:00Z'));
    expect(offers).toHaveLength(2);
  });

  it('an offer that sets the list again does not make the same time be offered twice', () => {
    const holder: { scheduler?: WorkflowScheduler } = {};
    const offered: string[] = [];
    const { clock, scheduler } = setup({
      deps: {
        offer: (due) => {
          offered.push(due.scheduleId);
          holder.scheduler?.set([daily('a', '08:00'), daily('b', '08:00')]);
        },
      },
    });
    holder.scheduler = scheduler;
    scheduler.set([daily('a', '08:00')]);
    clock.advanceTo(at('2026-06-10T09:00:00Z'));
    expect(offered).toEqual(['a']);
    expect(clock.pending).toBe(1);
  });

  it('an offer that asks for rearm() does not make the other time of the same minute be offered twice', () => {
    const holder: { scheduler?: WorkflowScheduler } = {};
    const offered: string[] = [];
    const { clock, scheduler } = setup({
      deps: {
        offer: (due) => {
          offered.push(due.scheduleId);
          holder.scheduler?.rearm();
        },
      },
    });
    holder.scheduler = scheduler;
    scheduler.set([daily('a', '08:00'), daily('b', '08:00'), daily('c', '08:00')]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offered).toEqual(['a', 'b', 'c']);
    expect(clock.pending).toBe(1);
  });

  it('an offer that replaces the list does not leave the offers of the old list to be made', () => {
    const holder: { scheduler?: WorkflowScheduler } = {};
    const offered: string[] = [];
    const { clock, scheduler } = setup({
      deps: {
        offer: (due) => {
          offered.push(due.scheduleId);
          holder.scheduler?.set([]);
        },
      },
    });
    holder.scheduler = scheduler;
    scheduler.set([daily('a', '08:00'), daily('b', '08:00')]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offered).toEqual(['a']);
    expect(clock.pending).toBe(0);
  });

  it('an offer that turns the offers on again skips the times that are still to be dealt with in that minute', () => {
    const holder: { scheduler?: WorkflowScheduler } = {};
    const offered: string[] = [];
    const { clock, scheduler } = setup({
      deps: {
        offer: (due) => {
          offered.push(due.scheduleId);
          holder.scheduler?.resume();
        },
      },
    });
    holder.scheduler = scheduler;
    scheduler.set([daily('a', '08:00'), daily('b', '08:00')]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offered).toEqual(['a']);
    expect(clock.waiting()).toEqual([at('2026-06-11T08:00:00Z')]);
  });

  it('an offer that pauses the scheduler stops the offers that follow it', () => {
    const holder: { scheduler?: WorkflowScheduler } = {};
    const offered: string[] = [];
    const { clock, scheduler } = setup({
      deps: {
        offer: (due) => {
          offered.push(due.scheduleId);
          holder.scheduler?.pause();
        },
      },
    });
    holder.scheduler = scheduler;
    scheduler.set([daily('a', '08:00'), daily('b', '08:00')]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offered).toEqual(['a']);
    expect(clock.pending).toBe(0);
  });

  it('an offer that takes time does not make the wait for the next time negative: it is none, and the time is still within the grace', () => {
    const holder: { clock?: FakeTimers } = {};
    const offered: string[] = [];
    const { clock, scheduler } = setup({
      deps: {
        offer: (due) => {
          offered.push(due.scheduleId);
          if (due.scheduleId === 'a') holder.clock?.sleep(2 * MINUTE);
        },
      },
    });
    holder.clock = clock;
    scheduler.set([daily('a', '08:00'), daily('b', '08:01')]);
    clock.advanceTo(at('2026-06-10T08:10:00Z'));
    expect(offered).toEqual(['a', 'b']);
    expect(Math.min(...clock.delays)).toBe(0);
  });

  it('a clock that is not a whole number of milliseconds still gives a timer a whole delay', () => {
    const { clock, scheduler } = setup({ start: START + 0.4 });
    scheduler.set([daily('a', '08:00')]);
    expect(clock.delays).toEqual([3 * HOUR]);
  });

  it.each([
    ['a time that is not after now', (_schedule: Schedule, after: number) => after],
    ['a time before now', (_schedule: Schedule, after: number) => after - 1],
    ['a time that is not a number', () => Number.NaN],
    ['a time that is never', () => Number.POSITIVE_INFINITY],
    ['no time', () => null],
  ])('arms nothing for %s, and does not spin', (_name, nextDue) => {
    const { clock, scheduler, offers } = setup({ deps: { nextDue } });
    scheduler.set([daily('a', '08:00')]);
    expect(clock.pending).toBe(0);
    clock.advanceTo(at('2026-06-12T00:00:00Z'));
    expect(offers).toEqual([]);
  });

  it('a clock that fails: nothing is thrown out of the timer, nor out of rearm(), and the log says no word of it', () => {
    let throwing = false;
    const { clock, scheduler, logged, offers } = setup({
      deps: {
        now: () => {
          if (throwing) throw new Error('SECRET-TEXT');
          return clock.now();
        },
      },
    });
    scheduler.set([daily('a', '08:00')]);
    throwing = true;
    expect(() => clock.advanceTo(at('2026-06-10T08:00:00Z'))).not.toThrow();
    expect(() => {
      scheduler.rearm();
    }).not.toThrow();
    expect(logged.length).toBeGreaterThan(0);
    expect(loggedText(logged)).not.toContain('SECRET');
    throwing = false;
    scheduler.rearm();
    clock.advanceTo(at('2026-06-11T08:00:00Z'));
    // The time that could not be dealt with is dealt with when the clock can be read, as it is still within the grace.
    expect(offers).toEqual([due('a', '2026-06-10T08:00:00Z'), due('a', '2026-06-11T08:00:00Z')]);
  });

  it('a timer that cannot be set does not throw out of set(), and the log says no word of it', () => {
    const { scheduler, logged, clock } = setup({
      deps: {
        setTimer: () => {
          throw new Error('SECRET-TEXT');
        },
      },
    });
    expect(() => scheduler.set([daily('a', '08:00')])).not.toThrow();
    expect(logged).toHaveLength(1);
    expect(loggedText(logged)).not.toContain('SECRET');
    expect(clock.pending).toBe(0);
  });
});

describe('pause and resume', () => {
  it('pause() clears the timer, and nothing is offered while it lasts', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00')]);
    clock.advanceTo(at('2026-06-10T06:00:00Z'));
    scheduler.pause();
    expect(scheduler.isPaused()).toBe(true);
    expect(clock.pending).toBe(0);
    clock.advanceTo(at('2026-06-10T09:00:00Z'));
    expect(offers).toEqual([]);
    scheduler.rearm();
    scheduler.set([daily('a', '08:00')]);
    expect(clock.pending).toBe(0);
  });

  it('resume() offers nothing for what was due while it was paused, and arms the next time', () => {
    const { clock, scheduler, offers, missed } = setup();
    scheduler.set([daily('a', '08:00')]);
    scheduler.pause();
    clock.advanceTo(at('2026-06-10T08:00:30Z'));
    scheduler.resume();
    expect(offers).toEqual([]);
    expect(missed).toEqual([]);
    expect(scheduler.isPaused()).toBe(false);
    expect(clock.waiting()).toEqual([at('2026-06-11T08:00:00Z')]);
    clock.advanceTo(at('2026-06-11T08:00:00Z'));
    expect(offers).toEqual([due('a', '2026-06-11T08:00:00Z')]);
  });

  it('resume() on a scheduler that was never paused does no harm: one timer, no offer', () => {
    const { clock, scheduler, offers } = setup();
    scheduler.set([daily('a', '08:00')]);
    scheduler.resume();
    expect(clock.pending).toBe(1);
    expect(offers).toEqual([]);
    clock.advanceTo(at('2026-06-10T08:00:00Z'));
    expect(offers).toHaveLength(1);
  });

  it('resume() with the switch off arms nothing', () => {
    const { clock, scheduler, state } = setup();
    scheduler.set([daily('a', '08:00')]);
    scheduler.pause();
    state.enabled = false;
    scheduler.resume();
    expect(clock.pending).toBe(0);
  });

  it('pause() and resume() cost nothing when called twice', () => {
    const { clock, scheduler } = setup();
    scheduler.set([daily('a', '08:00')]);
    scheduler.pause();
    scheduler.pause();
    scheduler.resume();
    scheduler.resume();
    expect(clock.pending).toBe(1);
  });
});

describe('the days that the clock changes', () => {
  // The times are written from the rules of the zones, in UTC: New York 2026-03-08 07:00Z (gap of 02:00-03:00) and 2026-11-01 06:00Z (fold of 01:00-02:00);
  // London 2026-03-29 01:00Z (gap of 01:00-02:00) and 2026-10-25 01:00Z (fold of 01:00-02:00); Lord Howe 2026-10-03 15:30Z (gap of 02:00-02:30) and 2026-04-04 15:00Z (fold of 01:30-02:00).
  const CHANGES: [string, string, string, string, string[]][] = [
    [
      'New York, a time that the clock skips: at the first instant after the gap',
      'America/New_York',
      '02:30',
      '2026-03-06T12:00:00Z',
      ['2026-03-07T07:30:00Z', '2026-03-08T07:00:00Z', '2026-03-09T06:30:00Z'],
    ],
    [
      'New York, a time that the clock lives twice: once, at the first pass',
      'America/New_York',
      '01:30',
      '2026-10-30T12:00:00Z',
      ['2026-10-31T05:30:00Z', '2026-11-01T05:30:00Z', '2026-11-02T06:30:00Z'],
    ],
    [
      'London, a time that the clock skips',
      'Europe/London',
      '01:30',
      '2026-03-27T12:00:00Z',
      ['2026-03-28T01:30:00Z', '2026-03-29T01:00:00Z', '2026-03-30T00:30:00Z'],
    ],
    [
      'London, a time that the clock lives twice',
      'Europe/London',
      '01:30',
      '2026-10-23T12:00:00Z',
      ['2026-10-24T00:30:00Z', '2026-10-25T00:30:00Z', '2026-10-26T01:30:00Z'],
    ],
    [
      'Lord Howe, a time that the clock skips (30 minutes)',
      'Australia/Lord_Howe',
      '02:15',
      '2026-10-01T12:00:00Z',
      [
        '2026-10-01T15:45:00Z',
        '2026-10-02T15:45:00Z',
        '2026-10-03T15:30:00Z',
        '2026-10-04T15:15:00Z',
      ],
    ],
    [
      'Lord Howe, a time that the clock lives twice (30 minutes)',
      'Australia/Lord_Howe',
      '01:45',
      '2026-04-03T00:00:00Z',
      ['2026-04-03T14:45:00Z', '2026-04-04T14:45:00Z', '2026-04-05T15:15:00Z'],
    ],
  ];

  it.each(CHANGES)(
    'offers a daily schedule once on each day: %s',
    (_name, zone, time, start, expected) => {
      const { clock, scheduler, offers } = setup({ start: at(start), zone });
      scheduler.set([daily('a', time)]);
      const last = expected.at(-1) ?? start;
      clock.advanceTo(at(last) + HOUR);
      expect(offers.map((offer) => offer.at)).toEqual(
        expected.map((expectedTime) => at(expectedTime)),
      );
      expect(clock.pending).toBe(1);
    },
  );

  it('offers a weekly schedule on its days across a month and a year', () => {
    const { clock, scheduler, offers } = setup({ start: at('2026-12-23T00:00:00Z') });
    scheduler.set([weekly('a', [1, 5], '08:00')]);
    clock.advanceTo(at('2027-01-12T00:00:00Z'));
    expect(offers.map((offer) => new Date(offer.at).toISOString())).toEqual([
      '2026-12-25T08:00:00.000Z',
      '2026-12-28T08:00:00.000Z',
      '2027-01-01T08:00:00.000Z',
      '2027-01-04T08:00:00.000Z',
      '2027-01-08T08:00:00.000Z',
      '2027-01-11T08:00:00.000Z',
    ]);
    const march = setup({ start: at('2026-03-30T09:00:00Z') });
    march.scheduler.set([weekly('a', [1, 5], '08:00')]);
    march.clock.advanceTo(at('2026-04-07T00:00:00Z'));
    expect(march.offers.map((offer) => new Date(offer.at).toISOString())).toEqual([
      '2026-04-03T08:00:00.000Z',
      '2026-04-06T08:00:00.000Z',
    ]);
  });
});

describe('the real composition', () => {
  it('offers, over several days of New York and across the change of its clock, exactly the times of the schedules, and nothing else', () => {
    const start = at('2026-03-06T15:00:00Z');
    const { clock, scheduler, offers, missed } = setup({ start, zone: 'America/New_York' });
    scheduler.set([
      daily('d8', '08:00'),
      daily('gap', '02:30'),
      weekly('mf', [1, 5], '09:30'),
      every('e45', 45),
    ]);
    const watch = (target: number): void => {
      for (;;) {
        const [soonest] = clock.waiting();
        if (soonest === undefined || soonest > target) break;
        clock.advanceTo(soonest);
        expect(clock.pending).toBeLessThanOrEqual(1);
      }
      clock.advanceTo(target);
    };
    watch(at('2026-03-10T14:00:00Z'));
    const of = (id: string): number[] =>
      offers.filter((offer) => offer.scheduleId === id).map((offer) => offer.at);

    expect(of('d8')).toEqual([
      at('2026-03-07T13:00:00Z'),
      at('2026-03-08T12:00:00Z'),
      at('2026-03-09T12:00:00Z'),
      at('2026-03-10T12:00:00Z'),
    ]);
    expect(of('gap')).toEqual([
      at('2026-03-07T07:30:00Z'),
      at('2026-03-08T07:00:00Z'),
      at('2026-03-09T06:30:00Z'),
      at('2026-03-10T06:30:00Z'),
    ]);
    expect(of('mf')).toEqual([at('2026-03-09T13:30:00Z')]);
    const grid = of('e45');
    expect(grid.length).toBe(
      Math.floor(at('2026-03-10T14:00:00Z') / (45 * MINUTE)) - Math.floor(start / (45 * MINUTE)),
    );
    for (const [index, time] of grid.entries()) {
      expect(time % (45 * MINUTE)).toBe(0);
      if (index > 0) expect(time - (grid[index - 1] ?? 0)).toBe(45 * MINUTE);
    }
    expect(missed).toEqual([]);
    expect(offers.every((offer) => offer.workflowId === `wf-${offer.scheduleId}`)).toBe(true);
    const times = offers.map((offer) => offer.at);
    expect([...times].sort((a, b) => a - b)).toEqual(times);

    // A stop, and the offers wait for the user to turn them on again.
    clock.advanceTo(at('2026-03-10T20:00:00Z'));
    scheduler.pause();
    const before = offers.length;
    watch(at('2026-03-12T20:00:00Z'));
    expect(offers).toHaveLength(before);
    expect(clock.pending).toBe(0);
    scheduler.resume();
    expect(offers).toHaveLength(before);
    watch(at('2026-03-13T14:00:00Z'));
    expect(of('mf')).toContain(at('2026-03-13T13:30:00Z'));
    expect(of('d8').at(-1)).toBe(at('2026-03-13T12:00:00Z'));

    // The machine sleeps for days, wakes, and does not catch up.
    const awake = offers.length;
    clock.sleep(3 * DAY);
    clock.wake();
    expect(offers).toHaveLength(awake);
    expect(missed.map(([id]) => id).sort()).toEqual(['d8', 'e45', 'gap', 'mf']);
    expect(clock.pending).toBe(1);
    expect(clock.waiting()[0]).toBeGreaterThan(clock.now());
    watch(clock.now() + 2 * DAY);
    expect(offers.length).toBeGreaterThan(awake);
  });

  it('uses the real times of the schedules: what it arms is what nextDue says', () => {
    const { clock, scheduler } = setup({ zone: 'Pacific/Auckland' });
    const schedule = weekly('w', [1, 4], '07:15');
    scheduler.set([schedule]);
    expect(clock.waiting()).toEqual([realNextDue(schedule, START, 'Pacific/Auckland')]);
  });
});

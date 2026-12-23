/**
 * The scheduler of the offers of workflows: it says WHEN an offer is due, and it never runs anything. A schedule produces an OFFER (a call of `offer(due)`): the main
 * process shows an expiring card in the bar ("It is 8:00. Run 'Start my day'? Run / Skip"), and only a click on it starts the run, as pressing Run does. Nothing runs by itself.
 *
 * What this module is responsible for, and why it is built as it is:
 * - It keeps itself quiet. After a stop (the stop epoch changed) no offer is made until the user turns the offers on again (`resume()`): the callback of a due time checks the
 *   epoch BEFORE it offers anything, so a stop between the arming and the due time is enough; a private session makes no offer, and an offer that is due in one is skipped, not
 *   delayed; a switch that is off, and a schedule that is on hold, make none either. The gates are read again at the due time, before every single offer.
 * - A time is never caught up. When a due time has passed by more than a grace of two minutes (the program was asleep, or busy) it is dropped, reported through `onMissed` only
 *   when an offer would have been made, and the next time is worked out from now. After a resume from sleep or a change of the zone, `rearm()` does the same for what is overdue.
 * - It costs nothing while it has nothing to do: one timer at a time, for the earliest time of all, and none while there is no schedule, the switch is off or it is paused
 *   (so the integrator calls `rearm()` when the switch is turned on). A wait that a timer cannot make (over 2^31 - 1 ms) is cut in pieces.
 * - What it is told is not trusted: every schedule is read again (a list that was never checked cannot make an offer storm), at most 20 are kept, and a call that fails (an offer
 *   that throws, a question to the program) never stops the scheduling: it is logged by what kind of failure it was, never by its words.
 * - The times themselves are `nextDue` of `workflowSchedule.ts` (pure, with the zone and the clock handed in), so the zone of the machine is never read here either.
 */
import { failureForLog } from '@shared/failure';
import {
  atTimeOnThatDay,
  nextDue as realNextDue,
  parseSchedule,
  SCHEDULE_LIMITS,
  type Schedule,
} from '@shared/hive/workflowSchedule';
import { silentLogger, type Logger } from '@shared/logger';
import type { ClearTimer, SetTimer } from '../services/timers';

/** How late a due time may be and still be offered: more than this and the time is skipped. */
export const SCHEDULER_GRACE_MS = 2 * 60 * 1000;
/** How long one wait is while offers may be made (`maxWaitMs`): a change of the zone is seen within this. */
export const SCHEDULER_LOOK_MS = 60 * 1000;
/** The longest delay that a timer supports (2^31 - 1 ms, about 24.8 days): a longer wait is made of several. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** What an offer is made of: which schedule, for which workflow, and the time that was due (not the time that it is). */
export interface ScheduleDue {
  readonly scheduleId: string;
  readonly workflowId: string;
  readonly at: number;
}

export type NextDue = (schedule: Schedule, after: number, timeZone: string) => number | null;

export interface WorkflowSchedulerDeps {
  now: () => number;
  /** The zone of the clock that the times of the day are on (an IANA name), read each time that a time is worked out. */
  timeZone: () => string;
  setTimer: SetTimer;
  clearTimer: ClearTimer;
  /** A private session is on: it makes no offer. */
  isPrivate: () => boolean;
  /** The stop epoch: a number that a stop raises. */
  epoch: () => number;
  /** Shows the offer. It runs nothing: a click of the user does. */
  offer: (due: ScheduleDue) => void;
  /** The user's switch for offers. */
  enabled: () => boolean;
  /** A time that was skipped because the program was late (the page may tell the user). Called only when an offer would have been made. */
  onMissed?: (scheduleId: string, at: number) => void;
  logger?: Logger;
  /** The arithmetic of the times; `nextDue` of the schedule module unless a test hands in another. */
  nextDue?: NextDue;
  /**
   * The longest that one wait of the timer is: a change of the zone is not told to the program, so it is looked for when a wait is over, and the times are worked out again when it changed. Default: as long
   * as a timer can be.
   */
  maxWaitMs?: number;
}

export interface ScheduleSetResult {
  /** How many schedules are being kept. */
  kept: number;
  /** How many of those that were handed in are not: not valid, an id that came before, or past the 20. */
  ignored: number;
}

interface Entry {
  readonly schedule: Schedule;
  /** The next time that is due: always after the moment that it was worked out at, and after the last time of this schedule that was dealt with. */
  next: number | null;
  /**
   * The latest time of this schedule that was dealt with, offered or skipped. A clock that was put back (a correction of Windows, a change of the zone) works the next time out again from
   * an earlier moment, and without this the time that was offered would be due once more and offered twice (c-cor 083709 F3).
   */
  handled: number | null;
  /** The time that a change of the zone holds this schedule to (the same day by the new clock): nothing of it is due before that, however often the times are worked out again. The next change of the zone lets it go. */
  held: number | null;
}

/** The order of the ids, as plain text (a code unit after another): the ids that are compared are different, for the list that is kept has none twice. */
function byId(a: Schedule, b: Schedule): number {
  return a.id < b.id ? -1 : 1;
}

export class WorkflowScheduler {
  private readonly deps: WorkflowSchedulerDeps;
  private readonly logger: Logger;
  private readonly nextDue: NextDue;
  private entries: Entry[] = [];
  private handle: unknown;
  private armed = false;
  /** Raised each time the timer is cleared or replaced, so that a callback that was already queued knows that it is not the timer that is wanted. */
  private generation = 0;
  /** The zone that the times were last worked out in, so that a change of it is seen. */
  private timesZone: string | null = null;
  private paused = false;
  private disposed = false;
  /** The stop epoch as it was when the offers were last turned on: a different one is a stop. */
  private baseline: number;

  constructor(deps: WorkflowSchedulerDeps) {
    this.deps = deps;
    this.logger = deps.logger ?? silentLogger;
    this.nextDue = deps.nextDue ?? realNextDue;
    this.baseline = deps.epoch();
  }

  /** Replaces the whole list and arms the timer for the earliest time. The first time of each schedule is after now: nothing is offered for a time that has come already. */
  set(schedules: readonly Schedule[]): ScheduleSetResult {
    if (this.disposed) return { kept: 0, ignored: schedules.length };
    const kept = new Map<string, Schedule>();
    for (const candidate of schedules) {
      if (kept.size >= SCHEDULE_LIMITS.schedules) break;
      const parsed = parseSchedule(candidate);
      if (parsed.ok && !kept.has(parsed.schedule.id)) kept.set(parsed.schedule.id, parsed.schedule);
    }
    // What was dealt with of a schedule that is kept as it was is not dealt with again: a list that is handed in again (the page saves) is not a new schedule.
    const before = new Map(this.entries.map((entry) => [entry.schedule.id, entry]));
    this.entries = [...kept.values()].sort(byId).map((schedule) => {
      const known = before.get(schedule.id);
      const same =
        known !== undefined && JSON.stringify(known.schedule) === JSON.stringify(schedule);
      return {
        schedule,
        next: null,
        handled: same ? known.handled : null,
        held: same ? known.held : null,
      };
    });
    this.recompute();
    this.arm();
    return { kept: this.entries.length, ignored: schedules.length - this.entries.length };
  }

  /**
   * After a resume from sleep or a change of the zone (or of the switch): what is overdue is offered when it is within the grace and skipped when it is not, and every next time
   * is worked out again from now, on the clock of the zone as it is. A pause, even one that a stop began, is not lifted by it.
   */
  rearm(): void {
    if (this.disposed) return;
    if (this.zoneChanged()) this.rezone();
    this.settle();
    this.recompute();
    this.arm();
  }

  /** What a stop does: no offer until `resume()`, and no timer. */
  pause(): void {
    this.paused = true;
    this.clear();
  }

  /** What the user's turning the offers on does: the stop that paused them is over, and what was due while they were paused is skipped. */
  resume(): void {
    if (this.disposed) return;
    this.paused = false;
    this.baseline = this.deps.epoch();
    this.recompute();
    this.arm();
  }

  /** Whether offers are held back by a pause or by a stop (a changed epoch counts at once, before any time comes due). */
  isPaused(): boolean {
    try {
      return this.latchedPause();
    } catch {
      return this.paused;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
    this.entries = [];
  }

  /** A stop is remembered: once the epoch is not the one that the offers were turned on at, they stay paused until `resume()`, whatever the epoch does afterwards. */
  private latchedPause(): boolean {
    if (!this.paused && this.deps.epoch() !== this.baseline) this.paused = true;
    return this.paused;
  }

  /** Every gate, read now: the pause (and the epoch), the switch, a private session. A question that fails is a no. */
  private mayOffer(): boolean {
    try {
      if (this.latchedPause()) return false;
      return this.deps.enabled() && !this.deps.isPrivate();
    } catch (error) {
      this.logger.error('A workflow offer could not be checked', failureForLog(error));
      return false;
    }
  }

  private nextOf(schedule: Schedule, from: number): number | null {
    if (schedule.paused) return null;
    try {
      const next = this.nextDue(schedule, from, this.deps.timeZone());
      return next !== null && Number.isFinite(next) && next > from ? next : null;
    } catch (error) {
      this.logger.error('A workflow schedule could not be worked out', failureForLog(error));
      return null;
    }
  }

  private recompute(back = 0): void {
    let now: number;
    try {
      now = this.deps.now();
    } catch (error) {
      this.logger.error('A workflow schedule could not be worked out', failureForLog(error));
      return;
    }
    this.timesZone = this.zone();
    for (const entry of this.entries) {
      // From now (or as far back as is asked for), from the last time that was dealt with when that is later (that time is not due again), and from just before the time that the schedule is held to.
      const from = Math.max(
        now - back,
        entry.handled ?? -Infinity,
        entry.held === null ? -Infinity : entry.held - 1,
      );
      entry.next = this.nextOf(entry.schedule, from);
    }
  }

  /** The zone of the clock, or null when it cannot be read. */
  private zone(): string | null {
    try {
      return this.deps.timeZone();
    } catch {
      return null;
    }
  }

  /** Whether the clock is in another zone than the one that the times were worked out in. */
  private zoneChanged(): boolean {
    const zone = this.zone();
    return zone !== null && zone !== this.timesZone;
  }

  private clear(): void {
    this.generation += 1;
    if (!this.armed) return;
    this.armed = false;
    const handle = this.handle;
    this.handle = undefined;
    this.deps.clearTimer(handle);
  }

  /** One timer, for the earliest time of all; none when there is nothing to wait for or nothing may be offered. */
  private arm(): void {
    this.clear();
    try {
      if (this.latchedPause() || !this.deps.enabled()) return;
      let soonest: number | null = null;
      for (const entry of this.entries) {
        if (entry.next !== null && (soonest === null || entry.next < soonest)) soonest = entry.next;
      }
      if (soonest === null) return;
      const wait = Math.min(
        Math.max(Math.ceil(soonest - this.deps.now()), 0),
        this.deps.maxWaitMs ?? MAX_TIMEOUT_MS,
      );
      const generation = this.generation;
      this.handle = this.deps.setTimer(() => {
        this.onTimer(generation);
      }, wait);
      this.armed = true;
    } catch (error) {
      this.logger.error('The workflow offers could not be armed', failureForLog(error));
    }
  }

  private onTimer(generation: number): void {
    if (generation !== this.generation) return;
    this.armed = false;
    this.handle = undefined;
    // The zone was changed while it waited: the times are worked out again before what the old zone made due is offered.
    if (this.zoneChanged()) this.rezone();
    this.settle();
    this.arm();
  }

  /**
   * The times in the zone that the clock is in now. A time of the day that was due by the old zone waits for its schedule's time on the same day in the new one while that is still to come (or within the grace
   * there); when it passed long ago there, the time that was due is offered, for none other is left of that day. Everything else is worked out again, with the grace.
   */
  private rezone(): void {
    const from = this.timesZone;
    let now: number;
    try {
      now = this.deps.now();
    } catch {
      return;
    }
    const due: { entry: Entry; at: number }[] = [];
    for (const entry of this.entries) {
      if (entry.next !== null && entry.next <= now) due.push({ entry, at: entry.next });
      entry.held = null;
    }
    this.recompute(SCHEDULER_GRACE_MS);
    const to = this.timesZone;
    for (const { entry, at } of due) {
      const same =
        entry.schedule.kind === 'every' || from === null || to === null
          ? null
          : atTimeOnThatDay(
              at,
              entry.schedule.at,
              from,
              to,
              entry.schedule.kind === 'weekly' ? entry.schedule.days : null,
            );
      if (same !== null && same > now - SCHEDULER_GRACE_MS) {
        entry.next = same;
        entry.held = same;
      } else {
        entry.next = at;
      }
    }
  }

  private settle(): void {
    try {
      this.fire();
    } catch (error) {
      this.logger.error('The workflow offers failed', failureForLog(error));
    }
  }

  /**
   * Deals with every time that is due: in the order of the times and then of the ids, each is offered when it is within the grace and every gate is open, and skipped when it
   * is not. The next time of each is worked out from now BEFORE the call that may re-enter, so that nothing is offered twice. A timer that ran a little early finds nothing due.
   */
  private fire(): void {
    const now = this.deps.now();
    const due: { entry: Entry; at: number }[] = [];
    for (const entry of this.entries) {
      if (entry.next !== null && entry.next <= now) due.push({ entry, at: entry.next });
    }
    // The entries are in the order of their ids and a sort is stable, so times that are the same keep that order.
    due.sort((a, b) => a.at - b.at);
    for (const { entry, at } of due) {
      // An offer that came before in this round may have replaced the list, or dealt with this time itself (through rearm() or resume()).
      if (entry.next !== at || !this.entries.includes(entry)) continue;
      entry.handled = at;
      entry.next = this.nextOf(entry.schedule, now);
      if (!this.mayOffer()) continue;
      const { id, workflowId } = entry.schedule;
      if (now - at > SCHEDULER_GRACE_MS) {
        this.tell(() => this.deps.onMissed?.(id, at));
      } else {
        this.tell(() => {
          this.deps.offer({ scheduleId: id, workflowId, at });
        });
      }
    }
  }

  /** A call to the program that may fail: it never stops the scheduling, and only the kind of failure is logged. */
  private tell(call: () => void): void {
    try {
      call();
    } catch (error) {
      this.logger.error('A workflow offer failed', failureForLog(error));
    }
  }
}

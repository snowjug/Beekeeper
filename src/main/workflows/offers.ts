/**
 * What a due time of a workflow comes to (LE-07). The scheduler says when (`scheduler.ts`); here a due time is a notice of the PC, and a click on the notice opens the window of the steps, which is what starts
 * the run. Nothing runs by itself. A notice that is clicked says only that it has passed when an hour has gone since its time, after a stop, with the offers or the workflows off, or once its time was changed or
 * taken away. An emergency stop (the screen was taken back) holds the offers back until the user turns them on again, and the hold is kept for the next start.
 */
import { resolveParams, type Workflow } from '@shared/hive/workflow';
import type { Schedule } from '@shared/hive/workflowSchedule';
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import type { StopContext, StopSource } from '../guardian/stop';
import type { Notice } from '../notifier';
import type { ClearTimer, SetTimer } from '../services/timers';
import { SCHEDULER_GRACE_MS, WorkflowScheduler, type ScheduleDue } from './scheduler';

/** How long after its time a notice may still be clicked to open the window. */
export const OFFER_CLICK_MS = 60 * 60 * 1000;

/**
 * Whether a workflow may have a time and be offered at it: every value that it takes has a default (a notice asks for none), no step has a value that a model chose or copied, and it did not come from a file.
 */
export function mayBeOffered(workflow: Workflow): boolean {
  return (
    workflow.source !== 'imported' &&
    workflow.steps.every((step) => step.derived.length === 0) &&
    resolveParams(workflow, {}).ok
  );
}

export interface OffersDeps {
  now: () => number;
  /** The zone of the clock that the times of the day are on (an IANA name). */
  timeZone: () => string;
  setTimer: SetTimer;
  clearTimer: ClearTimer;
  /** Offers may be made: workflows are on, and the switch of the offers is. */
  enabled: () => boolean;
  isPrivate: () => boolean;
  /** The name that the workflow has now, or null when it may not be offered: it is not there, or `mayBeOffered` says no. */
  nameOf: (id: string) => string | null;
  notify: (notice: Notice) => void;
  /** Opens the window of the steps of the workflow, over the bar. */
  open: (id: string) => void;
  /** Where the hold of an emergency stop is kept, so that a start of Beekeeper does not let it go. */
  holds: { held: () => boolean; hold: (held: boolean) => Promise<unknown> };
  logger: Logger;
}

/** A notice as it was shown: what it was made of, and how many stops of the user there had been. */
interface Shown {
  readonly due: ScheduleDue;
  readonly time: string | undefined;
  readonly stops: number;
}

export class WorkflowOffers {
  private readonly scheduler: WorkflowScheduler;
  /** The times as they were last handed in, as text, by workflow: a notice of a time that has changed since has passed. */
  private times: ReadonlyMap<string, string> = new Map();
  /** The stops of the user's: a notice that was shown before the latest one has passed. They are counted, so that a clock that is put back makes no difference. */
  private stops = 0;

  constructor(private readonly deps: OffersDeps) {
    this.scheduler = new WorkflowScheduler({
      now: deps.now,
      timeZone: deps.timeZone,
      setTimer: deps.setTimer,
      clearTimer: deps.clearTimer,
      enabled: deps.enabled,
      isPrivate: deps.isPrivate,
      // An emergency stop pauses the scheduler itself (`stopped`), so there is no epoch to watch.
      epoch: () => 0,
      offer: (due) => this.offer(due),
      logger: deps.logger,
    });
  }

  /** The times as they are now, held back when an emergency stop is kept. */
  set(schedules: readonly Schedule[]): void {
    this.times = new Map(schedules.map((one) => [one.workflowId, JSON.stringify(one)]));
    if (this.deps.holds.held()) this.scheduler.pause();
    this.scheduler.set(schedules);
  }

  /** After a resume from sleep, or a change of the switches: what is overdue is offered within the grace of the scheduler and skipped after it. */
  rearm(): void {
    this.scheduler.rearm();
  }

  /** The user turned the offers on: what a stop held back is let go. */
  resume(): void {
    this.keep(false);
    this.scheduler.resume();
  }

  paused(): boolean {
    return this.scheduler.isPaused();
  }

  /**
   * A stop. One that the user made (said, or pressed, and not only to close the bar) lets the notices that were shown pass. An emergency stop also holds the offers back. The Escape that closes the bar is
   * no word about the offers.
   */
  stopped(source: StopSource, context?: StopContext): void {
    if (source === 'takeover') {
      this.scheduler.pause();
      this.keep(true);
    }
    if (
      source === 'takeover' ||
      source === 'ui' ||
      (source === 'voice' && context?.dismissal !== true)
    ) {
      this.stops += 1;
    }
  }

  dispose(): void {
    this.scheduler.dispose();
  }

  private keep(held: boolean): void {
    this.deps.holds.hold(held).catch((error: unknown) => {
      this.deps.logger.warn('The hold of the offers could not be kept', failureForLog(error));
    });
  }

  private offer(due: ScheduleDue): void {
    const name = this.deps.nameOf(due.workflowId);
    if (name === null) return;
    const shown: Shown = { due, time: this.times.get(due.workflowId), stops: this.stops };
    this.deps.notify({
      title: 'A workflow is due',
      body: `It is time for “${name}”. Click to see its steps and run it.`,
      kind: 'own',
      onClick: () => this.clicked(shown),
    });
  }

  private clicked({ due, time, stops }: Shown): void {
    const late = this.deps.now() - due.at;
    if (
      stops !== this.stops ||
      !this.deps.enabled() ||
      this.times.get(due.workflowId) !== time ||
      late > OFFER_CLICK_MS ||
      // A clock that was put back far behind the time: how long ago it was is not known.
      late < -SCHEDULER_GRACE_MS
    ) {
      this.deps.notify({
        title: 'That offer has passed',
        body: 'Nothing was run. You can run the workflow from Settings > Workflows.',
        kind: 'own',
      });
      return;
    }
    this.deps.open(due.workflowId);
  }
}

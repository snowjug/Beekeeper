/**
 * The monitor (AG-15): what the page of the Hive (Settings > Hive) is told. It puts together the task that runs and the ones that ended lately (as the manager has them, each with whether it is private,
 * made into what a page may see by `liveOf`) and the history (`HiveActivity`), and tells the page when something changed. What it tells is the latest snapshot, and at most four times a second: the
 * events of the manager are not slowed, only what goes to the window, which is one snapshot that stands for all that came since the last one (a window that is slow, or that is loading, is not given a
 * pile of old ones: it is told the newest, and every snapshot carries a number that grows, so that an older one that arrives late is dropped).
 */
import { liveOf, type ActivitySnapshot } from '@shared/hive/activity';
import { isTaskFinished, type TaskView } from '@shared/hive/task';
import {
  defaultClearTimer,
  defaultSetTimer,
  type ClearTimer,
  type SetTimer,
} from '../../services/timers';
import type { HiveActivity } from './activity';

/** The most often that the page is told: four times a second. */
export const MONITOR_PUSH_MS = 250;

export interface HiveMonitorDeps {
  manager: {
    overview(): Array<{ view: TaskView; isPrivate: boolean }>;
    onChange(listener: () => void): () => void;
  };
  activity: Pick<HiveActivity, 'snapshot' | 'clear' | 'kept'>;
  /** Tells the page. What it does, or throws (the window is gone), is of no concern to the monitor. */
  send: (snapshot: ActivitySnapshot) => void;
  now?: () => number;
  setTimer?: SetTimer;
  clearTimer?: ClearTimer;
}

export class HiveMonitor {
  private unsubscribe: (() => void) | null = null;
  private lastSent: number | null = null;
  private timer: unknown = null;
  private stopped = false;

  constructor(private readonly deps: HiveMonitorDeps) {}

  /** The tasks and the history as they are now, as the page is told them: a new number each time. */
  snapshot(): ActivitySnapshot {
    const tasks = this.deps.manager
      .overview()
      .map(({ view, isPrivate }) => liveOf(view, isPrivate));
    return this.deps.activity.snapshot(tasks);
  }

  /** How many records are kept, and nothing of the tasks. */
  kept(): number {
    return this.deps.activity.kept();
  }

  /** How many tasks that ended the manager still lists (the page shows their requests and steps whether a record of them was made or not), and nothing of them. */
  held(): number {
    return this.deps.manager.overview().filter(({ view }) => isTaskFinished(view.state)).length;
  }

  /** Forgets the history, and answers with the snapshot that follows (a newer one than any that was told before it). */
  clear(): ActivitySnapshot {
    this.deps.activity.clear();
    return this.snapshot();
  }

  /** Begins to listen to the manager: every change of a task is a reason to tell the page. */
  start(): void {
    if (this.unsubscribe !== null || this.stopped) return;
    this.unsubscribe = this.deps.manager.onChange(() => this.changed());
  }

  /** Lets go of the manager, and tells nothing more. */
  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer !== null) (this.deps.clearTimer ?? defaultClearTimer)(this.timer);
    this.timer = null;
  }

  /**
   * Something that the page shows changed (a task, the history). The page is told at once if the time between two is over, and otherwise by one snapshot, the latest, when it is: any number of changes
   * in between are one.
   */
  changed(): void {
    if (this.stopped || this.timer !== null) return;
    const now = (this.deps.now ?? Date.now)();
    const wait = this.lastSent === null ? 0 : Math.max(0, this.lastSent + MONITOR_PUSH_MS - now);
    if (wait === 0) {
      this.flush();
      return;
    }
    this.timer = (this.deps.setTimer ?? defaultSetTimer)(() => {
      this.timer = null;
      this.flush();
    }, wait);
  }

  private flush(): void {
    this.lastSent = (this.deps.now ?? Date.now)();
    try {
      this.deps.send(this.snapshot());
    } catch {
      // The window may be gone or not loaded yet: the next change tells the page again.
    }
  }
}

/**
 * The history of the tasks of the Queen (AG-16), kept for the session: a record of each task that is over, in numbers and the closed words of the states (`recordOf`: no word of the task), the newest
 * 200, and the figures of how each role did over all of them. It is in memory only: nothing of it is written, and it is gone when Beekeeper ends. The file that this could one day be needs more than
 * this (a lock, a damaged copy, a clear that reaches what was left behind) and is not here.
 *
 * A task is recorded only if it was admitted while the history was on and no private session was (`recording()` gives nothing, or what the manager calls with the task's last view when it is over), and
 * nothing has happened since that makes the record one of something that was not to be kept: it is asked again when the task is over; a private session that was seen to begin or to end, the switch
 * turned on or off, or a change that was told and cannot be said to have been either (`modeChanged()`), and a clear, each make every task that was admitted before it unrecordable, even when everything
 * is as it was at the end. This is how the history of the workflows keeps its runs (`WorkflowHistory`); a ticket is good for one record. Erasing is never refused: not while the history is off, not in a
 * private session.
 */
import { RECENT_RECORDS, type ActivitySnapshot, type LiveTask } from '@shared/hive/activity';
import {
  keepNewest,
  MAX_RECORDS,
  recordOf,
  statsOf,
  type TaskHistoryRecord,
} from '@shared/hive/monitor';
import type { TaskView } from '@shared/hive/task';

export interface HiveActivityDeps {
  /** The history switch of the settings (`privacy.saveHistory`). */
  enabled: () => boolean;
  /** A private session is on. */
  isPrivate: () => boolean;
  /** Called when the history changed (a record was made, or it was cleared). What it does, or throws, is of no concern to the history. */
  changed?: () => void;
  /** Called when the history is cleared: whatever else is kept of the tasks that ended (the list that the bar and the page show) is let go with it. It may throw, and the history is cleared all the same. */
  forget?: () => void;
}

/** What the history held of the mode when a task was admitted. */
interface Begun {
  readonly cleared: number;
  readonly privateEpoch: number;
  readonly switchEpoch: number;
  readonly otherEpoch: number;
}

export class HiveActivity {
  /** Newest first. */
  private records: TaskHistoryRecord[] = [];
  private revision = 0;
  /** How many times the history was cleared. */
  private cleared = 0;
  /** How many times a private session was seen to begin or to end. */
  private privateEpoch = 0;
  /** How many times the switch was seen to be turned on or off. */
  private switchEpoch = 0;
  /** How many times `modeChanged` was told of a change that had not been seen: it cannot be said which it was. */
  private otherEpoch = 0;
  private seen: { enabled: boolean; isPrivate: boolean } | null = null;

  constructor(private readonly deps: HiveActivityDeps) {}

  /**
   * Called when a task of the Queen is admitted. Null when the history is off or a private session is on: nothing is kept of that task. Otherwise what is to be called, once, with the last view of the
   * task when it is over (the manager does not call it for a task that became private meanwhile). It does not throw.
   */
  recording(): ((view: TaskView) => void) | null {
    try {
      this.noteMode();
      if (!this.deps.enabled() || this.deps.isPrivate()) return null;
      const begun: Begun = {
        cleared: this.cleared,
        privateEpoch: this.privateEpoch,
        switchEpoch: this.switchEpoch,
        otherEpoch: this.otherEpoch,
      };
      let used = false;
      return (view) => {
        if (used) return;
        used = true;
        try {
          this.record(begun, view);
        } catch {
          // A task that is over is not to be taken down by its record.
        }
      };
    } catch {
      return null;
    }
  }

  private record(begun: Begun, view: TaskView): void {
    this.noteMode();
    if (!this.deps.enabled() || this.deps.isPrivate()) return;
    if (
      begun.cleared !== this.cleared ||
      begun.privateEpoch !== this.privateEpoch ||
      begun.switchEpoch !== this.switchEpoch ||
      begun.otherEpoch !== this.otherEpoch
    ) {
      return;
    }
    const record = recordOf(view);
    if (record === null) return;
    this.records = keepNewest([record, ...this.records], MAX_RECORDS);
    this.tell();
  }

  /**
   * Told when the private session or the switch changed. What can be seen is counted (`noteMode`); a session that began and ended between two looks cannot be seen, so a change that was told and is
   * not seen to be one is counted as a change of its own, and every task admitted before it is kept out.
   */
  modeChanged(): void {
    if (!this.noteMode()) this.otherEpoch += 1;
  }

  /** Clears the history, and says how many records it held. Every task that was admitted before it is kept out; a task that is admitted after it is recorded as before. */
  clear(): number {
    this.cleared += 1;
    const held = this.records.length;
    this.records = [];
    try {
      this.deps.forget?.();
    } catch {
      // The records are gone whatever else could not be let go of.
    }
    this.tell();
    return held;
  }

  /** How many records are kept. */
  kept(): number {
    return this.records.length;
  }

  /** What the page is told: the tasks that it is given, whether the history is being kept, the newest records and the figures of all of them. A new number each time. */
  snapshot(tasks: readonly LiveTask[]): ActivitySnapshot {
    this.noteMode();
    this.revision += 1;
    return {
      revision: this.revision,
      recording: this.deps.enabled() && !this.deps.isPrivate(),
      private: this.deps.isPrivate(),
      tasks: [...tasks],
      recent: this.records.slice(0, RECENT_RECORDS).map((record) => structuredClone(record)),
      roles: statsOf(this.records),
      kept: this.records.length,
    };
  }

  /** What the mode is now, counted when it is not what was seen: whether a change was seen. */
  private noteMode(): boolean {
    const now = { enabled: this.deps.enabled(), isPrivate: this.deps.isPrivate() };
    const before = this.seen;
    this.seen = now;
    if (before === null) return false;
    let changed = false;
    if (before.isPrivate !== now.isPrivate) {
      this.privateEpoch += 1;
      changed = true;
    }
    if (before.enabled !== now.enabled) {
      this.switchEpoch += 1;
      changed = true;
    }
    return changed;
  }

  private tell(): void {
    try {
      this.deps.changed?.();
    } catch {
      // The page is told of a change that was made: what it does is its own.
    }
  }
}

/**
 * Which saved request started which task of the Queen, so that how the task went is written beside the request in the history once it is over (UX-15). Only a closed word and the number of steps are
 * handed on, never a word of the task: the history is plain text on the disk, and what a task read may be private.
 */
import type { HistoryTask } from '@shared/cards';
import { isTaskFinished, type TaskState, type TaskView } from '@shared/hive/task';

/** How many rows that wait for the end of their task, and ends that came before their row was saved, are kept in mind. One task runs at a time, so one of each is what there is. */
const KEPT = 8;

/** The row of a request that started a task, and what the history was when it was saved: a change since keeps the outcome out. */
export interface TaskRow {
  id: string;
  generation: number;
  epoch: number;
}

export interface TaskEnd {
  outcome: HistoryTask;
  isPrivate: boolean;
}

function outcomeOf(view: TaskView): HistoryTask {
  const states: Partial<Record<TaskState, HistoryTask['state']>> = {
    succeeded: 'done',
    failed: 'failed',
  };
  return { state: states[view.state] ?? 'stopped', steps: view.steps.length };
}

function keep<T>(map: Map<string, T>, key: string, value: T): void {
  map.set(key, value);
  const [oldest] = map.keys();
  if (map.size > KEPT && oldest !== undefined) map.delete(oldest);
}

export class TaskRows {
  private readonly waiting = new Map<string, TaskRow>();
  private readonly ended = new Map<string, TaskEnd>();

  /** `write` is called once for a row, when its task is over, whichever of the two comes first. */
  constructor(private readonly write: (row: TaskRow, end: TaskEnd) => void) {}

  /** The request of this row started this task. */
  started(taskId: string, row: TaskRow): void {
    const end = this.ended.get(taskId);
    if (end === undefined) {
      keep(this.waiting, taskId, row);
      return;
    }
    this.ended.delete(taskId);
    this.write(row, end);
  }

  /** A task changed. */
  changed(view: TaskView, isPrivate: boolean): void {
    if (!isTaskFinished(view.state)) return;
    const end: TaskEnd = { outcome: outcomeOf(view), isPrivate };
    const row = this.waiting.get(view.id);
    if (row === undefined) {
      keep(this.ended, view.id, end);
      return;
    }
    this.waiting.delete(view.id);
    this.write(row, end);
  }
}

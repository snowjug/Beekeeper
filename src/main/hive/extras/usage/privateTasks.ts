/**
 * Whether a private task is under way. A task is private when it began in a private session or was told something in one, and it stays so when the session is over (`TaskViewInfo.isPrivate`):
 * nothing that it does is kept. The counters take their ticket when a thing begins (an app is started, a file is opened), and a private task that waits for a question goes on, and begins its
 * step, after the session is over, when no signal of the session says anything of it. So while a private task has not ended nothing is counted (c-sec F1): the listener of the tasks says when
 * one begins and when it ends.
 */
import { isTaskFinished, type TaskView } from '@shared/hive/task';
import type { TaskViewInfo } from '../../queen/manager';

export class PrivateTasks {
  private readonly open = new Set<string>();

  /** The listener of `TaskManager.onChange`. */
  readonly onTask = (view: TaskView, info: TaskViewInfo): void => {
    if (isTaskFinished(view.state)) this.open.delete(view.id);
    else if (info.isPrivate) this.open.add(view.id);
  };

  /** A private task has not ended. */
  active(): boolean {
    return this.open.size > 0;
  }
}

/**
 * Whether a task is working the screen (GU-02): told of every change of a task, it says whether any task still is. A task that ended works nothing, whatever it said last.
 */
import { isTaskFinished, type TaskView } from '@shared/hive/task';

export function trackScreenUse(show: (inUse: boolean) => void): (view: TaskView) => void {
  const working = new Set<string>();
  return (view) => {
    if (view.usingScreen === true && !isTaskFinished(view.state)) working.add(view.id);
    else working.delete(view.id);
    show(working.size > 0);
  };
}

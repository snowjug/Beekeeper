/**
 * Whether a task is working the screen (GU-02): told of every change of a task, it says whether any task still is. A task that ended works nothing, whatever it said last. A command that a task runs
 * (AG-07c) is told of the same way.
 */
import { isTaskFinished, type TaskView } from '@shared/hive/task';
import type { CommandRunner } from './hive/developer/run';

/** The runner that says, while any command runs, that one does, so that the tray can show it and stop it. */
export function trackCommandRuns(
  runner: CommandRunner,
  show: (running: boolean) => void,
): CommandRunner {
  let running = 0;
  return {
    async run(request) {
      running += 1;
      show(true);
      try {
        return await runner.run(request);
      } finally {
        running -= 1;
        show(running > 0);
      }
    },
  };
}

export function trackScreenUse(show: (inUse: boolean) => void): (view: TaskView) => void {
  const working = new Set<string>();
  return (view) => {
    if (view.usingScreen === true && !isTaskFinished(view.state)) working.add(view.id);
    else working.delete(view.id);
    show(working.size > 0);
  };
}

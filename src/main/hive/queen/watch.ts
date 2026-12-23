/**
 * Which of the two things that taint a task is the cause: Guardian keeps one flag, and the memories of the user set it as text that looks like
 * orders does, so once the memories are given the flag no longer says whether anything that gave orders was read. The tools are the ones that
 * read from outside, and they do it through the task that they are handed: this is that task, with the two ways that they can taint it told.
 */
import type { GuardTask } from '../../guardian/gate';
import { taints } from '../../guardian/untrusted';

/**
 * The task as a tool sees it: everything is the task's own, and `onOrders` is called when what the tool read, or could not read, taints the
 * task (the same test that Guardian makes: a medium or a high finding). The memories taint the task through the planner and not through this.
 */
export function watchForOrders(task: GuardTask, onOrders: () => void): GuardTask {
  return {
    get taskId() {
      return task.taskId;
    },
    get signal() {
      return task.signal;
    },
    get tainted() {
      return task.tainted;
    },
    get tree() {
      return task.tree;
    },
    grants: () => task.grants(),
    authorize: (request) => task.authorize(request),
    run: (request, execute, failed) => task.run(request, execute, failed),
    observe: (content, options) => {
      const wrapped = task.observe(content, options);
      if (taints(wrapped.scan)) onOrders();
      return wrapped;
    },
    taint: (note) => {
      task.taint(note);
      onOrders();
    },
    // What was read is private and is not orders: the card says which it was, from the request's own record of it.
    taintRead: (source) => task.taintRead(source),
    keepPrivate: () => task.keepPrivate(),
    end: (outcome) => task.end(outcome),
    cancel: (source) => task.cancel(source),
  };
}

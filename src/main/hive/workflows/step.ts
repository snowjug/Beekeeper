/**
 * The task as a step of a workflow sees it. A step is run through the same tools, the same executor and the same gate as a step that a model asked for, and the task that the step is
 * handed is the task of the run with two things given to every request that the step makes: the ceiling that the workflow gave the step (`maxRisk`), which the gate holds the decided
 * risk to, and the words that the audit log says of the step. The words are fixed (the number of the step and the name of the tool): the log is a file that outlives the workflow, and what a
 * step says of itself (the text of a note, a word that was searched for, an address) is the workflow's own text, which is not copied into it.
 *
 * Both are put over whatever the request had: a tool cannot loosen the ceiling or write the log itself.
 */
import type { Risk } from '@shared/guardian/actions';
import type { GateRequest, GuardTask } from '../../guardian/gate';

export interface StepLimits {
  /** The highest risk that the step may be decided at. */
  ceiling: Risk;
  /** What the audit log says of every request of the step, in place of its summary. */
  audit: string;
}

export function underCeiling(task: GuardTask, limits: StepLimits): GuardTask {
  const bound = (request: GateRequest): GateRequest => ({
    ...request,
    ceiling: limits.ceiling,
    audit: limits.audit,
  });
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
    authorize: (request) => task.authorize(bound(request)),
    run: (request, execute, failed) => task.run(bound(request), execute, failed),
    observe: (content, options) => task.observe(content, options),
    taint: (note) => task.taint(note),
    taintRead: (source) => task.taintRead(source),
    keepPrivate: () => task.keepPrivate(),
    end: (outcome) => task.end(outcome),
    cancel: (source) => task.cancel(source),
  };
}

/**
 * The run of an approved workflow: the steps of its frozen snapshot, one after the other, each as a call of its tool through the same executor and the same gate as a step that a model asked for. No
 * model is in it: the arguments of a step are those that the workflow holds, with the values of the parameters put in their places (`resolveArgs`), and a step that does not end well ends the run (the
 * failure policy of version 1 is `stop`: no retry, no skip, no other plan).
 *
 * What it holds to, and why:
 * - Nothing runs that is not what was approved: the snapshot's digest is worked out again, the review must have said that every step runs, and the meaning that the tools had when it was approved is
 *   the one that they have (`WORKFLOW_SEMANTICS_VERSION`). Before the first step every step is checked against the list of the tools that a workflow may use, and against the ceiling of its tool, so
 *   that a workflow that has a bad step runs none of its steps.
 * - Every step runs under the ceiling that the workflow gave it and with fixed words for the audit log (`underCeiling`): the gate holds the decided risk of each request that the step makes to the ceiling
 *   (the questions that a command asks for itself included), and the log has the number of the step and the name of its tool and none of its words.
 * - What the user is told at the end is fixed text. Nothing of the workflow (its name, its notes, what a tool said) is copied into it.
 */
import { failureForLog } from '@shared/failure';
import { riskRank } from '@shared/guardian/actions';
import { resolveArgs, type Workflow } from '@shared/hive/workflow';
import { isWorkflowTool, WORKFLOW_TOOLS } from '@shared/hive/workflowReview';
import type { Logger } from '@shared/logger';
import type { GuardTask } from '../../guardian/gate';
import type { PlanControl, PlanEvent, PlanResult } from '../queen/planner';
import type { StepOutcome, ToolRunner } from '../tools/executor';
import { WORKFLOW_SEMANTICS_VERSION, type ApprovedRun } from './approvals';
import { underCeiling } from './step';

/** What the user is told, in fixed words: the number of a step is the only thing that varies. */
export const WORKFLOW_ANSWERS = {
  done: (steps: number) => `Done: ${steps} ${steps === 1 ? 'step' : 'steps'} ran.`,
  stopped: 'Stopped. The rest of the workflow was not run.',
  declined: (step: number) =>
    `You said no at step ${step}, so the rest of the workflow was not run.`,
  refused: (step: number) => `Step ${step} was refused, so the rest of the workflow was not run.`,
  failed: (step: number) => `Step ${step} did not work, so the rest of the workflow was not run.`,
  notAllowed: (step: number) => `Step ${step} is not allowed in a workflow, so none of it was run.`,
  notApproved: 'This is not what you approved, so none of it was run.',
  missingValue: 'A value that the workflow needs is missing, so none of it was run.',
  tooLong: 'The workflow took too long, so the rest of it was not run.',
} as const;

export interface WorkflowRunDeps {
  runTool: ToolRunner;
  newId: () => string;
  logger: Logger;
  /** The most active time that a run may take, in milliseconds (a pause and a wait for the user are not counted). */
  maxMillis: number;
  /** The digest of a workflow, worked out again at the start of the run. */
  digestOf: (workflow: Workflow) => string;
}

const BROKEN_STEP = 'This step did not work.';

/** What is wrong with the run before it begins, as the words that the user is told, or null. */
function refusalBefore(approved: ApprovedRun, deps: WorkflowRunDeps): string | null {
  const { workflow } = approved;
  for (const [index, step] of workflow.steps.entries()) {
    if (
      !isWorkflowTool(step.tool) ||
      riskRank(step.maxRisk) > riskRank(WORKFLOW_TOOLS[step.tool])
    ) {
      return WORKFLOW_ANSWERS.notAllowed(index + 1);
    }
  }
  if (
    approved.semantics !== WORKFLOW_SEMANTICS_VERSION ||
    !approved.review.runnable ||
    deps.digestOf(workflow) !== approved.digest
  ) {
    return WORKFLOW_ANSWERS.notApproved;
  }
  if (workflow.steps.some((step) => resolveArgs(step.args, approved.values) === null)) {
    return WORKFLOW_ANSWERS.missingValue;
  }
  return null;
}

function stoppedAt(ran: number, state: PlanResult['state'], answer: string): PlanResult {
  return { state, answer, steps: ran, toolCalls: ran };
}

export async function runWorkflow(
  approved: ApprovedRun,
  task: GuardTask,
  deps: WorkflowRunDeps,
  control: PlanControl,
  onEvent: (event: PlanEvent) => void,
): Promise<PlanResult> {
  const refusal = refusalBefore(approved, deps);
  if (refusal !== null) return stoppedAt(0, 'failed', refusal);

  const { steps } = approved.workflow;
  let ran = 0;
  for (const [index, step] of steps.entries()) {
    if (!(await control.proceed()) || task.signal.aborted) {
      return stoppedAt(ran, 'cancelled', WORKFLOW_ANSWERS.stopped);
    }
    if (control.elapsedMs() > deps.maxMillis) {
      return stoppedAt(ran, 'failed', WORKFLOW_ANSWERS.tooLong);
    }
    const args = resolveArgs(step.args, approved.values);
    if (args === null) return stoppedAt(ran, 'failed', WORKFLOW_ANSWERS.missingValue);

    const id = deps.newId();
    onEvent({ type: 'step-started', id, tool: step.tool });
    ran += 1;
    let outcome: StepOutcome;
    try {
      outcome = await deps.runTool(
        { id, name: step.tool, arguments: JSON.stringify(args) },
        underCeiling(task, {
          ceiling: step.maxRisk,
          audit: `Workflow step ${index + 1}: ${step.tool}`,
        }),
      );
    } catch (error) {
      deps.logger.error('A step of a workflow ended with an error', failureForLog(error));
      outcome = {
        tool: step.tool,
        status: 'failed',
        summary: BROKEN_STEP,
        observation: BROKEN_STEP,
        cards: [],
      };
    }
    onEvent({ type: 'step-finished', id, tool: step.tool, outcome });

    switch (outcome.status) {
      case 'done':
        break;
      case 'declined':
        return stoppedAt(ran, 'cancelled', WORKFLOW_ANSWERS.declined(index + 1));
      case 'stopped':
        return stoppedAt(ran, 'cancelled', WORKFLOW_ANSWERS.stopped);
      case 'denied':
      case 'refused':
        return stoppedAt(ran, 'failed', WORKFLOW_ANSWERS.refused(index + 1));
      case 'failed':
        return stoppedAt(ran, 'failed', WORKFLOW_ANSWERS.failed(index + 1));
    }
  }
  return stoppedAt(ran, 'succeeded', WORKFLOW_ANSWERS.done(ran));
}

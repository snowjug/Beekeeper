/**
 * The run of an approved workflow: the steps of its frozen snapshot, one after the other, each as a call of its tool through the same executor and the same gate as a step that a model asked for. No
 * model is in it: the arguments of a step are those that the workflow holds, with the values of the parameters put in their places (`resolveArgs`). A step that does not work and that can be done twice
 * without doing anything twice (`repeatable`, LE-10) is tried once more, through the same gate; any other step that does not end well ends the run (no skip, no other plan).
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
import type { RunEnding, RunStep } from '@shared/hive/workflowHistory';
import { isWorkflowTool, WORKFLOW_TOOLS } from '@shared/hive/workflowReview';
import type { Logger } from '@shared/logger';
import type { GuardTask } from '../../guardian/gate';
import type { PlanControl, PlanEvent, PlanResult } from '../queen/planner';
import type { StepOutcome, ToolRunner } from '../tools/executor';
import { WORKFLOW_SEMANTICS_VERSION, type ApprovedRun } from './approvals';
import { pause, repeatable, RETRY_AFTER_MS } from './recovery';
import { underCeiling } from './step';

/** The steps that worked on their second try, as a sentence to put after "Done", or nothing. */
function secondTries(again: readonly number[]): string {
  if (again.length === 0) return '';
  if (again.length === 1) return ` Step ${String(again[0])} worked on the second try.`;
  return ` Steps ${again.slice(0, -1).join(', ')} and ${String(again.at(-1))} worked on the second try.`;
}

/** What the user is told, in fixed words: the number of a step is the only thing that varies. */
export const WORKFLOW_ANSWERS = {
  done: (steps: number, again: readonly number[] = []) =>
    `Done: ${steps} ${steps === 1 ? 'step' : 'steps'} ran.${secondTries(again)}`,
  stopped: 'Stopped. The rest of the workflow was not run.',
  declined: (step: number) =>
    `You said no at step ${step}, so the rest of the workflow was not run.`,
  refused: (step: number) => `Step ${step} was refused, so the rest of the workflow was not run.`,
  failed: (step: number, twice = false) =>
    `Step ${step} did not work${twice ? ', even on a second try' : ''}, so the rest of the workflow was not run.`,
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
  /** Epoch milliseconds, for how long each step took. Default: the clock. */
  now?: () => number;
  /** The wait before a step is tried again. Default: a timer that ends when the task is stopped. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Called once, when the run is over, with how it ended and how every step went (the history keeps that, and no word of what the steps said). What it throws is of no concern to the run. */
  onEnd?: (summary: RunSummary) => void;
}

/** How a run ended and how each of its steps went, as words of the closed lists of the history; a step that was not run is `not-reached`. */
export interface RunSummary {
  readonly ending: RunEnding;
  readonly steps: readonly RunStep[];
}

const BROKEN_STEP = 'This step did not work.';

/** What is wrong with the run before it begins, as the ending that the history keeps and the words that the user is told, or null. */
function refusalBefore(
  approved: ApprovedRun,
  deps: WorkflowRunDeps,
): { ending: RunEnding; answer: string } | null {
  const { workflow } = approved;
  for (const [index, step] of workflow.steps.entries()) {
    if (
      !isWorkflowTool(step.tool) ||
      riskRank(step.maxRisk) > riskRank(WORKFLOW_TOOLS[step.tool])
    ) {
      return { ending: 'not-allowed', answer: WORKFLOW_ANSWERS.notAllowed(index + 1) };
    }
  }
  if (
    approved.semantics !== WORKFLOW_SEMANTICS_VERSION ||
    !approved.review.runnable ||
    deps.digestOf(workflow) !== approved.digest
  ) {
    return { ending: 'not-approved', answer: WORKFLOW_ANSWERS.notApproved };
  }
  if (workflow.steps.some((step) => resolveArgs(step.args, approved.values) === null)) {
    return { ending: 'missing-value', answer: WORKFLOW_ANSWERS.missingValue };
  }
  return null;
}

function stoppedAt(
  ran: number,
  state: PlanResult['state'],
  answer: string,
  calls = ran,
): PlanResult {
  return { state, answer, steps: ran, toolCalls: calls };
}

export async function runWorkflow(
  approved: ApprovedRun,
  task: GuardTask,
  deps: WorkflowRunDeps,
  control: PlanControl,
  onEvent: (event: PlanEvent) => void,
): Promise<PlanResult> {
  const { steps } = approved.workflow;
  const clock = deps.now ?? Date.now;
  // Every step is in the record, as one that was not reached until it is: the history says how often a step is reached.
  const went: RunStep[] = steps.map((step) => ({
    stepId: step.id,
    result: 'not-reached',
    durationMs: 0,
  }));
  const ended = (ending: RunEnding, result: PlanResult): PlanResult => {
    try {
      deps.onEnd?.({ ending, steps: went });
    } catch (error) {
      deps.logger.error(
        'The record of a run of a workflow could not be handed on',
        failureForLog(error),
      );
    }
    return result;
  };

  const refusal = refusalBefore(approved, deps);
  if (refusal !== null) return ended(refusal.ending, stoppedAt(0, 'failed', refusal.answer));

  let ran = 0;
  let calls = 0;
  const again: number[] = [];
  const at = (state: PlanResult['state'], answer: string): PlanResult =>
    stoppedAt(ran, state, answer, calls);
  for (const [index, step] of steps.entries()) {
    if (!(await control.proceed()) || task.signal.aborted) {
      return ended('stopped', at('cancelled', WORKFLOW_ANSWERS.stopped));
    }
    if (control.elapsedMs() > deps.maxMillis) {
      return ended('too-long', at('failed', WORKFLOW_ANSWERS.tooLong));
    }
    const args = resolveArgs(step.args, approved.values);
    if (args === null) {
      return ended('missing-value', at('failed', WORKFLOW_ANSWERS.missingValue));
    }

    ran += 1;
    const began = clock();
    // One call of the step's tool: it is on the timeline, and how it went is what the record says of the step.
    const call = async (): Promise<StepOutcome> => {
      const id = deps.newId();
      onEvent({ type: 'step-started', id, tool: step.tool });
      calls += 1;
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
      went[index] = {
        stepId: step.id,
        result: outcome.status,
        durationMs: Math.max(0, Math.round(clock() - began)),
      };
      onEvent({ type: 'step-finished', id, tool: step.tool, outcome });
      return outcome;
    };

    let outcome = await call();
    let twice = false;
    if (outcome.status === 'failed' && repeatable(step.tool, args)) {
      await (deps.sleep ?? pause)(RETRY_AFTER_MS, task.signal);
      // A pause or a stop that came while it was waited is obeyed, as before a step.
      if (!(await control.proceed()) || task.signal.aborted) {
        return ended('stopped', at('cancelled', WORKFLOW_ANSWERS.stopped));
      }
      // And the time of the task, which the wait may have used up: nothing is started past it.
      if (control.elapsedMs() > deps.maxMillis) {
        return ended('too-long', at('failed', WORKFLOW_ANSWERS.tooLong));
      }
      twice = true;
      outcome = await call();
      if (outcome.status === 'done') again.push(index + 1);
    }

    switch (outcome.status) {
      case 'done':
        break;
      case 'declined':
        return ended('declined', at('cancelled', WORKFLOW_ANSWERS.declined(index + 1)));
      case 'stopped':
        return ended('stopped', at('cancelled', WORKFLOW_ANSWERS.stopped));
      case 'denied':
      case 'refused':
        return ended('refused', at('failed', WORKFLOW_ANSWERS.refused(index + 1)));
      case 'failed':
        return ended('failed', at('failed', WORKFLOW_ANSWERS.failed(index + 1, twice)));
    }
  }
  return ended('done', at('succeeded', WORKFLOW_ANSWERS.done(ran, again)));
}

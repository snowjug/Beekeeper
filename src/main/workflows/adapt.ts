/**
 * A workflow handed to Beekeeper to work out (LE-04, LE-09): instead of its steps being replayed, what it is for and what its steps were are the words of a task, so that the planner reaches the same result
 * with its tools and finds another way where something has changed (an app, a page, a window). Only a workflow that may be offered is handed over (`mayBeOffered`): nothing in its words was chosen by a
 * model or read from elsewhere. The task is a task as any other: Guardian asks before what is risky.
 */
import { MAX_INSTRUCTION_CHARS } from '@shared/hive/task';
import { resolveParams, type Workflow } from '@shared/hive/workflow';
import { reviewWorkflow, type DescribeStep } from '@shared/hive/workflowReview';

export type Adapted =
  | { readonly ok: true; readonly instruction: string }
  | { readonly ok: false; readonly reason: 'not-eligible' | 'too-long' };

/** The words of the task: the name, what it is for and each step as its tool says it. */
export function adaptInstruction(workflow: Workflow, describe: DescribeStep): Adapted {
  const resolved = resolveParams(workflow, {});
  if (!resolved.ok) return { ok: false, reason: 'not-eligible' };
  const review = reviewWorkflow(workflow, resolved.values, describe);
  if (review.steps.some((step) => step.said === '')) return { ok: false, reason: 'not-eligible' };
  const instruction = [
    `Carry out my routine “${workflow.name}”.`,
    ...(workflow.description === '' ? [] : [`What it is for: ${workflow.description}`]),
    'Its steps were:',
    ...review.steps.map(
      (step) => `${step.position}. ${step.said}${step.detail === null ? '' : ` (${step.detail})`}`,
    ),
    'Use your tools to reach the same result. Where a step does not work or something has changed (an app, a page, a window), find another way rather than repeating it blindly, and say what you did differently.',
  ].join('\n');
  // Counted as the task manager counts when it cuts an instruction (UTF-16 units), so that nothing of an approved task is cut.
  return instruction.length > MAX_INSTRUCTION_CHARS
    ? { ok: false, reason: 'too-long' }
    : { ok: true, instruction };
}

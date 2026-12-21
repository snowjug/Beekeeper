/**
 * What the page of the workflows (Settings > Workflows) and the button on the card of a task are told and may ask, as closed lists. A page is told what the user may see of their own workflows (the
 * summaries: a name, what it is for, how many steps, which parameters take what) and never a step, an argument or a literal: those stay in the main process, which holds the one frozen copy of each
 * workflow that the review and the run use. What a page asks is never an authority: a run, the saving of a task and every change that cannot be taken back are confirmed by the user in a native window
 * that the main process opens (`src/main/workflows/confirmer.ts`), so that a page that was taken over cannot run, keep or delete anything by itself.
 *
 * Every answer is a value of a closed list and never an exception or a sentence that something wrote: the page has the words for each.
 */
import type { Param } from './workflow';
import type { WorkflowStoreView, WorkflowSummary } from './workflowStore';

/** A workflow as the page lists it: its summary and what each parameter asks for (the page builds the inputs of a run from them). */
export interface WorkflowItem extends WorkflowSummary {
  readonly params: readonly Param[];
}

/** Where the workflows stand, as the page shows it. */
export interface WorkflowsView extends Omit<WorkflowStoreView, 'workflows'> {
  readonly workflows: readonly WorkflowItem[];
  /** A native window of the workflows is open now: a second one is not shown until it is closed. */
  readonly confirming: boolean;
}

/**
 * Why a run did not start: the switch is off (`off`), a private session is on (`private`), something else runs or a window of the workflows is open (`busy`), there is no such workflow (`missing`),
 * the values that were given are not the parameters' (`values`), the workflow does not run as it stands (`not-runnable`: a step that is not allowed, that cannot be said, or whose request is riskier
 * than it allows itself), it is too long to confirm (`too-long`), the user did not confirm it (`declined`), what was confirmed is not what is there any more (`changed`: it was changed or deleted, the
 * switch or a private session or a stop came while the window was open), or something failed (`unavailable`).
 */
export const WORKFLOW_RUN_REFUSALS = [
  'off',
  'private',
  'busy',
  'missing',
  'values',
  'not-runnable',
  'too-long',
  'declined',
  'changed',
  'unavailable',
] as const;
export type WorkflowRunRefusal = (typeof WORKFLOW_RUN_REFUSALS)[number];

export type WorkflowRunAnswer =
  | { readonly ok: true; readonly taskId: string }
  | { readonly ok: false; readonly reason: WorkflowRunRefusal };

/**
 * Why a task was not kept as a workflow: the answers of a run that fit it, and `no-task` (the task is gone, was not of the Queen, did not go well, was private or began while workflows were off),
 * `nothing` (no step of it can be in a workflow), and what the store says of a change that is not made: `full`, `needs-repair` (records of the file could not be read, and a save would lose
 * them), `unreadable`, `failed`, `unknown`.
 */
export const WORKFLOW_SAVE_TASK_REFUSALS = [
  'off',
  'private',
  'busy',
  'no-task',
  'nothing',
  'not-runnable',
  'too-long',
  'declined',
  'changed',
  'full',
  'needs-repair',
  'unreadable',
  'failed',
  'unknown',
  'unavailable',
] as const;
export type WorkflowSaveTaskRefusal = (typeof WORKFLOW_SAVE_TASK_REFUSALS)[number];

export type WorkflowSaveTaskAnswer =
  | { readonly ok: true; readonly id: string; readonly kept: 'saved' | 'unchanged' }
  | { readonly ok: false; readonly reason: WorkflowSaveTaskRefusal };

/**
 * Why a change of the list that cannot be taken back (delete one workflow, delete all of them, repair the list, start it again) was not made: a private session is on (`private`), a window of the
 * workflows is open (`busy`), there is no such workflow (`missing`), there is nothing to do (`not-needed`: nothing to delete, no record that could not be read, a file that is not damaged), the user did
 * not confirm it (`declined`), what was confirmed is not what is there any more (`changed`: the list is another, or a stop, a private session or the switch came while the window was open), and what the
 * store says of a change that it did not make: `needs-repair` (records of the file could not be read, and a delete would lose them), `unreadable`, `failed`, and `unknown` (the write failed after the
 * file was put in place: it is not known what it holds). Anything that failed in another way is `unavailable`.
 */
export const WORKFLOW_CHANGE_REFUSALS = [
  'private',
  'busy',
  'missing',
  'not-needed',
  'declined',
  'changed',
  'needs-repair',
  'unreadable',
  'failed',
  'unknown',
  'unavailable',
] as const;
export type WorkflowChangeRefusal = (typeof WORKFLOW_CHANGE_REFUSALS)[number];

export type WorkflowChangeAnswer =
  { readonly ok: true } | { readonly ok: false; readonly reason: WorkflowChangeRefusal };

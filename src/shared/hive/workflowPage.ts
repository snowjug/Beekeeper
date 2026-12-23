/**
 * What the page of the workflows (Settings > Workflows) and the button on the card of a task are told and may ask, as closed lists. A page is told what the user may see of their own workflows (the
 * summaries: a name, what it is for, how many steps, which parameters take what, with their defaults and choices) and never a step, an argument or a literal of a step: those stay in the main process, which holds the one frozen copy of each
 * workflow that the review and the run use. What a page asks is never an authority: a run, the saving of a task and every change that cannot be taken back are confirmed by the user in a native window
 * that the main process opens (`src/main/workflows/confirmer.ts`), so that a page that was taken over cannot run, keep or delete anything by itself.
 *
 * Every answer is a value of a closed list and never an exception or a sentence that something wrote: the page has the words for each.
 */
import type { Param } from './workflow';
import type { HistoryState, RunEnding } from './workflowHistory';
import type { RecordingView } from './workflowRecording';
import type { ScheduleRule } from './workflowSchedule';
import type { WorkflowStoreView, WorkflowSummary } from './workflowStore';

/** A workflow as the page lists it: its summary and what each parameter asks for (the page builds the inputs of a run from them), and how many changes of its last run in this session can be put back. */
export interface WorkflowItem extends WorkflowSummary {
  readonly params: readonly Param[];
  /** How many changes that the last run of this workflow made in this session can still be put back (0: it was not run, it changed nothing that can be put back, or all of it was put back or forgotten). */
  readonly undoable: number;
  /** The phrase that the user gave the workflow (a custom voice command), as they wrote it, when it has one. */
  readonly phrase?: string;
  /** When it is offered (LE-07), as the page gives it and in words, when it has a time. */
  readonly schedule?: { readonly rule: ScheduleRule; readonly words: string };
  /** What on the PC it is offered at (LE-08), in words, when it has a trigger; for a program, the program, so that the form that changes it shows it. */
  readonly trigger?: {
    readonly kind: 'folder' | 'program';
    readonly words: string;
    readonly program?: string;
    /** Its folder cannot be watched just now, so nothing is offered at it until it can be again. */
    readonly unwatched?: true;
  };
  /** A time or a trigger may be given to it: every value that it takes has a default, none was chosen by a model or copied from elsewhere, and it did not come from a file. */
  readonly schedulable: boolean;
  /** A step that did not work in two or more of its newest runs as it stands now (LE-16): its place from 1, in how many it did not, and how many were looked at. */
  readonly failing?: { readonly step: number; readonly notWorking: number; readonly runs: number };
}

/**
 * Why a trigger was not given to a workflow: as for a time (`private`, `missing`, `not-schedulable`, `too-many`, `unsaved`, `unavailable`), or nothing was chosen in the window of the folders (`declined`).
 */
export const WORKFLOW_TRIGGER_REFUSALS = [
  'private',
  'missing',
  'not-schedulable',
  'too-many',
  'unsaved',
  'unavailable',
  'declined',
] as const;
export type WorkflowTriggerRefusal = (typeof WORKFLOW_TRIGGER_REFUSALS)[number];

export type WorkflowTriggerAnswer =
  { readonly ok: true } | { readonly ok: false; readonly reason: WorkflowTriggerRefusal };

/**
 * Why a time was not given to a workflow: a private session is on (`private`), there is no such workflow (`missing`), it cannot be offered as it stands (`not-schedulable`), as many are offered as may be (`too-many`),
 * the time is in use but could not be written to the disk yet (`unsaved`), or the file of the times cannot be written (`unavailable`).
 */
export const WORKFLOW_SCHEDULE_REFUSALS = [
  'private',
  'missing',
  'not-schedulable',
  'too-many',
  'unsaved',
  'unavailable',
] as const;
export type WorkflowScheduleRefusal = (typeof WORKFLOW_SCHEDULE_REFUSALS)[number];

export type WorkflowScheduleAnswer =
  { readonly ok: true } | { readonly ok: false; readonly reason: WorkflowScheduleRefusal };

/**
 * Why a phrase was not given to a workflow: a private session is on (`private`), there is no such workflow (`missing`), it is one word or none (`short`) or too long (`long`), Beekeeper reads the words as something of
 * its own (`reserved`), another workflow has them (`taken`), it is in use but could not be written to the disk yet (`unsaved`), or the file of the phrases cannot be written (`unavailable`).
 */
export const WORKFLOW_PHRASE_REFUSALS = [
  'private',
  'missing',
  'short',
  'long',
  'reserved',
  'taken',
  'unsaved',
  'unavailable',
] as const;
export type WorkflowPhraseRefusal = (typeof WORKFLOW_PHRASE_REFUSALS)[number];

export type WorkflowPhraseAnswer =
  { readonly ok: true } | { readonly ok: false; readonly reason: WorkflowPhraseRefusal };

/** The most characters of what the user writes to have a workflow drafted from it (LE-05). */
export const DRAFT_MAX_CHARS = 500;

/**
 * Why no workflow was kept from what the user wrote (LE-05): the answers of the keeping of a task that fit it, and `no-model` (no model that can call tools is ready), `model` (the model could not be asked or
 * did not answer: `message` says why, in words that hold no key), `stopped` (a stop ended the request) and `nothing` (the model called no tool that a workflow can hold).
 */
export const WORKFLOW_DRAFT_REFUSALS = [
  'off',
  'private',
  'busy',
  'no-model',
  'model',
  'stopped',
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
export type WorkflowDraftRefusal = (typeof WORKFLOW_DRAFT_REFUSALS)[number];

export type WorkflowDraftAnswer =
  | { readonly ok: true; readonly id: string; readonly kept: 'saved' | 'unchanged' }
  | { readonly ok: false; readonly reason: WorkflowDraftRefusal; readonly message?: string };

/**
 * Why a workflow was not given to Beekeeper to work out (LE-04, LE-09): as for a run, or it cannot be handed over as it stands (`not-eligible`: a step that cannot be described, a value that was not in the
 * user's words, a value with no default, or a file that it came from), its words are too long for a task, or no model that can plan is ready (`no-model`).
 */
export const WORKFLOW_ADAPT_REFUSALS = [
  'off',
  'private',
  'busy',
  'missing',
  'not-eligible',
  'too-long',
  'no-model',
  'declined',
  'changed',
  'unavailable',
] as const;
export type WorkflowAdaptRefusal = (typeof WORKFLOW_ADAPT_REFUSALS)[number];

export type WorkflowAdaptAnswer =
  | { readonly ok: true; readonly taskId: string }
  | { readonly ok: false; readonly reason: WorkflowAdaptRefusal };

/** How many runs of the history the page is told of: the newest ones (the history keeps 200, and `HistoryPage.total` says how many). */
export const HISTORY_PAGE_RUNS = 50;

/**
 * One run of the history as the page lists it. It holds no text of its own: the name is the one that the workflow has now (the history keeps only its id), and the rest is a word of a closed list and
 * whole numbers.
 */
export interface HistoryRunItem {
  /** Opaque: the id that the history made for the run, for the key of a list. */
  readonly id: string;
  /** The name of the workflow now, or null when it is not in the list (it was deleted, or the list cannot be read). */
  readonly name: string | null;
  /** Epoch milliseconds. */
  readonly startedAt: number;
  readonly durationMs: number;
  readonly ending: RunEnding;
  /** How many of the steps went well (`done`), of how many the workflow had when it ran. */
  readonly stepsDone: number;
  readonly stepCount: number;
}

/** The step of a workflow that did not work most often in the kept runs of it as it is now (the report of LE-16): a place and counts, never what the step does. */
export interface HistoryTrouble {
  /** The id of the workflow, for the key of a list. */
  readonly id: string;
  /** The name of the workflow, which is in the list now. */
  readonly name: string;
  /** The place of the step in the workflow, counted from 1. */
  readonly step: number;
  /** In how many runs it was refused, denied or failed. */
  readonly notWorking: number;
  /** How many runs of the workflow are kept. */
  readonly runs: number;
}

/** What the page is told of the history of the runs. */
export interface HistoryPage {
  readonly state: HistoryState;
  /** The history switch of the settings, as it is now. */
  readonly enabled: boolean;
  /** How many records of the file were left out when it was read. */
  readonly dropped: number;
  /** How many runs are kept. */
  readonly total: number;
  /** The newest runs, newest first: at most `HISTORY_PAGE_RUNS`. */
  readonly runs: readonly HistoryRunItem[];
  /** The step that did not work most often, for each workflow of the list that has one, by the name of the workflow. */
  readonly trouble: readonly HistoryTrouble[];
  /** What the history was when this was made, to be sent back with a request to clear it: the history is cleared only if it is still this one. Opaque to the page. */
  readonly stamp: string;
}

/** Where the workflows stand, as the page shows it. */
export interface WorkflowsView extends Omit<WorkflowStoreView, 'workflows'> {
  readonly workflows: readonly WorkflowItem[];
  /** The history of the runs, with the name that each workflow has now. */
  readonly history: HistoryPage;
  /** A native window of the workflows is open now: a second one is not shown until it is closed. */
  readonly confirming: boolean;
  /** A model is being asked for a workflow from what the user wrote (LE-05): a second request is not made until it has answered. */
  readonly drafting: boolean;
  /** What a run changed is being put back now (LE-15): the question is answered, and only Stop ends it. */
  readonly puttingBack: boolean;
  /** An emergency stop holds back the offers of the workflows that have a time, until the offers are turned on again (LE-07). */
  readonly offersPaused: boolean;
  /** What is being watched, or waits to be reviewed (LE-01, LE-02); null when there is no recording. */
  readonly recording: RecordingView | null;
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
 * Why a change of the list or of the history that cannot be taken back (delete one workflow, delete all of them, repair the list, start it again, delete the history, start it again) was not made: a
 * private session is on (`private`), a window of the workflows is open (`busy`), there is no such workflow (`missing`), there is nothing to do (`not-needed`: nothing to delete, no record that could not
 * be read, a file that is not damaged), the user did not confirm it (`declined`), what was confirmed is not what is there any more (`changed`: the list is another, or a stop, a private session or the
 * switch came while the window was open), and what the store says of a change that it did not make: `needs-repair` (records of the file could not be read, and a delete would lose them), `unreadable`,
 * `failed`, and `unknown` (the write failed after the file was put in place: it is not known what it holds). Anything that failed in another way is `unavailable`. `phrase-kept`: the workflow, or all of them,
 * was deleted, but a voice command of it could not be taken off the disk yet.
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
  'phrase-kept',
  'trigger-kept',
] as const;
export type WorkflowChangeRefusal = (typeof WORKFLOW_CHANGE_REFUSALS)[number];

export type WorkflowChangeAnswer =
  { readonly ok: true } | { readonly ok: false; readonly reason: WorkflowChangeRefusal };

/**
 * Why what the last run of a workflow changed was not put back: a private session is on (`private`), a window of the workflows is open or a task is under way (`busy`), the workflow is not there or has not been run in this
 * session (`missing`), nothing of its last run can be put back (`not-needed`: it changed nothing that can be, all of it was put back, or the changes are too old or were forgotten), the user did not confirm
 * it (`declined`: a stop gives this too), what was confirmed is not what is there any more (`changed`: the workflow was changed or deleted, or a private session or the switch came while the window was open), Guardian is in read-only mode and changes
 * nothing (`read-only`), and anything that failed in another way (`unavailable`).
 */
export const WORKFLOW_UNDO_REFUSALS = [
  'private',
  'busy',
  'missing',
  'not-needed',
  'declined',
  'changed',
  'read-only',
  'unavailable',
] as const;
export type WorkflowUndoRefusal = (typeof WORKFLOW_UNDO_REFUSALS)[number];

/** What putting back the changes of the last run of a workflow came to: how many were put back, and how many were left as they are (changed again since, too old, or not possible, or, when `stopped`, because it was stopped). */
export type WorkflowUndoAnswer =
  | {
      readonly ok: true;
      readonly undone: number;
      readonly left: number;
      readonly stopped?: true;
    }
  | { readonly ok: false; readonly reason: WorkflowUndoRefusal };

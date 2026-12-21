/**
 * What the store of workflows keeps, and what a window may be told of it: the limits, the id of a workflow, the summary of one (no word of a step is in it), what the page of the
 * settings is shown, and the answer to every change as a closed list. Shared by the main process, which keeps the workflows (`src/main/workflows`), and the page that lists them.
 *
 * A change is never an exception: it is one of the answers below, and the page says what each of them means. A workflow is the user's own words (its name, what it is for, the text
 * of its steps), so what the page is given is the summary, and the steps are for the review and the run in the main process, which hold the one frozen copy that the store keeps.
 */
import type { WorkflowSource } from './workflow';

export const WORKFLOW_STORE_LIMITS = {
  /** How many workflows are kept at most: the next one is refused (`full`), and the user is told to delete one. */
  workflows: 100,
  /** The most that the file may hold, in bytes: a file that is larger is not read (it is damaged), and a change that would make it larger is refused (`full`). */
  fileBytes: 8 * 1024 * 1024,
  /** The shortest and the longest id of a stored workflow, in characters. */
  idMin: 8,
  idMax: 40,
} as const;

/** The version of the format of the file; a file of another version is not read, and is not written over. */
export const WORKFLOW_STORE_FILE_VERSION = 1;

const WORKFLOW_ID = new RegExp(
  `^[A-Za-z0-9_-]{${WORKFLOW_STORE_LIMITS.idMin},${WORKFLOW_STORE_LIMITS.idMax}}$`,
);

/** An id that a stored workflow may have: letters, digits, `_` and `-`, 8 to 40 of them. The store makes it; a file or a window that names one is checked against this. */
export function isWorkflowId(value: unknown): value is string {
  return typeof value === 'string' && WORKFLOW_ID.test(value);
}

/** What a window is told of a stored workflow. Its steps, their arguments and the literals in them stay in the main process. */
export interface WorkflowSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** The SHA-256 of what the workflow is: the identity that a confirmation is bound to. */
  readonly digest: string;
  readonly source: WorkflowSource;
  readonly stepCount: number;
  readonly paramCount: number;
  /** Epoch milliseconds. */
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * Where the store stands for the page: `ready` (the file was read, or there is none yet), `locked` (a program has the file open, or the user may not read it: it is left as it
 * is, and is read again at the next look), `damaged` (the file is not what it should be: it is kept, never replaced, until the user starts fresh) or `unavailable` (the file could
 * not be read for another reason, and is read again at the next look).
 */
export const WORKFLOW_STORE_STATES = ['ready', 'locked', 'damaged', 'unavailable'] as const;
export type WorkflowStoreState = (typeof WORKFLOW_STORE_STATES)[number];

export interface WorkflowStoreView {
  readonly state: WorkflowStoreState;
  /** The switch of the settings, as it is now. */
  readonly enabled: boolean;
  /** A private session is on: nothing is saved or deleted in it. */
  readonly private: boolean;
  /** How many records of the file were left out when it was read (not a valid workflow, a bad or a repeated id, more than the store keeps): they are not in the file once it is written. */
  readonly dropped: number;
  /** Empty unless the state is `ready`. */
  readonly workflows: readonly WorkflowSummary[];
}

/**
 * What a save comes to: `saved` (the id and the digest), `unchanged` (the same digest is stored, under this id: nothing was written), `invalid` (what was given is not a workflow),
 * `private` (a private session), `full` (100 workflows, or the file would pass 8 MB), `unreadable` (the file is locked, damaged or unavailable: nothing is written over it), `failed`
 * (the write did not go, and the list is as it was) or `unknown` (the write failed after the file was put in place: it is not known what the file holds, and the page says so).
 */
export const WORKFLOW_SAVE_OUTCOMES = [
  'saved',
  'unchanged',
  'invalid',
  'private',
  'full',
  'unreadable',
  'failed',
  'unknown',
] as const;
export type SaveOutcome =
  | {
      readonly outcome: 'saved' | 'unchanged';
      readonly id: string;
      readonly digest: string;
    }
  | { readonly outcome: Exclude<(typeof WORKFLOW_SAVE_OUTCOMES)[number], 'saved' | 'unchanged'> };

/** What a delete comes to: the answers of a save that fit it, and `missing` (no workflow has that id). */
export const WORKFLOW_DELETE_OUTCOMES = [
  'deleted',
  'missing',
  'private',
  'unreadable',
  'failed',
  'unknown',
] as const;
export type DeleteOutcome = { readonly outcome: (typeof WORKFLOW_DELETE_OUTCOMES)[number] };

/** What deleting all of them comes to. */
export const WORKFLOW_CLEAR_OUTCOMES = [
  'cleared',
  'private',
  'unreadable',
  'failed',
  'unknown',
] as const;
export type ClearOutcome = { readonly outcome: (typeof WORKFLOW_CLEAR_OUTCOMES)[number] };

/** What starting fresh comes to: the damaged file was put aside (`started`), the file is not damaged (`not-needed`), a private session, or it could not be put aside (`failed`). */
export const WORKFLOW_START_FRESH_OUTCOMES = [
  'started',
  'not-needed',
  'private',
  'failed',
] as const;
export type StartFreshOutcome = {
  readonly outcome: (typeof WORKFLOW_START_FRESH_OUTCOMES)[number];
};

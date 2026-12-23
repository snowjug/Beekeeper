/**
 * What the history of the runs of workflows keeps, and what a window may be told of it. Shared by the main process, which keeps it (`src/main/workflows/history.ts`), and the page of the
 * settings that lists it.
 *
 * A record has NO TEXT OF ITS OWN: not the name of the workflow, not what a step was asked, not what a tool answered, not an error, not a reason. It is the id of the stored workflow (the page
 * joins it to the workflow by that id), the digest of what ran, when it began and how long it took, one word of a closed list for how the run ended (`RUN_ENDINGS`), and for every step of the
 * workflow its id (opaque: `WorkflowStep.id`), one word of a closed list for how it went (`STEP_RESULTS`) and how long it took. Everything that is not one of those words, an id of the form
 * that ids have, or a whole number within its cap is refused by `parseRunRecord`, so that nothing that a run could have said (what a tool read, what a window showed, a path) can reach the
 * file, whatever the caller does: a history is a file that outlives the workflows and is read by whoever opens the folder.
 *
 * A record is never an exception: `parseRunRecord` answers with the record, or with one problem of a closed list, which never repeats what it was given.
 */
import { WORKFLOW_LIMITS } from './workflow';
import { isWorkflowId, type WorkflowStoreState } from './workflowStore';

export const WORKFLOW_HISTORY_LIMITS = {
  /** How many runs are kept: when one more is recorded, the oldest goes. */
  runs: 200,
  /** The most steps that a run has: those of a workflow. */
  steps: WORKFLOW_LIMITS.steps,
  /** The shortest and the longest id of a run, in characters: those of the id of a workflow. */
  idMin: 8,
  idMax: 40,
  /** The longest that a run or a step may have taken, in milliseconds: 366 days. A run that is paused for longer than that is not one that this keeps. */
  durationMs: 366 * 24 * 60 * 60 * 1000,
  /** The latest time that a run may have begun, in epoch milliseconds: the last that a `Date` can show (a larger number makes `toISOString` throw in the page). */
  timeMs: 8_640_000_000_000_000,
  /**
   * The most that the file may hold, in bytes: a file that is larger is not read (it is damaged). A file that is full cannot pass it. The longest run that can be is 5,370 bytes: 50 steps of
   * 101 bytes (`{"durationMs":` and 11 digits, `,"result":"` and `not-reached`, `","stepId":"` and 40 characters, `"}`) and 49 commas, and the rest of it with a digest of 64 characters, two
   * ids of 40, a time of 16 digits, a duration of 11 and the ending `missing-value`. 200 of those are 1,074,222 bytes with the 199 commas and the 23 bytes of `{"runs":[` and `],"version":1}`:
   * a little over a mebibyte, so 2 MiB (2,097,152) is out of the reach of a file that is full, and still bounds what is read.
   */
  fileBytes: 2 * 1024 * 1024,
} as const;

/** The version of the format of the file; a file of another version is not read, and is not written over. */
export const WORKFLOW_HISTORY_FILE_VERSION = 1;

/**
 * How a run of a workflow ended, one word for each way that `runWorkflow` ends: `done` (every step ran), `stopped` (the user stopped it), `declined` (the user said no to a step),
 * `refused` (the gate or the tool refused a step), `failed` (a step did not work), `not-allowed` (a step is not allowed in a workflow: none of it ran), `not-approved` (it is not
 * what was approved: none of it ran), `missing-value` (a value that it needs is missing: none of it ran) and `too-long` (the time that a run may take was up).
 */
export const RUN_ENDINGS = [
  'done',
  'stopped',
  'declined',
  'refused',
  'failed',
  'not-allowed',
  'not-approved',
  'missing-value',
  'too-long',
] as const;
export type RunEnding = (typeof RUN_ENDINGS)[number];

/**
 * How a step went: `done`, `declined` (the user said no), `stopped`, `denied` (the gate said no), `refused` (the tool refused), `failed`, and `not-reached` (the run ended before it was
 * its turn: a step that was not run is in the record all the same, so that the report can say how often a step is reached).
 */
export const STEP_RESULTS = [
  'done',
  'declined',
  'stopped',
  'denied',
  'refused',
  'failed',
  'not-reached',
] as const;
export type StepResult = (typeof STEP_RESULTS)[number];

export interface RunStep {
  /** The id of the step in its workflow (`WorkflowStep.id`): opaque, and no word of what the step does. */
  readonly stepId: string;
  readonly result: StepResult;
  /** Whole milliseconds; zero for a step that was not reached. */
  readonly durationMs: number;
}

/** What the one who ran the workflow hands in: the record without its id, which the history makes. */
export interface RunInput {
  /** The id of the stored workflow, never its name. */
  readonly workflowId: string;
  /** The SHA-256 of what ran, in lower-case hexadecimal. */
  readonly digest: string;
  /** Epoch milliseconds. */
  readonly startedAt: number;
  /** Whole milliseconds, from the start to the end of the run. */
  readonly durationMs: number;
  readonly ending: RunEnding;
  /** Every step of the workflow, in order: those that were not run are `not-reached`. */
  readonly steps: readonly RunStep[];
}

export interface RunRecord extends RunInput {
  /** Opaque: made by the history, 8 to 40 letters, digits, `-` and `_`. */
  readonly id: string;
}

/** Everything that can be wrong with a record, as a closed list. */
export const RUN_PROBLEMS = [
  'unreadable',
  'not-an-object',
  'unknown-field',
  'missing-field',
  'bad-id',
  'bad-workflow-id',
  'bad-digest',
  'bad-time',
  'bad-duration',
  'bad-ending',
  'bad-steps',
  'no-steps',
  'too-many-steps',
  'bad-step-id',
  'bad-result',
  'repeated-step',
] as const;
export type RunProblem = (typeof RUN_PROBLEMS)[number];

export type ParsedRunRecord =
  | { readonly ok: true; readonly record: RunRecord }
  | { readonly ok: false; readonly problem: RunProblem };

export type ParsedRunInput =
  | { readonly ok: true; readonly run: RunInput }
  | { readonly ok: false; readonly problem: RunProblem };

const RECORD_FIELDS = [
  'id',
  'workflowId',
  'digest',
  'startedAt',
  'durationMs',
  'ending',
  'steps',
] as const;
const INPUT_FIELDS = RECORD_FIELDS.filter((name) => name !== 'id');
const STEP_FIELDS = ['stepId', 'result', 'durationMs'] as const;

const RUN_ID = new RegExp(
  `^[A-Za-z0-9_-]{${WORKFLOW_HISTORY_LIMITS.idMin},${WORKFLOW_HISTORY_LIMITS.idMax}}$`,
);
// The format of `WorkflowStep.id` (`STEP_ID` of `workflow.ts`, which does not export it): a test reads a workflow with ids of both kinds, so that the two cannot differ.
const STEP_ID = /^[a-z][a-z0-9_-]{0,39}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const ENDING_WORDS: ReadonlySet<string> = new Set(RUN_ENDINGS);
const RESULT_WORDS: ReadonlySet<string> = new Set(STEP_RESULTS);

/** An id that a run may have. The history makes it; a file that names one is checked against this. */
export function isRunId(value: unknown): value is string {
  return typeof value === 'string' && RUN_ID.test(value);
}

/** An id that a step of a workflow may have. */
export function isStepId(value: unknown): value is string {
  return typeof value === 'string' && STEP_ID.test(value);
}

// A set of strings holds no value that is not a string, so a number, an array or an object is not a word of these.
const isEnding = (value: unknown): value is RunEnding => ENDING_WORDS.has(value as string);
const isResult = (value: unknown): value is StepResult => RESULT_WORDS.has(value as string);

/** A whole number from 0 up to `most` (which is below the last whole number that is safe), or null. A zero that is negative is a zero. */
function wholeWithin(value: unknown, most: number): number | null {
  // `isInteger` is false for whatever is not a number, so that a text or an object is never taken for one.
  if (!Number.isInteger(value)) return null;
  const whole = value as number;
  if (whole < 0 || whole > most) return null;
  return whole === 0 ? 0 : whole;
}

/** An object that is not an instance of anything: made by a literal, by `JSON.parse` or with no prototype. */
function isPlain(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Whether the object has these own properties and no other (a key that is a symbol or that is not listed is another), or what is wrong. */
function shapeOf(raw: object, names: readonly (string | symbol)[]): RunProblem | null {
  const own = Reflect.ownKeys(raw);
  if (own.some((key) => !names.includes(key))) return 'unknown-field';
  return names.every((name) => own.includes(name)) ? null : 'missing-field';
}

/** A step as a frozen copy, or what is wrong with it. `seen` holds the ids of the steps before it. */
function readStep(raw: unknown, seen: Set<string>): RunStep | RunProblem {
  if (!isPlain(raw)) return 'not-an-object';
  const shape = shapeOf(raw, STEP_FIELDS);
  if (shape !== null) return shape;
  const stepId = raw['stepId'];
  const result = raw['result'];
  const durationMs = wholeWithin(raw['durationMs'], WORKFLOW_HISTORY_LIMITS.durationMs);
  if (!isStepId(stepId)) return 'bad-step-id';
  if (!isResult(result)) return 'bad-result';
  if (durationMs === null) return 'bad-duration';
  if (seen.has(stepId)) return 'repeated-step';
  seen.add(stepId);
  return Object.freeze({ stepId, result, durationMs });
}

/** The fields of a run that every record and every input has, as a frozen copy, or what is wrong with them. Each property of `raw` is read once. */
function readRun(raw: Record<string, unknown>, names: readonly string[]): RunInput | RunProblem {
  const shape = shapeOf(raw, names);
  if (shape !== null) return shape;
  const workflowId = raw['workflowId'];
  const digest = raw['digest'];
  const startedAt = wholeWithin(raw['startedAt'], WORKFLOW_HISTORY_LIMITS.timeMs);
  const durationMs = wholeWithin(raw['durationMs'], WORKFLOW_HISTORY_LIMITS.durationMs);
  const ending = raw['ending'];
  const list: unknown = raw['steps'];
  if (!isWorkflowId(workflowId)) return 'bad-workflow-id';
  if (typeof digest !== 'string' || !DIGEST.test(digest)) return 'bad-digest';
  if (startedAt === null) return 'bad-time';
  if (durationMs === null) return 'bad-duration';
  if (!isEnding(ending)) return 'bad-ending';
  if (!Array.isArray(list)) return 'bad-steps';
  const items = list as readonly unknown[];
  if (items.length === 0) return 'no-steps';
  if (items.length > WORKFLOW_HISTORY_LIMITS.steps) return 'too-many-steps';
  const seen = new Set<string>();
  const steps: RunStep[] = [];
  for (let at = 0; at < items.length; at += 1) {
    const step = readStep(items[at], seen);
    if (typeof step === 'string') return step;
    steps.push(step);
  }
  return Object.freeze({
    workflowId,
    digest,
    startedAt,
    durationMs,
    ending,
    steps: Object.freeze(steps),
  });
}

/**
 * A record, from the data of a file or of a caller that is not trusted, as a frozen copy that holds the nine words of the endings, the seven words of the results, ids of the form that ids
 * have, a digest and whole numbers within their caps, and nothing else: an unknown or a missing field, a word that is not of its list, a number that is not whole, is negative or is past its cap, a
 * step id that is not of the form, more steps than a workflow has, no step, and a step id that is repeated are all refused, each with one word of `RUN_PROBLEMS`. It does not throw, whatever the
 * data is or does when it is read, and it never says what it was given.
 */
export function parseRunRecord(raw: unknown): ParsedRunRecord {
  try {
    if (!isPlain(raw)) return { ok: false, problem: 'not-an-object' };
    const id = raw['id'];
    const run = readRun(raw, RECORD_FIELDS);
    if (typeof run === 'string') return { ok: false, problem: run };
    if (!isRunId(id)) return { ok: false, problem: 'bad-id' };
    return { ok: true, record: Object.freeze({ id, ...run }) };
  } catch {
    return { ok: false, problem: 'unreadable' };
  }
}

/** What a caller hands in to be recorded, read as a record is, with no id: the history makes it, and one that the caller names is not taken. */
export function parseRunInput(raw: unknown): ParsedRunInput {
  try {
    if (!isPlain(raw)) return { ok: false, problem: 'not-an-object' };
    const run = readRun(raw, INPUT_FIELDS);
    return typeof run === 'string' ? { ok: false, problem: run } : { ok: true, run };
  } catch {
    return { ok: false, problem: 'unreadable' };
  }
}

/** Where the history stands for the page: as for the store of workflows (`ready`, `locked`, `damaged`, `unavailable`). */
export type HistoryState = WorkflowStoreState;

/** What a window is told of the history. */
export interface HistoryView {
  readonly state: HistoryState;
  /** The history switch of the settings, as it is now. */
  readonly enabled: boolean;
  /** A private session is on: nothing is recorded or cleared in it. */
  readonly private: boolean;
  /** How many records of the file were left out when it was read (not a valid record, a repeated id, more than are kept): they are not in the file once it is written. */
  readonly dropped: number;
  /** The runs that are kept, the newest first. Empty unless the state is `ready`. */
  readonly runs: readonly RunRecord[];
}

/**
 * What recording a run comes to: `recorded`, `skipped` (there was no ticket: the history was off or a private session was on when the run began, or the ticket was not one that this history
 * made, or was used), `private` (a private session began after the run did, and may be over: it is not kept), `cleared` (the history was cleared after the run began), `off` (the switch was
 * turned off after the run began), `unreadable` (the file is locked, damaged or unavailable: nothing is written over it), `invalid` (what was given is not a run), `failed` (the write did
 * not go, and the list is as it was) or `unknown` (the write failed after the file was put in place: it is not known what the file holds).
 */
export const WORKFLOW_RECORD_OUTCOMES = [
  'recorded',
  'skipped',
  'private',
  'cleared',
  'off',
  'unreadable',
  'invalid',
  'failed',
  'unknown',
] as const;
export type RecordOutcome = { readonly outcome: (typeof WORKFLOW_RECORD_OUTCOMES)[number] };

/** What clearing the history comes to: the answers of the clear of the workflows, which are these. */
export const WORKFLOW_HISTORY_CLEAR_OUTCOMES = [
  'cleared',
  'private',
  'unreadable',
  'failed',
  'unknown',
] as const;
export type ClearHistoryOutcome = {
  readonly outcome: (typeof WORKFLOW_HISTORY_CLEAR_OUTCOMES)[number];
};

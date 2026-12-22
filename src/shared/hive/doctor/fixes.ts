/**
 * The fixes that the doctor may carry out: a closed list, each with the kind of step that Guardian is asked about, the words for the audit log, and what the fix is
 * expected to change, so that it can be measured afterwards. A fix is offered by code from what was measured (a `ProposalDraft`), never from the words of a model: a
 * model, or the page, can only name an offer by its id, and the parameters of the change (which program, which processes) are the ones that code made.
 */
import type { ActionKind } from '../../guardian/actions';
import type { MetricKey } from './readings';

export const FIX_KINDS = ['close-app', 'force-close-app', 'disable-startup'] as const;
export type FixKind = (typeof FIX_KINDS)[number];

export interface FixSpec {
  /** What it is, in a few words. */
  readonly label: string;
  /** The kind of step that Guardian is asked about before it is done. */
  readonly gate: ActionKind;
  /** What the audit log says of it, in fixed words: the name of a program is not in them. */
  readonly audit: string;
  /** What it changes can be put back (it is then recorded in the register of what can be undone). */
  readonly reversible: boolean;
}

export const FIX_SPECS = {
  'close-app': {
    label: 'Close a program',
    gate: 'app.close',
    audit: 'Close a program that the PC doctor found using a lot of the PC',
    reversible: false,
  },
  'force-close-app': {
    label: 'Force a program to close',
    gate: 'app.forceClose',
    audit: 'Force a program to close that the PC doctor found using a lot of the PC',
    reversible: false,
  },
  // A setting of Windows that Task Manager and Settings have too (the switch of Startup apps), kept in the user's own key: Guardian rates it high and always asks. It is not put in the
  // register of what can be undone: Windows turns it back on by itself, in the two places that the words of the result name.
  'disable-startup': {
    label: 'Turn off a startup entry',
    gate: 'system.setting',
    audit: 'Turn off a program that starts with Windows, in the startup list of the user',
    reversible: false,
  },
} as const satisfies Record<FixKind, FixSpec>;

/** The processes of one program, each named by its id and the time that it began: an id is used again by Windows for another process. */
export interface ProgramTarget {
  kind: 'programs';
  name: string;
  members: ReadonlyArray<{ readonly pid: number; readonly startedAt: number }>;
  /** The program has more processes than one fix takes up: what is told after says so. */
  more?: true;
}

/**
 * An entry of the user's own startup list (the Run key of the account), as it was measured: what it is called in the words of the doctor (the table's, never what the entry calls
 * itself), the program of the table that it starts, and the private identity that the change is held to. The identity is the literal name of the value (UTF-8, in hex, so that no name can
 * be read as a part of a path or of a command line), the kind of the value, the SHA-256 of the command as it is written (not expanded) and the approval as it was (`none`, or its twelve
 * bytes in hex). It is never shown, said or put in evidence: it is the key to the one entry that was looked at, and the change is refused when that entry is not what it was.
 */
export interface StartupTarget {
  kind: 'startup';
  /** What the user knows the program as: the label of the table ("Spotify"). */
  name: string;
  /** The image name of the program, in lower case and without ".exe" (the table's key): what the rules for apps of Guardian are asked about. */
  program: string;
  source: 'run-user';
  hexName: string;
  valueKind: 'string' | 'expand';
  fingerprint: string;
  prior: string;
}

/** What a fix is done to. A union, so that the kinds that come with later slices are a case that the compiler asks for. */
export type FixTarget = ProgramTarget | StartupTarget;

/** The program that a fix is about, as the rules for apps of Guardian name programs (the image name in lower case): the user's own rules ("never touch this program") hold for every kind of fix. */
export const guardedProgram = (target: FixTarget): string =>
  target.kind === 'programs' ? target.name.toLowerCase() : target.program;

/** The change that a fix is expected to make, and the one that it must not make: what the check afterwards holds it to. */
export interface SymptomPlan {
  metric: MetricKey;
  /** What the metric was when the fix was offered; null when it could not be read then. */
  before: number | null;
  /** How far down it should come if the fix does what it is for, in the unit of the metric. */
  expected: number;
  /** How far it moves by itself between two readings: a change within this is no change. */
  noise: number;
  /** A metric that must not get worse by more than `maxWorsen` for the fix to count as having helped without a price. */
  guard?: { metric: MetricKey; before: number | null; maxWorsen: number };
}

export interface Expectation {
  /** What is measured afterwards; null when nothing that can be measured says whether the fix helped. */
  symptom: SymptomPlan | null;
  /** How long to wait before the PC is measured again. */
  settleMs: number;
}

/** What a rule hands over: an offer, before it has an id. */
export interface ProposalDraft {
  kind: FixKind;
  /** One line: "Close Chrome". */
  title: string;
  /** What will happen, in a few plain lines, the last of them what it may cost. */
  preview: string[];
  target: FixTarget;
  /** The ids of the records that led to the offer. */
  evidence: string[];
  expect: Expectation;
}

export const PROPOSAL_STATUSES = [
  'offered',
  'applying',
  'applied',
  'failed',
  'unknown',
  'voided',
  'expired',
] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/**
 * Why a fix was not carried out. `off`: the doctor is switched off. `unknown`, `expired`, `not-offered` (it was taken up before, or voided), `busy` (another fix
 * is under way): about the offer. `not-allowed`: the last word before the change was no (read-only mode was switched on while the user was asked), or could not be
 * had. `denied`: Windows did not let it. `changed`: the entry that was to be turned off is not what was looked at any more (it is gone, or it says another command), and nothing
 * was done. `stopped`: a stop came before anything was done.
 */
export const APPLY_REFUSALS = [
  'off',
  'unknown',
  'expired',
  'not-offered',
  'busy',
  'not-allowed',
  'denied',
  'changed',
  'stopped',
] as const;
export type ApplyRefusal = (typeof APPLY_REFUSALS)[number];

/** What a person, or a model, is shown of an offer. */
export interface ProposalView {
  id: string;
  kind: FixKind;
  title: string;
  preview: string[];
  evidence: string[];
  status: ProposalStatus;
}

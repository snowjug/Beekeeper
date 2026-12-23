/**
 * Learning a workflow by watching (LE-01, LE-02): with the user's yes, Beekeeper notes which programs they open and how they change the volume, the brightness and dark mode until they stop. It does not
 * record keys, clicks, screens, files or the titles of windows. What it noticed becomes steps that the user checks in a window of Windows before anything is kept.
 */

export const RECORDING_LIMITS = {
  /** A recording ends by itself after this long; what was noticed waits in memory to be reviewed or thrown away. */
  ms: 10 * 60 * 1000,
  /** How many programs are noted. */
  apps: 20,
  /** How often the windows are looked at. */
  lookMs: 2_000,
} as const;

export interface RecordingView {
  /** Watching, or ended and waiting to be reviewed. */
  readonly state: 'recording' | 'ended';
  /** When it began. */
  readonly since: number;
  /** How many programs were opened. */
  readonly apps: number;
}

/** Why a recording did not begin. */
export type WorkflowRecordStartRefusal = 'off' | 'private' | 'busy' | 'declined' | 'unavailable';

export type WorkflowRecordStartAnswer =
  { readonly ok: true } | { readonly ok: false; readonly reason: WorkflowRecordStartRefusal };

/** Why what was recorded was not kept: as for a draft, and `not-recording` when there is none, `nothing` when nothing that a workflow can do was noticed. */
export const WORKFLOW_RECORD_REFUSALS = [
  'off',
  'private',
  'busy',
  'not-recording',
  'nothing',
  'unresolved',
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
export type WorkflowRecordRefusal = (typeof WORKFLOW_RECORD_REFUSALS)[number];

export type WorkflowRecordAnswer =
  | { readonly ok: true; readonly id: string; readonly kept: 'saved' | 'unchanged' }
  | { readonly ok: false; readonly reason: WorkflowRecordRefusal };

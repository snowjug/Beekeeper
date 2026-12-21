/** IPC channel allow-lists of the workflows (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const WORKFLOWS_INVOKE = {
  /** What the workflows hold and where they stand: the summaries and what each parameter asks for, never a step. Only the settings window lists them. */
  'workflows:view': ['settings'],
  /** Runs a workflow, for the values given, when the user confirms it in a native window of the operating system: the page does not confirm anything itself. */
  'workflows:run': ['settings'],
  /** Keeps the task of a card as a workflow, when the user confirms the draft in a native window. The assistant has the button; the draft is never sent to a page. */
  'workflows:saveTask': ['assistant'],
} as const satisfies Record<string, Roles>;

export const WORKFLOWS_EVENTS = {
  /** The workflows changed (one was kept or deleted, the mode changed, a window opened or closed): what the page shows is new. */
  'workflows:changed': ['settings'],
} as const satisfies Record<string, Roles>;

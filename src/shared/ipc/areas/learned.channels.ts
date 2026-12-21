/** IPC channel allow-lists of what Beekeeper learns from how it is used (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const LEARNED_INVOKE = {
  /** What was learned and where it stands. Only the settings window lists it: no other window is given the document. */
  'learned:view': ['settings'],
  /** Forgets part of it, or all of it, once the user confirmed. */
  'learned:forget': ['settings'],
  /** Forgets one app or one folder that is counted. */
  'learned:forgetItem': ['settings'],
  /** What the user decides of a preference that was noticed: use it, say no to it, forget what was decided, or deal with the browser. */
  'learned:prefer': ['settings'],
  /** Tidies what was learned now (ME-13): tasks that ended long ago are folded into the totals of their months, and counters that were not used for a long time are forgotten. */
  'learned:tidy': ['settings'],
  /** For a document that cannot be opened or is damaged: the old files are put aside (never deleted) and it begins again. */
  'learned:startFresh': ['settings'],
} as const satisfies Record<string, Roles>;

export const LEARNED_EVENTS = {
  /** What was learned changed (a task ended and was kept, something was forgotten or tidied, the mode changed): what the page shows is out of date, and it asks again. Nothing is in it. */
  'learned:changed': ['settings'],
} as const satisfies Record<string, Roles>;

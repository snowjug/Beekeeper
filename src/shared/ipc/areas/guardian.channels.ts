/** IPC channel allow-lists of Guardian (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const GUARDIAN_INVOKE = {
  /** The emergency stop: cancels everything that is running on the user's behalf, at once. */
  'guardian:stop': ['assistant', 'settings'],
  /** What the policy would do with a step right now. Nothing is run or recorded. */
  'guardian:preview': ['settings'],
  /** The newest entries of the audit log, and how healthy it is. */
  'guardian:audit': ['settings'],
  /** Re-reads every file of the audit log and checks the chain. */
  'guardian:verifyAudit': ['settings'],
  /** Deletes the audit log and starts a new chain. */
  'guardian:clearAudit': ['settings'],
  /** What the windows show about Guardian: whether a private session is on. */
  'guardian:status': ['assistant', 'settings'],
  /** Starts or ends a private session. */
  'guardian:setPrivate': ['assistant', 'settings'],
  /** What Beekeeper changed for an agent and can put back (GU-18), newest first. */
  'guardian:rollbacks': ['settings'],
  /** Puts one of those changes back. Only the user asks for this: there is no tool of a model for it. */
  'guardian:undo': ['settings'],
} as const satisfies Record<string, Roles>;

export const GUARDIAN_EVENTS = {
  /** Something a window shows about Guardian changed (a private session started or ended). */
  'guardian:state': ['assistant', 'settings'],
  /** An agent needs the user's permission: the card to put in the bar. */
  'guardian:approval': ['assistant'],
  /** The list of what can be put back changed (a change was recorded, put back or forgotten). */
  'guardian:rollbacksChanged': ['settings'],
} as const satisfies Record<string, Roles>;

/** IPC channel allow-lists of the Queen's tasks (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const HIVE_INVOKE = {
  /** Pauses, resumes or cancels the task that runs. */
  'hive:control': ['assistant'],
  /** Adds to the request of the task that runs. */
  'hive:amend': ['assistant'],
  /** Answers the question the Queen asked, or dismisses it. */
  'hive:answer': ['assistant'],
  /** The task that runs and the ones that ended lately, newest first. */
  'hive:tasks': ['assistant'],
} as const satisfies Record<string, Roles>;

export const HIVE_EVENTS = {
  /** A task changed: the whole view of it. */
  'hive:task': ['assistant'],
} as const satisfies Record<string, Roles>;

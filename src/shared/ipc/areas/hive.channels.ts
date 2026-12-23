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
  /** What the Hive does right now and how its tasks went (Settings > Hive): the settings window alone is shown it. */
  'hive:activity': ['settings'],
  /** Forgets the history of the tasks. Answered with the snapshot that follows. */
  'hive:clearActivity': ['settings'],
  /** How many records of how the tasks went are kept, and no more than that: the page of Privacy asks it, for the words of "Clear history", and is not sent the tasks. */
  'hive:kept': ['settings'],
} as const satisfies Record<string, Roles>;

export const HIVE_EVENTS = {
  /** A task changed: the whole view of it. */
  'hive:task': ['assistant'],
  /** What the page of the Hive shows is new: the latest snapshot, at most four times a second. */
  'hive:activityChanged': ['settings'],
} as const satisfies Record<string, Roles>;

/** The events that tell a whole picture of the Hive, which its page asks for when it opens: what was told before the page listened is not kept for it (see `keepsBacklog`). */
export const HIVE_PICTURE_EVENTS = ['hive:activityChanged'] as const satisfies ReadonlyArray<
  keyof typeof HIVE_EVENTS
>;

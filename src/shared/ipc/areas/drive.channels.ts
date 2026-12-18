/** IPC channel allow-lists of the screen engine (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const DRIVE_INVOKE = {
  /** What Settings shows of the screen engine: whether it is downloaded, and how far a download is. */
  'drive:status': ['settings'],
  /** Starts the download of the screen engine, or joins the one that runs. */
  'drive:install': ['settings'],
  /** Stops a download that runs. */
  'drive:cancel': ['settings'],
  /** Deletes the screen engine from this PC. */
  'drive:remove': ['settings'],
} as const satisfies Record<string, Roles>;

export const DRIVE_EVENTS = {
  /** The state of the screen engine changed (a download moved on, ended or failed). */
  'drive:status': ['settings'],
} as const satisfies Record<string, Roles>;

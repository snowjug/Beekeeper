/** IPC channel allow-lists of Guardian (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const GUARDIAN_INVOKE = {
  /** The emergency stop: cancels everything that is running on the user's behalf, at once. */
  'guardian:stop': ['assistant', 'settings'],
} as const satisfies Record<string, Roles>;

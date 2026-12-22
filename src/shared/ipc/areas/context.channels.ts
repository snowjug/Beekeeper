/** IPC channel allow-lists of the kept conversation (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const CONTEXT_INVOKE = {
  /** Whether the last conversation could not be kept (LV-14): Settings > Privacy says so. */
  'context:status': ['settings'],
} as const satisfies Record<string, Roles>;

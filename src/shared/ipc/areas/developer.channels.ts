/** IPC channel allow-lists of the project folder of agents (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const DEVELOPER_INVOKE = {
  /** Settings > AI: shows the folder dialog of Windows and keeps the folder that was chosen as the project folder of agents (AG-07), when it may be one. A page cannot name the folder itself. */
  'developer:chooseFolder': ['settings'],
} as const satisfies Record<string, Roles>;

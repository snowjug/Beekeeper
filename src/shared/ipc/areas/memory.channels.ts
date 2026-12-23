/** IPC channel allow-lists of the memory (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const MEMORY_INVOKE = {
  /** What the memory holds and where it stands. Only the settings window lists it. */
  'memory:view': ['settings'],
  /** Changes the words of one memory, named by its id and the version that was seen. */
  'memory:edit': ['settings'],
  /** Forgets one memory, named by its id and the version that was seen. */
  'memory:forget': ['settings'],
  /** Forgets all of them in one write. */
  'memory:forgetAll': ['settings'],
  /** For a memory that cannot be opened or is damaged: the old files are put aside (never deleted) and it begins again. */
  'memory:startFresh': ['settings'],
} as const satisfies Record<string, Roles>;

export const MEMORY_EVENTS = {
  /** The memory changed (a thing that was said to be remembered, a forget): what the page shows is new. */
  'memory:changed': ['settings'],
} as const satisfies Record<string, Roles>;

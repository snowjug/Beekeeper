/** IPC channel allow-lists of the command palette (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const PALETTE_INVOKE = {
  /** What to list under the field of the bar for what is being typed there. Only the bar asks. */
  'palette:query': ['assistant'],
  /** Opens, or shows in File Explorer, a file that the last answer listed, by its ref. Only the bar asks. */
  'palette:open': ['assistant'],
} as const satisfies Record<string, Roles>;

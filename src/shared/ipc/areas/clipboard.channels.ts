/** IPC channel allow-lists of the clipboard history (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const CLIPBOARD_INVOKE = {
  /** Where the clipboard history stands (on, recording or paused, how many items it holds and whether a file could not be removed): never a word of what was copied. Only the settings window asks. */
  'clipboard:status': ['settings'],
  /** Forgets everything that the history kept, the files too. Only the settings window asks, and with `confirm: true`. */
  'clipboard:clear': ['settings'],
} as const satisfies Record<string, Roles>;

/** IPC channel allow-lists of focus mode (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const FOCUS_INVOKE = {
  /** Whether focus mode is on, when it ends and what it does of the windows: no name of a program and no word of a notice. The bar (its chip) and the settings window ask. */
  'focus:status': ['assistant', 'settings'],
  /** Ends focus mode: it is the person's own button (the chip of the bar, the button of Settings), and it works whatever the switch and read-only mode say. */
  'focus:end': ['assistant', 'settings'],
  /** The programs that have a window on the screen, by name, for the picker of the list of programs. Only the settings window asks. */
  'focus:programs': ['settings'],
} as const satisfies Record<string, Roles>;

export const FOCUS_EVENTS = {
  /** Focus mode began, was extended, changed what it keeps out of the way or ended: what the chip and the page show is new. Carries what `focus:status` answers. */
  'focus:changed': ['assistant', 'settings'],
} as const satisfies Record<string, Roles>;

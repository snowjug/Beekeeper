/** IPC channel allow-lists of the plug-ins of agent tools (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const PLUGINS_INVOKE = {
  /** Settings > AI: the plug-ins in the plug-ins folder and how each of them stands (AG-17). */
  'plugins:list': ['settings'],
  /** Shows the whole of one plug-in in a window of Windows and keeps the approval when the user presses it there. */
  'plugins:approve': ['settings'],
  /** Takes the approval back and stops what of the plug-in is under way. */
  'plugins:revoke': ['settings'],
  /** Opens the plug-ins folder in File Explorer, made when it is not there. */
  'plugins:openFolder': ['settings'],
} as const satisfies Record<string, Roles>;

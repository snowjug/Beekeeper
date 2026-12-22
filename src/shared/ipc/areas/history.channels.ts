/** IPC channel allow-lists of what is done with the saved requests that the bar lists (ME-03, ME-09; zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const HISTORY_INVOKE = {
  /** Takes requests out of the history, and out of what Beekeeper holds of the conversation in memory. Only the list of the bar has requests to delete one by one: Settings has the clear of all of them. */
  'assistant:deleteHistory': ['assistant'],
} as const satisfies Record<string, Roles>;

export const HISTORY_EVENTS = {
  /**
   * The saved requests were changed (cleared or deleted, from the bar or from Settings, or a task that one started is over): what the bar and the dashboard of Settings hold of them is out of date, and they ask
   * for the list again or let go of it. Nothing is in it.
   */
  'assistant:historyChanged': ['assistant', 'settings'],
} as const satisfies Record<string, Roles>;

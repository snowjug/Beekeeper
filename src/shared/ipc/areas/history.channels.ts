/** IPC channel allow-lists of what is done with the saved requests that the bar lists (ME-03, ME-09; zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const HISTORY_INVOKE = {
  /** Takes requests out of the history, and out of what Beekeeper holds of the conversation in memory. Only the list of the bar has requests to delete one by one: Settings has the clear of all of them. */
  'assistant:deleteHistory': ['assistant'],
} as const satisfies Record<string, Roles>;

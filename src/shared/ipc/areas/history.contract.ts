/** IPC schemas and payload types of what is done with the saved requests that the bar lists (ME-03, ME-09). */
import { z } from 'zod';

const out = <T>() => z.custom<T>();

/** The history keeps this many requests, so no more can be named at once. */
export const HISTORY_DELETE_MAX = 200;

/** What a delete came to: how many of the requests were in the history, and whether the file on the disk says so (a write that failed is tried again by Beekeeper, and the page does not say "deleted" until then). */
export interface DeleteHistoryResult {
  removed: number;
  saved: boolean;
}

export const historyInvokeSchemas = {
  'assistant:deleteHistory': {
    input: z
      .object({ ids: z.array(z.string().min(1).max(200)).min(1).max(HISTORY_DELETE_MAX) })
      .strict(),
    output: out<DeleteHistoryResult>(),
  },
};

export const historyEventSchemas = {
  // Nothing is in it: the bar asks `assistant:history` when it is told, so that no word of a request is sent for it.
  'assistant:historyChanged': z.null(),
};

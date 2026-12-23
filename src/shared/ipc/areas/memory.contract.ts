/** IPC schemas and payload types of the memory. */
import { z } from 'zod';
import {
  isNoLongerThan,
  MEMORY_LIMITS,
  MemoryIdSchema,
  MemorySnapshotSchema,
  type MemoryItem,
  type MemoryRemoval,
  type MemoryResult,
  type MemoryView,
} from '../../memory/types';

const out = <T>() => z.custom<T>();

export const memoryInvokeSchemas = {
  'memory:view': { input: z.void(), output: out<MemoryView>() },
  'memory:edit': {
    input: z
      .object({
        id: MemoryIdSchema,
        /** The version that the page saw: a memory that was edited since is not changed by a click on the old one. */
        version: z.number().int().min(1).max(1_000_000),
        /**
         * The new words: one to 300 characters once the blanks at their ends are cut, counted as the memory counts them (a character outside the
         * Basic Multilingual Plane, an emoji for one, is one: the limit is what the user is told and counts), and no more is asked of them here.
         * That they are one line, and what they say, is for the memory to tell (it answers the page with a reason that it can show, and not with
         * a payload that was refused).
         */
        text: z
          .string()
          .trim()
          .min(1)
          .refine((text) => isNoLongerThan(text, MEMORY_LIMITS.textChars)),
      })
      .strict(),
    output: out<MemoryResult<{ item: MemoryItem } & MemoryRemoval>>(),
  },
  'memory:forget': {
    input: z
      .object({
        id: MemoryIdSchema,
        /** The version that the page saw: a memory that was edited since is not forgotten by a click on the old one. */
        version: z.number().int().min(1).max(1_000_000),
      })
      .strict(),
    output: out<MemoryResult<MemoryRemoval>>(),
  },
  'memory:forgetAll': {
    input: z
      .object({
        confirm: z.literal(true),
        /** The snapshot of the list that the user confirmed (`MemoryView.snapshot`): the memory forgets all of it only while it is that list. */
        snapshot: MemorySnapshotSchema,
      })
      .strict(),
    output: out<MemoryResult<MemoryRemoval>>(),
  },
  'memory:startFresh': {
    input: z.object({ confirm: z.literal(true) }).strict(),
    output: out<MemoryResult>(),
  },
};

export const memoryEventSchemas = {
  'memory:changed': out<MemoryView>(),
};

/** IPC schemas and payload types of the memory. */
import { z } from 'zod';
import { MemoryIdSchema, type MemoryResult, type MemoryView } from '../../memory/types';

const out = <T>() => z.custom<T>();

export const memoryInvokeSchemas = {
  'memory:view': { input: z.void(), output: out<MemoryView>() },
  'memory:forget': {
    input: z
      .object({
        id: MemoryIdSchema,
        /** The version that the page saw: a memory that was edited since is not forgotten by a click on the old one. */
        version: z.number().int().min(1).max(1_000_000),
      })
      .strict(),
    output: out<MemoryResult>(),
  },
  'memory:forgetAll': {
    input: z.object({ confirm: z.literal(true) }).strict(),
    output: out<MemoryResult>(),
  },
  'memory:startFresh': {
    input: z.object({ confirm: z.literal(true) }).strict(),
    output: out<MemoryResult>(),
  },
};

export const memoryEventSchemas = {
  'memory:changed': out<MemoryView>(),
};

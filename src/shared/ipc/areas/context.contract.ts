/** IPC schemas of the kept conversation (LV-14). */
import { z } from 'zod';

const out = <T>() => z.custom<T>();

export const contextInvokeSchemas = {
  'context:status': { input: z.void(), output: out<{ unkept: boolean }>() },
} as const;

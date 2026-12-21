/** IPC schemas and payload types of what Beekeeper learns from how it is used. */
import { z } from 'zod';
import type { LearnedResult, LearnedView } from '../../hive/extras/learned';

const out = <T>() => z.custom<T>();

/** What a request to forget names: the outcomes of tasks, or everything that was learned. */
export const LEARNED_PARTS = ['outcomes', 'all'] as const;

export const learnedInvokeSchemas = {
  'learned:view': { input: z.void(), output: out<LearnedView>() },
  'learned:forget': {
    input: z.object({ what: z.enum(LEARNED_PARTS), confirm: z.literal(true) }).strict(),
    output: out<LearnedResult>(),
  },
  'learned:startFresh': {
    input: z.object({ confirm: z.literal(true) }).strict(),
    output: out<LearnedResult>(),
  },
};

export const learnedEventSchemas = {
  'learned:changed': out<LearnedView>(),
};

/** IPC schemas and payload types of what Beekeeper learns from how it is used. */
import { z } from 'zod';
import type { LearnedResult, LearnedView } from '../../hive/extras/learned';
import { APP_KINDS, FOLDER_ROOTS, USAGE_LIMITS } from '../../hive/extras/usage';

const out = <T>() => z.custom<T>();

/** What a request to forget names: the outcomes of tasks, the counters of the apps and the folders, or everything that was learned. */
export const LEARNED_PARTS = ['outcomes', 'usage', 'all'] as const;

/** What a request to forget one thing names: an app by its kind and key, or a folder by its place and the names on its path. */
const ForgottenItemSchema = z.discriminatedUnion('part', [
  z
    .object({
      part: z.literal('app'),
      key: z
        .string()
        .min(1)
        .max(USAGE_LIMITS.name * 4),
      kind: z.enum(APP_KINDS),
    })
    .strict(),
  z
    .object({
      part: z.literal('folder'),
      root: z.enum(FOLDER_ROOTS),
      parts: z
        .array(
          z
            .string()
            .min(1)
            .max(USAGE_LIMITS.part * 4),
        )
        .min(1)
        .max(USAGE_LIMITS.depth),
    })
    .strict(),
]);

export const learnedInvokeSchemas = {
  'learned:view': { input: z.void(), output: out<LearnedView>() },
  'learned:forget': {
    input: z.object({ what: z.enum(LEARNED_PARTS), confirm: z.literal(true) }).strict(),
    output: out<LearnedResult>(),
  },
  'learned:forgetItem': { input: ForgottenItemSchema, output: out<LearnedResult>() },
  'learned:startFresh': {
    input: z.object({ confirm: z.literal(true) }).strict(),
    output: out<LearnedResult>(),
  },
};

export const learnedEventSchemas = {
  'learned:changed': out<LearnedView>(),
};

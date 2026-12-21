/** IPC schemas and payload types of what Beekeeper learns from how it is used. */
import { z } from 'zod';
import type { LearnedResult, LearnedView, TidyResult } from '../../hive/extras/learned';
import { APP_KINDS, FOLDER_ROOTS, USAGE_LIMITS } from '../../hive/extras/usage';

const out = <T>() => z.custom<T>();

/** What a request to forget names: the outcomes of tasks, the counters of the apps and the folders, what the user decided, the log of the tidying, what is kept of the pointing out in the bar, or everything that was learned. */
export const LEARNED_PARTS = ['outcomes', 'usage', 'prefs', 'log', 'suggestions', 'all'] as const;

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

const appName = z
  .string()
  .min(1)
  .max(USAGE_LIMITS.name * 4);
const words = z.string().min(1).max(USAGE_LIMITS.query);
const browser = z.string().min(1).max(30);

/** What the page asks to do with a preference: the app is named by its kind and key, and the words are those that it was picked for. */
const PreferSchema = z.discriminatedUnion('op', [
  z
    .object({ op: z.literal('use'), subject: words, key: appName, kind: z.enum(APP_KINDS) })
    .strict(),
  z
    .object({ op: z.literal('decline'), subject: words, key: appName, kind: z.enum(APP_KINDS) })
    .strict(),
  z
    .object({
      op: z.literal('forget'),
      id: z.string().regex(/^(?:browser|app:[a-z0-9][a-z0-9 +.#-]{0,29})$/),
    })
    .strict(),
  z.object({ op: z.literal('rememberBrowser'), value: browser }).strict(),
  z.object({ op: z.literal('declineBrowser'), value: browser }).strict(),
]);

export const learnedInvokeSchemas = {
  'learned:view': { input: z.void(), output: out<LearnedView>() },
  'learned:forget': {
    input: z.object({ what: z.enum(LEARNED_PARTS), confirm: z.literal(true) }).strict(),
    output: out<LearnedResult>(),
  },
  'learned:forgetItem': { input: ForgottenItemSchema, output: out<LearnedResult>() },
  'learned:prefer': { input: PreferSchema, output: out<LearnedResult>() },
  'learned:tidy': { input: z.void(), output: out<TidyResult>() },
  'learned:startFresh': {
    input: z.object({ confirm: z.literal(true) }).strict(),
    output: out<LearnedResult>(),
  },
};

export const learnedEventSchemas = {
  // Nothing is in it: the page asks `learned:view` when it is told, so that no view (which reads the memory for the browser) is made for a page that did not ask.
  'learned:changed': z.null(),
};

/**
 * What the user may ask for when copies are looked for: one of their folders, the kinds of file (none is every kind) and which file of each set of copies stays. Plain data that is checked
 * once, here, so that the words of the bar and the arguments of a task are the same thing.
 */
import { z } from 'zod';
import { FILE_KIND_NAMES } from './fileKinds';

/**
 * Which file of a set stays: the one that does not look like a copy of another, the oldest of those first (`original`); or the oldest, or the newest, by the day of the last change,
 * whatever their names are.
 */
export const KEEP_POLICIES = ['original', 'oldest', 'newest'] as const;
export type KeepPolicy = (typeof KEEP_POLICIES)[number];

/**
 * Which of the other files of a set are offered for removal: the copies that say so in their names or lie in the folder of the one that stays (`copies`), since files that are alike in other
 * folders are often kept there on purpose; or every one of them (`all`), when that is asked.
 */
export const DUPLICATE_SCOPES = ['copies', 'all'] as const;
export type DuplicateScope = (typeof DUPLICATE_SCOPES)[number];

export const DuplicateRequestSchema = z
  .object({
    /** One of the folders of the user, by the name that it has. */
    folder: z.string().min(1).max(60),
    kinds: z.array(z.enum(FILE_KIND_NAMES)).max(FILE_KIND_NAMES.length),
    keep: z.enum(KEEP_POLICIES),
    scope: z.enum(DUPLICATE_SCOPES),
  })
  .strict();
export type DuplicateRequest = z.infer<typeof DuplicateRequestSchema>;

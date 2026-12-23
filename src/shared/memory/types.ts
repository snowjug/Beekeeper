/**
 * What the memory of Beekeeper holds and what a window may be told of it. Shared by the main process, which keeps it, and the page
 * of the settings that lists it. The memory is the user's own words, kept on this PC in a file that is sealed (see
 * `src/main/memory`), and never anything that a model or a web page wrote.
 */
import { z } from 'zod';

export const MEMORY_KINDS = ['preference', 'fact', 'note'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const MEMORY_LIMITS = {
  /** How many memories there are at most: the next one is refused, and the user is told to forget one. */
  items: 500,
  /** The longest text of one memory, in characters. */
  textChars: 300,
  /** The longest name of a typed memory (a key that the code knows, such as `default_browser`). */
  keyChars: 64,
  /** The longest value of a typed memory. */
  valueChars: 120,
  idChars: 64,
  /** The most that the file may hold once it is opened. */
  fileBytes: 256 * 1024,
} as const;

/** The version of the format of the file; it is in the sealed text, so that a later version can read this one. */
export const MEMORY_FILE_VERSION = 1;

/** A control character of any block (line breaks and tabs among them) and the separators of lines and paragraphs of Unicode. */
const NOT_ONE_LINE = /[\p{Cc}\u2028\u2029]/u;

/**
 * Whether a text may be kept as one memory (or the value of one): at least one character and no more than `max` (as a person counts them: a character
 * outside the Basic Multilingual Plane, an emoji for one, is one though it takes two units of a string), on one line, with nothing at either end and no
 * control character in it. What is hidden or written in a look-alike form is taken out of a text before it gets here (`asShown`); this only holds what
 * must be true of whatever is kept, whatever kept it.
 */
export function isMemoryText(text: string, max: number): boolean {
  return (
    text.length >= 1 &&
    isNoLongerThan(text, max) &&
    text === text.trim() &&
    !NOT_ONE_LINE.test(text)
  );
}

/** A character is a code point, and takes one unit or two: a text of up to `max` units is short enough, and one of more than twice that is not, so that only the rest is counted. */
export function isNoLongerThan(text: string, max: number): boolean {
  if (text.length <= max) return true;
  if (text.length > max * 2) return false;
  return Array.from(text).length <= max;
}

const memoryText = (max: number) =>
  z.string().refine((text) => isMemoryText(text, max), { message: 'Not one line of text' });

export const MemoryIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
/** What the memory held, as a digest of the ids and versions of its memories (`MemoryView.snapshot`): 32 lower case hexadecimal digits. */
export const MemorySnapshotSchema = z.string().regex(/^[0-9a-f]{32}$/);
const memoryKey = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);

export const MemoryItemSchema = z
  .object({
    id: MemoryIdSchema,
    /** Begins at 1 and goes up by one at every edit: a forget names the version that the user saw. */
    version: z.number().int().min(1).max(1_000_000),
    kind: z.enum(MEMORY_KINDS),
    text: memoryText(MEMORY_LIMITS.textChars),
    /** A typed memory has a name that the code knows and a value for it; a memory in words has neither. */
    key: memoryKey.optional(),
    value: memoryText(MEMORY_LIMITS.valueChars).optional(),
    createdAt: z.number().int().min(0),
    updatedAt: z.number().int().min(0),
  })
  .strict()
  .refine((item) => (item.key === undefined) === (item.value === undefined), {
    message: 'A key and its value come together',
  });

export type MemoryItem = z.infer<typeof MemoryItemSchema>;

/** What the sealed file holds once it is opened. */
export const MemoryFileSchema = z
  .object({
    version: z.literal(MEMORY_FILE_VERSION),
    items: z.array(MemoryItemSchema).max(MEMORY_LIMITS.items),
  })
  .strict()
  .refine((file) => new Set(file.items.map((one) => one.id)).size === file.items.length, {
    message: 'Two memories have the same id',
  });

export type MemoryFileContent = z.infer<typeof MemoryFileSchema>;

/**
 * Where the memory stands: no file yet (`absent`), a file that was opened (`ready`), a file whose key cannot be had (`locked`: another
 * profile of Windows, or the key is gone), a file that is not what it should be (`damaged`: it is kept, never replaced), or a file
 * that could not be read for now (`unavailable`: held by another program, or refused).
 */
export const MEMORY_STATES = ['absent', 'ready', 'locked', 'damaged', 'unavailable'] as const;
export type MemoryState = (typeof MEMORY_STATES)[number];

/**
 * Why a request to the memory was not done. `unknown-outcome` is a write that may or may not have been made: look again. `read-only` is a change that
 * the assistant asked for and that read-only mode of Guardian stopped by the time its turn came: the page, which is the user, is never refused so. `cancelled`
 * is a change that the assistant asked for and that the user stopped (Esc, "stop") while it waited for its turn: nothing was changed. `held` is a typed
 * memory (the browser) whose key a memory has already, with the value that was told or another: nothing was kept, and the assistant says which.
 */
export const MEMORY_REFUSALS = [
  'off',
  'private',
  'read-only',
  'cancelled',
  'locked',
  'damaged',
  'unavailable',
  'full',
  'invalid',
  // Words that name a credential or look like one (a password, a PIN, a key, a token): said in words of their own, and never repeated. Only an edit
  // from the page gets it from the memory; what is said to the assistant to remember is read for it before it gets there.
  'secret',
  'not-found',
  'stale',
  'held',
  'write-failed',
  'unknown-outcome',
] as const;
export type MemoryRefusal = (typeof MEMORY_REFUSALS)[number];

export type MemoryResult<Done extends object = object> =
  ({ ok: true } & Done) | { ok: false; reason: MemoryRefusal };

/**
 * What a change that takes something out of the memory (a forget, forgetting all, an edit) says besides that it was made: an older copy of the file, a
 * temporary file of a write that was cut off, could not be removed from the disk yet (a program has it open). It holds an older memory, sealed with the
 * key that is still in place, so what was forgotten or changed may be in it. It is tried again at every change and at the next start; the change is not
 * refused for it, and it is said only when it stands.
 */
export interface MemoryRemoval {
  leftover?: true;
}

/** What the page of the settings is shown of the memory. `items` is empty unless the memory is `ready`. */
export interface MemoryView {
  state: MemoryState;
  /** The switch of Settings > Memory: off, the assistant neither reads nor writes the memory. */
  enabled: boolean;
  /** A private session is on: nothing is written, and nothing is forgotten either. */
  private: boolean;
  /**
   * What the memory holds, as a digest of the ids and versions of its memories, and no word of them. A request to forget all of it names the
   * snapshot of the list that the user confirmed, and is refused when the memory is not that list any more (something was kept, or forgotten,
   * after the list was shown): what the user never saw is not forgotten for them.
   */
  snapshot: string;
  items: MemoryItem[];
}

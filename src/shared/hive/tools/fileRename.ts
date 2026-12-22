/**
 * What the user may ask for when many files are renamed at once: a closed set of steps, put one after the other on the name of a file without its extension, and which files they are put
 * on. Plain data that is checked once, here, so that the words of the bar and the arguments of a task are the same thing, and that the plan that is shown to the user and kept holds
 * nothing else. A step is never a pattern or a program: the text in it is only ever put into a name, and the engine that renames checks every name that comes of it again.
 */
import { z } from 'zod';
import { FILE_KIND_NAMES } from './fileKinds';
import { nameProblem } from './fileNames';

export const MAX_RENAME_STEPS = 8;
/** The most characters of a word that a step puts into a name, or looks for in one. */
export const MAX_STEP_TEXT_CHARS = 60;
export const MAX_NUMBER_DIGITS = 6;
export const MAX_START_NUMBER = 999_999;
export const MAX_SELECTION_WORDS = 3;
export const MAX_SELECTION_EXTENSIONS = 8;
export const MAX_SELECTION_WORD_CHARS = 40;

/** What nobody can see in a name: such a character is never put in one, and never asked for. */
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/u;

/** Whether a word can be a part of a name of a file: nothing that cannot be seen, and nothing that a disk does not take (a slash, a colon, a star). */
function legalPiece(text: string): boolean {
  return !HIDDEN.test(text) && nameProblem(`a${text}a`) === null;
}

const seen = (text: string): boolean => !HIDDEN.test(text);

/** Some text that goes into a name. */
const piece = (min: number) =>
  z
    .string()
    .min(min)
    .max(MAX_STEP_TEXT_CHARS)
    .refine(legalPiece, { message: 'not a part of a name of a file' });

export const CASE_WAYS = ['lower', 'upper', 'title'] as const;
export type CaseWay = (typeof CASE_WAYS)[number];

/** What a run of spaces becomes. */
export const SPACE_WAYS = ['underscore', 'hyphen', 'none'] as const;
export type SpaceWay = (typeof SPACE_WAYS)[number];

export const NUMBER_ORDERS = ['name', 'date'] as const;
export type NumberOrder = (typeof NUMBER_ORDERS)[number];

export const RenameStepSchema = z.discriminatedUnion('op', [
  /** Every place where `find` is, whatever its case, is `with` (which may be nothing). */
  z
    .object({
      op: z.literal('replace'),
      find: z.string().min(1).max(MAX_STEP_TEXT_CHARS).refine(seen, { message: 'not visible' }),
      with: piece(0),
    })
    .strict(),
  z.object({ op: z.literal('prefix'), text: piece(1) }).strict(),
  /** Put before the extension, which stays where it is. */
  z.object({ op: z.literal('suffix'), text: piece(1) }).strict(),
  /**
   * Each file gets a number: `name` and the number when there is a name (the name of the file is gone), else the name of the file and the number. The files are numbered in the order of their
   * names, or of their dates (the oldest first), from `start`, with at least `digits` digits.
   */
  z
    .object({
      op: z.literal('number'),
      start: z.number().int().min(0).max(MAX_START_NUMBER),
      digits: z.number().int().min(1).max(MAX_NUMBER_DIGITS),
      name: piece(1).nullable(),
      order: z.enum(NUMBER_ORDERS),
    })
    .strict(),
  /** `lower` and `upper` are for the extension as well; `title` is for the name only. */
  z.object({ op: z.literal('case'), to: z.enum(CASE_WAYS) }).strict(),
  z.object({ op: z.literal('spaces'), to: z.enum(SPACE_WAYS) }).strict(),
  /** The day that the file was last changed, as 2026-11-10, at the start of the name or at its end. */
  z.object({ op: z.literal('date'), at: z.enum(['start', 'end']) }).strict(),
]);
export type RenameStep = z.infer<typeof RenameStepSchema>;

/**
 * Which files of the folder are renamed. A file that is of one of the `kinds`, or that ends with one of the `extensions` (no dot, lower case), and that has one of the `words` in its name, is.
 * Nothing said of kinds and extensions is every file; nothing said of words is no word to look for.
 */
export const RenameSelectionSchema = z
  .object({
    kinds: z.array(z.enum(FILE_KIND_NAMES)).max(FILE_KIND_NAMES.length),
    extensions: z.array(z.string().regex(/^[a-z0-9]{1,10}$/)).max(MAX_SELECTION_EXTENSIONS),
    words: z
      .array(
        z.string().min(1).max(MAX_SELECTION_WORD_CHARS).refine(seen, { message: 'not visible' }),
      )
      .max(MAX_SELECTION_WORDS),
  })
  .strict();
export type RenameSelection = z.infer<typeof RenameSelectionSchema>;

export const RenameRequestSchema = z
  .object({
    /** One of the folders of the user, by the name that it has. */
    folder: z.string().min(1).max(60),
    selection: RenameSelectionSchema,
    steps: z
      .array(RenameStepSchema)
      .min(1)
      .max(MAX_RENAME_STEPS)
      .refine((steps) => steps.filter((step) => step.op === 'number').length <= 1, {
        message: 'one numbering at most',
      }),
  })
  .strict();
export type RenameRequest = z.infer<typeof RenameRequestSchema>;

/** Every file of the folder. */
export const EVERY_FILE: RenameSelection = { kinds: [], extensions: [], words: [] };

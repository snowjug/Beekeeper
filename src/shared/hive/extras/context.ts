/**
 * What is kept of the last conversation across a restart (LV-14): for each turn the id of its request in the History, when it
 * was made, the command that answered it and, for the weather, what it was asked about. No words of a request are kept
 * here: they are read from the History at the restore, so what is deleted there cannot come back.
 */
import { z } from 'zod';

export const CONTEXT_FILE_VERSION = 1;
export const CONTEXT_LIMITS = {
  turns: 5,
  idChars: 100,
  placeChars: 200,
  fileBytes: 8_000,
  /** Marks of erases that a document names (more than this many left in place, and it is erased at the next start). */
  marks: 16,
} as const;
/** How long after its request a restored turn is used. */
export const CONTEXT_KEEP_MS = 30 * 60 * 1000;

/** What the weather was asked, so that "and tomorrow?" asks the same of the same place. All of it, or none. */
export const WeatherCueSchema = z
  .object({
    question: z.enum(['general', 'rain', 'temperature']),
    place: z
      .string()
      .min(1)
      .max(CONTEXT_LIMITS.placeChars)
      .regex(/^[^\p{Cc}]*$/u)
      .optional(),
    focusDay: z.number().int().min(0).max(6),
    /** The calendar day that was asked about, which a follow-up keeps also after midnight. */
    focusDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict();

export const KeptTurnSchema = z
  .object({
    id: z.string().min(1).max(CONTEXT_LIMITS.idChars),
    at: z.number().int().min(0),
    commandId: z.string().min(1).max(64).nullable(),
    weather: WeatherCueSchema.optional(),
    /** Its words are given to no model after a restart either (what said so, a timer's name, is not kept). A timer's words are given only when this says `false`. */
    local: z.boolean().optional(),
  })
  .strict();

export const ContextFileSchema = z
  .object({
    version: z.literal(CONTEXT_FILE_VERSION),
    turns: z.array(KeptTurnSchema).max(CONTEXT_LIMITS.turns),
    /** The tokens of the marks of erases that were there when this was written: none of those erases is of this document. */
    after: z.array(z.string().max(64)).max(CONTEXT_LIMITS.marks).optional(),
  })
  .strict();

export type WeatherCue = z.infer<typeof WeatherCueSchema>;
export type KeptTurn = z.infer<typeof KeptTurnSchema>;
export type ContextFile = z.infer<typeof ContextFileSchema>;

export function emptyContext(): ContextFile {
  return { version: CONTEXT_FILE_VERSION, turns: [] };
}

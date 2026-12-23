/**
 * What the smart clipboard history keeps (TO-04): the limits, the shape of one item and of the file that holds them, and the label that says what a copied text looks like.
 * Pure: nothing here reads the clipboard, the disk or the clock.
 */
import { z } from 'zod';
import { singleLine } from '../../../guardian/text';

export const CLIPBOARD_LIMITS = {
  /** The longest text that is kept. A longer one is not kept at all: a part of it would be kept as if it were what was copied. */
  itemChars: 20_000,
  /** How many items are kept, pinned ones included. */
  items: 50,
  /** How many of them may be pinned. */
  pinned: 5,
  /** How long an item that is not pinned is kept, from the last time that it was copied. */
  ttlMs: 24 * 60 * 60 * 1000,
  /** How long a pinned item is kept. A pin is not for ever either: what is kept of the clipboard is kept for a short time. */
  pinnedTtlMs: 7 * 24 * 60 * 60 * 1000,
  /** How much of a text is shown in a list. */
  previewChars: 80,
} as const;

export const CLIPBOARD_KINDS = ['url', 'email', 'path', 'number', 'code', 'text'] as const;
export type ClipboardKind = (typeof CLIPBOARD_KINDS)[number];

export const ClipboardItemSchema = z
  .object({
    /** Names the item for as long as it is kept: the commands and the buttons act on it by this and never by a place in a list that has moved. */
    id: z.string().min(1).max(64),
    text: z.string().min(1).max(CLIPBOARD_LIMITS.itemChars),
    /** When it was last copied, in milliseconds since 1970. */
    at: z.number().int().min(0),
    /** The program that put it on the clipboard, as Windows names a program (lower case, no ".exe"), or none that could be told. */
    app: z.string().min(1).max(80).nullable(),
    pinned: z.boolean(),
    kind: z.enum(CLIPBOARD_KINDS),
  })
  .strict();

export type ClipboardItem = z.infer<typeof ClipboardItemSchema>;

export const CLIPBOARD_FILE_VERSION = 1;

/** The file that holds the items when the user asked for them to be kept over a restart (sealed, see the store). */
export const ClipboardFileSchema = z
  .object({
    version: z.literal(CLIPBOARD_FILE_VERSION),
    items: z.array(ClipboardItemSchema).max(CLIPBOARD_LIMITS.items),
  })
  .strict();

export type ClipboardFile = z.infer<typeof ClipboardFileSchema>;

const URL_LIKE = /^(?:https?:\/\/|www\.)\S+$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/])[^\r\n]+$/;
const NUMBER = /^[-+]?[$\u20ac\u00a3\u00a5\u20b9]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;
const KEYWORD_LINE =
  /^\s*(?:const|let|var|function|class|import|export|def|public|private|protected|static|return|if|else|for|while|switch|try|catch)\b/;

/**
 * What a copied text looks like, as a label for the list and for a search ("a link", "an address"). It decides nothing: no rule of Beekeeper goes by it. A text is code when it
 * has at least two of the marks of code (a line that begins with a keyword, a line that ends in `;`, `{` or `}`, braces in a pair, an assignment, a call, an arrow, lines that
 * are indented), so that a sentence with a semicolon or a bracket in it is still a sentence.
 */
export function detectKind(text: string): ClipboardKind {
  const trimmed = text.trim();
  if (trimmed === '') return 'text';
  if (URL_LIKE.test(trimmed)) return 'url';
  if (EMAIL.test(trimmed)) return 'email';
  if (WINDOWS_PATH.test(trimmed)) return 'path';
  if (NUMBER.test(trimmed)) return 'number';
  return marksOfCode(trimmed) >= 2 ? 'code' : 'text';
}

function marksOfCode(text: string): number {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  let marks = 0;
  if (lines.some((line) => KEYWORD_LINE.test(line))) marks += 1;
  if (lines.some((line) => /[;{}]\s*$/.test(line))) marks += 1;
  if (/\{[^]*\}/.test(text)) marks += 1;
  if (/\w\s*=\s*\S/.test(text)) marks += 1;
  if (/\w\(/.test(text)) marks += 1;
  if (/=>/.test(text)) marks += 1;
  if (lines.filter((line) => /^(?: {2,}|\t)\S/.test(line)).length >= 2) marks += 1;
  return marks;
}

/** A text as it is shown in a list: on one line, with what cannot be seen taken out, and cut. */
export function previewOf(text: string, max: number = CLIPBOARD_LIMITS.previewChars): string {
  return singleLine(text, max);
}

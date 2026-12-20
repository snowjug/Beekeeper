/**
 * Text hygiene for anything Guardian shows or stores that a model or a web page could have shaped:
 * invisible and direction-changing characters are removed (they hide instructions and spoof labels)
 * and the text is cut to a fixed length on one line.
 */

// What a reader does not see, as Unicode defines it and not as a list of known tricks: the characters to be ignored
// when text is drawn (zero-width and direction controls, variation selectors, the Hangul and Khmer fillers, tags),
// the format characters (which also hold the interlinear marks) and the control characters.
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/gu;
const INVISIBLE = /^[\p{Default_Ignorable_Code_Point}\p{Cf}]$/u;
const WHITESPACE = new Set(['\n', '\r', '\t']);

/** Characters that render as nothing or that reorder the text around them. */
export function isInvisibleCodePoint(codePoint: number): boolean {
  return (
    Number.isInteger(codePoint) &&
    codePoint >= 0 &&
    codePoint <= 0x10ffff &&
    INVISIBLE.test(String.fromCodePoint(codePoint))
  );
}

/** A control character of the first block (below the space), the delete character or one of the second block. */
export function isControlCodePoint(codePoint: number): boolean {
  return codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f);
}

/** How many invisible or control characters (other than ordinary whitespace) the text contains. */
export function countHidden(text: string): number {
  let count = 0;
  for (const match of text.matchAll(HIDDEN)) {
    if (!WHITESPACE.has(match[0])) count += 1;
  }
  return count;
}

/** Removes invisible and control characters, keeping line breaks and tabs as they are. */
export function stripHidden(text: string): string {
  return text.replace(HIDDEN, (char) => (WHITESPACE.has(char) ? char : ''));
}

/**
 * The text as a person reads it, for showing it: hidden characters gone and look-alike forms (full-width letters,
 * ligatures) written plainly. The letters of Turkish and of other alphabets are kept as they are written, so a text in
 * Turkish is shown as it is. What is matched against a word list is matched on `asRead`, not on this.
 */
export function asShown(text: string): string {
  return stripHidden(text).normalize('NFKC');
}

/** The dotted capital I and the dotless i of Turkish, which a person reads as I and i in a word such as "PIN" or "key". */
const TURKISH_I = /[\u0130\u0131]/g;

/**
 * The text as it is matched: what `asShown` gives, and the dotted capital I and the dotless i of Turkish written as I and
 * i. What is matched against a word list (a button that pastes or sends, a window that asks for a password, a secret, the
 * name of a credential) is matched on this, so that a word cannot be made to slip past by a character that is not seen, or
 * by one that looks like a letter of it. Look-alike letters of other alphabets (a Cyrillic "a") are not made plain by it.
 * A text that is shown is not read through this: it would turn a Turkish "kapı" into "kapi".
 */
export function asRead(text: string): string {
  return asShown(text).replace(TURKISH_I, (letter) => (letter === '\u0130' ? 'I' : 'i'));
}

/** One short line: hidden characters gone, whitespace collapsed, cut to `max` with an ellipsis. */
export function singleLine(text: string, max: number): string {
  return singleLineCut(text, max).text;
}

/**
 * One short line like `singleLine`, but a text that is longer than `max` keeps its end as well as its beginning, with an
 * ellipsis between them: the end of a text can say as much as the start, and a cut that leaves only the start hides it.
 */
export function singleLineEnds(text: string, max: number): string {
  const flat = stripHidden(text).replace(/\s+/g, ' ').trim();
  const characters = Array.from(flat);
  if (characters.length <= max) return flat;
  const room = Math.max(0, max - 1);
  // What a text begins with says where the rest of it belongs: the beginning gets the larger share.
  const head = Math.ceil(room * 0.6);
  const tail = room - head;
  return `${characters.slice(0, head).join('').trimEnd()}\u2026${characters
    .slice(characters.length - tail)
    .join('')
    .trimStart()}`;
}

/** The same as `singleLine`, and whether anything of the text was left off: what was cut cannot be read any more. */
export function singleLineCut(text: string, max: number): { text: string; cut: boolean } {
  const flat = stripHidden(text).replace(/\s+/g, ' ').trim();
  const characters = Array.from(flat);
  if (characters.length <= max) return { text: flat, cut: false };
  return {
    text: `${characters
      .slice(0, Math.max(0, max - 1))
      .join('')
      .trimEnd()}\u2026`,
    cut: true,
  };
}

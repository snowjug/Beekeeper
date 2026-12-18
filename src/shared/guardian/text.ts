/**
 * Text hygiene for anything Guardian shows or stores that a model or a web page could have shaped:
 * invisible and direction-changing characters are removed (they hide instructions and spoof labels)
 * and the text is cut to a fixed length on one line.
 */

/** Characters that render as nothing or that reorder the text around them. */
export function isInvisibleCodePoint(codePoint: number): boolean {
  return (
    codePoint === 0x00ad ||
    codePoint === 0x034f ||
    codePoint === 0x061c ||
    codePoint === 0x180e ||
    (codePoint >= 0x200b && codePoint <= 0x200f) ||
    (codePoint >= 0x202a && codePoint <= 0x202e) ||
    (codePoint >= 0x2060 && codePoint <= 0x206f) ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
    codePoint === 0xfeff ||
    (codePoint >= 0xfff9 && codePoint <= 0xfffb) ||
    (codePoint >= 0xe0000 && codePoint <= 0xe007f) ||
    (codePoint >= 0xe0100 && codePoint <= 0xe01ef)
  );
}

/** A control character of the first block (below the space), the delete character or one of the second block. */
export function isControlCodePoint(codePoint: number): boolean {
  return codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f);
}

/** How many invisible or control characters (other than ordinary whitespace) the text contains. */
export function countHidden(text: string): number {
  let count = 0;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (char === '\n' || char === '\r' || char === '\t') continue;
    if (isControlCodePoint(codePoint) || isInvisibleCodePoint(codePoint)) count += 1;
  }
  return count;
}

/** Removes invisible and control characters, keeping line breaks and tabs as they are. */
export function stripHidden(text: string): string {
  let result = '';
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (char === '\n' || char === '\r' || char === '\t') {
      result += char;
    } else if (!isControlCodePoint(codePoint) && !isInvisibleCodePoint(codePoint)) {
      result += char;
    }
  }
  return result;
}

/**
 * The text as a person reads it: hidden characters gone and look-alike forms (full-width letters, ligatures) written
 * plainly. What is matched against a word list (a button that pastes or sends, a window that asks for a password, a
 * secret) is matched on this, so that a word cannot be made to slip past by a character that is not seen. Look-alike
 * letters of other alphabets are not made plain by it.
 */
export function asRead(text: string): string {
  return stripHidden(text).normalize('NFKC');
}

/** One short line: hidden characters gone, whitespace collapsed, cut to `max` with an ellipsis. */
export function singleLine(text: string, max: number): string {
  const flat = stripHidden(text).replace(/\s+/g, ' ').trim();
  const characters = Array.from(flat);
  if (characters.length <= max) return flat;
  return `${characters
    .slice(0, Math.max(0, max - 1))
    .join('')
    .trimEnd()}\u2026`;
}

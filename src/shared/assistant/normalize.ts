// ---------------------------------------------------------------------------
// Normalisation: what the command engine reads of what was typed or said. It is here, and not with the commands, because the bar reads
// the same way what it hears (see stopWords.ts): a stop is a stop for both, and not one for the commands and another for the bar.
// ---------------------------------------------------------------------------

/** User text after normalisation (see `normalizeInput`). */
export interface NormalizedInput {
  /** Original text exactly as received. */
  raw: string;
  /**
   * Lower-cased, wake phrase / politeness fillers removed, whitespace collapsed,
   * trailing punctuation removed. Keeps %, :, ., ', + - * / ^ ( ) inside the text.
   */
  text: string;
  /** `text` split on whitespace. */
  tokens: string[];
}

const WAKE_PREFIX = /^(?:(?:hey|ok|okay|hi|hello|yo)[\s,]+)?bee[\s-]?keepers?\b[\s,:.!-]*/;
const LEADING_FILLERS: readonly RegExp[] = [
  /^(?:please|pls|kindly|just|um+|uh+|hmm+|er+|so|well|okay|ok|and)\b[\s,]*/,
  /^(?:can|could|would|will) you(?: please)?\b[\s,]*/,
  /^i(?:'d| would| will| want| need|'ll)(?: like)?(?: you)? to\b[\s,]*/,
  /^i want\b(?= (?:the|a|an|you)\b)[\s,]*/,
  /^(?:go ahead and|try to|let's|let us)\b[\s,]*/,
];
/** "said volume to thirty", "said an alarm for seven": only a thing that is set may follow, so no other sentence is changed. */
const HEARD_SAID =
  /^said (?=(?:(?:a|an|the|my) )?(?:volume|brightness|sound|timer|alarm|reminder)\b)/;
const TRAILING_FILLERS = /[\s,]*\b(?:please|pls|for me|thanks|thank you|right now)$/;
/** Punctuation at the end, but not the colon of a drive named there ("in d:", "on my d:", "drive d:"): without it, it is no drive. */
const TRAILING_MARKS =
  /(?:[\s?!.,;]|(?<!\b(?:in|on|from|under|of|through|across|inside|within|drive)(?: (?:my|the|your))? [a-z]):)+$/;

/** Lower-cases and strips wake phrases, politeness fillers and trailing punctuation. */
export function normalizeInput(raw: string): NormalizedInput {
  let text = raw
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201b]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .toLowerCase()
    // The offline recognizer has no "youtube", and writes the two words.
    .replace(/\byou tube\b/g, 'youtube')
    .replace(/\s+/g, ' ')
    .trim();

  text = text.replace(WAKE_PREFIX, '');
  for (let pass = 0; pass < 4; pass += 1) {
    const before = text;
    for (const filler of LEADING_FILLERS) text = text.replace(filler, '');
    if (text === before) break;
  }
  // The offline recognizer may write "said" for the "set" that begins a request.
  text = text.replace(HEARD_SAID, 'set ');
  for (let pass = 0; pass < 3; pass += 1) {
    const before = text;
    text = text.replace(TRAILING_FILLERS, '').replace(TRAILING_MARKS, '');
    if (text === before) break;
  }
  text = text.replace(/\s+/g, ' ').trim();

  return { raw, text, tokens: text.length === 0 ? [] : text.split(' ') };
}

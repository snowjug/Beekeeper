/**
 * Text preparation for speech output: strips markup the voice must not read aloud, splits text into
 * sentences and into runs of one language (the natural voice speaks one language per call), and
 * detects the language of recognised text. Pure functions, shared by the main process and the UI.
 */

export type SpeechLang = 'en' | 'hi';

const DEVANAGARI_LETTER = /[\u0900-\u0963\u0966-\u097F]/;
const LATIN_LETTER = /[A-Za-z\u00C0-\u024F]/;
const SENTENCE_END = /([.!?\u0964\u0965\u2026]+["')\]\u201D]*)(\s+|$)/;

export function isDevanagari(char: string): boolean {
  return DEVANAGARI_LETTER.test(char);
}

export function hasDevanagari(text: string): boolean {
  return DEVANAGARI_LETTER.test(text);
}

/** 'hi' when Devanagari words are at least as many as Latin words (and any exist), else 'en'. */
export function detectLanguage(text: string): SpeechLang {
  let devanagari = 0;
  let latin = 0;
  for (const word of text.split(/\s+/)) {
    if (DEVANAGARI_LETTER.test(word)) devanagari += 1;
    else if (LATIN_LETTER.test(word)) latin += 1;
  }
  return devanagari > 0 && devanagari >= latin ? 'hi' : 'en';
}

const EMOJI =
  /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{E0020}-\u{E007F}]|\u{FE0F}|\u{200D}|\u{20E3}/gu;

const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const INDENTED = /^(?: {4}|\t)/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
/** What a quotation puts before a line of its content: up to three spaces, its mark, and the space that goes with the mark. */
const QUOTE_MARK = /^ {0,3}> ?/;
/** What a list item puts before its content on the line that begins it: its marker, and the spaces up to the content. */
const ITEM_MARK = /^( {0,3}(?:[-*+]|\d{1,9}[.)]))( +|$)/;
const MAX_NESTING = 8;

/** A container of blocks: a quotation (`>`), or a list item with the width of what comes before its content. */
type Container = '>' | number;

/** The quotations and the list items that a line begins, one in another, and what is left of the line after their marks. */
function openedContainers(line: string): { containers: Container[]; rest: string } {
  const containers: Container[] = [];
  let rest = line;
  while (containers.length < MAX_NESTING) {
    const quote = QUOTE_MARK.exec(rest);
    if (quote !== null) {
      containers.push('>');
      rest = rest.slice(quote[0].length);
      continue;
    }
    const item = ITEM_MARK.exec(rest);
    if (item === null) break;
    // Up to four spaces go with the marker; with more, or with none, the content is what comes after one of them.
    const spaces = item[2]?.length ?? 0;
    const width = (item[1]?.length ?? 0) + (spaces >= 1 && spaces <= 4 ? spaces : 1);
    containers.push(width);
    rest = rest.slice(width);
  }
  return { containers, rest };
}

/** The line without the marks of the quotations that it is in. */
function unquoted(line: string): string {
  let rest = line;
  for (let depth = 0; depth < MAX_NESTING; depth += 1) {
    const quote = QUOTE_MARK.exec(rest);
    if (quote === null) break;
    rest = rest.slice(quote[0].length);
  }
  return rest;
}

/**
 * A line of the content of the containers that a fence is in, without their marks; null when the line is not in one of them
 * (a quotation goes on with a mark on each line, a list item with the indentation of its content, and a blank line ends a quotation
 * and not a list item): the fence is over then.
 */
function withinContainers(containers: readonly Container[], line: string): string | null {
  let rest = line;
  for (const container of containers) {
    if (container === '>') {
      const quote = QUOTE_MARK.exec(rest);
      if (quote === null) return null;
      rest = rest.slice(quote[0].length);
    } else if (rest.trim() === '') {
      rest = '';
    } else if (rest.length - rest.trimStart().length < container) {
      return null;
    } else {
      rest = rest.slice(container);
    }
  }
  return rest;
}

/**
 * Leaves out the blocks of code of a Markdown text, as Markdown has them: a fence of backticks or of tildes (ended by a fence of the
 * same kind that is at least as long and has nothing but blanks after it, or by the end of the text: an answer that was cut off in the
 * middle of its code is still code), and a block that is indented by four spaces or a tab, which only begins after a blank line, and
 * not in a list. A fence that begins in a quotation or in a list item, after their marks, is code too, and ends with the container
 * as well: with the line that is not in it any more.
 */
function withoutCodeBlocks(text: string): string {
  const out: string[] = [];
  let fence: { marker: string; length: number; containers: Container[] } | null = null;
  let indented = false;
  let afterBlank = true;
  let inList = false;
  /** How far the content of the list item that is open is indented (0 in no list): a line indented that far goes on with it. */
  let itemWidth = 0;
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (fence !== null) {
      const inside = withinContainers(fence.containers, line);
      if (inside !== null) {
        const closing = CODE_FENCE.exec(inside);
        const run = closing?.[1] ?? '';
        // A line that has a label or an info string after the fence is a line of the code, not the end of it.
        if (
          run.startsWith(fence.marker) &&
          run.length >= fence.length &&
          (closing?.[2] ?? '').trim() === ''
        ) {
          fence = null;
          afterBlank = true;
        }
        continue;
      }
      fence = null;
      afterBlank = true;
    }
    let { containers, rest } = openedContainers(line);
    const marked = containers.reduce<number>((sum, one) => sum + (one === '>' ? 0 : one), 0);
    if (marked > 0) {
      itemWidth = marked;
    } else if (itemWidth > 0 && rest.length - rest.trimStart().length >= itemWidth) {
      // A line that goes on with a list item: what is in it is read from where the content of the item begins.
      containers = [...containers, itemWidth];
      rest = rest.slice(itemWidth);
    }
    const opening = CODE_FENCE.exec(rest);
    const run = opening?.[1] ?? '';
    // A line that opens and closes three backticks is a span of code, not a fence: the fence of backticks has none after it.
    if (run !== '' && !(run.startsWith('`') && (opening?.[2] ?? '').includes('`'))) {
      fence = { marker: run.slice(0, 1), length: run.length, containers };
      indented = false;
      // A fence that is only quoted does not end a list item when it is indented into its content.
      inList =
        containers.some((container) => container !== '>') ||
        (inList && /^\s/.test(line) && line.length - line.trimStart().length >= itemWidth);
      if (!inList) itemWidth = 0;
      continue;
    }
    if (line.trim() === '') {
      out.push(line);
      afterBlank = true;
      continue;
    }
    if (INDENTED.test(line) && (indented || (afterBlank && !inList))) {
      indented = true;
      afterBlank = false;
      continue;
    }
    indented = false;
    afterBlank = false;
    if (LIST_ITEM.test(line)) inList = true;
    else if (!/^\s/.test(line)) inList = false;
    // The item ends at a line of words that is not indented into it, under the marks of its quotation if it is quoted.
    const body = unquoted(line);
    if (marked === 0 && body.trim() !== '' && !/^\s/.test(body)) itemWidth = 0;
    out.push(line);
  }
  return out.join('\n');
}

/** Removes markdown, URLs, emoji and symbols so the voice reads natural prose. */
export function cleanForSpeech(text: string, lang: SpeechLang = detectLanguage(text)): string {
  const percent = lang === 'hi' ? ' \u092A\u094D\u0930\u0924\u093F\u0936\u0924' : ' percent';
  const degrees = lang === 'hi' ? ' \u0921\u093F\u0917\u094D\u0930\u0940' : ' degrees';
  let out = withoutCodeBlocks(text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1')
    .replace(/https?:\/\/\S+/gi, ' link ')
    .replace(/<[^>\s][^>]*>/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/(\*\*|__|\*|_|~~)/g, '')
    .replace(/\|/g, ', ')
    .replace(EMOJI, '')
    .replace(/(\d)\s*\u00B0\s*C\b/g, `$1${degrees} Celsius`)
    .replace(/(\d)\s*\u00B0\s*F\b/g, `$1${degrees} Fahrenheit`)
    .replace(/\u00B0/g, degrees)
    .replace(/(\d)\s*%/g, `$1${percent}`)
    .replace(/\s*&\s*/g, lang === 'hi' ? ' \u0914\u0930 ' : ' and ')
    .replace(/\s*\u2192\s*/g, ', ')
    .replace(/[\u2022\u00B7]/g, ', ')
    .replace(/([.!?\u0964\u2026:;])[ \t]*[\r\n]+/g, '$1 ')
    .replace(/[\r\n]+/g, '. ')
    .replace(/\s+/g, ' ')
    .trim();
  out = out.replace(/([.!?\u0964]),\s*/g, '$1 ').replace(/\.{2,}/g, '.');
  return out;
}

/** What is said of one answer at the most (about a minute of speech): the rest of a longer one stays on the screen, to be read. */
export const SPOKEN_ANSWER_MAX_CHARS = 900;

/**
 * What of an answer in Markdown is said aloud: its prose, without the marks that are for the eye, and when it is longer than
 * `maxChars` its first whole sentences. Nothing for an answer that has no words (only code).
 */
export function spokenAnswer(markdown: string, maxChars: number = SPOKEN_ANSWER_MAX_CHARS): string {
  const clean = cleanForSpeech(markdown);
  if (clean.length <= maxChars) return clean;
  let said = '';
  // The sentences of the text, as they are and not as a voice is given them to synthesize (wrapped, and the short ones joined): what
  // is said ends where a sentence ends.
  for (const sentence of splitSentences(clean, clean.length, 0)) {
    const next = said === '' ? sentence : `${said} ${sentence}`;
    if (next.length > maxChars) break;
    said = next;
  }
  if (said !== '') return said;
  // Even the first sentence is longer than the limit: it is cut at a word.
  const head = clean.slice(0, maxChars);
  const space = head.lastIndexOf(' ');
  return (space > 0 ? head.slice(0, space) : head).trim();
}

/**
 * Splits prose into sentences no longer than `maxLength` characters. Short fragments are merged
 * into the next sentence so the voice never speaks a single word on its own.
 */
export function splitSentences(text: string, maxLength = 240, minLength = 14): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > 0) {
    const match = SENTENCE_END.exec(rest);
    if (!match) {
      parts.push(rest);
      break;
    }
    const end = match.index + match[1]!.length;
    parts.push(rest.slice(0, end).trim());
    rest = rest.slice(match.index + match[0].length).trim();
  }

  const wrapped: string[] = [];
  for (const part of parts) {
    let piece = part;
    while (piece.length > maxLength) {
      const window = piece.slice(0, maxLength);
      const cut = Math.max(
        window.lastIndexOf(', '),
        window.lastIndexOf('; '),
        window.lastIndexOf(' '),
      );
      const at = cut > maxLength / 3 ? cut + 1 : maxLength;
      wrapped.push(piece.slice(0, at).trim());
      piece = piece.slice(at).trim();
    }
    if (piece) wrapped.push(piece);
  }

  const merged: string[] = [];
  let carry = '';
  for (const piece of wrapped) {
    const candidate = carry ? `${carry} ${piece}` : piece;
    if (candidate.length < minLength && piece !== wrapped[wrapped.length - 1]) {
      carry = candidate;
      continue;
    }
    merged.push(candidate);
    carry = '';
  }
  if (carry) merged.push(carry);
  return merged;
}

export interface LangRun {
  text: string;
  lang: SpeechLang;
}

/**
 * Splits text into consecutive runs of one language by script (Devanagari = Hindi, everything else
 * = English). Digits, punctuation and spaces stay with the run they follow.
 */
export function splitScriptRuns(text: string): LangRun[] {
  const runs: LangRun[] = [];
  let pendingNeutral = '';
  for (const char of text) {
    let lang: SpeechLang | null = null;
    if (DEVANAGARI_LETTER.test(char)) lang = 'hi';
    else if (LATIN_LETTER.test(char)) lang = 'en';
    if (lang === null) {
      const last = runs[runs.length - 1];
      if (last) last.text += char;
      else pendingNeutral += char;
      continue;
    }
    const last = runs[runs.length - 1];
    if (last && last.lang === lang) {
      last.text += char;
    } else {
      runs.push({ text: pendingNeutral + char, lang });
      pendingNeutral = '';
    }
  }
  if (runs.length === 0 && pendingNeutral.trim()) runs.push({ text: pendingNeutral, lang: 'en' });
  return runs.filter((run) => run.text.trim().length > 0);
}

/**
 * Everything the voice has to say, in order: cleaned text -> sentences -> language runs. Each chunk
 * is one synthesis call, so the first sentence can start playing while the rest is still rendering.
 */
export function speechChunks(
  text: string,
  options: { forceLang?: SpeechLang; maxLength?: number } = {},
): LangRun[] {
  const cleaned = cleanForSpeech(text);
  const chunks: LangRun[] = [];
  for (const sentence of splitSentences(cleaned, options.maxLength)) {
    if (options.forceLang) {
      chunks.push({ text: sentence, lang: options.forceLang });
      continue;
    }
    const runs = splitScriptRuns(sentence);
    // A one- or two-letter Latin fragment inside Hindi (a unit, "ok") is spoken with the Hindi voice.
    for (const run of runs) {
      const previous = chunks[chunks.length - 1];
      const isTinyLatin = run.lang === 'en' && run.text.replace(/[^A-Za-z]/g, '').length <= 2;
      if (previous && isTinyLatin && previous.lang === 'hi') previous.text += run.text;
      else chunks.push({ ...run });
    }
  }
  return chunks.filter((chunk) => /[\p{L}\p{N}]/u.test(chunk.text));
}

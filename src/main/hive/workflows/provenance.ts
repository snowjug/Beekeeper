/**
 * Whether a literal of a step is the user's own: the one question that the draft of a workflow (`collect.ts`) asks of every text and number that a model chose.
 *
 * The answer is decided on the value in the form in which the TOOL USES it, and never in a form that folds what the tool keeps apart. A literal is the user's own only if what the tool would
 * receive from the user's words (the address as the tool parses it, the text as it is typed or written, the number as it is read) is what it receives from the literal. A fold is applied for the
 * match only where the tool applies the same fold itself, and a value that cannot be decided (a place that the table does not know, a value of another type than the place takes, an address that
 * does not parse) is not the user's own: it is listed in `derived`, and the user is asked about it. Nothing here normalises the user's words (no compatibility forms, no hidden characters taken out,
 * no letters of Turkish written as others): `https://example.test/A` and `https://example.test/Ａ` (a full-width A) are two resources for the tool, and so they are two values here.
 *
 * ONE TABLE (`ARGUMENT_KINDS`) says, for every free argument of every tool of the list of the workflows, which kind of value it is. What "the same value" is, for each kind:
 * - `address`: what `parseWebsite` makes of it, which is what the tool opens. The scheme and the host are read as the URL parser reads them (so a host in capitals or in full-width letters is the
 *   same host, and the port that the scheme has is the same port), and the path, the query and the fragment are kept as they are (case, trailing slash, order, and every character that has another
 *   form).
 * - `name` (the name of an app): the tool lower-cases it and runs its blanks together before the command looks it up, so the user's words are read the same way, and in nothing else.
 * - `label` (the label of a timer): the tool writes the first letter of it as a capital and keeps the rest as it is, so a first letter in the other case is the same label.
 * - `text` (a search, a note, the words of a reminder, a formula, a place): sent, written or kept exactly as it is, so the same characters in the same order, in the case and with the blanks that the
 *   user wrote. It must stand in their words as a word or a phrase of its own, with no letter, mark, digit or hidden character against it.
 * - `number`: the digits as the user wrote them (ASCII, as the command reads them), as a whole number of their own: not a part of a longer number, a decimal, a group of thousands, an identifier,
 *   nor an end of a range, whichever end (`20-30`, `20 to 30`, `20% - 30%`, `between 20 and 30`, `20..30`).
 * - `time`: the same instant, read as the tool reads it (an ISO 8601 date and time, with an offset or in the clock of this PC), so the user's own `2026-12-22T10:00:00+01:00` is the same time as
 *   `2026-12-22T09:00:00Z`, and a time that the tool does not read is none.
 */
import { z } from 'zod';
import { isWorkflowTool, type WorkflowToolName } from '@shared/hive/workflowReview';
import { parseWebsite } from '../../commands/apps-web/domain';

export type ValueKind = 'address' | 'name' | 'label' | 'text' | 'number' | 'time';

/**
 * For every tool of the list of the workflows, the kind of each of its free arguments, by place (`/query`): a choice among fixed values (an enum) is the model's pick and copies nothing, so it is
 * not here, and a flag is not asked about. A test holds this table to the arguments of the tools: one that is added to a tool, or a tool that is added to the list, has to be told here, and what is
 * not told is not the user's own.
 */
export const ARGUMENT_KINDS: Readonly<
  Record<WorkflowToolName, Readonly<Record<string, ValueKind>>>
> = {
  open_app: { '/name': 'name' },
  open_website: { '/address': 'address' },
  search_web: { '/query': 'text' },
  play_youtube: { '/query': 'text' },
  open_windows_settings: {},
  set_volume: { '/percent': 'number', '/amount': 'number' },
  set_brightness: { '/percent': 'number', '/amount': 'number' },
  set_dark_mode: {},
  start_timer: { '/seconds': 'number', '/label': 'label' },
  set_alarm: { '/at': 'time' },
  set_reminder: { '/text': 'text', '/at': 'time' },
  add_note: { '/text': 'text' },
  calculate: { '/expression': 'text' },
  convert_units: { '/value': 'number' },
  get_time: { '/place': 'text' },
};

/** The kind of the value at a place of the arguments of a tool, or nothing when the table does not know it (the tool is not on the list, or the place is not one that the tool has). */
export function kindAt(tool: string, place: string): ValueKind | undefined {
  if (!isWorkflowTool(tool)) return undefined;
  const kinds = ARGUMENT_KINDS[tool];
  return Object.hasOwn(kinds, place) ? kinds[place] : undefined;
}

/** What sits against a letter and is a part of it, or of a word: a letter, a mark that sits on one, a digit, and what is not seen (a joiner, a selector, a space of no width). */
const PART_OF_A_WORD = /[\p{L}\p{M}\p{N}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
/** What a number has against its start when it is not a number of its own: what a word or an identifier is made of, a decimal point or a comma of a group, a hyphen or a dash of any kind, the minus sign. */
const AGAINST_A_NUMBER_BEFORE =
  /[\p{L}\p{M}\p{N}\p{Cf}\p{Default_Ignorable_Code_Point}_.,\p{Pd}\u2212]/u;
const AGAINST_A_NUMBER_AFTER = /[\p{L}\p{M}\p{N}\p{Cf}\p{Default_Ignorable_Code_Point}_]/u;

/** The last and the first character of a text, by code point (a letter of the astral planes is one character). */
const lastCharacter = (text: string): string | undefined => Array.from(text.slice(-2)).at(-1);
const firstCharacter = (text: string): string | undefined => Array.from(text.slice(0, 2))[0];

/** Whether `literal` stands in `text` as a word or a phrase of its own: with no part of a word against it where it begins or ends with one. */
function standsIn(literal: string, text: string): boolean {
  if (literal === '') return false;
  const characters = Array.from(literal);
  const startsWithAWord = PART_OF_A_WORD.test(characters[0] ?? '');
  const endsWithAWord = PART_OF_A_WORD.test(characters.at(-1) ?? '');
  for (let from = 0; ;) {
    const at = text.indexOf(literal, from);
    if (at < 0) return false;
    const before = lastCharacter(text.slice(0, at));
    const after = firstCharacter(text.slice(at + literal.length));
    const clearBefore = !startsWithAWord || before === undefined || !PART_OF_A_WORD.test(before);
    const clearAfter = !endsWithAWord || after === undefined || !PART_OF_A_WORD.test(after);
    if (clearBefore && clearAfter) return true;
    from = at + 1;
  }
}

/**
 * What stands between the two ends of a range: a hyphen or a dash of any kind, the minus sign, a tilde, two dots or an ellipsis, or a word that says it ("20 to 30", "20 through 30"). The first end may
 * carry a unit (`20%`, `20 min`), and the second a sign or a currency sign (`$20-$30`). A mark that no number follows (`20 - please`) is no range, and neither is a number that follows no mark. "Between 20
 * and 30" is a range too, the `and` of it counting only after a `between` that stands right before the first end (a minus or a dash right before a number is refused as a sign already). `until` and `till`
 * are not marks: a time follows them as often as a number ("30 until 5 pm").
 */
const RANGE_MARK = String.raw`(?:[\p{Pd}\u2212~\u2026]+|\.{2,}|to|through|thru)`;
const UNIT = String.raw`(?:\s*[%°]|\s*\p{L}+)`;
const SECOND_END = String.raw`[-+\u2212]?\p{Sc}?`;
const RANGE_AFTER = new RegExp(String.raw`^${UNIT}?\s*${RANGE_MARK}\s*${SECOND_END}\d`, 'iu');
const RANGE_BEFORE = new RegExp(String.raw`\d${UNIT}?\s*${RANGE_MARK}\s*${SECOND_END}$`, 'iu');
const BETWEEN_OPEN = new RegExp(String.raw`\bbetween\s*\+?\p{Sc}?$`, 'iu');
const BETWEEN_CLOSE = new RegExp(String.raw`^${UNIT}?\s+and\s*${SECOND_END}\d`, 'iu');
const BETWEEN_SECOND = new RegExp(
  String.raw`\bbetween\s*[-+\u2212]?\p{Sc}?\d[\d.,]*${UNIT}?\s+and\s*${SECOND_END}$`,
  'iu',
);
/** How far from a number the mark of a range is looked for: a range that is written with more between its ends than this is not read as one. */
const RANGE_REACH = 48;

/** Whether the number at `[at, end)` of `text` is an end of a range: the first (a mark and a number follow it) or the second (a number and a mark come before it). */
function endOfARange(text: string, at: number, end: number): boolean {
  const before = text.slice(Math.max(0, at - RANGE_REACH), at);
  const after = text.slice(end, end + RANGE_REACH);
  return (
    RANGE_BEFORE.test(before) ||
    RANGE_AFTER.test(after) ||
    BETWEEN_SECOND.test(before) ||
    (BETWEEN_OPEN.test(before) && BETWEEN_CLOSE.test(after))
  );
}

/**
 * A number, as the user would have written it: it stands in their words as a whole token of digits, with no letter, digit or underscore against it (`100` is not the end of `App100`, nor the start
 * of `100app`, nor the `5` of `5th`), not the end of a longer number or of a decimal or of a thousands group (`2.5`, `1,000`), not the start of one, and not an end of a range, whichever end (`20-30`,
 * `20 to 30`, `20% - 30%`, `between 20 and 30`: the user gave two numbers and chose neither).
 */
function numberStandsIn(value: number, text: string): boolean {
  const written = String(value);
  for (let from = 0; ;) {
    const at = text.indexOf(written, from);
    if (at < 0) return false;
    const end = at + written.length;
    const before = lastCharacter(text.slice(0, at));
    const after = firstCharacter(text.slice(end));
    const afterNext = firstCharacter(text.slice(end + 1));
    const clearBefore = before === undefined || !AGAINST_A_NUMBER_BEFORE.test(before);
    const clearAfter =
      after === undefined ||
      (!AGAINST_A_NUMBER_AFTER.test(after) &&
        !((after === '.' || after === ',') && afterNext !== undefined && /\p{N}/u.test(afterNext)));
    if (clearBefore && clearAfter && !endOfARange(text, at, end)) return true;
    from = at + 1;
  }
}

const OPENING_MARKS = /^[("'\u201c\u2018\u00ab<[{]+/u;
const CLOSING_MARK = /^[)"'\u201d\u2019\u00bb>\]}.,;:!?]$/u;
const SENTENCE_MARKS = /[.,;:!?]+$/u;
/** The marks that stand round a piece in pairs, the opening and the closing one. */
const PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['(', ')'],
  ['"', '"'],
  ["'", "'"],
  ['\u201c', '\u201d'],
  ['\u2018', '\u2019'],
  ['\u00ab', '\u00bb'],
  ['<', '>'],
  ['[', ']'],
  ['{', '}'],
];
const BRACKET_OPENED_BY: Readonly<Record<string, string>> = {
  ')': '(',
  ']': '[',
  '}': '{',
  '>': '<',
};

/** What stands between a pair of marks round a piece, with sentence marks after the pair left out, or null when no pair is round it. */
function unwrapped(piece: string): string | null {
  const ended = piece.replace(SENTENCE_MARKS, '');
  const pair = PAIRS.find(
    ([open, close]) =>
      ended.length >= open.length + close.length && ended.startsWith(open) && ended.endsWith(close),
  );
  return pair === undefined ? null : ended.slice(pair[0].length, -pair[1].length);
}

/** A piece without the marks of a sentence or of a bracket after it: a bracket that closes one that was opened in the piece is its own (`…/Foo_(bar)`). */
function withoutClosing(piece: string): string {
  let end = piece.length;
  const count = (mark: string): number => piece.slice(0, end).split(mark).length - 1;
  while (end > 0) {
    const last = piece.charAt(end - 1);
    const opener = BRACKET_OPENED_BY[last];
    if (!CLOSING_MARK.test(last) || (opener !== undefined && count(opener) >= count(last))) break;
    end -= 1;
  }
  return piece.slice(0, end);
}

/**
 * A piece without the marks of a sentence or of a bracket round it. What stands between a pair of marks is the user's own as it is (`"…/a!"` is not `…/a`), and so is what follows an opening mark whose
 * closing one is not in the piece, for it goes on in the quotation or the bracket.
 */
function bare(piece: string): string {
  let inner = unwrapped(piece);
  if (inner === null) {
    return OPENING_MARKS.test(piece) ? piece.replace(OPENING_MARKS, '') : withoutClosing(piece);
  }
  for (let next = unwrapped(inner); next !== null; next = unwrapped(inner)) inner = next;
  return inner;
}

/** What a person wrote that could be an address or a time of its own: each piece between blanks, as it is, and without the marks of a sentence or of a bracket round it. */
function piecesOf(text: string): string[] {
  const found = new Set<string>();
  for (const piece of text.split(/\s+/u)) {
    found.add(piece);
    found.add(bare(piece));
  }
  return [...found];
}

/** Whether the tool would open the very address that the literal is, from an address in the user's words: as the tool parses both. A literal that the tool does not read is not decided. */
function sameAddress(literal: string, words: readonly string[]): boolean {
  const wanted = parseWebsite(literal.trim());
  if (wanted === null) return false;
  return words.some((word) =>
    piecesOf(word).some((piece) => parseWebsite(piece)?.url === wanted.url),
  );
}

/** A moment as the tools that take one read it: an ISO 8601 date and time, with an offset or without (then it is the clock of this PC). */
const ISO_MOMENT = z.iso.datetime({ offset: true, local: true });

function momentOf(text: string): number {
  return ISO_MOMENT.safeParse(text).success ? Date.parse(text) : Number.NaN;
}

function sameMoment(literal: string, words: readonly string[]): boolean {
  const wanted = momentOf(literal.trim());
  return words.some((word) => piecesOf(word).some((piece) => momentOf(piece) === wanted));
}

/** The name of an app as the tool hands it to the command: in lower case, with the blanks run together. */
const appNameOf = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** The label of a timer as the tool keeps it: the first letter written as a capital. */
const labelOf = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The ways to write a label that the tool keeps as the same label: the first letter in either case. */
function writingsOfALabel(label: string): string[] {
  const rest = label.slice(1);
  const first = label.charAt(0);
  return [label, first.toLowerCase() + rest, first.toUpperCase() + rest].filter(
    (writing) => labelOf(writing) === labelOf(label),
  );
}

/**
 * Whether a text or a number stands in what the user said, in any of their words, as the same value of the kind that it is (`kind`: the kind of its place in `ARGUMENT_KINDS`; a number is a
 * `number` and any other literal is a `text` when none is given). A literal that is not of the type that the kind takes is not decided, and is not the user's own.
 */
export function isUsersOwn(
  literal: string | number,
  words: readonly string[],
  kind: ValueKind = typeof literal === 'number' ? 'number' : 'text',
): boolean {
  if (typeof literal === 'number') {
    return kind === 'number' && words.some((word) => numberStandsIn(literal, word));
  }
  switch (kind) {
    case 'number':
      return false;
    case 'address':
      return sameAddress(literal, words);
    case 'time':
      return sameMoment(literal, words);
    case 'name': {
      const wanted = appNameOf(literal);
      return words.some((word) => standsIn(wanted, appNameOf(word)));
    }
    case 'label':
      return writingsOfALabel(literal.trim()).some((writing) =>
        words.some((word) => standsIn(writing, word)),
      );
    case 'text': {
      const wanted = literal.trim();
      return words.some((word) => standsIn(wanted, word));
    }
  }
}

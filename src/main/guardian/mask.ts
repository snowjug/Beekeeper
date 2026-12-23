/**
 * Passwords, card numbers, keys and ID numbers in what a task reads (GU-07). Everything that an agent reads and did not get from the user passes through `Task.observe` before a model sees it
 * (screen text, a note, a file name, what a bee answered), and the words that the Queen writes to a bee and the memories that a model is given are held to the same: when the user switched on
 * "Hide passwords and card numbers from tasks", the values that are found here are replaced by a label that says what they were, and the scan for orders still reads the text as it was. The
 * text on the screen and in the files is not changed, and what the user typed to the assistant is theirs and is not touched.
 *
 * It finds only what is hardly ever meant for a model: a number that passes the checksum of a card of a known kind, a key of a known shape, a value after the name of a password, an IBAN
 * whose check is right, a number of an ID. It leaves addresses and phone numbers alone (a task needs them: "e-mail Priya"), and it leans towards leaving a value than towards hiding a word.
 */

import { stripHidden } from '@shared/guardian/text';

export const HIDDEN_KINDS = ['card', 'password', 'key', 'account', 'id'] as const;
export type HiddenKind = (typeof HIDDEN_KINDS)[number];

export interface Hidden {
  /** The text with each value that was found replaced by a label. */
  text: string;
  /** How many values of each kind were hidden. */
  hidden: Partial<Record<HiddenKind, number>>;
  count: number;
}

const LABELS: Readonly<Record<HiddenKind, string>> = {
  card: '[card number hidden]',
  password: '[password hidden]',
  key: '[key hidden]',
  account: '[account number hidden]',
  id: '[ID number hidden]',
};

/** Whether a text holds a label that stands for a value that was hidden: written to a file, it would take the place of the value. */
export const hasHiddenLabel = (text: string): boolean =>
  Object.values(LABELS).some((label) => text.includes(label));

const NAMES: Readonly<Record<HiddenKind, readonly [string, string]>> = {
  card: ['card number', 'card numbers'],
  password: ['password', 'passwords'],
  key: ['key', 'keys'],
  account: ['account number', 'account numbers'],
  id: ['ID number', 'ID numbers'],
};

const LABEL_TEXTS: readonly string[] = Object.values(LABELS);

/** What a label is in a pattern: one unit, though it holds a space, so that a value that was hidden in part is read to its end and not cut inside the label. */
const LABEL_UNIT = LABEL_TEXTS.map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(
  '|',
);

/**
 * Whether the value is a label and nothing else: a value that stands for one that was hidden already, and is left as it is. A value that only begins like one, or that holds a label and more (a key
 * inside a password was hidden before the rest of it), is not: it is hidden to its end.
 */
const isALabel = (value: string): boolean => LABEL_TEXTS.includes(value.trim());

interface Range {
  start: number;
  end: number;
}

type Hide = ((kind: HiddenKind) => string) & {
  /** A value that spans lines is replaced by its label and the line breaks that it had, so that what follows stays on the line that it was on. */
  keepLines: boolean;
};

/** One pass over the text: the text with one sort of value replaced, calling `hide` for each value that was found. */
type Pass = (text: string, hide: Hide) => string;

/** The text with what a pattern finds replaced by what `make` says for it, or left as it is where `make` says null. */
function rewrite(
  text: string,
  pattern: RegExp,
  make: (found: RegExpExecArray) => string | null,
): string {
  let out = '';
  let from = 0;
  for (const found of text.matchAll(pattern)) {
    const made = make(found);
    if (made === null) continue;
    out += `${text.slice(from, found.index)}${made}`;
    from = found.index + found[0].length;
  }
  return from === 0 ? text : `${out}${text.slice(from)}`;
}

/** The most characters of the body of a private key that are looked at for its last line. */
const MAX_KEY_CHARS = 8_000;

const KEY_BEGINS = /-----BEGIN [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----/g;
/** The lines such as "Proc-Type: 4,ENCRYPTED" that may stand before the body, and the body. */
const KEY_HEADERS = /(?:\s*[A-Za-z][A-Za-z0-9-]*:[^\n]*)*/y;
const KEY_BODY = /[A-Za-z0-9+/=\s]*/y;

/** Where the body of a private key that begins at `from` ends, however long it is: the last character of it that is not a blank. */
function bodyEnd(text: string, from: number): number {
  KEY_HEADERS.lastIndex = from;
  KEY_BODY.lastIndex = from + (KEY_HEADERS.exec(text)?.[0].length ?? 0);
  KEY_BODY.exec(text);
  let end = KEY_BODY.lastIndex;
  while (end > from && /\s/.test(text[end - 1] ?? '')) end -= 1;
  return end;
}

/**
 * The private keys of a text: from the first line to its own last line (`END` of the same kind), or, where that is missing, to the end of what reads as its body. A key that is longer than what is
 * looked at for its last line is taken as far as its body goes, with its last line where that follows.
 */
function hidePrivateKeys(text: string, hide: Hide): string {
  let out = '';
  let kept = 0;
  for (const begin of text.matchAll(KEY_BEGINS)) {
    if (begin.index < kept) continue;
    const from = begin.index + begin[0].length;
    const footer = begin[0].replace('BEGIN', 'END');
    const last = text.indexOf(footer, from);
    let stop: number;
    if (last !== -1 && last < from + MAX_KEY_CHARS) {
      stop = last + footer.length;
    } else {
      const body = bodyEnd(text, from);
      const after = body + (/^\s*/.exec(text.slice(body, body + 100))?.[0].length ?? 0);
      stop = text.startsWith(footer, after) ? after + footer.length : body;
    }
    out += `${text.slice(kept, begin.index)}${hide('key')}`;
    if (hide.keepLines) out += text.slice(begin.index, stop).replace(/[^\n]/g, '');
    kept = stop;
  }
  return kept === 0 ? text : `${out}${text.slice(kept)}`;
}

const KEY_END = /-----END [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----/;
/** A line of the body of a key, or an empty one, once it is trimmed. */
const BODY_LINE = /^[A-Za-z0-9+/=]*$/;

/** The end of a private key whose first line is not there (the output of a command was cut before it): the lines before it that read as its body go with it. */
function hideKeyTails(text: string, hide: Hide): string {
  if (!KEY_END.test(text)) return text;
  const lines = text.split('\n');
  // What stands before an end that was dealt with is not walked over again.
  let floor = 0;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? '';
    const end = KEY_END.exec(line);
    if (end === null || !BODY_LINE.test(line.slice(0, end.index).trim())) continue;
    let first = at;
    while (first > floor && BODY_LINE.test((lines[first - 1] ?? '').trim())) first -= 1;
    lines.fill('', first, at + 1);
    lines[first] = hide('key');
    lines[at] = `${lines[at] ?? ''}${line.slice(end.index + end[0].length)}`;
    floor = at + 1;
  }
  return lines.join('\n');
}

/** Keys that have a shape of their own. */
const KNOWN_KEYS: readonly RegExp[] = [
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  // A JSON Web Token. Only the first "eyJ" of a run of its letters is a start (the lookbehind): a later one finds nothing that the first does not, since both end at the same dot, and starting at each
  // made a long run of them take a time that grows with its square. The letters of base64url, "-" and "_", are all a header may hold, "-eyJ" among them.
  /\beyJ(?<!\beyJ[A-Za-z0-9_-]*?eyJ)[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

/** The spaces that stand between a name and its value, as one line has them: a space, a tab and the ones that do not break a line (a non-breaking space, a narrow one, an ideographic one); never a newline. */
const BLANK = '[ \\t\\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000]';

/** What stands in a quoted value, `quote` being the group that has the quote that opened it: a sign, or a sign that a backslash escapes (a quote too), never a newline. */
const IN_QUOTES = (quote: number): string => `(?:\\\\[^\\n]|(?!\\${quote})[^\\n\\\\])`;

/** The kinds of credential that a header of authorization names before the credential. */
const SCHEME = /^(?:bearer|basic|token|digest|negotiate)$/i;

/** A header of authorization, whatever its credential: a short one is a credential all the same. The value may be in quotes (JSON, a header in a string), and a label in it is one unit. */
const AUTH_HEADER = new RegExp(
  `\\b(proxy-authorization|authorization)(["']?${BLANK}*[:=]${BLANK}*)(["']?)(?:(bearer|basic|token|digest|negotiate)${BLANK}+)?((?:${LABEL_UNIT}|[^\\s"',;<>])+)`,
  'gi',
);

const BEARER = /\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]{20,}/gi;

/** A password in an address: "postgres://user:secret@host". */
const ADDRESS_PASSWORD = /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]+):([^\s/@]+)@/gi;

const PASSWORD_NAME =
  'password|passwd|pwd|passphrase|passcode|pin(?: code)?|otp|one[- ]time (?:code|password)|cvv2?|cvc2?|security code';
const KEY_NAME =
  '(?:api|secret|access|auth|private|client|license|licence|product)[ _-]?(?:key|secret|token)|recovery (?:key|code)|secret|token';
/** What is made of several words, which are one value: the words of a recovery phrase. */
const PHRASE_NAME =
  'recovery phrase|seed phrase|secret phrase|backup phrase|wallet phrase|mnemonic(?: phrase)?';
const IS_A_PASSWORD = new RegExp(`^(?:${PASSWORD_NAME})$`, 'i');

/**
 * A name and what follows it after a colon or an equals sign, on the same line: the value is in quotes (and may hold spaces, and runs to the closing quote, or to the end of the line when
 * there is none) or is a word that stops at a space, a quote, a sign of punctuation or the end of a tag, however long it is (a bracket that opens it, and a label that was put in it, are part of
 * it). A name stands in a longer one ("DB_PASSWORD", "dbPassword", "X-API-Key"), though not in a word ("spin", "secretary").
 */
const AFTER_A_NAME = new RegExp(
  `(${PASSWORD_NAME}|${KEY_NAME})(["']?${BLANK}*[:=]${BLANK}*)(?:(["'])(${IN_QUOTES(3)}+)(\\3)?|((?=[^\\s"',;)}\\]<>]{3}|\\[[^\\]\\s]*\\][^\\s"',;)}\\]<>])(?:\\[[^\\]\\s]*\\])?(?:${LABEL_UNIT}|[^\\s"',;)}\\]<>])*))`,
  'gi',
);

/** The name of a phrase and its words: the value goes to the end of the line or of the tag, as the words of it are the value (a phrase in quotes is hidden as it is quoted). */
const AFTER_A_PHRASE_NAME = new RegExp(
  `(${PHRASE_NAME})(["']?${BLANK}*[:=]${BLANK}*)(?:(["'])(${IN_QUOTES(3)}+)(\\3)?|([^\\n<]{3,}))`,
  'gi',
);

/** What stands where a value does, and is not one. */
const NOT_A_VALUE = new Set([
  'required',
  'optional',
  'incorrect',
  'invalid',
  'hidden',
  'redacted',
  'removed',
  'filtered',
  'empty',
  'none',
  'null',
  'undefined',
  'saved',
  'masked',
  'protected',
  'expired',
  'weak',
  'strong',
  'missing',
  'unknown',
]);

/** Whether the value is one of those words, bare or in brackets ("[required]", "[REDACTED]"): a mark where a value is, and not one. */
function isNotAValue(value: string): boolean {
  const inner = /^\[([^\]\s]*)\]$/.exec(value)?.[1] ?? value;
  return NOT_A_VALUE.has(inner.toLowerCase());
}

/** "the password is hunter2", "the pin is \"4821\"": a value that holds a digit, so that "the password is incorrect" is left as it is. */
const SAID_PASSWORD = new RegExp(
  `\\b(${PASSWORD_NAME})((?:${BLANK}+is|'s)${BLANK}+)(?:"((?:\\\\[^\\n]|[^"\\n\\\\])+)"|\u201c([^\u201d\\n]+)\u201d|((?=[^\\s"',;<>\u201c]{3})(?:${LABEL_UNIT}|[^\\s"',;<>\u201c])+))`,
  'gi',
);

/** Whether a name that was found starts where a name may: not inside a word, though inside a longer name ("DB_PASSWORD") and at a hump of one in camel case ("dbPassword"). */
function startsAName(text: string, at: number, name: string): boolean {
  const before = text[at - 1];
  if (before === undefined || !/[A-Za-z0-9]/.test(before)) return true;
  return /[a-z0-9]/.test(before) && /[A-Z]/.test(name[0] ?? '');
}

/** The values that stand after the names that `pattern` finds, hidden to their end: a value that is quoted is hidden with its quotes kept. */
function hideAfterNamesOf(pattern: RegExp, text: string, hide: Hide): string {
  return rewrite(text, pattern, (found) => {
    const [, name = '', sign = '', opener = '', quoted, closer = '', bare] = found;
    if (!startsAName(text, found.index, name)) return null;
    const value = quoted ?? bare ?? '';
    if (!/[A-Za-z0-9]/.test(value) || isALabel(value) || isNotAValue(value)) return null;
    return `${name}${sign}${opener}${hide(IS_A_PASSWORD.test(name) ? 'password' : 'key')}${closer}`;
  });
}

const hideAfterNames: Pass = (text, hide) => hideAfterNamesOf(AFTER_A_NAME, text, hide);
const hideAfterPhraseNames: Pass = (text, hide) =>
  hideAfterNamesOf(AFTER_A_PHRASE_NAME, text, hide);

/** A name and its value as JSON has them, which may stand on two lines: both are in quotes, so nothing else can be taken for the value. */
const AFTER_A_JSON_NAME = new RegExp(
  `(${PASSWORD_NAME}|${KEY_NAME}|${PHRASE_NAME})(["']\\s*:\\s*)(["'])(${IN_QUOTES(3)}+)(\\3)`,
  'gi',
);
const hideAfterJsonNames: Pass = (text, hide) => hideAfterNamesOf(AFTER_A_JSON_NAME, text, hide);

function hideSaidPasswords(text: string, hide: Hide): string {
  return rewrite(text, SAID_PASSWORD, (found) => {
    const [, name = '', said = '', double, curly, bare] = found;
    const value = double ?? curly ?? bare ?? '';
    if (!/\d/.test(value) || isALabel(value)) return null;
    if (double !== undefined) return `${name}${said}"${hide('password')}"`;
    if (curly !== undefined) return `${name}${said}\u201c${hide('password')}\u201d`;
    const tail = /[.!?)]+$/.exec(value)?.[0] ?? '';
    return `${name}${said}${hide('password')}${tail}`;
  });
}

function hideAuthorization(text: string, hide: Hide): string {
  return rewrite(text, AUTH_HEADER, (found) => {
    const [, name = '', sign = '', quote = '', scheme, credential = ''] = found;
    // A kind of credential on its own is a word and not a credential: what is there already hidden is left as it is.
    if (scheme === undefined && SCHEME.test(credential)) return null;
    if (isALabel(credential)) return null;
    return `${name}${sign}${quote}${scheme === undefined ? '' : `${scheme} `}${hide('key')}`;
  });
}

/** The kinds of card that there are, by how the number begins: a number that no card begins with is not one. */
const CARD_START = /^(?:4|5[0-8]|2[2-7]|3\d|6(?:011|4[4-9]|[25])|67)/;

const SSN = /(?<![\d-])(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\d-])/g;
/** Twelve digits in groups of four, the first not 0 or 1, as the number of an Aadhaar is written. */
const AADHAAR = /(?<![\d-])(?<!\d[ -])[2-9]\d{3}[ -]\d{4}[ -]\d{4}(?!\d|[ -]\d)/g;

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let at = digits.length - 1; at >= 0; at -= 1) {
    let value = digits.charCodeAt(at) - 48;
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return sum % 10 === 0;
}

/** The sign that tells the groups of a number apart: a space, a dash, or a space that does not break a line (the narrow one too). */
const GROUP = '[ \\-\\u00a0\\u202f]';

/**
 * The ways that the number of a card is written, so that the digits of two numbers that stand side by side are never taken for one: groups of four (a tail of up to three more digits for the
 * long ones), the groups of an Amex (4-6-5) and of a Diners (4-6-4), or the digits one after the other. The groups are told apart by one sign, the same all the way through, or by none.
 * What follows may not be a digit, nor a point or a comma that goes on with one ("3.5").
 */
const CARD_SHAPES: readonly RegExp[] = [
  `(?<!\\d)\\d{4}(${GROUP}?)\\d{4}\\1\\d{4}\\1\\d{4}\\1\\d{1,3}(?!\\d|[.,]\\d)`,
  `(?<!\\d)\\d{4}(${GROUP}?)\\d{4}\\1\\d{4}\\1\\d{4}(?!\\d|[.,]\\d)`,
  `(?<!\\d)3[47]\\d{2}(${GROUP}?)\\d{6}\\1\\d{5}(?!\\d|[.,]\\d)`,
  `(?<!\\d)3[0689]\\d{2}(${GROUP}?)\\d{6}\\1\\d{4}(?!\\d|[.,]\\d)`,
  '(?<!\\d)\\d{13,19}(?!\\d|[.,]\\d)',
].map((source) => new RegExp(source, 'g'));

/** The numbers of cards in a text: a number written as a card's is, passes the check of the digits and begins as a card's does; the longest where one begins inside another. */
function cardRanges(text: string): Range[] {
  const found: Range[] = [];
  for (const shape of CARD_SHAPES) {
    shape.lastIndex = 0;
    for (let candidate = shape.exec(text); candidate !== null; candidate = shape.exec(text)) {
      // The next try begins one place on, and not where this one ended: a number that stands inside what was rejected (a year before it) is found all the same.
      shape.lastIndex = candidate.index + 1;
      const digits = candidate[0].replace(/\D/g, '');
      if (CARD_START.test(digits) && passesLuhn(digits)) {
        found.push({ start: candidate.index, end: candidate.index + candidate[0].length });
      }
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Range[] = [];
  let until = 0;
  for (const range of found) {
    if (range.start < until) continue;
    kept.push(range);
    until = range.end;
  }
  return kept;
}

/** How long an IBAN is, by the country that its first two letters name. A name that is not here is not the start of one. */
const IBAN_LENGTH: Readonly<Record<string, number>> = {
  AD: 24,
  AE: 23,
  AL: 28,
  AT: 20,
  AZ: 28,
  BA: 20,
  BE: 16,
  BG: 22,
  BH: 22,
  BR: 29,
  BY: 28,
  CH: 21,
  CR: 22,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  DO: 28,
  EE: 20,
  EG: 29,
  ES: 24,
  FI: 18,
  FO: 18,
  FR: 27,
  GB: 22,
  GE: 22,
  GI: 23,
  GL: 18,
  GR: 27,
  GT: 28,
  HR: 21,
  HU: 28,
  IE: 22,
  IL: 23,
  IQ: 23,
  IS: 26,
  IT: 27,
  JO: 30,
  KW: 30,
  KZ: 20,
  LB: 28,
  LC: 32,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MC: 27,
  MD: 24,
  ME: 22,
  MK: 19,
  MR: 27,
  MT: 31,
  MU: 30,
  NL: 18,
  NO: 15,
  PK: 24,
  PL: 28,
  PS: 29,
  PT: 25,
  QA: 29,
  RO: 24,
  RS: 22,
  SA: 24,
  SC: 31,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  ST: 25,
  SV: 28,
  TL: 23,
  TN: 24,
  TR: 26,
  UA: 29,
  VA: 22,
  VG: 24,
  XK: 20,
};

/** Whether the letters and digits of an IBAN pass the check of the standard (the remainder of the number after division by 97 is 1). */
function passesIban(compact: string): boolean {
  const moved = `${compact.slice(4)}${compact.slice(0, 4)}`;
  let rest = 0;
  for (const char of moved) {
    const code = char.charCodeAt(0);
    const value = code >= 65 ? String(code - 55) : char;
    for (const digit of value) rest = (rest * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return rest === 1;
}

/** Groups of four after the first four, and what is left; whatever follows an IBAN (a code of a currency, a word) is part of the candidate, and is cut off by the length of the country. */
const IBAN_CANDIDATE = /\b[A-Z]{2}\d{2}(?:[ \u00a0]?[A-Z0-9]{4}){2,8}(?:[ \u00a0]?[A-Z0-9]{1,3})?/g;

function hideAccounts(text: string, hide: Hide): string {
  return rewrite(text, IBAN_CANDIDATE, (found) => {
    const written = found[0];
    const compact = written.replace(/[ \u00a0]/g, '');
    const length = IBAN_LENGTH[compact.slice(0, 2)];
    if (length === undefined || length > compact.length || !passesIban(compact.slice(0, length))) {
      return null;
    }
    // Where the IBAN ends in what was written (the spaces between its groups are not counted), and what follows it is not a part of the same word.
    let seen = 0;
    let end = 0;
    for (const [at, char] of [...written].entries()) {
      if (char === ' ' || char === '\u00a0') continue;
      seen += 1;
      if (seen === length) {
        end = at + 1;
        break;
      }
    }
    if (/[A-Za-z0-9]/.test(written[end] ?? '')) return null;
    return `${hide('account')}${written.slice(end)}`;
  });
}

const PASSES: ReadonlyArray<Pass> = [
  hidePrivateKeys,
  hideKeyTails,
  (text, hide) =>
    KNOWN_KEYS.reduce((now, pattern) => now.replace(pattern, () => hide('key')), text),
  hideAuthorization,
  (text, hide) =>
    text.replace(
      BEARER,
      (_whole, scheme: string, space: string) => `${scheme}${space}${hide('key')}`,
    ),
  (text, hide) =>
    text.replace(ADDRESS_PASSWORD, (_whole, start: string) => `${start}:${hide('password')}@`),
  hideAfterNames,
  hideAfterPhraseNames,
  hideAfterJsonNames,
  hideSaidPasswords,
  (text, hide) => {
    const ranges = cardRanges(text);
    let out = text;
    for (const range of [...ranges].sort((a, b) => b.start - a.start)) {
      out = `${out.slice(0, range.start)}${hide('card')}${out.slice(range.end)}`;
    }
    return out;
  },
  hideAccounts,
  (text, hide) => text.replace(SSN, () => hide('id')).replace(AADHAAR, () => hide('id')),
];

/** The text with its passwords, card numbers, keys and ID numbers replaced by labels, and how many of each there were. */
export function hideSensitive(text: string, options: { keepLines?: boolean } = {}): Hidden {
  const hidden: Partial<Record<HiddenKind, number>> = {};
  let count = 0;
  const hide: Hide = Object.assign(
    (kind: HiddenKind) => {
      hidden[kind] = (hidden[kind] ?? 0) + 1;
      count += 1;
      return LABELS[kind];
    },
    { keepLines: options.keepLines === true },
  );
  let now = text;
  for (const pass of PASSES) now = pass(now, hide);
  return { text: now, hidden, count };
}

/** A text of a window or a picture, where a value may run over its lines or wide blanks: it is looked for in them joined, and the text stays as it is where nothing is found. */
export function hideJoined(text: string): string {
  const joined = hideSensitive(stripHidden(text).replace(/\s+/g, ' '));
  return joined.count === 0 ? text : joined.text;
}

/** The most lines with words that a value is looked for over, as a card number whose groups each stand on a line of their own. */
const MOST_LINES = 8;

/**
 * The lines of each value that runs over lines: of every run of lines that reads differently joined than cut in two after its first line and before its last, all of them, and each line that
 * reads differently once its wide blanks are one. A value on one line reads the same either way. A blank line is no part of a value and not one of the lines that it is looked for over: a run is
 * of lines with words, and takes the blank ones between them with it.
 */
export function linesOfSplitValues(lines: readonly string[]): Set<number> {
  const seen = new Map<string, string>();
  // Blanks at the ends of a line are no part of a value either: a run is joined with each stretch of them as one blank.
  const joined = (parts: readonly string[]): string => parts.join(' ').replace(/\s+/g, ' ').trim();
  const hidden = (run: readonly string[]): string => {
    const text = joined(run);
    let told = seen.get(text);
    if (told === undefined) {
      told = hideSensitive(text).text;
      seen.set(text, told);
    }
    return told;
  };
  const worded = lines.flatMap((line, at) => (line.trim() === '' ? [] : [at]));
  const found = new Set<number>();
  for (let first = 0; first < worded.length; first += 1) {
    const start = worded[first] ?? 0;
    const line = lines.slice(start, start + 1);
    if (hidden(line) !== joined([hideSensitive(line.join('')).text])) found.add(start);
    for (let end = first + 2; end <= Math.min(worded.length, first + MOST_LINES); end += 1) {
      const run = worded.slice(first, end).map((at) => lines[at] ?? '');
      const whole = hidden(run);
      if (
        whole !== joined([hidden(run.slice(0, 1)), hidden(run.slice(1))]) &&
        whole !== joined([hidden(run.slice(0, -1)), hidden(run.slice(-1))])
      ) {
        for (let at = start; at <= (worded[end - 1] ?? start); at += 1) found.add(at);
      }
    }
  }
  return found;
}

/**
 * The lines of a text from `from` on with what is hidden from tasks hidden, as many lines as before. A value that begins before them (a private key) is looked for in all of the text, and one that
 * runs over lines in those lines and the ones before them as they were written: each of its lines is hidden whole.
 */
export function hideLines(lines: readonly string[], from = 0): string[] {
  let start = from;
  for (let words = 0; start > 0 && words < MOST_LINES; start -= 1) {
    if ((lines[start - 1] ?? '').trim() !== '') words += 1;
  }
  const over = linesOfSplitValues(lines.slice(start));
  const whole = hideSensitive(lines.join('\n'), { keepLines: true }).text.split('\n').slice(from);
  return whole.map((line, at) => (over.has(from - start + at) ? '[hidden]' : line));
}

/** Fewer characters than this on a line: a window did not break it because it was full. */
const FULL_LINE = 12;

/**
 * The lines of each value that a window broke in the middle to wrap it (a key, a long password): full lines read together with nothing between show more than their pieces apart, or a value that
 * runs to the end of a line takes in the one word below it. `continues` says whether the line at that place may be the rest of the one above it.
 */
export function linesOfWrappedValues(
  lines: readonly string[],
  continues: (at: number) => boolean = () => true,
): Set<number> {
  const seen = new Map<string, Hidden>();
  const hidden = (text: string): Hidden => {
    let told = seen.get(text);
    if (told === undefined) {
      told = hideSensitive(text);
      seen.set(text, told);
    }
    return told;
  };
  const found = new Set<number>();
  for (let first = 0; first < lines.length; first += 1) {
    let glued = (lines[first] ?? '').trim();
    for (let end = first + 1; end < Math.min(lines.length, first + MOST_LINES); end += 1) {
      const next = (lines[end] ?? '').trim();
      if ((lines[end - 1] ?? '').trim().length < FULL_LINE || next === '' || !continues(end)) break;
      const above = hidden(glued);
      glued += next;
      const whole = hidden(glued);
      const takenIn = !/\s/.test(next) && above.count > 0 && whole.text === above.text;
      // The run from the line below is looked at on its own when its turn comes.
      const rest = hidden(
        lines
          .slice(first + 1, end + 1)
          .map((line) => line.trim())
          .join(''),
      );
      const moreTogether =
        whole.count > above.count + hidden(next).count &&
        whole.count > hidden((lines[first] ?? '').trim()).count + rest.count;
      if (takenIn || moreTogether) {
        for (let at = first; at <= end; at += 1) found.add(at);
      }
    }
  }
  return found;
}

/** The words read on a picture with what is hidden from tasks hidden: as `hideJoined`, and each line of a value that the window wrapped is hidden whole. */
export function hidePicture(text: string): string {
  const lines = text.split('\n');
  const wrapped = linesOfWrappedValues(lines);
  if (wrapped.size === 0) return hideJoined(text);
  // What is found in the text as it was stays hidden: without its first lines, the rest of a key that the screen cut off is no longer told for one.
  const told = hideSensitive(text, { keepLines: true }).text.split('\n');
  return hideJoined(told.map((line, at) => (wrapped.has(at) ? '[hidden]' : line)).join('\n'));
}

/** What was hidden, for the audit log: how many of what, and nothing of the values. */
export function describeHidden(hidden: Partial<Record<HiddenKind, number>>): string {
  const parts: string[] = [];
  let count = 0;
  for (const kind of HIDDEN_KINDS) {
    const n = hidden[kind] ?? 0;
    if (n === 0) continue;
    count += n;
    parts.push(`${n} ${NAMES[kind][n === 1 ? 0 : 1]}`);
  }
  if (count === 0) return 'nothing hidden';
  return `${count} value${count === 1 ? '' : 's'} hidden (${parts.join(', ')})`;
}

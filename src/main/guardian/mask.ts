/**
 * Passwords, card numbers, keys and ID numbers in what a task reads (GU-07). Everything that an agent reads and did not get from the user passes through `Task.observe` before a model sees it
 * (screen text, a note, a file name, what a bee answered); when the user switched on "Hide passwords and card numbers from tasks", the values that are found here are replaced by a label
 * that says what they were, and the scan for orders still reads the text as it was. The text on the screen and in the files is not changed, and what the user typed to the assistant is theirs
 * and is not touched.
 *
 * It finds only what is hardly ever meant for a model: a number that passes the checksum of a card of a known kind, a key of a known shape, a value after the name of a password, an IBAN
 * whose check is right, a number of an ID. It leaves addresses and phone numbers alone (a task needs them: "e-mail Priya"), and it leans towards leaving a value than towards hiding a word.
 */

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

const NAMES: Readonly<Record<HiddenKind, readonly [string, string]>> = {
  card: ['card number', 'card numbers'],
  password: ['password', 'passwords'],
  key: ['key', 'keys'],
  account: ['account number', 'account numbers'],
  id: ['ID number', 'ID numbers'],
};

interface Range {
  start: number;
  end: number;
}

/** One pass over the text: the text with one sort of value replaced, calling `hide` for each value that was found. */
type Pass = (text: string, hide: (kind: HiddenKind) => string) => string;

/** The most characters of the body of a private key that are hidden with its first line, when its last line is not there. */
const MAX_KEY_CHARS = 8_000;

const KEY_BEGINS = /-----BEGIN [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----/g;
const KEY_BODY = /^[A-Za-z0-9+/=\s]*/;

/** Keys that have a shape of their own. */
const KNOWN_KEYS: readonly RegExp[] = [
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

const BEARER = /\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]{20,}/gi;

/** A password in an address: "postgres://user:secret@host". */
const ADDRESS_PASSWORD = /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@]+):([^\s/@]+)@/gi;

const PASSWORD_NAME =
  'password|passwd|pwd|passphrase|passcode|pin(?: code)?|otp|one[- ]time (?:code|password)|cvv2?|cvc2?|security code';
const KEY_NAME =
  '(?:api|secret|access|auth|private|client|license|licence|product)[ _-]?(?:key|secret|token)|recovery (?:key|code|phrase)|seed phrase|secret|token';
/** A name and what follows it after a colon or an equals sign, on the same line (the value must hold a letter or a digit, and is not one of our own labels). */
const AFTER_A_NAME = new RegExp(
  `\\b(${PASSWORD_NAME}|${KEY_NAME})(["']?[ \\t]*[:=][ \\t]*)(["']?)(?!\\[)(?=[^\\s"',;)}\\]]*[A-Za-z0-9])([^\\s"',;)}\\]]{3,100})`,
  'gi',
);
/** "the password is hunter2": a value that holds a digit, so that "the password is incorrect" is left as it is. */
const SAID_PASSWORD = new RegExp(
  `\\b(${PASSWORD_NAME})((?:[ \\t]+is|'s)[ \\t]+)(?=[^\\s"',;]*\\d)([^\\s"',;]{3,100})`,
  'gi',
);
/** What stands where a value does, and is not one. */
const NOT_A_VALUE = new Set([
  'required',
  'optional',
  'incorrect',
  'invalid',
  'hidden',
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

/** The kinds of card that there are, by how the number begins: a number that no card begins with is not one. */
const CARD_START = /^(?:4|5[0-8]|2[2-7]|3\d|6(?:011|4[4-9]|[25])|67)/;

const SSN = /(?<![\d-])(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\d-])/g;
/** Twelve digits in groups of four, the first not 0 or 1, as the number of an Aadhaar is written. */
const AADHAAR = /(?<![\d-])(?<!\d[ -])[2-9]\d{3}[ -]\d{4}[ -]\d{4}(?!\d|[ -]\d)/g;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g;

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

/** Whether the letters and digits of an IBAN pass the check of the standard (the remainder of the number after division by 97 is 1). */
function passesIban(compact: string): boolean {
  if (compact.length < 15 || compact.length > 34) return false;
  const moved = `${compact.slice(4)}${compact.slice(0, 4)}`;
  let rest = 0;
  for (const char of moved) {
    const code = char.charCodeAt(0);
    const value = code >= 65 ? String(code - 55) : char;
    for (const digit of value) rest = (rest * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return rest === 1;
}

/**
 * The ways that the number of a card is written, so that the digits of two numbers that stand side by side are never taken for one: groups of four (a tail of up to three more digits for the
 * long ones), the groups of an Amex (4-6-5) and of a Diners (4-6-4), or the digits one after the other. The groups are told apart by one sign, the same all the way through, or by none.
 * What follows may not be a digit, nor a point or a comma that goes on with one ("3.5").
 */
const CARD_SHAPES: readonly RegExp[] = [
  /(?<!\d)\d{4}([ -]?)\d{4}\1\d{4}\1\d{4}\1\d{1,3}(?!\d|[.,]\d)/g,
  /(?<!\d)\d{4}([ -]?)\d{4}\1\d{4}\1\d{4}(?!\d|[.,]\d)/g,
  /(?<!\d)3[47]\d{2}([ -]?)\d{6}\1\d{5}(?!\d|[.,]\d)/g,
  /(?<!\d)3[0689]\d{2}([ -]?)\d{6}\1\d{4}(?!\d|[.,]\d)/g,
  /(?<!\d)\d{13,19}(?!\d|[.,]\d)/g,
];

/** The numbers of cards in a text: a number written as a card's is, passes the check of the digits and begins as a card's does; the longest where one begins inside another. */
function cardRanges(text: string): Range[] {
  const found: Range[] = [];
  for (const shape of CARD_SHAPES) {
    for (const candidate of text.matchAll(shape)) {
      const digits = candidate[0].replace(/[ -]/g, '');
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

function replaceRanges(text: string, ranges: readonly Range[], label: () => string): string {
  let out = text;
  for (const range of [...ranges].sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, range.start)}${label()}${out.slice(range.end)}`;
  }
  return out;
}

/** The private keys of a text: from the first line to the last, or, where the last is missing, to the end of what reads as its body. */
function hidePrivateKeys(text: string, hide: (kind: HiddenKind) => string): string {
  let out = '';
  let kept = 0;
  for (const begin of text.matchAll(KEY_BEGINS)) {
    if (begin.index < kept) continue;
    const from = begin.index + begin[0].length;
    const limit = Math.min(text.length, from + MAX_KEY_CHARS);
    const last = text.indexOf('-----END ', from);
    let stop: number;
    if (last !== -1 && last < limit) {
      const close = text.indexOf('-----', last + '-----END '.length);
      stop = close === -1 ? limit : Math.min(close + '-----'.length, text.length);
    } else {
      stop = from + (KEY_BODY.exec(text.slice(from, limit))?.[0].length ?? 0);
    }
    out += `${text.slice(kept, begin.index)}${hide('key')}`;
    kept = stop;
  }
  return kept === 0 ? text : `${out}${text.slice(kept)}`;
}

const PASSES: ReadonlyArray<Pass> = [
  hidePrivateKeys,
  (text, hide) =>
    KNOWN_KEYS.reduce((now, pattern) => now.replace(pattern, () => hide('key')), text),
  (text, hide) =>
    text.replace(
      BEARER,
      (_whole, scheme: string, space: string) => `${scheme}${space}${hide('key')}`,
    ),
  (text, hide) =>
    text.replace(ADDRESS_PASSWORD, (_whole, start: string) => `${start}:${hide('password')}@`),
  (text, hide) =>
    text.replace(
      AFTER_A_NAME,
      (whole, name: string, sign: string, quote: string, value: string) => {
        if (NOT_A_VALUE.has(value.toLowerCase())) return whole;
        const kind = new RegExp(`^(?:${PASSWORD_NAME})$`, 'i').test(name) ? 'password' : 'key';
        return `${name}${sign}${quote}${hide(kind)}`;
      },
    ),
  (text, hide) =>
    text.replace(SAID_PASSWORD, (_whole, name: string, said: string, value: string) => {
      const tail = /[.!?)]+$/.exec(value)?.[0] ?? '';
      return `${name}${said}${hide('password')}${tail}`;
    }),
  (text, hide) => replaceRanges(text, cardRanges(text), () => hide('card')),
  (text, hide) =>
    text.replace(IBAN, (whole) => (passesIban(whole.replace(/ /g, '')) ? hide('account') : whole)),
  (text, hide) => text.replace(SSN, () => hide('id')).replace(AADHAAR, () => hide('id')),
];

/** The text with its passwords, card numbers, keys and ID numbers replaced by labels, and how many of each there were. */
export function hideSensitive(text: string): Hidden {
  const hidden: Partial<Record<HiddenKind, number>> = {};
  let count = 0;
  const hide = (kind: HiddenKind): string => {
    hidden[kind] = (hidden[kind] ?? 0) + 1;
    count += 1;
    return LABELS[kind];
  };
  let now = text;
  for (const pass of PASSES) now = pass(now, hide);
  return { text: now, hidden, count };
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

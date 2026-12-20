/**
 * Secret redaction used by the logger (spec 6: "keys never logged, redact in logger") and by the audit log.
 * Pure so it can be unit-tested; main wires it into electron-log hooks.
 */
import { asMatched, asRead } from './guardian/text';

const REDACTED = '[redacted]';
const BEYOND_ASCII = /[\u0080-\uffff]/;

const SENSITIVE_KEY = /key|token|secret|password|passwd|authorization|credential|subscription/i;

const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi;
/**
 * The words that make the name of a credential. The name may have more in it before and after them (client_secret, refreshToken,
 * db.password, password_hash): `KEY_NAME` takes the whole name, up to forty characters of the kinds that a name is made of on
 * each side of the word (a bound, so that a long run of them is not read in time that grows with its square).
 */
const CREDENTIAL_WORD =
  '(?:subscription[-_]?key|api[-_]?key|access[-_]?key|private[-_]?key|secret|password|passwd|passphrase|token|credential)';
/**
 * The name of a credential and what stands between it and its value: `name=`, `name: `, and the forms that JSON, YAML and a
 * program's own text give them (a name in quotes, `"password":`, also written with escaped quotes inside a string). Where its
 * value ends is told by `valueEnd`, which reads a quoted value as a quoted string is read.
 */
const KEY_NAME = new RegExp(
  `(?<![A-Za-z0-9])([A-Za-z0-9_.-]{0,40}?${CREDENTIAL_WORD}[A-Za-z0-9_.-]{0,40})` +
    '(?:\\\\{0,8}["\'])?\\s*[=:]\\s*',
  'gi',
);
const OPENAI_STYLE = /\bsk-[A-Za-z0-9_-]{16,}\b/g;
/**
 * A private key in PEM form (or the armour of a PGP one): the whole block when its end is there, and, when the end was cut off
 * (a text is cut to a length before it is kept), all that there is after the beginning of it, as far as a block may go. The
 * body is not made of letters alone: it holds the headers of an encrypted key (`Proc-Type: 4,ENCRYPTED`) and the armour of a PGP
 * key (`Version: GnuPG v2.0.22 (GNU/Linux)`), blank lines, and the line breaks that JSON writes as `\n`.
 */
const PEM_LABEL = '[A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?';
/**
 * The tokens that services give have a shape of their own and are as secret with no name beside them: GitHub, AWS, Slack and Google
 * keys, a JSON Web Token, and the body of a private key in PEM form (it goes whether or not the end of the block is there).
 */
const KNOWN_TOKEN = new RegExp(
  [
    '\\bgh[pousr]_[A-Za-z0-9]{30,}(?![A-Za-z0-9])',
    '\\bgithub_pat_[A-Za-z0-9_]{20,}(?![A-Za-z0-9_])',
    '\\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])',
    '\\bxox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])',
    '\\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])',
    '\\beyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]*',
    `-{5}BEGIN ${PEM_LABEL}-{5}[\\s\\S]{0,12000}?-{5}END ${PEM_LABEL}-{5}`,
    `-{5}BEGIN ${PEM_LABEL}-{5}[\\s\\S]{0,12000}`,
  ].join('|'),
  'g',
);
const ACCOUNT_KEY = /AccountKey=[A-Za-z0-9+/=]{20,}/g;
// Azure Cognitive Services keys are 32 hex characters.
const HEX_KEY = /\b[a-f0-9]{32}\b/gi;

/** The most that a value in quotes is read for its closing quote when the line goes on: a bound on the work, and on what one value may hold. */
const MAX_QUOTED_VALUE = 100_000;
/** How many line breaks a value in quotes may have before its closing quote (YAML has quoted values of several lines). */
const MAX_QUOTED_LINES = 20;
/** The most backslashes that stand before a quote (a string inside a string inside a string): how deep JSON in JSON is read. */
const MAX_QUOTE_ESCAPES = 8;
const UNQUOTED_VALUE = /[^\s"',;&\\]{6,}/y;

/**
 * Where the value that begins at `start` ends, or -1 when there is no value to take: one of fewer than six characters that is not in
 * quotes, or an empty string. A value in quotes is all of it the value, as a quoted string is read: a quote that is escaped is not its
 * end (`"ab\"cd"`, and in a string inside a string `\"ab\\\"cd\"`), nor is one that is doubled (`'ab''cd'` of YAML, `"ab""cd"` of
 * SQL and CSV), whatever is in it and however long it is, and it may go on over several lines (YAML). One whose quote is not closed, or
 * not within `MAX_QUOTED_LINES` lines, goes on to the end of its first line (or as far as `MAX_QUOTED_VALUE`), since what is not known
 * to be outside it is in it.
 */
function valueEnd(text: string, start: number): number {
  let at = start;
  while (at - start < MAX_QUOTE_ESCAPES && text[at] === '\\') at += 1;
  const escapes = at - start;
  const quote = text[at];
  if (quote !== '"' && quote !== "'") {
    UNQUOTED_VALUE.lastIndex = at;
    return UNQUOTED_VALUE.test(text) ? UNQUOTED_VALUE.lastIndex : -1;
  }
  const first = at + 1;
  const limit = Math.min(text.length, first + MAX_QUOTED_VALUE);
  let lineEnd = -1;
  let lines = 0;
  for (let i = first; i < limit; i += 1) {
    const char = text[i];
    if (char === '\n' || char === '\r') {
      if (lineEnd < 0) lineEnd = i;
      // A line break of Windows is one break and not two.
      if (char === '\r' && text[i + 1] === '\n') continue;
      lines += 1;
      if (lines > MAX_QUOTED_LINES) break;
      continue;
    }
    if (char !== quote) continue;
    // The quote that closes the value stands behind as many backslashes as the quote that opened it did (the plain form has none: an
    // even number of them is pairs of escaped backslashes), and a quote behind more of them is one inside the value.
    let behind = 0;
    while (behind < i - first && text[i - 1 - behind] === '\\') behind += 1;
    if (escapes === 0 ? behind % 2 === 0 : behind === escapes) {
      // A plain quote that is doubled is a quote inside the value.
      if (escapes === 0 && text[i + 1] === quote) {
        i += 1;
        continue;
      }
      return i - escapes > first ? i + 1 : -1;
    }
  }
  const end = lineEnd >= 0 ? lineEnd : limit;
  return end > first ? end : -1;
}

/** The credentials that are named, with what stands after the name, are replaced by the name and a mark. */
function redactNamed(input: string): string {
  KEY_NAME.lastIndex = 0;
  let output = '';
  let copied = 0;
  for (let found = KEY_NAME.exec(input); found !== null; found = KEY_NAME.exec(input)) {
    const end = valueEnd(input, found.index + found[0].length);
    if (end < 0) continue;
    output += `${input.slice(copied, found.index)}${found[1] ?? ''}=${REDACTED}`;
    copied = end;
    KEY_NAME.lastIndex = end;
  }
  return output + input.slice(copied);
}

/**
 * The tokens that have a shape come before the credentials that have a name: a block that a name is written beside (`private_key=` and
 * a PEM key, whose words and lines the value of a name would stop at) is read whole, and what a name leaves of it cannot be taken for
 * anything else.
 */
function redactPlain(input: string): string {
  const shaped = input
    .replace(BEARER, (_match, scheme: string) => `${scheme} ${REDACTED}`)
    .replace(OPENAI_STYLE, REDACTED)
    .replace(KNOWN_TOKEN, REDACTED)
    .replace(ACCOUNT_KEY, `AccountKey=${REDACTED}`);
  return redactNamed(shaped).replace(HEX_KEY, REDACTED);
}

/**
 * The text read as it is written, then with the characters that are not seen taken out, and then with the marks that sit on a letter
 * taken off: each of them is a way to hide a secret from what looks for it.
 */
function redactReadings(input: string): string {
  const plain = asRead(input);
  const redacted = redactPlain(plain);
  // A secret that is written with a zero-width character inside its name or its value is not matched as written, and
  // is whole again the moment anything takes the character out. Text that hides a secret is therefore shown as read;
  // any other text keeps every character it had (an emoji sequence, a soft hyphen).
  const shown = redacted !== plain ? redacted : input;
  // So is a name written with an accent on a letter or a stroke through it ("pássword=..."): it is matched with those off,
  // and a text that holds one is shown as it was matched. The two readings are not alternatives: a text can hold a secret of
  // each kind, and the one that was found first must not hide the other. A text with accents and no such secret in it is not
  // touched, and a text that is all ASCII has no accent to take off (it is tried a great many times by the field that a step
  // types into).
  if (!BEYOND_ASCII.test(shown)) return shown;
  const matched = asMatched(shown);
  const redactedMatched = redactPlain(matched);
  return redactedMatched === matched ? shown : redactedMatched;
}

/** A `\uXXXX` escape, as JSON, JavaScript, Python, C# and PowerShell write a character in a string. */
const UNICODE_ESCAPE = /\\u([0-9A-Fa-f]{4})/g;
const HAS_UNICODE_ESCAPE = /\\u[0-9A-Fa-f]{4}/;
/** How many times a string may have been put into another one (JSON in JSON in JSON) for its escapes to be read at each level. */
const MAX_ESCAPE_LEVELS = 3;

/** The text with its `\uXXXX` escapes written as the characters that they stand for, at every level of a string in a string. */
function asUnescaped(input: string): string {
  let text = input;
  for (let level = 0; level < MAX_ESCAPE_LEVELS; level += 1) {
    const next = text.replace(UNICODE_ESCAPE, (_escape, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (next === text) break;
    text = next;
  }
  return text;
}

export function redactString(input: string): string {
  const shown = redactReadings(input);
  // A name written with `\u0070assword` in JSON is the name `password` to whatever reads the JSON, and is not matched as written.
  // The text is read once more with its escapes taken out. The reading is shown only where it hides something that the other
  // readings left, so that a text with an escape in it (an apostrophe is `\u0027` to PowerShell) that holds no secret, or a secret
  // that was found as written, is shown as it was written.
  if (!HAS_UNICODE_ESCAPE.test(input)) return shown;
  const redactedUnescaped = redactReadings(asUnescaped(input));
  return redactedUnescaped === asUnescaped(shown) ? shown : redactedUnescaped;
}

/** Deeply redacts strings and values stored under sensitive keys. Never mutates the input. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map((entry) => redactValue(entry, depth + 1));
  if (value instanceof Error) {
    const copy = new Error(redactString(value.message));
    copy.name = value.name;
    if (value.stack) copy.stack = redactString(value.stack);
    return copy;
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] =
        SENSITIVE_KEY.test(asMatched(key)) && entry !== null && entry !== undefined && entry !== ''
          ? REDACTED
          : redactValue(entry, depth + 1);
    }
    return result;
  }
  return value;
}

/** Shows only the last 4 characters of a secret ("••••••••abcd"). */
export function maskSecret(secret: string): string {
  if (secret.length <= 4) return '••••';
  return `${'•'.repeat(8)}${secret.slice(-4)}`;
}

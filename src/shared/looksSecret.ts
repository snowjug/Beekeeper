/**
 * Whether a text looks like it holds a secret: a token of the shape that a service gives (OpenAI, GitHub, AWS, Slack, Google, a JSON Web Token, a private key in PEM form), the header that carries a credential
 * (`Authorization: Bearer ...`), or the name of a credential with a value after it (`password=hunter2`, `"api_key": "..."`, `pin: 4937`, in the dozens of ways that a name and a value are written together, in JSON written
 * inside a string and with `\uXXXX` escapes too). It says yes or no, and nowhere where a secret ends: nothing is kept through it, so it has no end of a value to be wrong about. What the audit log and the logs keep of the
 * words of a person is `forTheRecord`'s (plain, or a label), and not this; this is a second signal for what the memory refuses to keep (`holdsSecret`), for what a task refuses to type (`type_text` and the guard of the field
 * that it types into) and for what the program writes of itself into the audit log.
 *
 * A name is read with a value when the value is a word of at least `SHORTEST_VALUE` characters (a key or a token is longer than `none`, `true` or `few`), or anything at all when the name is that of what a person chooses or is
 * sent (a password, a PIN, a code), or a quoted text that is not empty. A text is read as it is written, with the characters that are not seen taken out, with the marks that sit on a letter taken off, and with the
 * `\uXXXX` escapes written as the characters that they stand for (at every level of a string in a string): each of them is a way to hide a secret from what looks for it.
 */
import { asMatched, asRead } from './guardian/text';

const BEYOND_ASCII = /[\u0080-\uffff]/;
const HAS_UNICODE_ESCAPE = /\\u[0-9A-Fa-f]{4}/;
const UNICODE_ESCAPE = /\\u([0-9A-Fa-f]{4})/g;
/** How many times a string may have been put into another one (JSON in JSON in JSON) for its escapes to be read at each level. */
const MAX_ESCAPE_LEVELS = 3;

const BEARER = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/i;
/** The header that carries a credential, and a value after it, however short: a Basic credential of a short password is eight characters, and a token may have five. */
const AUTHORIZATION_HEADER = /\b(?:proxy-)?authorization\b[\s"'\\]*[=:][\s"'\\]*[^\s"'\\]/i;
const OPENAI_STYLE = /\bsk-[A-Za-z0-9_-]{16,}\b/;
const PEM_LABEL = '[A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?';
/**
 * The tokens that services give have a shape of their own and are as secret with no name beside them: GitHub, AWS, Slack and Google keys, a JSON Web Token, and the beginning of a private key in PEM form (the body of it
 * is no part of what is looked for: a text that has the beginning of one has the key).
 */
const KNOWN_TOKEN = new RegExp(
  [
    '\\bgh[pousr]_[A-Za-z0-9]{30,}(?![A-Za-z0-9])',
    '\\bgithub_pat_[A-Za-z0-9_]{20,}(?![A-Za-z0-9_])',
    '\\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])',
    '\\bxox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])',
    '\\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])',
    // A JSON Web Token. Only the first "eyJ" of a run of its letters is a start (see `mask.ts`): a long run of them is read once and not once from each.
    '\\beyJ(?<!\\beyJ[A-Za-z0-9_-]*?eyJ)[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]*',
    `-{5}BEGIN ${PEM_LABEL}-{5}`,
  ].join('|'),
);
// Azure Cognitive Services keys are 32 hex characters.
const HEX_KEY = /\b[a-f0-9]{32}\b/i;

/**
 * What may stand between the two words of the name of a credential (`API key`, `api-key`, `api_key`, `api.key`): any run of what is no letter
 * and no digit, or nothing (`apiKey`). No list of the separators is kept, for a list that lacks one lets a secret through (a dash has dozens
 * of forms in Unicode, and a person writes a space). It has no equals sign and no colon: they stand between a name and its value, and a name
 * that took one would take the first word of the value for a part of itself (`secret=keyboard123`). The run is as long as eight characters,
 * which keeps the words of a name near each other.
 */
const WORD_GAP = '[^A-Za-z0-9=:]{0,8}';
/**
 * The words that make the name of a credential. The name may have more in it before and after them (client_secret, refreshToken,
 * db.password, password_hash): the whole run of the characters that a name is made of is read, as long as it is. The words of the product's own vocabulary of
 * secrets (see `SECRET_NAME` in `hive/ui.ts`, which names the boxes of a window that hold one) are here too: a code that is chosen or sent for one login (a security
 * code, a verification code, a one-time code, a backup code) is a secret as a password is. The short words (`pin`, `otp`, `cvv`, `cvc`) are not in this pattern: a
 * word of three letters is in many other words (`opinion`, `shipping`), and is found by `SHORT_WORD`, which looks at what stands round it.
 */
const CREDENTIAL_WORD =
  `(?:(?:subscription|api|access|private|secret|signing|encryption|master|auth|account|shared|license|product|client|consumer|backup|recovery)${WORD_GAP}key|` +
  `(?:security|verification|backup|recovery|auth(?:entication)?)${WORD_GAP}code|` +
  `one${WORD_GAP}time${WORD_GAP}(?:code|pass(?:word)?)|(?:recovery|seed)${WORD_GAP}(?:phrase|words?)|pin${WORD_GAP}(?:code|number)|` +
  'secret|password|passwd|passphrase|passcode|mnemonic|token|credential)';
const NAME_WORD = new RegExp(CREDENTIAL_WORD, 'gi');
/** The short words of a name of a credential, which are a word of a name only when no letter of another word stands against them (`standsAlone`). */
const SHORT_WORD = /pin|otp|cvv|cvc/gi;
/**
 * The words whose value is short and made of what a person chooses or is sent (a PIN of four digits, a code of six, a password): any value is one, whatever its length,
 * and not only a word of `SHORTEST_VALUE` characters, which would leave `pin=4937`.
 */
const SHORT_VALUE_WORD = new RegExp(
  `^(?:pin|otp|cvv|cvc|pin${WORD_GAP}(?:code|number)|(?:security|verification|backup|recovery|auth(?:entication)?)${WORD_GAP}code|one${WORD_GAP}time${WORD_GAP}(?:code|pass(?:word)?))$`,
  'i',
);
const PASSWORD_NAME = /pass(?:word|wd|phrase|code)/i;
/** What goes on from a word of a name as the rest of it: the characters that a name is made of, as many as there are. */
const NAME_REST = /[A-Za-z0-9_.-]*/y;
/**
 * What stands between the name of a credential and its value: `=`, `: `, and the forms that JSON, YAML and a program's own text give them (a name in quotes, `"password":`, also written
 * with escaped quotes inside a string, however many backslashes it has).
 */
const NAME_END = /(?:\\*["'])?\s*[=:]\s*/y;
/**
 * How many characters a value that is not in quotes has at the least to be taken for one: a word like `none`, `true` or `few` after a name is more likely a word than a secret (a key or a token is
 * longer than that). The name of a password is not so weighed: people choose passwords, and `password=4937` is one. A value in quotes has no such least.
 */
const SHORTEST_VALUE = 6;
/** What a value that is not in quotes is made of: any character but a space, a quote and what ends a field (a comma, a semicolon, an ampersand), and a backslash that stands before no quote. */
const ENDS_A_VALUE = /[\s"',;&]/;
/** What ends a field, or closes what it was in, after a pair of quotes with nothing in it. */
const ENDS_A_FIELD = /[\s,;&)\]}>]/;
/** The word that a redaction of an earlier time left in the place of a value, and what closes or ends a field after it: a value that was hidden already, and no value. */
const HIDDEN_ALREADY = /\[redacted\][\]})>,;&"'\\]*(?=\s|$)/y;

interface FoundName {
  /** Where the value begins: after the name, its closing quote, the colon or the equals sign, and the white space. */
  valueAt: number;
  /** Whether the value is a short one of what a person chooses or is sent (a password, a PIN, a code): any value is one. */
  short: boolean;
}

/**
 * Whether a short word (`pin`, `otp`, `cvv`, `cvc`) is a word of its own where it stands, and not a part of another word (`opinion`, `shipping`,
 * `pins`): no letter stands before it, unless that is a small letter before a capital (`userPin`, the words of camel case), and none stands after
 * it, unless that is a capital after a small letter (`pinCode`) or a capital that begins a word after capitals (`PINCode`).
 */
function standsAlone(text: string, hit: RegExpExecArray): boolean {
  const first = text[hit.index] ?? '';
  const last = text[hit.index + hit[0].length - 1] ?? '';
  const before = text[hit.index - 1] ?? '';
  const after = text[hit.index + hit[0].length] ?? '';
  const isLetter = (char: string): boolean => /[A-Za-z]/.test(char);
  const isUpper = (char: string): boolean => /[A-Z]/.test(char);
  const isLower = (char: string): boolean => /[a-z]/.test(char);
  const startsWord = !isLetter(before) || (isLower(before) && isUpper(first));
  const endsWord =
    !isLetter(after) ||
    (isUpper(after) && (isLower(last) || isLower(text[hit.index + hit[0].length + 1] ?? '')));
  return startsWord && endsWord;
}

/**
 * The words of one kind in a text, found once: the first at or after a place is looked for from that place, and what was found is kept for the next place, if it has not been passed. A kind that has no word
 * left is known not to have one, at any place after the one that it was looked for from. The names are looked for again and again, from the end of each name that was read, and a kind that is looked for from every
 * one of them to the end of the text, when it has no word in it, makes the time grow with the square of the number of names.
 */
class WordFinder {
  private cached: { from: number; hit: RegExpExecArray | null } | null = null;

  constructor(
    private readonly pattern: RegExp,
    private readonly accepts: (text: string, hit: RegExpExecArray) => boolean,
  ) {}

  next(text: string, from: number): RegExpExecArray | null {
    const cached = this.cached;
    if (
      cached !== null &&
      cached.from <= from &&
      (cached.hit === null || cached.hit.index >= from)
    ) {
      return cached.hit;
    }
    this.pattern.lastIndex = from;
    let hit = this.pattern.exec(text);
    while (hit !== null && !this.accepts(text, hit)) hit = this.pattern.exec(text);
    this.cached = { from, hit };
    return hit;
  }
}

/**
 * The first name of a credential at or after `from` that has something between it and a value: a word of one, the rest of the name (the characters that a name is made of, as long as the run of them is: no
 * length bounds a name), and what stands between the name and its value. The words that stand in the rest of a name that was read have the same end of it, and so the same value or none: they are not read
 * again, so that a long run of them (`passwordpassword...`) is not read in time that grows with its square.
 */
class NameFinder {
  private readonly long = new WordFinder(NAME_WORD, () => true);
  private readonly short = new WordFinder(SHORT_WORD, standsAlone);

  find(input: string, from: number): FoundName | null {
    let readFrom = -1;
    let readTo = -1;
    let valueAt = -1;
    let cursor = from;
    for (;;) {
      const long = this.long.next(input, cursor);
      const short = this.short.next(input, cursor);
      const word = long !== null && (short === null || long.index <= short.index) ? long : short;
      if (word === null) return null;
      const wordEnd = word.index + word[0].length;
      cursor = wordEnd;
      if (wordEnd < readFrom || wordEnd > readTo) {
        NAME_REST.lastIndex = wordEnd;
        NAME_REST.test(input);
        readFrom = wordEnd;
        readTo = NAME_REST.lastIndex;
        NAME_END.lastIndex = readTo;
        valueAt = NAME_END.exec(input) === null ? -1 : NAME_END.lastIndex;
      }
      if (valueAt >= 0) {
        const name = input.slice(word.index, readTo);
        return { valueAt, short: PASSWORD_NAME.test(name) || SHORT_VALUE_WORD.test(word[0]) };
      }
    }
  }
}

/** Whether `SHORTEST_VALUE` characters of a value that is not in quotes stand from `start`: the run of what a value is made of, which is not ended by a backslash unless a quote follows it. */
function hasAWordOfAValue(text: string, start: number): boolean {
  let count = 0;
  let at = start;
  while (at < text.length && count < SHORTEST_VALUE) {
    const char = text[at] ?? '';
    if (char === '\\') {
      let end = at;
      while (text[end] === '\\') end += 1;
      if (text[end] === '"' || text[end] === "'") break;
      count += end - at;
      at = end;
      continue;
    }
    if (ENDS_A_VALUE.test(char)) break;
    count += 1;
    at += 1;
  }
  return count >= SHORTEST_VALUE;
}

/**
 * Whether there is a value after a name. A value in quotes is one when it is not empty (a quote that is not closed anywhere is one when something stands after it on its line); one that is not in quotes is
 * one when it is a word of `SHORTEST_VALUE` characters, and anything at all when the name is that of what a person chooses or is sent. The word `[redacted]` and what closes a field is a value that was hidden
 * before, and none.
 */
function hasAValue(text: string, found: FoundName): boolean {
  let at = found.valueAt;
  while (text[at] === '\\') at += 1;
  const first = text[at];
  if (first === undefined) return false;
  if (first === '"' || first === "'") {
    const closes = text.indexOf(first, at + 1);
    if (closes > at + 1) return true;
    // A pair of quotes with nothing in it is no value, unless the text goes on from it (`""FakeSecret`: a quote that is written twice, or one that an escape wrote).
    if (closes === at + 1) return !ENDS_A_FIELD.test(text[closes + 1] ?? ' ');
    const next = text[at + 1];
    return next !== undefined && next !== '\n' && next !== '\r';
  }
  HIDDEN_ALREADY.lastIndex = at;
  if (HIDDEN_ALREADY.test(text)) return false;
  return found.short ? /\S/.test(text[found.valueAt] ?? '') : hasAWordOfAValue(text, found.valueAt);
}

/** Whether the name of a credential has a value after it, anywhere in the text. */
function namesAValue(text: string): boolean {
  const names = new NameFinder();
  let from = 0;
  for (let found = names.find(text, from); found !== null; found = names.find(text, from)) {
    if (hasAValue(text, found)) return true;
    from = found.valueAt;
  }
  return false;
}

/** Whether the text has a token of a shape that services give, or a header that carries a credential (the key of an account is a name with a value: `AccountKey=...`). */
function isShapedLikeASecret(text: string): boolean {
  return (
    BEARER.test(text) ||
    AUTHORIZATION_HEADER.test(text) ||
    OPENAI_STYLE.test(text) ||
    KNOWN_TOKEN.test(text) ||
    HEX_KEY.test(text)
  );
}

const looksSecretAsRead = (text: string): boolean => isShapedLikeASecret(text) || namesAValue(text);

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

/** Whether the text, as it is read by a person, looks like it holds a secret: see the top of this file. */
export function looksSecret(text: string): boolean {
  const plain = asRead(text);
  if (looksSecretAsRead(plain)) return true;
  // So is a name written with an accent on a letter or a stroke through it ("pássword=..."): it is matched with those off.
  if (BEYOND_ASCII.test(plain) && looksSecretAsRead(asMatched(plain))) return true;
  if (!HAS_UNICODE_ESCAPE.test(plain)) return false;
  // A name written with `\u0070assword` in JSON is the name `password` to whatever reads the JSON.
  const unescaped = asUnescaped(plain);
  return (
    looksSecretAsRead(unescaped) ||
    (BEYOND_ASCII.test(unescaped) && looksSecretAsRead(asMatched(unescaped)))
  );
}

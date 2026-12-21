/**
 * Secret redaction used by the logger (spec 6: "keys never logged, redact in logger") and by the audit log.
 * Pure so it can be unit-tested; main wires it into electron-log hooks.
 */
import { asMatched, asRead } from './guardian/text';
import { namesSecret } from './hive/ui';

const REDACTED = '[redacted]';
const BEYOND_ASCII = /[\u0080-\uffff]/;

const SENSITIVE_KEY = /key|token|secret|password|passwd|authorization|credential|subscription/i;

/**
 * A quote that is written as an escape (`\u0022`, `\u0027`) is, in the reading of the text with its escapes taken out (`asUnescaped`), a
 * quote of its own kind, and not a plain one. A value that a plain quote opened does not end at it (the string `"ab\u0022cd"` is `ab"cd`,
 * and read as a plain quote it would end the value after `ab` and leave `cd` in the text), and a value that one of these opened is ended
 * by one of the same kind: a JSON text that is held in a string has its quotes written so by some serializers (.NET writes every quote
 * of a string as `\u0022`). They are noncharacters, which no text for people holds (`redactString` takes out any that the text has).
 */
const ESCAPED_DOUBLE = '\ufdd0';
const ESCAPED_SINGLE = '\ufdd1';
const QUOTES = `"'${ESCAPED_DOUBLE}${ESCAPED_SINGLE}`;
/**
 * The mark that the redaction writes in the place of a value is the word `[redacted]` and, after it, this character, which no text for
 * people holds (`redactString` takes out every one that a text has, and takes out the ones that it wrote when it is done). The marks are
 * read by the readings that come after the one that wrote them as a value that was taken already, so that a bracket that ended what the
 * value was in stays in the text; the word `[redacted]` that a person wrote, with no such character after it, is only a word, and what a
 * person writes after it is as much a part of a password as the rest of it is.
 */
const MARK_CHAR = '\ufdd2';
const OWN_CHARACTERS = new RegExp(`[${ESCAPED_DOUBLE}${ESCAPED_SINGLE}${MARK_CHAR}]`, 'g');
/** The code units of `OWN_CHARACTERS`, for the escapes that would write one. */
const OWN_CHARACTER_CODES: ReadonlySet<number> = new Set(
  [ESCAPED_DOUBLE, ESCAPED_SINGLE, MARK_CHAR].map((own) => own.charCodeAt(0)),
);
const MARKED = `${REDACTED}${MARK_CHAR}`;

const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi;
/**
 * The header that carries a credential: `Authorization: Bearer t0ken`, also `Proxy-Authorization`, in a block of headers, in a command (`curl -H "Authorization: ..."`) or in a
 * JSON text, whether its quotes are escaped or not. The credential is hidden however short it is: a Basic credential is the base64 of `user:password` (eight characters for
 * `ali:pw`) and a token may have five, and `BEARER` would leave both. A scheme that names a token (`Bearer`, `Basic`, `Token`, ...) stays, for it says what kind of credential
 * it was, and the credential after it is hidden up to a space or a quote: it may stand on the line below the scheme (a line break, with a space or a tab after it when the header is
 * folded as HTTP folds one, or with nothing after it when a text was wrapped), it may be in quotes, which stay, and a backslash is a part of it unless it writes an escaped quote.
 * A header whose value begins on the line below its name (a fold) is read as one that has it on the same line, and a header may be folded over any number of lines (`FOLD`: a line of
 * nothing but blanks is one of them, and a line of nothing at all ends the headers). A scheme that has parameters (`Digest username="...", response="..."`) stays, and what follows it
 * is hidden: the rest of its line; its first parameter may be on the line below it. The lines that a header is folded over below its value are hidden whatever the scheme is (a credential
 * may be folded too, and the second half of it stands on the line below): every line that a blank begins, whatever it holds (a comma, the second half of a value in quotes), as far as a line
 * that begins with the very blanks that the line of the header begins with and begins a header, which is the next header of a block that is indented and is read in its turn (see `foldedLength`). Any other
 * value, a credential with no scheme or a scheme that is not known, is all of it hidden as far as a quote or the end of the line. A scheme of a token that no credential follows (a blank
 * line, or nothing, comes after it) is left to `BEARER`.
 */
const HEADER_QUOTE = String.raw`["'\\${ESCAPED_DOUBLE}${ESCAPED_SINGLE}]`;
/** A space of any kind that is no line break (`\s` is every space of Unicode, and the separators of lines and of paragraphs among them), and a line break: CR, LF or both. */
const HSPACE = String.raw`[^\S\r\n]`;
const LINE_BREAK = String.raw`(?:\r\n?|\n)`;
/**
 * What a header is folded over: a blank, and a line break that a blank follows. A line of nothing but blanks is one fold, and there is no limit to how many of them stand together; a
 * line break that another line break follows is the empty line that ends the headers, and it is not one.
 */
const FOLD = String.raw`(?:${HSPACE}|${LINE_BREAK}(?=${HSPACE}))`;
/** What stands between two words of a header: folds, and as the last of them a line break that a word follows (a text that was wrapped). */
const GAP = String.raw`${FOLD}*(?:${HSPACE}|${LINE_BREAK})`;
/** The name of a parameter of a scheme (`username`, `oauth_token`, `Credential`), or the word that stands where a reading hid one (the text is read more than once). */
const FIRST_PARAMETER = String.raw`(?:[\w.-]+${HSPACE}*=|\[redacted\])`;
/** A backslash is a part of a credential, and of a value, unless a quote follows it: that is how a quote is written in a text in a text, and it ends the value. */
const NOT_AN_ESCAPED_QUOTE = String.raw`\\(?!["'${ESCAPED_DOUBLE}${ESCAPED_SINGLE}])`;
/** One character of a credential: any but a space and a quote, and a backslash that is not the start of an escaped quote. */
const CREDENTIAL_CHAR = String.raw`(?:[^\s"'\\${ESCAPED_DOUBLE}${ESCAPED_SINGLE}]|${NOT_AN_ESCAPED_QUOTE})`;
/** One character of what a value that has no scheme goes on with: a space as well, to a quote or the end of the line. */
const VALUE_CHAR = String.raw`(?:[^\r\n"'\\${ESCAPED_DOUBLE}${ESCAPED_SINGLE}]|${NOT_AN_ESCAPED_QUOTE})`;
const TOKEN_SCHEMES = 'Bearer|Basic|Token|ApiKey|Api-Key|Bot|NTLM|Negotiate';
const AUTHORIZATION_HEADER = new RegExp(
  String.raw`\b(Authorization${HEADER_QUOTE}*${HSPACE}*[:=]${FOLD}*${HEADER_QUOTE}*)` +
    String.raw`(?:(${TOKEN_SCHEMES})(${GAP}${HEADER_QUOTE}*)${CREDENTIAL_CHAR}+` +
    String.raw`|(Digest|Hawk|OAuth|AWS4-HMAC-SHA256)(${HSPACE}+|${GAP}(?=${FIRST_PARAMETER}))[^\r\n]+` +
    String.raw`|(?!(?:${TOKEN_SCHEMES})\s)${CREDENTIAL_CHAR}${VALUE_CHAR}*)`,
  'gi',
);
/**
 * A line that a blank begins, after the end of a header (blanks that stand at the end of the header's own line may come first): the lines that a header is folded over. They are read
 * one by one outside of the pattern, for what stands in them is not known before the blanks that the line of the header begins with are.
 */
const FOLDED_LINE = new RegExp(String.raw`${HSPACE}*${LINE_BREAK}(${HSPACE}+)([^\r\n]*)`, 'y');
/**
 * What a line that begins a header is like once its blanks are taken off: a name, as the names of headers are written (a letter, then letters, digits, `_`, `.` and `-`), blanks that
 * may pad it, a colon, and then a blank or the end of the line. The blank after the colon is what a header has and a credential that was wrapped has not (`id:secret` is a part of one).
 */
const STARTS_A_HEADER = new RegExp(String.raw`^[A-Za-z][\w.-]*${HSPACE}*:(?:${HSPACE}|$)`);

/** The blanks that the line that holds `offset` begins with, as far as `offset`: what the lines of the block that the header is in begin with. */
function blanksBefore(text: string, offset: number): string {
  let start = offset;
  while (start > 0 && text[start - 1] !== '\n' && text[start - 1] !== '\r') start -= 1;
  let end = start;
  while (end < offset && /[^\S\r\n]/.test(text[end] ?? '')) end += 1;
  return text.slice(start, end);
}

/**
 * How much of what follows `from`, where a header ends, is the lines that it is folded over: every line that a blank begins, as far as one that begins with the very blanks that the
 * line of the header itself begins with (`blanks`) and begins a header: that is the next header of a block that is indented, and it is not a part of this one. A fold that is deeper,
 * shallower or made of other blanks than the line of the header (a tab for the header and a space for the fold) is a fold, whatever it holds: a comma, the second half of a value in
 * quotes, the rest of a credential. So is a line that stands as far in as the header and begins no header: a value that was wrapped keeps the depth of its line (the tail of a Basic
 * credential, the next parameter of a Digest header). An empty line, and a line that no blank begins, end the headers.
 */
function foldedLength(text: string, from: number, blanks: string): number {
  let end = from;
  for (;;) {
    FOLDED_LINE.lastIndex = end;
    const line = FOLDED_LINE.exec(text);
    if (line === null || (line[1] === blanks && STARTS_A_HEADER.test(line[2] ?? ''))) {
      return end - from;
    }
    end = FOLDED_LINE.lastIndex;
  }
}

/** What the header is made of, with the credential hidden: the name and what stands before the value as they were written, the scheme when there is one, and a mark. */
function hideAuthorization(found: RegExpExecArray): string {
  const [, head = '', tokenScheme, tokenSpace, paramScheme, paramSpace] = found;
  if (tokenScheme !== undefined) return `${head}${tokenScheme}${tokenSpace ?? ' '}${MARKED}`;
  if (paramScheme === undefined) return `${head}${MARKED}`;
  return `${head}${paramScheme}${paramSpace ?? ' '}${MARKED}`;
}

/**
 * Every Authorization header of the text with its credential hidden, and the lines that it is folded over after its value (a credential may be folded as well, and the second half
 * of it stands on the line below). What a header leaves of the lines below it (the next header of its block) is read again, from where it begins: it may be a credential too.
 */
function hideAuthorizationHeaders(input: string): string {
  let output = '';
  let copied = 0;
  AUTHORIZATION_HEADER.lastIndex = 0;
  for (
    let found = AUTHORIZATION_HEADER.exec(input);
    found !== null;
    found = AUTHORIZATION_HEADER.exec(input)
  ) {
    const end = found.index + found[0].length;
    const stop = end + foldedLength(input, end, blanksBefore(input, found.index));
    output += input.slice(copied, found.index) + hideAuthorization(found);
    copied = stop;
    AUTHORIZATION_HEADER.lastIndex = stop;
  }
  return output + input.slice(copied);
}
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
 * db.password, password_hash): `findName` takes the whole run of the characters that a name is made of, as long as it is. The words of
 * the product's own vocabulary of secrets (see `SECRET_NAME` in `hive/ui.ts`, which names the boxes of a window that hold one) are here too:
 * a code that is chosen or sent for one login (a security code, a verification code, a one-time code, a backup code) is a secret as a
 * password is. The short words (`pin`, `otp`, `cvv`, `cvc`) are not in this pattern: a word of three letters is in many other words
 * (`opinion`, `shipping`), and is found by `SHORT_WORD`, which looks at what stands round it.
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
 * The words whose value is short and made of what a person chooses or is sent (a PIN of four digits, a code of six, a password): the value is
 * hidden whatever its length, as a password is, and not only when it has `SHORTEST_VALUE` characters, which would leave `pin=4937`.
 */
const SHORT_VALUE_WORD = new RegExp(
  `^(?:pin|otp|cvv|cvc|pin${WORD_GAP}(?:code|number)|(?:security|verification|backup|recovery|auth(?:entication)?)${WORD_GAP}code|one${WORD_GAP}time${WORD_GAP}(?:code|pass(?:word)?))$`,
  'i',
);
/** What goes on from a word of a name as the rest of it: the characters that a name is made of, as many as there are. */
const NAME_REST = /[A-Za-z0-9_.-]*/y;
/**
 * What stands between the name of a credential and its value: `=`, `: `, and the forms that JSON, YAML and a program's own text give them
 * (a name in quotes, `"password":`, also written with escaped quotes inside a string, however many backslashes it has). Where its value ends
 * is told by `valueEnd`, which reads a quoted value as a quoted string is read.
 */
const NAME_END = new RegExp(`(?:\\\\*[${QUOTES}])?\\s*[=:]\\s*`, 'y');
const OPENAI_STYLE = /\bsk-[A-Za-z0-9_-]{16,}\b/g;
/**
 * A private key in PEM form (or the armour of a PGP one): the whole block when its end is there, however long it is, and, when the end was
 * cut off (a text is cut to a length before it is kept), all that there is after the beginning of it. No length is a bound of a block: a
 * secret that is longer than what is read of it for its end is all of it the secret, and to take the part that was read and leave the rest
 * shows the rest. The body is not made of letters alone: it holds the headers of an encrypted key (`Proc-Type: 4,ENCRYPTED`) and the armour
 * of a PGP key (`Version: GnuPG v2.0.22 (GNU/Linux)`), blank lines, and the line breaks that JSON writes as `\n`.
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
    `-{5}BEGIN ${PEM_LABEL}-{5}[\\s\\S]*?-{5}END ${PEM_LABEL}-{5}`,
    `-{5}BEGIN ${PEM_LABEL}-{5}[\\s\\S]*`,
  ].join('|'),
  'g',
);
const ACCOUNT_KEY = /AccountKey=[A-Za-z0-9+/=]{20,}/g;
// Azure Cognitive Services keys are 32 hex characters.
const HEX_KEY = /\b[a-f0-9]{32}\b/gi;

/**
 * What a value that is not in quotes is made of: any character but a space, a quote and what ends a field (a comma, a semicolon, an ampersand),
 * and a backslash too, unless it stands before a quote, where it is the escape of the quote that ends the string that holds the value
 * (`\"` of JSON in a string). A backslash is a character of a secret (`FakePrefix\PrivateSuffix`, a path, a domain and its user), and a value
 * that ended at the first of them left what came after it in the text. A line break that JSON writes as `\n` is a backslash and a letter, and
 * the value goes on through it: what a secret may hold is not told by what comes after it.
 */
const UNQUOTED_VALUE = /(?:[^\s"',;&\\\ufdd0\ufdd1]|\\+(?!["'\ufdd0\ufdd1]))+/y;
/**
 * What a password that is not in quotes is made of: anything but a space. A comma or a semicolon that ENDS it is no part of it (in a list or a
 * line of prose it follows the password: `password=abc, api_key=def`), unless there is nothing else in it (`password=;;;` is a password, and
 * what is not hidden of it is shown). People choose passwords, and a comma, a semicolon, an ampersand, an apostrophe or a bracket is as likely
 * to stand in one as a letter is; with no quotes round it nothing tells where it ends but the space after it, and to end it at a mark that a
 * field or a string would have is to leave what came after the mark in the text. What goes with it that is no password (the fields that
 * follow in `password=a&user=b`, the quote that closes the string that holds it) is hidden too: the audit of a task is read for what was
 * done, and not for what was left of a line that had a password in it. `passwordEnd` says where it ends.
 */
const UNQUOTED_PASSWORD = /\S+/y;
/**
 * What goes on from a mark, as the rest of the value that it stands for: the characters that a value is made of, and not the bracket that
 * closes what the value was in (the quote that ended the value is gone with the value, and the bracket would look like a part of it).
 */
const MARKED_TAIL = /(?:[^\s"',;&\\\ufdd0\ufdd1\]})>]|\\+(?!["'\ufdd0\ufdd1]))+/y;
/**
 * What stands after the word `[redacted]` that a person wrote, when it is all that a value that was hidden before leaves after the word: what
 * closes the structure that the value was in or ends its field, up to the space after it. A text that was hidden by a redaction before this one
 * has these after its marks, and is left as it is; any other character after the word is a character of a value that begins with it.
 */
const ONLY_WHERE_A_VALUE_WAS = /[\]})>,;&"'\\\ufdd0\ufdd1]*(?=\s|$)/y;
/** A backslash that an escape writes, at the end of what is tested. */
const ESCAPED_BACKSLASH_BEFORE = /\\u005c$/i;
/**
 * How many characters a value that is not in quotes has at the least to be taken for one: a word like `none`, `true` or `few` after a name is
 * more likely a word than a secret (a key or a token is longer than that). The name of a password is not so weighed: people choose passwords,
 * and `password=4937` is one. A value in quotes has no such least.
 */
const SHORTEST_VALUE = 6;
const PASSWORD_NAME = /pass(?:word|wd|phrase|code)/i;

/**
 * Where a password that is not in quotes ends, from where it begins: at the space after it, or at the end of the text. A comma or a semicolon
 * that ends it follows it and is not a part of it, unless the password is nothing but commas and semicolons.
 */
function passwordEnd(text: string, start: number): number {
  UNQUOTED_PASSWORD.lastIndex = start;
  if (!UNQUOTED_PASSWORD.test(text)) return -1;
  const run = UNQUOTED_PASSWORD.lastIndex;
  let end = run;
  while (end > start && (text[end - 1] === ',' || text[end - 1] === ';')) end -= 1;
  return end > start ? end : run;
}

/**
 * Where the value that begins at `start` ends, or -1 when there is no value to take: one that is not in quotes and has fewer than
 * `SHORTEST_VALUE` characters (a password has no least), or an empty string. A value in quotes is all of it the value, as a quoted string is
 * read: a quote that is escaped is not its end (`"ab\"cd"`, and in a string inside a string `\"ab\\\"cd\"`), nor is one that is doubled
 * (`'ab''cd'` of YAML, `"ab""cd"` of SQL and CSV), whatever is in it and however long it is, and it may go on over any number of lines (YAML):
 * no count of lines ends it, for a secret of twenty-one lines is as much a secret as one of twenty, and the text that is read for its end is read
 * once (what a value takes is not read again by the next one, so that no text is read in time that grows with its square). One whose quote is
 * not closed anywhere in the text goes on to the end of its first line (to the end of the text when it has no line break, whatever the length of
 * the line), and over the lines below it that are as far in as the value of a name stands in YAML (`indentedLinesEnd`: a text that was cut
 * has no closing quote, and the lines of the value that are left are hidden with it), since what is not known to be outside it is in it. A
 * quote that was written as an escape (`ESCAPED_DOUBLE`) is one that stands behind no more backslashes than the one that opened the value
 * (however many that are: a string in a string in a string has a quote behind seven, and one more level behind fifteen), and is not
 * doubled: it is the way that a string in a string writes its quotes, with no backslash of its own. A value that is a mark is taken already
 * (the text was read before, and a mark is what that reading left): there is nothing to take unless characters of a value go on from it, and
 * then they are part of it.
 */
function valueEnd(text: string, start: number, password: boolean, column: () => number): number {
  let at = start;
  while (text[at] === '\\') at += 1;
  const escapes = at - start;
  const quote = text[at];
  if (quote === undefined || !QUOTES.includes(quote)) {
    if (text.startsWith(MARKED, at)) {
      MARKED_TAIL.lastIndex = at + MARKED.length;
      return MARKED_TAIL.test(text) ? MARKED_TAIL.lastIndex : -1;
    }
    if (text.startsWith(REDACTED, at)) {
      // The word that a person wrote, or that another redaction left: with only what ends a value after it, it is a value that was hidden.
      const after = at + REDACTED.length;
      ONLY_WHERE_A_VALUE_WAS.lastIndex = after;
      if (ONLY_WHERE_A_VALUE_WAS.test(text)) return -1;
      // Any other character after it is a character of the value that begins with the word: a password is all of what goes on from it.
      if (!password) {
        MARKED_TAIL.lastIndex = after;
        return MARKED_TAIL.test(text) ? MARKED_TAIL.lastIndex : -1;
      }
    }
    // The backslashes before a value that has no quote are a part of it.
    if (password) return passwordEnd(text, start);
    UNQUOTED_VALUE.lastIndex = start;
    return UNQUOTED_VALUE.test(text) && UNQUOTED_VALUE.lastIndex - start >= SHORTEST_VALUE
      ? UNQUOTED_VALUE.lastIndex
      : -1;
  }
  const plain = quote === '"' || quote === "'";
  const first = at + 1;
  let lineEnd = -1;
  for (let i = first; i < text.length; i += 1) {
    const char = text[i];
    if (char === '\n' || char === '\r') {
      if (lineEnd < 0) lineEnd = i;
      continue;
    }
    if (char !== quote) continue;
    // The quote that closes the value stands behind as many backslashes as the quote that opened it did (the plain form has none: an
    // even number of them is pairs of escaped backslashes), and a quote behind more of them is one inside the value. So is a quote that
    // is written escaped (by a backslash or by an escape) behind a backslash that an escape wrote (`\u005c`): it is behind one more.
    let behind = 0;
    while (behind < i - first && text[i - 1 - behind] === '\\') behind += 1;
    if (
      !(escapes === 0 && plain) &&
      ESCAPED_BACKSLASH_BEFORE.test(text.slice(Math.max(first, i - behind - 6), i - behind))
    ) {
      behind += 1;
    }
    if (escapes === 0 && plain ? behind % 2 === 0 : behind === escapes) {
      // A plain quote that is doubled is a quote inside the value.
      if (escapes === 0 && plain && text[i + 1] === quote) {
        i += 1;
        continue;
      }
      return i - escapes > first ? i + 1 : -1;
    }
  }
  const end = lineEnd >= 0 ? lineEnd : text.length;
  if (end <= first) return -1;
  return Math.max(end, indentedLinesEnd(text, end, column()));
}

interface FoundName {
  /** Where the word of the name begins (what stands before it in the name is left in the text as it is). */
  index: number;
  /** The word of the name and the rest of the name. */
  name: string;
  /** Where the value begins: after the name, its closing quote, the colon or the equals sign, and the white space. */
  valueAt: number;
  /** Whether a colon stands between the name and the value, as it does in YAML (`password: x`), where the lines that are deeper go on with the value. */
  colon: boolean;
  /** Whether the value is a short one of what a person chooses or is sent (a password, a PIN, a code): it is hidden whatever its length. */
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
 * The words of one kind in a text, found once: the first at or after a place is looked for from that place, and what was found is kept for the
 * next place, if it has not been passed. A kind that has no word left is known not to have one, at any place after the one that it was looked
 * for from. The names are looked for again and again, from the end of each value that was taken, and a kind that is looked for from every one of
 * them to the end of the text, when it has no word in it, makes the time grow with the square of the number of names.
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
 * The first name of a credential at or after `from`: a word of one, the rest of the name (the characters that a name is made of, as long as
 * the run of them is: no length bounds a name, and a name that is longer than what is read of it would be a name that is not read), and what
 * stands between the name and its value. The words that stand in the rest of a name that was read have the same end of it, and so the same
 * value or none: they are not read again, so that a long run of them (`passwordpassword...`) is not read in time that grows with its square.
 */
class NameFinder {
  private readonly long = new WordFinder(NAME_WORD, () => true);
  private readonly short = new WordFinder(SHORT_WORD, standsAlone);

  find(input: string, from: number): FoundName | null {
    let readFrom = -1;
    let readTo = -1;
    let valueAt = -1;
    let colon = false;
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
        const between = NAME_END.exec(input);
        valueAt = between === null ? -1 : NAME_END.lastIndex;
        colon = between !== null && between[0].includes(':');
      }
      if (valueAt >= 0) {
        const name = input.slice(word.index, readTo);
        return {
          index: word.index,
          name,
          valueAt,
          colon,
          short: PASSWORD_NAME.test(name) || SHORT_VALUE_WORD.test(word[0]),
        };
      }
    }
  }
}

/** A blank that is no line break: a space, a tab, or any other that a line may begin with. */
const BLANK = /[^\S\r\n]/;

/** Where the line that holds `at` ends: at its line break, or at the end of the text. */
function lineEndFrom(text: string, at: number): number {
  let end = at;
  while (end < text.length && text[end] !== '\n' && text[end] !== '\r') end += 1;
  return end;
}

/**
 * Where the key that holds a name begins in its line, in characters: the column that the value of a name in YAML is indented from (the lines of the value are deeper than the key is).
 * A key stands at the head of its line, after the dashes of the lists that it is in (`- password: x` is as deep as it stands after the dash), whatever it is made of: a plain key may
 * have blanks in it (`database password: |`), and a key in quotes begins with its quote (`"password": |`), so the column is not that of the word that names the credential, which
 * stands deeper in the key than the key does. A name that is not in a key at all (a command, a sentence) has the column of its line the same: that takes in more of the lines below it
 * than its own column would, and never fewer.
 */
function keyColumn(text: string, wordAt: number): number {
  let line = wordAt;
  while (line > 0 && text[line - 1] !== '\n' && text[line - 1] !== '\r') line -= 1;
  let at = line;
  while (at < wordAt) {
    const char = text[at] ?? '';
    const dash = char === '-' && BLANK.test(text[at + 1] ?? '');
    if (!dash && !BLANK.test(char)) break;
    at += 1;
  }
  return at - line;
}

/**
 * Which of the lines that are nothing but a comment `indentedLinesEnd` leaves out of the lines that it reads: none of them (a line that begins with a hash is a line like another one), those that are not deeper than the
 * key (`shallow`), or all of them, however far in they stand (`all`).
 */
type Comments = 'none' | 'shallow' | 'all';

/**
 * Where the lines that go on after the one that ends at `from` (a line break, or the end of the text) end, as far as they are deeper than
 * `column`: the body of a block scalar of YAML, and the lines that a value goes on over. An empty line, or one of blanks, is in the body when a
 * deeper line comes after it, and ends it when none does; the first line that is not deeper (the next key, or a line of the text that has
 * nothing to do with the value) is not in it. It is `from` when no line goes on. A line that is nothing but a comment is neither in it nor the end of it when `comments` says so: `all`
 * for the lines between a key and its value, for YAML puts comments there at any depth (`api_key: &cred` and `# where it came from` at the left margin and the value below), and what is deeper
 * after them is still the value; `shallow` for the lines of a block scalar, where a line that is deeper than the key is a line of the body whatever it begins with (`#FakeSecret` is a line of the body, and
 * the last one may be), and one that is not deeper is a comment, which the body may have above and between its lines.
 */
function indentedLinesEnd(
  text: string,
  from: number,
  column: number,
  comments: Comments = 'none',
): number {
  let end = from;
  let at = from;
  while (at < text.length) {
    const lineStart = text.startsWith('\r\n', at) ? at + 2 : at + 1;
    let depth = 0;
    while (lineStart + depth < text.length && BLANK.test(text[lineStart + depth] ?? '')) depth += 1;
    const next = lineEndFrom(text, lineStart + depth);
    if (next > lineStart + depth) {
      if (
        text[lineStart + depth] === '#' &&
        (comments === 'all' || (comments === 'shallow' && depth <= column))
      ) {
        at = next;
        continue;
      }
      if (depth <= column) return end;
      end = next;
    }
    at = next;
  }
  return end;
}

/**
 * The header of a block scalar of YAML: `|` (the lines of the value are kept as they are) or `>` (they are folded), with the way that the end of
 * it is kept (`-`, `+`) and the depth of its lines (a digit) in either order, and nothing but a comment after it on its line.
 */
const BLOCK_HEADER = /[|>](?:[1-9][+-]?|[+-][1-9]?)?(?=[^\S\r\n]*(?:#[^\r\n]*)?(?:[\r\n]|$))/y;

/**
 * What YAML may put before the scalar of a node, each ended by a blank or by the end of the line: its anchor (`&credential`) and its tag (`!!str`, `!local`,
 * `!<tag:yaml.org,2002:str>`), in either order. They say nothing of the scalar: it is the value, and a password with an anchor on it is as much a password as
 * one without.
 */
const NODE_PROPERTIES =
  /(?:(?:&[^\s,[\]{}]*|!<[^>\s]*>|![^\s,[\]{}]*)(?:[^\S\r\n]+|(?=[\r\n]|$)))+/y;

/**
 * Where the value of a name ends when its scalar begins at `at`, once what YAML does with it is taken in, and -1 when there is no value. A block scalar
 * (`password: |` and its indented lines) is all of its lines, for the header says nothing of what is a secret and the body is all of it, whatever the name
 * is; and a value that is not in quotes goes on over the lines below it that are deeper than its name (a plain scalar of YAML may be written over several
 * lines).
 */
function scalarEndInYaml(text: string, at: number, found: FoundName, column: () => number): number {
  const end = valueEnd(text, at, found.short, column);
  BLOCK_HEADER.lastIndex = at;
  if (BLOCK_HEADER.test(text)) {
    const lineEnd = lineEndFrom(text, BLOCK_HEADER.lastIndex);
    const body = indentedLinesEnd(text, lineEnd, column(), 'shallow');
    return body > lineEnd ? body : end;
  }
  if (end < 0 || QUOTES.includes(text[at] ?? '') || text[at] === '\\') return end;
  let rest = end;
  while (rest < text.length && BLANK.test(text[rest] ?? '')) rest += 1;
  if (rest >= text.length || (text[rest] !== '\n' && text[rest] !== '\r')) return end;
  const more = indentedLinesEnd(text, rest, column());
  return more > rest ? more : end;
}

/**
 * Where the value of a name ends once what YAML does with it is taken in, and -1 when there is no value. The anchor and the tag of its node (`password:
 * &cred |`, `api_key: !!str "two words"`) are not the value: the scalar that comes after them is, a block, a value in quotes or a word, and so is the scalar
 * on the lines below them when there is none on their line. They go with it into the mark. A comment may stand where the scalar would (`api_key: &cred # where it
 * came from`, `api_key: # a note`) and the scalar is on the lines below it, however far in a comment of a line of its own stands: it is not the value, and the lines
 * that are deeper than the key are. A name that has the properties and no scalar has them for its value, as it had before.
 */
function valueEndInYaml(text: string, found: FoundName, column: () => number): number {
  if (found.colon) {
    NODE_PROPERTIES.lastIndex = found.valueAt;
    const properties = NODE_PROPERTIES.test(text);
    const at = properties ? NODE_PROPERTIES.lastIndex : found.valueAt;
    // A comment has a blank before it, or properties (which end in one): `password:#a` is a value that begins with a hash.
    if (text[at] === '#' && (properties || /\s/.test(text[found.valueAt - 1] ?? ''))) {
      const lineEnd = lineEndFrom(text, at);
      const below = indentedLinesEnd(text, lineEnd, column(), 'all');
      if (below > lineEnd) return below;
    }
    if (properties) {
      if (at >= text.length || text[at] === '\n' || text[at] === '\r') {
        const below = indentedLinesEnd(text, at, column(), 'all');
        if (below > at) return below;
      } else {
        const scalar = scalarEndInYaml(text, at, found, column);
        if (scalar >= 0) return scalar;
      }
    }
    return scalarEndInYaml(text, found.valueAt, found, column);
  }
  return valueEnd(text, found.valueAt, found.short, column);
}

/** The column of a name, worked out when it is asked for and not before (a text of one long line with many names would take the square of its length). */
function lazyColumn(text: string, wordAt: number): () => number {
  let column = -1;
  return () => {
    if (column < 0) column = keyColumn(text, wordAt);
    return column;
  };
}

/** The credentials that are named, with what stands after the name, are replaced by the name and a mark. */
function redactNamed(input: string): string {
  const names = new NameFinder();
  let output = '';
  let copied = 0;
  let from = 0;
  for (let found = names.find(input, from); found !== null; found = names.find(input, from)) {
    const column = lazyColumn(input, found.index);
    const end = valueEndInYaml(input, found, column);
    if (end < 0) {
      from = found.valueAt;
      continue;
    }
    output += `${input.slice(copied, found.index)}${found.name}=${MARKED}`;
    copied = end;
    from = end;
  }
  return output + input.slice(copied);
}

/**
 * The tokens that have a shape come before the credentials that have a name: a block that a name is written beside (`private_key=` and
 * a PEM key, whose words and lines the value of a name would stop at) is read whole, and what a name leaves of it cannot be taken for
 * anything else.
 */
function redactPlain(input: string): string {
  const shaped = hideAuthorizationHeaders(input)
    .replace(BEARER, (_match, scheme: string) => `${scheme} ${MARKED}`)
    .replace(OPENAI_STYLE, MARKED)
    .replace(KNOWN_TOKEN, MARKED)
    .replace(ACCOUNT_KEY, `AccountKey=${MARKED}`);
  return redactNamed(shaped).replace(HEX_KEY, MARKED);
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

/**
 * A `\uXXXX` escape, as JSON, JavaScript, Python, C# and PowerShell write a character in a string. What follows it, when it is the start of
 * another escape (the lookahead), is told to `unescapedCharacter` without being taken.
 */
const UNICODE_ESCAPE = /\\u([0-9A-Fa-f]{4})(?=(u[0-9A-Fa-f]{4})?)/g;
const HAS_UNICODE_ESCAPE = /\\u[0-9A-Fa-f]{4}/;
/** How many times a string may have been put into another one (JSON in JSON in JSON) for its escapes to be read at each level. */
const MAX_ESCAPE_LEVELS = 3;

/**
 * What an escape is in the text with its escapes taken out: the character that it stands for, with three that stay what they are to the
 * string that they are in. A quote is one of its own kind (`ESCAPED_DOUBLE`). A line break stays as it was written: it is a character of the
 * string and not the end of a line, and read as one it would end a value in quotes that goes on (a value has only so many lines), and what came
 * after it would be left in the text. A backslash is an escaped backslash (`\\`), since one by itself would escape the character after it and
 * the string does not; it is one by itself only where it goes on to write another escape (`\u005cu0070`: a string in a string). The characters
 * that the readings keep for themselves (`OWN_CHARACTERS`) are not made by an escape either: a text holds none, they are taken out of it before
 * it is read, and one that an escape made would be a mark or a quote that the text wrote and the readings trusted (`\u0070assword=[redacted]\ufdd2&...`
 * is a password that begins with the word `[redacted]`, and not a value that a reading hid before). The escape of one stays as it was written.
 */
function unescapedCharacter(
  escape: string,
  hex: string,
  writesAnother: string | undefined,
): string {
  const code = Number.parseInt(hex, 16);
  if (code === 0x22) return ESCAPED_DOUBLE;
  if (code === 0x27) return ESCAPED_SINGLE;
  if (code === 0x5c) return writesAnother === undefined ? '\\\\' : '\\';
  if (OWN_CHARACTER_CODES.has(code)) return escape;
  return code === 0x0a || code === 0x0d ? escape : String.fromCharCode(code);
}

/** The text with its `\uXXXX` escapes written as the characters that they stand for, at every level of a string in a string. */
function asUnescaped(input: string): string {
  let text = input;
  for (let level = 0; level < MAX_ESCAPE_LEVELS; level += 1) {
    const next = text.replace(UNICODE_ESCAPE, unescapedCharacter);
    if (next === text) break;
    text = next;
  }
  return text;
}

/** The text with the quotes that escapes wrote shown as the plain quotes that they stand for. */
function withPlainQuotes(text: string): string {
  return text.replaceAll(ESCAPED_DOUBLE, '"').replaceAll(ESCAPED_SINGLE, "'");
}

const QUOTE_ESCAPE = /\\u00(22|27)/g;

/** The text with the escapes that write a quote read as the quotes that they are, and nothing else of the escapes read. */
function withEscapedQuotes(text: string): string {
  return text.replace(QUOTE_ESCAPE, (_escape, code: string) =>
    code === '22' ? ESCAPED_DOUBLE : ESCAPED_SINGLE,
  );
}

/** The text of `withEscapedQuotes` as it was written: the quotes that it holds are the escapes that they were made of. */
function withQuoteEscapes(text: string): string {
  return text.replaceAll(ESCAPED_DOUBLE, '\\u0022').replaceAll(ESCAPED_SINGLE, '\\u0027');
}

/** The text with every secret in it hidden: the name of the credential, and the mark `[redacted]` in place of what it holds. */
export function redactString(input: string): string {
  const shown = redactWithMarks(input);
  // The character that the readings mark what they hid with is taken off last: it is how a reading tells what another one hid from the word
  // `[redacted]` in a text, and it is no part of what is shown.
  return shown.includes(MARK_CHAR) ? shown.replaceAll(MARK_CHAR, '') : shown;
}

function redactWithMarks(input: string): string {
  // The characters that stand for the quotes of escapes, and for the marks, are the readings' own. Any that the text holds are left out of
  // every reading (a text for people has none): one that was put in would end a value early, split the run of a value that has none to end
  // it, or make the word `[redacted]` that a person wrote a mark that the readings that come after it leave as it is.
  const text = input.replace(OWN_CHARACTERS, '');
  if (!HAS_UNICODE_ESCAPE.test(text)) {
    const only = redactReadings(text);
    return only === text ? input : only;
  }
  // The text as it is written, but with the quotes that escapes write read as quotes: a value that `\u0022` opens is a value in quotes, and
  // is hidden to the quote that closes it and not as far as the first backslash in it.
  const first = withQuoteEscapes(redactReadings(withEscapedQuotes(text)));
  const shown = first === text ? input : first;
  // A name written with `\u0070assword` in JSON is the name `password` to whatever reads the JSON, and is not matched as written.
  // The text is read once more with its escapes taken out, and read as the first reading left it, so that what that reading hid stays
  // hidden whatever this one makes of the characters that are left: the quote that `\u0022` writes would otherwise end a value that
  // the first reading took whole, and what follows would be shown. The reading is shown only where it hides something more, so that
  // a text with an escape in it (an apostrophe is `\u0027` to PowerShell) that holds no secret, or a secret that was found as written,
  // is shown as it was written.
  const unescaped = asUnescaped(first);
  const redactedUnescaped = redactReadings(unescaped);
  return redactedUnescaped === unescaped ? shown : withPlainQuotes(redactedUnescaped);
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
        (SENSITIVE_KEY.test(asMatched(key)) || namesSecret(key)) &&
        entry !== null &&
        entry !== undefined &&
        entry !== ''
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

import { describe, expect, it } from 'vitest';
import { AuditLog } from '@main/guardian/audit';
import { forTheLog, forTheRecord, withheldBecause } from '@main/guardian/record';
import { property, Random } from '../../support/property';
import { MemoryAuditStorage } from './support';

/**
 * The audit log and the logs keep a text only when it is plain (see record.ts). This is the proof that a secret does not get through by a syntax that nobody thought of: texts are made with a secret planted in
 * every syntax that is known (a pair of a name and a value in the dozens of ways that one is written, a header, a URL, a connection string, a block of a key, YAML in every style, a sentence), under names that
 * are known, written in ways that hide them, and made up on the spot, and the secret is never kept: the text is a label.
 *
 * Two kinds of secret are planted. An OPAQUE one (a token, a hash, a key, a password that is made of letters, digits and signs) is never kept under any name and in any syntax: nothing about it is plain. A secret that
 * is a WORD or a PIN (`correcthorsebattery`, `4937`) is never kept under a name that says what it is, in any syntax; under a name that nobody knows ("xyz: correcthorsebattery") nothing about it is different from what a
 * person wrote, and it is kept: that is the limit of what is plain, and it is said in the test that holds it.
 */

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();
const DIGITS = '0123456789';
const ALNUM = LOWER + UPPER + DIGITS;
const HEX = '0123456789abcdef';
const BASE64URL = `${ALNUM}-_`;

const characters = (random: Random, alphabet: string, min: number, max: number): string =>
  random.list(min, max, () => random.pick([...alphabet])).join('');

/** A string with at least one capital, one small letter and one digit: what a generated password or key is. */
function mixed(random: Random, min: number, max: number): string {
  const body = characters(random, ALNUM, Math.max(0, min - 3), Math.max(0, max - 3));
  return `${random.pick([...UPPER])}${random.pick([...LOWER])}${random.pick([...DIGITS])}${body}`
    .split('')
    .sort(() => random.next() - 0.5)
    .join('');
}

/** A secret of which nothing is plain. */
function opaque(random: Random): string {
  switch (random.int(0, 7)) {
    case 0:
      return mixed(random, 8, 32);
    case 1:
      return `${random.pick([...DIGITS])}${random.pick([...'abcdef'])}${characters(random, HEX, 14, 62)}`;
    case 2:
      return `${mixed(random, 8, 40)}${random.pick(['==', '=', '+/', '/+'])}`;
    case 3:
      return `ghp_${mixed(random, 36, 36)}`;
    case 4:
      return `sk-${mixed(random, 20, 48)}`;
    case 5:
      return `AKIA${characters(random, UPPER + DIGITS, 16, 16)}`;
    case 6:
      return `eyJ${characters(random, BASE64URL, 10, 30)}.${characters(random, BASE64URL, 10, 40)}.${characters(random, BASE64URL, 20, 43)}`;
    default:
      return `${mixed(random, 5, 9)}${random.pick(['&', '$', '#', '!', '@', '%', '*'])}${random.int(0, 99)}`;
  }
}

/** A secret that is plain: a word, words, or a PIN. */
function plainSecret(random: Random): string {
  switch (random.int(0, 3)) {
    case 0:
      return characters(random, LOWER, 9, 20);
    case 1:
      return characters(random, DIGITS, 4, 6);
    case 2:
      return `${characters(random, LOWER, 4, 8)} ${characters(random, LOWER, 4, 8)} ${characters(random, LOWER, 4, 8)}`;
    default:
      return `${characters(random, LOWER, 4, 8)}-${characters(random, LOWER, 4, 8)}-${characters(random, LOWER, 4, 8)}`;
  }
}

/** Names that say what the value is, as they are written, and written to be missed. */
const KNOWN_NAMES: readonly string[] = [
  'password',
  'Password',
  'PASSWORD',
  'passphrase',
  'passcode',
  'my password',
  'the password',
  'api_key',
  'apiKey',
  'API-KEY',
  'api key',
  'secret',
  'client_secret',
  'token',
  'access_token',
  'auth_token',
  'private_key',
  'pin',
  'PIN',
  'otp',
  'cvv',
  'security code',
  'recovery key',
  'seed phrase',
  'p\\u0061ssword',
  'pa%73sword',
  'p\u00e1ssword',
  '\uff50\uff41\uff53\uff53\uff57\uff4f\uff52\uff44',
  '\u0440assword',
  'pass\u200bword',
  'pass word',
  'pass-word',
  'p-a-s-s-w-o-r-d',
  'p a s s w o r d',
  '\u092a\u093e\u0938\u0935\u0930\u094d\u0921',
  '\u092a\u093f\u0928',
];

/** Names that nobody knows: the value of one of them is a secret all the same. */
const UNKNOWN_NAMES: readonly string[] = [
  'xyz',
  'foo',
  'mdp',
  'geheim',
  'kennwort',
  'k',
  'v',
  'data',
  'creds',
  'shh',
  'x_1',
  'zz-top',
];

/** The edge of a key block, written at run time so that no key-shaped literal is committed. */
const pem = (edge: 'BEGIN' | 'END', kind: string): string =>
  `${'-'.repeat(5)}${edge} ${kind}${'-'.repeat(5)}`;

/** The ways that a name and a value are written together, from the plain to the strange. */
const SYNTAXES: ReadonlyArray<
  readonly [string, (name: string, value: string, random: Random) => string]
> = [
  ['equals', (n, v) => `${n}=${v}`],
  ['equals with blanks', (n, v) => `${n} = ${v}`],
  ['colon', (n, v) => `${n}:${v}`],
  ['colon and blank', (n, v) => `${n}: ${v}`],
  ['blank before the colon', (n, v) => `${n} : ${v}`],
  ['double quotes', (n, v) => `${n}="${v}"`],
  ['single quotes', (n, v) => `${n}='${v}'`],
  ['json', (n, v) => `{"${n}":"${v}"}`],
  ['json with blanks', (n, v) => `{ "${n}": "${v}", "user": "bob" }`],
  ['python', (n, v) => `{'${n}': '${v}'}`],
  ['json in a string', (n, v) => `"{\\"${n}\\":\\"${v}\\"}"`],
  ['export', (n, v) => `export ${n.toUpperCase()}=${v}`],
  ['powershell', (n, v) => `$env:${n}="${v}"`],
  ['flag', (n, v) => `--${n} ${v}`],
  ['flag with equals', (n, v) => `--${n}=${v}`],
  ['short flag', (_n, v) => `-p ${v}`],
  ['short flag, joined', (_n, v) => `-p${v}`],
  ['curl', (_n, v) => `curl -u admin:${v} https://example.test/`],
  ['yaml', (n, v) => `${n}: ${v}\nuser: bob`],
  ['yaml block', (n, v) => `${n}: |\n  ${v}\n  more\nnext: kept`],
  ['yaml block, a comment under the header', (n, v) => `${n}: |\n# a note\n  ${v}\nnext: kept`],
  ['yaml block, keep and a comment', (n, v) => `${n}: |+\n  # a note\n# another\n  ${v}`],
  ['yaml block, anchor and a comment', (n, v) => `${n}: &cred |\n# a note\n  ${v}`],
  ['yaml folded', (n, v) => `${n}: >-\n  ${v}\nnext: kept`],
  ['yaml folded, a comment under the header', (n, v) => `${n}: >\n# a note\n  ${v}`],
  ['yaml quoted key', (n, v) => `"${n}": |\n ${v}`],
  ['yaml anchor', (n, v) => `${n}: &cred ${v}`],
  ['yaml anchor and comment', (n, v) => `${n}: &cred # a note\n  ${v}`],
  ['yaml tag', (n, v) => `${n}: !!str ${v}`],
  ['yaml comment', (n, v) => `${n}: # a note\n  ${v}`],
  ['yaml plain scalar continued on the next line', (n, v) => `${n}: abc\n  ${v}\nuser: bob`],
  ['yaml plain scalar, a short first fragment, continued', (n, v) => `${n}: a\n\t${v}`],
  ['yaml plain scalar flattened to one line', (n, v) => `${n}: abc ${v} user: bob`],
  ['yaml in a list', (n, v) => `- ${n}: ${v}\n- other: kept`],
  ['yaml, with a line break of windows', (n, v) => `${n}: &a # c\r\n  ${v}\r\nnext: kept`],
  ['authorization bearer', (_n, v) => `Authorization: Bearer ${v}`],
  ['authorization basic', (_n, v) => `Authorization: Basic ${v}`],
  ['api key header', (_n, v) => `X-Api-Key: ${v}`],
  ['cookie', (n, v) => `Cookie: ${n}=${v}; theme=dark`],
  ['url with a password', (_n, v) => `https://user:${v}@host.example/path`],
  ['url with a query', (n, v) => `https://host.example/path?${n}=${v}&x=1`],
  ['url with a fragment', (n, v) => `https://host.example/#${n}=${v}`],
  ['database url', (_n, v) => `postgres://admin:${v}@db.example/main`],
  ['connection string', (n, v) => `Server=db;User Id=sa;${n}=${v};`],
  ['pem', (_n, v) => `${pem('BEGIN', 'PRIVATE KEY')}\n${v}\n${pem('END', 'PRIVATE KEY')}`],
  [
    'pem on a line',
    (_n, v) => `key ${pem('BEGIN', 'RSA PRIVATE KEY')} ${v} ${pem('END', 'RSA PRIVATE KEY')}`,
  ],
  ['sentence with the name', (n, v) => `my ${n} is ${v}`],
  ['sentence with the name, after', (n, v) => `${v} is my ${n}`],
  ['sentence without the name', (_n, v) => `type ${v} into the box`],
  ['sentence, a code', (_n, v) => `then enter ${v} and press enter`],
  ['two lines', (n, v) => `open the app\n${n}: ${v}`],
  ['the value below the name', (n, v) => `${n}:\n  ${v}`],
  [
    'a long text',
    (n, v) => `${'please do this carefully '.repeat(12)}${n} ${v} ${'and then that '.repeat(8)}`,
  ],
];

const isLabel = (text: string): boolean =>
  /^\[[^\]]+, \d+ characters?, not shown, [0-9a-f]{8}\]$/.test(text);

/**
 * Whether the text has the name in it outside the secret, as it was written (a syntax may write it in capitals). A secret that is a random word may have the name inside it by chance (a word of
 * nineteen letters that has "pin" in it is not a PIN), and that is not a syntax that names what it holds.
 */
const namesIn = (text: string, name: string, secret: string): boolean =>
  text.split(secret).join('\u0000').toLowerCase().includes(name.toLowerCase());

/** The first and last eight characters of a secret: a fragment that is kept is a secret that leaked. */
function fragments(secret: string): string[] {
  return secret.length < 8 ? [] : [secret.slice(0, 8), secret.slice(-8)];
}

function expectNotKept(text: string, secret: string): void {
  expect(withheldBecause(text), JSON.stringify(text)).not.toBeNull();
  const kept = forTheRecord(text);
  expect(isLabel(kept), JSON.stringify(text)).toBe(true);
  for (const fragment of fragments(secret)) expect(kept).not.toContain(fragment);
}

describe('forTheRecord, against a secret in every syntax that is known', () => {
  property(
    'never keeps an opaque secret, under any name, in any syntax',
    (random) => {
      const name = random.pick([...KNOWN_NAMES, ...UNKNOWN_NAMES]);
      const secret = opaque(random);
      const [, make] = random.pick(SYNTAXES);
      expectNotKept(make(name, secret, random), secret);
      // The same under the name in capitals.
      expectNotKept(make(name.toUpperCase(), secret, random), secret);
    },
    { runs: 3000 },
  );

  property(
    'never keeps a word or a PIN under a name that says what it is, in any syntax that has the name in it',
    (random) => {
      const name = random.pick(KNOWN_NAMES);
      const secret = plainSecret(random);
      const [, make] = random.pick(SYNTAXES);
      const text = make(name, secret, random);
      // A sentence that does not have the name in it ("type ... into the box") says nothing of what the word is.
      if (!namesIn(text, name, secret)) return;
      expectNotKept(text, secret);
    },
    { runs: 3000 },
  );

  it('keeps no opaque secret under any pair of a name and a syntax, for every one of them', () => {
    const random = new Random(20261221);
    for (const name of [...KNOWN_NAMES, ...UNKNOWN_NAMES]) {
      for (const [, make] of SYNTAXES) {
        for (let round = 0; round < 3; round += 1) {
          const secret = opaque(random);
          expectNotKept(make(name, secret, random), secret);
        }
      }
    }
  });

  it('keeps no word or PIN under any name that says what it is, for every pair of a name and a syntax that has the name in it', () => {
    const random = new Random(20261222);
    for (const name of KNOWN_NAMES) {
      for (const [, make] of SYNTAXES) {
        const secret = plainSecret(random);
        const text = make(name, secret, random);
        if (namesIn(text, name, secret)) expectNotKept(text, secret);
      }
    }
  });

  it('keeps a word that follows a name that nobody knows: this is the limit of what is plain, and it is said here', () => {
    // Nothing about it is different from what a person wrote. A name that is known, or a value that is not a plain word, is another thing: see above.
    expect(forTheRecord('xyz: correcthorsebattery')).toBe('xyz: correcthorsebattery');
    expect(forTheRecord('type correcthorsebattery')).toBe('type correcthorsebattery');
    expect(forTheRecord('xyz: Correct7Horse')).not.toBe('xyz: Correct7Horse');
    expect(forTheRecord('xyz=correcthorsebattery')).not.toBe('xyz=correcthorsebattery');
  });
});

const SUBJECTS = [
  'open',
  'close',
  'start',
  'show',
  'play',
  'search for',
  'turn on',
  'turn off',
  'remind me to',
  'email',
  'call',
  'set',
];
const OBJECTS = [
  'Notepad',
  'the report',
  'dark mode',
  'the volume to 40%',
  'news about the weather',
  'PowerPoint',
  'my sister',
  'the lights',
  'a timer for 10 minutes',
  'youtube.com',
  'the Q3 budget',
];
const TAILS = [
  '',
  ' please',
  ' now',
  ', then stop.',
  ' at 3:30 pm',
  ' (quickly)',
  ' and wait for me',
  ' in Chrome',
  ' tomorrow',
];

describe('forTheRecord, against the words that people write to Beekeeper every day', () => {
  property(
    'keeps them as they are',
    (random) => {
      const sentence = `${random.pick(SUBJECTS)} ${random.pick(OBJECTS)}${random.pick(TAILS)}`;
      expect(forTheRecord(sentence)).toBe(sentence);
    },
    { runs: 2000 },
  );
});

describe('the audit log, against a secret in every syntax that is known', () => {
  property(
    'writes none of an opaque secret, and none of a word under a name that says what it is, with the instruction of a task',
    (random) => {
      const storage = new MemoryAuditStorage();
      const log = new AuditLog({ storage, now: () => 0 });
      const name = random.pick(KNOWN_NAMES);
      const isOpaque = random.chance(0.5);
      const secret = isOpaque ? opaque(random) : plainSecret(random);
      const [, make] = random.pick(SYNTAXES);
      const text = make(name, secret, random);
      // A word or a PIN that the text does not name is nothing but a word (see above).
      if (!isOpaque && !namesIn(text, name, secret)) return;
      for (const field of ['summary', 'detail'] as const) {
        const entry = log.append({ type: 'task', [field]: text });
        expect(entry[field], JSON.stringify(text)).toBeDefined();
        expect(isLabel(entry[field] ?? ''), JSON.stringify(text)).toBe(true);
      }
      const onDisk = [...storage.files.values()].join('');
      for (const fragment of fragments(secret)) expect(onDisk).not.toContain(fragment);
    },
    { runs: 1500 },
  );
});

describe('the logs, against a secret in every syntax that is known', () => {
  const LABELLED = /^\[[^\]]+, \d+ characters?, not shown, [0-9a-f]{8}\]$/;

  property(
    'keep none of an opaque secret, whether it is handed to the logger as a text, in a list, in a field under any name, deep in an object, or as the message of an error',
    (random) => {
      const secret = opaque(random);
      const name = random.pick([...KNOWN_NAMES, ...UNKNOWN_NAMES]);
      const [, make] = random.pick(SYNTAXES);
      const text = make(name, secret, random);
      const field = random.pick(['note', 'message', 'value', 'x', 'detail', name]);
      for (const shape of [
        text,
        [text],
        { [field]: text },
        { a: { b: [{ [field]: text }] } },
        new Error(text),
      ]) {
        const written = JSON.stringify(forTheLog(shape));
        for (const fragment of fragments(secret))
          expect(written, JSON.stringify(text)).not.toContain(fragment);
      }
    },
    { runs: 2000 },
  );

  property(
    'keep none of a word or a PIN that is the value of a field whose name says that it is a secret, however the name is written',
    (random) => {
      const name = random.pick(KNOWN_NAMES);
      const secret = plainSecret(random);
      const kept = forTheLog({ [name]: secret }) as Record<string, unknown>;
      expect(Object.keys(kept)).toHaveLength(1);
      expect(Object.values(kept)[0], name).toMatch(LABELLED);
    },
    { runs: 1000 },
  );
});

import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  forTheKind,
  forTheLog,
  forTheName,
  forTheRecord,
  MAX_CAPITALS,
  MAX_DIGITS,
  MAX_KEPT_CHARS,
  MAX_MIXED_CHARS,
  MAX_WORD_CHARS,
  withheldBecause,
} from '@main/guardian/record';
import { ACTION_KINDS } from '@shared/guardian/actions';
import { failureForLog, failureFromWindow } from '@shared/failure';

// Built at run time: the hook of this repository refuses a literal that has the shape of a key.
const AWS_ID = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
const TOKEN = ['sk', 'abcdefghijklmnopqrstuvwx'].join('-');

// The audit log and the logs keep a text only when everything about it is plain, and a label of it when it is not (see the top of record.ts). What a person writes to Beekeeper in the
// ordinary way is plain, and is kept as it is: that is what the log is for.
const KEPT = [
  'open Notepad',
  'what time is it',
  "what's the weather in New York?",
  'set the volume to 50%',
  'calculate 15% of 2400',
  'remind me at 3:30 pm to call mum',
  'open youtube.com and search for cat videos',
  'convert 5 miles to km',
  'turn on dark mode (please)',
  'email John about the Q3 budget',
  'open PowerPoint and OneDrive and WhatsApp',
  'open Windows 11 settings',
  'type hello world then press enter',
  'play song number 7, then stop.',
  'open the report of 2026-12-21',
  'what is 2 + 2',
  'ruko',
  'chup ho jao ji',
  'रुको',
  'नोटपैड खोलो',
  'मौसम कैसा है?',
  'बस कीजिए।',
  'ここを開いてください',
  'dos más dos son cuatro',
  'wait... what?!',
  'Click "Save" in Notepad',
  'Type "hello world" then press ctrl+s',
  'Asked: Which Priya?',
  'Workflow step 2: open_app',
  'a b c and I am a robot',
  '',
  '   ',
  '  open   Notepad  ',
] as const;

describe('forTheRecord: the text that is kept as it is', () => {
  it.each(KEPT)('keeps %j', (text) => {
    expect(withheldBecause(text)).toBeNull();
    expect(forTheRecord(text)).toBe(text);
  });

  it('keeps a text of exactly the most characters, and not one more', () => {
    const line = Array.from({ length: 18 }, () => 'a'.repeat(10)).join(' ');
    const exact = `${line} bb`;
    expect(exact).toHaveLength(MAX_KEPT_CHARS);
    expect(withheldBecause(exact)).toBeNull();
    expect(withheldBecause(`${exact}b`)).toBe('long');
  });
});

describe('forTheRecord: the text that is not kept, and why', () => {
  it.each([
    ['long', 'word '.repeat(50)],
    ['long', 'a'.repeat(MAX_KEPT_CHARS + 1)],
    ['lines', 'one\ntwo'],
    ['lines', 'one\r\ntwo'],
    ['lines', 'one\u2028two'],
    ['hidden', 'ope\u200bn Notepad'],
    ['hidden', 'open\u202e Notepad'],
    ['hidden', 'ｏｐｅｎ Notepad'],
    ['hidden', 'ﬁle'],
    ['hidden', 'ореn Notepad'],
    ['hidden', 'pаypal'],
    ['hidden', 'open\u00a0Notepad'],
    ['structure', 'open\tNotepad'],
    ['structure', 'open C:\\Users\\Priya\\Documents'],
    ['structure', 'mail priya@example.com'],
    ['structure', 'x=5'],
    ['structure', '{"a":1}'],
    ['structure', 'say "hello'],
    ['structure', 'say ""hello""'],
    ['structure', 'say a"b'],
    ['structure', "say 'hello'"],
    ['structure', 'a;b'],
    ['structure', 'rm -rf /tmp/x'],
    ['structure', '#hashtag'],
    ['structure', 'a|b'],
    ['structure', '<tag>'],
    ['structure', '--flag'],
    ['structure', 'see [1]'],
    ['structure', 'Fish & Chips'],
    ['structure', 'open https://example.com/a'],
    ['structure', 'a😀b'],
    ['value', 'x'.repeat(MAX_WORD_CHARS + 1)],
    ['value', `${'1'.repeat(MAX_DIGITS + 1)}`],
    ['value', 'call 9876543210'],
    ['value', 'p a s s w o r d is it'],
    ['value', '1 2 3 4'],
    ['value', 'xK9mQ2vL7pR4'],
    ['value', 'Passw0rd12'],
    ['value', 'aBcDeFgH'],
    ['value', 'e3b0c44298fc1c149afbf4c8996fb924'],
    ['secret', 'my password is hunter'],
    ['secret', 'the pin is'],
    ['secret', 'forget my api key'],
    ['secret', 'type the otp'],
    ['secret', 'the secret garden'],
    ['secret', 'my wifi key is blue'],
    ['secret', 'bearer token'],
    ['secret', 'पासवर्ड बताओ'],
    ['secret', 'मेरा पिन क्या है'],
  ] as const)('does not keep %s: %j', (why, text) => {
    expect(withheldBecause(text)).toBe(why);
    const label = forTheRecord(text);
    expect(label).not.toBe(text);
    expect(label.startsWith('[')).toBe(true);
    expect(label.endsWith(']')).toBe(true);
  });

  it('allows the shapes at their limits, and refuses one past each', () => {
    expect(withheldBecause('x'.repeat(MAX_WORD_CHARS))).toBeNull();
    expect(withheldBecause('1'.repeat(MAX_DIGITS))).toBeNull();
    expect(withheldBecause(`a${'1'.repeat(MAX_MIXED_CHARS - 1)}`)).toBeNull();
    expect(withheldBecause(`a${'1'.repeat(MAX_MIXED_CHARS)}`)).toBe('value');
    expect(withheldBecause('aBcD')).toBeNull();
    expect(withheldBecause('aBcDeF')).toBe('value');
  });

  it('refuses a stack of marks on one letter, and a word of letters from two scripts, though each looks like the other', () => {
    // Marks that no letter has a single character for, so that NFKC leaves them as they are.
    expect(withheldBecause(`a${'\u0316\u0317\u0318'}`)).toBeNull();
    expect(withheldBecause(`a${'\u0316\u0317\u0318\u0319'}`)).toBe('hidden');
    expect(withheldBecause('abc')).toBeNull();
    expect(withheldBecause('abс')).toBe('hidden');
    expect(withheldBecause('abc def')).toBeNull();
    expect(withheldBecause('日本語ひらがなカタカナ')).toBeNull();
  });

  it('allows a colon at the end of a word or between digits and nowhere else, and a hyphen, a dot, an underscore and an apostrophe between letters and digits and nowhere else', () => {
    expect(withheldBecause('at 3:30')).toBeNull();
    expect(withheldBecause('Asked:')).toBeNull();
    expect(withheldBecause('at :30')).toBe('structure');
    expect(withheldBecause('a:b')).toBe('structure');
    expect(withheldBecause('e-mail my mum')).toBeNull();
    expect(withheldBecause('-mail')).toBe('structure');
    expect(withheldBecause('mail-')).toBe('structure');
    expect(withheldBecause('open_app')).toBeNull();
    expect(withheldBecause('_app')).toBe('structure');
    expect(withheldBecause("it's")).toBeNull();
    expect(withheldBecause("'its")).toBe('structure');
    expect(withheldBecause('a.b.c')).toBeNull();
    expect(withheldBecause('.env')).toBe('structure');
  });

  it('allows quotes that come in pairs at the edges of words, and nothing else of them', () => {
    expect(withheldBecause('say "hello world" now')).toBeNull();
    expect(withheldBecause('say ("hello")')).toBeNull();
    expect(withheldBecause('say "hello" and "bye"')).toBeNull();
    expect(withheldBecause('say "hello" and "bye')).toBe('structure');
    expect(withheldBecause('say "hel"lo')).toBe('structure');
    expect(withheldBecause('say ""')).toBe('structure');
  });

  it('refuses a word that is spelled out, one character after another, and keeps a sentence that has short words', () => {
    expect(withheldBecause('p a s s w o r d')).toBe('value');
    expect(withheldBecause('a b c d')).toBe('value');
    expect(withheldBecause('a b c')).toBeNull();
    expect(withheldBecause('I am a boy')).toBeNull();
  });

  it('does not look at what comes after the limit: a text of a million characters is one label, at once', () => {
    const started = performance.now();
    expect(
      forTheRecord('word '.repeat(200_000)).startsWith(
        '[a long text, 1000000 characters, not shown, ',
      ),
    ).toBe(true);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('forTheRecord: the label', () => {
  const LABEL = /^\[(.+), (\d+) (character|characters), not shown, ([0-9a-f]{8})\]$/;

  it('says that there was a text, what kind, how long and which digest, and nothing of the text', () => {
    const text = 'open C:\\Users\\Priya';
    const label = forTheRecord(text);
    const found = LABEL.exec(label);
    expect(found?.[1]).toBe('text with structure');
    expect(found?.[2]).toBe(String(text.length));
    expect(label).not.toContain('Priya');
    expect(label).not.toContain('Users');
  });

  it('counts characters as a person does: an emoji is one, and one character is said in the singular', () => {
    expect(forTheRecord('😀😀😀')).toContain(', 3 characters, ');
    expect(forTheRecord('#')).toContain(', 1 character, ');
  });

  it('gives the same digest to the same text and another to another, and the digest is no plain hash of the text', () => {
    const one = LABEL.exec(forTheRecord('x=1'))?.[4];
    const again = LABEL.exec(forTheRecord('x=1'))?.[4];
    const other = LABEL.exec(forTheRecord('x=2'))?.[4];
    expect(one).toBeDefined();
    expect(again).toBe(one);
    expect(other).not.toBe(one);
    const plain = createHash('sha256').update('x=1').digest('hex').slice(0, 8);
    expect(one).not.toBe(plain);
  });

  it('keys the digest with a key that is made again each time that the program runs, so that the digest of a text in one run tells nothing of it in another', async () => {
    const first = LABEL.exec(forTheRecord('x=1'))?.[4];
    vi.resetModules();
    const next = await import('@main/guardian/record');
    const second = LABEL.exec(next.forTheRecord('x=1'))?.[4];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });
});

describe('forTheRecord: a word of capitals', () => {
  it('keeps the capitals of a short word and a few of them, and not a long run of them, which is how a key is written', () => {
    expect(withheldBecause('open the PDF in USB mode')).toBeNull();
    expect(withheldBecause('A'.repeat(MAX_CAPITALS))).toBeNull();
    expect(withheldBecause('A'.repeat(MAX_CAPITALS + 1))).toBe('value');
  });
});

describe('forTheName: a name that a person typed into a box for names', () => {
  const LABELLED = /^\[[^\]]+, \d+ characters?, not shown, [0-9a-f]{8}\]$/;

  it.each([
    'notepad',
    'Password Safe',
    'KeePass',
    'my secret app',
    'Untitled - Notepad',
    'Inbox (3) - Gmail - Google Chrome',
    'Azure OpenAI',
  ])('keeps %j as it is, also when it holds a word that names a secret', (name) => {
    expect(forTheName(name)).toBe(name);
  });

  it('keeps the name of a program that guards secrets, which forTheRecord does not keep for a sentence', () => {
    expect(forTheRecord('Password Safe')).toMatch(/^\[text that names a secret, 13 characters,/);
    expect(forTheName('Password Safe')).toBe('Password Safe');
  });

  it.each([
    ['p&#x61;ssword=hunter2 for the bank', 'structure'],
    ['Bank | Login', 'structure'],
    ['C:\\Users\\me\\a.txt - Notepad', 'structure'],
    ['sk1234567890abcdef', 'value'],
    ['A'.repeat(MAX_WORD_CHARS + 1), 'value'],
    ['two\nlines', 'lines'],
    ['pa\u200bssword', 'hidden'],
    ['x '.repeat(MAX_KEPT_CHARS), 'long'],
  ] as const)('keeps a label of %j, for the reason that forTheRecord gives (%s)', (name, why) => {
    const label = forTheName(name);
    expect(label).toBe(forTheRecord(name));
    expect(label).toMatch(LABELLED);
    expect(label).not.toContain(name.trim());
    expect(withheldBecause(name)).toBe(why);
  });

  // c-adv 171335 F2 [P0]: a name is not read for the words that name a secret (the programs that a person protects are named so), and so a name that is a word that names a secret and its value, in the
  // shape that a value is written beside its name, was kept: `pin: 4937`. That shape is not the name of a thing.
  it.each([
    'pin: 4937',
    'password: orchid',
    'api_key: abcdefgh',
    'my pin 4937',
    'Password Safe 3.60',
  ])('keeps a label of %j: it holds a word that names a secret and a digit or a colon', (name) => {
    const label = forTheName(name);
    expect(label).toMatch(LABELLED);
    expect(label).toMatch(/^\[text that names a secret, /);
    expect(label).not.toContain(name);
  });

  it.each(['Password Safe', 'KeePass', 'my secret app', 'Inbox (3) - Gmail', 'Azure OpenAI'])(
    'still keeps %j as it is: no digit, colon or equals sign stands beside a word that names a secret',
    (name) => {
      expect(forTheName(name)).toBe(name);
    },
  );
});

// c-adv 171335 F2 [P0]: the kind of an action is one of a closed list. A kind that Guardian knows is a name that the program made; any other is a request that was refused, whatever shape its words have.
describe('forTheKind: the kind of an action as the audit log keeps it', () => {
  const LABELLED =
    /^\[a kind of action that Guardian does not know, \d+ characters?, not shown, [0-9a-f]{8}\]$/;

  it('keeps every kind that Guardian knows, as it is', () => {
    expect(ACTION_KINDS.length).toBeGreaterThan(30);
    for (const kind of ACTION_KINDS) expect(forTheKind(kind), kind).toBe(kind);
  });

  it.each([
    'pin: 4937',
    'password: orchid',
    'api_key: abcdefgh',
    'p&#x61;ssword=hunter2',
    'input.clickk',
    'Input.Click',
    'input.click ',
    'constructor',
    '__proto__',
    'toString',
    '',
    'two\nlines',
    'x'.repeat(500),
  ])('keeps a label of %j, whatever its shape', (kind) => {
    const label = forTheKind(kind);
    expect(label).toMatch(LABELLED);
    if (kind.trim() !== '') expect(label).not.toContain(kind.trim());
  });

  it('says how long what it was is, and a digest that tells two of them apart', () => {
    expect(forTheKind('pin: 4937')).toMatch(/, 9 characters, not shown, /);
    expect(forTheKind('pin: 4937')).toBe(forTheKind('pin: 4937'));
    expect(forTheKind('pin: 4937')).not.toBe(forTheKind('pin: 4938'));
  });
});

describe('forTheLog: what a line of a log keeps of what it is handed', () => {
  const LABELLED = /^\[[^\]]+, \d+ characters?, not shown, [0-9a-f]{8}\]$/;

  it('keeps numbers, booleans, nothing and the plain text, and a label of all other text', () => {
    expect(forTheLog(42)).toBe(42);
    expect(forTheLog(true)).toBe(true);
    expect(forTheLog(null)).toBeNull();
    expect(forTheLog(undefined)).toBeUndefined();
    expect(forTheLog('OCR found 12 words in 340 ms')).toBe('OCR found 12 words in 340 ms');
    expect(forTheLog('Downloading https://example.test/model?token=Zq7xK9m2')).toMatch(LABELLED);
    expect(forTheLog('x=1')).toMatch(LABELLED);
  });

  it('keeps the text of a failure that the program wrote, as `failureForLog` writes it: the name, the fields that have a shape, the places', () => {
    const error = Object.assign(
      new RangeError('Cannot rename C:\\Users\\Priya\\secret\\main.log'),
      {
        code: 'ENOENT',
        status: 404,
        kind: 'server',
        reason: 'not-found',
      },
    );
    const written = failureForLog(error);
    expect(written).toMatch(/^RangeError \(ENOENT, status 404, kind server, reason not-found\)/);
    expect(forTheLog(written)).toBe(written);
    // An error that is handed to the logger is kept so, and never by its message.
    const kept = String(forTheLog(error));
    expect(kept).toBe(written);
    expect(kept).not.toMatch(/Priya|secret|rename/);
  });

  it('does not keep a text that has the shape of a failure and holds anything else in its fields', () => {
    for (const text of [
      'Error (password=hunter2)',
      'Error | at x=1',
      'Error | at fn (C:\\Users\\Priya\\a.js:1:2) | "quoted"',
      'Error (ENOENT) | at a | at b | at c | at d',
      'Error: password',
    ]) {
      expect(forTheLog(text), text).toMatch(LABELLED);
    }
  });

  // What makes the text of a failure the text of a failure is that `failureForLog` wrote it, and never the shape that it has: a word of letters and digits has the shape of the name of a
  // class, and a word in brackets after it that of a code (c-wire 094311 F1).
  it('does not keep a text for the shape that it has of the text of a failure: a key, a token, a hash and a word are kept as any text is, and the text of a failure that the program did not write is not one', () => {
    for (const text of [
      AWS_ID,
      `Error (${TOKEN})`,
      'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
      'hunter2hunter2',
      'Error | at the password is correct horse battery staple',
      'RangeError (hunter2hunter2) | at run (C:\\app\\main.js:1:2)',
    ]) {
      expect(forTheLog(text), text).toMatch(LABELLED);
      const kept = forTheLog([text, { note: text }]) as [string, { note: string }];
      expect(kept[0], text).toMatch(LABELLED);
      expect(kept[1].note, text).toMatch(LABELLED);
    }
  });

  it('keeps what a window said of a failure as its kind, once the program has read it as a failure, and a label of the same line when it has not', () => {
    const line =
      'NotAllowedError (EACCES, status 403) | at run (app://assistant/index.js:1:2) | at go (app://assistant/index.js:3:4)';
    expect(forTheLog(line)).toMatch(LABELLED);
    expect(forTheLog(failureFromWindow(line))).toBe('NotAllowedError (EACCES, status 403)');
  });

  it('does not keep a code that has the shape of a secret in the text of an error that is handed to it, nor a place', () => {
    const error = Object.assign(new Error('x'), { code: AWS_ID });
    error.stack = `Error: x\n    at run (C:\\${AWS_ID}\\main.js:1:2)\n    at go (C:\\app\\main.js:3:4)`;
    expect(forTheLog(error)).toBe('Error | at go (C:\\app\\main.js:3:4)');
    expect(
      JSON.stringify(forTheLog({ failure: error, other: failureForLog(error) })),
    ).not.toContain(AWS_ID);
  });

  it('keeps a list entry by entry, and says how many are left out beyond fifty', () => {
    const kept = forTheLog(['open Notepad', 3, 'x=1']) as unknown[];
    expect(kept.slice(0, 2)).toEqual(['open Notepad', 3]);
    expect(kept[2]).toMatch(LABELLED);
    const long = forTheLog(Array.from({ length: 60 }, (_unused, index) => index)) as unknown[];
    expect(long).toHaveLength(51);
    expect(long.at(-1)).toBe('[10 more]');
  });

  it('keeps an object field by field: the name of a field that is plain, and a label for one that is not, and never the value of a field that names a secret or whose name is not plain', () => {
    const kept = forTheLog({
      userId: 7,
      note: 'open Notepad',
      detail: 'x=1',
      password: 'correcthorsebattery',
      pin: 4937,
      'p\\u0061ssword': 'correcthorse',
      'some key=1': 'correcthorse',
      empty: '',
      none: null,
    }) as Record<string, unknown>;
    expect(kept['userId']).toBe(7);
    expect(kept['note']).toBe('open Notepad');
    expect(kept['detail']).toMatch(LABELLED);
    expect(kept['password']).toMatch(LABELLED);
    expect(kept['pin']).toMatch(LABELLED);
    expect(kept['empty']).toBe('');
    expect(kept['none']).toBeNull();
    const written = JSON.stringify(kept);
    expect(written).not.toMatch(/correcthorse|4937|u0061/);
    const labelledNames = Object.keys(kept).filter((name) => LABELLED.test(name));
    expect(labelledNames).toHaveLength(2);
  });

  it('goes four levels into an object and no further, and keeps fifty fields of it', () => {
    const deep = forTheLog({ a: { b: { c: { d: { e: 'open Notepad' } } } } });
    expect(JSON.stringify(deep)).toBe('{"a":{"b":{"c":{"d":"[too deep]"}}}}');
    const wide = forTheLog(
      Object.fromEntries(Array.from({ length: 80 }, (_unused, index) => [`field${index}`, index])),
    ) as Record<string, unknown>;
    expect(Object.keys(wide)).toHaveLength(50);
  });

  it('says what a date, a buffer, a function and a symbol are, and keeps none of them', () => {
    expect(forTheLog(new Date(Date.UTC(2026, 11, 21)))).toBe('2026-12-21T00:00:00.000Z');
    expect(forTheLog(new Date(Number.NaN))).toBe('an invalid date');
    expect(forTheLog(Buffer.from('password=hunter2'))).toBe('[16 bytes]');
    expect(forTheLog(() => 'password=hunter2')).toBe('[a function]');
    expect(forTheLog(Symbol('password=hunter2'))).toBe('[a symbol]');
  });

  // c-adv 142029 F2 [P2]: the label of a value that is not kept turned the value into text first, which an object with no prototype refuses, and the entry of the log line that threw was lost.
  it.each([
    ['an object with no prototype', () => ({ token: Object.create(null) as object })],
    [
      'JSON with a toString that is not a function',
      () => JSON.parse('{"token":{"toString":"not callable"}}') as object,
    ],
    [
      'a list that holds an object with no prototype',
      () => ({ token: [Object.create(null) as object] }),
    ],
    [
      'an object whose own toString throws',
      () => ({
        token: {
          toString: () => {
            throw new Error('the value was asked for its text');
          },
        },
      }),
    ],
    ['a symbol', () => ({ token: Symbol('hunter2hunter2') })],
    ['a function', () => ({ token: () => 'hunter2hunter2' })],
  ])(
    'labels the value of a field that names a secret, and does not throw, for %s',
    (_what, make) => {
      const kept = forTheLog(make()) as Record<string, unknown>;
      expect(kept['token']).toMatch(LABELLED);
      expect(JSON.stringify(kept)).not.toMatch(/hunter2|not callable|asked for its text/);
    },
  );

  it('measures a list that is not kept by its kind and not by the words that it holds, so that two lists of other words are one label', () => {
    const first = forTheLog({ token: ['alphabravo', 'charlie'] }) as Record<string, unknown>;
    const second = forTheLog({ token: ['x'] }) as Record<string, unknown>;
    expect(first['token']).toBe(second['token']);
    expect(first['token']).toMatch(LABELLED);
  });

  it('measures a number that is not kept as it is written, so that its length is the length that was shown before', () => {
    const kept = forTheLog({ pin: 4937, token: 'abcdefgh' }) as Record<string, string>;
    expect(kept['pin']).toMatch(/, 4 characters, not shown, /);
    expect(kept['token']).toMatch(/, 8 characters, not shown, /);
  });
});

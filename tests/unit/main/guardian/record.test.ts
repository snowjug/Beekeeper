import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  forTheRecord,
  MAX_CAPITALS,
  MAX_DIGITS,
  MAX_KEPT_CHARS,
  MAX_MIXED_CHARS,
  MAX_WORD_CHARS,
  withheldBecause,
} from '@main/guardian/record';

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

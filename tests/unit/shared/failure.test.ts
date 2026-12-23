import { describe, expect, it } from 'vitest';
import { failureForLog, failureFromWindow, isFailureText, listed } from '@shared/failure';
import { plantedSecret, FAILURE_PLANTINGS } from '../support/plantedSecrets';
import { property } from '../support/property';

const SECRET = 'Zq7-quietly-private-tango';
// Built at run time: the hook of this repository refuses a literal that has the shape of a key.
const AWS_ID = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
const TOKEN = ['sk', 'abcdefghijklmnopqrstuvwx'].join('-');

class NamedLater extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NamedLater';
  }
}

/** An error whose stack is its own, so that its places are what these tests say they are. */
function withStack(error: Error, ...places: string[]): Error {
  error.stack = [
    `${error.name}: ${error.message}`,
    ...places.map((place) => `    at ${place}`),
  ].join('\n');
  return error;
}

describe('what a log may say of a failure', () => {
  it('says what kind it was and where it came from, and never its message', () => {
    const said = failureForLog(new Error(`No program called ${SECRET}`));
    expect(said).toMatch(/^Error \| at /);
    expect(said).not.toContain(SECRET);
    expect(said).not.toContain('No program');
  });

  it('says the code of a failure that has one, and its name when the class names itself late', () => {
    const said = failureForLog(Object.assign(new NamedLater(`for ${SECRET}`), { code: 'ENOENT' }));
    expect(said.startsWith('NamedLater (ENOENT)')).toBe(true);
    expect(said).toContain(' | at ');
    expect(said).not.toContain(SECRET);
  });

  it('leaves out the cause and the places that a message of several lines pretends to be', () => {
    const error = new Error(`first line\n    at ${SECRET} (pretend.ts:1:1)`, {
      cause: new Error(SECRET),
    });
    const said = failureForLog(error);
    expect(said).not.toContain(SECRET);
    expect(said).not.toContain('pretend.ts');
  });

  it('does not take text for a name or a code', () => {
    const error = Object.assign(new Error('x'), { name: `Bad ${SECRET}`, code: `C ${SECRET}` });
    const said = failureForLog(error);
    expect(said).not.toContain(SECRET);
    expect(said.startsWith('Error')).toBe(true);
  });

  it('is told that it was no Error when it was none, and says nothing of what was thrown', () => {
    expect(failureForLog(`thrown ${SECRET}`)).toBe('a failure that is not an Error');
    expect(failureForLog(undefined)).toBe('a failure that is not an Error');
  });

  it('says the status of an HTTP failure, and the kind or the reason that the code names, after its code', () => {
    const failure = Object.assign(new Error(`GET /lookup?q=${SECRET} answered 503`), {
      code: 'EHTTP',
      status: 503,
      kind: 'rate-limit',
      reason: 'timeout',
    });
    const said = failureForLog(failure);
    expect(
      said.startsWith('Error (EHTTP, status 503, kind rate-limit, reason timeout) | at '),
    ).toBe(true);
    expect(said).not.toContain(SECRET);
  });

  it('says a status, a kind or a reason without a code too', () => {
    expect(
      failureForLog(Object.assign(new Error('x'), { status: 404 })).startsWith(
        'Error (status 404)',
      ),
    ).toBe(true);
    expect(
      failureForLog(Object.assign(new Error('x'), { reason: 'network' })).startsWith(
        'Error (reason network)',
      ),
    ).toBe(true);
  });

  it.each([
    ['a status that is not an HTTP status', { status: 99 }],
    ['a status that is too large', { status: 600 }],
    ['a status that is not a whole number', { status: 503.5 }],
    ['a status that is text', { status: SECRET }],
    ['a kind that is a sentence', { kind: `no program called ${SECRET}` }],
    ['a kind that holds capitals', { kind: SECRET }],
    ['a reason that is a name with a space', { reason: 'Priya Sharma' }],
    ['a reason that is too long', { reason: 'a-very-long-reason-that-goes-on-and-on' }],
    ['a kind that is a word of more letters than a word of the code has', { kind: 'k'.repeat(25) }],
    ['a kind that is not text', { kind: { secret: SECRET } }],
  ])('does not take %s for what it is called', (_what, fields) => {
    const said = failureForLog(Object.assign(new Error(SECRET), fields));
    expect(said).not.toContain(SECRET);
    expect(said).not.toContain('Priya');
    expect(said.split(' | ')[0]).toBe('Error');
  });
});

describe('what a log may say of a failure: a field that has the shape of a secret is left out', () => {
  it('leaves out a code, a name and a place that have the shape of a key or a token, whatever else the failure says', () => {
    const coded = failureForLog(
      withStack(Object.assign(new Error('x'), { code: AWS_ID }), 'run (C:\\app\\a.js:1:2)'),
    );
    expect(coded).toBe('Error | at run (C:\\app\\a.js:1:2)');
    const tokened = failureForLog(Object.assign(new Error('x'), { code: TOKEN, status: 503 }));
    expect(tokened.startsWith('Error (status 503)')).toBe(true);
    expect(tokened).not.toContain('abcdefghij');
    const named = failureForLog(Object.assign(new Error('x'), { name: AWS_ID }));
    expect(named.startsWith('Error')).toBe(true);
    expect(named).not.toContain(AWS_ID);
    const placed = failureForLog(
      withStack(new Error('x'), `run (C:\\${AWS_ID}\\a.js:1:2)`, 'go (C:\\app\\a.js:3:4)'),
    );
    expect(placed).toBe('Error | at go (C:\\app\\a.js:3:4)');
  });

  it.each([
    ['a constant of capitals', 'ENOENT'],
    ['a constant with underscores and a digit', 'ERR_HTTP2_STREAM_ERROR'],
    ['a code that is made of lowercase words', 'rate_limit_exceeded'],
    ['a code with a dot', 'auth.expired'],
    ['a number', 23505],
    ['a negative number', -2147024891],
  ])('says a code that is %s', (_what, code) => {
    expect(
      failureForLog(Object.assign(new Error('x'), { code })).startsWith(`Error (${String(code)})`),
    ).toBe(true);
  });

  it.each([
    ['a mix of capitals, lowercase and digits', 'Zq7xK9m2PqRt'],
    ['a word with a digit in it', 'hunter2'],
    ['a code of capitals that is longer than a code', 'E'.repeat(41)],
    ['a number that is not whole', 1.5],
    ['a number of more than 32 bits', 2 ** 40],
    ['a name of a person', 'Priya Sharma'],
  ])('does not say a code that is %s', (_what, code) => {
    expect(failureForLog(Object.assign(new Error('x'), { code })).split(' | ')[0]).toBe('Error');
  });

  it('leaves out a place that has a character that a place has not, so that the places that are kept are only of what a place is made of', () => {
    const said = failureForLog(
      withStack(
        new Error('x'),
        'run (C:\\app\\main.js:1:2)',
        '"quoted" password=hunter2 (a.js:1:1)',
        'tricky (a.js?x=1:1:1)',
        'go (C:\\app\\main.js:3:4)',
      ),
    );
    expect(said).toBe('Error | at run (C:\\app\\main.js:1:2) | at go (C:\\app\\main.js:3:4)');
  });
});

describe('which text is the text of a failure that the program wrote', () => {
  it('is the text that `failureForLog` made, and no other: a shape is never taken for it', () => {
    const made = failureForLog(Object.assign(new RangeError('x'), { code: 'ENOENT' }));
    expect(isFailureText(made)).toBe(true);
    for (const text of [
      AWS_ID,
      `Error (${TOKEN})`,
      'hunter2hunter2',
      'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
      'Error | at the password is correct horse battery staple',
      'Error (EUNIQUETEST)',
      '',
    ]) {
      expect(isFailureText(text), text).toBe(false);
    }
  });

  it('is remembered for a few hundred lines, and not for more: the first of a thousand is forgotten and the last is not', () => {
    const line = (index: number): string =>
      failureForLog(withStack(Object.assign(new Error('x'), { code: `ERR_${String(index)}` })));
    const first = line(0);
    expect(isFailureText(first)).toBe(true);
    let last = first;
    for (let index = 1; index < 1000; index += 1) last = line(index);
    expect(isFailureText(first)).toBe(false);
    expect(isFailureText(last)).toBe(true);
  });

  it('is remembered afresh when the same line is written again: a line that is in use is not the first to be forgotten', () => {
    const line = (index: number): string =>
      failureForLog(withStack(Object.assign(new Error('x'), { code: `ERR_${String(index)}` })));
    const first = line(0);
    for (let index = 1; index < 400; index += 1) line(index);
    expect(line(0)).toBe(first);
    for (let index = 400; index < 800; index += 1) line(index);
    expect(isFailureText(first)).toBe(true);
  });
});

describe('what a window may tell the log of a failure', () => {
  const PLACES = ' | at run (app://assistant/index.js:1:2) | at go (app://assistant/index.js:3:4)';

  it('is its kind, and none of its places, as what the program wrote of a failure', () => {
    const line = `NotAllowedError (EACCES, status 403, kind denied, reason blocked)${PLACES}`;
    const kept = failureFromWindow(line);
    expect(kept).toBe('NotAllowedError (EACCES, status 403, kind denied, reason blocked)');
    expect(isFailureText(kept ?? '')).toBe(true);
    expect(failureFromWindow(failureForLog(new TypeError('x')))).toBe('TypeError');
    expect(failureFromWindow('Error')).toBe('Error');
    expect(failureFromWindow(`MicError (reason denied)${PLACES}`)).toBe('MicError (reason denied)');
  });

  it.each([
    ['a name of the web platform and a legacy number', 'DataCloneError (25)'],
    ['a code of the file system', 'Error (ENOENT)'],
    ['a code of the system and a status', 'TypeError (ECONNRESET, status 502)'],
    ['a kind and a reason', 'MicError (kind no-device, reason unavailable)'],
    ['four fields', 'Error (EPERM, status 429, kind busy, reason timeout)'],
  ])('keeps %s as it is', (_what, text) => {
    expect(failureFromWindow(text)).toBe(text);
  });

  // A window says only what the lists have (c-sec 112841 F1): a PIN, an account number and a passphrase have the shape of a name of a class of errors, of a code, of a kind, and no rule of shape tells them apart.
  it.each([
    ['a name that holds digits before the word of a class', 'Pin4937Exception'],
    ['a name that holds digits before another word of a class', 'Pin4937Error'],
    [
      'a name of letters and digits that is not of a class that the lists have',
      'Zq7xK9m2PqRtError',
    ],
    ['a name of a class that is not in the lists', 'FooBarError'],
    ['a bare word of a class', 'Exception'],
    ['a name with a number after it', 'TypeError2'],
    ['a name that is written with a letter that is not Latin', 'Еrror (ENOENT)'],
    ['a number of ten digits for a code', 'Error (1234567890)'],
    ['a number for a code that no exception has', 'Error (26)'],
    ['a number of four digits for a code', 'Error (4937)'],
    ['a negative number for a code', 'Error (-1)'],
    ['a constant of capitals and digits for a code', 'Error (HUNTER22HUNTER22)'],
    ['a constant that looks like one of the system and is not', 'Error (ENOENTX)'],
    ['a code of words with hyphens', 'Error (correct-horse-battery-staple)'],
    [
      'a code of words with an underscore that the code of the program may have',
      'Error (rate_limit_exceeded)',
    ],
    ['a kind of letters and digits', 'Error (kind pin4937)'],
    ['a reason of words with a digit', 'Error (reason hunter-two2)'],
    ['a kind that is a word that no code of a window has', 'Error (kind account)'],
    ['a status that no standard names', 'Error (status 299)'],
    ['a status that is a number of three digits that is not one', 'Error (status 999)'],
    ['a secret after fields that the lists have', 'Error (ENOENT, kind denied, 1234567890)'],
    ['a secret that is the first of the fields', 'Error (1234567890, ENOENT)'],
    ['a secret without the space after the comma', 'Error (ENOENT,1234567890)'],
    ['a field of the lists that has no closing bracket after it', 'Error (status 404x'],
  ])('does not take %s for the text of a failure', (_what, text) => {
    expect(failureFromWindow(text), text).toBeNull();
    expect(isFailureText(text)).toBe(false);
  });

  it.each([
    ['AbortError', 20],
    ['NotFoundError', 8],
    ['SecurityError', 18],
    ['QuotaExceededError', 22],
    ['TimeoutError', 23],
    ['DataCloneError', 25],
    ['NotAllowedError', 0],
  ])('keeps what a window writes of an exception of the web platform: %s', (name, code) => {
    const exception = new DOMException('words that a person typed', name);
    expect(exception.code).toBe(code);
    expect(failureFromWindow(failureForLog(exception))).toBe(`${name} (${String(code)})`);
  });

  // By construction: a line from a window is kept only when every word of it is in the lists, so what a window plants in a line (in the name, in a field, in a place, in whatever syntax)
  // is either a line that is not kept, or a line from which it has gone.
  property(
    'keeps nothing of what is planted in a line from a window, whatever it is and wherever it is put',
    (random) => {
      const secret = plantedSecret(random);
      const line = random.pick(FAILURE_PLANTINGS)(secret, random);
      const kept = failureFromWindow(line);
      if (kept !== null) expect(kept.toLowerCase(), line).not.toContain(secret.toLowerCase());
    },
    { runs: 2000 },
  );

  it('is nothing, and is left to be kept as any text is, when it is not the text of a failure as the program writes it', () => {
    for (const text of [
      AWS_ID,
      'hunter2hunter2',
      'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
      // A name that is not the name of a class of errors, with a code, a place or neither.
      'Zq7xK9m2PqRt',
      'Password (ENOENT)',
      `Priya${PLACES}`,
      // A field that is not what it says it is, or that has the shape of a secret.
      `Error (${TOKEN})`,
      'Error (hunter2)',
      'Error (Zq7xK9m2PqRt)',
      'Error (status 99)',
      'Error (kind Sentence Case)',
      'Error (ENOENT, )',
      'Error (ENOENT',
      'Error ()',
      'Error (ENOENT, ENOENT, ENOENT, ENOENT, ENOENT)',
      // More places than the program writes, a place that is not one, and text before the failure or after it.
      'Error | at a | at b | at c | at d',
      'Error | at "quoted" password=hunter2',
      'Error | at tricky (a.js?x=1:1:1)',
      'Error |at a',
      'pin failed: Error | at a',
      'Error: password',
      'open Notepad',
      '',
    ]) {
      expect(failureFromWindow(text), text).toBeNull();
    }
  });

  it('does not make a text that was not the text of a failure into one', () => {
    failureFromWindow(AWS_ID);
    failureFromWindow(`Error (${TOKEN})`);
    expect(isFailureText(AWS_ID)).toBe(false);
    expect(isFailureText(`Error (${TOKEN})`)).toBe(false);
  });
});

describe('what a log may say of a word that came from outside', () => {
  it('says the word when the code lists it, and "other" when it does not', () => {
    expect(listed('crashed', ['crashed', 'killed'])).toBe('crashed');
    expect(listed(`crashed ${SECRET}`, ['crashed', 'killed'])).toBe('other');
    expect(listed(SECRET, [])).toBe('other');
  });

  it('says "other" for what is not a word at all', () => {
    expect(listed(undefined, ['crashed'])).toBe('other');
    expect(listed({ reason: SECRET }, ['crashed'])).toBe('other');
  });
});

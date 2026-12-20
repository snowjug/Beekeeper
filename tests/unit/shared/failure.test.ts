import { describe, expect, it } from 'vitest';
import { failureForLog, listed } from '@shared/failure';

const SECRET = 'Zq7-quietly-private-tango';

class NamedLater extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NamedLater';
  }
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
    ['a kind that is not text', { kind: { secret: SECRET } }],
  ])('does not take %s for what it is called', (_what, fields) => {
    const said = failureForLog(Object.assign(new Error(SECRET), fields));
    expect(said).not.toContain(SECRET);
    expect(said).not.toContain('Priya');
    expect(said.split(' | ')[0]).toBe('Error');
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

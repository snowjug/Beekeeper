import { describe, expect, it } from 'vitest';
import { failureForLog } from '@shared/failure';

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
});

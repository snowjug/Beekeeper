import { describe, expect, it } from 'vitest';
import { programsOfKnownApp } from '@main/system/appAliases';

describe('the programs of the app that a name is known for', () => {
  it.each([
    ['file explorer', ['explorer']],
    ['File Explorer', ['explorer']],
    ['windows explorer', ['explorer']],
    ['explorer', ['explorer']],
    ['files', ['explorer']],
    ['file manager', ['explorer']],
    ['my files', ['explorer']],
    ['word', ['winword']],
    ['Microsoft Word', ['winword']],
    ['the Word app', ['winword']],
    ['teams', ['ms-teams', 'teams']],
    ['calculator', ['calculatorapp', 'calculator', 'win32calc', 'calc']],
  ])('"%s" is the name of the app whose programs are %j', (name, programs) => {
    expect(programsOfKnownApp(name)).toEqual(programs);
  });

  it.each(['files explorer', 'explorar', 'wrod', 'notepadd', 'my filess', 'zzzz', '', '   '])(
    '"%s" is the name of no app: a name that is only near a name of the table is no name',
    (name) => {
      expect(programsOfKnownApp(name)).toEqual([]);
    },
  );

  it('is none for an app of the table that has no program in it, and for a name that two apps do not share', () => {
    expect(programsOfKnownApp('control panel')).toEqual([]);
    expect(programsOfKnownApp('word')).not.toContain('excel');
  });
});

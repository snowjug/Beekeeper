import { describe, expect, it } from 'vitest';
import { programIdentity, sameProgram } from '@shared/hive/tools/windows/program';

describe('what a program is told by', () => {
  it.each([
    ['Slack', 'slack'],
    ['slack.exe', 'slack'],
    ['  SLACK.EXE ', 'slack'],
    ['Code - Insiders.exe', 'code - insiders'],
    ['Notepad++.exe', 'notepad++'],
    ['ms-teams', 'ms-teams'],
    ['Яндекс.exe', 'яндекс'],
    ['cafe\u0301.exe', 'caf\u00e9'],
    ['tool.exe.exe', 'tool.exe'],
    ['tool.exe2', 'tool.exe2'],
    ['.exe', ''],
  ])(
    '"%s" is "%s": lower case, in the form NFC, without a trailing ".exe", and nothing else left out',
    (name, identity) => {
      expect(programIdentity(name)).toBe(identity);
    },
  );
});

describe('the program that has a name', () => {
  it.each([
    ['Word', 'word.exe'],
    ['winword', 'WINWORD.EXE'],
    ['notepad++', 'notepad++.exe'],
    ['Code - Insiders', 'code - insiders.exe'],
    ['cafe\u0301', 'caf\u00e9.exe'],
    ['日本語', '日本語.EXE'],
    ['360', '360.exe'],
  ])('"%s" is the program of the file "%s"', (name, file) => {
    expect(sameProgram(name, file)).toBe(true);
  });

  it.each([
    ['word', 'winword.exe'],
    ['winword', 'word.exe'],
    ['word', '1password.exe'],
    ['code', 'vscode.exe'],
    ['code', 'Code - Insiders.exe'],
    ['notepad', 'notepad++.exe'],
    ['notepad++', 'notepad.exe'],
    ['notepad', 'notepad2.exe'],
    ['msteams', 'ms-teams.exe'],
    ['microsoft teams', 'microsoft-teams.exe'],
    ['caf', 'caf\u00e9.exe'],
  ])('"%s" is not the program of the file "%s"', (name, file) => {
    expect(sameProgram(name, file)).toBe(false);
  });

  it('is the program of no window whose file cannot be told, and no name that has no letter and no digit is the name of a program, though a file has that very name', () => {
    expect(sameProgram('slack', null)).toBe(false);
    expect(sameProgram('', null)).toBe(false);
    expect(sameProgram('', '.exe')).toBe(false);
    expect(sameProgram('...', '....exe')).toBe(false);
    expect(sameProgram('++', '++.exe')).toBe(false);
  });
});

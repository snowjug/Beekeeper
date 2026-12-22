/**
 * Guardian's answer about a paste the user asked for (TO-18): the rules for apps and titles, with what cannot be read of a caption taken as not known, and read-only mode.
 */
import { describe, expect, it } from 'vitest';
import { GuardianSchema, type GuardianSettings } from '@shared/guardian/policy';
import type { ProbedWindow } from '@main/hive/drive/windows';
import { pasteRules } from '@main/hive/tools/clipboard/pasteRules';

const window = (title: string, app = 'notepad.exe'): ProbedWindow => ({
  id: '1',
  pid: 10,
  app,
  title,
  bounds: { x: 0, y: 0, width: 800, height: 600 },
  own: false,
});

const rules = (guardian: Partial<GuardianSettings>) => {
  const settings = GuardianSchema.parse(guardian);
  return pasteRules({
    guardian: () => settings,
    programsOf: (app) => (app === 'Google Chrome' ? ['chrome'] : []),
  });
};

describe('what may be pasted into', () => {
  it('holds a rule for a title for the window that it names, and for one whose caption cannot be read', () => {
    const mayPaste = rules({ appRules: [{ app: 'notepad', title: 'secret', access: 'never' }] });
    expect(mayPaste(window('Secret plan - Notepad'))).toMatchObject({ allowed: false });
    expect(mayPaste(window(''))).toMatchObject({ allowed: false });
    expect(mayPaste(window('Untitled - Notepad'))).toMatchObject({ allowed: true });
    expect(mayPaste(window('', 'winword.exe'))).toMatchObject({ allowed: true });
  });

  it('does not ask for the clipboard permission of the tasks, but is refused in read-only mode and by a rule that names the app as Windows shows it', () => {
    expect(rules({ clipboardAccess: 'deny' })(window('Notes'))).toMatchObject({ allowed: true });
    expect(rules({ readOnly: true })(window('Notes'))).toMatchObject({ allowed: false });
    expect(
      rules({ appRules: [{ app: 'Google Chrome', access: 'never' }] })(
        window('News', 'chrome.exe'),
      ),
    ).toMatchObject({ allowed: false });
  });
});

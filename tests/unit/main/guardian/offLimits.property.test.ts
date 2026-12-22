/**
 * The never-touch rule is asked in two places: Guardian refuses a step in such a window ("app-blocked"), and the
 * screen tools drop the picture of it (`isOffLimits`). Whatever the window, the rules and the other names the
 * program goes by, the two must give the same answer.
 */
import { describe, expect } from 'vitest';
import { GuardianSchema, isOffLimits, type AppRule } from '@shared/guardian/policy';
import { decide } from '@main/guardian/policy';
import { property, type Random } from '../../support/property';

// A rule names a program in the settings screen, which takes plain names only; a window can report a full path.
const RULE_APPS = [
  'notepad',
  'Notepad.EXE',
  'KeePass.exe',
  '1Password',
  'Bitwarden',
  'taskmgr',
  'powershell',
  'wt',
  'chrome',
  'mail',
  'calc',
  'paint',
  'winword',
  'my app',
];
const APPS = [
  ...RULE_APPS,
  'C:\\Windows\\System32\\notepad.exe',
  'C:\\Windows\\System32\\Taskmgr.exe',
  'C:\\Program Files\\KeePass Password Safe 2\\KeePass.exe',
];
const TITLES = [
  'Untitled',
  'My Bank - Google Chrome',
  'News',
  'secret.txt - Notepad',
  'Inbox',
  'Vault',
  '',
];
const RULE_TITLES = ['bank', 'secret', 'vault', 'news'];

function rules(random: Random): AppRule[] {
  return random.list(0, 5, () => {
    const title = random.chance(0.4) ? random.pick(RULE_TITLES) : undefined;
    return {
      app: random.pick(RULE_APPS),
      access: random.pick(['never', 'ask', 'allow'] as const),
      ...(title === undefined ? {} : { title }),
    };
  });
}

describe('a window that an agent may not look at', () => {
  property(
    'is the same set of windows that Guardian refuses a click in as "app-blocked"',
    (random) => {
      const settings = GuardianSchema.parse({ appRules: rules(random) });
      const app = random.chance(0.9) ? random.pick(APPS) : undefined;
      const title = random.chance(0.8) ? random.pick(TITLES) : undefined;
      const also = random.chance(0.3) ? [random.pick(APPS)] : [];
      const window = {
        ...(app === undefined ? {} : { app }),
        ...(title === undefined ? {} : { title }),
      };
      const programsOf = (): string[] => also;
      const refused =
        decide({ kind: 'input.click', target: window }, { settings, programsOf }).code ===
        'app-blocked';
      expect(
        isOffLimits(settings, { ...window, also }, programsOf),
        JSON.stringify({ window, also, rules: settings.appRules }),
      ).toBe(refused);
    },
  );

  property(
    'does not depend on how a program is spelled, or on the rules that allow or ask',
    (random) => {
      const settings = GuardianSchema.parse({ appRules: rules(random) });
      const loosened = GuardianSchema.parse({
        appRules: settings.appRules.filter((rule) => rule.access === 'never'),
      });
      const app = random.pick(APPS);
      const title = random.pick(TITLES);
      // Only a rule that says never can make a window off limits (or the built-in list, which no rule can lift).
      expect(isOffLimits(settings, { app, title })).toBe(isOffLimits(loosened, { app, title }));
      expect(isOffLimits(settings, { app: app.toUpperCase(), title })).toBe(
        isOffLimits(settings, { app, title }),
      );
    },
  );
});

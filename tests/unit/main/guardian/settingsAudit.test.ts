import { describe, expect, it } from 'vitest';
import type { AuditRecord } from '@shared/guardian/audit';
import { GuardianSchema, type GuardianSettings } from '@shared/guardian/policy';
import {
  auditGuardianSettings,
  describeGuardianChange,
  type GuardianSettingsSource,
} from '@main/guardian/settingsAudit';
import { createFakeLogger, loggedText } from '../commands/helpers';

const defaults = GuardianSchema.parse({});

function changed(patch: Partial<GuardianSettings>): GuardianSettings {
  return GuardianSchema.parse({ ...defaults, ...patch });
}

describe('describing a change of the Guardian settings', () => {
  it('says nothing when nothing changed', () => {
    expect(describeGuardianChange(defaults, defaults)).toBeNull();
    expect(describeGuardianChange(defaults, changed({}))).toBeNull();
  });

  it.each([
    [{ autonomy: 'allow-list' }, 'autonomy ask -> allow-list'],
    [{ readOnly: true }, 'read-only on'],
    [{ screenAccess: 'allow' }, 'screen access ask -> allow'],
    [{ clipboardAccess: 'ask' }, 'clipboard access deny -> ask'],
    [{ fileAccess: 'deny' }, 'file access ask -> deny'],
  ] as const)('names a change of %j', (patch, text) => {
    expect(describeGuardianChange(defaults, changed(patch))).toBe(text);
  });

  it('lists several changes in one line, in a fixed order', () => {
    const next = changed({ readOnly: true, autonomy: 'suggest', fileAccess: 'allow' });
    expect(describeGuardianChange(defaults, next)).toBe(
      'autonomy ask -> suggest; read-only on; file access ask -> allow',
    );
    expect(describeGuardianChange(next, defaults)).toBe(
      'autonomy suggest -> ask; read-only off; file access allow -> ask',
    );
  });

  it('names app rules that were added, removed or changed', () => {
    const one = changed({ appRules: [{ app: 'Notepad.exe', access: 'allow' }] });
    expect(describeGuardianChange(defaults, one)).toBe('app rules +notepad allow');
    expect(describeGuardianChange(one, defaults)).toBe('app rules -notepad');
    const stricter = changed({ appRules: [{ app: 'notepad', access: 'never' }] });
    expect(describeGuardianChange(one, stricter)).toBe('app rules notepad allow -> never');

    const two = changed({
      appRules: [
        { app: 'notepad', access: 'never' },
        { app: 'chrome', title: 'Bank', access: 'ask' },
      ],
    });
    expect(describeGuardianChange(stricter, two)).toBe('app rules +chrome (title "Bank") ask');
  });

  it('sees through the way a program name is written', () => {
    const a = changed({ appRules: [{ app: 'Notepad.EXE', access: 'allow' }] });
    const b = changed({ appRules: [{ app: 'notepad', access: 'allow' }] });
    expect(describeGuardianChange(a, b)).toBeNull();
  });

  it('writes the program name of a rule as it is, lower-cased and without .exe', () => {
    const next = changed({ appRules: [{ app: 'My Secret App.exe', access: 'ask' }] });
    expect(describeGuardianChange(defaults, next)).toBe('app rules +my secret app ask');
  });

  describe('when a program has more than one rule', () => {
    const rules = (...access: Array<'never' | 'ask' | 'allow'>) =>
      changed({ appRules: access.map((one) => ({ app: 'notepad', access: one })) });

    it.each([
      [['never', 'allow'], ['allow'], 'app rules notepad never -> allow'],
      [['allow', 'never'], ['allow'], 'app rules notepad never -> allow'],
      [['ask', 'never', 'allow'], ['ask'], 'app rules notepad never -> ask'],
      [['allow'], ['allow', 'never'], 'app rules notepad allow -> never'],
      [['allow'], ['ask', 'allow'], 'app rules notepad allow -> ask'],
    ] as const)(
      'names the access that applies, the strictest: %j then %j',
      (before, after, text) => {
        expect(describeGuardianChange(rules(...before), rules(...after))).toBe(text);
      },
    );

    it.each([
      [['ask', 'allow'], ['ask']],
      [['never'], ['never', 'allow']],
      [
        ['never', 'ask'],
        ['ask', 'never'],
      ],
    ] as const)(
      'says nothing when the access that applies is the same: %j then %j',
      (before, after) => {
        expect(describeGuardianChange(rules(...before), rules(...after))).toBeNull();
      },
    );

    it('names a program whose last rule was removed, and one whose rules were all added', () => {
      expect(describeGuardianChange(rules('never', 'allow'), defaults)).toBe('app rules -notepad');
      expect(describeGuardianChange(defaults, rules('allow', 'never'))).toBe(
        'app rules +notepad never',
      );
    });

    it('keeps the rules of one title apart from those of another', () => {
      const bank = (access: 'never' | 'allow') => ({ app: 'chrome', title: 'Bank', access });
      const news = (access: 'never' | 'allow') => ({ app: 'chrome', title: 'News', access });
      const before = changed({ appRules: [bank('never'), news('allow')] });
      const after = changed({ appRules: [bank('allow'), news('allow')] });
      expect(describeGuardianChange(before, after)).toBe(
        'app rules chrome (title "Bank") never -> allow',
      );
    });
  });
});

describe('auditing the Guardian settings', () => {
  type Listener = Parameters<GuardianSettingsSource['onChange']>[0];

  function setup(options: { failing?: boolean } = {}) {
    let listener: Listener | null = null;
    const settings: GuardianSettingsSource = {
      onChange: (next) => {
        listener = next;
        return () => {
          listener = null;
        };
      },
    };
    const records: AuditRecord[] = [];
    const logger = createFakeLogger();
    const stop = auditGuardianSettings({
      settings,
      audit: () => ({
        append: (record) => {
          if (options.failing) throw new Error('disk full');
          records.push(record);
        },
      }),
      logger,
    });
    const change = (previous: GuardianSettings, next: GuardianSettings): void => {
      listener?.({ guardian: next }, { guardian: previous });
    };
    return { change, records, logger, stop, listening: () => listener !== null };
  }

  it('puts a change on record, with who made it', () => {
    const { change, records } = setup();
    change(defaults, changed({ readOnly: true, autonomy: 'suggest' }));
    expect(records).toEqual([
      { type: 'settings', actor: 'settings', note: 'autonomy ask -> suggest; read-only on' },
    ]);
  });

  it('ignores a change of some other section of the settings', () => {
    const { change, records } = setup();
    change(defaults, changed({}));
    expect(records).toEqual([]);
  });

  it('keeps one line per change, in order', () => {
    const { change, records } = setup();
    const loose = changed({ appRules: [{ app: 'notepad', access: 'allow' }] });
    change(defaults, loose);
    change(loose, defaults);
    expect(records.map((record) => record.note)).toEqual([
      'app rules +notepad allow',
      'app rules -notepad',
    ]);
  });

  it('reports a log that cannot be written and lets the change stand', () => {
    const { change, logger } = setup({ failing: true });
    expect(() => change(defaults, changed({ readOnly: true }))).not.toThrow();
    expect(logger.error).toHaveBeenCalledTimes(1);
    // Of the failure only its kind is written.
    expect(logger.error).toHaveBeenCalledWith(
      'A change of the Guardian settings could not be written to the audit log',
      expect.stringMatching(/^Error(?: \||$)/),
    );
    expect(loggedText(logger)).not.toContain('disk full');
  });

  it('stops listening when told to', () => {
    const { stop, listening } = setup();
    expect(listening()).toBe(true);
    stop();
    expect(listening()).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import {
  ActionRequestSchema,
  APP_ACCESS,
  AppRuleSchema,
  AUTONOMY_LABELS,
  AUTONOMY_LEVELS,
  BUILTIN_BLOCKED_APPS,
  DECISION_CODES,
  DECISION_MESSAGES,
  GateRequestSchema,
  GuardianSchema,
  isBuiltinBlockedApp,
  isOffLimits,
  matchAppAccess,
  normalizeAppName,
  type AppRule,
} from '@shared/guardian/policy';
import { DEFAULT_SETTINGS, parseStoredSettings, SettingsPatchSchema } from '@shared/settings';

describe('guardian settings', () => {
  it('default to the careful choices', () => {
    expect(DEFAULT_SETTINGS.guardian).toEqual({
      autonomy: 'ask',
      readOnly: false,
      hideSecrets: false,
      coverInCaptures: false,
      screenAccess: 'ask',
      clipboardAccess: 'deny',
      fileAccess: 'ask',
      diagnosticsAccess: 'ask',
      appRules: [],
    });
  });

  it('load from a settings.json written before Guardian existed', () => {
    const restored = parseStoredSettings({ general: { theme: 'dark' }, privacy: {} });
    expect(restored.general.theme).toBe('dark');
    expect(restored.guardian).toEqual(GuardianSchema.parse({}));
  });

  it('reset only the guardian section when it is corrupt', () => {
    const restored = parseStoredSettings({
      general: { theme: 'dark' },
      guardian: { autonomy: 'reckless', appRules: 'everything' },
    });
    expect(restored.general.theme).toBe('dark');
    expect(restored.guardian).toEqual(DEFAULT_SETTINGS.guardian);
  });

  it('accept a patch for one field and reject a bad one', () => {
    expect(SettingsPatchSchema.safeParse({ guardian: { readOnly: true } }).success).toBe(true);
    expect(SettingsPatchSchema.safeParse({ guardian: { autonomy: 'allow-list' } }).success).toBe(
      true,
    );
    expect(SettingsPatchSchema.safeParse({ guardian: { autonomy: 'yolo' } }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ guardian: { screenAccess: 'maybe' } }).success).toBe(
      false,
    );
  });

  it('cap the number of app rules', () => {
    const rule = { app: 'notepad', access: 'allow' } as const;
    expect(
      GuardianSchema.safeParse({ appRules: Array.from({ length: 100 }, () => rule) }).success,
    ).toBe(true);
    expect(
      GuardianSchema.safeParse({ appRules: Array.from({ length: 101 }, () => rule) }).success,
    ).toBe(false);
  });

  it('describe every autonomy level for the settings page', () => {
    for (const level of AUTONOMY_LEVELS) {
      expect(AUTONOMY_LABELS[level].label.length).toBeGreaterThan(3);
      expect(AUTONOMY_LABELS[level].description.length).toBeGreaterThan(10);
    }
  });
});

describe('app rules', () => {
  it('accept program names and reject path tricks', () => {
    expect(AppRuleSchema.safeParse({ app: 'notepad.exe', access: 'ask' }).success).toBe(true);
    expect(AppRuleSchema.safeParse({ app: 'Visual Studio Code', access: 'allow' }).success).toBe(
      true,
    );
    expect(AppRuleSchema.safeParse({ app: '', access: 'ask' }).success).toBe(false);
    expect(AppRuleSchema.safeParse({ app: 'a/b', access: 'ask' }).success).toBe(false);
    expect(AppRuleSchema.safeParse({ app: 'x;rm', access: 'ask' }).success).toBe(false);
    expect(AppRuleSchema.safeParse({ app: 'notepad', access: 'sometimes' }).success).toBe(false);
    expect(APP_ACCESS).toEqual(['never', 'ask', 'allow']);
  });

  it('normalise names the way Windows shows them', () => {
    expect(normalizeAppName('Notepad.EXE')).toBe('notepad');
    expect(normalizeAppName('C:\\Windows\\System32\\Notepad.exe')).toBe('notepad');
    expect(normalizeAppName('/usr/bin/Code')).toBe('code');
    expect(normalizeAppName('  chrome  ')).toBe('chrome');
    expect(normalizeAppName('')).toBe('');
  });

  it('block password managers, security prompts and shells whatever the rules say', () => {
    for (const app of ['KeePass.exe', '1Password', 'cmd.exe', 'PowerShell.exe', 'consent.exe']) {
      expect(isBuiltinBlockedApp(app), app).toBe(true);
    }
    expect(isBuiltinBlockedApp('notepad.exe')).toBe(false);
    expect(isBuiltinBlockedApp(undefined)).toBe(false);
    for (const app of BUILTIN_BLOCKED_APPS) expect(normalizeAppName(app)).toBe(app);
  });

  const rules: AppRule[] = [
    { app: 'notepad', access: 'allow' },
    { app: 'chrome', access: 'ask' },
    { app: 'chrome', title: 'Bank', access: 'never' },
    { app: 'mail', title: 'inbox', access: 'allow' },
  ];

  it.each([
    ['notepad.exe', undefined, 'allow'],
    ['NOTEPAD', 'Untitled', 'allow'],
    ['chrome.exe', 'Docs', 'ask'],
    ['chrome.exe', 'My bank - Sign in', 'never'],
    ['chrome.exe', undefined, 'never'],
    ['code', 'x', null],
    [undefined, 'Bank', null],
    ['mail.exe', 'Inbox (3)', 'allow'],
    ['mail.exe', 'Drafts', null],
    ['mail.exe', undefined, null],
  ] as const)('match %s with title %s to %s', (app, title, expected) => {
    expect(matchAppAccess(rules, { app, title })).toBe(expected);
  });

  it('take the strictest of several matching rules regardless of their order', () => {
    const shuffled = [...rules].reverse();
    expect(matchAppAccess(shuffled, { app: 'chrome', title: 'bank' })).toBe('never');
  });

  it.each([
    ['an ordinary spelling', 'Confidential'],
    ['a zero-width character inside', 'Confi\u200bdential'],
    ['a soft hyphen inside', 'Conf\u00ADidential'],
    ['a full-width letter', '\uff23onfidential plans'],
    ['an accent on a letter', 'Confid\u00e9ntial'],
    ['an accent that stands apart from its letter', 'Confidenti\u0301al'],
    ['a stroke through a letter', 'Confi\u0111ential'],
    [
      'all of it full-width',
      '\uff23\uff4f\uff4e\uff46\uff49\uff44\uff45\uff4e\uff54\uff49\uff41\uff4c',
    ],
  ])(
    'read the title of a window as a person does, so that a rule for it holds: %s',
    (_what, title) => {
      const rule: AppRule[] = [{ app: 'chrome', title: 'Confidential', access: 'never' }];
      expect(matchAppAccess(rule, { app: 'chrome', title })).toBe('never');
      expect(matchAppAccess(rule, { app: 'chrome', title: 'Weather' })).toBeNull();
    },
  );

  it('read the words of a rule as a person does as well', () => {
    const hidden: AppRule[] = [{ app: 'chrome', title: 'Confi\u200bdential', access: 'never' }];
    expect(matchAppAccess(hidden, { app: 'chrome', title: 'Confidential plans' })).toBe('never');
    const wide: AppRule[] = [{ app: 'chrome', title: '\uff23onfidential', access: 'ask' }];
    expect(matchAppAccess(wide, { app: 'chrome', title: 'my confidential file' })).toBe('ask');
    // A rule that was written with an accent holds for a title that has none, and the other way round.
    const accent: AppRule[] = [{ app: 'chrome', title: 'Confid\u00e9ntial', access: 'never' }];
    expect(matchAppAccess(accent, { app: 'chrome', title: 'my confidential file' })).toBe('never');
    expect(matchAppAccess(accent, { app: 'chrome', title: 'Confid\u00e9ntial' })).toBe('never');
    // Words that are nothing once read as a person reads them are not a reason to let every window of the program go.
    const nothing: AppRule[] = [{ app: 'chrome', title: '\u200b\u200b', access: 'allow' }];
    expect(matchAppAccess(nothing, { app: 'chrome', title: 'Anything' })).toBeNull();
  });

  it('hold a program to the list by any name it goes by, and to a rule that names any of them', () => {
    expect(isBuiltinBlockedApp('Task Manager')).toBe(false);
    expect(isBuiltinBlockedApp('Task Manager', ['taskmgr'])).toBe(true);
    expect(isBuiltinBlockedApp('Notepad', ['notepad'])).toBe(false);
    expect(isBuiltinBlockedApp(undefined, ['cmd'])).toBe(false);

    const code: AppRule[] = [{ app: 'code', access: 'never' }];
    expect(matchAppAccess(code, { app: 'VS Code' })).toBeNull();
    expect(matchAppAccess(code, { app: 'VS Code', also: ['code'] })).toBe('never');
    expect(matchAppAccess(code, { also: ['code'] })).toBeNull();
    const both: AppRule[] = [
      { app: 'code', access: 'allow' },
      { app: 'vs code', access: 'ask' },
    ];
    expect(matchAppAccess(both, { app: 'VS Code', also: ['code'] })).toBe('ask');
  });

  describe('when the title of the window was cut', () => {
    const SEEN = `${'a'.repeat(299)}\u2026`;
    const never: AppRule[] = [{ app: 'chrome', title: 'PRIVATE', access: 'never' }];

    it('hold a window to a rule that names a word of a title, as one with no title: the word may be in what was left off', () => {
      expect(matchAppAccess(never, { app: 'chrome', title: SEEN, titleCut: true })).toBe('never');
      expect(matchAppAccess(never, { app: 'chrome', title: SEEN })).toBeNull();
      expect(matchAppAccess(never, { app: 'chrome', titleCut: true })).toBe('never');
      const asks: AppRule[] = [{ app: 'chrome', title: 'PRIVATE', access: 'ask' }];
      expect(matchAppAccess(asks, { app: 'chrome', title: SEEN, titleCut: true })).toBe('ask');
    });

    it('do not let a rule that allows apply: it cannot be told that the window fits it', () => {
      const allowed: AppRule[] = [{ app: 'chrome', title: 'Inbox', access: 'allow' }];
      expect(matchAppAccess(allowed, { app: 'chrome', title: SEEN, titleCut: true })).toBeNull();
      // What can be read counts as it does for any title: the word is there, and the rule applies.
      expect(
        matchAppAccess(allowed, { app: 'chrome', title: 'Inbox \u2026', titleCut: true }),
      ).toBe('allow');
    });

    it('go by what can be read when it holds the word, whatever the rule says', () => {
      expect(
        matchAppAccess(never, { app: 'chrome', title: `PRIVATE ${SEEN}`, titleCut: true }),
      ).toBe('never');
    });

    it('leave a rule that names no title as it is, and a window of another program alone', () => {
      const wholeProgram: AppRule[] = [{ app: 'chrome', access: 'ask' }];
      expect(matchAppAccess(wholeProgram, { app: 'chrome', title: SEEN, titleCut: true })).toBe(
        'ask',
      );
      expect(matchAppAccess(never, { app: 'notepad', title: SEEN, titleCut: true })).toBeNull();
    });

    it('is off limits for a rule of never, and not for one that only asks', () => {
      const window = { app: 'chrome', title: SEEN, titleCut: true };
      expect(isOffLimits({ appRules: never }, window)).toBe(true);
      expect(isOffLimits({ appRules: never }, { app: 'chrome', title: SEEN })).toBe(false);
      expect(
        isOffLimits({ appRules: [{ app: 'chrome', title: 'PRIVATE', access: 'ask' }] }, window),
      ).toBe(false);
    });
  });
});

describe('action requests', () => {
  const valid = {
    kind: 'input.click',
    summary: 'Click "Save"',
    target: { app: 'notepad', label: 'Save' },
    actor: 'queen',
    taskId: 'task-1',
  };

  it('accept a well-formed request', () => {
    expect(ActionRequestSchema.safeParse(valid).success).toBe(true);
  });

  it.each([
    ['an empty summary', { ...valid, summary: '   ' }],
    ['a giant summary', { ...valid, summary: 'x'.repeat(301) }],
    ['an extra field', { ...valid, command: 'calc.exe' }],
    ['an extra target field', { ...valid, target: { app: 'x', exec: 'y' } }],
    ['no task', { ...valid, taskId: '' }],
    ['no kind', { ...valid, kind: '' }],
  ])('refuse %s', (_name, request) => {
    expect(ActionRequestSchema.safeParse(request).success).toBe(false);
  });

  it('leave the kind to the catalogue so an unknown one can be audited as such', () => {
    expect(ActionRequestSchema.safeParse({ ...valid, kind: 'shell.run' }).success).toBe(true);
  });
});

describe('what a tool hands the gate', () => {
  const request = {
    kind: 'input.click',
    summary: 'Click "Save"',
    target: { app: 'notepad', label: 'Save' },
  };

  it('is the request without the task and the agent, which only the gate may add', () => {
    expect(GateRequestSchema.safeParse(request).success).toBe(true);
    expect(GateRequestSchema.safeParse({ ...request, taskId: 'someone-else' }).success).toBe(false);
    expect(GateRequestSchema.safeParse({ ...request, actor: 'root' }).success).toBe(false);
    expect(GateRequestSchema.safeParse({ ...request, command: 'calc.exe' }).success).toBe(false);
  });

  it('shares its limits with the full request', () => {
    expect(GateRequestSchema.safeParse({ ...request, summary: ' ' }).success).toBe(false);
    expect(GateRequestSchema.safeParse({ ...request, summary: 'x'.repeat(301) }).success).toBe(
      false,
    );
    expect(GateRequestSchema.safeParse({ ...request, detail: 'x'.repeat(2001) }).success).toBe(
      false,
    );
    expect(
      GateRequestSchema.safeParse({ ...request, target: { path: 'x'.repeat(1025) } }).success,
    ).toBe(false);
  });
});

describe('decision messages', () => {
  it('give every code a fixed sentence', () => {
    expect(DECISION_CODES.length).toBe(Object.keys(DECISION_MESSAGES).length);
    for (const code of DECISION_CODES) {
      expect(DECISION_MESSAGES[code].length, code).toBeGreaterThan(15);
      expect(DECISION_MESSAGES[code], code).toMatch(/[.!"]$/);
    }
  });
});

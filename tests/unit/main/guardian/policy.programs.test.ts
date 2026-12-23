import { describe, expect, it } from 'vitest';
import {
  ActionTargetSchema,
  GuardianSchema,
  isOffLimits,
  matchAppAccess,
  type GuardianSettings,
} from '@shared/guardian/policy';
import { decide, type PolicyContext, type PolicyInput } from '@main/guardian/policy';
import { programsOf } from '@main/system/appPrograms';

function run(
  input: PolicyInput,
  settings: Partial<GuardianSettings> = {},
  context: Omit<PolicyContext, 'settings' | 'programsOf'> = {},
) {
  return decide(input, { settings: GuardianSchema.parse(settings), programsOf, ...context });
}

/** A step that is asked for by one name and affects the programs that were found for it. */
const closing = (programs: string[], app = 'neutral editor'): PolicyInput => ({
  kind: 'app.close',
  target: { app, programs },
});
const clicking = (programs: string[], app = 'notepad'): PolicyInput => ({
  kind: 'input.click',
  target: { app, programs },
});

describe('a step that affects programs other than the one that it was asked for by name', () => {
  it.each(['keepass', 'bitwarden', 'windowsterminal', 'cmd'])(
    'is refused when one of them is %s, which is never touched, whatever name it was asked for in',
    (program) => {
      for (const autonomy of ['suggest', 'ask', 'ask-risky', 'allow-list'] as const) {
        const result = run(closing(['notepad', program]), { autonomy });
        expect(result, `${autonomy} ${program}`).toMatchObject({
          verdict: 'deny',
          code: 'app-blocked',
        });
      }
    },
  );

  it('is refused when the user said never for one of them', () => {
    const settings: Partial<GuardianSettings> = { appRules: [{ app: 'chrome', access: 'never' }] };
    expect(run(closing(['notepad', 'chrome']), settings)).toMatchObject({
      verdict: 'deny',
      code: 'app-blocked',
    });
    // The same step without that program is held to the rest only.
    expect(run(closing(['notepad']), settings).verdict).not.toBe('deny');
  });

  it('asks when the user wants to be asked about one of them, though the others are allowed and the level would let it go on', () => {
    const settings: Partial<GuardianSettings> = {
      autonomy: 'allow-list',
      appRules: [
        { app: 'notepad', access: 'allow' },
        { app: 'chrome', access: 'ask' },
      ],
    };
    expect(run(clicking(['chrome']), settings)).toMatchObject({ verdict: 'ask', code: 'app-ask' });
    expect(run(clicking([]), settings)).toMatchObject({ verdict: 'allow', code: 'autonomous' });
  });

  it('is held to the rules for every one of them: a program that is allowed does not make another so', () => {
    const settings: Partial<GuardianSettings> = {
      autonomy: 'allow-list',
      appRules: [{ app: 'notepad', access: 'allow' }],
    };
    expect(run(clicking([]), settings)).toMatchObject({ verdict: 'allow', code: 'autonomous' });
    expect(run(clicking(['notepad']), settings)).toMatchObject({ verdict: 'allow' });
    expect(run(clicking(['paint']), settings)).toMatchObject({
      verdict: 'ask',
      code: 'not-allow-listed',
    });
  });

  it('knows a program by the other names that it goes by, as the name of the app is known', () => {
    // "Task Manager" is "taskmgr" to Windows: a program that was found as one is the other.
    expect(run(closing(['taskmgr']))).toMatchObject({ verdict: 'deny', code: 'app-blocked' });
  });
  // tools2, c-sec 122618: a rule in the words of a person ("Google Chrome") did not hold for the program that Windows names ("chrome").
  it.each(['chrome', 'Chrome.exe'])(
    'holds a rule that names the program in other words, for %s as Windows names it: a never and an ask, and an allow is not widened',
    (app) => {
      const rule = (access: 'never' | 'ask' | 'allow'): Partial<GuardianSettings> => ({
        autonomy: 'allow-list',
        appRules: [{ app: 'Google Chrome', access }],
      });
      expect(run(clicking([], app), rule('never'))).toMatchObject({ code: 'app-blocked' });
      expect(run(clicking([], app), rule('ask'))).toMatchObject({ code: 'app-ask' });
      expect(run(clicking([], app), rule('allow'))).toMatchObject({ code: 'not-allow-listed' });
      expect(isOffLimits(GuardianSchema.parse(rule('never')), { app }, programsOf)).toBe(true);
      expect(isOffLimits(GuardianSchema.parse(rule('never')), { app })).toBe(false);
      expect(isOffLimits(GuardianSchema.parse(rule('ask')), { app }, programsOf)).toBe(false);
    },
  );
});

describe('the programs of a step as the schema takes them', () => {
  it('are a short list of names', () => {
    expect(
      ActionTargetSchema.safeParse({ app: 'x', programs: ['notepad', 'chrome'] }).success,
    ).toBe(true);
    expect(
      ActionTargetSchema.safeParse({ programs: Array.from({ length: 20 }, () => 'a') }).success,
    ).toBe(true);
  });

  it.each([
    ['too many', { programs: Array.from({ length: 21 }, () => 'a') }],
    ['a name that is too long', { programs: ['x'.repeat(261)] }],
    ['an empty name', { programs: [''] }],
    ['something that is no list', { programs: 'notepad' }],
  ])('are refused: %s', (_what, target) => {
    expect(ActionTargetSchema.safeParse(target).success).toBe(false);
  });
});

describe('a rule for a program of Windows that draws its window as another', () => {
  const never = (app: string): GuardianSettings =>
    GuardianSchema.parse({ appRules: [{ app, access: 'never' }] });

  // c-win 135249 F1: the Control Panel is drawn by File Explorer.
  it.each(['Control Panel', 'control', 'control.exe'])(
    'holds a rule for "%s" for the Control Panel’s windows of File Explorer, and for no folder',
    (app) => {
      for (const title of [
        'Control Panel',
        'All Control Panel Items',
        'Programs and Features',
        'Control Panel\\Programs\\Programs and Features',
        // c-win 195749 F2: the Programs category, as its window is titled.
        'Programs',
      ]) {
        expect(isOffLimits(never(app), { app: 'explorer.exe', title }, programsOf), title).toBe(
          true,
        );
        expect(
          matchAppAccess([{ app, access: 'ask' }], { app: 'explorer.exe', title }),
          title,
        ).toBe('ask');
      }
      // c-adv 181305 F5: a folder that only has such words in its name is a folder.
      for (const title of [
        'Documents',
        'control panel backups',
        'Power Options notes',
        'System and Security meeting',
        'network and internet screenshots',
      ]) {
        expect(isOffLimits(never(app), { app: 'explorer.exe', title }, programsOf), title).toBe(
          false,
        );
      }
      expect(isOffLimits(never(app), { app: 'explorer.exe' }, programsOf)).toBe(false);
    },
  );

  it('does not widen an allow rule to them', () => {
    const settings = GuardianSchema.parse({
      appRules: [{ app: 'Control Panel', access: 'allow' }],
    });
    expect(
      decide(
        { kind: 'input.click', target: { app: 'explorer', title: 'Control Panel' } },
        { settings: { ...settings, autonomy: 'allow-list' }, programsOf },
      ).verdict,
    ).not.toBe('allow');
  });

  // c-win 135249 F2: Snip & Sketch of Windows 10 is ScreenSketch.exe.
  it('holds a rule for Snip and Sketch for the window of Windows 10', () => {
    expect(programsOf('Snip and Sketch')).toContain('screensketch');
    expect(isOffLimits(never('Snip and Sketch'), { app: 'ScreenSketch.exe' }, programsOf)).toBe(
      true,
    );
  });
});

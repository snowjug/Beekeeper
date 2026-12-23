import { describe, expect, it } from 'vitest';
import type { AppRule, Decision } from '@shared/guardian/policy';
import {
  ACCESS_OPTIONS,
  CAPABILITY_OPTIONS,
  isAppAccess,
  isCapabilityMode,
  KIND_OPTIONS,
  removeRule,
  upsertRule,
  validateRule,
  verdictPresentation,
} from '@renderer/settings/lib/guardian';

describe('choices', () => {
  it('cover every access and permission the settings accept, in plain words', () => {
    expect(ACCESS_OPTIONS.map((option) => option.value)).toEqual(['never', 'ask', 'allow']);
    expect(CAPABILITY_OPTIONS.map((option) => option.value)).toEqual(['deny', 'ask', 'allow']);
    expect(CAPABILITY_OPTIONS.map((option) => option.label)).toEqual([
      'Never',
      'Ask for each task',
      'Always',
    ]);
  });

  it('recognise only real values', () => {
    expect(isAppAccess('never')).toBe(true);
    expect(isAppAccess('always')).toBe(false);
    expect(isCapabilityMode('deny')).toBe(true);
    expect(isCapabilityMode('never')).toBe(false);
  });

  it('give every kind of step a label with its risk', () => {
    expect(KIND_OPTIONS.find((option) => option.value === 'input.click')?.label).toBe(
      'Click (medium)',
    );
    expect(KIND_OPTIONS.find((option) => option.value === 'credential.enter')?.label).toBe(
      'Type a password or secret (forbidden)',
    );
    expect(new Set(KIND_OPTIONS.map((option) => option.value)).size).toBe(KIND_OPTIONS.length);
  });
});

describe('validateRule', () => {
  const none: AppRule[] = [];

  it('accepts a program and trims it', () => {
    expect(validateRule({ app: '  notepad.exe ', title: '', access: 'allow' }, none)).toEqual({
      ok: true,
      rule: { app: 'notepad.exe', access: 'allow' },
    });
  });

  it('keeps a window title, trimmed, and leaves an empty one out', () => {
    expect(validateRule({ app: 'chrome', title: ' Bank ', access: 'never' }, none)).toEqual({
      ok: true,
      rule: { app: 'chrome', title: 'Bank', access: 'never' },
    });
    const result = validateRule({ app: 'chrome', title: '   ', access: 'ask' }, none);
    expect(result.ok && 'title' in result.rule).toBe(false);
  });

  it.each([
    ['', 'Enter the program name, for example notepad.'],
    ['   ', 'Enter the program name, for example notepad.'],
    ['a/b', 'Use the program name only: letters, digits, spaces and . ( ) + & -'],
    ['bad;name', 'Use the program name only: letters, digits, spaces and . ( ) + & -'],
    ['x'.repeat(81), 'The program name is too long.'],
    ['1Password', 'That program is always off limits, so it needs no rule.'],
    ['C:\\Windows\\System32\\cmd.exe', 'That program is always off limits, so it needs no rule.'],
  ])('refuses the program %j', (app, message) => {
    expect(validateRule({ app, title: '', access: 'ask' }, none)).toEqual({ ok: false, message });
  });

  it('refuses a window title that is too long', () => {
    expect(validateRule({ app: 'chrome', title: 'x'.repeat(81), access: 'ask' }, none)).toEqual({
      ok: false,
      message: 'The window title is too long.',
    });
  });

  it('refuses a new rule beyond the limit, but lets an existing one be changed', () => {
    const full: AppRule[] = Array.from({ length: 100 }, (_, index) => ({
      app: `app${index}`,
      access: 'ask' as const,
    }));
    expect(validateRule({ app: 'another', title: '', access: 'ask' }, full)).toEqual({
      ok: false,
      message: 'You can have up to 100 rules.',
    });
    expect(validateRule({ app: 'APP7.exe', title: '', access: 'never' }, full).ok).toBe(true);
  });
});

describe('upsertRule and removeRule', () => {
  const rules: AppRule[] = [
    { app: 'notepad', access: 'allow' },
    { app: 'chrome', title: 'Bank', access: 'never' },
  ];

  it('adds a rule at the end', () => {
    expect(upsertRule(rules, { app: 'code', access: 'ask' })).toEqual([
      ...rules,
      { app: 'code', access: 'ask' },
    ]);
  });

  it('replaces the rule of the same program and title, however they are written', () => {
    expect(upsertRule(rules, { app: 'Notepad.EXE', access: 'never' })).toEqual([
      { app: 'Notepad.EXE', access: 'never' },
      { app: 'chrome', title: 'Bank', access: 'never' },
    ]);
    expect(upsertRule(rules, { app: 'chrome', title: 'bank', access: 'ask' })).toEqual([
      { app: 'notepad', access: 'allow' },
      { app: 'chrome', title: 'bank', access: 'ask' },
    ]);
  });

  it('treats the same program with another title as another rule', () => {
    expect(upsertRule(rules, { app: 'chrome', access: 'ask' })).toHaveLength(3);
  });

  it('removes exactly the rule asked for, and does not change the original list', () => {
    expect(removeRule(rules, { app: 'CHROME.exe', title: 'BANK', access: 'allow' })).toEqual([
      { app: 'notepad', access: 'allow' },
    ]);
    expect(removeRule(rules, { app: 'chrome', access: 'ask' })).toHaveLength(2);
    expect(rules).toHaveLength(2);
  });
});

describe('verdictPresentation', () => {
  const decision = (verdict: Decision['verdict']): Decision => ({
    verdict,
    code: 'observe',
    message: 'x',
    risk: 'low',
    warnings: [],
  });

  it('says in plain words what happens, with a tone to match', () => {
    expect(verdictPresentation(decision('allow'))).toEqual({
      tone: 'success',
      label: 'Runs on its own',
    });
    expect(verdictPresentation(decision('ask'))).toEqual({
      tone: 'warning',
      label: 'Asks you first',
    });
    expect(verdictPresentation(decision('deny'))).toEqual({ tone: 'danger', label: 'Refused' });
  });
});

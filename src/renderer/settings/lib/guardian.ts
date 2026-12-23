/** Labels and small pure helpers for Settings > Guardian. */
import { ACTION_KINDS, specOf } from '@shared/guardian/actions';
import {
  AppRuleSchema,
  APP_ACCESS,
  CAPABILITY_MODES,
  MAX_APP_RULES,
  isBuiltinBlockedApp,
  normalizeAppName,
  type AppAccess,
  type AppRule,
  type CapabilityMode,
  type Decision,
} from '@shared/guardian/policy';
import type { PillTone, SelectOption } from '@renderer/components/forms';

export const ACCESS_OPTIONS: readonly SelectOption[] = [
  { value: 'never', label: 'Never touch' },
  { value: 'ask', label: 'Ask first' },
  { value: 'allow', label: 'Allowed' },
];

export const CAPABILITY_OPTIONS: readonly SelectOption[] = [
  { value: 'deny', label: 'Never' },
  { value: 'ask', label: 'Ask for each task' },
  { value: 'allow', label: 'Always' },
];

export function isAppAccess(value: string): value is AppAccess {
  return (APP_ACCESS as readonly string[]).includes(value);
}

export function isCapabilityMode(value: string): value is CapabilityMode {
  return (CAPABILITY_MODES as readonly string[]).includes(value);
}

export interface RuleInput {
  app: string;
  title: string;
  access: AppAccess;
}

export type RuleResult = { ok: true; rule: AppRule } | { ok: false; message: string };

/** Checks what the user typed for a new rule. The rules already there are only counted. */
export function validateRule(input: RuleInput, existing: readonly AppRule[]): RuleResult {
  const app = input.app.trim();
  const title = input.title.trim();
  if (app === '') return { ok: false, message: 'Enter the program name, for example notepad.' };
  if (isBuiltinBlockedApp(app)) {
    return { ok: false, message: 'That program is always off limits, so it needs no rule.' };
  }
  const parsed = AppRuleSchema.safeParse({
    app,
    ...(title === '' ? {} : { title }),
    access: input.access,
  });
  if (!parsed.success) {
    const problem = parsed.error.issues[0];
    if (problem?.path[0] === 'title')
      return { ok: false, message: 'The window title is too long.' };
    return {
      ok: false,
      message:
        problem?.code === 'too_big'
          ? 'The program name is too long.'
          : 'Use the program name only: letters, digits, spaces and . ( ) + & -',
    };
  }
  const known = existing.some((rule) => sameTarget(rule, parsed.data));
  if (!known && existing.length >= MAX_APP_RULES) {
    return { ok: false, message: `You can have up to ${MAX_APP_RULES} rules.` };
  }
  return { ok: true, rule: parsed.data };
}

function sameTarget(a: AppRule, b: AppRule): boolean {
  return (
    normalizeAppName(a.app) === normalizeAppName(b.app) &&
    (a.title ?? '').toLowerCase() === (b.title ?? '').toLowerCase()
  );
}

/** Replaces the rule for the same program and title, or adds it at the end. */
export function upsertRule(rules: readonly AppRule[], rule: AppRule): AppRule[] {
  const index = rules.findIndex((candidate) => sameTarget(candidate, rule));
  if (index < 0) return [...rules, rule];
  return rules.map((candidate, at) => (at === index ? rule : candidate));
}

export function removeRule(rules: readonly AppRule[], rule: AppRule): AppRule[] {
  return rules.filter((candidate) => !sameTarget(candidate, rule));
}

/** One choice per kind of step, with its risk, for the "Try it" selector. */
export const KIND_OPTIONS: readonly SelectOption[] = ACTION_KINDS.map((kind) => ({
  value: kind,
  label: `${specOf(kind).label} (${specOf(kind).risk})`,
}));

export function verdictPresentation(decision: Decision): { tone: PillTone; label: string } {
  switch (decision.verdict) {
    case 'allow':
      return { tone: 'success', label: 'Runs on its own' };
    case 'ask':
      return { tone: 'warning', label: 'Asks you first' };
    case 'deny':
      return { tone: 'danger', label: 'Refused' };
  }
}

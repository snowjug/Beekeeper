import { describe, expect, it } from 'vitest';
import { AGENT_MINUTES, AGENT_STEPS } from '@shared/hive/settings';
import { DEFAULT_SETTINGS } from '@shared/settings';
import { budgetFromSettings } from '@main/hive/queen/budget';
import { DEFAULT_BUDGET } from '@main/hive/queen/planner';

describe('the limits of a task', () => {
  it('are the ones the planner has always had, with the settings as they come', () => {
    expect(budgetFromSettings(DEFAULT_SETTINGS.ai)).toEqual(DEFAULT_BUDGET);
  });

  it('count steps as tool calls, give a model turn about two of them, and the time in milliseconds', () => {
    expect(budgetFromSettings({ agentMaxSteps: 40, agentMaxMinutes: 30 })).toEqual({
      maxToolCalls: 40,
      maxSteps: 20,
      maxMillis: 30 * 60_000,
    });
    expect(budgetFromSettings({ agentMaxSteps: 4, agentMaxMinutes: 1 })).toEqual({
      maxToolCalls: 4,
      maxSteps: 4,
      maxMillis: 60_000,
    });
  });

  it('are never off: a number that is not in range, or not a number, is brought back into it', () => {
    expect(budgetFromSettings({ agentMaxSteps: 5000, agentMaxMinutes: 9999 })).toMatchObject({
      maxToolCalls: AGENT_STEPS.max,
      maxMillis: AGENT_MINUTES.max * 60_000,
    });
    expect(budgetFromSettings({ agentMaxSteps: -3, agentMaxMinutes: 0 })).toMatchObject({
      maxToolCalls: AGENT_STEPS.min,
      maxMillis: AGENT_MINUTES.min * 60_000,
    });
    expect(budgetFromSettings({ agentMaxSteps: Number.NaN, agentMaxMinutes: Infinity })).toEqual(
      DEFAULT_BUDGET,
    );
  });
});

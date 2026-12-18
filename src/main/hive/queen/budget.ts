import type { PlanBudget } from './planner';
import { AGENT_MINUTES, AGENT_STEPS } from '@shared/hive/settings';

function within(value: number, range: { min: number; max: number; fallback: number }): number {
  if (!Number.isFinite(value)) return range.fallback;
  return Math.min(range.max, Math.max(range.min, Math.round(value)));
}

/**
 * The limits of the next task, from the settings. The setting counts steps (tool calls); a model turn takes
 * about two of them, so the turns are half as many. A value that is not in range is brought into it: a limit
 * is never off.
 */
export function budgetFromSettings(ai: {
  agentMaxSteps: number;
  agentMaxMinutes: number;
}): PlanBudget {
  const calls = within(ai.agentMaxSteps, AGENT_STEPS);
  const minutes = within(ai.agentMaxMinutes, AGENT_MINUTES);
  return {
    maxToolCalls: calls,
    maxSteps: Math.max(AGENT_STEPS.min, Math.round(calls / 2)),
    maxMillis: minutes * 60_000,
  };
}

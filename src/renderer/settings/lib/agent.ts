/** Helpers of the "Tasks with several steps" part of Settings > AI. */
import { AGENT_MINUTES, AGENT_STEPS } from '@shared/hive/settings';
import type { SelectOption } from '@renderer/components/forms';
import type { Settings } from '@shared/settings';
import { pluralize } from './format';

type AiSettings = Pick<Settings['ai'], 'useAzureOpenAi' | 'llmProviders'>;

/** What a person is offered: round numbers, with the default marked. Any other number that is saved stays listed. */
const STEP_CHOICES = [6, 12, 24, 40] as const;
const MINUTE_CHOICES = [2, 5, 10, 20, 30] as const;

function options(
  choices: readonly number[],
  current: number,
  fallback: number,
  unit: string,
): SelectOption[] {
  const numbers = choices.includes(current)
    ? [...choices]
    : [...choices, current].sort((a, b) => a - b);
  return numbers.map((value) => ({
    value: String(value),
    label: `${pluralize(value, unit)}${value === fallback ? ' (default)' : ''}`,
  }));
}

export const stepOptions = (current: number): SelectOption[] =>
  options(STEP_CHOICES, current, AGENT_STEPS.fallback, 'step');

export const minuteOptions = (current: number): SelectOption[] =>
  options(MINUTE_CHOICES, current, AGENT_MINUTES.fallback, 'minute');

/**
 * Whether some model that is switched on can call tools, which a task needs. Azure OpenAI can; the models the
 * user added say so themselves.
 */
export function hasToolModel(ai: AiSettings): boolean {
  return (
    ai.useAzureOpenAi || ai.llmProviders.some((provider) => provider.enabled && provider.tools)
  );
}

/**
 * Whether some model that is switched on can both call tools and see pictures, which a task that looks at the
 * screen needs in one and the same model.
 */
export function hasSeeingToolModel(
  ai: Pick<Settings['ai'], 'useAzureOpenAi' | 'azureVision' | 'llmProviders'>,
): boolean {
  return (
    (ai.useAzureOpenAi && ai.azureVision) ||
    ai.llmProviders.some((provider) => provider.enabled && provider.tools && provider.vision)
  );
}

/** A whole number from a select, or null when it is not one. */
export function wholeNumber(text: string): number | null {
  const value = Number(text);
  return Number.isInteger(value) ? value : null;
}

/** Helpers of the "Choosing a model" and "Spending and usage" parts of Settings > AI. */
import { AZURE_PROVIDER_ID, type AnswerMode } from '@shared/ai/settings';
import { DEFAULT_PERSONALITY } from '@shared/ai/style';
import { remainingUnderLimit, type UsageCounts, type UsageSummary } from '@shared/ai/usage';
import type { SegmentedOption, SelectOption } from '@renderer/components/forms';
import type { Settings } from '@shared/settings';
import { pluralize } from './format';
import { placeOf } from './models';

type AiSettings = Pick<Settings['ai'], 'useAzureOpenAi' | 'llmProviders' | 'azurePrice'>;

export const AZURE_LABEL = 'Azure OpenAI';

export const ANSWER_MODE_OPTIONS: readonly SegmentedOption<AnswerMode>[] = [
  { value: 'fast', label: 'Quick answers' },
  { value: 'deliberate', label: 'Careful thinking' },
];

/** The value of "no favourite": the router chooses. */
export const CHOOSE_FOR_ME = '';

/**
 * What a favourite may be: Azure when it is switched on (or still the pick), and every model that was
 * added. One that is switched off stays in the list, marked, so that a pick never reads as something else.
 */
export function favouriteOptions(ai: AiSettings, current: string): SelectOption[] {
  const options: SelectOption[] = [{ value: CHOOSE_FOR_ME, label: 'Choose for me' }];
  if (ai.useAzureOpenAi || current === AZURE_PROVIDER_ID) {
    options.push({
      value: AZURE_PROVIDER_ID,
      label: ai.useAzureOpenAi ? AZURE_LABEL : `${AZURE_LABEL} (switched off)`,
    });
  }
  for (const provider of ai.llmProviders) {
    options.push({
      value: provider.id,
      label: provider.enabled ? provider.label : `${provider.label} (switched off)`,
    });
  }
  return options;
}

/** A pick that names nothing in the list reads as "Choose for me", which is what the router does with it too. */
export function favouriteValue(options: readonly SelectOption[], current: string): string {
  return options.some((option) => option.value === current) ? current : CHOOSE_FOR_ME;
}

/** Whether some model that is switched on keeps its questions on this PC. */
export function hasModelOnThisPc(ai: Pick<AiSettings, 'llmProviders'>): boolean {
  return ai.llmProviders.some((provider) => provider.enabled && placeOf(provider) === 'this-pc');
}

/** Whether there is any model at all to choose between or to count. */
export function hasModels(ai: Pick<AiSettings, 'useAzureOpenAi' | 'llmProviders'>): boolean {
  return ai.useAzureOpenAi || ai.llmProviders.length > 0;
}

/** What the AI page shows after the models, apart from the record of what was used, which decides that itself. */
export interface AiGroups {
  routing: boolean;
  personality: boolean;
  agent: boolean;
  /** The bees that the user made: there while the bees help, and while there is one, so that it can be changed or removed. */
  bees: boolean;
  drive: boolean;
}

/**
 * With a model there are all of them. Without one, a group stays while it holds something that was set, so that
 * removing the last model never takes with it the way to switch "Keep questions on this PC" or the tasks off, to
 * change what was written for the answers, or to remove the screen engine that was downloaded. `engineKept` is true
 * when the engine is on this PC, and also when its state could not be read: it may be, and the card says so and
 * offers to try again.
 */
export function aiGroupsShown(
  ai: Pick<
    Settings['ai'],
    | 'useAzureOpenAi'
    | 'llmProviders'
    | 'localOnly'
    | 'agentEnabled'
    | 'agentTeamEnabled'
    | 'agentReadPages'
    | 'agentDeveloper'
    | 'agentPlugins'
    | 'developerFolder'
    | 'agentMode'
    | 'guardianReview'
    | 'customBees'
    | 'driveEnabled'
    | 'agentActiveContext'
    | 'personality'
    | 'instructions'
  >,
  engineKept: boolean,
  /** The last change of the bees of the user was refused: the card stays, with its words, though there is no bee on it now. */
  beesFailed = false,
): AiGroups {
  const withModels = hasModels(ai);
  return {
    routing: withModels || ai.localOnly,
    personality: withModels || ai.personality !== DEFAULT_PERSONALITY || ai.instructions !== '',
    // Everything on the card that was switched on or chosen keeps it where it can be switched off or reset: the tasks, the bees, the reading of web pages and of the project folder, the way of thinking and
    // the Guardian Bee.
    agent:
      withModels ||
      ai.agentEnabled ||
      ai.agentTeamEnabled ||
      ai.agentReadPages ||
      ai.agentDeveloper ||
      ai.agentPlugins ||
      ai.developerFolder !== '' ||
      ai.agentMode !== 'deliberate' ||
      ai.guardianReview !== 'off',
    bees: ai.agentTeamEnabled || ai.customBees.length > 0 || beesFailed,
    drive: withModels || ai.driveEnabled || engineKept || ai.agentActiveContext,
  };
}

/**
 * The cloud models that are switched on and have no price: a spending limit cannot count them, so while
 * one is set they are not asked. The settings page says so before anyone is surprised by it.
 */
export function unpricedCloudModels(ai: AiSettings): string[] {
  const names: string[] = [];
  if (ai.useAzureOpenAi && ai.azurePrice === null) names.push(AZURE_LABEL);
  for (const provider of ai.llmProviders) {
    if (provider.enabled && placeOf(provider) === 'cloud' && provider.price === null) {
      names.push(provider.label);
    }
  }
  return names;
}

const LIMIT_PROBLEM =
  'Write an amount in US dollars, for example 5 or 12.50. Leave it empty for no limit.';
const MAX_LIMIT = 100_000;

/** "12.50" to 12.5; an empty text is "no limit". */
export function parseLimit(
  text: string,
): { ok: true; limit: number | null } | { ok: false; message: string } {
  // A dollar sign is welcome before an amount, but a sign on its own is not an empty field.
  const trimmed = text.trim().replace(/^\$\s*(?=\d)/, '');
  if (trimmed === '') return { ok: true, limit: null };
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(trimmed)) return { ok: false, message: LIMIT_PROBLEM };
  const limit = Number(trimmed);
  return limit > MAX_LIMIT ? { ok: false, message: LIMIT_PROBLEM } : { ok: true, limit };
}

export function formatLimit(limit: number | null): string {
  if (limit === null) return '';
  return Number.isInteger(limit) ? String(limit) : limit.toFixed(2);
}

export function formatUsd(amount: number): string {
  if (amount === 0) return '$0.00';
  if (amount < 0.0001) return 'less than $0.0001';
  return amount < 0.01 ? `$${amount.toFixed(4)}` : `$${amount.toFixed(2)}`;
}

function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

/** "December 2026" from "2026-12". */
export function formatMonth(key: string): string {
  const [year, month] = key.split('-').map(Number);
  if (year === undefined || month === undefined) return key;
  return new Date(year, month - 1, 1).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });
}

export type UsagePlace = 'this-pc' | 'cloud' | 'gone';

export interface UsageRow {
  id: string;
  label: string;
  place: UsagePlace;
  text: string;
}

function tokensText(counts: UsageCounts): string {
  return `${pluralize(counts.requests, 'request')}, ${formatCount(counts.inputTokens)} tokens in, ${formatCount(counts.outputTokens)} tokens out`;
}

/** What it cost, in words: nothing on this PC; an estimate in the cloud, and what could not be estimated. */
function costText(counts: UsageCounts, place: UsagePlace): string {
  if (place === 'this-pc') return 'free, on this PC';
  if (counts.requests > 0 && counts.unpricedRequests === counts.requests) {
    return 'no price entered, so no estimate';
  }
  const estimate = counts.costUsd > 0 ? `about ${formatUsd(counts.costUsd)}` : formatUsd(0);
  return counts.unpricedRequests > 0
    ? `${estimate}, not counting ${pluralize(counts.unpricedRequests, 'request')} with no price`
    : estimate;
}

/** The text of one line of the usage: counts first, then the cost. */
export function describeUsage(counts: UsageCounts, place: UsagePlace): string {
  return `${tokensText(counts)}; ${costText(counts, place)}.`;
}

/** One line per model that was used this month, named as in Settings (a model that was removed since keeps its id). */
export function usageRows(summary: UsageSummary, ai: Pick<AiSettings, 'llmProviders'>): UsageRow[] {
  return summary.byProvider.map(({ id, counts }): UsageRow => {
    const provider = ai.llmProviders.find((candidate) => candidate.id === id);
    const label = id === AZURE_PROVIDER_ID ? AZURE_LABEL : (provider?.label ?? `${id} (removed)`);
    const place: UsagePlace =
      id === AZURE_PROVIDER_ID ? 'cloud' : provider === undefined ? 'gone' : placeOf(provider);
    return { id, label, place, text: describeUsage(counts, place) };
  });
}

/** What the month looks like next to the limit, or null when there is no limit. */
export function limitNote(
  limitUsd: number | null,
  spentUsd: number,
): { tone: 'info' | 'warning'; text: string } | null {
  const remaining = remainingUnderLimit(limitUsd, spentUsd);
  if (limitUsd === null || remaining === null) return null;
  if (remaining <= 0) {
    return {
      tone: 'warning',
      text: 'The limit is reached, so cloud models are not asked until next month or until you raise it. Models on this PC still answer.',
    };
  }
  return {
    tone: 'info',
    text: `${formatUsd(remaining)} left of ${formatUsd(limitUsd)} this month.`,
  };
}

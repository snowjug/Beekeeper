/** Helpers of the "Language models" part of Settings > AI: presets, ids, prices and what a field may hold. */
import {
  answersOnThisPc,
  isLoopbackUrl,
  type ModelPrice,
  type ReasoningTier,
} from '@shared/ai/providers';
import {
  AZURE_PROVIDER_ID,
  LlmProviderSchema,
  MAX_LLM_PROVIDERS,
  type LlmProvider,
} from '@shared/ai/settings';

/** Where a new model usually lives: a starting point the user then adjusts. */
export interface ProviderPreset {
  key: 'ollama' | 'lmstudio' | 'openai' | 'other';
  title: string;
  description: string;
  baseUrl: string;
  model: string;
  tier: ReasoningTier;
  vision: boolean;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    key: 'ollama',
    title: 'Ollama (on this PC)',
    description:
      'A model that runs on this PC with Ollama. Nothing leaves it, and no key is needed.',
    baseUrl: 'http://localhost:11434/v1',
    model: 'llama3.2',
    tier: 'fast',
    vision: false,
  },
  {
    key: 'lmstudio',
    title: 'LM Studio (on this PC)',
    description: 'A model that runs on this PC with LM Studio’s local server. No key is needed.',
    baseUrl: 'http://localhost:1234/v1',
    model: 'local-model',
    tier: 'fast',
    vision: false,
  },
  {
    key: 'openai',
    title: 'OpenAI',
    description: 'OpenAI’s own service, with your own key. Questions are sent to OpenAI.',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    tier: 'fast',
    vision: true,
  },
  {
    key: 'other',
    title: 'Another server',
    description: 'Any service or server that speaks the OpenAI chat protocol.',
    baseUrl: 'https://example.com/v1',
    model: 'model',
    tier: 'balanced',
    vision: false,
  },
];

const MAX_ID_LENGTH = 28;

export const TIER_OPTIONS = [
  { value: 'fast', label: 'Quick answers' },
  { value: 'balanced', label: 'In between' },
  { value: 'deliberate', label: 'Careful thinking' },
] as const satisfies ReadonlyArray<{ value: ReasoningTier; label: string }>;

export function isTier(value: string): value is ReasoningTier {
  return TIER_OPTIONS.some((option) => option.value === value);
}

/** An id for a new provider from the name it was given: letters, digits and dashes, and never taken. */
export function newProviderId(label: string, taken: ReadonlySet<string>): string {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, MAX_ID_LENGTH)
      .replace(/-+$/g, '') || 'model';
  const used = (id: string): boolean => taken.has(id) || id === AZURE_PROVIDER_ID;
  if (!used(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, MAX_ID_LENGTH - suffix.length)}${suffix}`;
    if (!used(candidate)) return candidate;
  }
}

/**
 * A new provider from a preset. It starts switched off, so that a model that is not set up yet is not asked: the user
 * checks the address and the model, adds the key of a cloud model and switches it on, which the test needs, and tests it.
 */
export function providerFromPreset(
  preset: ProviderPreset,
  label: string,
  existing: readonly Pick<LlmProvider, 'id'>[],
): LlmProvider {
  const name = label.trim() === '' ? preset.title.replace(/\s*\(on this PC\)$/, '') : label.trim();
  return LlmProviderSchema.parse({
    id: newProviderId(name, new Set(existing.map((provider) => provider.id))),
    label: name.slice(0, 60),
    baseUrl: preset.baseUrl,
    model: preset.model,
    tier: preset.tier,
    tools: true,
    vision: preset.vision,
    price: null,
    enabled: false,
  });
}

export function canAddProvider(count: number): boolean {
  return count < MAX_LLM_PROVIDERS;
}

type ProviderField = 'label' | 'baseUrl' | 'model';

const FIELD_PROBLEMS: Readonly<Record<ProviderField, string>> = {
  label: 'Give it a name, up to 60 characters.',
  baseUrl:
    'Use https, or http for a server on this PC, for example http://localhost:11434/v1. No password in the address.',
  model: 'Use the model name the server knows, for example llama3.2 or gpt-4o-mini.',
};

/** A problem for the text of one field, or null when it may be saved. */
export function validateProviderField(field: ProviderField, value: string): string | null {
  return LlmProviderSchema.shape[field].safeParse(value).success ? null : FIELD_PROBLEMS[field];
}

const PRICE_PROBLEM =
  'Write the two prices in US dollars per million tokens, input then output, for example 0.15 / 0.60. Leave it empty if you do not know them.';

/** "0.15 / 0.6" or "0.15, 0.6" to a price; an empty text is "not known". */
export function parsePrice(
  text: string,
): { ok: true; price: ModelPrice | null } | { ok: false; message: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, price: null };
  const parts = trimmed.split(/\s*[/,;]\s*/);
  if (parts.length !== 2 || parts.some((part) => !/^\d+(\.\d+)?$/.test(part))) {
    return { ok: false, message: PRICE_PROBLEM };
  }
  const [inputPerMillion, outputPerMillion] = parts.map(Number) as [number, number];
  const price = { inputPerMillion, outputPerMillion };
  return LlmProviderSchema.shape.price.safeParse(price).success
    ? { ok: true, price }
    : { ok: false, message: PRICE_PROBLEM };
}

export function formatPrice(price: ModelPrice | null): string {
  return price === null ? '' : `${price.inputPerMillion} / ${price.outputPerMillion}`;
}

/** Whether a model is on this PC or in the cloud, which is what decides if a question leaves the PC: one that a server on this PC only passes on to the cloud is in the cloud. */
export function placeOf(provider: Pick<LlmProvider, 'baseUrl' | 'model'>): 'this-pc' | 'cloud' {
  return answersOnThisPc(provider.baseUrl, provider.model) ? 'this-pc' : 'cloud';
}

/** What is still missing before a model can be used, in words; null when nothing is. */
export function whatIsMissing(
  provider: Pick<LlmProvider, 'baseUrl' | 'enabled'>,
  keyHint: string | null,
): { tone: 'warning' | 'info'; text: string } | null {
  // A server on this PC needs no key, also for a model that it only passes on to the cloud.
  if (!isLoopbackUrl(provider.baseUrl) && keyHint === null) {
    return {
      tone: 'warning',
      text: 'It is in the cloud, so it needs your key before it can be used.',
    };
  }
  if (!provider.enabled) {
    return {
      tone: 'info',
      text: 'It is switched off. Check the address and the model name, switch it on, then press Test connection.',
    };
  }
  return null;
}

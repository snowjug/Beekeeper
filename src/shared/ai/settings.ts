/**
 * The language-model settings: the providers the user added, and how they are chosen between. The
 * Azure OpenAI deployment has always been configured by the flat fields of the AI section; it is one more
 * provider here, under the fixed id "azure". Keys are never part of the settings: they live in the
 * encrypted key store under the provider's id.
 */
import { z } from 'zod';
import { REASONING_TIERS, safeBaseUrl } from './providers';

export const AZURE_PROVIDER_ID = 'azure';
export const MAX_LLM_PROVIDERS = 6;

/** Name of the key of a provider in the encrypted key store. */
export const LLM_KEY_PATTERN = /^llm:[a-z0-9][a-z0-9-]{0,30}$/;

export function llmKeyName(providerId: string): `llm:${string}` {
  return `llm:${providerId}`;
}

export const ModelPriceSchema = z.object({
  inputPerMillion: z.number().min(0).max(10_000),
  outputPerMillion: z.number().min(0).max(10_000),
});

export const LlmProviderSchema = z.object({
  /** Stable and unique; "azure" is taken. */
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,30}$/)
    .refine((id) => id !== AZURE_PROVIDER_ID, 'That name is taken'),
  label: z.string().trim().min(1).max(60),
  /** https, or http for a server on this PC: `https://api.openai.com/v1`, `http://localhost:11434/v1`. */
  baseUrl: z
    .string()
    .trim()
    .max(300)
    .refine((value) => safeBaseUrl(value) !== null, 'Use https, or http for a server on this PC'),
  model: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][\w.:/@+-]{0,99}$/),
  tier: z.enum(REASONING_TIERS).default('balanced'),
  tools: z.boolean().default(true),
  vision: z.boolean().default(false),
  /** What it costs, from the provider's price list; without it a spending limit cannot count it. */
  price: ModelPriceSchema.nullable().default(null),
  enabled: z.boolean().default(true),
});

export type LlmProvider = z.infer<typeof LlmProviderSchema>;

export const LlmProvidersSchema = z
  .array(LlmProviderSchema)
  .max(MAX_LLM_PROVIDERS)
  .refine((list) => new Set(list.map((provider) => provider.id)).size === list.length, {
    message: 'Provider names must be different',
  });

export const ANSWER_MODES = ['fast', 'deliberate'] as const;
export type AnswerMode = (typeof ANSWER_MODES)[number];

/** The settings fields this adds to the AI section; each has a default, so older files still load. */
export const aiModelsShape = {
  /** How the Azure deployment is used, next to the other providers. */
  azureTier: z.enum(REASONING_TIERS).default('balanced'),
  azureVision: z.boolean().default(true),
  azurePrice: ModelPriceSchema.nullable().default(null),
  llmProviders: LlmProvidersSchema.default([]),
  /** Quick answers, or more time to think. */
  answerMode: z.enum(ANSWER_MODES).default('fast'),
  /** A provider the user prefers for each mode; empty means "choose for me". */
  preferredFast: z.string().max(40).default(''),
  preferredDeliberate: z.string().max(40).default(''),
  /** Questions to a language model may not leave this PC. */
  localOnly: z.boolean().default(false),
  /** Stops cloud models for the rest of the month once the estimate reaches this many US dollars. */
  monthlyLimitUsd: z.number().min(0).max(100_000).nullable().default(null),
};

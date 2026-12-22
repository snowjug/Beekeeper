/**
 * The two concrete providers, both on the chat-completions adapter: any OpenAI-compatible server (OpenAI
 * itself, or a local one such as Ollama through its base URL) and an Azure OpenAI deployment. They check
 * the address before a key can go anywhere: https, or plain http only for a server on this very PC, and
 * never a password inside the address.
 */
import {
  answersOnThisPc,
  isLoopbackUrl,
  safeBaseUrl,
  type ModelCapability,
  type ModelPrice,
  type ProviderInfo,
  type ReasoningTier,
} from '@shared/ai/providers';
import type { Logger } from '@shared/logger';
import type { ChatProvider } from './chat';
import { AiError, failureMessage } from './errors';
import { buildChatUrl } from './azureOpenAi';
import { createWireProvider, type WireBodyOptions } from './openaiWire';

interface Common {
  id: string;
  label: string;
  tier: ReasoningTier;
  capabilities: readonly ModelCapability[];
  price: ModelPrice | null;
  fetch: typeof fetch;
  logger?: Logger;
  headerTimeoutMs?: number;
  idleTimeoutMs?: number;
}

export interface OpenAiCompatibleConfig extends Common {
  /** For example `https://api.openai.com/v1` or `http://localhost:11434/v1`. */
  baseUrl: string;
  model: string;
  /** The key, read when a request is made; null for a server that needs none (Ollama). */
  apiKey: () => string | null;
  body?: Omit<WireBodyOptions, 'extra'>;
}

export interface AzureProviderConfig extends Common {
  /** `https://<resource>.openai.azure.com` */
  endpoint: string;
  deployment: string;
  apiVersion: string;
  apiKey: () => string | null;
  body?: Omit<WireBodyOptions, 'extra'>;
}

function unconfigured(label: string): AiError {
  return new AiError('unconfigured', failureMessage('unconfigured', label));
}

export function createOpenAiCompatibleProvider(config: OpenAiCompatibleConfig): ChatProvider {
  const base = safeBaseUrl(config.baseUrl);
  if (base === null || config.model.trim() === '') throw unconfigured(config.label);
  const info: ProviderInfo = {
    id: config.id,
    label: config.label,
    kind: 'openai-compatible',
    model: config.model,
    local: answersOnThisPc(base, config.model),
    tier: config.tier,
    capabilities: config.capabilities,
    price: config.price,
    endpoint: base,
  };
  return createWireProvider({
    info,
    url: `${base}/chat/completions`,
    headers: (): Record<string, string> => {
      const key = config.apiKey();
      if (key !== null && key !== '') return { Authorization: `Bearer ${key}` };
      // A server on this PC may need no key; one in the cloud is useless without it.
      if (isLoopbackUrl(base)) return {};
      throw unconfigured(config.label);
    },
    body: { ...config.body, extra: { model: config.model } },
    fetch: config.fetch,
    ...(config.logger === undefined ? {} : { logger: config.logger }),
    ...(config.headerTimeoutMs === undefined ? {} : { headerTimeoutMs: config.headerTimeoutMs }),
    ...(config.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: config.idleTimeoutMs }),
  });
}

export function createAzureProvider(config: AzureProviderConfig): ChatProvider {
  const endpoint = config.endpoint.trim();
  const base = safeBaseUrl(endpoint);
  if (base === null || !base.startsWith('https://') || config.deployment.trim() === '') {
    throw unconfigured(config.label);
  }
  const info: ProviderInfo = {
    id: config.id,
    label: config.label,
    kind: 'azure-openai',
    model: config.deployment,
    local: false,
    tier: config.tier,
    capabilities: config.capabilities,
    price: config.price,
    endpoint: base,
  };
  return createWireProvider({
    info,
    url: buildChatUrl({
      endpoint: base,
      deployment: config.deployment,
      apiVersion: config.apiVersion,
      apiKey: '',
    }),
    headers: (): Record<string, string> => {
      const key = config.apiKey();
      if (key === null || key === '') throw unconfigured(config.label);
      return { 'api-key': key };
    },
    body: { ...config.body },
    fetch: config.fetch,
    ...(config.logger === undefined ? {} : { logger: config.logger }),
    ...(config.headerTimeoutMs === undefined ? {} : { headerTimeoutMs: config.headerTimeoutMs }),
    ...(config.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: config.idleTimeoutMs }),
  });
}

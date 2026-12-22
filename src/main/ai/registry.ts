/**
 * The language models that are set up and switched on, built from the settings and the key store each time
 * they are asked for, so a change counts at once. A cloud provider with no key is not listed (it could only
 * fail); a provider on this PC needs none.
 */
import {
  answersOnThisPc,
  isLoopbackUrl,
  originOfAddress,
  safeBaseUrl,
  type ModelCapability,
  type ProviderInfo,
} from '@shared/ai/providers';
import { AZURE_PROVIDER_ID, llmKeyName, type LlmProvider } from '@shared/ai/settings';
import type { Logger } from '@shared/logger';
import type { Settings } from '@shared/settings';
import type { AzureEnv } from '../env';
import type { SecretName } from '../services/secureKeys';
import { resolveAzureConfig } from './azureConfig';
import type { ChatProvider } from './chat';
import { createAzureProvider, createOpenAiCompatibleProvider } from './endpoints';
import { AiError, failureMessage } from './errors';

export interface RegistryDeps {
  settings: () => Settings;
  keys: { get(name: SecretName): string | null };
  env: AzureEnv;
  fetch: typeof fetch;
  logger: Logger;
}

export interface Registry {
  /** The providers that can be used now, in the order the user keeps them (Azure first). */
  list(): ProviderInfo[];
  /** Makes the provider of an entry of `list()`; throws `unconfigured` when it is gone or incomplete. */
  open(info: ProviderInfo): ChatProvider;
}

function capabilitiesOf(provider: Pick<LlmProvider, 'tools' | 'vision'>): ModelCapability[] {
  return [
    ...(provider.tools ? (['tools'] as const) : []),
    ...(provider.vision ? (['vision'] as const) : []),
  ];
}

export function createRegistry(deps: RegistryDeps): Registry {
  const azureInfo = (settings: Settings): ProviderInfo | null => {
    if (!settings.ai.useAzureOpenAi) return null;
    const config = resolveAzureConfig(settings, deps.keys, deps.env);
    if (config === null) return null;
    return {
      id: AZURE_PROVIDER_ID,
      label: 'Azure OpenAI',
      kind: 'azure-openai',
      model: config.deployment,
      local: false,
      tier: settings.ai.azureTier,
      capabilities: capabilitiesOf({ tools: true, vision: settings.ai.azureVision }),
      price: settings.ai.azurePrice,
      endpoint: config.endpoint,
    };
  };

  const llmInfo = (provider: LlmProvider): ProviderInfo | null => {
    if (!provider.enabled) return null;
    const base = safeBaseUrl(provider.baseUrl);
    if (base === null) return null;
    const key = deps.keys.get(llmKeyName(provider.id));
    // A server on this PC needs no key, though a model that it only passes on to the cloud is not on this PC.
    if (!isLoopbackUrl(base) && (key === null || key === '')) return null;
    return {
      id: provider.id,
      label: provider.label,
      kind: 'openai-compatible',
      model: provider.model,
      local: answersOnThisPc(base, provider.model),
      tier: provider.tier,
      capabilities: capabilitiesOf(provider),
      price: provider.price,
      endpoint: base,
    };
  };

  return {
    list() {
      const settings = deps.settings();
      const listed: ProviderInfo[] = [];
      const azure = azureInfo(settings);
      if (azure !== null) listed.push(azure);
      for (const provider of settings.ai.llmProviders) {
        const info = llmInfo(provider);
        if (info !== null) listed.push(info);
      }
      return listed;
    },

    open(info) {
      const settings = deps.settings();
      const common = { fetch: deps.fetch, logger: deps.logger };
      if (info.id === AZURE_PROVIDER_ID) {
        const config = resolveAzureConfig(settings, deps.keys, deps.env);
        if (config === null || !settings.ai.useAzureOpenAi) {
          throw new AiError('unconfigured', failureMessage('unconfigured', info.label));
        }
        return createAzureProvider({
          ...common,
          id: AZURE_PROVIDER_ID,
          label: info.label,
          endpoint: config.endpoint,
          deployment: config.deployment,
          apiVersion: config.apiVersion,
          // The key is for the address in use now: a request that was prepared for another address is not given it.
          apiKey: () => {
            const now = resolveAzureConfig(deps.settings(), deps.keys, deps.env);
            return now !== null &&
              originOfAddress(now.endpoint) === originOfAddress(config.endpoint)
              ? now.apiKey
              : null;
          },
          tier: settings.ai.azureTier,
          // What it can do is read from the settings of now, like its price: the entry that was listed may be out of date.
          capabilities: capabilitiesOf({ tools: true, vision: settings.ai.azureVision }),
          price: settings.ai.azurePrice,
        });
      }
      const provider = settings.ai.llmProviders.find((candidate) => candidate.id === info.id);
      if (provider === undefined || !provider.enabled) {
        throw new AiError('unconfigured', failureMessage('unconfigured', info.label));
      }
      return createOpenAiCompatibleProvider({
        ...common,
        id: provider.id,
        label: provider.label,
        baseUrl: provider.baseUrl,
        model: provider.model,
        apiKey: () => {
          const now = deps
            .settings()
            .ai.llmProviders.find((candidate) => candidate.id === provider.id);
          // The key is for the address in use now: a request that was prepared for another address is not given it.
          return now !== undefined &&
            originOfAddress(now.baseUrl) === originOfAddress(provider.baseUrl)
            ? deps.keys.get(llmKeyName(provider.id))
            : null;
        },
        tier: provider.tier,
        capabilities: capabilitiesOf(provider),
        price: provider.price,
      });
    },
  };
}

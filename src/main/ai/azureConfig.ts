/** The Azure OpenAI deployment as the user configured it: Settings first, then the environment. */
import { safeBaseUrl } from '@shared/ai/providers';
import type { Settings } from '@shared/settings';
import type { AzureEnv } from '../env';
import type { AzureOpenAiConfig } from './azureOpenAi';

export const DEFAULT_AZURE_API_VERSION = '2024-10-21';

/**
 * Endpoint, deployment and key together, or null when something is missing or the endpoint is not one the key may go to:
 * https, with no user name, query or fragment, as for every other model's address (the host of an address with a user
 * name is the part after the "@"). Values typed in Settings win over the ones from environment variables or a `.env` file.
 */
export function resolveAzureConfig(
  settings: Settings,
  keys: { get(name: 'openai'): string | null },
  env: AzureEnv,
): AzureOpenAiConfig | null {
  const { ai } = settings;
  const typed = (ai.openAiEndpoint || env.openAiEndpoint || '').trim();
  const endpoint = typed === '' ? null : safeBaseUrl(typed);
  const deployment = (ai.openAiDeployment || env.openAiDeployment || '').trim();
  const apiVersion = (
    ai.openAiApiVersion ||
    env.openAiApiVersion ||
    DEFAULT_AZURE_API_VERSION
  ).trim();
  const apiKey = keys.get('openai');
  if (endpoint === null || !endpoint.startsWith('https://') || !deployment || !apiKey) return null;
  return { endpoint, deployment, apiVersion, apiKey };
}

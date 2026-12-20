/**
 * A key goes only to the address it was entered for. Keys are kept by the name of a provider (or of Azure), not by
 * where they are sent, so an address that is changed afterwards would send the old key to a new place: a server of
 * someone else's, with the first question. The key is therefore deleted at the moment its address moves to another host
 * (another origin: scheme, host or port), or its provider is removed (a new one with the same name must not inherit it);
 * the user enters it again for the new place. A change of the path, of the case or of a trailing slash is the same place.
 *
 * The address of Azure is the endpoint typed in Settings, else the one that the environment gives (AZURE_OPENAI_ENDPOINT):
 * that is where the key goes, so that is the address that is held to. The key store keeps each key with the origin it was
 * first used for and gives it for that origin only (see `SecureKeys`), which also holds across restarts, for a key that
 * comes from the environment (it is for the endpoint of the environment) and when an address is changed while Beekeeper is
 * not running; deleting the key at the moment of the change is what a person sees.
 */
import { originOfAddress, safeBaseUrl } from '@shared/ai/providers';
import { llmKeyName } from '@shared/ai/settings';
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import type { Settings } from '@shared/settings';
import type { AzureEnv } from '../env';
import type { SecretName } from '../services/secureKeys';

type AddressSettings = Pick<Settings['ai'], 'llmProviders' | 'openAiEndpoint'>;
type EnvEndpoint = Pick<AzureEnv, 'openAiEndpoint'>;

/** Where Azure requests go: the endpoint typed in Settings wins over the one of the environment. */
const azureAddress = (typed: string, envEndpoint: string | undefined): string =>
  typed.trim() === '' ? (envEndpoint ?? '') : typed;

/** The keys that no longer belong where the settings now send them. */
export function keysToForget(
  previous: AddressSettings,
  next: AddressSettings,
  envEndpoint = '',
): SecretName[] {
  const forgotten = new Set<SecretName>();
  for (const before of previous.llmProviders) {
    const after = next.llmProviders.find((candidate) => candidate.id === before.id);
    const was = originOfAddress(before.baseUrl);
    if (after === undefined || (was !== null && was !== originOfAddress(after.baseUrl))) {
      forgotten.add(llmKeyName(before.id));
    }
  }
  // Azure: a key that was entered before any endpoint was is not bound to anything yet.
  const wasAzure = originOfAddress(azureAddress(previous.openAiEndpoint, envEndpoint));
  const nowAzure = originOfAddress(azureAddress(next.openAiEndpoint, envEndpoint));
  if (wasAzure !== null && wasAzure !== nowAzure) forgotten.add('openai');
  return [...forgotten];
}

/**
 * Where each key is sent, as the settings say now: the origin of the Azure endpoint, or of the address of a provider;
 * null when there is none to send to yet; undefined for a key that has no address of the user's. The key store asks it
 * at every use.
 */
export function keyOrigins(
  settings: () => { ai: AddressSettings },
  env: EnvEndpoint,
): (name: SecretName) => string | null | undefined {
  return (name) => {
    const { ai } = settings();
    if (name === 'openai') {
      return originOfAddress(azureAddress(ai.openAiEndpoint, env.openAiEndpoint));
    }
    const provider = ai.llmProviders.find((candidate) => llmKeyName(candidate.id) === name);
    if (provider !== undefined) return originOfAddress(provider.baseUrl);
    return name.startsWith('llm:') ? null : undefined;
  };
}

/** The origin that the environment gives its key for: its endpoint, when that is an address a key may go to. */
export function envKeyOrigins(env: EnvEndpoint): Partial<Record<SecretName, string>> {
  const endpoint = env.openAiEndpoint;
  if (endpoint === undefined || safeBaseUrl(endpoint)?.startsWith('https://') !== true) return {};
  const origin = originOfAddress(endpoint);
  return origin === null ? {} : { openai: origin };
}

export interface KeyBindingDeps {
  settings: { onChange(listener: (next: Settings, previous: Settings) => void): () => void };
  keys: { delete(name: SecretName): Promise<void> };
  /** The endpoint of the environment is the address in use when none is typed in Settings. */
  env?: EnvEndpoint;
  logger: Logger;
}

/** Deletes the keys whose address moved, as the settings change. Returns what stops it. */
export function forgetKeysWhenAddressesMove(deps: KeyBindingDeps): () => void {
  return deps.settings.onChange((next, previous) => {
    for (const name of keysToForget(previous.ai, next.ai, deps.env?.openAiEndpoint ?? '')) {
      deps.keys.delete(name).catch((error: unknown) => {
        deps.logger.warn(
          `The key "${name}" could not be removed after its address changed`,
          failureForLog(error),
        );
      });
    }
  });
}

/**
 * A key goes only to the address it was entered for. Keys are kept by the name of a provider (or of Azure), not by
 * where they are sent, so an address that is changed afterwards would send the old key to a new place: a server of
 * someone else's, with the first question. The key is therefore deleted at the moment its address moves to another host
 * (another origin: scheme, host or port), or its provider is removed (a new one with the same name must not inherit it);
 * the user enters it again for the new place. A change of the path, of the case or of a trailing slash is the same place.
 */
import { llmKeyName } from '@shared/ai/settings';
import type { Logger } from '@shared/logger';
import type { Settings } from '@shared/settings';
import type { SecretName } from '../services/secureKeys';

type AddressSettings = Pick<Settings['ai'], 'llmProviders' | 'openAiEndpoint'>;

/** Where an address leads: scheme, host and port. Null for one that cannot lead anywhere. */
function originOf(address: string): string | null {
  try {
    return new URL(address.trim()).origin;
  } catch {
    return null;
  }
}

/** The keys that no longer belong where the settings now send them. */
export function keysToForget(previous: AddressSettings, next: AddressSettings): SecretName[] {
  const forgotten = new Set<SecretName>();
  for (const before of previous.llmProviders) {
    const after = next.llmProviders.find((candidate) => candidate.id === before.id);
    const was = originOf(before.baseUrl);
    if (after === undefined || (was !== null && was !== originOf(after.baseUrl))) {
      forgotten.add(llmKeyName(before.id));
    }
  }
  // Azure: a key that was entered before any endpoint was is not bound to anything yet.
  const wasAzure = originOf(previous.openAiEndpoint);
  if (wasAzure !== null && wasAzure !== originOf(next.openAiEndpoint)) forgotten.add('openai');
  return [...forgotten];
}

export interface KeyBindingDeps {
  settings: { onChange(listener: (next: Settings, previous: Settings) => void): () => void };
  keys: { delete(name: SecretName): Promise<void> };
  logger: Logger;
}

/** Deletes the keys whose address moved, as the settings change. Returns what stops it. */
export function forgetKeysWhenAddressesMove(deps: KeyBindingDeps): () => void {
  return deps.settings.onChange((next, previous) => {
    for (const name of keysToForget(previous.ai, next.ai)) {
      deps.keys.delete(name).catch((error: unknown) => {
        deps.logger.warn(`The key "${name}" could not be removed after its address changed`, error);
      });
    }
  });
}

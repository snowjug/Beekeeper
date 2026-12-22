/**
 * Where a live conversation goes (LV-02), from what the settings say now: the address, the headers and whether it stays on
 * this PC. The key is the one the chat uses, which the key store gives only for the address it was entered for
 * (keyBinding.ts); it is in the headers of the result and nowhere else.
 */
import { answersOnThisPc, isLoopbackUrl, originOfAddress, safeBaseUrl } from '@shared/ai/providers';
import { AZURE_PROVIDER_ID, llmKeyName } from '@shared/ai/settings';
import type { Settings } from '@shared/settings';
import type { AzureEnv } from '../../env';
import type { SecretName } from '../../services/secureKeys';

export type LiveProblem = 'no-service' | 'no-model' | 'bad-address' | 'no-key';

export type LiveDestination =
  | {
      ok: true;
      url: string;
      headers: Record<string, string>;
      local: boolean;
      host: string;
      origin: string;
    }
  | { ok: false; reason: LiveProblem };

/** What the user chose for live conversation: `azure` or the id of a provider of theirs, and the realtime model. */
export interface LiveChoice {
  service: string;
  model: string;
}

export interface DestinationDeps {
  ai: Pick<Settings['ai'], 'llmProviders' | 'openAiEndpoint'>;
  keys: { get(name: SecretName): string | null };
  env: Pick<AzureEnv, 'openAiEndpoint'>;
}

export type LiveAddress =
  | {
      ok: true;
      url: string;
      local: boolean;
      host: string;
      origin: string;
      /** Which key goes there, and the header it goes in. */
      key: SecretName;
      header: (key: string) => Record<string, string>;
    }
  | { ok: false; reason: Exclude<LiveProblem, 'no-key'> };

// A model or deployment name: no spaces, no control characters.
const MODEL = /^[^\s\p{Cc}]{1,128}$/u;

const bearer = (key: string): Record<string, string> => ({ Authorization: `Bearer ${key}` });
const apiKey = (key: string): Record<string, string> => ({ 'api-key': key });

function at(
  base: string,
  path: string,
  model: string,
  local: boolean,
  key: SecretName,
  header: (key: string) => Record<string, string>,
): LiveAddress {
  const url = `${base.replace(/^http/u, 'ws')}${path}?model=${encodeURIComponent(model)}`;
  return {
    ok: true,
    url,
    local,
    host: new URL(base).host,
    origin: originOfAddress(base) ?? base,
    key,
    header,
  };
}

/** The address of the settings, without the key: cheap enough to be asked at every piece of audio. */
export function liveAddress(
  choice: LiveChoice,
  deps: Pick<DestinationDeps, 'ai' | 'env'>,
): LiveAddress {
  const provider =
    choice.service === AZURE_PROVIDER_ID
      ? null
      : deps.ai.llmProviders.find((entry) => entry.id === choice.service && entry.enabled);
  if (provider === undefined) return { ok: false, reason: 'no-service' };
  const model = choice.model.trim();
  if (!MODEL.test(model)) return { ok: false, reason: 'no-model' };

  if (provider === null) {
    const typed = deps.ai.openAiEndpoint.trim();
    const base = safeBaseUrl(typed === '' ? (deps.env.openAiEndpoint ?? '') : typed);
    if (base === null || !base.startsWith('https://')) return { ok: false, reason: 'bad-address' };
    return at(base, '/openai/v1/realtime', model, false, 'openai', apiKey);
  }

  const base = safeBaseUrl(provider.baseUrl);
  if (base === null) return { ok: false, reason: 'bad-address' };
  return at(
    base,
    '/realtime',
    model,
    answersOnThisPc(base, model),
    llmKeyName(provider.id),
    bearer,
  );
}

/** Where a live conversation goes, with the key that goes there. A service that is not at an address of this PC needs one. */
export function liveDestination(choice: LiveChoice, deps: DestinationDeps): LiveDestination {
  const address = liveAddress(choice, deps);
  if (!address.ok) return address;
  const key = deps.keys.get(address.key) ?? '';
  if (key === '' && !isLoopbackUrl(address.url)) return { ok: false, reason: 'no-key' };
  return {
    ok: true,
    url: address.url,
    headers: key === '' ? {} : address.header(key),
    local: address.local,
    host: address.host,
    origin: address.origin,
  };
}

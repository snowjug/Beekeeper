/**
 * What the rest of Beekeeper knows about a language model, whoever provides it: where it runs, what it
 * can do, how fast and how costly it is. Plain data, so the router, the usage meter and the Settings
 * page all speak the same language. No secrets are ever part of it.
 */

export const PROVIDER_KINDS = ['azure-openai', 'openai-compatible'] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/** How a model is meant to be used: quick answers, everything in between, or careful reasoning. */
export const REASONING_TIERS = ['fast', 'balanced', 'deliberate'] as const;
export type ReasoningTier = (typeof REASONING_TIERS)[number];

/** What a task asks of a model. A model that cannot do it is never picked for it. */
export const MODEL_CAPABILITIES = ['tools', 'vision'] as const;
export type ModelCapability = (typeof MODEL_CAPABILITIES)[number];

/** US dollars per million tokens, as the user entered them from the provider's price list. */
export interface ModelPrice {
  inputPerMillion: number;
  outputPerMillion: number;
}

export interface ProviderInfo {
  /** Stable and unique among the configured providers. */
  id: string;
  /** What the user calls it ("Ollama llama3.2"); shown in messages. */
  label: string;
  kind: ProviderKind;
  model: string;
  /** Nothing leaves this PC: the endpoint is the PC itself. */
  local: boolean;
  tier: ReasoningTier;
  capabilities: readonly ModelCapability[];
  /** Null when the user has not said what it costs: its cost cannot be estimated. */
  price: ModelPrice | null;
  /**
   * Where its requests go, written the way `safeBaseUrl` writes an address, so that one place is always written the same
   * way. A route entry is for this address and no other: a provider that was made later from edited settings for another
   * address is not the entry that was chosen and allowed. The providers of the registry always say it.
   */
  endpoint?: string;
}

/**
 * Dollars for one million input plus one million output tokens, which is only used to put cheaper models
 * first. A local model costs nothing; a cloud model with no price is the last resort.
 */
export function unitCost(info: Pick<ProviderInfo, 'local' | 'price'>): number {
  if (info.local) return 0;
  return info.price === null
    ? Number.POSITIVE_INFINITY
    : info.price.inputPerMillion + info.price.outputPerMillion;
}

/** Estimated cost in US dollars of a request, or null when the price is unknown. A local model is free. */
export function estimateCost(
  info: Pick<ProviderInfo, 'local' | 'price'>,
  inputTokens: number,
  outputTokens: number,
): number | null {
  if (info.local) return 0;
  if (info.price === null) return null;
  return (
    (inputTokens * info.price.inputPerMillion + outputTokens * info.price.outputPerMillion) /
    1_000_000
  );
}

/**
 * True when a URL points at this very PC (localhost or an address of 127.0.0.0/8 or ::1), which is the
 * only way for a language-model server to count as local. A name that merely starts with "localhost" or
 * "127.", an address on the home network or "0.0.0.0" do not.
 */
export function isLoopbackUrl(value: string): boolean {
  let host: string;
  try {
    host = new URL(value).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === 'localhost' || host === '[::1]') return true;
  const octets = host.split('.');
  if (octets.length !== 4 || octets[0] !== '127') return false;
  return octets.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

/**
 * Whether a model of a server is one that the server only passes on to the cloud: Ollama answers its cloud models (`gpt-oss:120b-cloud`, `glm-4.6:cloud`) at its address on this PC and sends
 * what it is asked to its own servers.
 */
export function isCloudModelName(model: string): boolean {
  return /[:-]cloud$/i.test(model.trim());
}

/** Whether what is sent to a model stays on this PC: its address is of this PC, and the model is not one that is only passed on from there. */
export function answersOnThisPc(baseUrl: string, model: string): boolean {
  return isLoopbackUrl(baseUrl) && !isCloudModelName(model);
}

/**
 * The base address of a language-model server without trailing slashes, or null when a key must not be
 * sent there: https, or plain http only for a server on this very PC, and never a password, a query or a
 * fragment inside the address (secrets belong in the key store, not in a setting).
 */
export function safeBaseUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '') return null;
  if (url.search !== '' || url.hash !== '') return null;
  const secure = url.protocol === 'https:';
  const onThisPc = url.protocol === 'http:' && isLoopbackUrl(url.href);
  if (!secure && !onThisPc) return null;
  return url.href.replace(/\/+$/, '');
}

/**
 * Where an address leads: its scheme, host and port, and no path ("https://a.example/v1" and "https://A.example:443"
 * are one place). Null for an address that cannot lead anywhere.
 */
export function originOfAddress(address: string): string | null {
  try {
    const { origin } = new URL(address.trim());
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

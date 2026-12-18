/** Failures of language-model providers: one error type, and what each kind means for what happens next. */

export type AiErrorKind =
  | 'unconfigured'
  | 'auth'
  | 'not-found'
  | 'rate-limit'
  | 'content-filter'
  | 'bad-request'
  | 'server'
  | 'network'
  | 'timeout'
  | 'aborted'
  | 'budget'
  | 'no-provider';

export class AiError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

/**
 * Kinds where another provider may well succeed, because the trouble is with the provider and not with
 * the request. A request that was refused for its content or its shape (`content-filter`, `bad-request`),
 * a spending limit and a cancellation are final: asking someone else would dodge a refusal the user
 * should hear about, or go against what they asked for.
 */
const FAIL_OVER: ReadonlySet<AiErrorKind> = new Set<AiErrorKind>([
  'unconfigured',
  'auth',
  'not-found',
  'rate-limit',
  'server',
  'network',
  'timeout',
]);

export function shouldFailOver(kind: AiErrorKind): boolean {
  return FAIL_OVER.has(kind);
}

/** One sentence for the user. It names the provider and never carries a key or a response body. */
export function failureMessage(kind: AiErrorKind, label: string): string {
  switch (kind) {
    case 'unconfigured':
      return `${label} is not set up. Check it in Settings > AI.`;
    case 'auth':
      return `${label} rejected the API key. Check the key in Settings > AI.`;
    case 'not-found':
      return `${label} could not find that model. Check the address and the model name in Settings > AI.`;
    case 'rate-limit':
      return `${label} is rate limiting requests right now. Try again in a moment.`;
    case 'content-filter':
      return `${label} declined to answer because of its content filter.`;
    case 'bad-request':
      return `${label} did not accept the request.`;
    case 'server':
      return `${label} had a problem answering. Try again in a moment.`;
    case 'network':
      return `I could not reach ${label}. Check your internet connection and the address in Settings > AI.`;
    case 'timeout':
      return `${label} took too long to respond.`;
    case 'aborted':
      return 'Cancelled.';
    case 'budget':
      return 'The monthly spending limit is reached, so no cloud model is used. Raise the limit in Settings > AI, or use a model on this PC.';
    case 'no-provider':
      return 'No language model is set up. Add one in Settings > AI.';
  }
}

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
  | 'unpriced'
  | 'no-provider'
  | 'local-only'
  | 'memory';

export class AiError extends Error {
  /**
   * The request had been sent to the provider when this failure came, and the provider did not say that it refused it: it may
   * have taken it, and bill for what its input holds, though nothing came of it that is counted (a cancel, a timeout, a
   * connection that was cut, a status of 500 or more, which a gateway can give after what is behind it took the request). The
   * provider that sent the request says so (see `createWireProvider`). A failure that comes from elsewhere (a limit, a setting,
   * a provider that is not set up), one that the provider answered with a status below 500 or with a redirect, and one of a
   * request that never left, do not.
   */
  billable = false;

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
 * a spending limit (also for a model that has no price to count it by), a setting that keeps questions on this PC,
 * the rule of the memories (what a task read of them may not go to a model in the cloud) and a cancellation are final:
 * asking someone else would dodge a refusal the user should hear about, or go against what they asked for.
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

/**
 * One sentence for the user. It names the provider and never carries a key or a response body. A model on
 * this PC is not reached over the internet, so for it a silence means "not running" or "still loading".
 */
export function failureMessage(kind: AiErrorKind, label: string, local = false): string {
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
      return local
        ? `I could not reach ${label}. Make sure it is running on this PC, and check the address in Settings > AI.`
        : `I could not reach ${label}. Check your internet connection and the address in Settings > AI.`;
    case 'timeout':
      return local
        ? `${label} took too long to answer. A model that was just started may still be loading: try again in a moment.`
        : `${label} took too long to respond.`;
    case 'aborted':
      return 'Cancelled.';
    case 'budget':
      return 'The monthly spending limit is reached, so no cloud model is used. Raise the limit in Settings > AI, or use a model on this PC.';
    case 'unpriced':
      return `${label} has no price in Settings > AI, so it cannot be counted against the spending limit. Add its price, or switch the limit off.`;
    case 'no-provider':
      return 'No language model is set up. Add one in Settings > AI.';
    case 'local-only':
      return 'Questions have to stay on this PC, so no cloud model is used. Turn that off in Settings > AI, or use a model on this PC.';
    case 'memory':
      return 'This task has used your memories, and they may not go to this model now: a model in the cloud has them only when Settings > Memory allows it, and nothing that was forgotten, or switched off, since is used again. Use a model on this PC, allow it there, or ask again.';
  }
}

/** One sentence for the user about any failure: an `AiError` already is one, anything else is a server problem. */
export function describeFailure(error: unknown): string {
  return error instanceof AiError ? error.message : failureMessage('server', 'The language model');
}

/** The error for an HTTP status that a provider answered with; the body only tells filters apart. */
export function errorFromHttpStatus(status: number, body: string, label: string): AiError {
  const make = (kind: AiErrorKind): AiError =>
    new AiError(kind, failureMessage(kind, label), status);
  if (status === 401 || status === 403) return make('auth');
  if (status === 404) return make('not-found');
  if (status === 408 || status === 504) return make('timeout');
  if (status === 429) return make('rate-limit');
  if (status === 400 || status === 422) {
    return /content_filter|ResponsibleAIPolicyViolation/i.test(body)
      ? make('content-filter')
      : make('bad-request');
  }
  return make('server');
}

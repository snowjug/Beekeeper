/**
 * Runs a request against the providers the router chose, best first, and moves on to the next one when
 * the trouble is the provider's (down, out of quota, bad key). It never moves on once the user has been
 * shown part of an answer (it cannot be taken back), after a refusal that another provider would only
 * dodge, or after a cancel. The caller hears which provider answered and when it switched.
 */
import type { ProviderInfo } from '@shared/ai/providers';
import { failureForLog } from '@shared/failure';
import { silentLogger, type Logger } from '@shared/logger';
import type { ChatEvent, ChatProvider, ChatRequest } from './chat';
import { AiError, failureMessage, shouldFailOver, type AiErrorKind } from './errors';

/** What a run adds to the events of the model itself. */
export type RunEvent =
  | ChatEvent
  /** The provider whose answer follows. Comes first, and again after every switch. */
  | { type: 'provider'; info: ProviderInfo }
  /** Another provider was taken because of `reason`; shown to the user, never silent. */
  | { type: 'fallback'; from: ProviderInfo; to: ProviderInfo; reason: AiErrorKind }
  /**
   * A provider that was asked has failed and the run moves on. It comes before the next one is checked, so that what
   * the failed one used is counted first: the next may not be let in over a limit that this one has just reached.
   * `billable` is there when its request had been sent and the provider did not refuse it: it may bill for what its input
   * holds, though nothing came of it (see `AiError.billable`).
   */
  | { type: 'attempt-failed'; info: ProviderInfo; billable?: true };

const SWITCH_REASONS: Readonly<Record<AiErrorKind, string>> = {
  unconfigured: 'it is not set up',
  auth: 'it rejected the key',
  'not-found': 'it could not find the model',
  'rate-limit': 'it is rate limiting requests',
  server: 'it had a problem',
  network: 'it could not be reached',
  timeout: 'it took too long',
  budget: 'the monthly spending limit is reached',
  unpriced: 'it has no price, so it cannot be counted against the spending limit',
  'content-filter': 'it declined to answer',
  'bad-request': 'it did not accept the request',
  aborted: 'it was cancelled',
  'no-provider': 'it is not available',
  'local-only': 'questions have to stay on this PC',
};

/** One sentence for the user about a switch: which provider was left, which was taken, and why. */
export function describeFallback(event: Extract<RunEvent, { type: 'fallback' }>): string {
  return `Switched from ${event.from.label} to ${event.to.label}: ${SWITCH_REASONS[event.reason]}.`;
}

export interface FallbackOptions {
  /** Makes the provider for a route entry; throws `unconfigured` when something it needs is missing. */
  open: (info: ProviderInfo) => ChatProvider;
  /**
   * Called before a provider is used. Throws an `AiError` of kind `budget` (the spending limit), `unpriced` (the limit
   * is on and the model has no price to be counted by) or `local-only` (the questions have to stay on this PC) to keep
   * a provider out of this run: the next one is tried, so a model on this PC can still answer.
   */
  allow?: (info: ProviderInfo) => void;
  /** Most providers to try for one request. Default 3. */
  maxAttempts?: number;
  logger?: Logger;
}

const DEFAULT_MAX_ATTEMPTS = 3;

interface Failure {
  info: ProviderInfo;
  error: AiError;
}

function normalize(raw: unknown, info: ProviderInfo, signal: AbortSignal, logger: Logger): AiError {
  if (raw instanceof AiError) return raw;
  if (signal.aborted) return new AiError('aborted', failureMessage('aborted', info.label));
  // A provider that throws anything but an AiError has a bug: say so in the log, never to the user.
  logger.warn(`Provider "${info.id}" threw something that is not an AiError:`, failureForLog(raw));
  return new AiError('server', failureMessage('server', info.label));
}

/** A provider the rules of the user keep out is not at fault: what went wrong for another one is the news. */
const KEPT_OUT: ReadonlySet<AiErrorKind> = new Set<AiErrorKind>([
  'budget',
  'unpriced',
  'local-only',
]);

/** The error the user should hear when every provider failed: an actionable one before a limit. */
function reportedFailure(failures: readonly Failure[]): AiError {
  const real = [...failures].reverse().find((failure) => !KEPT_OUT.has(failure.error.kind));
  const last = failures.at(-1);
  if (real !== undefined) return real.error;
  if (last !== undefined) return last.error;
  return new AiError('no-provider', failureMessage('no-provider', ''));
}

/**
 * Whether a provider that was made now is the one the route was made for. The route, the local-only rule and the
 * spending check were decided for the entry as it was listed; a provider is made from the settings as they are when
 * it is opened, and they may have been edited in between (a server on this PC changed to one in the cloud, or the
 * address of one in the cloud changed to another: the question, its picture and the key would go there). Only what
 * those decisions rest on has to be the same: a new name or tier decides nothing.
 */
function sameRoute(planned: ProviderInfo, actual: ProviderInfo): boolean {
  const abilities = (info: ProviderInfo): string => [...info.capabilities].sort().join(',');
  return (
    planned.id === actual.id &&
    planned.kind === actual.kind &&
    planned.model === actual.model &&
    planned.local === actual.local &&
    planned.endpoint === actual.endpoint &&
    JSON.stringify(planned.price) === JSON.stringify(actual.price) &&
    abilities(planned) === abilities(actual)
  );
}

export async function* streamWithFallback(
  candidates: readonly ProviderInfo[],
  request: ChatRequest,
  signal: AbortSignal,
  options: FallbackOptions,
): AsyncGenerator<RunEvent> {
  const logger = options.logger ?? silentLogger;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const failures: Failure[] = [];
  let attempts = 0;

  for (const info of candidates) {
    if (signal.aborted) throw new AiError('aborted', failureMessage('aborted', info.label));
    if (attempts >= maxAttempts) break;

    // A provider the spending limit or the privacy setting keeps out is skipped, and does not count as an attempt.
    try {
      options.allow?.(info);
    } catch (raw) {
      const error = normalize(raw, info, signal, logger);
      if (!KEPT_OUT.has(error.kind)) throw error;
      failures.push({ info, error });
      continue;
    }

    attempts += 1;
    // Output the user has been shown cannot be taken back: after it, a failure ends the run.
    let started = false;
    let finished = false;
    let announced = false;
    try {
      const provider = options.open(info);
      // Nothing is sent to a provider that is not the one that was chosen and allowed: it is as good as not set up.
      if (!sameRoute(info, provider.info)) {
        throw new AiError('unconfigured', failureMessage('unconfigured', info.label));
      }
      const previous = failures.at(-1);
      if (previous !== undefined) {
        yield { type: 'fallback', from: previous.info, to: info, reason: previous.error.kind };
      }
      announced = true;
      yield { type: 'provider', info };
      for await (const event of provider.stream(request, signal)) {
        if (event.type === 'text' || event.type === 'tool-call') started = true;
        if (event.type === 'done') finished = true;
        yield event;
      }
      // A stream that stopped without saying it was done was cut off. The provider answered, so it took the request: what it
      // bills for its input it bills, though nothing came of the answer.
      if (!finished) {
        const cutOff = new AiError('network', failureMessage('network', info.label, info.local));
        cutOff.billable = true;
        throw cutOff;
      }
      return;
    } catch (raw) {
      const error = normalize(raw, info, signal, logger);
      if (started || !shouldFailOver(error.kind)) throw error;
      failures.push({ info, error });
      // Only a provider that was asked has anything to be counted.
      if (announced) {
        yield {
          type: 'attempt-failed',
          info,
          ...(error.billable ? { billable: true as const } : {}),
        };
      }
    }
  }

  if (signal.aborted) throw new AiError('aborted', failureMessage('aborted', ''));
  throw reportedFailure(failures);
}

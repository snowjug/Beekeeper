/**
 * Runs a request against the providers the router chose, best first, and moves on to the next one when
 * the trouble is the provider's (down, out of quota, bad key). It never moves on once the user has been
 * shown part of an answer (it cannot be taken back), after a refusal that another provider would only
 * dodge, or after a cancel. The caller hears which provider answered and when it switched.
 *
 * The memories of a request (`request.memory`) are given to a provider only when the filter says so for that provider,
 * and it is asked for every attempt on its own: the same request goes to several providers in turn, and what was fine for
 * the first (a model on this PC) is not for the next (one in the cloud). Each provider is sent a request made for it from the
 * one that was given, which is never changed. What a provider is let in for, against the spending limit, is looked at for that
 * request too (`FallbackOptions.admit`), once it is made and before it is sent: that is the request that is counted for it.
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
  /**
   * Whether the memories that the request carried were sent to the provider that was just named. It follows the `provider`
   * event of every attempt, and only for a request that carried memories: `included` is what was really sent to that provider.
   */
  | { type: 'memory'; included: boolean; info: ProviderInfo }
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
  memory: 'the memories that this task used may not go to a model in the cloud',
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
  /**
   * Called with the request that a provider is going to be sent, when it has been made for it (the memories given to it, or not) and before
   * it is sent. What a provider is counted for, and what is held back for it while it is asked, is the request that it is sent, and that is
   * known only when the filter has answered for it, which is after `allow`: the limit is looked at for that request. Throws an `AiError` of
   * kind `budget` or `unpriced` to keep the provider out of this run, as `allow` does: nothing was sent to it, it is not announced and does
   * not count as an attempt, and the next one is tried. Anything else that it throws ends the run. Called for every provider that is sent a
   * request, with the very request that it is sent.
   */
  admit?: (info: ProviderInfo, request: ChatRequest) => void;
  /**
   * Whether the memories may be given to this provider: a model on this PC, or one in the cloud when the user lets it. It is asked in
   * two ways. With the block (`block` is its text) of the request, when it carries one: may this block go to this provider now, for every
   * attempt, when the provider has been opened and before its request is sent. And with the block that a conversation was made from, when
   * the request holds what was made from the memories (`memoryDerived`): may that conversation go to this provider, for every provider
   * before it is let in and once more when its request is made. The answer holds the user's word about the cloud and whether the memory is
   * still what that block was made from, so that what was forgotten, or switched off, since is not given again to any provider. A provider
   * that may not have the conversation is kept out of the run (kind `memory`), and when the answer has changed by the second time the run
   * ends. Anything but `true` is no: an answer that is not a boolean, or a filter that throws, keeps the memories out and never stops the
   * run. Not given: the memories go to no provider.
   */
  memory?: (info: ProviderInfo, block?: string) => boolean;
  /** Most providers to try for one request. Default 3. */
  maxAttempts?: number;
  logger?: Logger;
}

const DEFAULT_MAX_ATTEMPTS = 3;

/** The memories that a request carries, when it carries some: a block of text that is not empty. */
function memoryOf(request: ChatRequest): string | undefined {
  return typeof request.memory === 'string' && request.memory !== '' ? request.memory : undefined;
}

/** The block that the conversation of a request was made from, when it holds what the memories said: a block of text that is not empty. */
function derivedFrom(request: ChatRequest): string | undefined {
  return typeof request.memoryDerived === 'string' && request.memoryDerived !== ''
    ? request.memoryDerived
    : undefined;
}

/** Whether a request carries memories to be given to a provider. */
function carriesMemory(request: ChatRequest): boolean {
  return memoryOf(request) !== undefined;
}

/**
 * The request that one provider is sent, made from the request that was given and leaving that one as it is. It never has the
 * fields `memory` and `memoryDerived`. When the provider may have the memories, the block goes in as one more system message, right
 * after the first system message (first of all when there is none), exactly as it was given. A request that has neither field at all
 * is sent as it is.
 */
export function requestForProvider(request: ChatRequest, withMemory: boolean): ChatRequest {
  if (!('memory' in request) && !('memoryDerived' in request) && !('refresh' in request))
    return request;
  const made: ChatRequest = { ...request };
  delete made.memory;
  delete made.memoryDerived;
  delete made.refresh;
  const block = memoryOf(request);
  if (!withMemory || block === undefined) return made;
  const after = request.messages.findIndex((message) => message.role === 'system') + 1;
  return {
    ...made,
    messages: [
      ...request.messages.slice(0, after),
      { role: 'system', content: block },
      ...request.messages.slice(after),
    ],
  };
}

/** Whether the filter lets the memories go to this provider: only a `true`, so that a filter that fails keeps them out. */
function mayGive(
  ask: FallbackOptions['memory'],
  info: ProviderInfo,
  block: string | undefined,
  logger: Logger,
): boolean {
  if (ask === undefined) return false;
  try {
    const answer: unknown = ask(info, block);
    if (answer === true) return true;
    if (answer !== false) {
      logger.warn(
        `The memory filter did not say yes or no for provider "${info.id}": none of the memories is sent.`,
      );
    }
  } catch (raw) {
    logger.warn(
      `The memory filter failed for provider "${info.id}": none of the memories is sent.`,
      failureForLog(raw),
    );
  }
  return false;
}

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
  'memory',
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
  // A conversation that holds what the memories said goes only where they may go, block or no block, and only while the memory is what the block that it was
  // made from was made of. Any other is let go as it is.
  const madeFrom = derivedFrom(request);
  const conversationMayGoTo = (info: ProviderInfo): boolean =>
    madeFrom === undefined || mayGive(options.memory, info, madeFrom, logger);
  const keptOutOfMemories = (info: ProviderInfo): AiError =>
    new AiError('memory', failureMessage('memory', info.label));

  for (const info of candidates) {
    if (signal.aborted) throw new AiError('aborted', failureMessage('aborted', info.label));
    if (attempts >= maxAttempts) break;

    // A provider that the conversation may not go to is kept out as one that a limit keeps out: not let in, not asked, not counted.
    if (!conversationMayGoTo(info)) {
      failures.push({ info, error: keptOutOfMemories(info) });
      continue;
    }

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
    // What is thrown for a provider that `admit` refused in a way that is no limit ends the run, as it does when `allow` throws it.
    let refused = false;
    try {
      const provider = options.open(info);
      // Nothing is sent to a provider that is not the one that was chosen and allowed: it is as good as not set up.
      if (!sameRoute(info, provider.info)) {
        throw new AiError('unconfigured', failureMessage('unconfigured', info.label));
      }
      // What this provider is sent is made now, from the request as it was given and for this attempt alone: whether the
      // memories may go to it is asked of the filter, for this provider, and what another provider was sent says nothing. The
      // conversation is asked about once more, for the answer may have changed since the provider was let in: then the run ends.
      if (!conversationMayGoTo(info)) throw keptOutOfMemories(info);
      // A provider that was tried first took its time: what was forgotten in it is taken out before this one is asked.
      const now =
        request.refresh === undefined ? request : { ...request, messages: request.refresh() };
      const carries = carriesMemory(now);
      const included = carries && mayGive(options.memory, info, memoryOf(now), logger);
      const sent = requestForProvider(now, included);
      // What a provider is counted for, and what is held back for it while it is asked, is what it is sent, which was not known when it
      // was let in: the limit is looked at for it now. A provider that it keeps out is kept out as one that `allow` keeps out: nothing was
      // sent to it, it is not announced and it is not one of the attempts, so that no switch is announced to it either.
      try {
        options.admit?.(info, sent);
      } catch (raw) {
        const error = normalize(raw, info, signal, logger);
        if (!KEPT_OUT.has(error.kind)) {
          refused = true;
          throw error;
        }
        attempts -= 1;
        failures.push({ info, error });
        continue;
      }
      const previous = failures.at(-1);
      if (previous !== undefined) {
        yield { type: 'fallback', from: previous.info, to: info, reason: previous.error.kind };
      }
      announced = true;
      yield { type: 'provider', info };
      if (carries) yield { type: 'memory', included, info };
      for await (const event of provider.stream(sent, signal)) {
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
      if (refused || started || !shouldFailOver(error.kind)) throw error;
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

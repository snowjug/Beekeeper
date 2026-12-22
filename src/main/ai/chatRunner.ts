/**
 * Answers a request with the language models that are set up: the router chooses and orders them from the
 * user's settings (quick or deliberate, what the task needs, whether it may leave this PC, the user's own
 * pick), the fallback moves on when a provider fails, and the meter counts what each one used and keeps
 * cloud models under the spending limit. Commands and the assistant only see this.
 */
import type { ModelCapability, ProviderInfo } from '@shared/ai/providers';
import type { AiTestResult } from '@shared/ipc/types';
import type { Logger } from '@shared/logger';
import type { Settings } from '@shared/settings';
import type { ChatRequest } from './chat';
import { AiError, describeFailure, failureMessage } from './errors';
import { streamWithFallback, type RunEvent } from './fallback';
import type { Registry } from './registry';
import { routeModels, type ReasoningMode, type RouteResult } from './router';
import type { CountedUsage, UsageMeter } from './usageMeter';

export interface RunOptions {
  /** What the task cannot do without, such as looking at a picture. */
  needs?: readonly ModelCapability[];
  /** Overrides the user's choice of quick or deliberate answers for this task. */
  mode?: ReasoningMode;
  /** Only a model on this PC, though the settings would let one in the cloud take over. */
  localOnly?: boolean;
  /** The one provider that is asked, by its id: no other takes over when it fails. */
  only?: string;
}

/** What a run may be asked to tell on the way. */
export interface RunHooks {
  /** What each provider that was asked was counted for, as the meter wrote it (tokens and cost): told as it is counted, one call for each provider. */
  counted?: (counted: CountedUsage) => void;
}

export interface ChatRunner {
  /** True when some model could answer now (a spending limit is only found out when asking). */
  isAvailable(options?: RunOptions): boolean;
  /** The model that would be asked first, or null when there is none. */
  first(options?: RunOptions): ProviderInfo | null;
  /** The name of that model, or an empty string when there is none. */
  firstModel(options?: RunOptions): string;
  /** Streams the run. Throws an `AiError`; the first of its events names the provider. */
  run(
    request: ChatRequest,
    signal: AbortSignal,
    options?: RunOptions,
    hooks?: RunHooks,
  ): AsyncGenerator<RunEvent>;
  /**
   * Asks one provider a tiny question, to see that its address, model and key work. Never throws. It is
   * not counted and not held back by the spending limit: the user asked for it, and it costs a few tokens.
   */
  test(id: string, signal: AbortSignal): Promise<AiTestResult>;
}

export interface ChatRunnerDeps {
  registry: Pick<Registry, 'list' | 'open'>;
  meter: Pick<UsageMeter, 'tally'>;
  settings: () => Settings;
  logger: Logger;
  /**
   * Whether the memories may be given to a provider: the block of a request, and a conversation that holds what was made from them
   * (`memoryDerived`, asked with the block that it was made from, which is good only while the memory is still what that block was made
   * from). The runner asks it for every provider that it tries, and a provider that may not have the block is sent the request without
   * it, and one that may not have the conversation is kept out. Not given: only a model on this PC has them, so that a model in the cloud
   * never does unless the one who wires the runner says so.
   */
  memoryAllowed?: (info: ProviderInfo, block?: string) => boolean;
}

/** What is allowed when nothing else is said: the memories stay on this PC. */
const onThisPc = (info: ProviderInfo): boolean => info.local === true;

export function createChatRunner(deps: ChatRunnerDeps): ChatRunner {
  const route = (options: RunOptions = {}): RouteResult => {
    const { ai } = deps.settings();
    const routed = routeModels(deps.registry.list(), {
      mode: options.mode ?? ai.answerMode,
      needs: options.needs ?? [],
      localOnly: ai.localOnly || options.localOnly === true,
      preferred: {
        ...(ai.preferredFast === '' ? {} : { fast: ai.preferredFast }),
        ...(ai.preferredDeliberate === '' ? {} : { deliberate: ai.preferredDeliberate }),
      },
    });
    if (!routed.ok || options.only === undefined) return routed;
    const chosen = routed.providers.filter((info) => info.id === options.only);
    return chosen.length > 0
      ? { ok: true, providers: chosen }
      : { ok: false, reason: 'none-configured', message: 'That model is not set up any more.' };
  };

  const first = (options?: RunOptions): ProviderInfo | null => {
    const routed = route(options);
    return routed.ok ? (routed.providers[0] ?? null) : null;
  };

  return {
    isAvailable: (options) => route(options).ok,
    first,
    firstModel: (options) => first(options)?.model ?? '',

    async *run(request, signal, options, hooks) {
      const routed = route(options);
      if (!routed.ok) throw new AiError('no-provider', routed.message);
      // Every run is let in, provider by provider, against what is spent and what the runs in flight have promised.
      const tally = deps.meter.tally(request, hooks?.counted);
      yield* tally.observe(
        streamWithFallback(routed.providers, request, signal, {
          open: (info) => deps.registry.open(info),
          allow: (info) => {
            // The route was made from the settings of that moment, and a run can take a while (a model on this PC
            // that is slow to fail): turning "keep questions on this PC" on holds for the very next provider too.
            if ((deps.settings().ai.localOnly || options?.localOnly === true) && !info.local) {
              throw new AiError('local-only', failureMessage('local-only', info.label));
            }
            tally.admit(info);
          },
          // Whether the memories go with the request is known only when the model is opened and the filter has answered for it: what
          // the model is let in for is then the request that it is sent, the memories as well when it is given them.
          admit: (info, sent) => tally.admit(info, sent),
          memory: deps.memoryAllowed ?? onThisPc,
          logger: deps.logger,
        }),
      );
    },

    async test(id, signal) {
      const info = deps.registry.list().find((candidate) => candidate.id === id);
      if (info === undefined) {
        return {
          ok: false,
          message:
            'That model is not ready: it is switched off, or it still needs an address, a model name or, for a server in the cloud, a key.',
        };
      }
      const started = Date.now();
      try {
        const provider = deps.registry.open(info);
        const question: ChatRequest = {
          messages: [{ role: 'user', content: 'Reply with the single word: ready' }],
        };
        let finished = false;
        for await (const event of provider.stream(question, signal)) {
          if (event.type === 'done') finished = true;
        }
        // A server that stops in the middle should say so here, not on the first real question.
        if (!finished) throw new AiError('network', failureMessage('network', info.label));
        return {
          ok: true,
          message: `Connected to ${info.model}.`,
          latencyMs: Date.now() - started,
        };
      } catch (error) {
        return { ok: false, message: describeFailure(error), latencyMs: Date.now() - started };
      }
    },
  };
}

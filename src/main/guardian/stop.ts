/**
 * The emergency stop. Everything that can keep working on the user's behalf (a pending confirmation,
 * a streamed answer, an agent's task) registers here, and one trigger cancels all of it at once. It
 * never asks a model, never waits for an operation to finish and never throws: a stop that depends on
 * the thing it stops is not a stop. Esc, "stop" and the Settings button all end up in `trigger`.
 */
import { failureForLog } from '@shared/failure';
import { silentLogger, type Logger } from '@shared/logger';

export type StopSource = 'esc' | 'voice' | 'ui' | 'takeover' | 'shutdown';

/** What a stop can say of itself besides where it came from. */
export interface StopContext {
  /**
   * The words were only to close the bar or to quiet it ("close", "never mind", "that's all", "be quiet"): they stop everything that is under way, as every stop does, but what works in the background for
   * the person's own purpose, and is not what they were said to (focus mode keeping windows out of the way), goes on.
   */
  dismissal?: true;
}

export interface StoppableOperation {
  /** Name for the audit log and the result ("confirmations", "task:7f3a"). */
  id: string;
  /**
   * Cancels the operation. Returns how many things were cancelled, if it knows (a number, or a `CancelCount` when some of what it
   * reached could not be wound down). It must not wait for the work to wind down: a promise it returns is not awaited by the
   * stop. `context` is given only when the stop said something of itself.
   */
  cancel(source: StopSource, context?: StopContext): number | CancelCount | void | Promise<unknown>;
}

/**
 * What a cancel says when a number is not all of it: how many things it reached, and that some of them could not be wound down,
 * so that they may be running still. The stop counts them, and lists the operation with those that could not cancel.
 */
export interface CancelCount {
  cancelled: number;
  incomplete: true;
}

const isCancelCount = (outcome: unknown): outcome is CancelCount =>
  typeof outcome === 'object' &&
  outcome !== null &&
  'cancelled' in outcome &&
  'incomplete' in outcome;

export interface StopResult {
  source: StopSource;
  /** Things cancelled, per operation. */
  cancelled: Record<string, number>;
  /**
   * Operations that could not cancel: their cancel threw, or it said that some of what it reached could not be wound down. They
   * are still counted as asked to stop.
   */
  failed: string[];
  operations: number;
  /** Milliseconds from the trigger until every cancel had been issued. */
  durationMs: number;
}

/** Why a task's signal was aborted: the reason carried by `AbortSignal.reason`. */
export class StopError extends Error {
  constructor(readonly source: StopSource) {
    super(`Stopped (${source}).`);
    this.name = 'StopError';
  }
}

export interface StopScope {
  readonly id: string;
  /** Aborted, with a StopError, when the stop is triggered. */
  readonly signal: AbortSignal;
  readonly stopped: boolean;
  /** Cancels this one scope, as a stop would, and leaves everything else running. Safe to call twice. */
  cancel(source: StopSource): void;
  /** The work is over: the scope no longer takes part in a stop. */
  end(): void;
}

export interface EmergencyStopOptions {
  /** Milliseconds clock for the measured stop time. Default performance.now. */
  now?: () => number;
  logger?: Logger;
}

export class EmergencyStop {
  private readonly operations = new Map<number, StoppableOperation>();
  private readonly listeners = new Set<(result: StopResult) => void>();
  private readonly now: () => number;
  private readonly logger: Logger;
  private nextKey = 1;

  constructor(options: EmergencyStopOptions = {}) {
    this.now = options.now ?? (() => performance.now());
    this.logger = options.logger ?? silentLogger;
  }

  /** Adds an operation to what the next stop cancels. Returns the function that takes it out again. */
  register(operation: StoppableOperation): () => void {
    const key = this.nextKey;
    this.nextKey += 1;
    this.operations.set(key, operation);
    return () => {
      this.operations.delete(key);
    };
  }

  /** A scope for one task: its signal is aborted by the stop, and its work should stop with it. */
  begin(id: string): StopScope {
    const controller = new AbortController();
    let ended = false;
    const cancel = (source: StopSource): number => {
      if (controller.signal.aborted) return 0;
      controller.abort(new StopError(source));
      unregister();
      return 1;
    };
    const unregister = this.register({ id: `task:${id}`, cancel });
    return {
      id,
      signal: controller.signal,
      get stopped() {
        return controller.signal.aborted;
      },
      cancel: (source) => {
        // A task that is over has nothing left to cancel, and its signal stays as it was.
        if (!ended) cancel(source);
      },
      end: () => {
        ended = true;
        unregister();
      },
    };
  }

  /** Called after every stop, for the audit log and the UI. A listener that throws is ignored. */
  onStop(listener: (result: StopResult) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Cancels everything that is registered, right now. Safe to call at any moment, as often as needed. */
  trigger(source: StopSource, context?: StopContext): StopResult {
    const startedAt = this.now();
    const cancelled: Record<string, number> = {};
    const failed: string[] = [];
    const operations = [...this.operations.values()];
    for (const operation of operations) {
      try {
        const outcome =
          context === undefined ? operation.cancel(source) : operation.cancel(source, context);
        if (typeof outcome === 'number') {
          cancelled[operation.id] = (cancelled[operation.id] ?? 0) + outcome;
        } else if (isCancelCount(outcome)) {
          cancelled[operation.id] = (cancelled[operation.id] ?? 0) + outcome.cancelled;
          failed.push(operation.id);
        } else if (outcome instanceof Promise) {
          outcome.catch((error: unknown) => {
            this.logger.warn(`Stopping "${operation.id}" failed later`, failureForLog(error));
          });
        }
      } catch (error) {
        failed.push(operation.id);
        this.logger.warn(`Stopping "${operation.id}" failed`, failureForLog(error));
      }
    }
    const result: StopResult = {
      source,
      cancelled,
      failed,
      operations: operations.length,
      durationMs: Math.max(0, this.now() - startedAt),
    };
    for (const listener of [...this.listeners]) {
      try {
        listener(result);
      } catch (error) {
        this.logger.warn('A stop listener failed', failureForLog(error));
      }
    }
    return result;
  }

  /** How many operations a stop would reach right now. */
  get pending(): number {
    return this.operations.size;
  }
}

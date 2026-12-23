import { randomUUID } from 'node:crypto';
import type { Card, ConfirmAction, ConfirmCard, CountdownCard } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import type { ConfirmResult } from '@shared/ipc/types';
import { silentLogger, type Logger } from '@shared/logger';
import type { ConfirmRequest, ConfirmationService } from '../commands/types';
import { defaultClearTimer, defaultSetTimer, type ClearTimer, type SetTimer } from './timers';

/** A confirmation that is not answered within this time expires. */
export const CONFIRM_TTL_MS = 2 * 60 * 1000;
/** Finished confirmations are remembered briefly so a double click gets the same answer. */
const SETTLED_RETENTION_MS = 30_000;
const MAX_REASON_LENGTH = 160;

export type ConfirmOutcome = ConfirmResult;

export interface ConfirmationSettledEvent {
  confirmId: string;
  action: ConfirmAction;
  status: 'executed' | 'failed' | 'cancelled' | 'expired' | 'stopped';
  message?: string;
  /** What the action that ran says of itself (`ConfirmRequest.outcome`): it takes the place of the card, in place of "Done". */
  card?: Card;
}

export interface ConfirmationServiceOptions {
  now?: () => number;
  newId?: () => string;
  setTimer?: SetTimer;
  clearTimer?: ClearTimer;
  logger?: Logger;
  /**
   * Whether read-only mode is on right now. What was agreed to is not done while it is, however long ago it was agreed to
   * (it is asked again when the button is pressed and when a countdown ends). The questions of Guardian are left out: the
   * gate looks at the mode again once they are answered.
   */
  readOnly?: () => boolean;
  /** Called once when a request reaches a final state (executed, failed, cancelled, expired). */
  onSettled?: (event: ConfirmationSettledEvent) => void;
}

/** The kind of request that is a question of Guardian, and not a change that the user agreed to. */
const GUARDIAN_QUESTION: ConfirmAction = 'agent-action';

/**
 * What read-only mode does not hold back, besides the questions of Guardian: a request that only makes Beekeeper forget what it kept of the user (the history of the clipboard, a workspace). It changes nothing
 * on the PC, and the Forget buttons of Settings work in every mode as well, so what the user asked to be forgotten always can be.
 */
const FORGETTING: ReadonlySet<ConfirmAction> = new Set<ConfirmAction>([
  'clipboard-history',
  'workspace-delete',
]);

/**
 * Whether read-only mode has nothing to say to a request: the questions of Guardian (the gate looks at the mode again once they are answered), the start of a task (Guardian holds each of its steps
 * that would change something) and the forgetting of what was kept.
 */
const notHeldByMode = (action: ConfirmAction): boolean =>
  action === GUARDIAN_QUESTION || action === 'start-task' || FORGETTING.has(action);
const READ_ONLY_REASON =
  'Read-only mode is on, so nothing was changed. You can turn it off in Settings > Guardian.';
const READ_ONLY_CANCELLED =
  'Read-only mode was turned on, so nothing was changed. Ask again after you turn it off in Settings > Guardian.';

const COUNTDOWN_TITLES: Readonly<Record<ConfirmAction, string>> = {
  shutdown: 'Shutting down',
  restart: 'Restarting',
  sleep: 'Going to sleep',
  'empty-recycle-bin': 'Emptying the Recycle Bin',
  'force-close': 'Closing the app',
  'file-changes': 'Changing files',
  'remove-copies': 'Moving copies to the Recycle Bin',
  'send-to-cloud': 'Sending to the cloud',
  'clipboard-history': 'Clearing the clipboard history',
  workspace: 'Using the workspace',
  'workspace-delete': 'Deleting the workspace',
  'content-transfer': 'Pasting',
  'start-task': 'Starting the task',
  'note-delete': 'Deleting the note',
  'timers-cancel': 'Cancelling',
  'agent-action': 'Running the step',
};

const FAILURE_PHRASES: Readonly<Record<ConfirmAction, string>> = {
  shutdown: 'shut down the PC',
  restart: 'restart the PC',
  sleep: 'put the PC to sleep',
  'empty-recycle-bin': 'empty the Recycle Bin',
  'force-close': 'close that app',
  'file-changes': 'change the files',
  'remove-copies': 'move the copies to the Recycle Bin',
  'send-to-cloud': 'send it to the cloud model',
  'clipboard-history': 'clear the clipboard history',
  workspace: 'use the workspace',
  'workspace-delete': 'delete the workspace',
  'content-transfer': 'paste it',
  'start-task': 'start the task',
  'note-delete': 'delete the note',
  'timers-cancel': 'cancel them',
  'agent-action': 'do that step',
};

type Phase = 'pending' | 'counting' | 'running' | 'settled';

/** What the card says of an action that was ended by the stop while it ran: how far it got is not known. */
const STOPPED_WHILE_RUNNING = 'It was stopped before it was done.';

interface Entry {
  confirmId: string;
  request: ConfirmRequest;
  phase: Phase;
  /** Expiry timer while pending, countdown timer while counting. */
  timer: unknown;
  /** Ends the action while it runs: the stop aborts it, and the action was given its signal. */
  stopper?: AbortController;
  /** What the first confirm() call received; later calls get the same answer. */
  first?: Promise<ConfirmOutcome>;
  final?: ConfirmOutcome;
  settledAt?: number;
}

function failureMessage(action: ConfirmAction, error: unknown): string {
  const reason = error instanceof Error ? error.message.trim().slice(0, MAX_REASON_LENGTH) : '';
  return `I couldn't ${FAILURE_PHRASES[action]}.${reason === '' ? '' : ` ${reason}`}`;
}

/**
 * Pending risky actions. The user confirms with a button; power actions then run after a
 * cancellable countdown. An action never runs twice, however often it is confirmed.
 */
export class ConfirmationServiceImpl implements ConfirmationService {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly setTimer: SetTimer;
  private readonly clearTimer: ClearTimer;
  private readonly logger: Logger;
  private readonly readOnly: (() => boolean) | undefined;
  private readonly onSettled: ((event: ConfirmationSettledEvent) => void) | undefined;

  constructor(options: ConfirmationServiceOptions = {}) {
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomUUID;
    this.setTimer = options.setTimer ?? defaultSetTimer;
    this.clearTimer = options.clearTimer ?? defaultClearTimer;
    this.logger = options.logger ?? silentLogger;
    this.readOnly = options.readOnly;
    this.onSettled = options.onSettled;
  }

  request(request: ConfirmRequest): ConfirmCard {
    this.dropStale();
    const confirmId = this.newId();
    const entry: Entry = {
      confirmId,
      request,
      phase: 'pending',
      timer: this.setTimer(() => {
        this.expire(confirmId);
      }, CONFIRM_TTL_MS),
    };
    this.entries.set(confirmId, entry);

    const card: ConfirmCard = {
      kind: 'confirm',
      id: this.newId(),
      createdAt: this.now(),
      confirmId,
      action: request.action,
      title: request.title,
      confirmLabel: request.confirmLabel,
      danger: request.danger,
    };
    if (request.detail !== undefined) card.detail = request.detail;
    const countdownMs = this.countdownMs(request);
    if (countdownMs > 0) card.countdownSeconds = countdownMs / 1000;
    return card;
  }

  /**
   * The user pressed the confirm button. Starts the countdown (outcome "countdown") or runs the
   * action right away. Repeated calls return the first answer and never run the action twice.
   */
  confirm(confirmId: string): Promise<ConfirmOutcome> {
    this.dropStale();
    const entry = this.entries.get(confirmId);
    if (entry === undefined) return Promise.resolve({ status: 'unknown' });
    if (entry.phase === 'settled') return Promise.resolve(entry.final ?? { status: 'unknown' });
    if (entry.first !== undefined) return entry.first;

    this.clearTimer(entry.timer);
    entry.first =
      this.countdownMs(entry.request) > 0 && this.heldBy(entry) === null
        ? this.startCountdown(entry)
        : this.execute(entry);
    return entry.first;
  }

  /** Cancels a pending or counting-down request. False when it is unknown or already running. */
  cancel(confirmId: string): boolean {
    return this.cancelWith(confirmId);
  }

  private cancelWith(confirmId: string, message?: string): boolean {
    const entry = this.entries.get(confirmId);
    if (entry === undefined || (entry.phase !== 'pending' && entry.phase !== 'counting')) {
      return false;
    }
    this.clearTimer(entry.timer);
    this.entries.delete(confirmId);
    this.cancelled(entry, 'cancelled');
    this.notify({
      confirmId,
      action: entry.request.action,
      status: 'cancelled',
      ...(message === undefined ? {} : { message }),
    });
    return true;
  }

  /** Cancels everything that has not run yet; returns how many requests were cancelled. */
  cancelAll(): number {
    let cancelled = 0;
    for (const confirmId of [...this.entries.keys()]) {
      if (this.cancel(confirmId)) cancelled += 1;
    }
    return cancelled;
  }

  /**
   * Ends what is running: the action of a confirmation that was agreed to is told to stop by its signal (the helper that
   * ends a program, empties the Recycle Bin or puts the PC to sleep is ended with it), and its card says that it was stopped.
   * Returns how many were ended.
   */
  endRunning(): number {
    let ended = 0;
    for (const entry of this.entries.values()) {
      if (entry.phase !== 'running' || entry.stopper === undefined) continue;
      if (entry.stopper.signal.aborted) continue;
      entry.stopper.abort(new Error(STOPPED_WHILE_RUNNING));
      ended += 1;
    }
    return ended;
  }

  /** What Esc, "stop" and the Stop buttons do: what has not run is cancelled and what is running is ended. */
  stopAll(): number {
    return this.cancelAll() + this.endRunning();
  }

  /** Cancels what has not run yet and was asked for `action` only; returns how many were cancelled. */
  cancelAction(action: ConfirmAction): number {
    let cancelled = 0;
    for (const [confirmId, entry] of [...this.entries]) {
      if (entry.request.action === action && this.cancel(confirmId)) cancelled += 1;
    }
    return cancelled;
  }

  /**
   * Read-only mode began: what was waiting for a click, or counting down, is not done after it. The cards say why, so no
   * button is left that does nothing. The questions of Guardian are left to the gate, which looks at the mode again
   * once they are answered. Returns how many were cancelled.
   */
  cancelChanges(): number {
    let cancelled = 0;
    for (const [confirmId, entry] of [...this.entries]) {
      if (!notHeldByMode(entry.request.action) && this.cancelWith(confirmId, READ_ONLY_CANCELLED)) {
        cancelled += 1;
      }
    }
    return cancelled;
  }

  /** Requests waiting for a click or counting down. */
  pendingCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.phase === 'pending' || entry.phase === 'counting') count += 1;
    }
    return count;
  }

  /** Requests that a stop would reach: waiting for a click, counting down, or running (an action that was agreed to and has not ended). */
  activeCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.phase !== 'settled') count += 1;
    }
    return count;
  }

  private countdownMs(request: ConfirmRequest): number {
    const seconds = request.countdownSeconds;
    return seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
  }

  private startCountdown(entry: Entry): Promise<ConfirmOutcome> {
    const { request, confirmId } = entry;
    const duration = this.countdownMs(request);
    const startedAt = this.now();
    entry.phase = 'counting';
    entry.timer = this.setTimer(() => {
      void this.execute(entry);
    }, duration);

    const card: CountdownCard = {
      kind: 'countdown',
      id: this.newId(),
      createdAt: startedAt,
      confirmId,
      action: request.action,
      title: COUNTDOWN_TITLES[request.action],
      startedAt,
      endsAt: startedAt + duration,
    };
    if (request.detail !== undefined) card.detail = request.detail;
    return Promise.resolve({ status: 'countdown', card });
  }

  /**
   * Why a request that was agreed to must not be done now, or null: read-only mode is on. A check that cannot be made is
   * a no.
   */
  private heldBy(entry: Entry): string | null {
    if (this.readOnly === undefined || notHeldByMode(entry.request.action)) return null;
    try {
      return this.readOnly() ? READ_ONLY_REASON : null;
    } catch (error) {
      this.logger.error('Confirmation read-only check failed', failureForLog(error));
      return READ_ONLY_REASON;
    }
  }

  private async execute(entry: Entry): Promise<ConfirmOutcome> {
    const alive = this.entries.get(entry.confirmId) === entry;
    if (!alive || entry.phase === 'running' || entry.phase === 'settled') {
      return entry.final ?? { status: 'unknown' };
    }
    entry.phase = 'running';
    let outcome: ConfirmOutcome;
    let said: Card | undefined;
    // Looked at right before the action runs, so that what was agreed to before the mode was turned on is not done after.
    const held = this.heldBy(entry);
    if (held !== null) {
      outcome = {
        status: 'failed',
        message: failureMessage(entry.request.action, new Error(held)),
      };
    } else {
      const stopper = new AbortController();
      entry.stopper = stopper;
      try {
        await entry.request.run(stopper.signal);
        said = this.outcomeOf(entry.request);
        outcome = said === undefined ? { status: 'executed' } : { status: 'executed', card: said };
      } catch (error) {
        if (stopper.signal.aborted) {
          // The stop ended it: that is what the card says, and no failure of the action to apologise for.
          outcome = { status: 'stopped', message: STOPPED_WHILE_RUNNING };
        } else {
          this.logger.error('Confirmed action failed', entry.request.action, failureForLog(error));
          outcome = { status: 'failed', message: failureMessage(entry.request.action, error) };
        }
      }
      delete entry.stopper;
    }
    entry.phase = 'settled';
    entry.final = outcome;
    entry.settledAt = this.now();
    this.notify({
      confirmId: entry.confirmId,
      action: entry.request.action,
      status:
        outcome.status === 'executed'
          ? 'executed'
          : outcome.status === 'stopped'
            ? 'stopped'
            : 'failed',
      ...(outcome.status === 'failed' || outcome.status === 'stopped'
        ? { message: outcome.message }
        : {}),
      ...(said === undefined ? {} : { card: said }),
    });
    return outcome;
  }

  /** What the action that ran says of itself, or nothing: a request that cannot say never keeps its card from being settled. */
  private outcomeOf(request: ConfirmRequest): Card | undefined {
    try {
      return request.outcome?.();
    } catch (error) {
      this.logger.error('Confirmation outcome failed', failureForLog(error));
      return undefined;
    }
  }

  private expire(confirmId: string): void {
    const entry = this.entries.get(confirmId);
    if (entry === undefined || entry.phase !== 'pending') return;
    this.entries.delete(confirmId);
    this.cancelled(entry, 'expired');
    this.notify({
      confirmId,
      action: entry.request.action,
      status: 'expired',
      message: 'That confirmation expired. Ask again if you still want to do it.',
    });
  }

  private cancelled(entry: Entry, reason: 'cancelled' | 'expired'): void {
    try {
      entry.request.onCancel?.(reason);
    } catch (error) {
      this.logger.error('Confirmation cancel hook failed', failureForLog(error));
    }
  }

  private dropStale(): void {
    const cutoff = this.now() - SETTLED_RETENTION_MS;
    for (const [confirmId, entry] of this.entries) {
      if (entry.phase === 'settled' && (entry.settledAt ?? 0) < cutoff) {
        this.entries.delete(confirmId);
      }
    }
  }

  private notify(event: ConfirmationSettledEvent): void {
    if (this.onSettled === undefined) return;
    try {
      this.onSettled(event);
    } catch (error) {
      this.logger.error('Confirmation listener failed', failureForLog(error));
    }
  }
}

export function createConfirmationService(
  options: ConfirmationServiceOptions = {},
): ConfirmationServiceImpl {
  return new ConfirmationServiceImpl(options);
}

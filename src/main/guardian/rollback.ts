/**
 * The register of what Beekeeper can put back (GU-18). A step of an agent that changed something and that can be undone is recorded here, with
 * what it takes to put it back (`RollbackDataSchemas`), and the user asks for the undo: from the list in Settings > Guardian, or, for what a whole
 * task did, from whatever shows that task (`undoTask`, which is what the undo of a workflow is built on).
 *
 * What it keeps to:
 * - Only what is recorded is undone, and only by the user. No tool of a model calls it: an undo is a change, and a change is the user's to ask for.
 * - It is checked first that the thing is as the step left it (`verify`): what was changed again since, or is gone, is left as it is.
 * - It is a change like any other: refused in read-only mode, held to the places that Guardian protects, written to the audit log before it is done
 *   ("no audit, no action"), under the emergency stop, and one at a time.
 * - What is said of it is in fixed words and numbers: no word of a task, of a model or of a page, and no failure message, is shown or written.
 * - A change is put back once. A change that was left as it is because it had been changed again is not tried again.
 * - Nothing is kept on the disk: a list that is lost when Beekeeper ends is a gap that is said, and it is better than a promise that a restart breaks.
 */
import { failureForLog } from '@shared/failure';
import type { AuditRecord } from '@shared/guardian/audit';
import { DECISION_MESSAGES } from '@shared/guardian/policy';
import {
  describeRollback,
  describeUndone,
  isRollbackKind,
  MAX_ROLLBACKS,
  ROLLBACK_CATALOG,
  RollbackDataSchemas,
  type RollbackDataByKind,
  type RollbackKind,
  type RollbackSpec,
  type RollbackState,
  type RollbackView,
  type UndoRefusal,
  type UndoResult,
} from '@shared/guardian/rollback';
import type { Logger } from '@shared/logger';
import { checkPath } from './policy';
import type { EmergencyStop, StopScope } from './stop';
import { isWithinTask } from './tree';

/** How the world looks to a handler, compared with what the step left. */
export type UndoVerdict = 'as-left' | 'changed' | 'gone';

/**
 * What puts one kind of change back. The real ones are made in `app.ts` over the services that the commands use, and the files; the tests use
 * fakes. Both calls get the signal of the undo: it is aborted by the emergency stop.
 */
export interface UndoHandler<K extends RollbackKind> {
  /** Whether the thing is as the step left it, or as a try that failed was found to leave it (`own`, from `left`). It changes nothing. */
  verify(data: RollbackDataByKind[K], signal: AbortSignal, own?: unknown): Promise<UndoVerdict>;
  /** Reads back how a try that failed left the thing, when it is a state that the try can leave: a later try takes that for its own, and no other change. */
  left?(data: RollbackDataByKind[K]): Promise<unknown>;
  /** Puts it back. It throws when it cannot. */
  undo(data: RollbackDataByKind[K], signal: AbortSignal): Promise<void>;
}

export type UndoHandlers = { readonly [K in RollbackKind]?: UndoHandler<K> };

export interface RollbackDeps {
  /** Asked at every use, so that what the application has wired is what is used. A kind that has no handler is not recorded. */
  handlers: () => UndoHandlers;
  audit: () => { append(record: AuditRecord): unknown };
  /** Read-only mode of Guardian: nothing is changed while it is on, an undo included. */
  readOnly: () => boolean;
  /** The places that an agent may neither read nor change, which an undo is held to as a step is. */
  protectedPaths: () => readonly string[];
  /** A private session is on: what is recorded then is dropped when it ends (`forgetPrivate`), and the log keeps no words of it. */
  isPrivate: () => boolean;
  /** An undo that runs is one of the things that the emergency stop ends. */
  stop?: Pick<EmergencyStop, 'begin'>;
  now: () => number;
  newId: () => string;
  logger: Logger;
  /** How many changes are kept. Default `MAX_ROLLBACKS`. */
  max?: number;
}

export type { UndoRefusal, UndoResult };

/**
 * Where a change that is being admitted comes from: whether a private session is on, and how many have ended. A session that has ended since is known by it, though another one is on by the
 * time that the change is recorded (the user was asked in the first and answered in the second).
 */
export interface RollbackOrigin {
  private: boolean;
  ended: number;
}

export interface RecordInput<K extends RollbackKind = RollbackKind> {
  kind: K;
  /** What it takes to put it back, as it stood after the step. Only a step that was done is recorded. */
  data: RollbackDataByKind[K];
  /** The task that made the change, for `undoTask`. */
  taskId?: string;
  /** The change was made in a private session (the registry also asks the session itself): when that session is over by the time that it is recorded, it is not kept. */
  private?: boolean;
  /** Where the step began (`origin()`, taken before anything was awaited): a change that began in a private session that has ended since is not kept, whatever session is on now. */
  origin?: RollbackOrigin;
}

interface Entry {
  id: string;
  seq: number;
  kind: RollbackKind;
  data: RollbackDataByKind[RollbackKind];
  label: string;
  taskId: string | null;
  at: number;
  expiresAt: number;
  state: RollbackState;
  note?: string;
  private: boolean;
  /** It was to be forgotten while it was being put back: it goes when that is over (`settle`). */
  forgotten?: true;
  /** How the last try that failed was found to leave the thing (`UndoHandler.left`). */
  left?: unknown;
}

const MESSAGES = {
  unknown: 'That change is not on the list any more.',
  busy: 'That change is being put back.',
  'already-undone': 'That change was already undone.',
  expired: 'That change is too old to be undone.',
  'read-only': 'Read-only mode is on, so nothing was changed.',
  protected: DECISION_MESSAGES['protected-path'],
  invalid: DECISION_MESSAGES['invalid-request'],
  unavailable: 'This cannot be put back here.',
  changed: 'It was changed again since, so it was left as it is.',
  gone: 'It is not there any more.',
  failed: 'It could not be put back.',
  audit: 'The audit log could not be written, so nothing was changed.',
  stopped: 'It was stopped. Nothing more was changed.',
  stoppedHalfway: 'It was stopped part of the way. Look at how it stands before you try again.',
  readOnlyHalfway:
    'Read-only mode came on while it was being put back. Part of it may be back: look at how it stands.',
} as const;

const noop = (): void => undefined;

/** The handler of a kind, as one that takes the data of any kind: the entry that it is asked about was checked against the schema of its own kind when it was recorded. */
function handlerOf(
  handlers: UndoHandlers,
  kind: RollbackKind,
): UndoHandler<RollbackKind> | undefined {
  return handlers[kind];
}

export class RollbackRegistry {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<(list: RollbackView[]) => void>();
  private readonly max: number;
  private queue: Promise<unknown> = Promise.resolve();
  private sequence = 0;
  /** How many private sessions have ended (`forgetPrivate`). */
  private ended = 0;

  constructor(private readonly deps: RollbackDeps) {
    this.max = deps.max ?? MAX_ROLLBACKS;
  }

  /**
   * Keeps a change that was made, so that it can be put back. Null when it is not kept: the kind is not one that is known, nothing is wired to put it
   * back, or the data is not the data of the kind. It is for a step that was done, and only that.
   */
  record<K extends RollbackKind>(input: RecordInput<K>): RollbackView | null {
    if (!isRollbackKind(input.kind)) return null;
    if (this.deps.handlers()[input.kind] === undefined) return null;
    // A change of a private session that is over by the time that it is recorded (a task that began in it and finished a step after it ended) is not kept: it was to be forgotten with the session.
    if (input.private === true && !this.deps.isPrivate()) return null;
    // Nor is one that began in a session that has ended while another is on by now: it is no record of the session that is on.
    if (input.origin?.private === true && input.origin.ended !== this.ended) return null;
    const parsed = RollbackDataSchemas[input.kind].safeParse(input.data);
    if (!parsed.success) return null;
    const label = describeRollback(input.kind, parsed.data);
    if (label === null) return null;
    const spec = ROLLBACK_CATALOG[input.kind] as RollbackSpec<unknown>;
    const at = this.deps.now();
    this.sequence += 1;
    const entry: Entry = {
      id: this.deps.newId(),
      seq: this.sequence,
      kind: input.kind,
      data: parsed.data,
      label,
      taskId: input.taskId ?? null,
      at,
      expiresAt: at + spec.windowMs,
      state: 'ready',
      private: input.private === true || this.deps.isPrivate(),
    };
    this.entries.set(entry.id, entry);
    this.trim();
    this.emit();
    return this.view(entry);
  }

  /** What can be put back, and what was, newest first. It holds no data and no word that is not ours. */
  list(): RollbackView[] {
    return [...this.entries.values()]
      .sort((a, b) => b.seq - a.seq)
      .map((entry) => this.view(entry));
  }

  /** Called with the whole list after every change. A listener that throws is ignored. */
  onChange(listener: (list: RollbackView[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Puts one change back, if it is as it was left. One at a time, in the order that they were asked for. It never rejects: it says why not.
   */
  undo(id: string, options: { signal?: AbortSignal } = {}): Promise<UndoResult> {
    const entry = this.entries.get(id);
    if (entry === undefined) return Promise.resolve(this.refusal('unknown'));
    this.refresh(entry);
    switch (entry.state) {
      case 'undone':
        return Promise.resolve(this.refusal('already-undone', entry));
      case 'expired':
        return Promise.resolve(this.refusal('expired', entry));
      case 'undoing':
        return Promise.resolve(this.refusal('busy', entry));
      case 'stale':
        return Promise.resolve(this.refusal('stale', entry, entry.note));
      case 'ready':
      case 'failed':
        break;
    }
    if (this.deps.readOnly()) return Promise.resolve(this.refusal('read-only', entry));
    const previous = entry.state;
    entry.state = 'undoing';
    this.emit();
    // The emergency stop holds it from the moment that it is asked for, and not from its turn: a stop that comes while it waits for the undo before it ends it as well.
    const scope = this.deps.stop?.begin(`undo:${entry.id}`);
    const result = this.queue.then(() => this.run(entry, previous, options.signal, scope));
    this.queue = result.then(noop, noop);
    return result;
  }

  /**
   * Puts back what a task changed, from its last change to its first: what the bees that it handed parts to changed is part of it. A change that cannot be put back is passed over (what can be is still put
   * back), unless `stopAtRefusal` says that the first one that cannot ends it. The emergency stop holds the whole of it, from the moment that it is asked for (a stop between two changes ends it as well):
   * the changes after the one that was stopped are not begun. Each answer is that of one change, in the order that they were tried.
   */
  async undoTask(
    taskId: string,
    options: { stopAtRefusal?: boolean; signal?: AbortSignal } = {},
  ): Promise<UndoResult[]> {
    const ids = [...this.entries.values()]
      .filter(
        (entry) =>
          entry.taskId !== null &&
          isWithinTask(entry.taskId, taskId) &&
          (entry.state === 'ready' || entry.state === 'failed'),
      )
      .sort((a, b) => b.seq - a.seq)
      .map((entry) => entry.id);
    const batch = this.deps.stop?.begin(`undo-task:${taskId}`);
    const signals = [batch?.signal, options.signal].filter(
      (signal): signal is AbortSignal => signal !== undefined,
    );
    const signal = signals.length === 0 ? undefined : AbortSignal.any(signals);
    const results: UndoResult[] = [];
    try {
      for (const id of ids) {
        const result = await this.undo(id, signal === undefined ? {} : { signal });
        results.push(result);
        if (!result.ok && (options.stopAtRefusal === true || result.reason === 'stopped')) break;
      }
    } finally {
      batch?.end();
    }
    return results;
  }

  /** Takes what a task changed off the list (the task is over and its changes are not to be offered any more), what its bees changed included. */
  forgetTask(taskId: string): void {
    this.drop((entry) => entry.taskId !== null && isWithinTask(entry.taskId, taskId));
  }

  /** Where a change that is being admitted now comes from: taken before the first thing is awaited, and given to `record` with the change. */
  origin(): RollbackOrigin {
    return { private: this.deps.isPrivate(), ended: this.ended };
  }

  /** A private session ended: what it recorded is forgotten with it, and what began in it is not recorded any more. */
  forgetPrivate(): void {
    this.ended += 1;
    this.drop((entry) => entry.private);
  }

  clear(): void {
    this.drop(() => true);
  }

  private async run(
    entry: Entry,
    previous: 'ready' | 'failed',
    outer: AbortSignal | undefined,
    scope: StopScope | undefined,
  ): Promise<UndoResult> {
    try {
      return await this.attempt(entry, previous, outer, scope);
    } catch (error) {
      this.deps.logger.error('An undo ended with an error', failureForLog(error));
      this.settle(entry, 'failed');
      return this.refusal('failed', entry);
    } finally {
      scope?.end();
    }
  }

  private async attempt(
    entry: Entry,
    previous: 'ready' | 'failed',
    outer: AbortSignal | undefined,
    scope: StopScope | undefined,
  ): Promise<UndoResult> {
    const spec = ROLLBACK_CATALOG[entry.kind] as RollbackSpec<unknown>;
    // The mode can have been switched on while this waited for the undo before it, and so can the wiring have changed.
    const handler = handlerOf(this.deps.handlers(), entry.kind);
    const back = (reason: UndoRefusal, note?: string): UndoResult => {
      this.settle(entry, previous);
      return this.refusal(reason, entry, note);
    };
    const signals = [scope?.signal, outer].filter(
      (signal): signal is AbortSignal => signal !== undefined,
    );
    const signal = signals.length === 0 ? new AbortController().signal : AbortSignal.any(signals);
    // A stop that came while it waited for its turn: nothing was begun, and nothing is written of it.
    if (signal.aborted) return back('stopped', MESSAGES.stopped);
    if (this.deps.readOnly()) return back('read-only');
    if (handler === undefined) return back('unavailable');
    for (const path of spec.paths?.(entry.data) ?? []) {
      const check = checkPath(path, this.deps.protectedPaths());
      if (check === 'protected') return back('protected');
      if (check === 'invalid') return back('invalid');
    }

    const hidden = entry.private || this.deps.isPrivate();
    const said = describeRollback(entry.kind, entry.data) ?? '';
    // No audit, no action: a change that cannot be written down is not made.
    if (
      !this.write(
        { type: 'system', actor: 'undo', kind: spec.step, note: `You asked to undo: ${said}` },
        hidden,
      )
    ) {
      return back('failed', MESSAGES.audit);
    }

    const startedAt = this.deps.now();
    const finish = (outcome: 'ok' | 'failed' | 'cancelled', note: string): void => {
      this.write(
        {
          type: 'result',
          actor: 'undo',
          kind: spec.step,
          outcome,
          durationMs: Math.max(0, this.deps.now() - startedAt),
          note,
        },
        hidden,
      );
    };
    let verdict: UndoVerdict;
    try {
      verdict = await handler.verify(entry.data, signal, entry.left);
    } catch (error) {
      if (signal.aborted) {
        finish('cancelled', MESSAGES.stopped);
        return back('stopped', MESSAGES.stopped);
      }
      this.deps.logger.warn(
        'What an undo is checked against could not be read',
        failureForLog(error),
      );
      finish('failed', MESSAGES.failed);
      this.settle(entry, 'failed', MESSAGES.failed);
      return this.refusal('failed', entry);
    }
    // A stop that came while it was looked at: nothing was changed, and the change is as it was.
    if (signal.aborted) {
      finish('cancelled', MESSAGES.stopped);
      return back('stopped', MESSAGES.stopped);
    }
    // So can the mode have been switched on in that time (the real look is a helper of Windows, which takes a moment): nothing is changed then either.
    if (this.deps.readOnly()) {
      finish('cancelled', MESSAGES['read-only']);
      return back('read-only');
    }
    if (verdict !== 'as-left') {
      const note = verdict === 'gone' ? MESSAGES.gone : MESSAGES.changed;
      finish('failed', note);
      this.settle(entry, 'stale', note);
      return this.refusal('stale', entry, note);
    }
    try {
      await handler.undo(entry.data, signal);
    } catch (error) {
      // What the try left is read back (a read changes nothing, a stop or not): a later try takes that for its own.
      entry.left = await handler.left?.(entry.data).catch(() => undefined);
      if (signal.aborted) {
        finish('cancelled', MESSAGES.stoppedHalfway);
        this.settle(entry, 'failed', MESSAGES.stoppedHalfway);
        return this.refusal('stopped', entry, MESSAGES.stoppedHalfway);
      }
      // The handlers put it back through the services of the commands, which refuse a change once the mode is on: what was put back before that stays, and it is not known how far it went.
      if (this.deps.readOnly()) {
        finish('cancelled', MESSAGES.readOnlyHalfway);
        this.settle(entry, 'failed', MESSAGES.readOnlyHalfway);
        return this.refusal('read-only', entry, MESSAGES.readOnlyHalfway);
      }
      this.deps.logger.warn('A change could not be put back', failureForLog(error));
      finish('failed', MESSAGES.failed);
      this.settle(entry, 'failed', MESSAGES.failed);
      return this.refusal('failed', entry);
    }
    const done = describeUndone(entry.kind, entry.data) ?? '';
    finish('ok', done);
    this.settle(entry, 'undone');
    return { ok: true, entry: this.view(entry), said: done };
  }

  private settle(entry: Entry, state: RollbackState, note?: string): void {
    entry.state = state;
    if (note === undefined) delete entry.note;
    else entry.note = note;
    // It was to be forgotten while it was being put back (its private session ended, its task was forgotten): it is gone now that it is over, and nothing of it stays on the list.
    if (entry.forgotten === true) this.entries.delete(entry.id);
    this.emit();
  }

  private refusal(reason: UndoRefusal, entry?: Entry, note?: string): UndoResult {
    const message = note ?? this.messageFor(reason);
    return {
      ok: false,
      reason,
      message,
      ...(entry === undefined ? {} : { entry: this.view(entry) }),
    };
  }

  private messageFor(reason: UndoRefusal): string {
    switch (reason) {
      case 'stale':
        return MESSAGES.changed;
      case 'stopped':
        return MESSAGES.stopped;
      default:
        return MESSAGES[reason];
    }
  }

  /** What is written to the log: the words of the change are left out while the session is private. */
  private write(record: AuditRecord, hidden: boolean): boolean {
    try {
      if (hidden) {
        const { note: _note, ...rest } = record;
        this.deps.audit().append(rest);
      } else {
        this.deps.audit().append(record);
      }
      return true;
    } catch (error) {
      this.deps.logger.error('The audit log could not be written', failureForLog(error));
      return false;
    }
  }

  private refresh(entry: Entry): void {
    if (
      (entry.state === 'ready' || entry.state === 'failed') &&
      this.deps.now() >= entry.expiresAt
    ) {
      entry.state = 'expired';
      delete entry.note;
    }
  }

  private view(entry: Entry): RollbackView {
    this.refresh(entry);
    return {
      id: entry.id,
      kind: entry.kind,
      label: entry.label,
      taskId: entry.taskId,
      at: entry.at,
      expiresAt: entry.expiresAt,
      state: entry.state,
      ...(entry.note === undefined ? {} : { note: entry.note }),
    };
  }

  /** Keeps at most `max`: what is over and what is no longer good goes first, then the oldest. */
  private trim(): void {
    while (this.entries.size > this.max) {
      const oldest = [...this.entries.values()].sort((a, b) => a.seq - b.seq);
      const gone =
        oldest.find((entry) => entry.state !== 'ready' && entry.state !== 'undoing') ?? oldest[0];
      if (gone === undefined) return;
      this.entries.delete(gone.id);
    }
  }

  private drop(matches: (entry: Entry) => boolean): void {
    let changed = false;
    for (const entry of [...this.entries.values()]) {
      if (!matches(entry)) continue;
      // An undo that is under way, or that waits for its turn, is not taken from under its feet: it is forgotten when it is over, whichever way it ends (`settle`).
      if (entry.state === 'undoing') {
        entry.forgotten = true;
        continue;
      }
      this.entries.delete(entry.id);
      changed = true;
    }
    if (changed) this.emit();
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const list = this.list();
    for (const listener of [...this.listeners]) {
      try {
        listener(list);
      } catch (error) {
        this.deps.logger.warn('A listener of the list of changes failed', failureForLog(error));
      }
    }
  }
}

/**
 * The Guardian gate: the one way an agent acts on the computer. A task asks `authorize` or, better,
 * hands `run` the work itself, and only Guardian decides whether it happens. For every request it
 * validates the shape, applies the policy, writes the audit log first (no audit, no action), asks the
 * human when the policy says so, runs the work under the emergency stop and records how it ended.
 * A model can ask; only this code can allow.
 */
import { randomBytes } from 'node:crypto';
import { failureForLog } from '@shared/failure';
import {
  riskRank,
  isActionKind,
  type ActionKind,
  type Capability,
  type Risk,
} from '@shared/guardian/actions';
import type { AuditRecord } from '@shared/guardian/audit';
import {
  DECISION_MESSAGES,
  GateRequestSchema,
  type ActionRequest,
  type ActionTarget,
  type Decision,
  type DecisionCode,
  type GuardianSettings,
} from '@shared/guardian/policy';
import { undoSentence } from '@shared/guardian/rollback';
import { hasUnseen, singleLine, singleLineCut, singleLineEnds } from '@shared/guardian/text';
import { silentLogger, type Logger } from '@shared/logger';
import type { AuditSink } from './audit';
import { decide } from './policy';
import type { EmergencyStop, StopScope, StopSource } from './stop';
import {
  describeScan,
  taints,
  wrapUntrusted,
  type UntrustedSource,
  type WrappedContent,
} from './untrusted';

/** What a tool asks for. The kind is one of the catalogue; the rest describes this one step. */
export interface GateRequest {
  kind: ActionKind;
  /** One line for the confirmation card, written by the tool; the audit log has it too unless `audit` is given. */
  summary: string;
  /**
   * What the audit log says in place of the summary, when the summary holds text that a model wrote or that the screen
   * showed: fixed words that say what kind of step it is. The user is asked with the summary all the same.
   */
  audit?: string;
  detail?: string;
  /** The detail is the whole of what the step does (the text of a note): see `GateRequestSchema`. */
  detailIsWhole?: true;
  /** The tool holds what it takes to put the step back, as it read the state before the step: see `GateRequestSchema`. */
  undoable?: true;
  /** The highest risk that the step may be decided at (a step of a workflow): see `GateRequestSchema`. */
  ceiling?: Risk;
  target?: ActionTarget;
}

export interface ApprovalPrompt {
  title: string;
  detail?: string;
  confirmLabel: string;
  danger: boolean;
  /** Seconds the user may still cancel after clicking (power steps). */
  countdownSeconds?: number;
}

export type ApprovalAnswer = 'approved' | 'declined' | 'expired';

export interface ApprovalHandle {
  answer: Promise<ApprovalAnswer>;
  /** Withdraws the question (the user stopped everything). */
  cancel(): void;
}

/** Shows the user a question and reports the answer. The real one is a confirmation card. */
export interface ApprovalPort {
  ask(prompt: ApprovalPrompt): ApprovalHandle;
}

export interface GuardianDeps {
  settings: () => GuardianSettings;
  audit: AuditSink;
  stop: EmergencyStop;
  approvals: ApprovalPort;
  /** Private session: the audit log keeps what happened but not what it was about. */
  privateMode: () => boolean;
  /** Places an agent may neither read nor change. */
  protectedPaths: () => readonly string[];
  /** The programs an app name stands for ("Task Manager" is "taskmgr"), so that the lists are held by name. */
  programsOf?: (app: string) => readonly string[];
  /** A fresh random string for each untrusted block. Default: random bytes. */
  newNonce?: () => string;
  /** Milliseconds clock for the duration of a step. Default Date.now. */
  now?: () => number;
  logger?: Logger;
}

export type Approver = 'policy' | 'user';

export type GateOutcome =
  | { status: 'allowed'; decision: Decision; approvedBy: Approver }
  | { status: 'denied'; decision: Decision }
  | { status: 'declined'; decision: Decision; answer: 'declined' | 'expired' }
  | { status: 'stopped'; decision: Decision };

export type GateRun<T> =
  | { status: 'done'; value: T; decision: Decision; approvedBy: Approver }
  | { status: 'failed'; decision: Decision; message: string }
  | Exclude<GateOutcome, { status: 'allowed' }>;

export interface TaskInfo {
  taskId: string;
  /** Who runs it ("queen"). */
  actor: string;
  /** What the user asked for; kept in the audit log unless the session is private. */
  instruction?: string;
  /**
   * Called with true when the task starts to wait for the user to answer a question of Guardian's, and with false
   * when that ends, whichever way (an answer, none in time, a stop). The time spent waiting is not the task's work.
   */
  onWaiting?: (waiting: boolean) => void;
}

export interface GuardTask {
  readonly taskId: string;
  /** Aborted by the emergency stop. Hand it to everything that can wait. */
  readonly signal: AbortSignal;
  /** Untrusted content with signs of injection was read: every change needs a click now. */
  readonly tainted: boolean;
  authorize(request: GateRequest): Promise<GateOutcome>;
  /**
   * Authorizes, runs the work under the stop and records how it went. A work that returns is `ok` unless `failed` says
   * that what it returned is the report of a step that did not work (a command that could not do what it was asked
   * returns such a report instead of throwing): the audit says `failed` then, as the timeline does.
   */
  run<T>(
    request: GateRequest,
    execute: (signal: AbortSignal) => Promise<T>,
    failed?: (value: T) => boolean,
  ): Promise<GateRun<T>>;
  /** Wraps text read from the screen, the web or a file as data and watches it for injection. */
  observe(
    content: string,
    options: { source: UntrustedSource; label?: string; maxChars?: number },
  ): WrappedContent;
  /**
   * Treats the task as one that read an injection, for a reason that is not a finding of the scan: what came in
   * could not be scanned at all. Every change asks from then on.
   */
  taint(note: string): void;
  /**
   * The user said something to this task in a private session (a change of the request, an answer to a question): what
   * the task is about is left out of the audit log from now on, though the session ends before the task does.
   */
  keepPrivate(): void;
  end(outcome?: 'ok' | 'failed' | 'cancelled'): void;
  /** Cancels this task only, as its own Cancel button does: nothing else that runs is touched. */
  cancel(source?: StopSource): void;
}

const CAPABILITY_QUESTIONS: Readonly<Record<Capability, string>> = {
  screen: 'Let Beekeeper look at your screen for this task?',
  clipboard: 'Let Beekeeper read your clipboard for this task?',
  files: 'Let Beekeeper read files for this task?',
  diagnostics:
    'Let Beekeeper look at the programs, startup items, services and error log of this PC for this task, and tell the AI model that plans it what it finds?',
};

const CAPABILITY_NOTES: Readonly<Record<Capability, string>> = {
  screen: 'It also lets Beekeeper look at your screen for this task.',
  clipboard: 'It also lets Beekeeper use what is on your clipboard for this task.',
  files: 'It also lets Beekeeper read files for this task.',
  diagnostics: 'It also lets Beekeeper look at what runs on this PC for this task.',
};

const COUNTDOWN_KINDS: ReadonlySet<string> = new Set([
  'power.sleep',
  'power.restart',
  'power.shutdown',
]);
const POWER_COUNTDOWN_SECONDS = 10;
/** How much of what is said under a question is shown. */
const DETAIL_CHARS = 600;
const STOPPED = Symbol('stopped');

function randomNonce(): string {
  return randomBytes(8).toString('hex');
}

/** Resolves when the signal aborts; `dispose` removes the listener. */
function whenAborted(signal: AbortSignal): { promise: Promise<typeof STOPPED>; dispose(): void } {
  let listener: (() => void) | null = null;
  const promise = new Promise<typeof STOPPED>((resolve) => {
    if (signal.aborted) {
      resolve(STOPPED);
      return;
    }
    listener = () => resolve(STOPPED);
    signal.addEventListener('abort', listener, { once: true });
  });
  return {
    promise,
    dispose: () => {
      if (listener !== null) signal.removeEventListener('abort', listener);
    },
  };
}

function synthetic(code: DecisionCode, risk: Decision['risk'] = 'forbidden'): Decision {
  return { verdict: 'deny', code, message: DECISION_MESSAGES[code], risk, warnings: [] };
}

/**
 * Whether the question that was answered said everything that the step is asked about now: the same reason first, and
 * nothing said now (orders that were read, a place that could not be read) and no permission asked for now (the clipboard
 * was switched from allowed to asked) that the question did not say. A yes to a question is an answer to what it said, and
 * to nothing else.
 */
function saidEverything(asked: Decision, now: Decision): boolean {
  return (
    now.code === asked.code &&
    now.warnings.every((warning) => asked.warnings.includes(warning)) &&
    (now.capability === undefined || now.capability === asked.capability)
  );
}

/** What Guardian itself says in a question: it comes first and whole. */
function saysOf(decision: Decision, undo?: string): string {
  return [
    decision.message,
    ...decision.warnings,
    ...(decision.capability === undefined ? [] : [CAPABILITY_NOTES[decision.capability]]),
    ...(undo === undefined ? [] : [undo]),
  ].join(' ');
}

/** The sentence about undoing that the question of a step carries, if it has one (see `undoSentence`): the kind was checked by the policy before a question is asked. */
function undoLineOf(action: ActionRequest): string | undefined {
  if (!isActionKind(action.kind)) return undefined;
  return undoSentence(action.kind, { recorded: action.undoable === true }) ?? undefined;
}

/** How many characters of what the tool says of the step the question has room for: what is left of the question under what Guardian itself says. */
function roomFor(decision: Decision, undo?: string): number {
  return DETAIL_CHARS - Array.from(saysOf(decision, undo)).length - 1;
}

/**
 * Why the question cannot show all of what the step does, when the tool says that its detail is that (the text of a note), or nothing when it can. A text with a character that
 * is not seen (a zero-width space, a mark that turns the direction of the text) is shown with it left out, and what is kept would have it in it. A text that the question cuts (to
 * fit under what Guardian itself says) is a text that the user is not shown whole, and the cut is in the middle. A permission question shows no detail at all, and a step that is not
 * about one text is not asked about here.
 */
function cannotShowWhole(
  action: ActionRequest,
  decision: Decision,
): 'unseen-text' | 'too-long-to-show' | null {
  if (action.detail === undefined || action.detailIsWhole !== true) return null;
  if (hasUnseen(action.detail)) return 'unseen-text';
  return singleLineCut(action.detail, roomFor(decision, undoLineOf(action))).cut
    ? 'too-long-to-show'
    : null;
}

function promptFor(action: ActionRequest, decision: Decision): ApprovalPrompt {
  // A look that needs a permission is a question about the permission. A step that needs one and asks anyway (a paste
  // that is risky on its own) is a question about the step, which says that the permission goes with it.
  if (decision.capability !== undefined && decision.code === 'capability-ask') {
    return {
      title: CAPABILITY_QUESTIONS[decision.capability],
      detail: singleLine(`${action.summary} ${decision.message}`, DETAIL_CHARS),
      confirmLabel: 'Allow',
      danger: false,
    };
  }
  // What Guardian itself says comes first and whole, and whether the step can be undone is part of it. What the tool says of the
  // step takes the room that is left, and a text that is longer than that is cut in the middle: its end is what a long text can
  // hide a request in.
  const undo = undoLineOf(action);
  const says = saysOf(decision, undo);
  const room = roomFor(decision, undo);
  const detail = [
    says,
    ...(action.detail === undefined ? [] : [singleLineEnds(action.detail, room)]),
  ].join(' ');
  return {
    title: singleLine(action.summary, 140),
    detail: singleLine(detail, DETAIL_CHARS),
    confirmLabel: 'Allow',
    danger: decision.risk === 'high' || decision.risk === 'critical',
    ...(COUNTDOWN_KINDS.has(action.kind) ? { countdownSeconds: POWER_COUNTDOWN_SECONDS } : {}),
  };
}

export class Guardian {
  private readonly logger: Logger;

  constructor(private readonly deps: GuardianDeps) {
    this.logger = deps.logger ?? silentLogger;
  }

  get stop(): EmergencyStop {
    return this.deps.stop;
  }

  /** What the policy would say right now, for the Settings page. Nothing is recorded or run. */
  preview(input: { kind: string; target?: ActionTarget }): Decision {
    return decide(input, {
      settings: this.deps.settings(),
      protectedPaths: this.deps.protectedPaths(),
      ...(this.deps.programsOf === undefined ? {} : { programsOf: this.deps.programsOf }),
    });
  }

  beginTask(info: TaskInfo): GuardTask {
    const task = new Task(this.deps, this.logger, this.deps.stop.begin(info.taskId), info);
    task.begin();
    return task;
  }
}

class Task implements GuardTask {
  readonly taskId: string;
  private readonly grants = new Set<Capability>();
  private isTainted = false;
  private ended = false;
  /**
   * The task began in a private session, or was told something in one: what it is about stays out of the audit log for
   * good, also when the session ends while it still runs (a late result or a later record is part of the same private
   * work).
   */
  private startedPrivate: boolean;

  constructor(
    private readonly deps: GuardianDeps,
    private readonly logger: Logger,
    private readonly scope: StopScope,
    private readonly info: TaskInfo,
  ) {
    this.taskId = info.taskId;
    this.startedPrivate = deps.privateMode();
  }

  get signal(): AbortSignal {
    return this.scope.signal;
  }

  get tainted(): boolean {
    return this.isTainted;
  }

  begin(): void {
    this.record({
      type: 'task',
      note: 'started',
      ...(this.info.instruction === undefined ? {} : { summary: this.info.instruction }),
    });
  }

  end(outcome?: 'ok' | 'failed' | 'cancelled'): void {
    if (this.ended) return;
    this.ended = true;
    const stopped = this.scope.stopped;
    this.scope.end();
    this.record({
      type: 'task',
      note: 'ended',
      outcome: outcome ?? (stopped ? 'cancelled' : 'ok'),
    });
  }

  cancel(source: StopSource = 'ui'): void {
    this.scope.cancel(source);
  }

  observe(
    content: string,
    options: { source: UntrustedSource; label?: string; maxChars?: number },
  ): WrappedContent {
    const nonce = (this.deps.newNonce ?? randomNonce)();
    const wrapped = wrapUntrusted(content, { ...options, nonce });
    if (wrapped.scan.findings.length > 0) {
      this.record({
        type: 'taint',
        risk: wrapped.scan.severity,
        note: describeScan(wrapped.scan, options.source),
      });
    }
    if (taints(wrapped.scan)) this.isTainted = true;
    return wrapped;
  }

  taint(note: string): void {
    this.record({ type: 'taint', risk: 'high', note });
    this.isTainted = true;
  }

  keepPrivate(): void {
    this.startedPrivate = true;
  }

  async authorize(request: GateRequest): Promise<GateOutcome> {
    if (this.ended) throw new Error('This Guardian task has ended.');
    const parsed = GateRequestSchema.safeParse(request);
    if (!parsed.success) {
      const decision = synthetic('invalid-request');
      const kind: unknown = (request as { kind?: unknown }).kind;
      this.record({
        type: 'decision',
        ...(typeof kind === 'string' ? { kind } : {}),
        verdict: 'deny',
        code: decision.code,
        risk: decision.risk,
      });
      return { status: 'denied', decision };
    }
    const action: ActionRequest = {
      ...parsed.data,
      actor: this.info.actor,
      taskId: this.taskId,
    };

    const decided = this.decide(action);
    // A step of a workflow runs under the ceiling that the workflow gave it: what the policy would allow or ask about, above that risk, is refused here, before anyone is asked.
    // A refusal that the policy already gives keeps its own reason.
    const overCeiling =
      decided.verdict !== 'deny' &&
      action.ceiling !== undefined &&
      riskRank(decided.risk) > riskRank(action.ceiling);
    const decision = overCeiling ? synthetic('above-the-ceiling', decided.risk) : decided;
    const audited = this.record({
      type: 'decision',
      kind: action.kind,
      verdict: decision.verdict,
      code: decision.code,
      risk: decision.risk,
      summary: action.audit ?? action.summary,
      ...(decision.warnings.length > 0 ? { note: decision.warnings.join(' ') } : {}),
    });
    // No audit, no action: a step that cannot be written down does not happen.
    if (!audited) return { status: 'denied', decision: synthetic('audit-failed', decision.risk) };

    if (decision.verdict === 'deny') return this.refused(decision);
    if (decision.verdict === 'allow') return { status: 'allowed', decision, approvedBy: 'policy' };
    return this.askUser(action, decision);
  }

  async run<T>(
    request: GateRequest,
    execute: (signal: AbortSignal) => Promise<T>,
    failed?: (value: T) => boolean,
  ): Promise<GateRun<T>> {
    const outcome = await this.authorize(request);
    if (outcome.status !== 'allowed') return outcome;
    const { decision, approvedBy } = outcome;
    const now = this.deps.now ?? Date.now;
    const startedAt = now();
    const result = (how: AuditRecord['outcome'], note?: string): void => {
      this.record({
        type: 'result',
        kind: request.kind,
        outcome: how,
        durationMs: now() - startedAt,
        ...(note === undefined ? {} : { note }),
      });
    };

    // The stop may have come while the user was answering: nothing starts after it.
    if (this.scope.stopped) {
      result('cancelled', 'stopped before the step started');
      return { status: 'stopped', decision: synthetic('stopped', decision.risk) };
    }
    const aborted = whenAborted(this.signal);
    const running = (async () => execute(this.signal))();
    // A step abandoned because of a stop must not become an unhandled rejection later.
    running.catch(() => undefined);
    try {
      const value = await Promise.race([running, aborted.promise]);
      if (value === STOPPED) {
        result('cancelled', 'stopped before the step finished');
        return { status: 'stopped', decision: synthetic('stopped', decision.risk) };
      }
      if (failed?.(value) === true) result('failed', 'the step reported that it did not work');
      else result('ok');
      return { status: 'done', value, decision, approvedBy };
    } catch (error) {
      if (this.scope.stopped) {
        result('cancelled', 'stopped while the step ran');
        return { status: 'stopped', decision: synthetic('stopped', decision.risk) };
      }
      const message = error instanceof Error ? singleLine(error.message, 200) : '';
      result('failed', message === '' ? 'the step failed' : message);
      return {
        status: 'failed',
        decision,
        message: message === '' ? 'The step failed.' : message,
      };
    } finally {
      aborted.dispose();
    }
  }

  private decide(action: ActionRequest): Decision {
    return decide(
      { kind: action.kind, ...(action.target === undefined ? {} : { target: action.target }) },
      {
        settings: this.deps.settings(),
        protectedPaths: this.deps.protectedPaths(),
        stopped: this.scope.stopped,
        tainted: this.isTainted,
        granted: this.grants,
        ...(this.deps.programsOf === undefined ? {} : { programsOf: this.deps.programsOf }),
      },
    );
  }

  private refused(decision: Decision): GateOutcome {
    return decision.code === 'stopped'
      ? { status: 'stopped', decision }
      : { status: 'denied', decision };
  }

  /**
   * The questions about one step. A yes to a question is an answer to the reasons that it was asked for: when the settings
   * changed while it was open, and a reason that is new asks (a rule that says ask), that is asked about too, and the step
   * runs only when every question was answered yes.
   */
  private async askUser(action: ActionRequest, first: Decision): Promise<GateOutcome> {
    let decision = first;
    for (;;) {
      const answered = await this.askOnce(action, decision);
      if (answered.status !== 'allowed') return answered;
      // The settings may have changed while the question was open: a hard no still wins.
      const again = this.decide(action);
      if (again.verdict === 'deny') return this.refused(again);
      if (again.verdict === 'allow' || saidEverything(decision, again)) return answered;
      // The step is decided again, and what it is asked for is written down as the first decision was.
      const audited = this.record({
        type: 'decision',
        kind: action.kind,
        verdict: again.verdict,
        code: again.code,
        risk: again.risk,
        summary: action.audit ?? action.summary,
        ...(again.warnings.length > 0 ? { note: again.warnings.join(' ') } : {}),
      });
      if (!audited) return { status: 'denied', decision: synthetic('audit-failed', again.risk) };
      decision = again;
    }
  }

  private async askOnce(action: ActionRequest, decision: Decision): Promise<GateOutcome> {
    // The question must show all of what the step does when the tool says that this is its detail: a text that it cannot show whole is not asked about, and is not done.
    // A permission question shows no detail and is no question about the text, so it is asked as it was.
    const unshown = decision.code === 'capability-ask' ? null : cannotShowWhole(action, decision);
    if (unshown !== null) {
      const refusal = synthetic(unshown, decision.risk);
      const audited = this.record({
        type: 'decision',
        kind: action.kind,
        verdict: 'deny',
        code: refusal.code,
        risk: refusal.risk,
        summary: action.audit ?? action.summary,
      });
      if (!audited) return { status: 'denied', decision: synthetic('audit-failed', decision.risk) };
      return { status: 'denied', decision: refusal };
    }
    const handle = this.deps.approvals.ask(promptFor(action, decision));
    const aborted = whenAborted(this.signal);
    this.notifyWaiting(true);
    let answer: ApprovalAnswer | typeof STOPPED;
    try {
      answer = await Promise.race([handle.answer, aborted.promise]);
    } finally {
      aborted.dispose();
      this.notifyWaiting(false);
    }
    const approval = (outcome: 'approved' | 'declined' | 'expired' | 'cancelled'): boolean =>
      this.record({
        type: 'approval',
        kind: action.kind,
        code: decision.code,
        risk: decision.risk,
        outcome,
      });
    if (answer === STOPPED || (answer !== 'approved' && this.scope.stopped)) {
      // A stop also cancels the open question, which the port may report as "declined": it was a stop.
      handle.cancel();
      approval('cancelled');
      return { status: 'stopped', decision: synthetic('stopped', decision.risk) };
    }
    // No audit, no action: a yes that cannot be written down grants nothing and lets nothing run. A no needs no such
    // care: nothing runs after it whether or not it was written down.
    if (!approval(answer) && answer === 'approved') {
      return { status: 'denied', decision: synthetic('audit-failed', decision.risk) };
    }
    if (answer !== 'approved') return { status: 'declined', decision, answer };

    if (decision.capability !== undefined) this.grants.add(decision.capability);
    return { status: 'allowed', decision, approvedBy: 'user' };
  }

  /** Tells the owner of the task that it waits for the user, or no longer does. A listener that fails changes nothing. */
  private notifyWaiting(waiting: boolean): void {
    try {
      this.info.onWaiting?.(waiting);
    } catch (error) {
      this.logger.warn(
        'The listener of a task that waits for the user failed',
        failureForLog(error),
      );
    }
  }

  /** Writes to the audit log; false when it could not be written. */
  private record(record: AuditRecord): boolean {
    const full: AuditRecord = { ...record, taskId: this.taskId, actor: this.info.actor };
    try {
      if (this.startedPrivate || this.deps.privateMode()) {
        const { summary: _summary, detail: _detail, note: _note, ...rest } = full;
        this.deps.audit.append(rest);
      } else {
        this.deps.audit.append(full);
      }
      return true;
    } catch (error) {
      this.logger.error('The audit log could not be written', failureForLog(error));
      return false;
    }
  }
}

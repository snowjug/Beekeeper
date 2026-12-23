/**
 * The Guardian gate: the one way an agent acts on the computer. A task asks `authorize` or, better,
 * hands `run` the work itself, and only Guardian decides whether it happens. For every request it
 * validates the shape, applies the policy, writes the audit log first (no audit, no action), asks the
 * human when the policy says so, runs the work under the emergency stop and records how it ended.
 * A model can ask; only this code can allow.
 */
import { randomBytes } from 'node:crypto';
import type { SensitiveSource } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import {
  riskRank,
  isActionKind,
  specOf,
  type ActionKind,
  type Capability,
  type Risk,
} from '@shared/guardian/actions';
import { freezeLimits, type AgentLimits } from '@shared/guardian/agent';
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
import { REVIEW_REASONS, type ReviewMode, type ReviewReason } from '@shared/guardian/review';
import {
  asAsked,
  askedLine,
  askedLineEnds,
  hasUnseen,
  onOneLine,
  singleLine,
} from '@shared/guardian/text';
import { canonicalJson } from '@shared/hive/workflow';
import { silentLogger, type Logger } from '@shared/logger';
import type { AuditSink } from './audit';
import { decide } from './policy';
import {
  REVIEW_MS,
  reviewDue,
  type ReviewVerdict,
  type StepReview,
  type StepReviewer,
} from './review';
import type { EmergencyStop, StopScope, StopSource } from './stop';
import { TaskTree } from './tree';
import { describeHidden } from './mask';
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
  /** What the step writes, line by line, shown whole under the question: see `GateRequestSchema`. */
  preview?: string[];
  /** The tool holds what it takes to put the step back, as it read the state before the step: see `GateRequestSchema`. */
  undoable?: true;
  /** The highest risk that the step may be decided at (a step of a workflow): see `GateRequestSchema`. */
  ceiling?: Risk;
  target?: ActionTarget;
  /** What the step is, for remembering a no, whatever its words say now: see `GateRequestSchema`. */
  same?: string;
}

export interface ApprovalPrompt {
  title: string;
  detail?: string;
  /** What the step writes, line by line: the card shows it as it is. */
  preview?: readonly string[];
  /** For a step that writes lines: the whole path of the file, which the question shows apart. */
  file?: string;
  /** The lines are a command and then the files that the task changed (`code.run`), not lines of a file. */
  run?: true;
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
  /**
   * The Guardian Bee (AG-08): a second look at a step that the policy lets through or asks about, before anyone is asked. It can only say no, in one of three reasons that
   * are ours (see `review.ts`). Without it, or while `reviewMode` says off, no step is looked at.
   */
  reviewer?: StepReviewer;
  /** Which steps the Guardian Bee looks at, asked at every step so that a change in Settings takes effect at once. Default off. */
  reviewMode?: () => ReviewMode;
  /** The Guardian Bee is required: a step that it was to look at and could not is refused (`review-unavailable`) instead of going on without it. Asked at every step. Default no. */
  reviewRequired?: () => boolean;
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
  /**
   * What the tasks of one request share (see `TaskTree`): given for the task of an agent that a task of the request handed a step to, so that what is true of the
   * request (it read orders, its memories were given, it is private, the user said no to a step) is true of this task from its first step. A task that has none
   * is the first of its request and makes one.
   */
  tree?: TaskTree;
  /**
   * What this task is, when it is the task of an agent and not of the Queen: the limits that every step of it is held to (see `AgentLimits`), on top of the policy.
   * Made by the main process from the table of the roles, never by a model, and copied and frozen when the task begins.
   */
  agent?: AgentLimits;
  /**
   * The permissions that the user already gave to the request, which this task starts with (a copy: what is given to it later stays with it): the grants of the task
   * that handed it the step, as they were when it did.
   */
  grants?: readonly Capability[];
  /**
   * What the user asked for, as they said it and with what they said since: read when a step is looked at by the Guardian Bee, to hold the step against. Never written to the audit log.
   * A task that has none (a workflow, which the user approved as a whole) is not looked at.
   */
  request?: () => string;
}

export interface GuardTask {
  readonly taskId: string;
  /** Aborted by the emergency stop. Hand it to everything that can wait. */
  readonly signal: AbortSignal;
  /** Untrusted content with signs of injection was read, by this task or by any other of its request: every change needs a click now. */
  readonly tainted: boolean;
  /** What the tasks of this request share: the taint, the privacy, the memories that were given, what the user declined. A wrapper of a task hands it on as it is. */
  readonly tree: TaskTree;
  /** The permissions that the user gave to this task so far, as a copy. */
  grants(): readonly Capability[];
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
   * The task read something private (see `CommandResult.sensitive`): the request remembers which (`TaskTree.readSources`), and every change asks from then on, as after a taint. The audit log
   * is told once, in words of Beekeeper's own.
   */
  taintRead(source: SensitiveSource): void;
  /**
   * The user said something to this task in a private session (a change of the request, an answer to a question): what
   * the task is about is left out of the audit log from now on, though the session ends before the task does.
   */
  keepPrivate(): void;
  end(outcome?: 'ok' | 'failed' | 'cancelled'): void;
  /** Cancels this task only, as its own Cancel button does: nothing else that runs is touched. */
  cancel(source?: StopSource): void;
}

/** What the audit log is told when a task reads something private (see `CommandResult.sensitive`). */
const READ_NOTES: Readonly<Record<SensitiveSource, string>> = {
  'project-files':
    'Files of the project folder were read: a step of this task that changes something or sends something out is asked about.',
  clipboard:
    'What was copied was pasted into a window: a step of this task that changes something or sends something out is asked about.',
};

const CAPABILITY_QUESTIONS: Readonly<Record<Capability, string>> = {
  screen: 'Let Beekeeper look at your screen for this task?',
  clipboard: 'Let Beekeeper read your clipboard for this task?',
  files: 'Let Beekeeper read files for this task?',
  diagnostics:
    'Let Beekeeper look at the programs, startup items, services, network and error log of this PC for this task, and tell the AI model that plans it what it finds?',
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
/** The control characters that a preview line may not hold (a tab is shown as it is). */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029]/u;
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

/** The refusal of the gate for each reason that the Guardian Bee may give. */
const VETO_CODES: Readonly<Record<ReviewReason, DecisionCode>> = {
  'not-asked': 'vetoed-not-asked',
  injected: 'vetoed-injected',
  unsafe: 'vetoed-unsafe',
};

const REVIEW_GAP_NOTE =
  'The Guardian Bee could not be asked, so the steps went on without its look.';

/** What the audit log says of a step that threw: that it failed, and no word of what it threw. */
const FAILED_NOTE = 'the step failed';

/** Whether what came back from a Guardian Bee is a verdict of ours: a yes, or a no with a reason that is on the list. Anything else is no answer at all. */
function isVerdict(value: unknown): value is ReviewVerdict {
  if (typeof value !== 'object' || value === null) return false;
  const { ok, why } = value as { ok?: unknown; why?: unknown };
  return (
    ok === true ||
    (ok === false && typeof why === 'string' && (REVIEW_REASONS as readonly string[]).includes(why))
  );
}

/**
 * What a step does, as one key: two steps that are the same to the user (the same kind, the same words, the same place; or the same kind and the key that the tool says is what
 * the step is) have the same key, whichever agent asks for them and in whatever order the fields of their target were made. A no is remembered by it, for every agent of the request.
 */
function effectOf(action: ActionRequest): string {
  if (action.same !== undefined) return canonicalJson([action.kind, 'same', action.same]);
  return canonicalJson([action.kind, action.summary, action.detail ?? null, action.target ?? null]);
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
 * Why the question cannot show all of what the step does, when the tool says that its detail is that (the text of a note), or nothing when it can. The question shows the text on one line
 * with what no reader sees left out (`asAsked`), and what is kept would have it in it: so the question is held to the text by putting the two side by side, the very line that the question
 * shows and the text on one line, and not by a rule about the text. Whatever the question leaves out of it (a zero-width space, a mark that turns the direction of the text, a joiner that no drawing needs), or
 * cuts from it (to fit under what Guardian itself says: the cut is in the middle), is a reason not to ask. A permission question shows no detail at all, and a step that is not about one text is not asked about here.
 */
function cannotShowWhole(
  action: ActionRequest,
  decision: Decision,
): 'unseen-text' | 'too-long-to-show' | null {
  // What is written is shown line by line as it is: a character that is not seen would be written without being shown.
  if (action.preview?.some((line) => hasUnseen(line) || CONTROL.test(line)) === true) {
    return 'unseen-text';
  }
  if (action.detail === undefined || action.detailIsWhole !== true) return null;
  const written = onOneLine(action.detail);
  if (askedLineEnds(action.detail, roomFor(decision, undoLineOf(action))) === written) return null;
  return onOneLine(asAsked(action.detail)) === written ? 'too-long-to-show' : 'unseen-text';
}

function promptFor(action: ActionRequest, decision: Decision, agent?: string): ApprovalPrompt {
  // The question of an agent says which one asks, in words of Beekeeper's own (the name of its role): what a model writes is never what says who is asking.
  const who = (text: string): string => (agent === undefined ? text : `${agent}: ${text}`);
  // A look that needs a permission is a question about the permission. A step that needs one and asks anyway (a paste
  // that is risky on its own) is a question about the step, which says that the permission goes with it.
  if (decision.capability !== undefined && decision.code === 'capability-ask') {
    return {
      // The question about a permission is words of ours and is never cut: only the name of the bee is put in front of it.
      title: who(CAPABILITY_QUESTIONS[decision.capability]),
      detail: askedLine(`${action.summary} ${decision.message}`, DETAIL_CHARS),
      confirmLabel: 'Allow',
      danger: false,
    };
  }
  // What Guardian itself says comes first and whole, and whether the step can be undone is part of it. What the tool says of the
  // step takes the room that is left, and a text that is longer than that is cut in the middle: its end is what a long text can
  // hide a request in. Every text of the question is put the same way (`asAsked`): what no reader sees is left out, and what a reader sees stays.
  const undo = undoLineOf(action);
  const says = saysOf(decision, undo);
  const room = roomFor(decision, undo);
  const detail = [
    says,
    ...(action.detail === undefined ? [] : [askedLineEnds(action.detail, room)]),
  ].join(' ');
  return {
    // The words of the step are cut to the room of a title, and the name of the bee is put in front of what is left: it never takes room from them.
    title: who(askedLine(action.summary, 140)),
    detail: askedLine(detail, DETAIL_CHARS),
    ...(action.preview === undefined
      ? {}
      : {
          preview: action.preview,
          ...(action.target?.path === undefined ? {} : { file: action.target.path }),
          ...(action.kind === 'code.run' ? { run: true as const } : {}),
        }),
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
  readonly tree: TaskTree;
  private readonly granted = new Set<Capability>();
  /** The audit log was told that the Guardian Bee could not be asked: once for the task, whatever the number of steps. */
  private reviewGapNoted = false;
  /** The limits of the agent that this is the task of, as a frozen copy; none for the Queen, whose steps only the policy decides. */
  private readonly limits: AgentLimits | undefined;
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
    this.tree = info.tree ?? new TaskTree(info.taskId);
    this.limits = info.agent === undefined ? undefined : freezeLimits(info.agent);
    for (const capability of info.grants ?? []) this.granted.add(capability);
    // A task that begins in a private session is private from its first record, and so is the whole request: the tree keeps it, so that a bee that is handed a part after the session
    // has ended is private too (it starts from the tree, and the session is not asked about it then).
    if (deps.privateMode()) this.tree.markPrivate();
    this.startedPrivate = this.tree.isPrivate;
  }

  get signal(): AbortSignal {
    return this.scope.signal;
  }

  get tainted(): boolean {
    // Whatever any task of the request read: it is the request that is tainted, and not the task that read it.
    return this.isTainted || this.tree.tainted;
  }

  grants(): readonly Capability[] {
    return [...this.granted];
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
    const wrapped = wrapUntrusted(content, {
      ...options,
      nonce,
      hide: this.deps.settings().hideSecrets,
    });
    if (wrapped.scan.findings.length > 0) {
      this.record({
        type: 'taint',
        risk: wrapped.scan.severity,
        note: describeScan(wrapped.scan, options.source),
      });
    }
    if (wrapped.hidden !== undefined) {
      this.record({
        type: 'system',
        note: `${options.source}: ${describeHidden(wrapped.hidden.kinds)} from the model`,
      });
    }
    if (taints(wrapped.scan)) this.markTainted();
    return wrapped;
  }

  taint(note: string): void {
    this.record({ type: 'taint', risk: 'high', note });
    this.markTainted();
  }

  taintRead(source: SensitiveSource): void {
    if (this.tree.readSources.includes(source)) return;
    this.tree.markRead(source);
    this.taint(READ_NOTES[source]);
  }

  /** The task is tainted, and so is the whole request: the flag is the tree's, and nothing that an agent hands on washes it off. */
  private markTainted(): void {
    this.isTainted = true;
    this.tree.markTainted();
  }

  keepPrivate(): void {
    this.startedPrivate = true;
    this.tree.markPrivate();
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

    const settled = await this.reviewed(action, this.settle(action));
    const audited = this.recordDecision(action, settled);
    // No audit, no action: a step that cannot be written down does not happen.
    if (!audited) return { status: 'denied', decision: synthetic('audit-failed', settled.risk) };

    if (settled.verdict === 'deny') return this.refused(settled);
    if (settled.verdict === 'allow') {
      return { status: 'allowed', decision: settled, approvedBy: 'policy' };
    }
    return this.askUser(action, settled);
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
      // What the step threw is anyone's words (a helper of Windows says what it likes, and a path or a text of the user can be in it): it is told to the caller, which shows it as a failure, and the audit
      // log keeps a note that the program wrote and no word of it (c-adv 171335 F1).
      const message = error instanceof Error ? singleLine(error.message, 200) : '';
      result('failed', FAILED_NOTE);
      return {
        status: 'failed',
        decision,
        message: message === '' ? 'The step failed.' : message,
      };
    } finally {
      aborted.dispose();
    }
  }

  /**
   * What is decided of a step before anyone is asked: the policy and the limits of the agent, then the ceiling that a workflow gave the step, then what the user already said no to.
   * A step of a workflow runs under that ceiling: what the policy would allow or ask about, above that risk, is refused here, before anyone is asked, and a refusal that the policy
   * already gives keeps its own reason. What the user declined to another task of this request is not asked again of this one: it is refused, and nobody is pestered.
   */
  private settle(action: ActionRequest): Decision {
    const decided = this.decide(action);
    const overCeiling =
      decided.verdict !== 'deny' &&
      action.ceiling !== undefined &&
      riskRank(decided.risk) > riskRank(action.ceiling);
    const decision = overCeiling ? synthetic('above-the-ceiling', decided.risk) : decided;
    return decision.verdict === 'ask' && this.saidNo(action)
      ? synthetic('already-declined', decision.risk)
      : decision;
  }

  /** Whether the user said no to this effect: to another task of the request, or, for a step that says what it is, to any task of it, this one included. */
  private saidNo(action: ActionRequest): boolean {
    const effect = effectOf(action);
    return action.same === undefined
      ? this.tree.declinedByOther(effect, this.taskId)
      : this.tree.isDeclined(effect);
  }

  /**
   * The Guardian Bee's second look at a step that the policy lets through or asks about (see `review.ts`): a no turns it into a refusal of ours, and a yes changes nothing. When it
   * could not be had the step goes on as it would without it, unless the user asked that the Guardian Bee be required (`reviewRequired`), and then it is refused. The look takes time,
   * so the step is decided again after it, and a hard no that came meanwhile (a stop, read-only mode, a rule) wins over all of it.
   */
  private async reviewed(action: ActionRequest, decision: Decision): Promise<Decision> {
    const { reviewer } = this.deps;
    const request = this.info.request?.() ?? '';
    if (
      reviewer === undefined ||
      decision.verdict === 'deny' ||
      request === '' ||
      !isActionKind(action.kind) ||
      !reviewDue(this.deps.reviewMode?.() ?? 'off', decision.risk, this.tainted)
    ) {
      return decision;
    }
    const verdict = await this.askReviewer(reviewer, {
      agent: this.limits?.name ?? 'Queen',
      kind: action.kind,
      risk: decision.risk,
      summary: action.summary,
      ...(action.detail === undefined ? {} : { detail: action.detail }),
      // The Guardian Bee sees what would be written as the user does.
      ...(action.preview === undefined ? {} : { preview: action.preview.join('\n') }),
      request,
      tainted: this.tainted,
      ...(this.tree.memoryBlock === null ? {} : { derived: this.tree.memoryBlock }),
    });
    const again = this.settle(action);
    if (again.verdict === 'deny') return again;
    if (verdict === null) {
      // It could not be had: the step is refused when the user asked that no step be done without its look (the refusal says why), and goes on as it would without it otherwise, which the audit log is told once.
      if (this.deps.reviewRequired?.() === true) return synthetic('review-unavailable', again.risk);
      this.noteReviewGap();
      return again;
    }
    return verdict.ok ? again : synthetic(VETO_CODES[verdict.why], again.risk);
  }

  /** The audit log is told, once for the task, that the steps went on without the look of the Guardian Bee: it is only said of a step that goes on. */
  private noteReviewGap(): void {
    if (this.signal.aborted || this.reviewGapNoted) return;
    this.reviewGapNoted = true;
    this.record({ type: 'task', note: REVIEW_GAP_NOTE });
  }

  /**
   * What the Guardian Bee says of a step, or null when it says nothing that can be used: a failure, an answer that is not one of ours, a stop or no answer in `REVIEW_MS`. The
   * reviewer is told to stop at a stop and at the end of the time.
   */
  private async askReviewer(
    reviewer: StepReviewer,
    step: StepReview,
  ): Promise<ReviewVerdict | null> {
    if (this.signal.aborted) return null;
    const own = new AbortController();
    const cut = whenAborted(own.signal);
    const stop = (): void => own.abort(this.signal.reason);
    this.signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(
      () => own.abort(new Error('The Guardian Bee took too long.')),
      REVIEW_MS,
    );
    let verdict: unknown = null;
    try {
      const said: unknown = await Promise.race([reviewer.review(step, own.signal), cut.promise]);
      verdict = said === STOPPED ? null : said;
    } catch (error) {
      this.logger.warn('The Guardian Bee could not be asked', failureForLog(error));
    } finally {
      clearTimeout(timer);
      cut.dispose();
      this.signal.removeEventListener('abort', stop);
      // Whatever is still working for it (a model that is being asked) is told that it is not needed any more.
      own.abort();
    }
    return isVerdict(verdict) ? verdict : null;
  }

  /** What the policy says of a step, and then what the limits of the agent make of it: the policy decides every step that the limits let through. */
  private decide(action: ActionRequest): Decision {
    return this.limited(action, this.policyDecision(action));
  }

  private policyDecision(action: ActionRequest): Decision {
    return decide(
      { kind: action.kind, ...(action.target === undefined ? {} : { target: action.target }) },
      {
        settings: this.deps.settings(),
        protectedPaths: this.deps.protectedPaths(),
        stopped: this.scope.stopped,
        tainted: this.tainted,
        memoryGiven: this.tree.memoryGiven,
        granted: this.granted,
        ...(this.deps.programsOf === undefined ? {} : { programsOf: this.deps.programsOf }),
      },
    );
  }

  /**
   * The limits of an agent are hard limits, held to every step that it asks for (a look, a paste that needs the clipboard, a request that sends words to the internet,
   * a click), and never to its tools alone: a kind that is not on its list, a capability that it does not have, a network that it may not use and a risk above its
   * ceiling are refused, before anyone is asked. A step that the policy already refuses keeps its own reason. The Queen has none, and the policy alone decides her steps.
   */
  private limited(action: ActionRequest, decided: Decision): Decision {
    const { limits } = this;
    if (limits === undefined || decided.verdict === 'deny' || !isActionKind(action.kind)) {
      return decided;
    }
    const spec = specOf(action.kind);
    if (
      (limits.kinds !== null && !limits.kinds.includes(action.kind)) ||
      (spec.capability !== undefined && !limits.capabilities.includes(spec.capability)) ||
      (spec.network === true && !limits.network)
    ) {
      return synthetic('not-for-this-agent', decided.risk);
    }
    if (riskRank(decided.risk) > riskRank(limits.ceiling)) {
      return synthetic('above-the-agent-ceiling', decided.risk);
    }
    return decided;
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
      // A step that was decided again, when its turn came, and was allowed without a question (the settings changed while it waited) was not asked about.
      if (answered.status !== 'allowed' || answered.approvedBy === 'policy') return answered;
      // The settings may have changed while the question was open: a hard no still wins. The question that was answered is the one that was put, which
      // `askOnce` says (it may be a newer one than `decision`, when it had to wait for its turn).
      const again = this.decide(action);
      if (again.verdict === 'deny') return this.refused(again);
      if (again.verdict === 'allow' || saidEverything(answered.decision, again)) return answered;
      // The step is decided again, and what it is asked for is written down as the first decision was.
      if (!this.recordDecision(action, again)) {
        return { status: 'denied', decision: synthetic('audit-failed', again.risk) };
      }
      decision = again;
    }
  }

  /** Writes a decision of the gate to the audit log: what was decided, why, and at what risk. False when it could not be written. */
  private recordDecision(action: ActionRequest, decision: Decision): boolean {
    return this.record({
      type: 'decision',
      kind: action.kind,
      verdict: decision.verdict,
      code: decision.code,
      risk: decision.risk,
      summary: action.audit ?? action.summary,
      ...(decision.warnings.length > 0 ? { note: decision.warnings.join(' ') } : {}),
    });
  }

  private async askOnce(action: ActionRequest, decision: Decision): Promise<GateOutcome> {
    // One question at a time in the request: when another agent is asking, this one waits for its turn (the time is the user's, as the time of an answer is), and
    // gives it up if it is stopped. With no one asking, the turn is at once, and the step is asked about as it was decided.
    let turn = this.tree.tryTurn();
    let current = decision;
    const waited = turn === null;
    if (turn === null) {
      this.notifyWaiting(true);
      try {
        turn = await this.tree.waitTurn(this.signal);
      } finally {
        this.notifyWaiting(false);
      }
      if (turn === null) {
        // Stopped before it was its turn to ask: the question that was to be put is cancelled, as one that was open would be.
        this.record({
          type: 'approval',
          kind: action.kind,
          code: decision.code,
          risk: decision.risk,
          outcome: 'cancelled',
        });
        return { status: 'stopped', decision: synthetic('stopped', decision.risk) };
      }
      // What happened while this waited (a stop, a change of the settings, a no that another agent was told) is part of what it is asked with: the step is decided again.
      current = this.decide(action);
    }
    try {
      if (waited) {
        const refusal =
          current.verdict === 'deny'
            ? current
            : this.saidNo(action)
              ? synthetic('already-declined', current.risk)
              : null;
        if (refusal !== null) return this.refusedAndWritten(action, refusal);
        if (current.verdict === 'allow') {
          if (!this.recordDecision(action, current)) {
            return { status: 'denied', decision: synthetic('audit-failed', current.risk) };
          }
          return { status: 'allowed', decision: current, approvedBy: 'policy' };
        }
      }
      // The question must show all of what the step does when the tool says that this is its detail: a text that it cannot show whole is not asked about, and is not done.
      // A permission question shows no detail and is no question about the text, so it is asked as it was.
      const unshown = current.code === 'capability-ask' ? null : cannotShowWhole(action, current);
      if (unshown !== null) {
        return this.refusedAndWritten(action, synthetic(unshown, current.risk));
      }
      return await this.question(action, current);
    } finally {
      turn();
    }
  }

  /** A refusal of the gate that is written to the audit log before it is told: no audit, no answer. */
  private refusedAndWritten(action: ActionRequest, refusal: Decision): GateOutcome {
    if (!this.recordDecision(action, refusal)) {
      return { status: 'denied', decision: synthetic('audit-failed', refusal.risk) };
    }
    return this.refused(refusal);
  }

  /** The question itself: put to the user, answered, written down. Called with the turn of the request. */
  private async question(action: ActionRequest, decision: Decision): Promise<GateOutcome> {
    const asked = this.tree.changes;
    const handle = this.deps.approvals.ask(promptFor(action, decision, this.limits?.name));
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
    if (answer !== 'approved') {
      // A no is a no for the other agents of the request: none of them asks for this again until the user says something new or says yes to it.
      if (answer === 'declined') this.tree.decline(effectOf(action), this.taskId, asked);
      return { status: 'declined', decision, answer };
    }

    this.tree.forgive(effectOf(action));
    if (decision.capability !== undefined) this.granted.add(decision.capability);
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
      if (this.startedPrivate || this.tree.isPrivate || this.deps.privateMode()) {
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

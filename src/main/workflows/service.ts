/**
 * What the workflows do for the pages and the card, in the main process: list them, run one, keep a task as one, and follow the mode (the switch, a private session, a stop). It is the one place where
 * the user's consent is asked for and checked; nothing that a page sends is an authority.
 *
 * - A RUN: the workflow that the id names is read once, as the one frozen copy (`store.get`), reviewed for the values given (`reviewWorkflow`) and shown to the user in a native window of the operating
 *   system (`runConfirmation`, over `Confirmer`: one window at a time for the whole app, Cancel is the default, the words of a workflow are on lines of data). Only a yes starts it, and everything after the
 *   window is ONE synchronous step: the mode, the generation of the store and the digest of the workflow are compared again with what the window showed, and the token of the approval is issued, redeemed and
 *   handed to the manager (`startWorkflow`, which holds the one slot) before anything else can run. A workflow that was changed or deleted, a private session, the switch turned off or a stop while the window was
 *   open is `changed`, and nothing is run. A stop cannot undo a call to Windows that a step already made: what a step did stays done, as for any task.
 * - KEEPING A TASK: only for the task that the manager kept a record of (a task of the Queen that went well, admitted while workflows were on, not private); the draft is made in the main process, reviewed,
 *   and shown in the same native window, with the name that it will have; the page never receives the draft. Only a yes keeps it.
 * - THE MODE: `modeChanged()` closes the window that is open, takes back the approvals that wait, ends the run of a workflow that is under way when workflows are not allowed any more, and tells the manager
 *   and the store; the stop does the same (and takes back the approvals).
 * - A CHANGE THAT CANNOT BE TAKEN BACK (delete one workflow, delete all of them, repair the list, start it again; and delete the history of the runs, start it again): the page names what it saw (the id
 *   and the `revision` of its view, or the `stamp` of the history), the words of the native
 *   window are made here from what the store holds now (`destructiveConfirmation`: the name of the workflow as data, the number of workflows, of records or of runs), and only a yes makes the change, which
 *   the store makes only if the revision is still its own when its turn comes (the history, which has no revision, is compared with its stamp again when the window is answered). Nothing is asked when
 *   there is nothing to do or the list is not the one that the page saw; the page is told by the answer, and the list that
 *   it asks for next is the new one. These are for the settings window, and are made with the switch off as well: what the user kept is theirs to delete.
 * - UNDOING A RUN (`undoRun`): the page names a workflow and nothing else. The service remembers, in memory only and for at most `MAX_LAST_RUNS` workflows, the id of the task of the last run that it started
 *   of each, and counts what Guardian's register holds of that task that can still be put back (`view` tells the page the number, never what the changes were). Nothing is asked when that is none; otherwise
 *   the window says how many and names the workflow, and a yes puts them back through the register (`undoTask`), which holds each to read-only mode, to the protected places, to the audit log and to the stop (which
 *   ends the whole series). A private session that begins does not stop the register: the signal that the service gives the series does, and what it did not put back is answered as stopped. The store is compared with
 *   how it was before the window, as for the changes above, so that a mode that changed meanwhile is `changed`; a task that is under way, before or after the window, is `busy`, and so is a second putting back while
 *   one is. What is told as left is what was there to put back as the series began, less what was put back. It is made with the switch off as well, and never in a private session.
 *
 * Every answer is of a closed list (`workflowPage.ts`) and none of them repeats a word that a workflow, a page or a failure wrote. A failure is logged by its kind and answers `unavailable`.
 */
import { failureForLog } from '@shared/failure';
import {
  canonicalJson,
  parseWorkflow,
  resolveParams,
  type ParamValues,
  type Workflow,
} from '@shared/hive/workflow';
import type {
  WorkflowEdit,
  WorkflowEditableAnswer,
  WorkflowEditAnswer,
} from '@shared/hive/workflowEdit';
import {
  HISTORY_PAGE_RUNS,
  type HistoryPage,
  type HistoryRunItem,
  type HistoryTrouble,
  type WorkflowAdaptAnswer,
  type WorkflowChangeAnswer,
  type WorkflowChangeRefusal,
  type WorkflowDraftAnswer,
  type WorkflowItem,
  type WorkflowPhraseAnswer,
  type WorkflowPhraseRefusal,
  type WorkflowRunAnswer,
  type WorkflowRunRefusal,
  type WorkflowSaveTaskAnswer,
  type WorkflowScheduleAnswer,
  type WorkflowScheduleRefusal,
  type WorkflowTriggerAnswer,
  type WorkflowTriggerRefusal,
  type WorkflowUndoAnswer,
  type WorkflowUndoRefusal,
  type WorkflowsView,
} from '@shared/hive/workflowPage';
import type { ClearHistoryOutcome, HistoryView, RunRecord } from '@shared/hive/workflowHistory';
import type { RollbackView, UndoResult } from '@shared/guardian/rollback';
import type {
  WorkflowRecordAnswer,
  WorkflowRecordStartAnswer,
} from '@shared/hive/workflowRecording';
import { reportOf, type Report, type StepReport } from '@shared/hive/workflowReport';
import { phraseKey, phraseProblem } from '@shared/hive/workflowPhrase';
import { reviewWorkflow, type DescribeStep } from '@shared/hive/workflowReview';
import { describeSchedule, type ScheduleRule } from '@shared/hive/workflowSchedule';
import {
  isProgramName,
  triggerSchema,
  triggerWords,
  type Trigger,
} from '@shared/hive/workflowTrigger';
import {
  isWorkflowId,
  type ClearOutcome,
  type DeleteOutcome,
  type RepairOutcome,
  type ReplaceOutcome,
  type SaveOutcome,
  type StartFreshOutcome,
  type WorkflowStoreView,
} from '@shared/hive/workflowStore';
import type { TaskView } from '@shared/hive/task';
import type { Logger } from '@shared/logger';
import type { z } from 'zod';
import { collectWorkflow, type RecordedCall, type TaskRecord } from '../hive/workflows/collect';
import type { ApprovedRun, ReviewedRun } from '../hive/workflows/approvals';
import type { StartResult, WorkflowStartResult } from '../hive/queen/manager';
import { isWithinTask } from '../guardian/tree';
import type { ToolSpec } from '../ai/chat';
import { describeFailure } from '../ai/errors';
import {
  adaptConfirmation,
  destructiveConfirmation,
  draftConfirmation,
  editConfirmation,
  recordConfirmation,
  RECORDING_PERMISSION,
  runConfirmation,
  saveConfirmation,
  type ConfirmPage,
} from './confirmation';
import { adaptInstruction } from './adapt';
import type { ConfirmOwner, Confirmer } from './confirmer';
import { DRAFT_OPTIONS, draftCalls, type DraftModel } from './draft';
import { editedWorkflow, editStepsOf } from './edit';
import { mayBeOffered, type WorkflowOffers } from './offers';
import type { WorkflowPhrases } from './phrases';
import type { StoredWorkflow } from './ports';
import type { WorkflowRecorder } from './recorder';
import type { WorkflowSchedules } from './schedules';
import { valuesForReview } from './transfer';
import type { WorkflowTriggers } from './triggers';

export interface WorkflowServiceDeps {
  store: {
    view(): WorkflowStoreView;
    get(id: string): StoredWorkflow | null;
    readonly generation: number;
    save(workflow: Workflow): Promise<SaveOutcome>;
    replace(id: string, workflow: Workflow, digest: string): Promise<ReplaceOutcome>;
    delete(id: string, revision: number): Promise<DeleteOutcome>;
    clear(revision: number): Promise<ClearOutcome>;
    repair(revision: number): Promise<RepairOutcome>;
    startFresh(revision: number): Promise<StartFreshOutcome>;
    /** A stop: what was asked and is not made yet is not made. */
    stopped(): void;
    modeChanged(): void;
  };
  approvals: {
    issue(reviewed: ReviewedRun): string | null;
    redeem(token: unknown): ApprovedRun | null;
    withdraw(): void;
  };
  /** The history of the runs: what the page shows of it, and the two changes that cannot be taken back. */
  history: {
    view(): HistoryView;
    clear(): Promise<ClearHistoryOutcome>;
    startFresh(): Promise<StartFreshOutcome>;
    stopped(): void;
  };
  manager: {
    startWorkflow(approved: ApprovedRun): WorkflowStartResult;
    recordOf(taskId: string): TaskRecord | null;
    cancelWorkflow(): boolean;
    captureChanged(): void;
    current(): TaskView | null;
  };
  /** What Guardian recorded that can be put back (GU-18): the list of it, and the putting back of what one task changed, which a signal ends. The workflows keep none of it. */
  undo: {
    list(): readonly RollbackView[];
    undoTask(taskId: string, options?: { signal?: AbortSignal }): Promise<UndoResult[]>;
  };
  /** What a step would do, as the tool's own plan says it (`toolboxDescriber`). */
  describe: DescribeStep;
  /** The schema of the arguments of a tool, for the draft of a task (`collectWorkflow`). */
  schemaOf: (tool: string) => z.ZodType | undefined;
  /** The model that drafts a workflow from what the user wrote (LE-05), and the tools that it is offered: those that a workflow may hold and that are on. */
  model: DraftModel;
  draftTools: () => readonly ToolSpec[];
  confirmer: Confirmer;
  /** The page is told again: something that its view holds changed, and nothing else says so (the last run of a workflow is another, and with it what can be put back). */
  changed: () => void;
  /**
   * Puts the bar in front, without listening, when a run has begun: the run is asked for on the page of the settings, and its card, with Pause and Cancel, is in the bar, which may be away. The app
   * gives it (`app.ts`).
   */
  reveal?: () => void;
  /** The switch of the settings. */
  enabled: () => boolean;
  /** A private session is on. */
  isPrivate: () => boolean;
  /** The phrases that the user gave to workflows (LE-06). */
  phrases: WorkflowPhrases;
  /** The times at which workflows are offered (LE-07), and what offers them: told of the times whenever they change. */
  schedules: WorkflowSchedules;
  offers: Pick<WorkflowOffers, 'set' | 'paused'>;
  /** The triggers at which workflows are offered (LE-08); `armTriggers` hands them to what watches for them whenever they change. */
  triggers: WorkflowTriggers;
  armTriggers: () => void;
  /** The window of Windows in which the user chooses the folder of a trigger (its path, or null when nothing was chosen), and the programs that have a window now. */
  chooseFolder: () => Promise<string | null>;
  programs: () => Promise<readonly string[]>;
  /** Whether this folder of a trigger cannot be watched just now (it is tried again after a while). */
  unwatched: (folder: string) => boolean;
  /** Whether Beekeeper reads these words as something of its own (a command, a stop, a request to the memory), so that they cannot be the phrase of a workflow. */
  reads: (words: string) => boolean;
  /** Told when a run that a phrase asked for was refused after its window was open, for a reason that the user did not choose. */
  notice: (reason: WorkflowRunRefusal) => void;
  /** Watches what the user does while a recording is on (LE-01, LE-02). */
  recorder: Pick<WorkflowRecorder, 'view' | 'start' | 'finish' | 'discard'>;
  /** The planner that a workflow is handed to (LE-04, LE-09): whether a model that can plan is ready, and the start of a task with these words. */
  planner: {
    available: () => boolean;
    start: (instruction: string) => StartResult;
  };
  logger: Logger;
}

/** What the phrase of a workflow came to: the name of the workflow, and why its window was not opened, or null when it was. */
export interface WorkflowAsk {
  readonly name: string;
  readonly refusal: WorkflowRunRefusal | null;
}

/** What a run needs before a window can be opened for it, or why there is none. */
type Ready =
  | { readonly ok: false; readonly reason: WorkflowRunRefusal }
  | {
      readonly ok: true;
      readonly record: StoredWorkflow;
      readonly values: ParamValues;
      readonly review: ReturnType<typeof reviewWorkflow>;
      readonly pages: readonly ConfirmPage[];
    };

const refused = (reason: WorkflowChangeRefusal): WorkflowChangeAnswer => ({ ok: false, reason });

const phraseRefused = (reason: WorkflowPhraseRefusal): WorkflowPhraseAnswer => ({
  ok: false,
  reason,
});

const scheduleRefused = (reason: WorkflowScheduleRefusal): WorkflowScheduleAnswer => ({
  ok: false,
  reason,
});

const triggerRefused = (reason: WorkflowTriggerRefusal): WorkflowTriggerAnswer => ({
  ok: false,
  reason,
});

/** A time in words: "every day at 8:00". */
const ruleWords = (id: string, rule: ScheduleRule): string =>
  describeSchedule({ ...rule, id, workflowId: id, paused: false });

const UNFINISHED_ANSWER = 'The model did not finish its answer.';

/** What the window that keeps a draft came to, for a task and for a draft alike. */
type Kept =
  | { readonly ok: true; readonly id: string; readonly kept: 'saved' | 'unchanged' }
  | {
      readonly ok: false;
      readonly reason:
        | 'busy'
        | 'declined'
        | 'changed'
        | 'private'
        | 'full'
        | 'needs-repair'
        | 'unreadable'
        | 'failed'
        | 'unknown'
        | 'unavailable';
    };

/** What a request to a model for a draft came to: its calls, or why there is no draft. */
type Asked =
  | { readonly ok: true; readonly calls: readonly RecordedCall[]; readonly over: number }
  | {
      readonly ok: false;
      readonly reason: 'model' | 'changed' | 'stopped';
      readonly message?: string;
    };

/** A draft of a workflow from words, and how many calls of the model are left out of it, or why there is none. */
type Drafted =
  | { readonly ok: true; readonly workflow: Workflow; readonly leftOut: number }
  | {
      readonly ok: false;
      readonly reason: 'no-model' | 'model' | 'changed' | 'stopped' | 'nothing' | 'unavailable';
      readonly message?: string;
    };

/** The name of a workflow that was recorded, until the user gives it another: when it began, on the clock of the PC. */
function recordedName(since: number): string {
  const when = new Date(since).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `Recorded on ${when}`;
}

const undoRefused = (reason: WorkflowUndoRefusal): WorkflowUndoAnswer => ({ ok: false, reason });

/** How many workflows' last runs are remembered: as many as the workflows that may be kept. */
const MAX_LAST_RUNS = 100;

/**
 * What the history was, as a text: its state, how many records of the file were left out, how many runs it holds and which is the newest. A run is only ever put at the head and a clear leaves none,
 * so two looks that say the same are of the same history: the page sends back what it saw, and a history that is not that one is not cleared.
 */
function stampOf(history: HistoryView): string {
  return `${history.state}|${history.dropped}|${history.runs.length}|${history.runs[0]?.id ?? ''}`;
}

/** How many of its newest runs, as it stands now, a workflow is looked at in for a step that keeps not working. */
const RECENT_RUNS = 5;

/** In how many of them a step must not have worked to be pointed out. */
const FAILING_RUNS = 2;

const notWorkingOf = ({ results }: StepReport): number =>
  results.refused + results.denied + results.failed;

/**
 * The step of a workflow that did not work in two or more of its newest runs as it stands now (LE-16), the one that did so in the most of them, or nothing. Runs of the workflow as it was before a change
 * are not counted, so that what was mended is not held against it.
 */
function failingStep(
  runs: readonly RunRecord[],
  id: string,
  digest: string,
): { step: number; notWorking: number; runs: number } | null {
  const recent = runs
    .filter((run) => run.workflowId === id && run.digest === digest)
    .slice(0, RECENT_RUNS);
  let worst: { step: number; notWorking: number; runs: number } | null = null;
  for (const report of reportOf(recent).workflows) {
    for (const [at, step] of report.steps.entries()) {
      const notWorking = notWorkingOf(step);
      if (notWorking >= FAILING_RUNS && notWorking > (worst?.notWorking ?? 0)) {
        worst = { step: at + 1, notWorking, runs: report.runs };
      }
    }
  }
  return worst;
}

/** The step that did not work most often, for each workflow that is in the list and has one (a step is `refused`, `denied` or `failed`), the one that did so in the most runs first. */
function troubleOf(report: Report, names: ReadonlyMap<string, string>): HistoryTrouble[] {
  const found: HistoryTrouble[] = [];
  for (const workflow of report.workflows) {
    const name = names.get(workflow.workflowId);
    if (name === undefined) continue;
    let worst: { step: number; notWorking: number } | null = null;
    for (const [at, step] of workflow.steps.entries()) {
      const notWorking = notWorkingOf(step);
      if (notWorking > (worst?.notWorking ?? 0)) worst = { step: at + 1, notWorking };
    }
    if (worst !== null) {
      found.push({ id: workflow.workflowId, name, ...worst, runs: workflow.runs });
    }
  }
  return found.sort((a, b) => b.notWorking - a.notWorking);
}

/** What the store says of a change that deletes, as the answer to the page: the four that made it are a yes, and the rest are said as they are (each of them is a reason that the page has words for). */
function answerOf(
  outcome:
    | DeleteOutcome['outcome']
    | ClearOutcome['outcome']
    | ClearHistoryOutcome['outcome']
    | RepairOutcome['outcome']
    | StartFreshOutcome['outcome'],
): WorkflowChangeAnswer {
  switch (outcome) {
    case 'deleted':
    case 'cleared':
    case 'repaired':
    case 'started':
      return { ok: true };
    default:
      return refused(outcome);
  }
}

export class WorkflowService {
  /** The task of the last run of each workflow that this session started, by the id of the workflow: an id and no more, in memory, for what Guardian recorded of that task to be put back. */
  private readonly lastRuns = new Map<string, string>();
  /** The putting back that is under way: a private session that begins ends the rest of it through this (a stop is ended by the register as well), and a second one is not begun beside it. */
  private undoing: AbortController | null = null;
  /** How many stops there were: a yes that was given before a stop, and was not acted on yet, is not acted on after it. */
  private stops = 0;
  /** How often the Settings window was gone: what was asked for there opens no window after it. */
  private departures = 0;
  /** How often the switch or a private session changed. */
  private modeChanges = 0;
  /** The request to a model for a draft that is under way: a stop and a change of the mode end it, and a second one is not made beside it. */
  private drafting: AbortController | null = null;

  constructor(private readonly deps: WorkflowServiceDeps) {}

  /** Whether workflows may be run or kept now: the switch is on and no private session is. */
  private allowed(): boolean {
    return this.deps.enabled() && !this.deps.isPrivate();
  }

  /** How many changes of this task (and of the bees that it handed parts to) can still be put back: those that are ready, and those whose putting back failed and may be tried again. */
  private undoable(taskId: string): number {
    return this.deps.undo
      .list()
      .filter(
        (entry) =>
          entry.taskId !== null &&
          isWithinTask(entry.taskId, taskId) &&
          (entry.state === 'ready' || entry.state === 'failed'),
      ).length;
  }

  /** Where the workflows stand and what is kept, for the page: summaries and the parameters of each, never a step; and the history of the runs, with the name that each workflow has now. */
  view(): WorkflowsView {
    const base = this.deps.store.view();
    const history = this.deps.history.view();
    const workflows: WorkflowItem[] = base.workflows.map((summary) => {
      const taskId = this.lastRuns.get(summary.id);
      const phrase = this.deps.phrases.of(summary.id);
      const rule = this.deps.schedules.of(summary.id);
      const trigger = this.deps.triggers.of(summary.id);
      const workflow = this.deps.store.get(summary.id)?.workflow;
      const failing = failingStep(history.runs, summary.id, summary.digest);
      return {
        ...summary,
        params: workflow?.params ?? [],
        undoable: taskId === undefined ? 0 : this.undoable(taskId),
        ...(phrase === null ? {} : { phrase }),
        ...(rule === null ? {} : { schedule: { rule, words: ruleWords(summary.id, rule) } }),
        ...(trigger === null
          ? {}
          : {
              trigger: {
                kind: trigger.kind,
                words: triggerWords(trigger),
                ...(trigger.kind === 'program' ? { program: trigger.program } : {}),
                ...(trigger.kind === 'folder' && this.deps.unwatched(trigger.folder)
                  ? { unwatched: true as const }
                  : {}),
              },
            }),
        ...(failing === null ? {} : { failing }),
        schedulable: workflow !== undefined && mayBeOffered(workflow),
      };
    });
    return {
      ...base,
      workflows,
      history: this.historyPage(history, base.workflows),
      confirming: this.deps.confirmer.busy,
      drafting: this.drafting !== null,
      puttingBack: this.puttingBack(),
      offersPaused: this.deps.offers.paused(),
      recording: this.deps.recorder.view(),
    };
  }

  /**
   * What the page is told of the history: the newest runs (`HISTORY_PAGE_RUNS`), each with the name that its workflow has now or none (the workflow is not in the list), and for each workflow of the
   * list the step that did not work most often. A record holds no text, so there is none here but the names of the workflows, which are the user's own and are shown as data.
   */
  private historyPage(history: HistoryView, listed: WorkflowStoreView['workflows']): HistoryPage {
    const names = new Map(listed.map((one) => [one.id, one.name]));
    const digests = new Map(listed.map((one) => [one.id, one.digest]));
    const runs = history.runs.slice(0, HISTORY_PAGE_RUNS).map((run): HistoryRunItem => ({
      id: run.id,
      name: names.get(run.workflowId) ?? null,
      startedAt: run.startedAt,
      durationMs: run.durationMs,
      ending: run.ending,
      stepsDone: run.steps.filter((step) => step.result === 'done').length,
      stepCount: run.steps.length,
    }));
    return {
      state: history.state,
      enabled: history.enabled,
      dropped: history.dropped,
      total: history.runs.length,
      runs,
      // Steps are told by their places, so only of the workflow as it is: before a change they were other steps.
      trouble: troubleOf(
        reportOf(history.runs.filter((run) => digests.get(run.workflowId) === run.digest)),
        names,
      ),
      stamp: stampOf(history),
    };
  }

  /**
   * Runs the workflow `id` for the values given, when the user confirms it in a native window. Answers at once, without a window, when it cannot be run (the switch, a private session, a task or
   * a window that is open, no such workflow, values that are not the parameters', a workflow that does not run as it stands or is too long to confirm).
   */
  async run(
    id: string,
    given: Readonly<Record<string, unknown>>,
    owner: ConfirmOwner,
  ): Promise<WorkflowRunAnswer> {
    try {
      const ready = this.ready(id, given);
      if (!ready.ok) return ready;
      const { record, values, review, pages } = ready;

      const generation = this.deps.store.generation;
      const stops = this.stops;
      const answer = await this.deps.confirmer.ask(pages, owner);
      if (answer === 'busy') return { ok: false, reason: 'busy' };
      const same = this.allowed() && this.deps.store.generation === generation;
      if (answer === 'no') return { ok: false, reason: same ? 'declined' : 'changed' };

      // From here to the start there is nothing to wait for: what was shown is compared with what is there, and the run begins in the same turn.
      const again = this.deps.store.get(id);
      if (!same || again === null || again.digest !== record.digest) {
        return { ok: false, reason: 'changed' };
      }
      // A stop that came between the yes and here stops the run that the yes asked for, and a putting back that began meanwhile goes first.
      if (this.stops !== stops) return { ok: false, reason: 'declined' };
      if (this.puttingBack()) return { ok: false, reason: 'busy' };
      return this.start(id, again, values, review);
    } catch (error) {
      this.deps.logger.error('A workflow could not be run', failureForLog(error));
      return { ok: false, reason: 'unavailable' };
    }
  }

  private ready(id: string, given: Readonly<Record<string, unknown>>): Ready {
    if (!this.deps.enabled()) return { ok: false, reason: 'off' };
    if (this.deps.isPrivate()) return { ok: false, reason: 'private' };
    // A putting back that is under way is busy too, of a run or of a single change from Settings > Guardian: it would go over what a new run changes.
    if (this.deps.confirmer.busy || this.deps.manager.current() !== null || this.puttingBack()) {
      return { ok: false, reason: 'busy' };
    }
    const record = isWorkflowId(id) ? this.deps.store.get(id) : null;
    if (record === null) return { ok: false, reason: 'missing' };
    const resolved = resolveParams(record.workflow, given);
    if (!resolved.ok) return { ok: false, reason: 'values' };
    const review = reviewWorkflow(record.workflow, resolved.values, this.deps.describe);
    const confirmation = runConfirmation(review);
    if (!confirmation.ok) return { ok: false, reason: confirmation.reason };
    return { ok: true, record, values: resolved.values, review, pages: confirmation.pages };
  }

  /**
   * What was said or typed is the phrase of a workflow (LE-06): the window of its steps is opened for it. Null when the words are no phrase, and while workflows are off.
   */
  askByPhrase(said: string): WorkflowAsk | null {
    if (!this.deps.enabled()) return null;
    const id = this.deps.phrases.find(said, (one) => this.deps.store.get(one) !== null);
    return id === null ? null : this.askToRun(id);
  }

  /**
   * Opens the window of the steps of the workflow `id` for a run that something outside the settings asked for (a phrase, an offer of its time), as Run does with no values (a parameter that has no default is
   * asked for in the settings). Null when there is no such workflow, and while workflows are off. A run that starts is told by the card of its task.
   */
  askToRun(id: string): WorkflowAsk | null {
    if (!this.deps.enabled()) return null;
    const record = isWorkflowId(id) ? this.deps.store.get(id) : null;
    if (record === null) return null;
    const { name } = record.workflow;
    const ready = this.ready(id, {});
    if (!ready.ok) return { name, refusal: ready.reason };
    void this.run(id, {}, 'assistant').then((answer) => {
      if (!answer.ok && answer.reason !== 'declined') this.deps.notice(answer.reason);
    });
    return { name, refusal: null };
  }

  /**
   * Gives the workflow `id` the time at which it is offered (LE-07), or takes its time away (`null`). Nothing is asked in a window: a time runs nothing. A time is refused for a workflow that may not be offered
   * (`mayBeOffered`), when as many are offered as may be, and in a private session, which writes nothing. It is said to be done only when it is on the disk.
   */
  async setSchedule(id: string, rule: ScheduleRule | null): Promise<WorkflowScheduleAnswer> {
    try {
      if (this.deps.isPrivate()) return scheduleRefused('private');
      const record = isWorkflowId(id) ? this.deps.store.get(id) : null;
      if (record === null) return scheduleRefused('missing');
      const kept = (one: string): boolean => this.deps.store.get(one) !== null;
      let onDisk: Promise<boolean>;
      if (rule === null) {
        onDisk = this.deps.schedules.remove(id);
      } else {
        if (!mayBeOffered(record.workflow)) return scheduleRefused('not-schedulable');
        if (!this.deps.schedules.hasRoom(id, kept)) return scheduleRefused('too-many');
        onDisk = this.deps.schedules.set(id, rule, kept);
      }
      const written = await onDisk;
      this.deps.offers.set(this.deps.schedules.all());
      this.deps.changed();
      return written ? { ok: true } : scheduleRefused('unsaved');
    } catch (error) {
      this.deps.logger.error('The time of a workflow could not be kept', failureForLog(error));
      return scheduleRefused('unavailable');
    }
  }

  /**
   * Gives the workflow `id` a trigger (LE-08), or takes its trigger away (`null`), under the rules of a time: nothing is asked in a window, for a trigger runs nothing, it only offers. It is refused for a
   * workflow that may not be offered, when as many have one as may, and in a private session. It is said to be done only when it is on the disk.
   */
  async setTrigger(id: string, trigger: Trigger | null): Promise<WorkflowTriggerAnswer> {
    try {
      const refusal = this.triggerRefusal(id, trigger !== null);
      if (refusal !== null) return triggerRefused(refusal);
      const kept = (one: string): boolean => this.deps.store.get(one) !== null;
      const written = await (trigger === null
        ? this.deps.triggers.remove(id)
        : this.deps.triggers.set(id, trigger, kept));
      this.deps.armTriggers();
      this.deps.changed();
      return written ? { ok: true } : triggerRefused('unsaved');
    } catch (error) {
      this.deps.logger.error('The trigger of a workflow could not be kept', failureForLog(error));
      return triggerRefused('unavailable');
    }
  }

  /**
   * Lets the user choose a folder in a window of Windows, and gives the workflow `id` the trigger of a new file in it. The page never names a folder. The window takes the one slot of the windows: a
   * second is answered that nothing was chosen. Windows cannot close it, so what is chosen after a stop, a private session, the switch or the end of Settings is not kept.
   */
  async chooseTriggerFolder(id: string): Promise<WorkflowTriggerAnswer> {
    try {
      // Looked at before the window is opened, so that a folder is not chosen for nothing; and again by `setTrigger`.
      const refusal = this.triggerRefusal(id, true);
      if (refusal !== null) return triggerRefused(refusal);
      const departures = this.departures;
      const stops = this.stops;
      const modes = this.modeChanges;
      // A stop, a private session or the switch ends the signal of the window, which Windows does not close for it.
      const held = await this.deps.confirmer.hold(async (signal) => {
        const folder = await this.deps.chooseFolder();
        return signal.aborted ? null : folder;
      });
      // Any of them can come between the look at the signal and here, where this goes on.
      const overtaken =
        this.departures !== departures || this.stops !== stops || this.modeChanges !== modes;
      if (!held.held || held.value === null || overtaken) return triggerRefused('declined');
      const read = triggerSchema.safeParse({ kind: 'folder', folder: held.value });
      if (!read.success) return triggerRefused('unavailable');
      return await this.setTrigger(id, read.data);
    } catch (error) {
      this.deps.logger.error('A folder could not be chosen for a workflow', failureForLog(error));
      return triggerRefused('unavailable');
    }
  }

  /** The names of the programs that have a window now, for the page to choose from. */
  async programs(): Promise<readonly string[]> {
    try {
      return (await this.deps.programs()).filter(isProgramName);
    } catch (error) {
      this.deps.logger.warn('The programs could not be listed', failureForLog(error));
      return [];
    }
  }

  private triggerRefusal(id: string, giving: boolean): WorkflowTriggerRefusal | null {
    if (this.deps.isPrivate()) return 'private';
    const record = isWorkflowId(id) ? this.deps.store.get(id) : null;
    if (record === null) return 'missing';
    if (!giving) return null;
    if (!mayBeOffered(record.workflow)) return 'not-schedulable';
    const kept = (one: string): boolean => this.deps.store.get(one) !== null;
    return this.deps.triggers.hasRoom(id, kept) ? null : 'too-many';
  }

  /**
   * Gives the workflow `id` the phrase (a custom voice command, LE-06), or takes its phrase away (`null`). A phrase is kept apart from the workflow, and nothing is asked in a window: giving one runs nothing. It is
   * refused when Beekeeper reads the words as something of its own, when another workflow has them, and in a private session, which writes nothing. It is said to be done only when it is on the disk.
   */
  async setPhrase(id: string, phrase: string | null): Promise<WorkflowPhraseAnswer> {
    try {
      if (this.deps.isPrivate()) return phraseRefused('private');
      if (!isWorkflowId(id) || this.deps.store.get(id) === null) return phraseRefused('missing');
      const kept = (one: string): boolean => this.deps.store.get(one) !== null;
      let onDisk: Promise<boolean>;
      if (phrase === null) {
        onDisk = this.deps.phrases.remove(id);
      } else {
        const words = phrase.trim();
        const wrong = phraseProblem(words);
        if (wrong !== null) return phraseRefused(wrong);
        if (this.deps.reads(words) || this.deps.reads(phraseKey(words))) {
          return phraseRefused('reserved');
        }
        const other = this.deps.phrases.find(words, (one) => one !== id && kept(one));
        if (other !== null) return phraseRefused('taken');
        onDisk = this.deps.phrases.set(id, words, kept);
      }
      const written = await onDisk;
      this.deps.changed();
      return written ? { ok: true } : phraseRefused('unsaved');
    } catch (error) {
      this.deps.logger.error('The phrase of a workflow could not be kept', failureForLog(error));
      return phraseRefused('unavailable');
    }
  }

  /**
   * The phrases, the times and the triggers of workflows that were deleted are taken away with them; says what of them is left, the phrases, which are the user's words, before the triggers, which may name a
   * folder. What cannot be taken away is left: it matches nothing and offers nothing, for the workflow is not there, and the phrases and the triggers are taken away again once their files can be written
   * (`compose`).
   */
  private async forget(
    phrases: () => Promise<boolean>,
    times: () => Promise<boolean>,
    triggers: () => Promise<boolean>,
  ): Promise<'phrase-kept' | 'trigger-kept' | null> {
    const gone = await this.attempt(phrases, 'phrase');
    await this.attempt(times, 'time');
    const unwatched = await this.attempt(triggers, 'trigger');
    this.deps.offers.set(this.deps.schedules.all());
    this.deps.armTriggers();
    if (!gone) return 'phrase-kept';
    return unwatched ? null : 'trigger-kept';
  }

  private async attempt(
    remove: () => Promise<boolean>,
    what: 'phrase' | 'time' | 'trigger',
  ): Promise<boolean> {
    try {
      return await remove();
    } catch (error) {
      this.deps.logger.warn(
        `The ${what} of a deleted workflow could not be taken away`,
        failureForLog(error),
      );
      return false;
    }
  }

  private start(
    id: string,
    record: StoredWorkflow,
    values: ParamValues,
    review: ReturnType<typeof reviewWorkflow>,
  ): WorkflowRunAnswer {
    const token = this.deps.approvals.issue({
      workflowId: id,
      workflow: record.workflow,
      digest: record.digest,
      values,
      review,
    });
    const approved = token === null ? null : this.deps.approvals.redeem(token);
    if (approved === null) return { ok: false, reason: 'changed' };
    const started = this.deps.manager.startWorkflow(approved);
    if (!started.ok) return { ok: false, reason: started.reason };
    this.remember(id, started.view.id);
    this.reveal();
    this.deps.changed();
    return { ok: true, taskId: started.view.id };
  }

  /** A bar that cannot be shown is no reason to say that a run that has begun did not. */
  private reveal(): void {
    try {
      this.deps.reveal?.();
    } catch (error) {
      this.deps.logger.warn(
        'The bar could not be shown for a workflow that runs',
        failureForLog(error),
      );
    }
  }

  /** The run that has begun is the last of its workflow: what Guardian records of its task is what a click on Undo puts back. The oldest of more than `MAX_LAST_RUNS` is forgotten. */
  private remember(workflowId: string, taskId: string): void {
    this.lastRuns.delete(workflowId);
    this.lastRuns.set(workflowId, taskId);
    for (const oldest of this.lastRuns.keys()) {
      if (this.lastRuns.size <= MAX_LAST_RUNS) break;
      this.lastRuns.delete(oldest);
    }
  }

  /**
   * Keeps the task `taskId` as a workflow, when the user confirms the draft in a native window. The task is named by the card that the button is on, and the draft is made here: what it holds is
   * never handed to a page.
   */
  async saveTask(taskId: string): Promise<WorkflowSaveTaskAnswer> {
    try {
      if (!this.deps.enabled()) return { ok: false, reason: 'off' };
      if (this.deps.isPrivate()) return { ok: false, reason: 'private' };
      if (this.deps.confirmer.busy) return { ok: false, reason: 'busy' };
      const record = this.deps.manager.recordOf(taskId);
      if (record === null) return { ok: false, reason: 'no-task' };
      const collected = collectWorkflow(record, {
        schemaOf: this.deps.schemaOf,
        describe: this.deps.describe,
      });
      if (!collected.ok) {
        return { ok: false, reason: collected.reason === 'nothing' ? 'nothing' : 'unavailable' };
      }
      const review = reviewWorkflow(collected.workflow, {}, this.deps.describe);
      // A step that did not finish is told apart from one that a workflow cannot hold: the first may be kept by a task that goes well.
      const notDone = collected.skipped.filter((one) => one.reason === 'not-done').length;
      const confirmation = saveConfirmation(review, {
        notDone,
        cannot: collected.skipped.length - notDone,
      });
      if (!confirmation.ok) return { ok: false, reason: confirmation.reason };

      return await this.askToKeep(
        collected.workflow,
        confirmation.pages,
        'assistant',
        () => this.deps.manager.recordOf(taskId) !== null,
      );
    } catch (error) {
      this.deps.logger.error('A task could not be kept as a workflow', failureForLog(error));
      return { ok: false, reason: 'unavailable' };
    }
  }

  /**
   * Drafts a workflow from what the user wrote (LE-05): one request to a model, which is given the words and the tools that a workflow may hold and nothing else, and whose calls are neither run nor trusted.
   * The collector reads them as it reads the calls of a task, and the user is shown every step in a native window, which is what keeps it. A stop ends the request, and so does a change of the mode.
   */
  async draft(description: string): Promise<WorkflowDraftAnswer> {
    try {
      if (!this.deps.enabled()) return { ok: false, reason: 'off' };
      if (this.deps.isPrivate()) return { ok: false, reason: 'private' };
      if (this.deps.confirmer.busy || this.drafting !== null) return { ok: false, reason: 'busy' };
      const drafted = await this.draftFrom(description);
      if (!drafted.ok) return drafted;
      const { workflow, leftOut } = drafted;
      const review = reviewWorkflow(workflow, {}, this.deps.describe);
      const confirmation = draftConfirmation(review, description, leftOut);
      if (!confirmation.ok) return { ok: false, reason: confirmation.reason };
      return await this.askToKeep(workflow, confirmation.pages, 'settings', () => true);
    } catch (error) {
      this.deps.logger.error('A workflow could not be drafted', failureForLog(error));
      return { ok: false, reason: 'unavailable' };
    }
  }

  /**
   * The workflow that a model drafts from words of the user, and how many of its calls are left out of it, or why there is none. It is read as a task is, with the words as what the user said, and only the
   * tools that were offered count. A stop or a change of the mode that came meanwhile makes it nothing.
   */
  private async draftFrom(description: string): Promise<Drafted> {
    const tools = this.deps.draftTools();
    if (tools.length === 0 || !this.deps.model.isAvailable(DRAFT_OPTIONS)) {
      return { ok: false, reason: 'no-model' };
    }
    const stops = this.stops;
    const asked = await this.askModel(description, tools);
    if (!asked.ok) return asked;
    // Looked at again before a window is opened, whoever told of a change of the mode, and a stop that came once the model had answered.
    if (!this.allowed()) return { ok: false, reason: 'changed' };
    if (this.stops !== stops) return { ok: false, reason: 'stopped' };
    // A workflow holds the tools that were offered and no other: a call of another one, which a model may make up, is left out.
    const offered = new Set(tools.map((tool) => tool.name));
    const calls = asked.calls.filter((call) => offered.has(call.tool));
    const collected = collectWorkflow(
      { instruction: description, memoriesGiven: false, words: [], calls },
      { schemaOf: this.deps.schemaOf, describe: this.deps.describe },
      'drafted',
    );
    if (!collected.ok) {
      return { ok: false, reason: collected.reason === 'nothing' ? 'nothing' : 'unavailable' };
    }
    const { workflow, skipped } = collected;
    const leftOut = skipped.length + asked.over + (asked.calls.length - calls.length);
    return { ok: true, workflow, leftOut };
  }

  /** The steps of the workflow `id` as the page edits them (LE-11): each as its tool says it, with its values. Nothing is changed. */
  editable(id: string): WorkflowEditableAnswer {
    try {
      if (!this.deps.enabled()) return { ok: false, reason: 'off' };
      if (this.deps.isPrivate()) return { ok: false, reason: 'private' };
      const record = isWorkflowId(id) ? this.deps.store.get(id) : null;
      if (record === null) return { ok: false, reason: 'missing' };
      const { workflow } = record;
      return {
        ok: true,
        workflow: {
          digest: record.digest,
          name: workflow.name,
          description: workflow.description,
          steps: editStepsOf(workflow, this.deps),
          canAdd: this.deps.draftTools().length > 0 && this.deps.model.isAvailable(DRAFT_OPTIONS),
        },
      };
    } catch (error) {
      this.deps.logger.error('A workflow could not be told to be edited', failureForLog(error));
      return { ok: false, reason: 'unavailable' };
    }
  }

  /**
   * Keeps an edit of a workflow (LE-11) in its place, when the user confirms every step of it in a native window: the workflow is rebuilt from the one that is kept and what the edit may change, with the
   * steps that a model drafts from the words for new ones after the others. An edit of an older list is not kept; one that changes nothing asks nothing.
   */
  async edit(edit: WorkflowEdit): Promise<WorkflowEditAnswer> {
    try {
      if (!this.deps.enabled()) return { ok: false, reason: 'off' };
      if (this.deps.isPrivate()) return { ok: false, reason: 'private' };
      if (this.deps.confirmer.busy || this.drafting !== null) return { ok: false, reason: 'busy' };
      const record = isWorkflowId(edit.id) ? this.deps.store.get(edit.id) : null;
      if (record === null) return { ok: false, reason: 'missing' };
      const words = edit.add?.trim() ?? '';
      let added: Workflow['steps'] = [];
      let leftOut = 0;
      if (words !== '') {
        const drafted = await this.draftFrom(words);
        if (!drafted.ok) return drafted;
        added = drafted.workflow.steps;
        leftOut = drafted.leftOut;
      }
      // Looked at here, after the model was waited for: an edit of a workflow that is not the one that the page saw is not kept.
      if (this.deps.store.get(edit.id)?.digest !== edit.digest) {
        return { ok: false, reason: 'changed' };
      }
      const edited = editedWorkflow(record.workflow, edit, this.deps, added);
      const read = edited === null ? null : parseWorkflow(edited);
      if (read === null || !read.ok) return { ok: false, reason: 'invalid' };
      const { workflow } = read;
      if (canonicalJson(workflow) === canonicalJson(record.workflow)) {
        return { ok: true, kept: 'unchanged' };
      }
      const resolved = resolveParams(workflow, valuesForReview(workflow.params));
      if (!resolved.ok) return { ok: false, reason: 'invalid' };
      const confirmation = editConfirmation(
        reviewWorkflow(workflow, resolved.values, this.deps.describe),
        words === '' ? null : words,
        leftOut,
        workflow.params.some((param) => param.default === undefined),
      );
      if (!confirmation.ok) return { ok: false, reason: confirmation.reason };
      return await this.askToReplace(edit, workflow, confirmation.pages);
    } catch (error) {
      this.deps.logger.error('A workflow could not be edited', failureForLog(error));
      return { ok: false, reason: 'unavailable' };
    }
  }

  private async askToReplace(
    edit: WorkflowEdit,
    workflow: Workflow,
    pages: readonly ConfirmPage[],
  ): Promise<WorkflowEditAnswer> {
    const stops = this.stops;
    const answer = await this.deps.confirmer.ask(pages, 'settings');
    if (answer === 'busy') return { ok: false, reason: 'busy' };
    const same = this.allowed() && this.deps.store.get(edit.id)?.digest === edit.digest;
    if (answer === 'no') return { ok: false, reason: same ? 'declined' : 'changed' };
    if (!same) return { ok: false, reason: 'changed' };
    if (this.stops !== stops) return { ok: false, reason: 'declined' };

    const { outcome } = await this.deps.store.replace(edit.id, workflow, edit.digest);
    if (outcome === 'failed' && this.stops !== stops) return { ok: false, reason: 'declined' };
    switch (outcome) {
      case 'saved':
        // What the workflow may be offered for can have changed with its steps.
        this.deps.offers.set(this.deps.schedules.all());
        this.deps.armTriggers();
        this.deps.changed();
        return { ok: true, kept: 'saved' };
      case 'unchanged':
        return { ok: true, kept: 'unchanged' };
      default:
        return { ok: false, reason: outcome };
    }
  }

  /** Whether a model is being asked for a draft now, which a stop ends. */
  isDrafting(): boolean {
    return this.drafting !== null;
  }

  /**
   * The Settings window is gone: the model that it asked for a draft is not waited for, and no window is opened about a draft, a recording or a folder that nobody there waits for
   * (c-win 120811 F1, c-cor 175930 F2, F3).
   */
  settingsGone(): void {
    this.departures += 1;
    this.drafting?.abort();
  }

  private async askModel(description: string, tools: readonly ToolSpec[]): Promise<Asked> {
    const controller = new AbortController();
    const stops = this.stops;
    this.drafting = controller;
    this.deps.changed();
    try {
      const answer = await draftCalls(this.deps.model, tools, description, controller.signal);
      if (!controller.signal.aborted) {
        // An answer that was cut short or held back may be missing steps: there is no draft of a part.
        if (answer.finish === 'length' || answer.finish === 'filtered') {
          return { ok: false, reason: 'model', message: UNFINISHED_ANSWER };
        }
        return { ok: true, calls: answer.calls, over: answer.over };
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        this.deps.logger.warn('A model did not draft a workflow', failureForLog(error));
        return { ok: false, reason: 'model', message: describeFailure(error) };
      }
    } finally {
      this.drafting = null;
      this.deps.changed();
    }
    // What a model answered after a stop, or after the switch or a private session changed, is not looked at.
    return { ok: false, reason: this.stops === stops ? 'changed' : 'stopped' };
  }

  /**
   * Shows the user a draft in a native window and keeps it when they say yes and what was shown is still what would be kept: the switch on, no private session, the list as it was, no stop since, and what the draft
   * was made from still there (`stillThere`).
   */
  private async askToKeep(
    workflow: Workflow,
    pages: readonly ConfirmPage[],
    owner: ConfirmOwner,
    stillThere: () => boolean,
  ): Promise<Kept> {
    const generation = this.deps.store.generation;
    const stops = this.stops;
    const answer = await this.deps.confirmer.ask(pages, owner);
    if (answer === 'busy') return { ok: false, reason: 'busy' };
    const same = this.allowed() && this.deps.store.generation === generation && stillThere();
    if (answer === 'no') return { ok: false, reason: same ? 'declined' : 'changed' };
    if (!same) return { ok: false, reason: 'changed' };
    if (this.stops !== stops) return { ok: false, reason: 'declined' };

    const outcome = await this.deps.store.save(workflow);
    // A stop while it waited for its turn or for the file kept it from being kept: that is what the stop asked for.
    if (outcome.outcome === 'failed' && this.stops !== stops) {
      return { ok: false, reason: 'declined' };
    }
    switch (outcome.outcome) {
      case 'saved':
      case 'unchanged':
        return { ok: true, id: outcome.id, kept: outcome.outcome };
      case 'private':
        return { ok: false, reason: 'private' };
      case 'full':
      case 'needs-repair':
      case 'unreadable':
      case 'failed':
      case 'unknown':
        return { ok: false, reason: outcome.outcome };
      case 'invalid':
        return { ok: false, reason: 'unavailable' };
    }
  }

  /** Deletes the workflow `id` from the list that the page saw (`revision`), when the user confirms it in a native window. */
  delete(id: string, revision: number, owner: ConfirmOwner): Promise<WorkflowChangeAnswer> {
    return this.change(
      revision,
      owner,
      (view) => {
        const found = isWorkflowId(id) ? view.workflows.find((one) => one.id === id) : undefined;
        return found === undefined
          ? 'missing'
          : destructiveConfirmation({ kind: 'delete', name: found.name });
      },
      async () => {
        const answer = answerOf((await this.deps.store.delete(id, revision)).outcome);
        if (!answer.ok) return answer;
        const left = await this.forget(
          () => this.deps.phrases.remove(id),
          () => this.deps.schedules.remove(id),
          () => this.deps.triggers.remove(id),
        );
        return left === null ? answer : refused(left);
      },
    );
  }

  /** Deletes all the workflows of the list that the page saw (`revision`), when the user confirms it in a native window. A file that has records that could not be read is kept as it is first (the store). */
  clear(revision: number, owner: ConfirmOwner): Promise<WorkflowChangeAnswer> {
    return this.change(
      revision,
      owner,
      (view) =>
        view.workflows.length === 0
          ? 'not-needed'
          : destructiveConfirmation({
              kind: 'clear',
              count: view.workflows.length,
              dropped: view.dropped,
            }),
      async () => {
        const answer = answerOf((await this.deps.store.clear(revision)).outcome);
        if (!answer.ok) return answer;
        const left = await this.forget(
          () => this.deps.phrases.clear(),
          () => this.deps.schedules.clear(),
          () => this.deps.triggers.clear(),
        );
        return left === null ? answer : refused(left);
      },
    );
  }

  /** For a file that has records that could not be read: keeps the file as it is and writes the workflows that were read, when the user confirms it in a native window. */
  repair(revision: number, owner: ConfirmOwner): Promise<WorkflowChangeAnswer> {
    return this.change(
      revision,
      owner,
      (view) => {
        if (view.state !== 'ready') return 'unreadable';
        return view.dropped === 0
          ? 'not-needed'
          : destructiveConfirmation({ kind: 'repair', dropped: view.dropped });
      },
      async () => answerOf((await this.deps.store.repair(revision)).outcome),
    );
  }

  /** For a file that is damaged: puts it aside (never deletes it) and begins the list again, when the user confirms it in a native window. */
  startFresh(revision: number, owner: ConfirmOwner): Promise<WorkflowChangeAnswer> {
    return this.change(
      revision,
      owner,
      (view) =>
        view.state === 'damaged' ? destructiveConfirmation({ kind: 'startFresh' }) : 'not-needed',
      async () => answerOf((await this.deps.store.startFresh(revision)).outcome),
    );
  }

  /**
   * Deletes the history of the runs that the page saw (`stamp`), when the user confirms it in a native window. Only the history: the workflows are not touched, and nothing is asked when there is no
   * run to delete. A private session clears nothing (the history says so as well).
   */
  clearHistory(stamp: string, owner: ConfirmOwner): Promise<WorkflowChangeAnswer> {
    return this.changeHistory(
      stamp,
      owner,
      (history) => {
        if (history.state !== 'ready') return 'unreadable';
        return history.runs.length === 0 && history.dropped === 0
          ? 'not-needed'
          : destructiveConfirmation({
              kind: 'clearHistory',
              count: history.runs.length,
              dropped: history.dropped,
            });
      },
      async () => answerOf((await this.deps.history.clear()).outcome),
    );
  }

  /** For a history whose file is damaged: puts it aside (never deletes it) and begins the history again, when the user confirms it in a native window. */
  startFreshHistory(stamp: string, owner: ConfirmOwner): Promise<WorkflowChangeAnswer> {
    return this.changeHistory(
      stamp,
      owner,
      (history) =>
        history.state === 'damaged'
          ? destructiveConfirmation({ kind: 'startFreshHistory' })
          : 'not-needed',
      async () => answerOf((await this.deps.history.startFresh()).outcome),
    );
  }

  /**
   * Puts back what the last run of the workflow `id` changed in this session (the volume, the brightness, a note, a timer), the last change first, when the user confirms it in a native window. Only what
   * Guardian recorded of the task of that run is put back, and the register checks that each thing is as the step left it, holds the undo to read-only mode, to the protected places, to the audit log and to the stop,
   * and puts a change back once; nothing is asked when there is nothing to put back, or while a task is under way (one that is, or that begins while the window is open, is `busy`: the changes of a run
   * that goes on are not all there yet). The answer is how many were put back and how many were left as they are. It is made with the switch off as well: what a run changed is the user's to put back.
   */
  async undoRun(id: string, owner: ConfirmOwner): Promise<WorkflowUndoAnswer> {
    try {
      if (this.deps.isPrivate()) return undoRefused('private');
      if (this.deps.confirmer.busy || this.deps.manager.current() !== null || this.puttingBack()) {
        return undoRefused('busy');
      }
      const record = isWorkflowId(id) ? this.deps.store.get(id) : null;
      const taskId = this.lastRuns.get(id);
      if (record === null || taskId === undefined) return undoRefused('missing');
      const count = this.undoable(taskId);
      if (count === 0) return undoRefused('not-needed');

      const generation = this.deps.store.generation;
      const stops = this.stops;
      const answer = await this.deps.confirmer.ask(
        [destructiveConfirmation({ kind: 'undoRun', name: record.workflow.name, count })],
        owner,
      );
      if (answer === 'busy') return undoRefused('busy');
      const same = !this.deps.isPrivate() && this.deps.store.generation === generation;
      if (answer === 'no') return undoRefused(same ? 'declined' : 'changed');
      if (!same) return undoRefused('changed');
      // A stop that came between the yes and here is a no: nothing is put back.
      if (this.stops !== stops) return undoRefused('declined');
      if (this.deps.manager.current() !== null || this.puttingBack()) return undoRefused('busy');

      // A stop ends the whole series in the register, which begins no change after the one that was stopped. A private session that begins does not stop the register: the signal does, and the change that
      // it ended is answered as stopped.
      const stopping = new AbortController();
      this.undoing = stopping;
      // The page is told that the question is answered and the putting back is under way.
      this.deps.changed();
      // What was asked about may be another number by now (another window's putting back, a change that was forgotten): what is left is counted against what is there as the series begins.
      const asked = this.undoable(taskId);
      let results: UndoResult[];
      try {
        results = await this.deps.undo.undoTask(taskId, { signal: stopping.signal });
      } finally {
        this.undoing = null;
        this.deps.changed();
      }
      if (results.length === 0) return undoRefused('not-needed');
      const undone = results.filter((one) => one.ok).length;
      const stopped = results.some((one) => !one.ok && one.reason === 'stopped');
      if (undone === 0 && results.every((one) => !one.ok && one.reason === 'read-only')) {
        return undoRefused('read-only');
      }
      // The series ends at the change that was stopped, so that the answers do not say what was left: it is what was asked about less what was put back.
      const left = asked - undone;
      return stopped ? { ok: true, undone, left, stopped: true } : { ok: true, undone, left };
    } catch (error) {
      this.deps.logger.error('What a run changed could not be put back', failureForLog(error));
      return undoRefused('unavailable');
    }
  }

  /**
   * What the four changes that cannot be taken back have in common. Nothing is asked, and nothing is shown, in a private session, while a window of the workflows is open, for a list that is not the one
   * that the page saw, or when `prepare` says that there is nothing to do; otherwise the window opens with the words that `prepare` made from the list as it is now, and only a yes makes the change
   * (`make`), which the store makes only if the revision is still its own when its turn comes (a list that changed while the window was open is `changed`, and nothing is deleted). A no that is not
   * the user's (a stop, a private session, the switch, another change of the list) is `changed`, and the user's own is `declined`.
   */
  private async change(
    revision: number,
    owner: ConfirmOwner,
    prepare: (view: WorkflowStoreView) => ConfirmPage | WorkflowChangeRefusal,
    make: () => Promise<WorkflowChangeAnswer>,
  ): Promise<WorkflowChangeAnswer> {
    try {
      if (this.deps.isPrivate()) return refused('private');
      if (this.deps.confirmer.busy) return refused('busy');
      const view = this.deps.store.view();
      if (view.revision !== revision) return refused('changed');
      const page = prepare(view);
      if (typeof page === 'string') return refused(page);

      const generation = this.deps.store.generation;
      const stops = this.stops;
      const answer = await this.deps.confirmer.ask([page], owner);
      if (answer === 'busy') return refused('busy');
      const same = !this.deps.isPrivate() && this.deps.store.generation === generation;
      if (answer === 'no') return refused(same ? 'declined' : 'changed');
      if (!same) return refused('changed');
      // A stop that came between the yes and here is a no: nothing is changed.
      if (this.stops !== stops) return refused('declined');
      return this.unlessStopped(await make(), stops);
    } catch (error) {
      this.deps.logger.error('A change of the workflows could not be made', failureForLog(error));
      return refused('unavailable');
    }
  }

  /** A change that a stop kept from being made, while it waited for its turn or for the file, is what the stop asked for: a no of the user. */
  private unlessStopped(answer: WorkflowChangeAnswer, stops: number): WorkflowChangeAnswer {
    return !answer.ok && answer.reason === 'failed' && this.stops !== stops
      ? refused('declined')
      : answer;
  }

  /**
   * What the two changes of the history have in common, in the steps of `change`. The history has no revision, so what the page saw is its `stamp` (`stampOf`): it is compared with the history as it is
   * now before the window opens, and again when the user has answered, and the change is made in the same turn, so that a run that was recorded while the window was open is not deleted without having
   * been shown. A run whose record is being written at the very moment of the answer is not seen by that comparison (the history queues its changes behind the write), and is deleted with the rest. The
   * window opens with the words that `prepare` made from the history as it is now.
   */
  private async changeHistory(
    stamp: string,
    owner: ConfirmOwner,
    prepare: (history: HistoryView) => ConfirmPage | WorkflowChangeRefusal,
    make: () => Promise<WorkflowChangeAnswer>,
  ): Promise<WorkflowChangeAnswer> {
    try {
      if (this.deps.isPrivate()) return refused('private');
      if (this.deps.confirmer.busy) return refused('busy');
      const history = this.deps.history.view();
      if (stampOf(history) !== stamp) return refused('changed');
      const page = prepare(history);
      if (typeof page === 'string') return refused(page);

      const generation = this.deps.store.generation;
      const stops = this.stops;
      const answer = await this.deps.confirmer.ask([page], owner);
      if (answer === 'busy') return refused('busy');
      const same =
        !this.deps.isPrivate() &&
        this.deps.store.generation === generation &&
        stampOf(this.deps.history.view()) === stamp;
      if (answer === 'no') return refused(same ? 'declined' : 'changed');
      if (!same) return refused('changed');
      if (this.stops !== stops) return refused('declined');
      return this.unlessStopped(await make(), stops);
    } catch (error) {
      this.deps.logger.error(
        'A change of the history of the runs could not be made',
        failureForLog(error),
      );
      return refused('unavailable');
    }
  }

  /**
   * The mode of the workflows changed (the switch, a private session: on or off) or a stop was made: the window that is open is closed (its answer is a no), the approvals that wait are taken back, a draft
   * that a model is being asked for is dropped, a run of a workflow that is under way is ended when workflows are not allowed any more, and the manager and the store are told. A private session that begins
   * ends what is being put back (the switch does not: what a run changed is the user's to put back whether workflows are on or not).
   */
  modeChanged(): void {
    this.modeChanges += 1;
    this.drafting?.abort();
    this.deps.confirmer.abort();
    this.deps.approvals.withdraw();
    if (this.deps.isPrivate()) this.undoing?.abort();
    if (!this.allowed()) {
      this.deps.manager.cancelWorkflow();
      this.deps.recorder.discard();
    }
    this.deps.manager.captureChanged();
    this.deps.store.modeChanged();
  }

  /**
   * Hands the workflow `id` to Beekeeper to work out (LE-04, LE-09), when the user confirms the words of the task in a native window: the planner carries it out and finds another way where something has
   * changed, under Guardian as any task.
   */
  async adapt(id: string): Promise<WorkflowAdaptAnswer> {
    try {
      if (!this.deps.enabled()) return { ok: false, reason: 'off' };
      if (this.deps.isPrivate()) return { ok: false, reason: 'private' };
      if (this.deps.confirmer.busy || this.deps.manager.current() !== null || this.puttingBack()) {
        return { ok: false, reason: 'busy' };
      }
      const record = isWorkflowId(id) ? this.deps.store.get(id) : null;
      if (record === null) return { ok: false, reason: 'missing' };
      if (!mayBeOffered(record.workflow)) return { ok: false, reason: 'not-eligible' };
      if (!this.deps.planner.available()) return { ok: false, reason: 'no-model' };
      const adapted = adaptInstruction(record.workflow, this.deps.describe);
      if (!adapted.ok) return adapted;
      const confirmation = adaptConfirmation(adapted.instruction);
      if (!confirmation.ok) return { ok: false, reason: 'too-long' };
      const generation = this.deps.store.generation;
      const stops = this.stops;
      const answer = await this.deps.confirmer.ask(confirmation.pages, 'settings');
      if (answer === 'busy') return { ok: false, reason: 'busy' };
      const same =
        this.allowed() &&
        this.deps.store.generation === generation &&
        this.deps.store.get(id)?.digest === record.digest;
      if (answer === 'no') return { ok: false, reason: same ? 'declined' : 'changed' };
      if (!same) return { ok: false, reason: 'changed' };
      if (this.stops !== stops) return { ok: false, reason: 'declined' };
      const started = this.deps.planner.start(adapted.instruction);
      if (!started.ok) {
        return { ok: false, reason: started.reason === 'busy' ? 'busy' : 'unavailable' };
      }
      this.deps.reveal?.();
      return { ok: true, taskId: started.view.id };
    } catch (error) {
      this.deps.logger.error('A workflow could not be handed over', failureForLog(error));
      return { ok: false, reason: 'unavailable' };
    }
  }

  /**
   * Begins to watch what the user does (LE-01, LE-02), once they have said yes to it in a native window: nothing is noted before that. A recording that waits is replaced.
   */
  async record(): Promise<WorkflowRecordStartAnswer> {
    try {
      if (!this.deps.enabled()) return { ok: false, reason: 'off' };
      if (this.deps.isPrivate()) return { ok: false, reason: 'private' };
      if (this.deps.confirmer.busy || this.deps.recorder.view()?.state === 'recording') {
        return { ok: false, reason: 'busy' };
      }
      const stops = this.stops;
      const answer = await this.deps.confirmer.ask([RECORDING_PERMISSION], 'settings');
      if (answer === 'busy') return { ok: false, reason: 'busy' };
      if (answer === 'no' || !this.allowed() || this.stops !== stops) {
        return { ok: false, reason: 'declined' };
      }
      if (!(await this.deps.recorder.start())) return { ok: false, reason: 'unavailable' };
      // The mode may have turned, or a stop come, while the windows were read.
      if (!this.allowed() || this.stops !== stops) {
        this.deps.recorder.discard();
        return { ok: false, reason: 'declined' };
      }
      return { ok: true };
    } catch (error) {
      this.deps.logger.error('A recording could not begin', failureForLog(error));
      return { ok: false, reason: 'unavailable' };
    }
  }

  /**
   * Ends the watching and keeps what was done as a workflow when the user confirms every step in a native window. The recording waits until it is kept or thrown away, so that it can be looked at again.
   */
  async reviewRecording(): Promise<WorkflowRecordAnswer> {
    try {
      if (!this.deps.enabled()) return { ok: false, reason: 'off' };
      if (this.deps.isPrivate()) return { ok: false, reason: 'private' };
      if (this.deps.confirmer.busy) return { ok: false, reason: 'busy' };
      const stops = this.stops;
      const departures = this.departures;
      const recorded = await this.deps.recorder.finish();
      if (recorded === null) return { ok: false, reason: 'not-recording' };
      // A stop, or the end of Settings, while the last looks were made: no window is opened about it, and it waits to be reviewed.
      if (this.stops !== stops || this.departures !== departures) {
        return { ok: false, reason: 'declined' };
      }
      const { since, calls, unresolved } = recorded;
      const collected = collectWorkflow(
        { instruction: recordedName(since), memoriesGiven: false, words: [], calls },
        { schemaOf: this.deps.schemaOf, describe: this.deps.describe },
        'recorded',
      );
      if (!collected.ok) {
        // A program that no app could be found for now may be found later: the recording waits.
        if (collected.reason === 'nothing' && unresolved > 0) {
          return { ok: false, reason: 'unresolved' };
        }
        // Nothing in it can be a step, however often it is looked at: it is not kept to be reviewed again.
        if (collected.reason === 'nothing' && this.deps.recorder.view()?.since === since) {
          this.deps.recorder.discard();
        }
        return { ok: false, reason: collected.reason === 'nothing' ? 'nothing' : 'unavailable' };
      }
      // Nothing of it was chosen by a model: the user did it.
      const workflow: Workflow = {
        ...collected.workflow,
        steps: collected.workflow.steps.map((step) => ({ ...step, derived: [] })),
      };
      const review = reviewWorkflow(workflow, {}, this.deps.describe);
      const confirmation = recordConfirmation(review, collected.skipped.length, unresolved);
      if (!confirmation.ok) return { ok: false, reason: confirmation.reason };
      const still = (): boolean => this.deps.recorder.view()?.since === since;
      const kept = await this.askToKeep(workflow, confirmation.pages, 'settings', still);
      if (kept.ok && still()) this.deps.recorder.discard();
      return kept;
    } catch (error) {
      this.deps.logger.error('A recording could not be kept', failureForLog(error));
      return { ok: false, reason: 'unavailable' };
    }
  }

  /** Throws away what is watched or waits. */
  discardRecording(): void {
    this.deps.recorder.discard();
  }

  /** Whether what was changed is being put back now, of a run or of a single change (the register says), which a stop ends. */
  puttingBack(): boolean {
    return this.undoing !== null || this.deps.undo.list().some((one) => one.state === 'undoing');
  }

  /**
   * A stop: the window is closed, what waits for a click is taken back, a request for a draft ends, and what is being put back ends (the register ends the whole series for a stop, and the signal that it was
   * given is aborted as well). The run that is under way is stopped by the stop itself. How many things of the workflows were ended (a window, a draft), for the report of the stop.
   */
  stopped(): number {
    this.stops += 1;
    this.deps.store.stopped();
    this.deps.history.stopped();
    this.undoing?.abort();
    const drafting = this.drafting;
    drafting?.abort();
    const closed = this.deps.confirmer.abort();
    this.deps.approvals.withdraw();
    return (closed ? 1 : 0) + (drafting === null ? 0 : 1);
  }
}

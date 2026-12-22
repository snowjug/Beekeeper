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
 *
 * Every answer is of a closed list (`workflowPage.ts`) and none of them repeats a word that a workflow, a page or a failure wrote. A failure is logged by its kind and answers `unavailable`.
 */
import { failureForLog } from '@shared/failure';
import { resolveParams, type ParamValues, type Workflow } from '@shared/hive/workflow';
import {
  HISTORY_PAGE_RUNS,
  type HistoryPage,
  type HistoryRunItem,
  type HistoryTrouble,
  type WorkflowChangeAnswer,
  type WorkflowChangeRefusal,
  type WorkflowItem,
  type WorkflowRunAnswer,
  type WorkflowSaveTaskAnswer,
  type WorkflowsView,
} from '@shared/hive/workflowPage';
import type { ClearHistoryOutcome, HistoryView } from '@shared/hive/workflowHistory';
import { reportOf, type Report } from '@shared/hive/workflowReport';
import { reviewWorkflow, type DescribeStep } from '@shared/hive/workflowReview';
import {
  isWorkflowId,
  type ClearOutcome,
  type DeleteOutcome,
  type RepairOutcome,
  type SaveOutcome,
  type StartFreshOutcome,
  type WorkflowStoreView,
} from '@shared/hive/workflowStore';
import type { TaskView } from '@shared/hive/task';
import type { Logger } from '@shared/logger';
import type { z } from 'zod';
import type { TaskRecord } from '../hive/workflows/collect';
import { collectWorkflow } from '../hive/workflows/collect';
import type { ApprovedRun, ReviewedRun } from '../hive/workflows/approvals';
import type { WorkflowStartResult } from '../hive/queen/manager';
import {
  destructiveConfirmation,
  runConfirmation,
  saveConfirmation,
  type ConfirmPage,
} from './confirmation';
import type { ConfirmOwner, Confirmer } from './confirmer';
import type { StoredWorkflow } from './ports';

export interface WorkflowServiceDeps {
  store: {
    view(): WorkflowStoreView;
    get(id: string): StoredWorkflow | null;
    readonly generation: number;
    save(workflow: Workflow): Promise<SaveOutcome>;
    delete(id: string, revision: number): Promise<DeleteOutcome>;
    clear(revision: number): Promise<ClearOutcome>;
    repair(revision: number): Promise<RepairOutcome>;
    startFresh(revision: number): Promise<StartFreshOutcome>;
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
  };
  manager: {
    startWorkflow(approved: ApprovedRun): WorkflowStartResult;
    recordOf(taskId: string): TaskRecord | null;
    cancelWorkflow(): boolean;
    captureChanged(): void;
    current(): TaskView | null;
  };
  /** What a step would do, as the tool's own plan says it (`toolboxDescriber`). */
  describe: DescribeStep;
  /** The schema of the arguments of a tool, for the draft of a task (`collectWorkflow`). */
  schemaOf: (tool: string) => z.ZodType | undefined;
  confirmer: Confirmer;
  /** The switch of the settings. */
  enabled: () => boolean;
  /** A private session is on. */
  isPrivate: () => boolean;
  logger: Logger;
}

const refused = (reason: WorkflowChangeRefusal): WorkflowChangeAnswer => ({ ok: false, reason });

/**
 * What the history was, as a text: its state, how many records of the file were left out, how many runs it holds and which is the newest. A run is only ever put at the head and a clear leaves none,
 * so two looks that say the same are of the same history: the page sends back what it saw, and a history that is not that one is not cleared.
 */
function stampOf(history: HistoryView): string {
  return `${history.state}|${history.dropped}|${history.runs.length}|${history.runs[0]?.id ?? ''}`;
}

/** The step that did not work most often, for each workflow that is in the list and has one (a step is `refused`, `denied` or `failed`), the one that did so in the most runs first. */
function troubleOf(report: Report, names: ReadonlyMap<string, string>): HistoryTrouble[] {
  const found: HistoryTrouble[] = [];
  for (const workflow of report.workflows) {
    const name = names.get(workflow.workflowId);
    if (name === undefined) continue;
    let worst: { step: number; notWorking: number } | null = null;
    for (const [at, step] of workflow.steps.entries()) {
      const notWorking = step.results.refused + step.results.denied + step.results.failed;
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
  constructor(private readonly deps: WorkflowServiceDeps) {}

  /** Whether workflows may be run or kept now: the switch is on and no private session is. */
  private allowed(): boolean {
    return this.deps.enabled() && !this.deps.isPrivate();
  }

  /** Where the workflows stand and what is kept, for the page: summaries and the parameters of each, never a step; and the history of the runs, with the name that each workflow has now. */
  view(): WorkflowsView {
    const base = this.deps.store.view();
    const workflows: WorkflowItem[] = base.workflows.map((summary) => ({
      ...summary,
      params: this.deps.store.get(summary.id)?.workflow.params ?? [],
    }));
    const names = new Map(base.workflows.map((one) => [one.id, one.name]));
    return {
      ...base,
      workflows,
      history: this.historyPage(names),
      confirming: this.deps.confirmer.busy,
    };
  }

  /**
   * What the page is told of the history: the newest runs (`HISTORY_PAGE_RUNS`), each with the name that its workflow has now or none (the workflow is not in the list), and for each workflow of the
   * list the step that did not work most often. A record holds no text, so there is none here but the names of the workflows, which are the user's own and are shown as data.
   */
  private historyPage(names: ReadonlyMap<string, string>): HistoryPage {
    const history = this.deps.history.view();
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
      trouble: troubleOf(reportOf(history.runs), names),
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
      if (!this.deps.enabled()) return { ok: false, reason: 'off' };
      if (this.deps.isPrivate()) return { ok: false, reason: 'private' };
      if (this.deps.confirmer.busy || this.deps.manager.current() !== null) {
        return { ok: false, reason: 'busy' };
      }
      const record = isWorkflowId(id) ? this.deps.store.get(id) : null;
      if (record === null) return { ok: false, reason: 'missing' };
      const resolved = resolveParams(record.workflow, given);
      if (!resolved.ok) return { ok: false, reason: 'values' };
      const review = reviewWorkflow(record.workflow, resolved.values, this.deps.describe);
      const confirmation = runConfirmation(review);
      if (!confirmation.ok) return { ok: false, reason: confirmation.reason };

      const generation = this.deps.store.generation;
      const answer = await this.deps.confirmer.ask(confirmation.pages, owner);
      if (answer === 'busy') return { ok: false, reason: 'busy' };
      const same = this.allowed() && this.deps.store.generation === generation;
      if (answer === 'no') return { ok: false, reason: same ? 'declined' : 'changed' };

      // From here to the start there is nothing to wait for: what was shown is compared with what is there, and the run begins in the same turn.
      const again = this.deps.store.get(id);
      if (!same || again === null || again.digest !== record.digest) {
        return { ok: false, reason: 'changed' };
      }
      return this.start(id, again, resolved.values, review);
    } catch (error) {
      this.deps.logger.error('A workflow could not be run', failureForLog(error));
      return { ok: false, reason: 'unavailable' };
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
    return started.ok
      ? { ok: true, taskId: started.view.id }
      : { ok: false, reason: started.reason };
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

      const generation = this.deps.store.generation;
      const answer = await this.deps.confirmer.ask(confirmation.pages, 'assistant');
      if (answer === 'busy') return { ok: false, reason: 'busy' };
      const same =
        this.allowed() &&
        this.deps.store.generation === generation &&
        this.deps.manager.recordOf(taskId) !== null;
      if (answer === 'no') return { ok: false, reason: same ? 'declined' : 'changed' };
      if (!same) return { ok: false, reason: 'changed' };

      const outcome = await this.deps.store.save(collected.workflow);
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
    } catch (error) {
      this.deps.logger.error('A task could not be kept as a workflow', failureForLog(error));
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
      async () => answerOf((await this.deps.store.delete(id, revision)).outcome),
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
          : destructiveConfirmation({ kind: 'clear', count: view.workflows.length }),
      async () => answerOf((await this.deps.store.clear(revision)).outcome),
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
        return history.runs.length === 0
          ? 'not-needed'
          : destructiveConfirmation({ kind: 'clearHistory', count: history.runs.length });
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
      const answer = await this.deps.confirmer.ask([page], owner);
      if (answer === 'busy') return refused('busy');
      const same = !this.deps.isPrivate() && this.deps.store.generation === generation;
      if (answer === 'no') return refused(same ? 'declined' : 'changed');
      if (!same) return refused('changed');
      return await make();
    } catch (error) {
      this.deps.logger.error('A change of the workflows could not be made', failureForLog(error));
      return refused('unavailable');
    }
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
      const answer = await this.deps.confirmer.ask([page], owner);
      if (answer === 'busy') return refused('busy');
      const same =
        !this.deps.isPrivate() &&
        this.deps.store.generation === generation &&
        stampOf(this.deps.history.view()) === stamp;
      if (answer === 'no') return refused(same ? 'declined' : 'changed');
      if (!same) return refused('changed');
      return await make();
    } catch (error) {
      this.deps.logger.error(
        'A change of the history of the runs could not be made',
        failureForLog(error),
      );
      return refused('unavailable');
    }
  }

  /**
   * The mode of the workflows changed (the switch, a private session: on or off) or a stop was made: the window that is open is closed (its answer is a no), the approvals that wait are taken back, a
   * run of a workflow that is under way is ended when workflows are not allowed any more, and the manager and the store are told.
   */
  modeChanged(): void {
    this.deps.confirmer.abort();
    this.deps.approvals.withdraw();
    if (!this.allowed()) this.deps.manager.cancelWorkflow();
    this.deps.manager.captureChanged();
    this.deps.store.modeChanged();
  }

  /**
   * A stop: the window is closed and what waits for a click is taken back. The run that is under way is stopped by the stop itself. How many windows were closed (none or one), for the report of the stop.
   */
  stopped(): number {
    const closed = this.deps.confirmer.abort();
    this.deps.approvals.withdraw();
    return closed ? 1 : 0;
  }
}

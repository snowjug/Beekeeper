/**
 * The workflows that the user keeps, as the review, the run and the page of the settings use them: one list, in a file (`WorkflowFile`). Every change is made whole, under one lock,
 * from the reading of the list to the putting of the new file in place, so that a workflow that was deleted is never brought back by a change that was made from the list as it
 * was, and it is answered only after the file was replaced: "deleted" is never said of a workflow that is still in the file. A look writes nothing.
 *
 * What a change comes to is one of a closed list (`SaveOutcome`, `DeleteOutcome`, `ClearOutcome`, `StartFreshOutcome`), never an exception: a failure to write, and a write whose
 * outcome is not known, are told to whoever asked, and the list is as it was. A private session writes nothing and deletes nothing, and is asked again right before the file is put
 * in place. A file that is locked, damaged or not readable is never written over.
 *
 * The page is told summaries (no word of a step). `get` gives the frozen record that the review and the run use, and is for no one else.
 */
import { parseWorkflow, workflowDigest, type Sha256, type Workflow } from '@shared/hive/workflow';
import {
  isWorkflowId,
  WORKFLOW_STORE_LIMITS,
  type ClearOutcome,
  type DeleteOutcome,
  type SaveOutcome,
  type StartFreshOutcome,
  type WorkflowStoreView,
  type WorkflowSummary,
} from '@shared/hive/workflowStore';
import { storedFileSize } from './file';
import {
  WorkflowWriteError,
  type StoredWorkflow,
  type WorkflowFileApi,
  type WorkflowLoad,
} from './ports';

export interface WorkflowStoreDeps {
  file: WorkflowFileApi;
  sha256: Sha256;
  /** A new id for a workflow: random, of letters, digits, `-` and `_`, 8 to 40 of them. */
  newId: () => string;
  now: () => number;
  /** The switch of the settings. */
  enabled: () => boolean;
  /** A private session is on. */
  isPrivate: () => boolean;
  /**
   * Called when the list changed: a workflow was kept or deleted, the list was cleared, a damaged file was started again, or a change may or may not have been made. The page of the
   * settings is told with it. What it does, or throws, is of no concern to the change, which is made and answered all the same.
   */
  changed?: () => void;
}

/** How many times a new id is asked for when it is one that cannot be used (one that is not an id, or one that a workflow has or had): an id that is random is never that, so this is for a fault. */
const ID_ATTEMPTS = 3;

/** What writing the list comes to, before it is said as the answer to the change. */
type Written = 'written' | 'private' | 'failed' | 'unknown';

function summaryOf(record: StoredWorkflow): WorkflowSummary {
  const { workflow } = record;
  return {
    id: record.id,
    name: workflow.name,
    description: workflow.description,
    digest: record.digest,
    source: workflow.source,
    stepCount: workflow.steps.length,
    paramCount: workflow.params.length,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export class WorkflowStore {
  /** What the file held when it was read, or what was put in it: null before it is read, and when a write left it in doubt. */
  private current: WorkflowLoad | null = null;
  /** The end of the changes that are queued: the next one begins when it is over, whatever came of it. */
  private queue: Promise<unknown> = Promise.resolve();
  private changes = 0;
  /** How many times the list was asked to be cleared: a change that was asked before it, and has not been made, is not made after it. */
  private cleared = 0;
  /** The ids that a workflow has had in this run and no longer has: none of them is given again. */
  private readonly used = new Set<string>();
  private seen: { enabled: boolean; isPrivate: boolean } | null = null;

  constructor(private readonly deps: WorkflowStoreDeps) {}

  /**
   * Goes up when a workflow is deleted, the list is cleared or started again, and when the switch or the private session changes: what was begun under an older number (a review that
   * was shown, a run that was confirmed) is not good any more. Keeping a workflow does not change what an older number was about.
   */
  get generation(): number {
    this.noteMode();
    return this.changes;
  }

  /** Where the store stands and what it holds, as the page shows it. It writes nothing. */
  view(): WorkflowStoreView {
    this.noteMode();
    const load = this.known();
    return {
      state: load.state === 'absent' ? 'ready' : load.state,
      enabled: this.deps.enabled(),
      private: this.deps.isPrivate(),
      dropped: load.state === 'ready' ? load.dropped : 0,
      workflows: load.state === 'ready' ? load.records.map(summaryOf) : [],
    };
  }

  /** The summaries of what is kept: the id, the name, what it is for, the digest, the source, how many steps and parameters, and the dates. Never a step, an argument or a literal. */
  list(): readonly WorkflowSummary[] {
    this.noteMode();
    return this.records().map(summaryOf);
  }

  /** The frozen record of a workflow, for the review and the run: what they show and run is this one copy, and is not read again by its id. Null when there is none. */
  get(id: string): StoredWorkflow | null {
    this.noteMode();
    return this.records().find((one) => one.id === id) ?? null;
  }

  /**
   * Keeps a workflow. It is read again as every workflow is (`parseWorkflow`), at the moment that it is asked for: what is kept is a copy that nothing else holds, and it is frozen.
   * The same workflow (the same digest) that is kept is `unchanged`, whatever its source, and nothing is written.
   */
  save(workflow: Workflow): Promise<SaveOutcome> {
    let kept: { workflow: Workflow; digest: string };
    try {
      const read = parseWorkflow(workflow);
      if (!read.ok) return Promise.resolve<SaveOutcome>({ outcome: 'invalid' });
      kept = { workflow: read.workflow, digest: workflowDigest(read.workflow, this.deps.sha256) };
    } catch {
      return Promise.resolve<SaveOutcome>({ outcome: 'failed' });
    }
    const asked = this.cleared;
    return this.locked<SaveOutcome>(() => this.saved(kept.workflow, kept.digest, asked), {
      outcome: 'failed',
    });
  }

  delete(id: string): Promise<DeleteOutcome> {
    const asked = this.cleared;
    return this.locked<DeleteOutcome>(
      async () => {
        if (this.deps.isPrivate()) return { outcome: 'private' };
        if (this.cleared !== asked) return { outcome: 'failed' };
        const open = this.readable();
        if (open === null) return { outcome: 'unreadable' };
        if (!open.records.some((one) => one.id === id)) return { outcome: 'missing' };
        // Whatever was made from this workflow and is still under way is no longer good, so that is said before the file is changed.
        this.changes += 1;
        this.used.add(id);
        const written = await this.write(
          open.records.filter((one) => one.id !== id),
          asked,
        );
        return { outcome: written === 'written' ? 'deleted' : written };
      },
      { outcome: 'failed' },
    );
  }

  /**
   * Deletes all of them in one write. It counts from the moment that it is asked, and not from its turn: every change that was asked before it and has not been made is not made
   * (it says `failed`), for it would put a list in place that holds what was cleared, for the time of a write, and for good when the clear then fails.
   */
  clear(): Promise<ClearOutcome> {
    this.cleared += 1;
    return this.locked<ClearOutcome>(
      async () => {
        if (this.deps.isPrivate()) return { outcome: 'private' };
        const open = this.readable();
        if (open === null) return { outcome: 'unreadable' };
        this.changes += 1;
        // A list with nothing in it, and a file with no record that was left out, have nothing to delete, and no file is made for that.
        if (open.records.length === 0 && open.dropped === 0) return { outcome: 'cleared' };
        for (const one of open.records) this.used.add(one.id);
        const written = await this.write([], null);
        return { outcome: written === 'written' ? 'cleared' : written };
      },
      { outcome: 'failed' },
    );
  }

  /** For a file that is damaged: it is put aside (never deleted) and the store begins again. Only a damaged file is: one that is locked or not readable may be fine at the next look. */
  startFresh(): Promise<StartFreshOutcome> {
    return this.locked<StartFreshOutcome>(
      () => {
        if (this.deps.isPrivate()) return { outcome: 'private' };
        if (this.known().state !== 'damaged') return { outcome: 'not-needed' };
        try {
          this.deps.file.startFresh();
        } catch {
          return { outcome: 'failed' };
        }
        this.changes += 1;
        this.current = { state: 'absent' };
        this.notice();
        return { outcome: 'started' };
      },
      { outcome: 'failed' },
    );
  }

  /**
   * The switch or the private session changed, which whoever changes it says. The mode is looked at only when the list is used, and a change that is undone before it is looked at
   * again (a private session that began and ended, the switch turned off and on) leaves it as it was seen: what was begun before it is stale all the same. Every change that is told
   * of counts once.
   */
  modeChanged(): void {
    this.changes += 1;
    this.seen = { enabled: this.deps.enabled(), isPrivate: this.deps.isPrivate() };
  }

  /** What a save does when its turn comes. */
  private async saved(workflow: Workflow, digest: string, asked: number): Promise<SaveOutcome> {
    if (this.deps.isPrivate()) return { outcome: 'private' };
    if (this.cleared !== asked) return { outcome: 'failed' };
    const open = this.readable();
    if (open === null) return { outcome: 'unreadable' };
    const same = open.records.find((one) => one.digest === digest);
    if (same !== undefined) return { outcome: 'unchanged', id: same.id, digest };
    if (open.records.length >= WORKFLOW_STORE_LIMITS.workflows) return { outcome: 'full' };
    const id = this.freshId(open.records);
    if (id === null) return { outcome: 'failed' };
    const at = this.deps.now();
    const record: StoredWorkflow = Object.freeze({
      id,
      workflow,
      digest,
      createdAt: at,
      updatedAt: at,
    });
    const next = [...open.records, record];
    if (storedFileSize(next) > WORKFLOW_STORE_LIMITS.fileBytes) return { outcome: 'full' };
    this.used.add(id);
    const written = await this.write(next, asked);
    return written === 'written' ? { outcome: 'saved', id, digest } : { outcome: written };
  }

  /** The id for a new workflow: one that is an id, that no workflow has, and that none had in this run. Null when three that were asked for were not. */
  private freshId(items: readonly StoredWorkflow[]): string | null {
    for (let attempt = 0; attempt < ID_ATTEMPTS; attempt += 1) {
      const id = this.deps.newId();
      if (isWorkflowId(id) && !this.used.has(id) && !items.some((one) => one.id === id)) return id;
    }
    return null;
  }

  /** Runs `operation` when the ones before it are over: one at a time, each from the list as the one before it left it. A change that throws is `fallback`, and the ones after it go on. */
  private locked<Outcome>(
    operation: () => Outcome | Promise<Outcome>,
    fallback: Outcome,
  ): Promise<Outcome> {
    const run = this.queue.then(async (): Promise<Outcome> => {
      try {
        this.noteMode();
        return await operation();
      } catch {
        return fallback;
      }
    });
    this.queue = run;
    return run;
  }

  /**
   * What the file holds. It is read the first time, and again when it could not be read (locked or not readable: it may be free by then). A list that is already held is not read
   * again, and a leftover that could not be removed is tried again at this look all the same.
   */
  private known(): WorkflowLoad {
    const current = this.current;
    if (current === null || current.state === 'unavailable' || current.state === 'locked') {
      const load = this.deps.file.load();
      this.current = load;
      return load;
    }
    this.deps.file.retryCleanup?.();
    return current;
  }

  private records(): readonly StoredWorkflow[] {
    const load = this.known();
    return load.state === 'ready' ? load.records : [];
  }

  /** The workflows to make a change from, with how many records of the file were left out, or null when the file cannot be changed: it is locked, damaged or not readable. */
  private readable(): { records: readonly StoredWorkflow[]; dropped: number } | null {
    const load = this.known();
    if (load.state === 'ready') return { records: load.records, dropped: load.dropped };
    return load.state === 'absent' ? { records: [], dropped: 0 } : null;
  }

  /**
   * Puts the list in place of the file, and says what that came to. A private session keeps nothing and deletes nothing, and a clear takes what was asked before it (`asked`): both
   * are asked again right before the file is put in place, for a write that waits for a program that has the old file open can take more than a second. What the file then holds is
   * what is kept, and nothing that was left out of it.
   */
  private async write(items: readonly StoredWorkflow[], asked: number | null): Promise<Written> {
    try {
      await this.deps.file.commit(
        items,
        () => !this.deps.isPrivate() && (asked === null || this.cleared === asked),
      );
    } catch (error) {
      if (error instanceof WorkflowWriteError && error.kind === 'unknown-outcome') {
        // The file may or may not have been replaced: it is read again the next time, and what it holds is what is.
        this.current = null;
        this.notice();
        return 'unknown';
      }
      // Nothing was put in place: the list is as it was, and nobody is told that it changed.
      if (error instanceof WorkflowWriteError && error.kind === 'refused') {
        return this.deps.isPrivate() ? 'private' : 'failed';
      }
      return 'failed';
    }
    this.current = { state: 'ready', records: [...items], dropped: 0 };
    this.notice();
    return 'written';
  }

  /** Says that the list changed. What the one who is told does with it is its own concern. */
  private notice(): void {
    try {
      this.deps.changed?.();
    } catch {
      // A page that cannot be told is not a reason for a change that was made not to be answered.
    }
  }

  /** What the store was last used under is noted, and a change of it (the switch, a private session) makes what was begun before it stale. */
  private noteMode(): void {
    const enabled = this.deps.enabled();
    const isPrivate = this.deps.isPrivate();
    const before = this.seen;
    this.seen = { enabled, isPrivate };
    if (before !== null && (before.enabled !== enabled || before.isPrivate !== isPrivate)) {
      this.changes += 1;
    }
  }
}

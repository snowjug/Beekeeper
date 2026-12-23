/**
 * The workflows that the user keeps, as the review, the run and the page of the settings use them: one list, in a file (`WorkflowFile`). Every change is made whole, under one lock,
 * from the reading of the list to the putting of the new file in place, so that a workflow that was deleted is never brought back by a change that was made from the list as it
 * was, and it is answered only after the file was replaced: "deleted" is never said of a workflow that is still in the file. A look writes nothing.
 *
 * What a change comes to is one of a closed list (`SaveOutcome`, `DeleteOutcome`, `ClearOutcome`, `StartFreshOutcome`, `RepairOutcome`), never an exception: a failure to write, and a write whose
 * outcome is not known, are told to whoever asked, and the list is as it was. A private session writes nothing and deletes nothing, and is asked again right before the file is put
 * in place; a change that waited while the mode changed (a private session that began, or began and ended, the switch turned off, or off and on) is not made at all, and says `failed`
 * (`private` while the session is on). A file that is locked, damaged or not readable is never written over.
 *
 * A change that deletes (a delete, a clear, a repair, a start fresh) is bound to what the user saw: it is asked with the `revision` of the view that they acted on, and when its turn comes, after
 * the changes that were asked before it, it is `changed`, and does nothing, if that is not the revision of the store. A start fresh is bound to the exact damaged file too (its fingerprint). A file that
 * has records that could not be read is `needs-repair` for a save and a delete, and is written only by a repair, which keeps the file as it is first; a clear keeps it too.
 *
 * The page is told summaries (no word of a step). `get` gives the frozen record that the review and the run use, and is for no one else.
 */
import { parseWorkflow, workflowDigest, type Sha256, type Workflow } from '@shared/hive/workflow';
import {
  isWorkflowId,
  WORKFLOW_STORE_LIMITS,
  type ClearOutcome,
  type DeleteOutcome,
  type RepairOutcome,
  type ReplaceOutcome,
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

/**
 * What a change reads at the moment that it is asked, and is looked at again when its turn comes and right before the file is put in place: how many clears had been asked (a clear that comes after it
 * keeps it from being made; null for a clear, which counts what was asked before it and not itself), how many changes of the mode had been seen, and how many stops there had been. A change that finds
 * any other than it read is not made.
 */
interface Ticket {
  clears: number | null;
  mode: number;
  halts: number;
}

/**
 * What a load is, as a text: two loads that say the same thing have the same one, whichever objects they are. A list is its ids and digests, in their order, and how many records were left out (the
 * times of a record are not what the page sees of a change of the list); a damaged file is the fingerprint of its bytes; any other state is its name.
 */
export function loadSignature(load: WorkflowLoad): string {
  switch (load.state) {
    case 'ready':
      return `ready|${load.dropped}|${load.records.map((one) => `${one.id}:${one.digest}`).join(',')}`;
    case 'damaged':
      return `damaged|${load.fingerprint}`;
    default:
      return load.state;
  }
}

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
  /** What the file held when it was read, or what was put in it: null before it is read, and when a write left it in doubt, and when a start fresh found that the file is not the one that was held. */
  private current: WorkflowLoad | null = null;
  /** What `current` is, as `loadSignature` says: a look that finds another one makes the revision go up. Null before the first look, and when a write left the file in doubt (the revision went up then). */
  private signature: string | null = null;
  private revised = 0;
  /** The end of the changes that are queued: the next one begins when it is over, whatever came of it. */
  private queue: Promise<unknown> = Promise.resolve();
  private changes = 0;
  /** How many times the list was asked to be cleared: a change that was asked before it, and has not been made, is not made after it. */
  private cleared = 0;
  /** How many changes of the mode (the switch, a private session) were told of or seen: a change that was asked under another count is not made. */
  private modeEpoch = 0;
  /** How many stops there were: a change that was asked before one, and has not been made, is not made. */
  private halts = 0;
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

  /**
   * Goes up at every change of what the file holds or may hold (a save that wrote, a delete, a clear, a repair, a start fresh, a write whose outcome is not known) and whenever a look finds the file in
   * another state than the one that was held: the list is another, or the file is damaged, locked, unavailable or not there. It never goes down, and a look that finds the same does not change it.
   * What a delete, a clear, a repair and a start fresh are asked with is the revision of the view that the user acted on. It reads nothing: what a look would find is the view's to say.
   */
  get revision(): number {
    return this.revised;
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
      revision: this.revised,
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
   * The same workflow (the same digest) that is kept is `unchanged`, whatever its source, and nothing is written. A file that has records that were left out is `needs-repair`: a write would
   * leave them out. A save adds and never deletes what the user saw, so it takes no revision.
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
    const ticket = this.asking();
    return this.locked<SaveOutcome>(() => this.saved(kept.workflow, kept.digest, ticket), {
      outcome: 'failed',
    });
  }

  /**
   * Puts a workflow, read again as every one is, in the place of the workflow `id`, when the one that is kept is still the one that was edited (`digest`; an edit, LE-11). The record keeps its id and the time
   * that it was made at. What was made from the old one and is still under way is no longer good, so that is said before the file is changed, as for a delete.
   */
  replace(id: string, workflow: Workflow, digest: string): Promise<ReplaceOutcome> {
    let kept: { workflow: Workflow; digest: string };
    try {
      const read = parseWorkflow(workflow);
      if (!read.ok) return Promise.resolve<ReplaceOutcome>({ outcome: 'invalid' });
      kept = { workflow: read.workflow, digest: workflowDigest(read.workflow, this.deps.sha256) };
    } catch {
      return Promise.resolve<ReplaceOutcome>({ outcome: 'failed' });
    }
    const ticket = this.asking();
    return this.locked<ReplaceOutcome>(
      async () => {
        if (this.deps.isPrivate()) return { outcome: 'private' };
        if (this.stale(ticket)) return { outcome: 'failed' };
        const open = this.readable();
        if (open === null) return { outcome: 'unreadable' };
        if (open.dropped > 0) return { outcome: 'needs-repair' };
        const old = open.records.find((one) => one.id === id);
        if (old === undefined) return { outcome: 'missing' };
        if (old.digest !== digest) return { outcome: 'changed' };
        if (old.digest === kept.digest) return { outcome: 'unchanged' };
        const record: StoredWorkflow = Object.freeze({
          id,
          workflow: kept.workflow,
          digest: kept.digest,
          createdAt: old.createdAt,
          updatedAt: this.deps.now(),
        });
        const next = open.records.map((one) => (one.id === id ? record : one));
        if (storedFileSize(next) > WORKFLOW_STORE_LIMITS.fileBytes) return { outcome: 'full' };
        this.changes += 1;
        const written = await this.write(next, ticket);
        return { outcome: written === 'written' ? 'saved' : written };
      },
      { outcome: 'failed' },
    );
  }

  /** Deletes one workflow, when `revision` is the revision of the view that the user acted on: it is `changed`, and nothing is deleted, when it is not by the time that its turn comes. */
  delete(id: string, revision: number): Promise<DeleteOutcome> {
    const ticket = this.asking();
    return this.locked<DeleteOutcome>(
      async () => {
        if (this.deps.isPrivate()) return { outcome: 'private' };
        if (this.stale(ticket)) return { outcome: 'failed' };
        const open = this.readable();
        if (this.revised !== revision) return { outcome: 'changed' };
        if (open === null) return { outcome: 'unreadable' };
        if (open.dropped > 0) return { outcome: 'needs-repair' };
        if (!open.records.some((one) => one.id === id)) return { outcome: 'missing' };
        // Whatever was made from this workflow and is still under way is no longer good, so that is said before the file is changed.
        this.changes += 1;
        this.used.add(id);
        const written = await this.write(
          open.records.filter((one) => one.id !== id),
          ticket,
        );
        return { outcome: written === 'written' ? 'deleted' : written };
      },
      { outcome: 'failed' },
    );
  }

  /**
   * Deletes all of them in one write, when `revision` is the one of the view that the user acted on. It counts from the moment that it is asked, and not from its turn: every change that was asked
   * before it and has not been made is not made (it says `failed`), for it would put a list in place that holds what was cleared, for the time of a write, and for good when the clear then fails; that
   * is so for a clear that turns out to be `changed` too. When records of the file were left out, they are the user's own data: the file is kept as it is first, and when that cannot be done nothing is
   * deleted.
   */
  clear(revision: number): Promise<ClearOutcome> {
    this.cleared += 1;
    const ticket = this.asking(false);
    return this.locked<ClearOutcome>(
      async () => {
        if (this.deps.isPrivate()) return { outcome: 'private' };
        if (this.stale(ticket)) return { outcome: 'failed' };
        const open = this.readable();
        if (this.revised !== revision) return { outcome: 'changed' };
        if (open === null) return { outcome: 'unreadable' };
        this.changes += 1;
        // A list with nothing in it, and a file with no record that was left out, have nothing to delete, and no file is made for that.
        if (open.records.length === 0 && open.dropped === 0) return { outcome: 'cleared' };
        if (open.dropped > 0) await this.deps.file.backup();
        for (const one of open.records) this.used.add(one.id);
        const written = await this.write([], ticket);
        return { outcome: written === 'written' ? 'cleared' : written };
      },
      { outcome: 'failed' },
    );
  }

  /**
   * For a file that is damaged: it is put aside (never deleted) and the store begins again, when `revision` is the one of the view that the user acted on and the file is still the damaged file that
   * was seen. Only a damaged file is put aside: one that is locked or not readable may be fine at the next look. A file that is another one by now is not put aside, and what the store holds of it is
   * read again at the next look. As the other changes, it is not made when the mode changed since it was asked.
   */
  startFresh(revision: number): Promise<StartFreshOutcome> {
    const ticket = this.asking();
    return this.locked<StartFreshOutcome>(
      () => {
        if (this.deps.isPrivate()) return { outcome: 'private' };
        if (this.stale(ticket)) return { outcome: 'failed' };
        const load = this.known();
        if (this.revised !== revision) return { outcome: 'changed' };
        if (load.state !== 'damaged') return { outcome: 'not-needed' };
        try {
          this.deps.file.startFresh(load.fingerprint);
        } catch (error) {
          if (!(error instanceof WorkflowWriteError) || error.kind !== 'refused') {
            return { outcome: 'failed' };
          }
          this.current = null;
          return { outcome: 'changed' };
        }
        this.changes += 1;
        // What has the name of the file now is looked at, and not taken for nothing: a file can have come in the place of the damaged one right after that was moved, and a list that did not
        // hold it would be written over it at the next change.
        this.hold(this.deps.file.load());
        this.notice();
        return { outcome: 'started' };
      },
      { outcome: 'failed' },
    );
  }

  /**
   * For a file that has records that could not be read, when `revision` is the one of the view that the user acted on: the file is kept as it is, and then the workflows that were read are written, and
   * nothing else. When the file cannot be kept nothing is written, and the file and the list are as they were.
   */
  repair(revision: number): Promise<RepairOutcome> {
    const ticket = this.asking();
    return this.locked<RepairOutcome>(
      async () => {
        if (this.deps.isPrivate()) return { outcome: 'private' };
        if (this.stale(ticket)) return { outcome: 'failed' };
        const open = this.readable();
        if (this.revised !== revision) return { outcome: 'changed' };
        if (open === null) return { outcome: 'unreadable' };
        if (open.dropped === 0) return { outcome: 'not-needed' };
        await this.deps.file.backup();
        const written = await this.write(open.records, ticket);
        return { outcome: written === 'written' ? 'repaired' : written };
      },
      { outcome: 'failed' },
    );
  }

  /**
   * A stop (Esc, "stop"): what was asked before it and is not made yet is not made, a change that waits for a file that another program has open among them.
   */
  stopped(): void {
    this.halts += 1;
  }

  /**
   * The switch or the private session changed, which whoever changes it says. The mode is looked at only when the list is used, and a change that is undone before it is looked at
   * again (a private session that began and ended, the switch turned off and on) leaves it as it was seen: what was begun before it is stale all the same, and so is a change that was asked before it
   * and has not been made. Every change that is told of counts once.
   */
  modeChanged(): void {
    this.changes += 1;
    this.modeEpoch += 1;
    this.seen = { enabled: this.deps.enabled(), isPrivate: this.deps.isPrivate() };
  }

  /** What a save does when its turn comes. */
  private async saved(workflow: Workflow, digest: string, ticket: Ticket): Promise<SaveOutcome> {
    if (this.deps.isPrivate()) return { outcome: 'private' };
    if (this.stale(ticket)) return { outcome: 'failed' };
    const open = this.readable();
    if (open === null) return { outcome: 'unreadable' };
    if (open.dropped > 0) return { outcome: 'needs-repair' };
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
    const written = await this.write(next, ticket);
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
      this.hold(load);
      return load;
    }
    this.deps.file.retryCleanup?.();
    return current;
  }

  /**
   * The store holds this now. The revision goes up when it is not what was held: a look that finds the same does not change it, and neither does the first look, which has nothing to differ from.
   * A write that puts a list in place is held too, and the list that it leaves is never the one that was there: that is how the revision goes up for it.
   */
  private hold(load: WorkflowLoad): void {
    const signature = loadSignature(load);
    if (this.signature !== null && this.signature !== signature) this.revised += 1;
    this.current = load;
    this.signature = signature;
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
   * What a change reads when it is asked, after the mode was looked at, so that a change of it that nobody had told of is not counted against a change that was asked after it. A clear is not
   * made to wait for the clears that come after it, and counts them: `counts` is false for it.
   */
  private asking(counts = true): Ticket {
    this.noteMode();
    return { clears: counts ? this.cleared : null, mode: this.modeEpoch, halts: this.halts };
  }

  /** Whether what was asked is not to be made any more: a clear was asked after it, the mode changed after it was asked, or a stop came after it. */
  private stale(ticket: Ticket): boolean {
    return (
      this.modeEpoch !== ticket.mode ||
      this.halts !== ticket.halts ||
      (ticket.clears !== null && this.cleared !== ticket.clears)
    );
  }

  /**
   * Puts the list in place of the file, and says what that came to. The file is asked right before it is put in place (`mayReplace`), for a write that waits behind another, or for a program that has
   * the old file open, can take more than a second: nothing is put in place when the change is stale (a clear or a stop came after it was asked, or the mode changed, which a private session that
   * began, and one that began and ended, is). The mode is looked at for that, so that a change of it that no one told of is seen too. What the file then holds is what is kept, and nothing that
   * was left out of it.
   */
  private async write(items: readonly StoredWorkflow[], ticket: Ticket): Promise<Written> {
    try {
      await this.deps.file.commit(items, () => {
        this.noteMode();
        return !this.stale(ticket);
      });
    } catch (error) {
      if (error instanceof WorkflowWriteError && error.kind === 'unknown-outcome') {
        // The file may or may not have been replaced: it is read again the next time, and what it holds is what is. The revision goes up now, and that read is not compared with what was held.
        this.current = null;
        this.signature = null;
        this.revised += 1;
        this.notice();
        return 'unknown';
      }
      // Nothing was put in place: the list is as it was, and nobody is told that it changed.
      if (error instanceof WorkflowWriteError && error.kind === 'refused') {
        return this.deps.isPrivate() ? 'private' : 'failed';
      }
      return 'failed';
    }
    this.hold({ state: 'ready', records: [...items], dropped: 0 });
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

  /** What the store was last used under is noted, and a change of it (the switch, a private session) makes what was begun before it stale, and what was asked before it not be made. */
  private noteMode(): void {
    const enabled = this.deps.enabled();
    const isPrivate = this.deps.isPrivate();
    const before = this.seen;
    this.seen = { enabled, isPrivate };
    if (before !== null && (before.enabled !== enabled || before.isPrivate !== isPrivate)) {
      this.changes += 1;
      this.modeEpoch += 1;
    }
  }
}

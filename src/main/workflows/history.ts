/**
 * The history of the runs of workflows (LE-14): one list, newest first, in a file (`HistoryFile`), of the most recent 200 runs. A run is put at the head when it is over, and the oldest goes when there
 * are more than 200. What a record holds is no text of its own (see `workflowHistory.ts`): the id of the workflow, its digest, when the run began, how long it took, how it ended and how each of its steps
 * went, as words of closed lists and numbers, so that the history is never a second copy of what the workflows hold.
 *
 * A run is kept only if the history was on and no private session was on when it began, and it is asked again when it is over: `begin()` is called when the run starts, and gives a ticket (or none, and then
 * nothing is kept of that run), and `finish()` is called when it is over. A private session that began after the ticket was made makes the run `private` even if the session is over by then, a clear
 * asked after it voids it, and the switch turned off after it does too. The history is told of a change of the switch or of the private session by `modeChanged()`, for a session that begins and ends
 * between two looks cannot be seen: what is seen at a look is counted too. A ticket is good for one record.
 *
 * Every change is made whole, under one lock, from the reading of the list to the putting of the new file in place, and answered only after the file was replaced. What it comes to is one of a closed list
 * (`RecordOutcome`, `ClearHistoryOutcome`, `StartFreshOutcome`), never an exception: a failure to write, and a write whose outcome is not known, are told to whoever asked, and the list is as it was.
 * A private session writes nothing and clears nothing, and is asked again right before the file is put in place, as is a ticket. A file that is locked, damaged or not readable is never written over.
 *
 * The history holds no name of a workflow: the page joins it to the stored workflows by the id.
 */
import {
  parseRunInput,
  isRunId,
  WORKFLOW_HISTORY_LIMITS,
  type ClearHistoryOutcome,
  type HistoryView,
  type RecordOutcome,
  type RunInput,
  type RunRecord,
} from '@shared/hive/workflowHistory';
import { reportOf, type Report } from '@shared/hive/workflowReport';
import type { StartFreshOutcome } from '@shared/hive/workflowStore';
import type { HistoryFileApi, HistoryLoad } from './historyFile';
import { WorkflowWriteError } from './ports';

export interface WorkflowHistoryDeps {
  file: HistoryFileApi;
  /** A new id for a run: random, of letters, digits, `-` and `_`, 8 to 40 of them. */
  newId: () => string;
  /** The history switch of the settings. */
  enabled: () => boolean;
  /** A private session is on. */
  isPrivate: () => boolean;
  /**
   * Called when the list changed: a run was recorded, the history was cleared, a damaged file was started again, or a change may or may not have been made. The page of the settings is told with it.
   * What it does, or throws, is of no concern to the change, which is made and answered all the same.
   */
  changed?: () => void;
}

/** What `begin` gives for a run whose record may be kept, to be handed back to `finish`. It is a token and no more: what it stands for is held by the history that made it. */
export interface RunTicket {
  readonly kind: 'run-ticket';
}

/** What the history held of the mode when a ticket was made. */
interface Begun {
  readonly privateEpoch: number;
  readonly switchEpoch: number;
  readonly otherEpoch: number;
  readonly cleared: number;
}

/** How many times a new id is asked for when it is one that cannot be used (one that is not an id, or one that a run has): an id that is random is never that, so this is for a fault. */
const ID_ATTEMPTS = 3;

/** What putting a list in place comes to: it was, it was refused right before (the ticket was no longer good, or a private session began), it failed, or it is not known. */
type Written = 'written' | 'refused' | 'failed' | 'unknown';

export class WorkflowHistory {
  /** What the file held when it was read, or what was put in it: null before it is read, and when a write left it in doubt. */
  private current: HistoryLoad | null = null;
  /** The end of the changes that are queued: the next one begins when it is over, whatever came of it. */
  private queue: Promise<unknown> = Promise.resolve();
  /** How many times the history was asked to be cleared: a run whose ticket was made before is not kept after it. */
  private cleared = 0;
  /** How many times a private session was seen to begin or to end. */
  private privateEpoch = 0;
  /** How many times the switch was seen to be turned on or off. */
  private switchEpoch = 0;
  /** How many times `modeChanged` was told of a change that had not been seen: it cannot be said which it was. */
  private otherEpoch = 0;
  /** How many stops there were: a clear or a start again that was asked before one, and has not been made, is not made. */
  private halts = 0;
  private seen: { enabled: boolean; isPrivate: boolean } | null = null;
  private readonly tickets = new WeakMap<RunTicket, Begun>();

  constructor(private readonly deps: WorkflowHistoryDeps) {}

  /**
   * Called when a run begins. Null when the history is off or a private session is on: nothing is kept of that run, and nothing of it is written. Otherwise a ticket, which `finish` takes when the run is
   * over. It reads no file and writes none, and does not throw.
   */
  begin(): RunTicket | null {
    try {
      this.noteMode();
      if (!this.deps.enabled() || this.deps.isPrivate()) return null;
      const ticket: RunTicket = Object.freeze({ kind: 'run-ticket' });
      this.tickets.set(ticket, {
        privateEpoch: this.privateEpoch,
        switchEpoch: this.switchEpoch,
        otherEpoch: this.otherEpoch,
        cleared: this.cleared,
      });
      return ticket;
    } catch {
      return null;
    }
  }

  /**
   * Called when a run is over, with the ticket that `begin` gave (null when it gave none). It does not throw. A run is read again as every record is (`parseRunInput`), at the moment that it is handed
   * in, and what is kept is that copy: a run that is not made of the closed words, ids and whole numbers is `invalid`, and nothing of it is written. Otherwise it is put at the head of the list, the list
   * is cut to the newest 200, and the file is replaced, and `recorded` is said only after that.
   */
  finish(ticket: RunTicket | null, run: RunInput): Promise<RecordOutcome> {
    const begun = ticket === null ? undefined : this.tickets.get(ticket);
    if (ticket === null || begun === undefined) return Promise.resolve({ outcome: 'skipped' });
    this.tickets.delete(ticket);
    const read = parseRunInput(run);
    if (!read.ok) return Promise.resolve({ outcome: 'invalid' });
    return this.locked<RecordOutcome>(() => this.recorded(begun, read.run), { outcome: 'failed' });
  }

  /** Where the history stands and what it holds, as the page shows it. It writes nothing. */
  view(): HistoryView {
    this.noteMode();
    const load = this.known();
    return {
      state: load.state === 'absent' ? 'ready' : load.state,
      enabled: this.deps.enabled(),
      private: this.deps.isPrivate(),
      dropped: load.state === 'ready' ? load.dropped : 0,
      runs: load.state === 'ready' ? [...load.runs] : [],
    };
  }

  /** The report of the runs that are kept (see `reportOf`): counts and times by workflow and step, and nothing else. It writes nothing. */
  report(): Report {
    this.noteMode();
    return reportOf(this.runs());
  }

  /**
   * Clears the history in one write. It counts from the moment that it is asked, and not from its turn: every run whose ticket was made before it, and that has not been recorded yet, is not recorded
   * (it says `cleared`), for it would put a list in place that holds what was cleared. A private session clears nothing.
   */
  clear(): Promise<ClearHistoryOutcome> {
    this.cleared += 1;
    const halts = this.halts;
    return this.locked<ClearHistoryOutcome>(
      async () => {
        if (this.deps.isPrivate()) return { outcome: 'private' };
        if (this.halts !== halts) return { outcome: 'failed' };
        const open = this.readable();
        if (open === null) return { outcome: 'unreadable' };
        // A list with nothing in it, and a file with no record that was left out, have nothing to clear, and no file is made for that.
        if (open.runs.length === 0 && open.dropped === 0) return { outcome: 'cleared' };
        const written = await this.write([], () => !this.deps.isPrivate() && this.halts === halts);
        if (written === 'written') return { outcome: 'cleared' };
        if (written === 'refused') return { outcome: this.deps.isPrivate() ? 'private' : 'failed' };
        return { outcome: written };
      },
      { outcome: 'failed' },
    );
  }

  /** A stop (Esc, "stop"): a clear or a start again that was asked before it and is not made yet is not made. A run that is being recorded is recorded all the same. */
  stopped(): void {
    this.halts += 1;
  }

  /**
   * For a file that is damaged: it is put aside (never deleted) and the history begins again. Only a damaged file is: one that is locked or not readable may be fine at the next look. And only the file
   * that was seen: one that came in its place keeps its name, the page is told to look again, and what it holds is read at that look.
   */
  startFresh(): Promise<StartFreshOutcome> {
    const halts = this.halts;
    return this.locked<StartFreshOutcome>(
      () => {
        if (this.deps.isPrivate()) return { outcome: 'private' };
        if (this.halts !== halts) return { outcome: 'failed' };
        const load = this.known();
        if (load.state !== 'damaged') return { outcome: 'not-needed' };
        let outcome: 'started' | 'changed' = 'started';
        try {
          this.deps.file.startFresh(load.fingerprint);
        } catch (error) {
          if (!(error instanceof WorkflowWriteError) || error.kind !== 'refused') {
            return { outcome: 'failed' };
          }
          outcome = 'changed';
        }
        this.current = null;
        this.notice();
        return { outcome };
      },
      { outcome: 'failed' },
    );
  }

  /**
   * The switch or the private session changed, which whoever changes it says, at each change and at no other time. The mode is looked at only when the history is used, and a change that is undone
   * before it is looked at again (a private session that began and ended) leaves it as it was seen: a run that began before it is not kept all the same. A change that is told of and that nothing
   * shows for is counted as one of the private session, for it may have been: the runs that are under way are not kept either.
   */
  modeChanged(): void {
    const counted = this.privateEpoch + this.switchEpoch;
    this.noteMode();
    if (this.privateEpoch + this.switchEpoch === counted) this.otherEpoch += 1;
  }

  /** What a record does when its turn comes. */
  private async recorded(begun: Begun, run: RunInput): Promise<RecordOutcome> {
    const stale = this.staleness(begun);
    if (stale !== null) return { outcome: stale };
    const open = this.readable();
    if (open === null) return { outcome: 'unreadable' };
    const id = this.freshId(open.runs);
    if (id === null) return { outcome: 'failed' };
    const record: RunRecord = Object.freeze({ id, ...run });
    const next = [record, ...open.runs].slice(0, WORKFLOW_HISTORY_LIMITS.runs);
    const written = await this.write(next, () => this.staleness(begun) === null);
    if (written === 'written') return { outcome: 'recorded' };
    if (written === 'refused') return { outcome: this.staleness(begun) ?? 'failed' };
    return { outcome: written };
  }

  /**
   * Why the run of this ticket is not to be kept, or null: a private session is on or began after the ticket was made (it may be over), the switch is off or was turned off after it, or the history was
   * cleared after it. The first of these is the one that is said. What is on now is asked, and what was seen and told of since the ticket was made is counted: this does not look at the mode
   * itself, for what a look sees is counted at the looks, and what is on now is asked here.
   */
  private staleness(begun: Begun): 'private' | 'off' | 'cleared' | null {
    if (this.deps.isPrivate() || this.privateEpoch !== begun.privateEpoch) return 'private';
    if (!this.deps.enabled() || this.switchEpoch !== begun.switchEpoch) return 'off';
    // A change that was told of and not seen cannot be said to be the switch, and may have been a private session.
    if (this.otherEpoch !== begun.otherEpoch) return 'private';
    return this.cleared === begun.cleared ? null : 'cleared';
  }

  /** The id for a new run: one that is an id and that no run in the list has. Null when three that were asked for were not. */
  private freshId(items: readonly RunRecord[]): string | null {
    for (let attempt = 0; attempt < ID_ATTEMPTS; attempt += 1) {
      const id = this.deps.newId();
      if (isRunId(id) && !items.some((one) => one.id === id)) return id;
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
        return await operation();
      } catch {
        return fallback;
      }
    });
    this.queue = run;
    return run;
  }

  /**
   * What the file holds. It is read the first time, and again when it could not be read (locked or not readable: it may be free by then). A list that is already held is not read again, and a
   * leftover that could not be removed is tried again at this look all the same.
   */
  private known(): HistoryLoad {
    const current = this.current;
    if (current === null || current.state === 'unavailable' || current.state === 'locked') {
      const load = this.deps.file.load();
      this.current = load;
      return load;
    }
    this.deps.file.retryCleanup?.();
    return current;
  }

  private runs(): readonly RunRecord[] {
    const load = this.known();
    return load.state === 'ready' ? load.runs : [];
  }

  /** The runs to make a change from, with how many records of the file were left out, or null when the file cannot be changed: it is locked, damaged or not readable. */
  private readable(): { runs: readonly RunRecord[]; dropped: number } | null {
    const load = this.known();
    if (load.state === 'ready') return { runs: load.runs, dropped: load.dropped };
    return load.state === 'absent' ? { runs: [], dropped: 0 } : null;
  }

  /**
   * Puts the list in place of the file, and says what that came to. `mayReplace` is asked right before the file is put in place, for a write that waits for a program that has the old file open
   * can take more than a second. What the file then holds is what is kept, and nothing that was left out of it.
   */
  private async write(items: readonly RunRecord[], mayReplace: () => boolean): Promise<Written> {
    try {
      await this.deps.file.commit(items, mayReplace);
    } catch (error) {
      if (error instanceof WorkflowWriteError && error.kind === 'unknown-outcome') {
        // The file may or may not have been replaced: it is read again the next time, and what it holds is what is.
        this.current = null;
        this.notice();
        return 'unknown';
      }
      // Nothing was put in place: the list is as it was, and nobody is told that it changed.
      return error instanceof WorkflowWriteError && error.kind === 'refused' ? 'refused' : 'failed';
    }
    this.current = { state: 'ready', runs: items, dropped: 0 };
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

  /** What the history was last used under is noted, and a change of it is counted: a run that began before it is stale. */
  private noteMode(): void {
    const enabled = this.deps.enabled();
    const isPrivate = this.deps.isPrivate();
    const before = this.seen;
    this.seen = { enabled, isPrivate };
    if (before === null) return;
    if (before.isPrivate !== isPrivate) this.privateEpoch += 1;
    if (before.enabled !== enabled) this.switchEpoch += 1;
  }
}

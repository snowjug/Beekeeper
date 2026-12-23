/**
 * The store of a sealed document (`SealedFile`): the one list of what is kept of a kind, read when it is first used and changed one change at a time, each from the document
 * as the change before it left it, so that a record is never made from a document that a forget has emptied since. A change is made whole, from the reading to the putting of
 * the new file in place, and is answered only after that.
 *
 * Two kinds of change are told apart. A `record` is the program's own bookkeeping (a count, an outcome): it is refused while the switch of the settings is off and while a private
 * session is on, and the one who changes is asked again right before the file is put in place (a private session may begin while a write waits for a program that has the old file
 * open). An `edit` is the user's own (a forget, a changed preference, the page of the settings): it is refused in a private session, as everything of the memory is, and not when the
 * switch is off, as the page may still list and forget what the program no longer uses. A request of the user belongs to the moment that it is asked for: one that is made in a private session is
 * refused as it is made, and one that is made outside it is refused as `stale` if a private session began or ended before it was put in place.
 *
 * What was begun before something that must void it is not made after it. The `epoch` goes up when the switch or the private session changes (told by `modeChanged`, and seen at
 * every look) and when an erase is ASKED FOR (not when it gets its turn): whoever begins something that will be recorded (a task is admitted, a port is called) takes the epoch,
 * and the record is refused as `stale` when the epoch is another at its turn and again right before the file is put in place, the key included. A private session that began and
 * ended while the thing was under way is not seen by what the thing was told at its end: the epoch is what says that it was.
 */
import type { MemoryState } from '@shared/memory/types';
import { MemoryWriteError } from '../../../memory/ports';
import { SealedRejected, type SealedFileApi, type SealedLoad } from './file';

/** Why a change was not made. The `reason` of a change that refuses itself is its own (`full`, `invalid`): they are the words of the store as well. */
export type SealedRefusal =
  | 'off'
  | 'private'
  | 'locked'
  | 'damaged'
  | 'unavailable'
  | 'invalid'
  | 'full'
  | 'not-found'
  /** What was begun before the switch or the private session changed, or before an erase was asked for, is not recorded. */
  | 'stale'
  | 'write-failed'
  | 'unknown-outcome';

export type SealedResult<R> =
  { ok: true; result: R; leftover?: true } | { ok: false; reason: SealedRefusal };

/** What a change comes to: a new document to keep, nothing to change (no write, no notice), or a refusal of its own. */
export type Outcome<T, R> =
  | { kind: 'write'; next: T; result: R }
  | { kind: 'same'; result: R }
  | { kind: 'refuse'; reason: SealedRefusal };

/** A change of the document: a pure function of the document as it is when the turn of the change comes. */
export type Change<T, R> = (current: T) => Outcome<T, R>;

/**
 * Why the last change that was made could not be kept, though nothing forbade it: the disk refused (it is full, another program holds the file), the document could not be sealed, or it is not
 * known whether the file was replaced. It is the one thing that the program's own bookkeeping cannot say to anybody else (it runs unasked), so it is held until a change is kept again.
 */
export type SealedProblem = 'write-failed' | 'unknown-outcome';

/** What the page of the settings is shown of a document. `value` is the empty document unless the document is `ready`. */
export interface SealedView<T> {
  state: MemoryState;
  /** The switch of the settings: off, nothing is recorded. */
  enabled: boolean;
  /** A private session is on: nothing is written, and nothing is forgotten either. */
  private: boolean;
  value: T;
  /** The last change could not be kept: null until one could not, and again when one is kept. */
  problem: SealedProblem | null;
}

export interface SealedStoreDeps<T> {
  file: SealedFileApi<T>;
  /** The document with nothing in it: what a file that is not there stands for, and what forgetting puts in its place. */
  empty: () => T;
  /** The switch of the settings. */
  enabled: () => boolean;
  /** A private session is on. */
  isPrivate: () => boolean;
  /**
   * Called when the document changed: something was kept or forgotten, it was started again, or a change may or may not have been made. What it does, or throws, is of no concern to
   * the change, which is made and answered all the same.
   */
  changed?: () => void;
  /**
   * Called each time that a change could not be kept for a reason that is none of the switch, the private session or an older ticket (the disk, the sealing): for the log, which says nothing of
   * what the change was. What it does, or throws, is of no concern to the change.
   */
  failed?: (problem: SealedProblem) => void;
}

const refused = (reason: SealedRefusal): { ok: false; reason: SealedRefusal } => ({
  ok: false,
  reason,
});

export class SealedStore<T> {
  /** What the file held when it was read, or what was put in it: null before it is read, and when a write left it in doubt. */
  private current: SealedLoad<T> | null = null;
  /** The end of the operations that are queued: the next one begins when it is over, whatever came of it. */
  private queue: Promise<unknown> = Promise.resolve();
  private invalidations = 0;
  /** Goes up at every start and end of a private session that the store sees or is told of: what the user asked for under one number was not asked for under the other. */
  private sessions = 0;
  /** How many changes were asked for and are not over. */
  private pending = 0;
  /** How many of them take something out. */
  private takingOut = 0;
  private seen: { enabled: boolean; isPrivate: boolean } | null = null;
  private problem: SealedProblem | null = null;

  constructor(private readonly deps: SealedStoreDeps<T>) {}

  /**
   * Goes up at every change of the switch or of the private session that the store sees or is told of, and at every erase (a forget of all, a purge, a start afresh) the moment that
   * it is asked for: what was begun under an older number is not recorded. An ordinary change of the document does not move it.
   */
  get epoch(): number {
    this.noteMode();
    return this.invalidations;
  }

  /** Whether a change that was asked for is not over yet. */
  get busy(): boolean {
    return this.pending > 0;
  }

  /** Resolves when every change that was asked for before this call is over, whatever came of each: for the end of the program, which waits for it for a moment. */
  idle(): Promise<void> {
    return this.queue.then(
      () => undefined,
      () => undefined,
    );
  }

  view(): SealedView<T> {
    this.noteMode();
    const load = this.known();
    return {
      state: load.state,
      enabled: this.deps.enabled(),
      private: this.deps.isPrivate(),
      value: load.state === 'ready' ? load.value : this.deps.empty(),
      problem: this.problem,
    };
  }

  mode(): { enabled: boolean; private: boolean } {
    this.noteMode();
    return { enabled: this.deps.enabled(), private: this.deps.isPrivate() };
  }

  /** Whether an older copy of the file could not be removed at the last try: it holds an older document, sealed with the key that is still in place. */
  leftover(): boolean {
    return this.deps.file.leftover?.() === true;
  }

  /**
   * The switch or the private session changed, which whoever changes it says. The mode is looked at only when the document is used, and a change that is undone before it is looked
   * at again (a private session that began and ended) leaves it as it was seen: what was begun before it is stale all the same. Every change that is told of counts once.
   */
  modeChanged(): void {
    this.invalidations += 1;
    const isPrivate = this.deps.isPrivate();
    // A change that is told of counts for the private session unless what was seen last says that the session is as it was (a change of the switch alone).
    if (this.seen === null || this.seen.isPrivate !== isPrivate) this.sessions += 1;
    this.seen = { enabled: this.deps.enabled(), isPrivate };
  }

  /**
   * The program's own bookkeeping: refused while the switch is off and while a private session is on, at the turn of the change and again right before the file is put in place.
   * With a `ticket` (the `epoch` that the one who begins the thing took) it is also refused as `stale` when the epoch is another then. With `also`, a word of the one who records that is
   * asked at the same two moments (a switch of its own that the store knows nothing of): when it says no, the record is refused as `stale`.
   */
  record<R>(change: Change<T, R>, ticket?: number, also?: () => boolean): Promise<SealedResult<R>> {
    const fresh = (): boolean =>
      (ticket === undefined || this.epoch === ticket) && (also === undefined || also());
    return this.locked(async () => {
      if (!fresh()) return refused('stale');
      if (!this.deps.enabled()) return refused('off');
      if (this.deps.isPrivate()) return refused('private');
      return this.apply(change, () => fresh() && this.deps.enabled() && !this.deps.isPrivate());
    });
  }

  /**
   * The user's own change: refused in a private session, and not when the switch is off. It belongs to the moment that it is asked for: a request made in a private session is refused as it is made
   * (its turn may come after the session has ended), and one that is made outside it is refused as `stale` when a private session began, or ended, before it was put in place. The switch of the
   * settings is no matter for it, as the page may still change what is no longer used.
   */
  edit<R>(change: Change<T, R>): Promise<SealedResult<R>> {
    if (this.deps.isPrivate()) return Promise.resolve(refused('private'));
    const asked = this.sessionsSeen();
    // The look at the sessions notes the mode as it is now: a session that is on, or was, since the request was made is a change of the count.
    const same = (): boolean => this.sessionsSeen() === asked;
    return this.locked(async () => {
      if (this.deps.isPrivate()) return refused('private');
      if (!same()) return refused('stale');
      return this.apply(change, same, () => (this.deps.isPrivate() ? 'private' : 'stale'));
    });
  }

  /**
   * The user's own change that takes something out of the document (a forget of a part of it, or of one thing in it, or a "no" to what was to be done by itself): made as `edit`
   * is and, as forgetting all is, from the moment that it is asked for and not from its turn. What was begun before it (a task that has not ended, an app that is being
   * started) is not recorded after it, and so cannot bring back what was forgotten, and what is kept is not acted on while it is under way (`forgetting`).
   */
  forgetSome<R>(change: Change<T, R>): Promise<SealedResult<R>> {
    this.invalidations += 1;
    return this.taking(this.edit(change));
  }

  /** Forgets all of it in one write: the document with nothing in it takes the place of the file. A document that was never written has nothing to forget, and no file is made for it. */
  forgetAll(): Promise<SealedResult<void>> {
    // From now on, and not from the turn of the change: what was begun before is not recorded after it.
    this.invalidations += 1;
    // Asked in a private session, it is refused as it is asked for, as an edit is.
    if (this.deps.isPrivate()) return Promise.resolve(refused('private'));
    return this.taking(
      this.locked(async () => {
        if (this.deps.isPrivate()) return refused('private');
        return this.erase(() => !this.deps.isPrivate());
      }),
    );
  }

  /** Whether something is being taken out: the file may still hold it, and it is not to be done by itself meanwhile. */
  get forgetting(): boolean {
    return this.takingOut > 0;
  }

  private taking<R>(change: Promise<R>): Promise<R> {
    this.takingOut += 1;
    return change.finally(() => {
      this.takingOut -= 1;
    });
  }

  /**
   * The program's own erase, for what must not outlast what it was kept for (a private session begins, or ends): the same write as forgetting all, and made in a private session and
   * while the switch is off, for taking something out is never what a private session keeps from happening.
   */
  purge(): Promise<SealedResult<void>> {
    this.invalidations += 1;
    return this.locked(async () => this.erase(() => true));
  }

  /**
   * The program's own removal of what is over its time: made in a private session and while the switch is off, as a purge is. `trim` only takes things out of the document, and gives
   * null when there is nothing to take out; what was begun before is not made stale by it.
   */
  trim(trim: (current: T) => T | null): Promise<SealedResult<void>> {
    return this.locked(async () => {
      const load = this.known();
      if (load.state === 'absent') return { ok: true, result: undefined };
      if (load.state !== 'ready') return refused(load.state);
      const next = trim(load.value);
      return next === null
        ? { ok: true, result: undefined }
        : this.put(next, undefined, () => true);
    });
  }

  /**
   * Removes the files of the document, for what must not be left when writing an empty one might fail: `remove` deletes them, the key first, so that what stays cannot
   * be opened. Made in a private session and while the switch is off, as a purge is; the next look reads the files anew.
   */
  destroy(remove: () => void): Promise<SealedResult<void>> {
    this.invalidations += 1;
    return this.locked(() => {
      this.current = null;
      try {
        remove();
      } catch {
        this.fail('write-failed');
        return refused('write-failed');
      }
      this.problem = null;
      this.notice();
      return { ok: true, result: undefined };
    });
  }

  /** Puts the document with nothing in it in place of the file, when there is a file that holds something. */
  private async erase(mayReplace: () => boolean): Promise<SealedResult<void>> {
    const load = this.known();
    if (load.state === 'absent') return { ok: true, result: undefined };
    if (load.state !== 'ready') return refused(load.state);
    return this.put(this.deps.empty(), undefined, mayReplace);
  }

  /** For a document that is locked or damaged: its files are put aside (never deleted) and it begins again. Refused in a private session, as it is asked for. */
  startFresh(): Promise<SealedResult<void>> {
    this.invalidations += 1;
    if (this.deps.isPrivate()) return Promise.resolve(refused('private'));
    return this.locked(() => {
      if (this.deps.isPrivate()) return refused('private');
      const load = this.known();
      // The files of a document that is ready, or that is not there, are not put aside: only one that cannot be had.
      if (load.state !== 'locked' && load.state !== 'damaged') return refused('invalid');
      try {
        this.deps.file.startFresh();
      } catch {
        return refused('write-failed');
      }
      this.current = { state: 'absent' };
      this.problem = null;
      this.notice();
      return { ok: true, result: undefined };
    });
  }

  /** Runs `operation` when the ones before it are over: one at a time, each from the document as the one before it left it. */
  private locked<R>(operation: () => R | Promise<R>): Promise<R> {
    this.pending += 1;
    const run = this.queue.then(() => {
      this.noteMode();
      return operation();
    });
    this.queue = run.then(
      () => {
        this.pending -= 1;
      },
      () => {
        this.pending -= 1;
      },
    );
    return run;
  }

  /** What the file holds. It is read the first time, and again when it could not be read; a document that is held is not read again, and a leftover is tried again at this look all the same. */
  private known(): SealedLoad<T> {
    if (this.current === null || this.current.state === 'unavailable') {
      this.current = this.deps.file.load();
    } else {
      this.deps.file.retryCleanup?.();
    }
    return this.current;
  }

  private async apply<R>(
    change: Change<T, R>,
    mayReplace: () => boolean,
    whyNot?: () => SealedRefusal,
  ): Promise<SealedResult<R>> {
    const load = this.known();
    if (load.state !== 'ready' && load.state !== 'absent') return refused(load.state);
    const current = load.state === 'ready' ? load.value : this.deps.empty();
    let outcome: Outcome<T, R>;
    try {
      outcome = change(current);
    } catch {
      // A change that throws is a fault of the one who wrote it: nothing was changed.
      return refused('invalid');
    }
    if (outcome.kind === 'refuse') return refused(outcome.reason);
    if (outcome.kind === 'same') return { ok: true, result: outcome.result };
    return this.put(outcome.next, outcome.result, mayReplace, whyNot);
  }

  /** Puts the document in place of the file, and says `result` when that is over, or why it is not. `whyNot` says why the one who changes said no right before the file was put in place. */
  private async put<R>(
    next: T,
    result: R,
    mayReplace: () => boolean,
    whyNot?: () => SealedRefusal,
  ): Promise<SealedResult<R>> {
    try {
      await this.deps.file.commit(next, mayReplace);
    } catch (error) {
      if (error instanceof SealedRejected) {
        this.fail('write-failed');
        return refused(error.reason);
      }
      if (error instanceof MemoryWriteError && error.kind === 'unknown-outcome') {
        // The file may or may not have been replaced: it is read again the next time, and what it holds is what is.
        this.current = null;
        this.fail('unknown-outcome');
        return refused('unknown-outcome');
      }
      // The one who changes said no right before the file was put in place: the mode, or the epoch, is not what it was. That is no failure.
      if (error instanceof MemoryWriteError && error.kind === 'refused') {
        if (whyNot !== undefined) return refused(whyNot());
        return refused(this.deps.isPrivate() ? 'private' : this.deps.enabled() ? 'stale' : 'off');
      }
      // Nothing was put in place: the document is as it was, and the page is told that this one could not be kept.
      this.fail('write-failed');
      return refused('write-failed');
    }
    this.current = { state: 'ready', value: next };
    this.problem = null;
    this.notice();
    return this.leftover() ? { ok: true, result, leftover: true } : { ok: true, result };
  }

  /** Says that the document changed. What the one who is told does with it is its own concern. */
  /** A change could not be kept: it is said to the log, each time, and to the page when this is another problem than the last. */
  private fail(problem: SealedProblem): void {
    const another = this.problem !== problem;
    this.problem = problem;
    try {
      this.deps.failed?.(problem);
    } catch {
      // A log that cannot be written to is no reason for a change that failed to be answered as another.
    }
    if (another) this.notice();
  }

  private notice(): void {
    try {
      this.deps.changed?.();
    } catch {
      // A page that cannot be told is not a reason for a change that was made not to be answered.
    }
  }

  /** What the document was last used under is noted, and a change of it (the switch, a private session) makes what was begun before it stale. */
  private noteMode(): void {
    const enabled = this.deps.enabled();
    const isPrivate = this.deps.isPrivate();
    const before = this.seen;
    this.seen = { enabled, isPrivate };
    if (before !== null && (before.enabled !== enabled || before.isPrivate !== isPrivate)) {
      this.invalidations += 1;
    }
    if (before !== null && before.isPrivate !== isPrivate) this.sessions += 1;
  }

  /** How many starts and ends of a private session there were, as they are seen now. */
  private sessionsSeen(): number {
    this.noteMode();
    return this.sessions;
  }
}

/**
 * What Beekeeper learned, as the rest of the program and the page of the settings use it: the sealed document (`SealedStore`) with the changes that are made to it. A change that the
 * program makes on its own is a `record` (refused while learning is off and in a private session, and not made when its ticket is stale); a change that the page asks for is an `edit`
 * (refused in a private session, and not when learning is off: the page may forget what is no longer used), and a forget of a part is a `forgetSome`, which as forgetting all does voids
 * what was begun before it.
 */
import {
  learnedViewOf,
  usageOf,
  withOutcome,
  type LearnedFile,
  type LearnedRefusal,
  type LearnedResult,
  type LearnedView,
  type Outcome,
} from '@shared/hive/extras/learned';
import { noUsage, withoutApp, withoutFolder } from '@shared/hive/extras/usage';
import type { SealedRefusal, SealedResult, SealedStore } from '../sealed/store';

/** What a request of the page that was refused is, in the words of the page. */
function refusalOf(reason: SealedRefusal): LearnedRefusal {
  switch (reason) {
    case 'private':
    case 'not-found':
    case 'locked':
    case 'damaged':
    case 'unavailable':
    case 'write-failed':
    case 'unknown-outcome':
      return reason;
    default:
      return 'invalid';
  }
}

function resultOf<R>(result: SealedResult<R>): LearnedResult {
  if (!result.ok) return { ok: false, reason: refusalOf(result.reason) };
  return result.leftover === true ? { ok: true, leftover: true } : { ok: true };
}

/** What the page asks to forget one of: an app, by its kind and key, or a folder, by its place and the names on its path. */
export type ForgottenItem =
  | { part: 'app'; key: string; kind: string }
  | { part: 'folder'; root: string; parts: readonly string[] };

export class LearnedService {
  constructor(private readonly store: SealedStore<LearnedFile>) {}

  /** What a thing that will be recorded takes when it begins (a task is admitted): the epoch of what is learned. */
  ticket(): number {
    return this.store.epoch;
  }

  /** Keeps how a task ended, unless the ticket is stale, learning is off or a private session is on. True when it was added (a task is kept once). */
  recordOutcome(outcome: Outcome, ticket: number): Promise<SealedResult<boolean>> {
    return this.store.record((file) => {
      const next = withOutcome(file, outcome);
      return next === null
        ? { kind: 'same', result: false }
        : { kind: 'write', next, result: true };
    }, ticket);
  }

  /** What the page is shown. It writes nothing. */
  view(): LearnedView {
    const view = this.store.view();
    return learnedViewOf(
      { state: view.state, enabled: view.enabled, private: view.private },
      view.value,
    );
  }

  /** Forgets the outcomes of tasks, the counters of use, or everything. What was begun before it (a task that has not ended, an app that is being started) is not recorded after it. */
  async forget(what: 'outcomes' | 'usage' | 'all'): Promise<LearnedResult> {
    if (what === 'all') return resultOf(await this.store.forgetAll());
    return resultOf(
      await this.store.forgetSome((file) => {
        const next: LearnedFile =
          what === 'outcomes' ? { ...file, outcomes: [] } : { ...file, ...noUsage() };
        return JSON.stringify(next) === JSON.stringify(file)
          ? { kind: 'same', result: undefined }
          : { kind: 'write', next, result: undefined };
      }),
    );
  }

  /** Forgets one app or one folder that is counted, and, as `forget` does, voids what was begun before it. A thing that is not counted any more (it was forgotten somewhere else) is told as `not-found`. */
  async forgetItem(item: ForgottenItem): Promise<LearnedResult> {
    return resultOf(
      await this.store.forgetSome((file) => {
        const parts = usageOf(file);
        const left = item.part === 'app' ? withoutApp(parts, item) : withoutFolder(parts, item);
        return left === null
          ? { kind: 'refuse', reason: 'not-found' }
          : { kind: 'write', next: { ...file, ...left }, result: undefined };
      }),
    );
  }

  async startFresh(): Promise<LearnedResult> {
    return resultOf(await this.store.startFresh());
  }

  /** The switch or the private session changed (told by whoever changes it). */
  modeChanged(): void {
    this.store.modeChanged();
  }

  /** The program's own erase: a private session began or ended. */
  purge(): Promise<SealedResult<void>> {
    return this.store.purge();
  }

  /** Whether something that was asked for is not over, and a promise that is when it is: for the end of the program. */
  get busy(): boolean {
    return this.store.busy;
  }

  idle(): Promise<void> {
    return this.store.idle();
  }
}

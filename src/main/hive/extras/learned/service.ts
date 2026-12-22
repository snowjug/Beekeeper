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
  type TidyResult,
} from '@shared/hive/extras/learned';
import {
  browserSuggestion,
  candidatesFor,
  withAppDecision,
  withBrowserDeclined,
  withoutPref,
} from '@shared/hive/extras/prefs';
import {
  consolidate,
  logWithout,
  NOTHING_DONE,
  tidyDue,
  type TidyDone,
} from '@shared/hive/extras/tidy';
import {
  dueNow,
  noSuggestions,
  withAnswer,
  withShown,
  type NotDue,
  type SuggestionAnswer,
} from '@shared/hive/extras/suggest';
import { noUsage, withoutApp, withoutFolder } from '@shared/hive/extras/usage';
import type { SealedRefusal, SealedResult, SealedStore } from '../sealed/store';

/** What a request of the page that was refused is, in the words of the page. */
function refusalOf(reason: SealedRefusal): LearnedRefusal {
  switch (reason) {
    case 'private':
    case 'off':
    case 'stale':
    case 'not-found':
    case 'full':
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

/** What the page asks to forget: a part of what was learned, or all of it. */
export type ForgottenPart = 'outcomes' | 'usage' | 'prefs' | 'log' | 'suggestions' | 'all';

/** The document without this part of it. */
function withoutPart(file: LearnedFile, what: Exclude<ForgottenPart, 'all'>): LearnedFile {
  switch (what) {
    case 'outcomes':
      return {
        ...file,
        outcomes: [],
        rollups: [],
        log: logWithout(file.log, ['folded', 'expired-months']),
      };
    case 'usage':
      return {
        ...file,
        ...noUsage(),
        log: logWithout(file.log, ['expired-apps', 'expired-picks', 'expired-folders']),
      };
    case 'prefs':
      return { ...file, prefs: [] };
    case 'log':
      return { ...file, log: [] };
    case 'suggestions':
      return { ...file, suggestions: noSuggestions() };
  }
}

/** What the page asks to forget one of: an app, by its kind and key, or a folder, by its place and the names on its path. */
export type ForgottenItem =
  | { part: 'app'; key: string; kind: string }
  | { part: 'folder'; root: string; parts: readonly string[] };

/** The browser as the memory knows it, for the preference of a browser (ME-07): the memory's own list of browsers and its own rules for keeping one. */
export interface BrowserMemory {
  /** The name that a browser is kept by, for the name of an app, or null when it is none. */
  browserOf(name: string): string | null;
  /** What the memory says of the user's browser now. */
  state(): 'unknown' | 'off' | 'known' | 'conflict' | 'unavailable';
  /** Keeps "my browser is X" as the memory's typed memory of the browser, under the rules of the memory. */
  remember(value: string): Promise<{ ok: true } | { ok: false; reason: string }>;
}

export interface LearnedServiceDeps {
  now?: () => number;
  browser?: BrowserMemory;
}

/** What the page asks to do with a preference: keep it (use it, or change it to one of the apps that the words were picked for), say no to it, forget what was decided, or deal with the browser. */
export type PreferRequest =
  | { op: 'use' | 'decline'; subject: string; key: string; kind: string }
  | { op: 'forget'; id: string }
  | { op: 'rememberBrowser' | 'declineBrowser'; value: string };

/** What the memory says when it did not keep the browser, in the words of this page. */
function refusalOfMemory(reason: string): LearnedRefusal {
  switch (reason) {
    case 'off':
      return 'memory-off';
    case 'read-only':
      return 'read-only';
    case 'private':
      return 'private';
    // A write that may or may not have been made is not told as one that was not, and a write that was not made says so.
    case 'unknown-outcome':
      return 'unknown-outcome';
    case 'write-failed':
      return 'write-failed';
    default:
      return 'memory-refused';
  }
}

/** What a look at whether Beekeeper may point out that it noticed something comes to: it may, with the ticket that what follows is bound to, or why it may not. */
export type SuggestionCheck =
  { ok: true; ticket: number } | { ok: false; why: NotDue | 'off' | 'private' | 'unavailable' };

export class LearnedService {
  /** The tidying that is under way: whoever asks for another meanwhile is given this one. */
  private tidying: Promise<TidyResult> | null = null;

  constructor(
    private readonly store: SealedStore<LearnedFile>,
    private readonly deps: LearnedServiceDeps = {},
  ) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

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
    const browser = this.deps.browser;
    return learnedViewOf(
      {
        state: view.state,
        enabled: view.enabled,
        private: view.private,
        problem: view.problem,
        // After the look above, which tries again to remove an older copy.
        leftover: this.store.leftover(),
      },
      view.value,
      {
        browserOf: (name) => browser?.browserOf(name) ?? null,
        // Nothing is suggested of a browser that cannot be remembered or that the memory holds already; an unreadable memory says nothing.
        browserKnown: browser === undefined || !['unknown', 'off'].includes(browser.state()),
        suggest: view.enabled,
      },
      this.now(),
    );
  }

  /**
   * Forgets the outcomes of tasks (the totals of the months that were folded with them), the counters of use, what the user decided of the preferences, the log of the tidying, what is kept of
   * the pointing out in the bar, or everything. What was begun before it (a task that has not ended, an app that is being started, an offer in the bar) is not recorded after it. What is
   * forgotten leaves no line of the log that says how much of it there was: the lines of a part go with the part.
   */
  async forget(what: ForgottenPart): Promise<LearnedResult> {
    if (what === 'all') return resultOf(await this.store.forgetAll());
    return resultOf(
      await this.store.forgetSome((file) => {
        const next = withoutPart(file, what);
        return JSON.stringify(next) === JSON.stringify(file)
          ? { kind: 'same', result: undefined }
          : { kind: 'write', next, result: undefined };
      }),
    );
  }

  /**
   * What the user decides of a preference. An app is only one that the words were picked for (or the one that is kept for them): the page offers no other, and a window that names another is
   * told that it is not there. The browser is remembered through the memory, with the name that the rule found now and no other text; the memory has its own rules (off, private, read-only, full,
   * a browser held already), and says so.
   */
  async prefer(request: PreferRequest): Promise<LearnedResult> {
    switch (request.op) {
      // What the user decides of an app changes what may be started by itself: it holds from the moment it is asked for, as a forget does, also for a program that is being started.
      case 'use':
      case 'decline':
        return resultOf(
          await this.store.forgetSome((file) => {
            const named = candidatesFor(usageOf(file), request.subject).find(
              (one) => one.key === request.key && one.kind === request.kind,
            );
            const kept = file.prefs.find(
              (pref) => pref.kind === 'app' && pref.subject === request.subject,
            );
            const app =
              named ??
              (kept?.kind === 'app' &&
              kept.app.key === request.key &&
              kept.app.kind === request.kind
                ? kept.app
                : undefined);
            if (app === undefined) return { kind: 'refuse', reason: 'not-found' };
            const next = withAppDecision(
              file.prefs,
              request.subject,
              app,
              request.op === 'use' ? 'on' : 'off',
              this.now(),
            );
            if (next === 'full') return { kind: 'refuse', reason: 'full' };
            if (next === null) return { kind: 'refuse', reason: 'invalid' };
            return { kind: 'write', next: { ...file, prefs: next }, result: undefined };
          }),
        );
      case 'forget':
        return resultOf(
          await this.store.forgetSome((file) => {
            const prefs = withoutPref(file.prefs, request.id);
            return prefs === null
              ? { kind: 'refuse', reason: 'not-found' }
              : { kind: 'write', next: { ...file, prefs }, result: undefined };
          }),
        );
      case 'declineBrowser':
        return resultOf(
          await this.store.edit((file) => {
            const found = this.suggestedBrowser(usageOf(file).apps);
            if (found === null || found.value !== request.value) {
              return { kind: 'refuse', reason: 'not-found' };
            }
            const prefs = withBrowserDeclined(file.prefs, found.value, this.now());
            if (prefs === 'full') return { kind: 'refuse', reason: 'full' };
            if (prefs === null) return { kind: 'refuse', reason: 'invalid' };
            return { kind: 'write', next: { ...file, prefs }, result: undefined };
          }),
        );
      case 'rememberBrowser':
        return this.rememberBrowser(request.value);
    }
  }

  /** The browser that the rule suggests now, when the memory can be asked to keep it. */
  private suggestedBrowser(apps: LearnedFile['apps']): ReturnType<typeof browserSuggestion> {
    const browser = this.deps.browser;
    if (browser === undefined || !['unknown', 'off'].includes(browser.state())) return null;
    return browserSuggestion(apps, (name) => browser.browserOf(name));
  }

  private async rememberBrowser(value: string): Promise<LearnedResult> {
    const browser = this.deps.browser;
    const view = this.store.view();
    if (view.private) return { ok: false, reason: 'private' };
    // A document that holds nothing has nothing that was counted, and one that cannot be had is told as it is.
    if (view.state === 'absent') return { ok: false, reason: 'not-found' };
    if (view.state !== 'ready') return { ok: false, reason: view.state };
    const found = this.suggestedBrowser(usageOf(view.value).apps);
    if (browser === undefined || found === null || found.value !== value) {
      return { ok: false, reason: 'not-found' };
    }
    let kept: Awaited<ReturnType<BrowserMemory['remember']>>;
    try {
      kept = await browser.remember(found.value);
    } catch {
      // A memory that fails while it keeps something does not say whether it did.
      return { ok: false, reason: 'unknown-outcome' };
    }
    return kept.ok ? { ok: true } : { ok: false, reason: refusalOfMemory(kept.reason) };
  }

  /**
   * Whether a day has passed since what was learned was tidied, for the daily look. Nothing is read while learning is off or in a private session, and nothing but the document of what was
   * learned is read at all: the memory that the user asked Beekeeper to keep is not asked.
   */
  tidyDue(): boolean {
    const mode = this.store.mode();
    if (!mode.enabled || mode.private) return false;
    const view = this.store.view();
    return view.state === 'ready' && tidyDue(view.value, this.now());
  }

  /**
   * Tidies what was learned: tasks that ended long ago are folded into the totals of their months, and counters that were not used for a long time are forgotten (`consolidate`). It is the
   * program's own bookkeeping, as recording is: refused while learning is off and in a private session, and not made when something was forgotten, or the switch or a private session changed,
   * after it was asked for (it takes the ticket then). The daily one (`scheduled`) asks again whether it is due when its turn comes. Whoever asks while one is under way is given that one.
   */
  tidy(options: { scheduled?: boolean } = {}): Promise<TidyResult> {
    if (this.tidying !== null) return this.tidying;
    const run = this.tidyNow(options.scheduled === true).finally(() => {
      this.tidying = null;
    });
    this.tidying = run;
    return run;
  }

  private async tidyNow(scheduled: boolean): Promise<TidyResult> {
    const ticket = this.store.epoch;
    const result = await this.store.record<TidyDone>((file) => {
      const now = this.now();
      if (scheduled && !tidyDue(file, now)) return { kind: 'same', result: { ...NOTHING_DONE } };
      const tidied = consolidate(file, now);
      return tidied.changed
        ? { kind: 'write', next: tidied.file, result: tidied.did }
        : { kind: 'same', result: tidied.did };
    }, ticket);
    if (!result.ok) return { ok: false, reason: refusalOf(result.reason) };
    return result.leftover === true
      ? { ok: true, did: result.result, leftover: true }
      : { ok: true, did: result.result };
  }

  /**
   * Whether Beekeeper may point out now that it noticed something about apps (ME-14), and the ticket that the offer is bound to. Nothing is read while learning is off or in a private session, and
   * nothing but the document of what was learned is read at all: not the memory that the user asked Beekeeper to keep, and not the browser. Nothing is written.
   */
  suggestionDue(): SuggestionCheck {
    const mode = this.store.mode();
    if (!mode.enabled) return { ok: false, why: 'off' };
    if (mode.private) return { ok: false, why: 'private' };
    const view = this.store.view();
    if (view.state !== 'ready' && view.state !== 'absent') return { ok: false, why: 'unavailable' };
    const file = view.value;
    const due = dueNow(usageOf(file), file.prefs, file.suggestions, this.now());
    return due === true ? { ok: true, ticket: this.store.epoch } : { ok: false, why: due };
  }

  /**
   * The card was shown: the time is kept, so that it does not come too often. It is the program's own bookkeeping, as recording is (refused while learning is off and in a private session, and
   * when the ticket is stale, or `also` says no: the switch of the pointing out, which this knows nothing of), and it is made only when pointing out is still due in the turn of the change: what
   * the user decided in the meantime is not pointed out.
   */
  async recordShown(ticket: number, also?: () => boolean): Promise<LearnedResult> {
    return resultOf(
      await this.store.record(
        (file) => {
          const now = this.now();
          if (dueNow(usageOf(file), file.prefs, file.suggestions, now) !== true) {
            return { kind: 'refuse', reason: 'stale' };
          }
          return {
            kind: 'write',
            next: { ...file, suggestions: withShown(file.suggestions, now) },
            result: undefined,
          };
        },
        ticket,
        also,
      ),
    );
  }

  /** What the user answered to the card (ME-14): the program's own bookkeeping as `recordShown` is, bound to the same ticket. It changes nothing that was learned or decided. */
  async recordAnswer(
    answer: SuggestionAnswer,
    ticket: number,
    also?: () => boolean,
  ): Promise<LearnedResult> {
    return resultOf(
      await this.store.record(
        (file) => ({
          kind: 'write',
          next: { ...file, suggestions: withAnswer(file.suggestions, answer, this.now()) },
          result: undefined,
        }),
        ticket,
        also,
      ),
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

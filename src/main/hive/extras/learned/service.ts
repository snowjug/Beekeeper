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
import {
  browserSuggestion,
  candidatesFor,
  withAppDecision,
  withBrowserDeclined,
  withoutPref,
} from '@shared/hive/extras/prefs';
import { noUsage, withoutApp, withoutFolder } from '@shared/hive/extras/usage';
import type { SealedRefusal, SealedResult, SealedStore } from '../sealed/store';

/** What a request of the page that was refused is, in the words of the page. */
function refusalOf(reason: SealedRefusal): LearnedRefusal {
  switch (reason) {
    case 'private':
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
    default:
      return 'memory-refused';
  }
}

export class LearnedService {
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
      { state: view.state, enabled: view.enabled, private: view.private, problem: view.problem },
      view.value,
      {
        browserOf: (name) => browser?.browserOf(name) ?? null,
        // Nothing is suggested of a browser that cannot be remembered or that the memory holds already; an unreadable memory says nothing.
        browserKnown: browser === undefined || !['unknown', 'off'].includes(browser.state()),
        suggest: view.enabled,
      },
    );
  }

  /**
   * Forgets the outcomes of tasks, the counters of use, what the user decided of the preferences, or everything. What was begun before it (a task that has not ended, an app that is being
   * started) is not recorded after it.
   */
  async forget(what: 'outcomes' | 'usage' | 'prefs' | 'all'): Promise<LearnedResult> {
    if (what === 'all') return resultOf(await this.store.forgetAll());
    return resultOf(
      await this.store.forgetSome((file) => {
        const next: LearnedFile =
          what === 'outcomes'
            ? { ...file, outcomes: [] }
            : what === 'prefs'
              ? { ...file, prefs: [] }
              : { ...file, ...noUsage() };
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
      case 'use':
      case 'decline':
        return resultOf(
          await this.store.edit((file) => {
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
          await this.store.edit((file) => {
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
      return { ok: false, reason: 'memory-refused' };
    }
    return kept.ok ? { ok: true } : { ok: false, reason: refusalOfMemory(kept.reason) };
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

/**
 * What Beekeeper notices of how the user likes to have things done (ME-07), by plain rules that the page of the settings shows with their evidence, and what the user decided about it.
 *
 * Only what the user decided is kept (`PrefState`): that they want Beekeeper to open an app for some words without asking (`on`), that they do not (`off`: it is not suggested again), and that they
 * do not want a browser suggested. A suggestion is made from the counters of use (`usage.ts`) whenever the page is shown, so nothing that was true once and is not now is kept. There are two rules:
 *
 *   - an app for some words: the words were answered by the user (they pressed a button of "Which one did you mean?") at least three times, and one app was picked at least three times and for at
 *     least four of every five answers. "When you say `code`, you pick Visual Studio Code (4 of 5 times)."
 *   - the browser: the apps that are browsers were opened at least five times in all, one of them for at least four of every five, and the memory holds no browser. It is suggested as a memory that
 *     the user may keep ("my browser is Edge"), through the rules of the memory, and is applied by nothing else.
 *
 * What a decision names is text that a program or the user's own words made, so it is made as the counters are (`cleanName`, `cleanQuery`), and a decision names only an app that the words were
 * picked for. What is kept is used by the `open-app` command for the user's own request, to open the app that the user chose for the words instead of asking which one is meant (`keptAppFor`),
 * and by nothing else.
 */
import { z } from 'zod';
import { stampOf, stampSchema } from './stamps';
import {
  APP_KINDS,
  cleanName,
  cleanQuery,
  USAGE_LIMITS,
  type AppUse,
  type UsageParts,
} from './usage';

export const PREF_LIMITS = {
  /** How many decisions of the user are kept: the next new one is refused, and the user is told to forget one. */
  decisions: 50,
  /** How many preferences that are only suggested a window is shown: what the user decided is all shown. */
  shown: 30,
  /** How many apps a decision for some words may be changed to: the ones that the words were picked for. */
  candidates: 6,
  /** The least that some words were answered, and that one app was picked for them, before the app is suggested. */
  answeredAtLeast: 3,
  pickedAtLeast: 3,
  /** The share of the answers that the app has to have: 4 of every 5. */
  share: { picked: 4, of: 5 },
  /** The least that browsers were opened, in all, before one is suggested. */
  browserOpensAtLeast: 5,
} as const;

const nameOf = (max: number) =>
  z
    .string()
    .refine((value) => cleanName(value, max) === value, { message: 'Not a name that may be kept' });
const words = z
  .string()
  .refine((value) => cleanQuery(value) === value, { message: 'Not words that may be kept' });
/** The name that a browser is kept by in the memory: a few letters, digits and blanks. */
const BROWSER_NAME = /^[A-Za-z][A-Za-z0-9 ]{0,29}$/;
const browserName = z.string().regex(BROWSER_NAME);
const at = stampSchema;

const AppRefSchema = z
  .object({
    key: nameOf(USAGE_LIMITS.name),
    name: nameOf(USAGE_LIMITS.name),
    kind: z.enum(APP_KINDS),
  })
  .strict();
export type AppRef = z.infer<typeof AppRefSchema>;

/** That the user wants an app opened for some words without being asked (`on`), or does not (`off`): pinned to the app, so that another app may be suggested for the same words later. */
export const AppPrefSchema = z
  .object({
    kind: z.literal('app'),
    subject: words,
    state: z.enum(['on', 'off']),
    app: AppRefSchema,
    at,
  })
  .strict();

/** That the user does not want this browser suggested as theirs. */
export const BrowserPrefSchema = z
  .object({ kind: z.literal('browser'), state: z.literal('off'), value: browserName, at })
  .strict();

export const PrefStateSchema = z.discriminatedUnion('kind', [AppPrefSchema, BrowserPrefSchema]);
export type PrefState = z.infer<typeof PrefStateSchema>;

/** Which decision it is: the words for an app, and "browser" for the browser. */
export const prefIdOf = (pref: Pick<PrefState, 'kind'> & { subject?: string }): string =>
  pref.kind === 'browser' ? 'browser' : `app:${pref.subject ?? ''}`;

/** The apps that some words were picked for, the most picked first. `picked` is 0 for the app that is kept when what was counted of it is gone. */
export interface PrefCandidate extends AppRef {
  picked: number;
}

export interface AppPrefView {
  id: string;
  kind: 'app';
  subject: string;
  state: 'suggested' | 'on' | 'off';
  app: AppRef;
  /** How often the app was picked for the words, and how often they were answered: null when what was counted is gone. */
  evidence: { picked: number; of: number } | null;
  candidates: PrefCandidate[];
}

export interface BrowserPrefView {
  id: 'browser';
  kind: 'browser';
  state: 'suggested' | 'off';
  browser: string;
  /** How often this browser was opened, and how often a browser was: null when what was counted is gone. */
  evidence: { opened: number; of: number } | null;
}

export type PrefView = AppPrefView | BrowserPrefView;

/** What the rules need from outside: the memory's own way to say which app is a browser, and whether the memory holds a browser already. */
export interface Deriving {
  /** The name that a browser is kept by, for the name of an app, or null when the app is none. */
  browserOf: (name: string) => string | null;
  /** The memory says what the user's browser is (or says two): none is suggested. */
  browserKnown: boolean;
  /** Whether anything is suggested: not while learning is off, when nothing that was counted is used. What the user kept is listed all the same. Suggested unless it says no. */
  suggest?: boolean;
}

type Counted = Pick<UsageParts, 'apps' | 'choices'>;

export interface AppSuggestion {
  subject: string;
  app: AppRef;
  picked: number;
  of: number;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sameApp = (a: AppRef, b: AppRef): boolean => a.key === b.key && a.kind === b.kind;

/** Whether `picked` of `of` is the share that it takes. */
const enough = (picked: number, of: number): boolean =>
  picked * PREF_LIMITS.share.of >= of * PREF_LIMITS.share.picked;

/** The apps that some words were suggested to be opened as, for each set of words that the rule holds for, the most picked first and then by the words. */
export function appSuggestions(parts: Counted): AppSuggestion[] {
  const bySubject = new Map<string, Counted['choices']>();
  for (const choice of parts.choices) {
    bySubject.set(choice.query, [...(bySubject.get(choice.query) ?? []), choice]);
  }
  const found: AppSuggestion[] = [];
  for (const [subject, picks] of bySubject) {
    const of = picks.reduce((sum, pick) => sum + pick.count, 0);
    const best = picks.reduce((top, pick) => (pick.count > top.count ? pick : top));
    if (of < PREF_LIMITS.answeredAtLeast || best.count < PREF_LIMITS.pickedAtLeast) continue;
    if (!enough(best.count, of)) continue;
    const app = parts.apps.find((one) => one.key === best.key && one.kind === best.kind);
    if (app === undefined) continue;
    found.push({
      subject,
      app: { key: app.key, name: app.name, kind: app.kind },
      picked: best.count,
      of,
    });
  }
  return found.sort((a, b) => b.picked - a.picked || compare(a.subject, b.subject));
}

export interface BrowserSuggestion {
  value: string;
  opened: number;
  of: number;
}

/** How often each browser was opened (two apps that are one browser are one), and how often a browser was in all. */
function browserCounts(
  apps: readonly AppUse[],
  browserOf: Deriving['browserOf'],
): { counts: Map<string, number>; of: number } {
  const counts = new Map<string, number>();
  let of = 0;
  for (const app of apps) {
    const browser = browserOf(app.name) ?? browserOf(app.key);
    if (browser === null || !BROWSER_NAME.test(browser)) continue;
    counts.set(browser, (counts.get(browser) ?? 0) + app.count);
    of += app.count;
  }
  return { counts, of };
}

/** The browser that is opened most, when the rule holds for it: no other browser comes close, and enough were opened to say. */
export function browserSuggestion(
  apps: readonly AppUse[],
  browserOf: Deriving['browserOf'],
): BrowserSuggestion | null {
  const { counts, of } = browserCounts(apps, browserOf);
  if (of < PREF_LIMITS.browserOpensAtLeast) return null;
  let best: [string, number] | null = null;
  for (const entry of counts) {
    if (best === null || entry[1] > best[1]) best = entry;
  }
  if (best === null || !enough(best[1], of)) return null;
  return { value: best[0], opened: best[1], of };
}

/** The apps that some words were picked for (the words as they are cleaned), the most picked first: the only ones that a decision for them may name, besides the one that is kept. */
export function candidatesFor(parts: Counted, subject: string): PrefCandidate[] {
  const clean = cleanQuery(subject);
  if (clean === null) return [];
  const found: PrefCandidate[] = [];
  for (const choice of parts.choices) {
    if (choice.query !== clean) continue;
    const app = parts.apps.find((one) => one.key === choice.key && one.kind === choice.kind);
    if (app === undefined) continue;
    found.push({ key: app.key, name: app.name, kind: app.kind, picked: choice.count });
  }
  return found
    .sort((a, b) => b.picked - a.picked || compare(a.key, b.key))
    .slice(0, PREF_LIMITS.candidates);
}

function appView(
  parts: Counted,
  subject: string,
  state: AppPrefView['state'],
  app: AppRef,
): AppPrefView {
  const picks = parts.choices.filter((choice) => choice.query === subject);
  const of = picks.reduce((sum, pick) => sum + pick.count, 0);
  const picked = picks.find((pick) => pick.key === app.key && pick.kind === app.kind)?.count ?? 0;
  const candidates = candidatesFor(parts, subject);
  if (!candidates.some((one) => sameApp(one, app))) candidates.push({ ...app, picked: 0 });
  return {
    id: `app:${subject}`,
    kind: 'app',
    subject,
    state,
    app,
    evidence: picked > 0 ? { picked, of } : null,
    candidates,
  };
}

/** The apps that are suggested and that the user has not decided: not for words that they keep an app for, and not an app that they said no to for them. What the page suggests, and what is pointed out in the bar (ME-14). */
export function undecidedApps(parts: Counted, prefs: readonly PrefState[]): AppSuggestion[] {
  const stored = new Map(prefs.map((pref) => [prefIdOf(pref), pref]));
  return appSuggestions(parts).filter((one) => {
    const earlier = stored.get(`app:${one.subject}`);
    return !(earlier?.kind === 'app' && (earlier.state === 'on' || sameApp(earlier.app, one.app)));
  });
}

/**
 * What the page is shown: what is suggested first (no more than a window shows), then what the user kept, then what they said no to (all of it), each in the same order whatever the order of what was
 * counted was. A preference that the user kept is shown whether or not what it was derived from is still counted.
 */
export function prefsViewOf(
  parts: Counted,
  prefs: readonly PrefState[],
  deriving: Deriving,
): PrefView[] {
  const stored = new Map(prefs.map((pref) => [prefIdOf(pref), pref]));
  const suggested: PrefView[] = [];
  for (const one of deriving.suggest === false ? [] : undecidedApps(parts, prefs)) {
    suggested.push(appView(parts, one.subject, 'suggested', one.app));
  }
  const declined = stored.get('browser');
  if (!deriving.browserKnown && deriving.suggest !== false) {
    const one = browserSuggestion(parts.apps, deriving.browserOf);
    if (one !== null && !(declined?.kind === 'browser' && declined.value === one.value)) {
      suggested.push({
        id: 'browser',
        kind: 'browser',
        state: 'suggested',
        browser: one.value,
        evidence: { opened: one.opened, of: one.of },
      });
    }
  }

  const decided: Array<{ order: string; view: PrefView }> = [];
  const { counts, of } = browserCounts(parts.apps, deriving.browserOf);
  for (const pref of prefs) {
    if (pref.kind === 'app') {
      decided.push({
        order: `${pref.state === 'on' ? 0 : 1}:0:${pref.subject}`,
        view: appView(parts, pref.subject, pref.state, pref.app),
      });
    } else {
      const opened = counts.get(pref.value) ?? 0;
      decided.push({
        order: '1:1:',
        view: {
          id: 'browser',
          kind: 'browser',
          state: 'off',
          browser: pref.value,
          evidence: opened > 0 ? { opened, of } : null,
        },
      });
    }
  }
  decided.sort((a, b) => compare(a.order, b.order));
  // Only what is suggested is cut to a window: what the user decided is all shown, for it is applied (a kept app is opened without asking) and can be changed or forgotten only where it is shown.
  return [...suggested.slice(0, PREF_LIMITS.shown), ...decided.map((one) => one.view)];
}

/** The decisions with this one put first, in the place of the one for the same words that was there; 'full' when it is a new one and the user already kept as many as are kept. */
function put(prefs: readonly PrefState[], next: PrefState): PrefState[] | 'full' {
  const id = prefIdOf(next);
  const rest = prefs.filter((pref) => prefIdOf(pref) !== id);
  if (rest.length === prefs.length && prefs.length >= PREF_LIMITS.decisions) return 'full';
  return [next, ...rest];
}

/** The decisions with the user's decision for these words: that the app is opened for them without being asked (`on`), or that it is not (`off`). Null when the words or the app may not be kept. */
export function withAppDecision(
  prefs: readonly PrefState[],
  subject: string,
  app: { key: string; name: string; kind: string },
  state: 'on' | 'off',
  now: number,
): PrefState[] | 'full' | null {
  const key = cleanName(app.key, USAGE_LIMITS.name);
  const shown = cleanName(app.name, USAGE_LIMITS.name);
  const kind = APP_KINDS.find((one) => one === app.kind);
  if (cleanQuery(subject) !== subject || key === null || shown === null || kind === undefined) {
    return null;
  }
  if (!Number.isFinite(now)) return null;
  return put(prefs, {
    kind: 'app',
    subject,
    state,
    app: { key, name: shown, kind },
    at: stampOf(now),
  });
}

/** The decisions with this: that the browser that is called so is not to be suggested as the user's. Null when it is not a name that a browser is kept by. */
export function withBrowserDeclined(
  prefs: readonly PrefState[],
  value: string,
  now: number,
): PrefState[] | 'full' | null {
  if (!BROWSER_NAME.test(value) || !Number.isFinite(now)) return null;
  return put(prefs, { kind: 'browser', state: 'off', value, at: stampOf(now) });
}

/** The decisions without the one that `id` names (`app:code`, `browser`); null when there is none. */
export function withoutPref(prefs: readonly PrefState[], id: string): PrefState[] | null {
  const rest = prefs.filter((pref) => prefIdOf(pref) !== id);
  return rest.length === prefs.length ? null : rest;
}

/** The app that the user wants opened for these words without being asked, when they said so: the words are cleaned as they were when the decision was kept. */
export function keptAppFor(prefs: readonly PrefState[], query: string): AppRef | null {
  const subject = cleanQuery(query);
  if (subject === null) return null;
  for (const pref of prefs) {
    if (pref.kind === 'app' && pref.state === 'on' && pref.subject === subject) {
      return { ...pref.app };
    }
  }
  return null;
}

import { matchAliases, queryVariants } from '../../system/appAliases';
import {
  browserCalled,
  canonicalBrowser,
  isBrowserRequest,
  type BrowserPreference,
} from '../../memory/typed';
import type { AppMatch, InstalledApp } from '../../system/types';
import type { CommandResult } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import { matchLeadingVerb, stripArticles } from '../text';
import { defineCommand } from '../types';
import type { UsageService } from '../../hive/extras/usage/ports';
import type { ParseContext, RunContext } from '../types';
import { settingsPageFromText } from '../system-control/settings-pages';
import { browserFailure, failureResult, statusCard } from './cards';
import { parseWebsite } from './domain';
import { findKnownSite, type KnownSite } from './sites';

export interface OpenAppSlots {
  /** The app name as spoken, without articles ("vs code"). */
  query: string;
  /**
   * Set by a step of a task that was checked first: the key of the one app that may be opened (a name that comes close to
   * the name of a program is judged by the program that opens), or null when none may be. Another app is not opened.
   */
  expect?: string | null;
  /**
   * With `expect`, for a shortcut or a packaged app: the program that it led to when it was checked (null: that could not be
   * told, and a packaged app is always so). A shortcut that leads to another one now is not opened. Absent for an app that is
   * neither.
   */
  expectProgram?: string | null;
  /** With `expectProgram`: whether the program started whatever its arguments say. A shortcut that does now is not opened. */
  expectOpaque?: boolean;
  /**
   * What the user had said when this app was one of a few that were offered ("which one did you mean?") and they chose it by pressing its button: the question put its words in the context of the
   * turn, and the press is about one of its choices. It is counted with the app (ME-05).
   */
  from?: string;
  /** With `from`: the key of the app that the button named, when one did (a key may begin with an article, which the words of the request lose). It is the app that is opened, and no other that comes as close. */
  pick?: string;
  /**
   * With `expect`: where the app that was checked is (its shortcut file, its packaged name), which is not told by its name:
   * another app of the same name is not opened.
   */
  expectTarget?: string;
  /**
   * With `expect`: the name is the browser that the memory said for "my browser" when the step was checked. Only an app that is that browser is opened for it, as the
   * request is when it is not a step (`browserMatches`), so that what is said for a browser that is not installed is the same, and an app that only comes close to its
   * name is not what the step is run for.
   */
  remembered?: boolean;
  /**
   * With `expect`, for a step that was checked as "my browser" while the memory said no one browser (it knew none, it was off, it could not be read, or it kept two):
   * what it said then. The step opens nothing, and says what the memory said when it was checked, as the command says it, without asking the memory again, so that
   * what is said is what was checked.
   */
  said?: BrowserPreference;
}

/**
 * What is found for the browser that the memory says is the browser of the user, kept to the apps that are that browser (the names that it is called by, which
 * `canonicalBrowser` knows, with the word "Browser" after it where the shortcut says it: "Opera Browser"): an app that only comes close to its name (`Chrome Remote
 * Desktop` for `Chrome`) is another program, and is never opened in its place, and neither is it what a step is checked for. The user chose a browser; not finding it
 * is told as not finding it.
 */
export function browserMatches(browser: string, matches: readonly AppMatch[]): AppMatch[] {
  const wanted = canonicalBrowser(browser);
  if (wanted === null) return [];
  return matches.filter(({ app }) => browserCalled(app.name) === wanted);
}

const OPEN_VERBS = ['open', 'launch', 'start', 'run', 'fire up', 'boot up', 'bring up', 'load'];
const GO_VERBS = ['go to', 'take me to'];
/** "start" and "run" are used for many other things ("start a timer", "run a check"). */
const AMBIGUOUS_VERBS: ReadonlySet<string> = new Set(['start', 'run']);
const MAX_QUERY_WORDS = 4;
/** "start" and "run" with an unknown name only count for short names ("start discord"). */
const MAX_AMBIGUOUS_WORDS = 3;
/** Words that stand for something said earlier, not for an app. */
const NOT_AN_APP: ReadonlySet<string> = new Set([
  'it',
  'that',
  'this',
  'something',
  'anything',
  'everything',
  'one',
  'again',
  'over',
  'all',
]);
/** Beekeeper's own settings window is command 27; Windows Settings is "settings app" or "windows settings". */
const BEEKEEPER_SETTINGS: ReadonlySet<string> = new Set([
  'settings',
  'preferences',
  'app settings',
  'beekeeper settings',
  'assistant settings',
]);
/** Words that may precede an address: "open the website bbc.co.uk". */
const ADDRESS_WORDS: ReadonlySet<string> = new Set([
  'the',
  'a',
  'website',
  'web',
  'site',
  'page',
  'webpage',
  'url',
  'link',
  'address',
]);

// Launch when the best app is this good and clearly ahead of the runner-up.
const LAUNCH_SCORE = 0.75;
/** An app whose name is exactly what was said wins even over a well-known website ("open github"). */
const EXACT_SCORE = 0.97;
const LEAD_MARGIN = 0.1;
const RUNNER_UP_IGNORED_BELOW = 0.6;
const MAX_CHOICES = 3;

function cleanQuery(rest: string): string {
  return stripArticles(rest)
    .replace(/^up\s+/, '')
    .trim();
}

/** Web addresses, URLs and file paths are never app names: they belong to the open-website command. */
function looksLikeAddress(query: string): boolean {
  if (/[\\/:]/.test(query)) return true;
  const words = query.split(' ');
  const last = words.at(-1) ?? '';
  return parseWebsite(last) !== null && words.slice(0, -1).every((word) => ADDRESS_WORDS.has(word));
}

/** How long a question that offered a few apps is waited on: a press of one of its buttons after that is a request of its own. */
const QUESTION_WINDOW_MS = 10 * 60_000;

/**
 * The slots of a request that is the answer to the last question, when it is one: the previous turn offered a few apps ("which one did you mean?") for some words, a short while ago, and this
 * request names one of them (which is what the buttons say: "open" and the key of the app). `said` is what came after the verb, as it was said: the key of an app may begin with an article that
 * the words of the request lose (`the clock`), so the app is the key that was said, or else the only key that comes to the same words. Anything else is a request of its own.
 */
function afterQuestion(slots: OpenAppSlots, said: string, ctx: ParseContext): OpenAppSlots {
  const last = ctx.turns.at(-1);
  if (last === undefined || ctx.now.getTime() - last.at > QUESTION_WINDOW_MS) return slots;
  // The question is this command's own; it may have been asked for the words of another command that handed them on (`handOn`), which says so in the context of its turn.
  if (last.commandId !== 'open-app' && last.context?.['handedOnBy'] !== last.commandId) {
    return slots;
  }
  const offered: unknown = last.context?.['chooseFrom'];
  if (typeof offered !== 'object' || offered === null) return slots;
  const { query, keys } = offered as { query?: unknown; keys?: unknown };
  if (typeof query !== 'string' || !Array.isArray(keys)) return slots;
  const names = keys.filter((key): key is string => typeof key === 'string');
  const same = names.filter((key) => cleanQuery(key) === slots.query);
  if (same.length === 0) return slots;
  const pick = names.includes(said) ? said : same.length === 1 ? same[0] : undefined;
  // No app was named by the request: it is a request of its own, and what it opens is not counted as the user's choice for the words of the question.
  return pick === undefined ? slots : { ...slots, from: query, pick };
}

export const openAppCommand = defineCommand<OpenAppSlots>({
  id: 'open-app',
  number: 1,
  group: 'apps-web',
  title: 'Open an app',
  icon: 'app',
  examples: [
    'Open Notepad',
    'Launch Chrome',
    'Start Spotify',
    'Open VS Code',
    'Fire up Calculator',
    'Run Task Manager',
    'Open the File Explorer',
  ],

  match(input, ctx) {
    // "Calculator" said on its own is the app, not a sum.
    if (/^(?:calculator|calc)$/.test(input.text)) {
      return { slots: { query: 'calculator' }, score: 0.8 };
    }
    // "go to downloads" goes to a folder; "go to sleep" and "go to youtube" are for others.
    const going = matchLeadingVerb(input.text, GO_VERBS);
    if (going?.exact === true) {
      const place = cleanQuery(going.rest);
      return matchAliases(queryVariants(place)).some(({ alias }) => alias.place === true)
        ? { slots: { query: place }, score: 0.93 }
        : null;
    }
    const verb = matchLeadingVerb(input.text, OPEN_VERBS);
    if (verb === null) return null;
    const query = cleanQuery(verb.rest);
    if (query === '') return null;
    const slots = afterQuestion({ query }, verb.rest, ctx);
    // A button of the last question names one of its apps: the limits on a spoken name are not for it, "settings" (command 27's) included.
    const button = slots.pick !== undefined;
    if (button && BEEKEEPER_SETTINGS.has(query)) return { slots, score: 0.98 };
    if (!button && (query.split(' ').length > MAX_QUERY_WORDS || NOT_AN_APP.has(query)))
      return null;
    // Other commands own these: Windows settings pages (22), Beekeeper's settings (27), websites (5).
    if (settingsPageFromText(input.text) !== null || BEEKEEPER_SETTINGS.has(query)) return null;
    if (looksLikeAddress(query)) return null;

    const known = matchAliases(queryVariants(query)).length > 0 || findKnownSite(query) !== null;
    // "my browser" names no app: it is the browser that the user told about, which is looked up when the command runs.
    const certain = known || isBrowserRequest(query);
    const hit = (score: number) => ({ slots, score });
    if (!verb.exact) return certain ? hit(0.85) : null;
    if (certain) return hit(0.93);
    if (!AMBIGUOUS_VERBS.has(verb.verb)) return hit(0.62);
    return query.split(' ').length > MAX_AMBIGUOUS_WORDS ? null : hit(0.52);
  },

  async run(slots, ctx) {
    // What is counted is begun here, before anything is awaited (the apps are looked for, which may take seconds): a private session that ends, a switch that is turned or a forget that is asked
    // for while they are looked for makes what began before it stale, as it should.
    const counted = admit(ctx);
    if (isBrowserRequest(slots.query)) return openBrowser(slots, ctx, counted);
    return openNamed(slots, ctx, { remembered: slots.remembered === true, counted });
  },
});

/** What counts the apps that are opened, and the ticket that it gave when the request was admitted. */
interface Counted {
  usage: UsageService;
  ticket: number;
}

/**
 * Only what the user asked for themselves is counted: a step of a task has a last word to say (`beforeHandoff`), and an app that a model chose is no use of theirs. The ticket is taken when the
 * request is admitted, and not when the app is started.
 */
function admit(ctx: RunContext): Counted | undefined {
  const usage = ctx.beforeHandoff === undefined ? ctx.services.usage : undefined;
  return usage === undefined ? undefined : { usage, ticket: usage.begin() };
}

/**
 * The page that the button of the card opens when the user's own browser is not known: Windows opens its default browser for an address, never for nothing, and the one page that
 * every browser can be given is the search engine. Nothing opens it but a press of the button: to open it unasked is traffic to Microsoft that nobody asked for (c-docs 112251 F1).
 */
const WINDOWS_DEFAULT_PAGE = 'https://www.bing.com/';

/** What is said of a browser that is not known, and why: the command says it with the button that opens the Windows default, and a step that was checked says it instead of offering it. */
const MISS: Readonly<Record<'off' | 'unavailable' | 'unknown', string>> = {
  off: 'Memory is off, so I do not know your browser. Turn it on in Settings > Memory and say "remember that my browser is Edge".',
  unavailable: 'I cannot read my memory right now, so I do not know your browser.',
  unknown:
    'I do not know your browser yet. Say "remember that my browser is Edge", and I will open it next time.',
};

/**
 * A request for "my browser": the one that the memory says, by its name; or, when it says none, what is true, and a button for the Windows default (nothing is opened until it is pressed). The cards
 * say which browser it is, and they are for the user. What is spoken does not: it may go to a voice in the cloud, and the memories go to the cloud only when the user allows that, so it
 * says "your browser" (and "more than one" for two), in every answer that comes of the memory.
 */
async function openBrowser(
  slots: OpenAppSlots,
  ctx: RunContext,
  counted: Counted | undefined,
): Promise<CommandResult> {
  // A step that was checked first was checked for the name that it was given, and "my browser" is no app that could be: the step is not
  // run for another name than the one that was checked, and nothing is opened for it. The memory is not asked again: what is said is what it
  // said when the step was checked.
  if (slots.expect !== undefined) return browserNotChecked(ctx, slots.said);
  const preference = ctx.services.memory?.browser() ?? { state: 'unknown' as const };
  switch (preference.state) {
    case 'known':
      return openNamed({ query: preference.browser }, ctx, { remembered: true, counted });
    case 'conflict':
      return whichBrowser(ctx, preference.browsers);
    case 'off':
    case 'unavailable':
    case 'unknown':
      return offerWindowsDefault(ctx, MISS[preference.state]);
  }
}

/**
 * Nothing is opened for a browser that is not known, whatever the settings are: the default ones have the memory off, and a request for "my browser" that opened a page of the web on its own
 * would be traffic that nobody asked for. The card says so and offers the Windows default as a button, and the press is the asking. It did not do what was asked, and a task is told so.
 */
function offerWindowsDefault(ctx: RunContext, detail: string): CommandResult {
  const card = statusCard(ctx, {
    tone: 'warning',
    icon: 'web',
    title: 'I do not know your browser yet',
    detail: `${detail} Nothing was opened. The button opens the Windows default browser on bing.com, a web page of Microsoft.`,
    actions: [
      { type: 'url', label: 'Open the Windows default browser', url: WINDOWS_DEFAULT_PAGE },
    ],
  });
  return {
    cards: [card],
    speech: 'I do not know your browser yet, so I have not opened anything.',
    pin: true,
    failed: true,
  };
}

/** Two or more browsers are remembered: which is wanted is the user's to say, and each is offered. */
function whichBrowser(ctx: RunContext, browsers: readonly string[]): CommandResult {
  const names = listOf(browsers);
  const card = statusCard(ctx, {
    tone: 'warning',
    icon: 'app',
    title: 'Which browser?',
    detail: `I remember ${names} as your browser. Say "what do you remember" and forget the one that is wrong.`,
    actions: browsers.map((name) => ({
      type: 'command',
      label: `Open ${name}`,
      text: `open ${name.toLowerCase()}`,
    })),
  });
  return {
    cards: [card],
    speech: 'Which browser? I remember more than one.',
    pin: true,
    failed: true,
  };
}

/** "Chrome", "Chrome and Edge", "Brave, Chrome and Edge". */
function listOf(names: readonly string[]): string {
  const last = names.at(-1);
  if (last === undefined || names.length === 1) return last ?? '';
  return `${names.slice(0, -1).join(', ')} and ${last}`;
}

/**
 * What a step that was checked as "my browser" says, when it cannot open anything for that name: what the memory said when it was checked. Two kept browsers are
 * asked about, with a button for each, as the command asks; a browser that is not known is told as a miss, with the reason; nothing is opened either way.
 */
function browserNotChecked(ctx: RunContext, said: BrowserPreference | undefined): CommandResult {
  if (said?.state === 'conflict') return whichBrowser(ctx, said.browsers);
  const why =
    said?.state === 'off' || said?.state === 'unavailable' || said?.state === 'unknown'
      ? `${MISS[said.state]} `
      : '';
  return {
    cards: [
      statusCard(ctx, {
        tone: 'warning',
        icon: 'app',
        title: 'I do not know which browser to open',
        detail: `${why}Nothing was opened. Say the name of the browser that you want opened.`,
      }),
    ],
    failed: true,
  };
}

async function openNamed(
  { query, expect, expectProgram, expectOpaque, expectTarget, from, pick }: OpenAppSlots,
  ctx: RunContext,
  { remembered = false, counted }: { remembered?: boolean; counted?: Counted } = {},
): Promise<CommandResult> {
  const { system } = ctx.services;
  // The answer to a question is the app that its button names, as the question offered it, and no other. It is not looked for again: the words that its key comes to may rank other apps
  // before it (a key that begins with an article loses it), and it is not replaced by one that is found when it is gone, or when two apps have the key and nothing tells which was pressed.
  if (pick !== undefined) {
    const offered = offeredApps(ctx);
    const named = offered.filter((app) => app.key === pick);
    const [only] = named;
    if (only === undefined || named.length > 1) return choiceGone(ctx, named.length > 1);
    return launch(
      ctx,
      { app: only, score: 1 },
      { remembered, from, offered: offered.map((app) => app.key), counted },
    );
  }
  let matches: AppMatch[] = [];
  let lookupError: unknown;
  try {
    matches = await system.findApps(query, APP_LOOKUP_LIMIT);
  } catch (error) {
    lookupError = error;
  }
  // The apps were looked for while the request could have been replaced or stopped (a cold start takes seconds):
  // nothing is opened after that.
  if (ctx.signal.aborted) return { cards: [] };
  // The browser that the memory says is opened as that browser, and not as an app that only comes close to its name.
  if (remembered) matches = browserMatches(query, matches);

  const decision = decideLaunch(query, matches);
  switch (decision.kind) {
    case 'launch':
      // An app that was checked before it was opened is the only one that is: another one has come to the top since,
      // or the shortcut that was checked leads to another program now.
      if (expect !== undefined && expect !== decision.match.app.key) return notTheOneChecked(ctx);
      if (expectTarget !== undefined && expectTarget !== decision.match.app.target) {
        return notTheOneChecked(ctx);
      }
      if (expectProgram !== undefined && expectProgram !== (decision.match.app.program ?? null)) {
        return notTheOneChecked(ctx);
      }
      if (expectOpaque !== undefined && expectOpaque !== (decision.match.app.opaque === true)) {
        return notTheOneChecked(ctx);
      }
      return launch(ctx, decision.match, { remembered, from, counted });
    case 'site':
      // An app that was checked is no web page: the page of the same name is for the browser, which was not asked about.
      if (typeof expect === 'string') return notTheOneChecked(ctx);
      return openSite(ctx, decision.site);
    case 'choose': {
      // The user's own request is given what they decided: the app that they said to open for these words, without being asked, and else the app that they open most often first. A step of a
      // task is given neither (a model must not learn what the user prefers from what comes back, nor have it done for it).
      const own = ctx.beforeHandoff === undefined;
      const kept =
        counted === undefined
          ? null
          : counted.usage.preferred(query, decision.choices, counted.ticket);
      const ask = (): CommandResult =>
        askWhich(
          ctx,
          query,
          own
            ? (ctx.services.usage?.arrange(decision.choices) ?? decision.choices)
            : decision.choices,
          remembered,
        );
      if (kept !== null && counted !== undefined) {
        // The app is looked for and its shortcut is read while the preference can be forgotten, said no to, or switched off (and a private session can begin): it is asked again as the last thing
        // before the app is started, and an app that is not kept any more is not started: the question is asked as it always was. The choice that is given is one of the choices that it was given.
        const still = (): boolean =>
          counted.usage.preferred(query, decision.choices, counted.ticket) === kept;
        return launch(ctx, kept, {
          remembered,
          keptFor: query,
          kept: { still, otherwise: ask },
          counted,
        });
      }
      return ask();
    }
    case 'none':
      if (lookupError !== undefined) {
        return failureResult(ctx, 'look through your apps', lookupError);
      }
      return remembered ? browserNotInstalled(ctx, query) : notFound(ctx, query);
  }
}

/** How many apps are looked for: what decides is the best and the runner-up, and a few more are offered. */
export const APP_LOOKUP_LIMIT = MAX_CHOICES + 2;

/** What the command does with what was found for a name: the same for the check before it and for the step itself. */
export type LaunchDecision =
  | { kind: 'launch'; match: AppMatch }
  | { kind: 'site'; site: KnownSite }
  | { kind: 'choose'; choices: readonly AppMatch[] }
  | { kind: 'none' };

export function decideLaunch(query: string, matches: readonly AppMatch[]): LaunchDecision {
  const [best, second] = matches;
  const clearWinner = best !== undefined && isClearWinner(best, second);
  if (best !== undefined && clearWinner && best.score >= EXACT_SCORE) {
    return { kind: 'launch', match: best };
  }
  const site = findKnownSite(query);
  if (site !== null) return { kind: 'site', site };
  if (best !== undefined && clearWinner && best.score >= LAUNCH_SCORE) {
    return { kind: 'launch', match: best };
  }
  if (matches.length > 0) return { kind: 'choose', choices: matches.slice(0, MAX_CHOICES) };
  return { kind: 'none' };
}

function notTheOneChecked(ctx: RunContext): CommandResult {
  return {
    cards: [
      statusCard(ctx, {
        tone: 'warning',
        icon: 'app',
        title: 'Something else would have opened than what was checked',
        detail: 'Nothing was opened. Say what you want opened again.',
      }),
    ],
    failed: true,
  };
}

/**
 * An app wins when nothing comes close to it: the runner-up is weak, the lead is clear, or the
 * best app has exactly the spoken name ("notepad" beats "Notepad++").
 */
function isClearWinner(best: AppMatch, runnerUp: AppMatch | undefined): boolean {
  if (runnerUp === undefined || runnerUp.score < RUNNER_UP_IGNORED_BELOW) return true;
  if (best.score >= EXACT_SCORE && runnerUp.score < EXACT_SCORE) return true;
  return best.score - runnerUp.score >= LEAD_MARGIN - 1e-9;
}

interface LaunchOptions {
  remembered?: boolean;
  /** What the user had said when they chose this app from a question: it is counted with the app. */
  from?: string;
  /** The keys of the apps that the question offered, when the user chose this app from it: the words are kept if they are words of the name of any of them. */
  offered?: readonly string[];
  /** The words that this app was kept for: the card says why the question was not asked. */
  keptFor?: string;
  /**
   * Set for an app that is started because the user kept it for the words: `still` is asked as the last thing before the app is started (what was kept may be forgotten, said no to or switched
   * off while the app is looked for), and when it says no nothing is started and `otherwise` is the answer.
   */
  kept?: { still: () => boolean; otherwise: () => CommandResult };
  /** What counts the app, with the ticket of the request: none for a step of a task. */
  counted?: Counted | undefined;
}

/** What the last look of an app that was kept says when it is kept no more: it is thrown to the call that starts the app, and is no failure of the app. */
class NotKeptAnyMore extends Error {
  constructor() {
    super('The app is not kept for these words any more, so it was not started.');
    this.name = 'NotKeptAnyMore';
  }
}

async function launch(
  ctx: RunContext,
  match: AppMatch,
  { remembered = false, from, offered, keptFor, kept, counted }: LaunchOptions = {},
): Promise<CommandResult> {
  const { name } = match.app;
  try {
    if (kept === undefined) {
      await ctx.services.system.launchApp(match.app, ctx.signal);
    } else {
      await ctx.services.system.launchApp(match.app, ctx.signal, () => {
        if (!kept.still()) throw new NotKeptAnyMore();
      });
    }
  } catch (error) {
    if (kept !== undefined && error instanceof NotKeptAnyMore) return kept.otherwise();
    const failed = failureResult(ctx, `open ${name}`, error);
    // The card is for the user and names the program; what is spoken may go to a voice in the cloud, and says "your browser" when the app is the browser that the memory says.
    return remembered ? { ...failed, speech: "Sorry, I couldn't open your browser." } : failed;
  }
  counted?.usage.appOpened(counted.ticket, match.app, from, offered);
  return {
    cards: [
      statusCard(ctx, {
        tone: 'success',
        icon: 'app',
        title: `Opening ${name}`,
        // The words are the user's own, and the card is for them: it says why the question was not asked, and where to change it. The history list says what any opening says: the why is not kept.
        ...(keptFor === undefined
          ? {}
          : {
              detail: `You chose it for \u201C${keptFor}\u201D. You can change that in Settings > Memory.`,
              summary: `Opening ${name}`,
            }),
      }),
    ],
    speech: remembered ? 'Opening your browser.' : `Opening ${name}.`,
    // A line that says why is on the card for a few seconds longer.
    autoCloseMs: keptFor === undefined ? 1500 : 4000,
  };
}

async function openSite(ctx: RunContext, site: KnownSite): Promise<CommandResult> {
  let opened = false;
  try {
    opened = await ctx.services.ui.openExternal(site.url);
  } catch (error) {
    ctx.logger.warn('Could not open a site by its name:', failureForLog(error));
  }
  if (!opened) return browserFailure(ctx);
  return {
    cards: [
      statusCard(ctx, {
        tone: 'success',
        icon: 'web',
        title: `Opening ${site.title}`,
        detail: site.url,
        openUrl: site.url,
      }),
    ],
    speech: `Opening ${site.title}.`,
    autoCloseMs: 1500,
  };
}

function askWhich(
  ctx: RunContext,
  query: string,
  choices: readonly AppMatch[],
  remembered = false,
): CommandResult {
  const [only] = choices;
  const single = choices.length === 1 && only !== undefined;
  const title = single ? `Did you mean ${only.app.name}?` : 'Which one did you mean?';
  const card = statusCard(ctx, {
    tone: 'warning',
    icon: 'app',
    title,
    detail: `"${query}" is close to ${single ? 'one app' : 'a few apps'} on this PC.`,
    actions: choices.map(({ app }) => ({
      type: 'command',
      label: `Open ${app.name}`,
      text: `open ${app.key}`,
    })),
  });
  // The question names an app; when the app is the browser that the memory says, the card does, and what is spoken does not.
  return {
    cards: [card],
    speech: remembered ? 'Which one did you mean?' : title,
    pin: true,
    failed: true,
    // The words that the app was asked for, and the apps that were offered: a press of one of the buttons is told by them to be the user's choice (see `afterQuestion`).
    context: {
      chooseFrom: {
        query,
        keys: choices.map(({ app }) => app.key),
        apps: choices.map(({ app }) => app),
      },
    },
  };
}

const isInstalledApp = (value: unknown): value is InstalledApp => {
  if (typeof value !== 'object' || value === null) return false;
  const app = value as Partial<InstalledApp>;
  return (
    typeof app.key === 'string' &&
    typeof app.name === 'string' &&
    typeof app.target === 'string' &&
    (app.kind === 'shortcut' || app.kind === 'uwp' || app.kind === 'builtin')
  );
};

/** The apps that the last question offered, as it offered them: what a press of one of its buttons names is one of these. */
function offeredApps(ctx: RunContext): InstalledApp[] {
  const offered: unknown = ctx.turns.at(-1)?.context?.['chooseFrom'];
  if (typeof offered !== 'object' || offered === null) return [];
  const { apps } = offered as { apps?: unknown };
  return Array.isArray(apps) ? apps.filter(isInstalledApp) : [];
}

/** The app that a button of a question named is not there any more, or there are two of that name: nothing is opened, for no other app is the one that was pressed. */
function choiceGone(ctx: RunContext, several: boolean): CommandResult {
  const title = several ? 'More than one app has that name' : "I can't find that app any more";
  const card = statusCard(ctx, {
    tone: 'warning',
    icon: 'app',
    title,
    detail: several
      ? 'Nothing was opened, for there is no telling which of them you pressed. Open it from the Start menu.'
      : 'Nothing was opened. Say what you want opened again.',
  });
  return { cards: [card], speech: `${title}.`, failed: true };
}

function notFound(ctx: RunContext, query: string): CommandResult {
  const card = statusCard(ctx, {
    tone: 'warning',
    icon: 'app',
    title: `I couldn't find "${query}"`,
    detail: "It doesn't look like an app that is installed on this PC.",
    actions: [{ type: 'command', label: 'Search the web', text: `search for ${query}` }],
  });
  return { cards: [card], speech: `I couldn't find ${query}.`, failed: true };
}

/** The browser that the memory says is not on this PC: what the user told is not wrong, and is not used either. */
function browserNotInstalled(ctx: RunContext, browser: string): CommandResult {
  const card = statusCard(ctx, {
    tone: 'warning',
    icon: 'app',
    title: `I couldn't find ${browser}`,
    detail:
      'You told me that it is your browser, and it does not look installed on this PC. To change it, say "what do you remember" and forget that one, and then tell me another: "remember that my browser is Edge".',
  });
  return { cards: [card], speech: "I couldn't find your browser.", failed: true };
}

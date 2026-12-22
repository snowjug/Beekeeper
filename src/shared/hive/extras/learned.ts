/**
 * What Beekeeper learns from how it is used, and what a window may be told of it. Kept on this PC in a sealed file (see `src/main/hive/extras/learned`), only when the user turned
 * "Learn from how I use Beekeeper" on, never in a private session. It is made of numbers, ids and words of closed lists: never what the user asked, what an answer said, a model's
 * name or a name that a model or a page wrote. What a record holds is read again as it is read from the file (`OutcomeSchema`), so that nothing else can be put in it.
 */
import { z } from 'zod';
import type { MemoryState } from '../../memory/types';
import { KITS, type ToolKit } from '../agents/kits';
import {
  PREF_LIMITS,
  PrefStateSchema,
  prefIdOf,
  prefsViewOf,
  type Deriving,
  type PrefView,
} from './prefs';
import { stampSchema } from './stamps';
import {
  noSuggestions,
  suggestionsViewOf,
  SuggestionsSchema,
  type SuggestionsView,
} from './suggest';
import {
  canonicalKinds,
  foldInto,
  LogEntrySchema,
  RollupSchema,
  TIDY,
  type LogEntry,
  type TidyDone,
} from './tidy';
import {
  allDifferent,
  appIdOf,
  AppUseSchema,
  choiceIdOf,
  ChoiceSchema,
  folderIdOf,
  FolderUseSchema,
  noUsage,
  USAGE_LIMITS,
  usageViewOf,
  type UsageParts,
  type UsageView,
} from './usage';

/** The version of the format of the file; it is in the sealed header, so that a later version can read this one. */
export const LEARNED_FILE_VERSION = 1;

export const LEARNED_LIMITS = {
  /** How many outcomes of tasks are kept: the oldest goes when there are more. */
  outcomes: 300,
  /** The most that the sealed document may hold once it is opened: more than the worst document that the schema allows (about 480 KB of names of four bytes to a letter), which a test holds it to. */
  fileBytes: 1024 * 1024,
  /** How many kinds of work one outcome names, at the most. */
  kinds: 4,
  /** How many tools one outcome names, at the most. */
  tools: 8,
  /** How many of the newest outcomes a window is shown. */
  recent: 30,
} as const;

export const OUTCOME_RESULTS = ['succeeded', 'failed', 'cancelled'] as const;
export type OutcomeResult = (typeof OUTCOME_RESULTS)[number];

/** The name of a kind of work: a kit of tools (`src/shared/hive/agents/kits.ts`), in lower case letters and dashes. */
const kindName = z.string().regex(/^[a-z][a-z-]{0,23}$/);
/** The name of a tool, as a model calls it and as the toolbox knows it. */
const toolName = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
/** The id of a task: random, of letters, digits, `-` and `_`. */
const taskId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);

/**
 * How one task ended. No word of what it was about: the kinds of work are the kits of the tools that it tried, the tools are those that it did (their names are the program's, never a
 * model's: a name that the toolbox does not know is not here), and the rest are numbers and flags.
 */
export const OutcomeSchema = z
  .object({
    /** The id of the task: a task is kept once. */
    id: taskId,
    /** When it ended, in milliseconds since 1970. */
    at: stampSchema,
    result: z.enum(OUTCOME_RESULTS),
    /** The kinds of work that its steps were of, in the order that they began, each once. */
    kinds: z.array(kindName).max(LEARNED_LIMITS.kinds),
    /** The tools whose steps were done, in the order that they were first used, each once. */
    tools: z.array(toolName).max(LEARNED_LIMITS.tools),
    /** How many steps it took, the bees' included. */
    steps: z.number().int().min(0).max(99),
    /** How many of them were not done (refused, turned down, stopped or failed). */
    problems: z.number().int().min(0).max(99),
    /** It asked the user something. */
    asked: z.boolean(),
    /** It worked the screen, or read a window. */
    screen: z.boolean(),
    /** How many bees it handed a part to. */
    bees: z.number().int().min(0).max(9),
    /** How long it took, in whole seconds, counting from the request to the end. */
    seconds: z.number().int().min(0).max(3600),
  })
  .strict();

export type Outcome = z.infer<typeof OutcomeSchema>;

/** What the sealed file holds once it is opened. */
export const LearnedFileSchema = z
  .object({
    version: z.literal(LEARNED_FILE_VERSION),
    /** The newest first. */
    outcomes: z.array(OutcomeSchema).max(LEARNED_LIMITS.outcomes),
    /** The tasks that ended long ago, as the totals of their months, the newest month first (ME-13): no task of its own is left in them. A document that was written before has none. */
    rollups: z.array(RollupSchema).max(TIDY.months).default([]),
    /** The apps that were opened, the most recent first (ME-05). A document that was written before they were counted has none. */
    apps: z.array(AppUseSchema).max(USAGE_LIMITS.apps).default([]),
    /** The apps that were chosen when Beekeeper asked which one was meant. */
    choices: z.array(ChoiceSchema).max(USAGE_LIMITS.choices).default([]),
    /** The folders of the user's documents that hold files that were opened or shown. */
    folders: z.array(FolderUseSchema).max(USAGE_LIMITS.folders).default([]),
    /** What the user decided of the preferences that were noticed (ME-07): only their decisions are kept, and what is suggested is made when it is shown. */
    prefs: z.array(PrefStateSchema).max(PREF_LIMITS.decisions).default([]),
    /** What the tidying did, the newest first (ME-13): fixed words and counts, and no name. */
    log: z.array(LogEntrySchema).max(TIDY.log).default([]),
    /** When what was learned was last tidied, by the clock of the PC. */
    consolidatedAt: stampSchema.nullable().default(null),
    /** When Beekeeper pointed out that it noticed something, and what the user said of it (ME-14): no word of anything that was noticed. A document that was written before has none. */
    suggestions: SuggestionsSchema.default(noSuggestions),
  })
  .strict()
  .refine(
    (file) => new Set(file.outcomes.map((outcome) => outcome.id)).size === file.outcomes.length,
    {
      message: 'Two outcomes have the same id',
    },
  )
  .refine(
    (file) =>
      allDifferent(file.apps, appIdOf) &&
      allDifferent(file.choices, choiceIdOf) &&
      allDifferent(file.folders, folderIdOf),
    { message: 'Two counters are of the same thing' },
  )
  .refine((file) => allDifferent(file.prefs, prefIdOf), {
    message: 'Two decisions are about the same thing',
  })
  .refine((file) => allDifferent(file.rollups, (rollup) => rollup.month), {
    message: 'Two totals are of the same month',
  });

export type LearnedFile = z.infer<typeof LearnedFileSchema>;

export function emptyLearned(): LearnedFile {
  return {
    version: LEARNED_FILE_VERSION,
    outcomes: [],
    rollups: [],
    ...noUsage(),
    prefs: [],
    log: [],
    consolidatedAt: null,
    suggestions: noSuggestions(),
  };
}

/** The counters of a document, as the functions of `usage.ts` take them. */
export function usageOf(file: LearnedFile): UsageParts {
  return { apps: file.apps, choices: file.choices, folders: file.folders };
}

/** What a list of kinds of work is when it is told in words: the words of the kit, or "something else" for a name that no kit has. */
export function wordsOfKind(kind: string): string {
  return Object.hasOwn(KITS, kind) ? KITS[kind as ToolKit].words : 'something else';
}

/**
 * The file with this outcome at its head and the oldest ones cut off, or null when a task of that id is kept already (a task is kept once, whichever way it came to be told
 * twice). It is made from the file as it is, and the outcome is read again as the file reads it: one that is not what an outcome is, is not added.
 */
export function withOutcome(file: LearnedFile, outcome: Outcome): LearnedFile | null {
  const read = OutcomeSchema.safeParse(outcome);
  if (!read.success) return null;
  if (file.outcomes.some((kept) => kept.id === read.data.id)) return null;
  const all = [read.data, ...file.outcomes];
  if (all.length <= LEARNED_LIMITS.outcomes) return { ...file, outcomes: all };
  // The tasks that no longer fit are not lost: they are folded into the totals of their months, as the tidying folds the old ones. When that leaves more months than are kept, the oldest go, and
  // the log says so as the tidying does.
  const folded = foldInto(file.rollups, all.slice(LEARNED_LIMITS.outcomes));
  const line: LogEntry = { at: read.data.at, action: 'expired-months', count: folded.dropped };
  const log = folded.dropped > 0 ? [line, ...file.log].slice(0, TIDY.log) : file.log;
  return {
    ...file,
    outcomes: all.slice(0, LEARNED_LIMITS.outcomes),
    rollups: folded.rollups,
    log,
  };
}

export interface KindTally {
  kind: string;
  succeeded: number;
  failed: number;
  cancelled: number;
}

/** The tasks of one month that were folded into totals: how they ended. */
export interface MonthTotal {
  month: string;
  total: number;
  succeeded: number;
  failed: number;
  cancelled: number;
}

/** What the page is shown of the outcomes. The tasks that were folded into the totals of their months are counted in `total`, `succeeded`, `failed`, `cancelled` and `byKind` all the same. */
export interface OutcomesView {
  total: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  /** For each kind of work that an outcome names, how the tasks that tried it ended: the most tried first. A task of several kinds is counted under each; a kind that no kit has is `other`. */
  byKind: KindTally[];
  /** The newest outcomes, newest first. */
  recent: Outcome[];
  /** The months whose tasks were folded into totals, the newest first. */
  earlier: MonthTotal[];
}

export function outcomesViewOf(file: LearnedFile): OutcomesView {
  const tallies = new Map<string, KindTally>();
  const tallyOf = (kind: string): KindTally => {
    const found = tallies.get(kind) ?? { kind, succeeded: 0, failed: 0, cancelled: 0 };
    tallies.set(kind, found);
    return found;
  };
  let succeeded = 0;
  let failed = 0;
  let cancelled = 0;
  for (const outcome of file.outcomes) {
    if (outcome.result === 'succeeded') succeeded += 1;
    else if (outcome.result === 'failed') failed += 1;
    else cancelled += 1;
    for (const kind of canonicalKinds(outcome.kinds)) tallyOf(kind)[outcome.result] += 1;
  }
  for (const rollup of file.rollups) {
    succeeded += rollup.succeeded;
    failed += rollup.failed;
    cancelled += rollup.cancelled;
    for (const total of rollup.kinds) {
      const tally = tallyOf(total.kind);
      tally.succeeded += total.succeeded;
      tally.failed += total.failed;
      tally.cancelled += total.cancelled;
    }
  }
  const byKind = [...tallies.values()].sort(
    (a, b) =>
      b.succeeded + b.failed + b.cancelled - (a.succeeded + a.failed + a.cancelled) ||
      (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0),
  );
  const earlier = file.rollups
    .map((rollup) => ({
      month: rollup.month,
      total: rollup.succeeded + rollup.failed + rollup.cancelled,
      succeeded: rollup.succeeded,
      failed: rollup.failed,
      cancelled: rollup.cancelled,
    }))
    .sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0));
  return {
    total: succeeded + failed + cancelled,
    succeeded,
    failed,
    cancelled,
    byKind,
    recent: file.outcomes.slice(0, LEARNED_LIMITS.recent),
    earlier,
  };
}

/** What the page of the settings is shown of what was learned. The parts are empty unless the document is `ready`. */
/** Why the last change could not be kept though nothing forbade it: the disk refused, or it is not known whether the file was replaced. */
export type LearnedProblem = 'write-failed' | 'unknown-outcome';

export interface LearnedView {
  state: MemoryState;
  /** The switch of the settings: off, nothing is learned (and nothing that was learned is used). */
  enabled: boolean;
  /** A private session is on: nothing is written, and nothing is forgotten either. */
  private: boolean;
  outcomes: OutcomesView;
  /** The apps and the folders that are counted. */
  usage: UsageView;
  /** What was noticed of how the user likes to have things done, and what they decided of it. */
  prefs: PrefView[];
  /** The last change could not be kept, though nothing forbade it (the disk, the sealing): what is shown may be out of date. Null until one could not, and again when one is kept. */
  problem: LearnedProblem | null;
  /** The tidying (ME-13): when it was last done, by the clock of the PC, and the lines of its log, the newest first. */
  tidy: { at: number | null; log: LogEntry[] };
  /** An older copy of the file could not be removed yet (another program has it open): it holds what was forgotten or tidied away, encrypted with the key that is still in place. */
  leftover: boolean;
  /** What is kept of the pointing out in the bar (ME-14): whether anything is, whether it is for ever, and when it comes again if it waits. */
  suggestions: SuggestionsView;
}

/** What there is to say of a browser when nothing is known of it: none is suggested. */
const NO_BROWSER: Deriving = { browserOf: () => null, browserKnown: true };

export function learnedViewOf(
  view: Pick<LearnedView, 'state' | 'enabled' | 'private'> & {
    problem?: LearnedProblem | null;
    leftover?: boolean;
  },
  file: LearnedFile,
  deriving: Deriving = NO_BROWSER,
  now: number = Date.now(),
): LearnedView {
  return {
    ...view,
    problem: view.problem ?? null,
    leftover: view.leftover ?? false,
    tidy: { at: file.consolidatedAt, log: file.log },
    outcomes: outcomesViewOf(file),
    usage: usageViewOf(usageOf(file)),
    prefs: prefsViewOf(usageOf(file), file.prefs, deriving),
    suggestions: suggestionsViewOf(file.suggestions, now),
  };
}

/** Why a request of the page was not done. */
export const LEARNED_REFUSALS = [
  'private',
  'locked',
  'damaged',
  'unavailable',
  'invalid',
  /** What was to be forgotten or decided about is not there any more. */
  'not-found',
  /** The user already kept as many decisions as are kept. */
  'full',
  /** What a browser is to be remembered as needs the memory, which is off. */
  'memory-off',
  /** Read-only mode of Guardian is on: nothing is changed now. */
  'read-only',
  /** Learning is off: nothing is tidied now, and nothing that was learned is used. */
  'off',
  /** Something was forgotten, or the switch or a private session changed, while the request waited: nothing was done. */
  'stale',
  /** The memory did not keep it (it is full, or it holds a browser already). */
  'memory-refused',
  'write-failed',
  'unknown-outcome',
] as const;
export type LearnedRefusal = (typeof LEARNED_REFUSALS)[number];

/** What a request of the page comes to: done (`leftover` says that an older copy of the file could not be removed yet), or why it was not. */
export type LearnedResult = { ok: true; leftover?: true } | { ok: false; reason: LearnedRefusal };

/** What a tidying comes to: what it did (also when that is nothing), or why it was not made. */
export type TidyResult =
  { ok: true; did: TidyDone; leftover?: true } | { ok: false; reason: LearnedRefusal };

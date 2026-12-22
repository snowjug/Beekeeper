/**
 * The tidying of what Beekeeper learned (ME-13): once a day, and when the user asks, tasks that ended long ago are folded into the totals of their month, and counters of apps, folders and
 * picks that were not used for a long time are forgotten. It is rules and numbers, and no model: it never reads, changes or forgets a memory that the user asked Beekeeper to keep (that
 * memory is another file, and no part of this touches it), and what it did is said in a log of fixed words and counts (no name, no word of what anything was about).
 *
 * Nothing is aged by the clock of the PC. A clock that is wrong (ahead after a resume, reset to a day of long ago, set by hand) must not make Beekeeper forget what the user has used, so every
 * record is as old as it is BEFORE THE NEWEST RECORD of the document: when nothing was used, nothing grows older, and a long time away forgets nothing. The clock only stamps what is new, says
 * when the last tidying was and sets the daily rhythm. A time that is later than tomorrow cannot be the newest record (no clock that is right says it), and so one that was stamped by a clock
 * that was ahead does not make the rest old once the clock is right.
 */
import { z } from 'zod';
import { TOOL_KITS } from '../agents/kits';
import type { LearnedFile, Outcome } from './learned';
import { stampOf, stampSchema } from './stamps';
import { allDifferent, appIdOf } from './usage';

const DAY = 86_400_000;

export const TIDY = {
  /** A task that ended this long before the newest record is folded into the totals of its month. */
  foldAfter: 30 * DAY,
  /** An app, a folder or a pick that was last used this long before the newest record is forgotten. */
  expireAfter: 90 * DAY,
  /** How many calendar months are kept as totals, counted back from the month of the newest record. */
  months: 24,
  /** How many lines the log keeps. */
  log: 100,
  /** The most that a total holds: it does not go past it. */
  count: 1_000_000,
  /** A day after one tidying another is due. */
  every: DAY,
  /** A time that is later than this after now is no time that a clock that is right gave. */
  slack: DAY,
  /** A tidying that does nothing and follows another by less than this writes nothing. */
  quiet: 60_000,
} as const;

/** The kinds of work that a total is kept for: the kits of the tools, and everything else as `other`. A kind is told by this list for good: it does not change with the kits. */
export const LEARNED_KINDS = [...TOOL_KITS, 'other'] as const;
export type LearnedKind = (typeof LEARNED_KINDS)[number];
const KNOWN_KINDS: ReadonlySet<string> = new Set(LEARNED_KINDS);
const isKnownKind = (kind: string): kind is LearnedKind => KNOWN_KINDS.has(kind);

/** The kinds that a task names, each of the closed list once: a name that no kit has is `other`, and two such names are one. */
export function canonicalKinds(kinds: readonly string[]): LearnedKind[] {
  const named: LearnedKind[] = [];
  for (const kind of kinds) {
    const known: LearnedKind = isKnownKind(kind) ? kind : 'other';
    if (!named.includes(known)) named.push(known);
  }
  return named;
}

const tally = z.number().int().min(0).max(TIDY.count);

const KindTotalSchema = z
  .object({
    kind: z.enum(LEARNED_KINDS),
    succeeded: tally,
    failed: tally,
    cancelled: tally,
  })
  .strict();

/** How the tasks of one month ended, and how those that tried a kind of work did: what a task becomes when it is folded. No task of its own is left in it. */
export const RollupSchema = z
  .object({
    /** The month in UTC, `YYYY-MM`. */
    month: z
      .string()
      .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/)
      .refine((month) => month >= '1970-01', { message: 'Not a month that can be kept' }),
    succeeded: tally,
    failed: tally,
    cancelled: tally,
    kinds: z.array(KindTotalSchema).max(LEARNED_KINDS.length),
  })
  .strict()
  .refine((rollup) => rollup.succeeded + rollup.failed + rollup.cancelled >= 1, {
    message: 'A month that holds no task is not kept',
  })
  .refine((rollup) => allDifferent(rollup.kinds, (total) => total.kind), {
    message: 'Two totals of one kind',
  });
export type Rollup = z.infer<typeof RollupSchema>;

/** What a tidying can do, each as one line of the log. */
export const TIDY_ACTIONS = [
  'folded',
  'expired-apps',
  'expired-picks',
  'expired-folders',
  'expired-months',
] as const;
export type TidyAction = (typeof TIDY_ACTIONS)[number];

/** One line of the log: when, what was done and how many. The words are the page's own, and no name is in it. */
export const LogEntrySchema = z
  .object({
    at: stampSchema,
    action: z.enum(TIDY_ACTIONS),
    count: z.number().int().min(1).max(TIDY.count),
  })
  .strict();
export type LogEntry = z.infer<typeof LogEntrySchema>;

/** What one tidying did, in numbers: tasks folded, apps, picks and folders forgotten, and months of totals dropped. */
export interface TidyDone {
  folded: number;
  apps: number;
  picks: number;
  folders: number;
  months: number;
}

export const NOTHING_DONE: Readonly<TidyDone> = {
  folded: 0,
  apps: 0,
  picks: 0,
  folders: 0,
  months: 0,
};

/** The month of a moment in UTC, `YYYY-MM`; a moment that cannot be kept is placed in the nearest month that can. */
export function monthOf(at: number): string {
  const date = new Date(stampOf(at));
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

const monthIndex = (month: string): number =>
  Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

const bump = (total: number): number => Math.min(TIDY.count, total + 1);

/**
 * The totals with these tasks counted in: each in the month it ended in, once in the numbers of the month and once under each kind of work that it names (a kind that no kit has is `other`,
 * once). Only the newest `TIDY.months` months are kept, and `dropped` says how many months were left out for it (the oldest, also when that is the month of a task that was just folded).
 * Nothing that is given is changed.
 */
export function foldInto(
  rollups: readonly Rollup[],
  outcomes: readonly Outcome[],
): { rollups: Rollup[]; dropped: number } {
  const months = new Map<string, Rollup>(
    rollups.map((rollup) => [
      rollup.month,
      { ...rollup, kinds: rollup.kinds.map((total) => ({ ...total })) },
    ]),
  );
  for (const outcome of outcomes) {
    const month = monthOf(outcome.at);
    const total: Rollup = months.get(month) ?? {
      month,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      kinds: [],
    };
    total[outcome.result] = bump(total[outcome.result]);
    for (const kind of canonicalKinds(outcome.kinds)) {
      let ofKind = total.kinds.find((one) => one.kind === kind);
      if (ofKind === undefined) {
        ofKind = { kind, succeeded: 0, failed: 0, cancelled: 0 };
        total.kinds.push(ofKind);
      }
      ofKind[outcome.result] = bump(ofKind[outcome.result]);
    }
    months.set(month, total);
  }
  const newestFirst = [...months.values()].sort((a, b) =>
    a.month < b.month ? 1 : a.month > b.month ? -1 : 0,
  );
  return {
    rollups: newestFirst.slice(0, TIDY.months),
    dropped: Math.max(0, newestFirst.length - TIDY.months),
  };
}

/** Whether the document holds nothing that was learned: a tidying makes no file for one. */
export function isEmptyLearned(file: LearnedFile): boolean {
  return (
    file.outcomes.length +
      file.rollups.length +
      file.apps.length +
      file.choices.length +
      file.folders.length +
      file.prefs.length +
      file.log.length ===
    0
  );
}

/** The newest time that a task or a counter holds, leaving out a time that is later than tomorrow; null when there is none. */
export function newestRecord(file: LearnedFile, now: number): number | null {
  const limit = now + TIDY.slack;
  let newest: number | null = null;
  const times = [
    ...file.outcomes.map((outcome) => outcome.at),
    ...file.apps.map((app) => app.last),
    ...file.choices.map((choice) => choice.last),
    ...file.folders.map((folder) => folder.last),
  ];
  for (const time of times) {
    if (time <= limit && (newest === null || time > newest)) newest = time;
  }
  return newest;
}

/** Whether a day has passed since what was learned was tidied (or it never was, and there is something to tidy); a tidying that is later than tomorrow is a clock that was ahead, and counts as long ago. */
export function tidyDue(file: LearnedFile, now: number): boolean {
  if (isEmptyLearned(file)) return false;
  const last = file.consolidatedAt;
  return last === null || now - last >= TIDY.every || last > now + TIDY.slack;
}

/** The log without the lines of these actions: what is forgotten leaves no line behind that tells how much of it there was. */
export function logWithout(log: readonly LogEntry[], actions: readonly TidyAction[]): LogEntry[] {
  return log.filter((line) => !actions.includes(line.action));
}

/**
 * The document tidied as of `now`, what was done, and whether there is anything to write: a document that holds nothing, and a tidying that did nothing and follows another by less than a
 * minute, leave it as it is (`changed` is false and `file` is the one that was given). Prefs, what the user decided, are never aged. Nothing that is given is changed.
 */
export function consolidate(
  file: LearnedFile,
  now: number,
): { file: LearnedFile; did: TidyDone; changed: boolean } {
  if (isEmptyLearned(file)) return { file, did: { ...NOTHING_DONE }, changed: false };
  const newest = newestRecord(file, now);
  const did: TidyDone = { ...NOTHING_DONE };
  let next: LearnedFile = file;
  if (newest !== null) {
    const foldBefore = newest - TIDY.foldAfter;
    const expireBefore = newest - TIDY.expireAfter;
    const old = file.outcomes.filter((outcome) => outcome.at < foldBefore);
    const apps = file.apps.filter((app) => app.last >= expireBefore);
    const kept = new Set(apps.map(appIdOf));
    const ofKept = file.choices.filter((choice) => kept.has(appIdOf(choice)));
    const choices = ofKept.filter((choice) => choice.last >= expireBefore);
    const folders = file.folders.filter((folder) => folder.last >= expireBefore);
    const folded = foldInto(file.rollups, old);
    const floor = monthIndex(monthOf(newest)) - (TIDY.months - 1);
    const rollups = folded.rollups.filter((rollup) => monthIndex(rollup.month) >= floor);
    did.folded = old.length;
    did.apps = file.apps.length - apps.length;
    // Every pick that goes: the old ones of the apps that are kept, and all of those of an app that is forgotten (its words are forgotten with it).
    did.picks = file.choices.length - choices.length;
    did.folders = file.folders.length - folders.length;
    did.months = folded.dropped + (folded.rollups.length - rollups.length);
    if (did.folded + did.apps + did.picks + did.folders + did.months > 0) {
      next = {
        ...file,
        outcomes: file.outcomes.filter((outcome) => outcome.at >= foldBefore),
        rollups,
        apps,
        choices,
        folders,
      };
    }
  }
  const done = did.folded + did.apps + did.picks + did.folders + did.months > 0;
  if (!done && file.consolidatedAt !== null && Math.abs(now - file.consolidatedAt) < TIDY.quiet) {
    return { file, did, changed: false };
  }
  const at = stampOf(now);
  const lines: LogEntry[] = (
    [
      ['folded', did.folded],
      ['expired-apps', did.apps],
      ['expired-picks', did.picks],
      ['expired-folders', did.folders],
      ['expired-months', did.months],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([action, count]) => ({ at, action, count }));
  return {
    file: {
      ...next,
      log: [...lines, ...file.log].slice(0, TIDY.log),
      consolidatedAt: at,
    },
    did,
    changed: true,
  };
}

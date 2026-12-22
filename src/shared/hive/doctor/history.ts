/**
 * What the doctor remembers, when the user switched that on (DO-16, ME-06): on which days a kind of problem was found, and which fix was seen to help. Only the names of the
 * rules of the doctor (a closed list), days, and for a fix the kind and the name of the program: never a figure, a path or a word of a model. Pure: what comes in and what goes out.
 */
import { z } from 'zod';
import { RULES, type RuleId } from './findings';
import { FIX_KINDS, type FixKind } from './fixes';
import { programName } from './text';

export const HISTORY_LIMITS = {
  /** The days of a kind of problem that are kept, over all kinds. */
  seen: 400,
  helped: 100,
  keepDays: 90,
  /** How far back "seen before" counts. */
  recentDays: 30,
  programChars: 60,
  fileBytes: 64 * 1024,
} as const;

export const HISTORY_VERSION = 1;

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Rule = z.enum(RULES);

const SeenSchema = z.object({ rule: Rule, day: Day }).strict();
const HelpedSchema = z
  .object({
    rule: Rule,
    kind: z.enum(FIX_KINDS),
    program: z.string().min(1).max(HISTORY_LIMITS.programChars),
    day: Day,
  })
  .strict();

export const DoctorHistorySchema = z
  .object({
    version: z.literal(HISTORY_VERSION),
    seen: z.array(SeenSchema).max(HISTORY_LIMITS.seen),
    helped: z.array(HelpedSchema).max(HISTORY_LIMITS.helped),
  })
  .strict();

export type DoctorHistory = z.infer<typeof DoctorHistorySchema>;
export type HelpedFix = z.infer<typeof HelpedSchema>;

export const emptyHistory = (): DoctorHistory => ({
  version: HISTORY_VERSION,
  seen: [],
  helped: [],
});

const two = (value: number): string => value.toString().padStart(2, '0');

/** "2026-12-22", the day of this PC. */
export function localDay(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear().toString()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** The first day that is within `days` days of now, today counted. */
function firstDayWithin(now: number, days: number): string {
  const date = new Date(now);
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - (days - 1));
  return localDay(date.getTime());
}

/** Without what is older than it is kept, and no more than the limits, the newest first to stay. */
export function pruned(history: DoctorHistory, now: number): DoctorHistory {
  const first = firstDayWithin(now, HISTORY_LIMITS.keepDays);
  const keep = <T extends { day: string }>(entries: readonly T[], most: number): T[] =>
    entries.filter((entry) => entry.day >= first).slice(-most);
  return {
    version: HISTORY_VERSION,
    seen: keep(history.seen, HISTORY_LIMITS.seen),
    helped: keep(history.helped, HISTORY_LIMITS.helped),
  };
}

/** Whether something in the history is older than it is kept. */
export function hasExpired(history: DoctorHistory, now: number): boolean {
  const first = firstDayWithin(now, HISTORY_LIMITS.keepDays);
  return [...history.seen, ...history.helped].some((entry) => entry.day < first);
}

/** The history with these kinds of problem noted for today, or null when each was noted today already. */
export function withSeen(
  history: DoctorHistory,
  rules: readonly RuleId[],
  now: number,
): DoctorHistory | null {
  const day = localDay(now);
  const known = new Set(
    history.seen.filter((entry) => entry.day === day).map((entry) => entry.rule),
  );
  const added = [...new Set(rules)]
    .filter((rule) => !known.has(rule))
    .map((rule) => ({ rule, day }));
  if (added.length === 0) return null;
  return pruned({ ...history, seen: [...history.seen, ...added] }, now);
}

/** The history with a fix that was seen to help, the newest of its kind only, or null when the program's name is not one that is kept. */
export function withHelped(
  history: DoctorHistory,
  fix: { rules: readonly RuleId[]; kind: FixKind; program: string },
  now: number,
): DoctorHistory | null {
  // The same filter as for a name that was read: a name that is not a plain one is not kept.
  const program = programName(fix.program);
  if (program === null || program.length > HISTORY_LIMITS.programChars) return null;
  const day = localDay(now);
  const added = [...new Set(fix.rules)].map((rule) => ({ rule, kind: fix.kind, program, day }));
  if (added.length === 0) return null;
  const others = history.helped.filter(
    (entry) =>
      !added.some(
        (one) =>
          one.rule === entry.rule && one.kind === entry.kind && one.program === entry.program,
      ),
  );
  return pruned({ ...history, helped: [...others, ...added] }, now);
}

/** What a rule of the doctor is called on the page of what it remembers: every rule has a name, and the compiler holds that. */
export const RULE_LABELS: Record<RuleId, string> = {
  'memory-full': 'Memory almost full',
  'cpu-busy': 'Processor very busy',
  'disk-low': 'A drive running out of room',
  'restart-due': 'A restart long overdue',
  'net-offline': 'No network connection',
  'net-no-address': 'No address from the network',
  'net-no-internet': 'No internet',
  'net-no-dns': 'No name server',
  'net-proxy': 'A proxy in the way',
  'net-link-slow': 'A slow network link',
  'net-portal': 'A sign-in page in the way',
  'net-router-silent': 'The router not answering',
  'net-dns-failing': 'Names that could not be looked up',
  'net-web-failed': 'The internet not reached',
  'net-slow': 'A slow connection',
  'net-verdict-differs': 'Windows and the test disagreeing about the internet',
  'ev-unexpected-shutdown': 'Shutdowns without warning',
  'ev-bugcheck': 'Blue screens',
  'ev-disk-failing': 'A drive reporting errors',
  'ev-disk-retries': 'A drive having to retry',
  'ev-hardware-errors': 'Hardware errors',
  'ev-hardware-corrected': 'Corrected hardware errors',
  'ev-display-reset': 'The graphics driver reset',
  'ev-low-memory': 'Windows short of memory',
  'ev-cpu-limited': 'The processor held back',
  'ev-update-failing': 'Windows updates failing',
  'startup-many': 'Many programs starting with Windows',
  'startup-optional': 'An optional program starting with Windows',
  'sv-core': 'A core service of Windows not running',
  'sv-stopped': 'A service that stopped',
  'sv-disabled': 'A service switched off',
  'sv-dependency': 'A service whose helper is switched off',
  'sv-failures': 'Services of Windows failing',
  'sv-failures-other': 'Other services failing',
  'ap-crashes': 'A program that keeps crashing',
  'ap-hangs': 'A program that keeps freezing',
  'ap-many': 'Many programs failing',
  'bg-unusual': 'A program running from a Temp or Downloads folder',
  'bg-heavy': 'A program in the background using a lot',
  'bg-running': 'Programs running in the background',
  'trend-memory': 'Memory often almost full',
  'trend-cpu': 'The processor often busy',
  'trend-disk': 'The drive of Windows filling up',
  'disk-busy': 'A drive very busy',
  'gpu-busy': 'The graphics processor very busy',
};

export interface RememberedProblem {
  label: string;
  /** On how many days of the time that is kept a check found it. */
  days: number;
  lastDay: string;
}

/** What is remembered of the kinds of problem, for the page: the last found first. */
export function remembered(history: DoctorHistory, now: number): RememberedProblem[] {
  const oldest = firstDayWithin(now, HISTORY_LIMITS.keepDays);
  const found = new Map<RuleId, Set<string>>();
  for (const { rule, day } of history.seen) {
    if (day < oldest) continue;
    const days = found.get(rule) ?? new Set<string>();
    days.add(day);
    found.set(rule, days);
  }
  return [...found]
    .map(([rule, days]) => ({
      label: RULE_LABELS[rule],
      days: days.size,
      lastDay: [...days].sort().at(-1) ?? '',
    }))
    .sort((a, b) => b.lastDay.localeCompare(a.lastDay) || a.label.localeCompare(b.label));
}

/** What is remembered of a fix that was seen to help, for the page. */
export interface RememberedHelp {
  label: string;
  program: string;
  /** The program was forced to close (and not asked). */
  forced: boolean;
  day: string;
}

/** The fixes that were seen to help, for the page: the last first. */
export function helpedFixes(history: DoctorHistory, now: number): RememberedHelp[] {
  const oldest = firstDayWithin(now, HISTORY_LIMITS.keepDays);
  return history.helped
    .filter((entry) => entry.day >= oldest)
    .map((entry) => ({
      label: RULE_LABELS[entry.rule],
      program: entry.program,
      forced: entry.kind === 'force-close-app',
      day: entry.day,
    }))
    .reverse()
    .sort((a, b) => b.day.localeCompare(a.day));
}

/** How long before today a day was, in words. */
export function daysAgo(day: string, now: number): string {
  const noon = (value: string): number => new Date(`${value}T12:00:00`).getTime();
  const days = Math.round((noon(localDay(now)) - noon(day)) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days.toString()} days ago`;
}

/** What is remembered of a kind of problem: on how many other days of the last month it was found, and the last fix that helped with it. */
export function recall(
  history: DoctorHistory,
  rule: RuleId,
  now: number,
): { otherDays: number; helped: HelpedFix | null } {
  const today = localDay(now);
  const first = firstDayWithin(now, HISTORY_LIMITS.recentDays);
  const days = new Set(
    history.seen
      .filter((entry) => entry.rule === rule && entry.day >= first && entry.day < today)
      .map((entry) => entry.day),
  );
  const oldest = firstDayWithin(now, HISTORY_LIMITS.keepDays);
  const helped = history.helped.filter((entry) => entry.rule === rule && entry.day >= oldest);
  return { otherDays: days.size, helped: helped.at(-1) ?? null };
}

/**
 * When a recurring offer of a workflow is due: the SCHEDULE, as data that is read strictly, and the arithmetic of its times. This file is pure (no Node, no clock of
 * its own, no timer): the time is an argument, and so is the zone, so that what it says is the same on every machine and in every test.
 *
 * What a schedule is, and why:
 * - Three kinds, all of the clock: `daily` at a time of the day, `weekly` on some days at a time of the day, and `every` N minutes (5 to 1440). There is no trigger
 *   that watches a file or a window. A schedule says WHEN an offer is due; what an offer is, and what a click on it starts, is the business of the main process.
 * - The time of the day is the time on the clock of a zone (an IANA name, handed in: the zone of the machine is never read). A time that the clock skips (the gap of the
 *   spring: 02:30 on the day that 02:00 jumps to 03:00) is due at the first instant after the gap; a time that the clock lives twice (the fold of the autumn) is due once, at
 *   its first pass. An `every` schedule counts real minutes, not the minutes of a clock: its times are the minutes that are a multiple of N since 1970-01-01T00:00Z, so
 *   that asking again at any moment gives the same next time (a re-arm never moves it) and two offers are always exactly N minutes apart. The grid is the one of UTC, not of
 *   the clock of the zone: in a zone that is half an hour off UTC, "every 60 minutes" comes at the half hours.
 * - A problem is a code from a closed list, one for the field that is wrong, and it never repeats what was sent: a schedule may have been made out of a page of text.
 */
import { z } from 'zod';

export const SCHEDULE_LIMITS = {
  /** How many schedules there may be. */
  schedules: 20,
  /** The fewest and the most minutes between two offers of an `every` schedule. */
  everyMin: 5,
  everyMax: 1440,
  /** The longest id of a schedule and of the workflow that it is for. */
  idChars: 40,
} as const;

export interface ScheduleBase {
  /** What the scheduler and the page call the schedule by: letters, digits, `_` and `-`. Two offers that are due at the same minute are made in the order of these. */
  readonly id: string;
  /** The workflow that is offered, by the id that the store gives it. */
  readonly workflowId: string;
  /** The user has put this one on hold: it is kept, and the scheduler never offers it. */
  readonly paused: boolean;
}
export interface DailySchedule extends ScheduleBase {
  readonly kind: 'daily';
  /** The time of the day on the clock of the zone: `HH:MM`, 24 hours. */
  readonly at: string;
}
export interface WeeklySchedule extends ScheduleBase {
  readonly kind: 'weekly';
  readonly at: string;
  /** The days of the week, as the language numbers them (0 is Sunday, 6 is Saturday): at least one, sorted, each once. */
  readonly days: readonly number[];
}
export interface EverySchedule extends ScheduleBase {
  readonly kind: 'every';
  /** The minutes between two offers, whole, from `everyMin` to `everyMax`. */
  readonly every: number;
}
export type Schedule = DailySchedule | WeeklySchedule | EverySchedule;

/** Everything that can be wrong with a schedule, as a closed list: one code for the field that is wrong. */
export const SCHEDULE_PROBLEMS = [
  'not-an-object',
  'unknown-field',
  'bad-id',
  'bad-workflow',
  'bad-kind',
  'bad-time',
  'bad-days',
  'bad-every',
  'bad-paused',
] as const;
export type ScheduleProblem = (typeof SCHEDULE_PROBLEMS)[number];

/** What can be wrong with a list of schedules: a problem of an entry, or of the list. */
export const SCHEDULE_LIST_PROBLEMS = [
  ...SCHEDULE_PROBLEMS,
  'not-a-list',
  'too-many',
  'duplicate-id',
] as const;
export type ScheduleListProblem = (typeof SCHEDULE_LIST_PROBLEMS)[number];

export type ParsedSchedule =
  | { readonly ok: true; readonly schedule: Schedule }
  | { readonly ok: false; readonly problem: ScheduleProblem };

export type ParsedScheduleList =
  | { readonly ok: true; readonly schedules: readonly Schedule[] }
  | {
      readonly ok: false;
      readonly problem: ScheduleListProblem;
      /** The place of the entry that is at fault (a number, never a word that was sent), or null when it is the list. */
      readonly index: number | null;
    };

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** The times that the arithmetic answers for: before 1900 the clocks of the zones were of another kind, and after 2200 nobody asks. */
const EARLIEST = Date.UTC(1900, 0, 1);
const LATEST = Date.UTC(2200, 0, 1);
/** How many dates the next time is looked for on: the date of `after` and the seven that follow it (a weekly schedule of one day that has passed today is due in a week). */
const DATES_LOOKED_AT = 8;

const ID = new RegExp(`^[A-Za-z0-9_-]{1,${String(SCHEDULE_LIMITS.idChars)}}$`);
const TIME_OF_DAY = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const idSchema = z.string().regex(ID);
const atSchema = z.string().regex(TIME_OF_DAY);
const daysSchema = z
  .array(z.number().int().min(0).max(6))
  .min(1)
  .refine((days) => new Set(days).size === days.length)
  .transform((days) => [...days].sort((a, b) => a - b));
const common = {
  id: idSchema,
  workflowId: idSchema,
  paused: z.boolean().default(false),
};

/** The schedule as a zod schema, for the contract of a window: strict at every level, and what it gives is in the order of the days. */
export const scheduleSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, kind: z.literal('daily'), at: atSchema }),
  z.strictObject({ ...common, kind: z.literal('weekly'), at: atSchema, days: daysSchema }),
  z.strictObject({
    ...common,
    kind: z.literal('every'),
    every: z.number().int().min(SCHEDULE_LIMITS.everyMin).max(SCHEDULE_LIMITS.everyMax),
  }),
]);

/** When a workflow is offered, as the page sends it and as it is kept: a time of each day, or of some days of the week, and no ids (LE-07). */
export const scheduleRuleSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('daily'), at: atSchema }),
  z.strictObject({ kind: z.literal('weekly'), at: atSchema, days: daysSchema }),
]);
export type ScheduleRule = z.infer<typeof scheduleRuleSchema>;

/** Which code a field that is wrong is reported as; a fault of the shape (an unknown field) comes first, then the fields in the order of a schedule. */
const PROBLEM_OF_FIELD: Readonly<Record<string, ScheduleProblem>> = {
  id: 'bad-id',
  workflowId: 'bad-workflow',
  kind: 'bad-kind',
  at: 'bad-time',
  days: 'bad-days',
  every: 'bad-every',
  paused: 'bad-paused',
};

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function problemOf(issues: z.ZodError['issues']): ScheduleProblem {
  const found = new Set<ScheduleProblem>();
  for (const issue of issues) {
    if (issue.code === 'unrecognized_keys') {
      found.add('unknown-field');
      continue;
    }
    const field = issue.path[0];
    const code = typeof field === 'string' ? PROBLEM_OF_FIELD[field] : undefined;
    found.add(code ?? 'not-an-object');
  }
  return SCHEDULE_PROBLEMS.find((code) => found.has(code)) ?? 'not-an-object';
}

/**
 * Reads a schedule that nobody vouches for (a file, a message from a window). What is kept is a COPY, frozen, in the order of the days; a schedule that is not within the
 * limits is not kept at all, and what is said of it is one code.
 */
export function parseSchedule(input: unknown): ParsedSchedule {
  if (!isPlainObject(input)) return { ok: false, problem: 'not-an-object' };
  try {
    const result = scheduleSchema.safeParse(input);
    if (!result.success) return { ok: false, problem: problemOf(result.error.issues) };
    const schedule: Schedule =
      result.data.kind === 'weekly'
        ? { ...result.data, days: Object.freeze([...result.data.days]) }
        : result.data;
    return { ok: true, schedule: Object.freeze(schedule) };
  } catch {
    // An object whose fields cannot be read (a getter that throws): it is not a schedule, and what it threw is not said.
    return { ok: false, problem: 'not-an-object' };
  }
}

/** Reads a list of schedules: at most `SCHEDULE_LIMITS.schedules`, each valid, no id twice. The size is checked before any entry is read. */
export function parseScheduleList(input: unknown): ParsedScheduleList {
  if (!Array.isArray(input)) return { ok: false, problem: 'not-a-list', index: null };
  if (input.length > SCHEDULE_LIMITS.schedules) {
    return { ok: false, problem: 'too-many', index: null };
  }
  const entries: readonly unknown[] = input;
  const schedules: Schedule[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < entries.length; index += 1) {
    const parsed = parseSchedule(entries[index]);
    if (!parsed.ok) return { ok: false, problem: parsed.problem, index };
    if (ids.has(parsed.schedule.id)) return { ok: false, problem: 'duplicate-id', index };
    ids.add(parsed.schedule.id);
    schedules.push(parsed.schedule);
  }
  return { ok: true, schedules };
}

// --- The words ------------------------------------------------------------------------------------------------------------------------------------------------

function timeInWords(at: string): string {
  return `${String(Number(at.slice(0, 2)))}:${at.slice(3, 5)}`;
}

function listInWords(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;
}

/**
 * The schedule in fixed words: "every day at 8:00", "on Monday and Friday at 8:00", "every 30 minutes". Only the words of the schedule: never a word of the workflow that it is
 * for (the page names that), and one fixed phrase for what is not a schedule.
 */
export function describeSchedule(schedule: Schedule): string {
  const parsed = parseSchedule(schedule);
  if (!parsed.ok) return 'a schedule that is not valid';
  const read = parsed.schedule;
  if (read.kind === 'every') return `every ${String(read.every)} minutes`;
  const time = timeInWords(read.at);
  if (read.kind === 'daily' || read.days.length === WEEKDAYS.length) return `every day at ${time}`;
  const names = read.days.map((day) => WEEKDAYS[day] ?? '');
  return `on ${listInWords(names)} at ${time}`;
}

// --- The arithmetic of the clock ------------------------------------------------------------------------------------------------------------------------------

/** The reader of the clock of a zone, or null when the language does not know the zone (a zone that is not a text would be read as the zone of the machine, which is never wanted). */
function clockOf(zone: unknown): Intl.DateTimeFormat | null {
  if (typeof zone !== 'string') return null;
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
  } catch {
    return null;
  }
}

/** What the clock of the zone shows at an instant, as the milliseconds that the date and the time make when they are read as UTC (a "wall" time, 1970-based). */
function wallAt(clock: Intl.DateTimeFormat, at: number): number {
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of clock.formatToParts(at)) {
    const value = Number(part.value);
    if (part.type === 'year') year = value;
    else if (part.type === 'month') month = value;
    else if (part.type === 'day') day = value;
    else if (part.type === 'hour') hour = value;
    else if (part.type === 'minute') minute = value;
    else if (part.type === 'second') second = value;
  }
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

function offsetAt(clock: Intl.DateTimeFormat, at: number): number {
  return wallAt(clock, at) - Math.floor(at / 1000) * 1000;
}

/**
 * The first instant at which the clock of the zone shows `wall` or, when it never shows it (the clock jumped over it), the first instant after the jump; when it shows it
 * twice (the clock went back), the first of the two. `wall` is a time of the clock read as UTC.
 */
function instantAtWall(clock: Intl.DateTimeFormat, wall: number): number {
  const offsetBefore = offsetAt(clock, wall - DAY);
  const offsetAfter = offsetAt(clock, wall + DAY);
  const early = wall - Math.max(offsetBefore, offsetAfter);
  const late = wall - Math.min(offsetBefore, offsetAfter);
  const candidates = [
    ...(offsetAt(clock, early) === wall - early ? [early] : []),
    ...(offsetAt(clock, late) === wall - late ? [late] : []),
  ];
  const first = candidates[0];
  if (first !== undefined) return first;
  // The clock jumped over the time: the answer is the instant of the jump, the first at which the offset is not what it was.
  const offsetFrom = offsetAt(clock, early);
  let low = Math.floor(early / 1000) * 1000;
  let high = Math.ceil(late / 1000) * 1000;
  while (high - low > 1000) {
    const middle = low + Math.floor((high - low) / 2000) * 1000;
    if (offsetAt(clock, middle) === offsetFrom) low = middle;
    else high = middle;
  }
  return high;
}

/** The time of day `HH:MM` as milliseconds after midnight. */
function msOfDay(time: string): number {
  return (Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))) * MINUTE;
}

/**
 * The instant at which the clock of the zone `to` shows the time of day `time` (`HH:MM`) of the day that the clock of the zone `from` showed at `at`, or null when a zone is not one that the language knows. It is
 * the time that was asked for, and not what the old clock showed at `at`: a time that a clock skips is due at the jump, as a later time. `days` are the weekdays (0 for Sunday) of a weekly time, null for every day.
 */
export function atTimeOnThatDay(
  at: number,
  time: string,
  from: string,
  to: string,
  days: readonly number[] | null = null,
): number | null {
  const left = clockOf(from);
  const right = clockOf(to);
  if (left === null || right === null) return null;
  const timeOfDay = msOfDay(time);
  let date = Math.floor(wallAt(left, at) / DAY) * DAY;
  const dueOn = (day: number): boolean => instantAtWall(left, day + timeOfDay) === at;
  // A time that is not due on its own date was skipped at the end of the day before, and is that day's. One that a whole skipped day shares with the date after it
  // is the earlier one's when that day is chosen.
  if (
    !dueOn(date) ||
    (dueOn(date - DAY) && (days?.includes(new Date(date - DAY).getUTCDay()) ?? true))
  ) {
    date -= DAY;
  }
  return instantAtWall(right, date + timeOfDay);
}

/**
 * The first instant strictly after `after` (epoch milliseconds) at which the schedule is due, for the clock of the zone, or null when there is none: the schedule is not valid
 * (a copy is read again here, so that a list that was never checked cannot make an offer storm), the zone is not one that the language knows, or `after` is not a time
 * between 1900 and 2200. It always gives a whole minute. A `paused` schedule is still given its times: it is the scheduler that does not offer them.
 */
export function nextDue(schedule: Schedule, after: number, timeZone: string): number | null {
  const parsed = parseSchedule(schedule);
  if (!parsed.ok) return null;
  if (typeof after !== 'number' || !Number.isFinite(after) || after < EARLIEST || after > LATEST) {
    return null;
  }
  const clock = clockOf(timeZone);
  if (clock === null) return null;
  const read = parsed.schedule;
  if (read.kind === 'every') {
    const step = read.every * MINUTE;
    return (Math.floor(after / step) + 1) * step;
  }
  const timeOfDay = msOfDay(read.at);
  const days = read.kind === 'weekly' ? read.days : null;
  const firstDate = Math.floor(wallAt(clock, after) / DAY) * DAY;
  for (let count = 0; count < DATES_LOOKED_AT; count += 1) {
    const date = firstDate + count * DAY;
    if (days !== null && !days.includes(new Date(date).getUTCDay())) continue;
    const due = instantAtWall(clock, date + timeOfDay);
    if (due > after) return due;
  }
  return null;
}

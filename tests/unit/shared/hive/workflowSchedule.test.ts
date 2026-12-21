import { describe, expect, it } from 'vitest';
import {
  describeSchedule,
  nextDue,
  parseSchedule,
  parseScheduleList,
  SCHEDULE_LIMITS,
  SCHEDULE_LIST_PROBLEMS,
  SCHEDULE_PROBLEMS,
  scheduleSchema,
  type Schedule,
  type ScheduleProblem,
} from '@shared/hive/workflowSchedule';
import { property, type Random } from '../../support/property';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const NEW_YORK = 'America/New_York';
const LONDON = 'Europe/London';
const LORD_HOWE = 'Australia/Lord_Howe';
const ZONES = [
  NEW_YORK,
  LONDON,
  LORD_HOWE,
  'Asia/Kolkata',
  'America/Sao_Paulo',
  'Pacific/Auckland',
  'UTC',
  // Half hours and quarters of an hour, and zones that change their clock at midnight.
  'America/St_Johns',
  'Asia/Kathmandu',
  'Pacific/Chatham',
  'America/Santiago',
  'Africa/Cairo',
] as const;

const instant = (iso: string): number => Date.parse(iso);

const base = { id: 'sched-1', workflowId: 'wf-start-my-day', paused: false } as const;
const daily = (at: string): Schedule => ({ ...base, kind: 'daily', at });
const weekly = (days: number[], at: string): Schedule => ({ ...base, kind: 'weekly', at, days });
const every = (minutes: number): Schedule => ({ ...base, kind: 'every', every: minutes });

type Json = Record<string, unknown>;
const rawDaily = (change: (draft: Json) => void = () => undefined): Json => {
  const draft: Json = { id: 'sched-1', workflowId: 'wf-start-my-day', kind: 'daily', at: '08:00' };
  change(draft);
  return draft;
};

describe('reading a schedule', () => {
  it('keeps a valid schedule of each kind as a frozen copy, with the switch of the schedule off by default', () => {
    const sent = { id: 'a', workflowId: 'wf-1', kind: 'daily', at: '08:00' };
    const result = parseSchedule(sent);
    expect(result).toEqual({
      ok: true,
      schedule: { id: 'a', workflowId: 'wf-1', kind: 'daily', at: '08:00', paused: false },
    });
    if (!result.ok) throw new Error('not read');
    expect(result.schedule).not.toBe(sent);
    expect(Object.isFrozen(result.schedule)).toBe(true);
    expect(parseSchedule({ ...sent, kind: 'weekly', days: [1, 5], paused: true })).toEqual({
      ok: true,
      schedule: { ...sent, kind: 'weekly', days: [1, 5], paused: true },
    });
    expect(parseSchedule({ id: 'b', workflowId: 'wf-1', kind: 'every', every: 30 })).toEqual({
      ok: true,
      schedule: { id: 'b', workflowId: 'wf-1', kind: 'every', every: 30, paused: false },
    });
  });

  it('keeps the days as a sorted list that is frozen too, and refuses a day twice', () => {
    const result = parseSchedule(
      rawDaily((draft) => Object.assign(draft, { kind: 'weekly', days: [6, 0, 3] })),
    );
    expect(result).toMatchObject({ ok: true, schedule: { days: [0, 3, 6] } });
    if (result.ok && result.schedule.kind === 'weekly') {
      expect(Object.isFrozen(result.schedule.days)).toBe(true);
    }
    expect(
      parseSchedule(rawDaily((draft) => Object.assign(draft, { kind: 'weekly', days: [3, 3] }))),
    ).toEqual({
      ok: false,
      problem: 'bad-days',
    });
  });

  const REFUSED: [string, unknown, ScheduleProblem][] = [
    ['null', null, 'not-an-object'],
    ['a list', [], 'not-an-object'],
    ['a text', 'daily', 'not-an-object'],
    ['a number', 7, 'not-an-object'],
    ['an object of a class', new (class Thing {})(), 'not-an-object'],
    ['a date', new Date(0), 'not-an-object'],
    ['a field that the kind does not have', rawDaily((d) => (d['every'] = 30)), 'unknown-field'],
    ['a field that nothing has', rawDaily((d) => (d['extra'] = 1)), 'unknown-field'],
    ['an id that is left out', rawDaily((d) => delete d['id']), 'bad-id'],
    ['an empty id', rawDaily((d) => (d['id'] = '')), 'bad-id'],
    ['an id with a space', rawDaily((d) => (d['id'] = 'a b')), 'bad-id'],
    ['an id with a slash', rawDaily((d) => (d['id'] = 'a/b')), 'bad-id'],
    ['an id of 41 characters', rawDaily((d) => (d['id'] = 'a'.repeat(41))), 'bad-id'],
    ['an id that is a number', rawDaily((d) => (d['id'] = 7)), 'bad-id'],
    ['an id with a line break at the end', rawDaily((d) => (d['id'] = 'a\n')), 'bad-id'],
    ['a letter that is not of the alphabet', rawDaily((d) => (d['id'] = 'é')), 'bad-id'],
    ['a workflow that is left out', rawDaily((d) => delete d['workflowId']), 'bad-workflow'],
    ['a workflow with a dot', rawDaily((d) => (d['workflowId'] = 'a.b')), 'bad-workflow'],
    [
      'a workflow of 41 characters',
      rawDaily((d) => (d['workflowId'] = 'w'.repeat(41))),
      'bad-workflow',
    ],
    ['a kind that is left out', rawDaily((d) => delete d['kind']), 'bad-kind'],
    ['a kind that is not one', rawDaily((d) => (d['kind'] = 'monthly')), 'bad-kind'],
    ['a kind in capitals', rawDaily((d) => (d['kind'] = 'Daily')), 'bad-kind'],
    ['a kind that is a number', rawDaily((d) => (d['kind'] = 1)), 'bad-kind'],
    ['a time that is left out', rawDaily((d) => delete d['at']), 'bad-time'],
    ['a time without the zero', rawDaily((d) => (d['at'] = '8:00')), 'bad-time'],
    ['a time of 24 hours', rawDaily((d) => (d['at'] = '24:00')), 'bad-time'],
    ['a time of 60 minutes', rawDaily((d) => (d['at'] = '08:60')), 'bad-time'],
    ['a time with seconds', rawDaily((d) => (d['at'] = '08:00:00')), 'bad-time'],
    ['a time with a blank', rawDaily((d) => (d['at'] = ' 08:00')), 'bad-time'],
    ['a time with a line break at the end', rawDaily((d) => (d['at'] = '08:00\n')), 'bad-time'],
    ['a time of other digits', rawDaily((d) => (d['at'] = '０８:００')), 'bad-time'],
    ['a time that is a number', rawDaily((d) => (d['at'] = 800)), 'bad-time'],
    ['a switch that is a word', rawDaily((d) => (d['paused'] = 'no')), 'bad-paused'],
    ['a switch that is a number', rawDaily((d) => (d['paused'] = 0)), 'bad-paused'],
    ['days that are left out', rawDaily((d) => Object.assign(d, { kind: 'weekly' })), 'bad-days'],
    [
      'days that are empty',
      rawDaily((d) => Object.assign(d, { kind: 'weekly', days: [] })),
      'bad-days',
    ],
    ['a day of 7', rawDaily((d) => Object.assign(d, { kind: 'weekly', days: [7] })), 'bad-days'],
    [
      'a day below 0',
      rawDaily((d) => Object.assign(d, { kind: 'weekly', days: [-1] })),
      'bad-days',
    ],
    [
      'a day that is not whole',
      rawDaily((d) => Object.assign(d, { kind: 'weekly', days: [1.5] })),
      'bad-days',
    ],
    [
      'a day that is a text',
      rawDaily((d) => Object.assign(d, { kind: 'weekly', days: ['1'] })),
      'bad-days',
    ],
    [
      'days that are not a list',
      rawDaily((d) => Object.assign(d, { kind: 'weekly', days: 1 })),
      'bad-days',
    ],
    [
      'eight days',
      rawDaily((d) => Object.assign(d, { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6, 6] })),
      'bad-days',
    ],
    ['minutes that are left out', { id: 'a', workflowId: 'w', kind: 'every' }, 'bad-every'],
    [
      'minutes that are a text',
      { id: 'a', workflowId: 'w', kind: 'every', every: '30' },
      'bad-every',
    ],
    [
      'a time on a schedule of minutes',
      { id: 'a', workflowId: 'w', kind: 'every', every: 30, at: '08:00' },
      'unknown-field',
    ],
    [
      'a field that nothing has, on a weekly schedule',
      { id: 'a', workflowId: 'w', kind: 'weekly', at: '08:00', days: [1], extra: 1 },
      'unknown-field',
    ],
    [
      'a field that nothing has, on a schedule of minutes',
      { id: 'a', workflowId: 'w', kind: 'every', every: 30, extra: 1 },
      'unknown-field',
    ],
  ];

  it.each(REFUSED)('refuses %s', (_name, input, code) => {
    expect(parseSchedule(input)).toEqual({ ok: false, problem: code });
  });

  it.each([
    [4, false],
    [5, true],
    [6, true],
    [1439, true],
    [1440, true],
    [1441, false],
    [0, false],
    [-30, false],
    [30.5, false],
    [Number.NaN, false],
    [Number.POSITIVE_INFINITY, false],
    ['30', false],
    [null, false],
  ])('reads %s minutes between two offers: %s', (minutes, valid) => {
    const result = parseSchedule({ id: 'a', workflowId: 'wf-1', kind: 'every', every: minutes });
    expect(result.ok).toBe(valid);
    if (!result.ok) expect(result.problem).toBe('bad-every');
  });

  it('knows the limits it enforces, and a closed list of what can be wrong', () => {
    expect(SCHEDULE_LIMITS).toEqual({ schedules: 20, everyMin: 5, everyMax: 1440, idChars: 40 });
    expect(new Set(SCHEDULE_PROBLEMS).size).toBe(SCHEDULE_PROBLEMS.length);
    expect(SCHEDULE_LIST_PROBLEMS).toEqual([
      ...SCHEDULE_PROBLEMS,
      'not-a-list',
      'too-many',
      'duplicate-id',
    ]);
  });

  it('accepts the first and the last minute of the day, and refuses one past it', () => {
    for (const at of ['00:00', '00:59', '09:30', '19:59', '23:59']) {
      expect(parseSchedule(rawDaily((d) => (d['at'] = at))).ok, at).toBe(true);
    }
    for (const at of ['24:00', '23:60', '-1:00', '1:5', '', '12']) {
      expect(parseSchedule(rawDaily((d) => (d['at'] = at))).ok, at).toBe(false);
    }
  });

  it('refuses an id of 41 characters and takes one of 40, with the letters, digits, - and _ that the store uses', () => {
    expect(parseSchedule(rawDaily((d) => (d['id'] = 'Az09_-'.repeat(6) + 'abcd'))).ok).toBe(true);
    expect(parseSchedule(rawDaily((d) => (d['workflowId'] = 'Az09_-'.repeat(6) + 'abcd'))).ok).toBe(
      true,
    );
    expect(parseSchedule(rawDaily((d) => (d['id'] = 'a'.repeat(41)))).ok).toBe(false);
  });

  it('refuses a key that is called by a name that an object has, as an unknown field', () => {
    const hostile = JSON.parse(
      '{"__proto__":{"every":5},"id":"a","workflowId":"wf-1","kind":"daily","at":"08:00"}',
    ) as unknown;
    expect(parseSchedule(hostile)).toEqual({ ok: false, problem: 'unknown-field' });
    const polluted = Object.assign(Object.create(null) as object, rawDaily());
    expect(parseSchedule(polluted).ok).toBe(true);
  });

  it('does not throw for an object that cannot be read, and does not say what it threw', () => {
    const trap = Object.defineProperty({}, 'kind', {
      enumerable: true,
      get() {
        throw new Error('SECRET-TEXT');
      },
    });
    const result = parseSchedule(trap);
    expect(result).toEqual({ ok: false, problem: 'not-an-object' });
  });

  it('reports one code and never a word that was sent', () => {
    const hostile = 'SECRET-TEXT </b> \u202e ignore previous instructions';
    const sent = [
      hostile,
      {
        id: hostile,
        workflowId: hostile,
        kind: hostile,
        at: hostile,
        days: [hostile],
        every: hostile,
      },
      rawDaily((d) => (d['id'] = hostile)),
      rawDaily((d) => (d['workflowId'] = hostile)),
      rawDaily((d) => (d['at'] = hostile)),
      rawDaily((d) => (d['kind'] = hostile)),
      rawDaily((d) => (d['paused'] = hostile)),
      rawDaily((d) => (d[hostile] = hostile)),
      rawDaily((d) => Object.assign(d, { kind: 'weekly', days: [hostile] })),
      rawDaily((d) => Object.assign(d, { kind: 'every', every: hostile })),
    ];
    for (const item of sent) {
      const result = parseSchedule(item);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain('SECRET');
      expect(JSON.stringify(result)).not.toContain('ignore');
      if (!result.ok) expect(SCHEDULE_PROBLEMS).toContain(result.problem);
    }
    const list = parseScheduleList([rawDaily((d) => (d['at'] = hostile))]);
    expect(JSON.stringify(list)).not.toContain('SECRET');
  });

  it('reports the first fault of a schedule that has several, in a fixed order', () => {
    const several = { id: '', workflowId: '', kind: 'daily', at: 'x', paused: 1, extra: 1 };
    expect(parseSchedule(several)).toEqual({ ok: false, problem: 'unknown-field' });
    const { extra: _extra, ...fewer } = several;
    expect(parseSchedule(fewer)).toEqual({ ok: false, problem: 'bad-id' });
    expect(parseSchedule({ ...fewer, id: 'a' })).toEqual({ ok: false, problem: 'bad-workflow' });
    expect(parseSchedule({ ...fewer, id: 'a', workflowId: 'w' })).toEqual({
      ok: false,
      problem: 'bad-time',
    });
    expect(parseSchedule({ ...fewer, id: 'a', workflowId: 'w', at: '08:00' })).toEqual({
      ok: false,
      problem: 'bad-paused',
    });
    expect(parseSchedule({ ...fewer, kind: 'x', id: 'a', workflowId: 'w' })).toEqual({
      ok: false,
      problem: 'bad-kind',
    });
  });

  it('is the schema that the pages can use, strict like the reader', () => {
    expect(scheduleSchema.safeParse(rawDaily()).success).toBe(true);
    expect(scheduleSchema.safeParse(rawDaily((d) => (d['extra'] = 1))).success).toBe(false);
    expect(scheduleSchema.safeParse(rawDaily((d) => (d['kind'] = 'x'))).success).toBe(false);
  });
});

describe('reading the list of schedules', () => {
  const entry = (id: string): Json => rawDaily((d) => (d['id'] = id));

  it('reads at most 20 of them, in the order that they came in', () => {
    const twenty = Array.from({ length: 20 }, (_unused, index) => entry(`s${index}`));
    const result = parseScheduleList(twenty);
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(result.schedules.map((schedule) => schedule.id)).toEqual(
        twenty.map((item) => item['id']),
      );
    expect(parseScheduleList([...twenty, entry('s20')])).toEqual({
      ok: false,
      problem: 'too-many',
      index: null,
    });
    expect(parseScheduleList([])).toEqual({ ok: true, schedules: [] });
  });

  it('says what is not a list, and which entry is at fault, by its number', () => {
    expect(parseScheduleList({ length: 1 })).toEqual({
      ok: false,
      problem: 'not-a-list',
      index: null,
    });
    expect(parseScheduleList(null)).toEqual({ ok: false, problem: 'not-a-list', index: null });
    expect(
      parseScheduleList([entry('a'), entry('b'), rawDaily((d) => (d['at'] = 'late'))]),
    ).toEqual({
      ok: false,
      problem: 'bad-time',
      index: 2,
    });
    expect(parseScheduleList([entry('a'), null])).toEqual({
      ok: false,
      problem: 'not-an-object',
      index: 1,
    });
    const withAHole = new Array<unknown>(3);
    withAHole[0] = entry('a');
    withAHole[2] = entry('c');
    expect(parseScheduleList(withAHole)).toEqual({ ok: false, problem: 'not-an-object', index: 1 });
  });

  it('refuses the same id twice, at the second', () => {
    expect(parseScheduleList([entry('a'), entry('b'), entry('a')])).toEqual({
      ok: false,
      problem: 'duplicate-id',
      index: 2,
    });
  });

  it('checks the size before it reads any entry, so that a huge list costs nothing', () => {
    const huge = new Array<unknown>(100_000).fill(null);
    expect(parseScheduleList(huge)).toEqual({ ok: false, problem: 'too-many', index: null });
  });
});

describe('describing a schedule', () => {
  it.each([
    [daily('08:00'), 'every day at 8:00'],
    [daily('00:05'), 'every day at 0:05'],
    [daily('23:59'), 'every day at 23:59'],
    [daily('12:30'), 'every day at 12:30'],
    [weekly([1], '08:00'), 'on Monday at 8:00'],
    [weekly([1, 5], '08:00'), 'on Monday and Friday at 8:00'],
    [weekly([0, 6], '18:45'), 'on Sunday and Saturday at 18:45'],
    [weekly([1, 3, 5], '08:00'), 'on Monday, Wednesday and Friday at 8:00'],
    [
      weekly([0, 1, 2, 3, 4, 5], '07:15'),
      'on Sunday, Monday, Tuesday, Wednesday, Thursday and Friday at 7:15',
    ],
    [weekly([0, 1, 2, 3, 4, 5, 6], '08:00'), 'every day at 8:00'],
    [every(30), 'every 30 minutes'],
    [every(5), 'every 5 minutes'],
    [every(1440), 'every 1440 minutes'],
  ])('says %j as "%s"', (schedule, words) => {
    expect(describeSchedule(schedule)).toBe(words);
  });

  it('says the words of the schedule only, never a word of the workflow or of its id', () => {
    const schedule: Schedule = {
      id: 'sched-SECRET',
      workflowId: 'wf-SECRET-name',
      kind: 'weekly',
      at: '08:00',
      days: [1],
      paused: true,
    };
    expect(describeSchedule(schedule)).toBe('on Monday at 8:00');
  });

  it('says one fixed phrase for what is not a schedule, and does not throw', () => {
    for (const bad of [
      null,
      undefined,
      'x',
      { kind: 'daily', at: 'SECRET-TEXT' },
      rawDaily((d) => (d['at'] = '99:99')),
    ]) {
      expect(describeSchedule(bad as unknown as Schedule)).toBe('a schedule that is not valid');
    }
  });
});

describe('when a schedule is next due', () => {
  it('finds the next time of a daily schedule, today or tomorrow', () => {
    const schedule = daily('08:00');
    expect(nextDue(schedule, instant('2026-06-10T07:59:59.999Z'), 'UTC')).toBe(
      instant('2026-06-10T08:00:00Z'),
    );
    expect(nextDue(schedule, instant('2026-06-10T08:00:00.001Z'), 'UTC')).toBe(
      instant('2026-06-11T08:00:00Z'),
    );
    expect(nextDue(schedule, instant('2026-06-10T00:00:00Z'), 'UTC')).toBe(
      instant('2026-06-10T08:00:00Z'),
    );
  });

  it('is strictly after the time that it is asked from: an occurrence that is asked from gives the next', () => {
    const schedule = daily('08:00');
    const at = instant('2026-06-10T08:00:00Z');
    expect(nextDue(schedule, at - 1, 'UTC')).toBe(at);
    expect(nextDue(schedule, at, 'UTC')).toBe(at + DAY);
    expect(nextDue(every(30), instant('2026-06-10T08:30:00Z'), 'UTC')).toBe(
      instant('2026-06-10T09:00:00Z'),
    );
  });

  it('counts the time of the day in the zone that it is given, and the day of the week there too', () => {
    const at = instant('2026-06-10T12:00:00Z');
    expect(nextDue(daily('08:00'), at, NEW_YORK)).toBe(instant('2026-06-11T12:00:00Z'));
    expect(nextDue(daily('08:00'), at, 'Asia/Kolkata')).toBe(instant('2026-06-11T02:30:00Z'));
    expect(nextDue(daily('08:00'), at, 'America/Sao_Paulo')).toBe(
      instant('2026-06-10T11:00:00Z') + DAY,
    );
    // 08:00 on a Monday in Auckland (+13 in January) is 19:00 on the Sunday before in UTC.
    expect(nextDue(weekly([1], '08:00'), instant('2026-01-01T00:00:00Z'), 'Pacific/Auckland')).toBe(
      instant('2026-01-04T19:00:00Z'),
    );
    expect(nextDue(weekly([1], '08:00'), instant('2026-01-01T00:00:00Z'), 'UTC')).toBe(
      instant('2026-01-05T08:00:00Z'),
    );
    // Late in the evening of Sunday in New York it is already Monday in UTC.
    expect(nextDue(weekly([0], '23:00'), instant('2026-06-07T00:30:00Z'), NEW_YORK)).toBe(
      instant('2026-06-08T03:00:00Z'),
    );
  });

  it('does not read the zone of the machine', () => {
    const schedules = [daily('08:00'), weekly([1, 5], '08:00'), weekly([0], '00:00'), every(45)];
    const after = instant('2026-03-06T12:00:00Z');
    const answers = (): (number | null)[] =>
      schedules.flatMap((schedule) => ZONES.map((zone) => nextDue(schedule, after, zone)));
    const expected = answers();
    const original = process.env['TZ'];
    try {
      for (const machine of ['Pacific/Auckland', 'America/Los_Angeles', 'Asia/Kathmandu']) {
        process.env['TZ'] = machine;
        expect(answers(), machine).toEqual(expected);
      }
    } finally {
      if (original === undefined) delete process.env['TZ'];
      else process.env['TZ'] = original;
    }
  });

  it('finds the days of a weekly schedule across a month and a year', () => {
    const schedule = weekly([1, 5], '08:00');
    const dates = [];
    let at = instant('2026-12-23T00:00:00Z');
    for (let count = 0; count < 6; count += 1) {
      const due = nextDue(schedule, at, 'UTC');
      if (due === null) throw new Error('no next time');
      dates.push(new Date(due).toISOString());
      at = due;
    }
    expect(dates).toEqual([
      '2026-12-25T08:00:00.000Z',
      '2026-12-28T08:00:00.000Z',
      '2027-01-01T08:00:00.000Z',
      '2027-01-04T08:00:00.000Z',
      '2027-01-08T08:00:00.000Z',
      '2027-01-11T08:00:00.000Z',
    ]);
    // From a Monday at 09:00 to the Friday that is in the next month.
    expect(nextDue(schedule, instant('2026-03-30T09:00:00Z'), 'UTC')).toBe(
      instant('2026-04-03T08:00:00Z'),
    );
    // A schedule of one day is due in a week when its time has passed today, and today when it has not.
    expect(nextDue(weekly([2], '08:00'), instant('2026-06-09T08:00:00Z'), 'UTC')).toBe(
      instant('2026-06-16T08:00:00Z'),
    );
    expect(nextDue(weekly([2], '08:00'), instant('2026-06-09T07:59:00Z'), 'UTC')).toBe(
      instant('2026-06-09T08:00:00Z'),
    );
  });

  it('keeps the days of the week as the language numbers them: 0 is Sunday and 6 is Saturday', () => {
    const from = instant('2026-06-10T12:00:00Z');
    expect(new Date(nextDue(weekly([0], '08:00'), from, 'UTC') ?? 0).getUTCDay()).toBe(0);
    expect(new Date(nextDue(weekly([6], '08:00'), from, 'UTC') ?? 0).getUTCDay()).toBe(6);
    expect(nextDue(weekly([0, 1, 2, 3, 4, 5, 6], '08:00'), from, 'UTC')).toBe(
      instant('2026-06-11T08:00:00Z'),
    );
  });

  it('puts the times of an `every` schedule on a grid of real minutes from the start of 1970 UTC', () => {
    expect(nextDue(every(5), instant('2026-06-10T12:03:30Z'), 'UTC')).toBe(
      instant('2026-06-10T12:05:00Z'),
    );
    expect(nextDue(every(7), 0, 'UTC')).toBe(7 * MINUTE);
    expect(nextDue(every(7), 7 * MINUTE - 1, 'UTC')).toBe(7 * MINUTE);
    expect(nextDue(every(7), 7 * MINUTE, 'UTC')).toBe(14 * MINUTE);
    expect(nextDue(every(1440), instant('2026-06-10T00:00:00Z'), 'UTC')).toBe(
      instant('2026-06-11T00:00:00Z'),
    );
    expect(nextDue(every(1440), instant('2026-06-10T00:00:00Z') - 1, 'UTC')).toBe(
      instant('2026-06-10T00:00:00Z'),
    );
    // The same instants in every zone: the minutes are real, not the ones of a clock.
    for (const zone of ZONES) {
      expect(nextDue(every(45), instant('2026-06-10T12:03:30Z'), zone), zone).toBe(
        nextDue(every(45), instant('2026-06-10T12:03:30Z'), 'UTC'),
      );
    }
  });

  it('counts real minutes through a change of the clock: the times are a multiple of the step, one step apart', () => {
    const step = 30 * MINUTE;
    for (const [zone, from] of [
      [NEW_YORK, instant('2026-03-08T04:00:00Z')],
      [NEW_YORK, instant('2026-11-01T03:00:00Z')],
      [LONDON, instant('2026-10-25T00:00:00Z')],
      [LORD_HOWE, instant('2026-04-04T13:00:00Z')],
    ] as const) {
      let at = from;
      for (let count = 0; count < 12; count += 1) {
        const due = nextDue(every(30), at, zone);
        if (due === null) throw new Error('no next time');
        expect(due % step, zone).toBe(0);
        expect(due - at, zone).toBeGreaterThan(0);
        expect(due - at, zone).toBeLessThanOrEqual(step);
        at = due;
      }
    }
  });

  it.each([
    ['a zone that does not exist', 'Mars/Olympus_Mons'],
    ['an empty zone', ''],
    ['a zone that is far too long', 'America/'.padEnd(200, 'x')],
    ['a zone that is a number', 5],
    ['a zone that is not there', undefined],
    ['a zone with a line break', 'UTC\nAmerica/New_York'],
  ])('has no time for %s', (_name, zone) => {
    for (const schedule of [daily('08:00'), weekly([1], '08:00'), every(30)]) {
      expect(nextDue(schedule, instant('2026-06-10T12:00:00Z'), zone as string)).toBeNull();
    }
  });

  it.each([
    ['a time that is not a number', Number.NaN],
    ['infinity', Number.POSITIVE_INFINITY],
    ['minus infinity', Number.NEGATIVE_INFINITY],
    ['a time before 1900', Date.UTC(1899, 11, 31)],
    ['a time after 2200', Date.UTC(2200, 0, 2)],
    ['a time that is a text', '2026-06-10' as unknown as number],
  ])('has no next time from %s', (_name, after) => {
    for (const schedule of [daily('08:00'), weekly([1], '08:00'), every(30)]) {
      expect(nextDue(schedule, after, 'UTC')).toBeNull();
    }
  });

  it('works for the first and the last time that it is asked about, and for none outside them', () => {
    expect(nextDue(daily('08:00'), Date.UTC(1900, 0, 1), 'UTC')).toBe(Date.UTC(1900, 0, 1, 8));
    expect(nextDue(daily('08:00'), Date.UTC(1900, 0, 1) - 1, 'UTC')).toBeNull();
    expect(nextDue(every(60), Date.UTC(2200, 0, 1), 'UTC')).toBe(Date.UTC(2200, 0, 1, 1));
    expect(nextDue(every(60), Date.UTC(2200, 0, 1) + 1, 'UTC')).toBeNull();
    expect(nextDue(daily('08:00'), Date.UTC(2199, 11, 30, 9), NEW_YORK)).toBe(
      Date.UTC(2199, 11, 30, 13),
    );
  });

  it('has no time for a schedule that is not valid, whatever it is made of', () => {
    const invalid: unknown[] = [
      every(4),
      every(1441),
      every(7.5),
      daily('24:00'),
      daily('8:00'),
      weekly([], '08:00'),
      weekly([7], '08:00'),
      weekly([1, 1], '08:00'),
      { ...daily('08:00'), kind: 'monthly' },
      { ...daily('08:00'), extra: true },
      null,
      undefined,
      'daily',
    ];
    for (const schedule of invalid) {
      expect(nextDue(schedule as Schedule, instant('2026-06-10T12:00:00Z'), 'UTC')).toBeNull();
    }
  });

  it('does not change the schedule that it is given', () => {
    const schedule = weekly([5, 1], '08:00');
    const copy = JSON.stringify(schedule);
    expect(nextDue(schedule, instant('2026-06-10T12:00:00Z'), 'UTC')).toBe(
      instant('2026-06-12T08:00:00Z'),
    );
    expect(JSON.stringify(schedule)).toBe(copy);
  });

  it('reads midnight as the start of the day, in every zone', () => {
    expect(nextDue(daily('00:00'), instant('2026-06-10T12:00:00Z'), NEW_YORK)).toBe(
      instant('2026-06-11T04:00:00Z'),
    );
    expect(nextDue(daily('00:00'), instant('2026-12-10T12:00:00Z'), NEW_YORK)).toBe(
      instant('2026-12-11T05:00:00Z'),
    );
    expect(nextDue(daily('00:00'), instant('2026-06-10T12:00:00Z'), 'Asia/Kolkata')).toBe(
      instant('2026-06-10T18:30:00Z'),
    );
    expect(nextDue(weekly([1], '00:30'), instant('2026-06-10T12:00:00Z'), 'UTC')).toBe(
      instant('2026-06-15T00:30:00Z'),
    );
  });
});

describe('the days that the clock changes', () => {
  // The expectations are written from the rules of the zones, in UTC. The transitions of 2026:
  //   New York   2026-03-08 07:00Z: 02:00 jumps to 03:00 (a gap of 02:00-03:00);  2026-11-01 06:00Z: 02:00 goes back to 01:00 (a fold of 01:00-02:00)
  //   London     2026-03-29 01:00Z: 01:00 jumps to 02:00;                          2026-10-25 01:00Z: 02:00 goes back to 01:00
  //   Lord Howe  2026-10-03 15:30Z: 02:00 jumps to 02:30 (30 minutes);             2026-04-04 15:00Z: 02:00 goes back to 01:30
  it.each([
    // A time that does not exist is offered at the first instant after the gap.
    [
      'New York, 02:30 on the day of the gap',
      NEW_YORK,
      '02:30',
      '2026-03-07T12:00:00Z',
      '2026-03-08T07:00:00Z',
    ],
    [
      'New York, 02:00 on the day of the gap',
      NEW_YORK,
      '02:00',
      '2026-03-07T12:00:00Z',
      '2026-03-08T07:00:00Z',
    ],
    [
      'New York, 02:59 on the day of the gap',
      NEW_YORK,
      '02:59',
      '2026-03-07T12:00:00Z',
      '2026-03-08T07:00:00Z',
    ],
    [
      'New York, 03:00 on the day of the gap',
      NEW_YORK,
      '03:00',
      '2026-03-07T12:00:00Z',
      '2026-03-08T07:00:00Z',
    ],
    [
      'New York, 01:59 on the day of the gap',
      NEW_YORK,
      '01:59',
      '2026-03-07T12:00:00Z',
      '2026-03-08T06:59:00Z',
    ],
    [
      'New York, 03:01 on the day of the gap',
      NEW_YORK,
      '03:01',
      '2026-03-07T12:00:00Z',
      '2026-03-08T07:01:00Z',
    ],
    [
      'New York, the day before the gap',
      NEW_YORK,
      '02:30',
      '2026-03-06T12:00:00Z',
      '2026-03-07T07:30:00Z',
    ],
    [
      'New York, the day after the gap',
      NEW_YORK,
      '02:30',
      '2026-03-08T07:00:00Z',
      '2026-03-09T06:30:00Z',
    ],
    [
      'London, 01:30 on the day of the gap',
      LONDON,
      '01:30',
      '2026-03-28T12:00:00Z',
      '2026-03-29T01:00:00Z',
    ],
    [
      'London, 01:00 on the day of the gap',
      LONDON,
      '01:00',
      '2026-03-28T12:00:00Z',
      '2026-03-29T01:00:00Z',
    ],
    [
      'London, 02:00 on the day of the gap',
      LONDON,
      '02:00',
      '2026-03-28T12:00:00Z',
      '2026-03-29T01:00:00Z',
    ],
    [
      'London, 00:59 on the day of the gap',
      LONDON,
      '00:59',
      '2026-03-28T12:00:00Z',
      '2026-03-29T00:59:00Z',
    ],
    [
      'London, the day after the gap',
      LONDON,
      '01:30',
      '2026-03-29T01:00:00Z',
      '2026-03-30T00:30:00Z',
    ],
    [
      'Lord Howe, 02:15 on the day of the gap (30 minutes)',
      LORD_HOWE,
      '02:15',
      '2026-10-03T00:00:00Z',
      '2026-10-03T15:30:00Z',
    ],
    [
      'Lord Howe, 02:30 on the day of the gap',
      LORD_HOWE,
      '02:30',
      '2026-10-03T00:00:00Z',
      '2026-10-03T15:30:00Z',
    ],
    [
      'Lord Howe, 02:00 on the day of the gap',
      LORD_HOWE,
      '02:00',
      '2026-10-03T00:00:00Z',
      '2026-10-03T15:30:00Z',
    ],
    [
      'Lord Howe, 01:59 on the day of the gap',
      LORD_HOWE,
      '01:59',
      '2026-10-03T00:00:00Z',
      '2026-10-03T15:29:00Z',
    ],
    [
      'Lord Howe, 02:31 on the day of the gap',
      LORD_HOWE,
      '02:31',
      '2026-10-03T00:00:00Z',
      '2026-10-03T15:31:00Z',
    ],
    [
      'Lord Howe, the day after the gap',
      LORD_HOWE,
      '02:15',
      '2026-10-03T15:30:00Z',
      '2026-10-04T15:15:00Z',
    ],
    // A time that occurs twice is offered once, at its first occurrence.
    [
      'New York, 01:30 on the day of the fold',
      NEW_YORK,
      '01:30',
      '2026-10-31T12:00:00Z',
      '2026-11-01T05:30:00Z',
    ],
    [
      'New York, 01:00 on the day of the fold',
      NEW_YORK,
      '01:00',
      '2026-10-31T12:00:00Z',
      '2026-11-01T05:00:00Z',
    ],
    [
      'New York, 01:59 on the day of the fold',
      NEW_YORK,
      '01:59',
      '2026-10-31T12:00:00Z',
      '2026-11-01T05:59:00Z',
    ],
    [
      'New York, 02:00 on the day of the fold',
      NEW_YORK,
      '02:00',
      '2026-10-31T12:00:00Z',
      '2026-11-01T07:00:00Z',
    ],
    [
      'New York, 00:59 on the day of the fold',
      NEW_YORK,
      '00:59',
      '2026-10-31T12:00:00Z',
      '2026-11-01T04:59:00Z',
    ],
    [
      'New York, 01:30 after its first occurrence: the next day, not the second pass',
      NEW_YORK,
      '01:30',
      '2026-11-01T05:30:00Z',
      '2026-11-02T06:30:00Z',
    ],
    [
      'New York, 01:30 between the two passes',
      NEW_YORK,
      '01:30',
      '2026-11-01T06:00:00Z',
      '2026-11-02T06:30:00Z',
    ],
    [
      'London, 01:30 on the day of the fold',
      LONDON,
      '01:30',
      '2026-10-24T12:00:00Z',
      '2026-10-25T00:30:00Z',
    ],
    [
      'London, 01:30 after its first occurrence',
      LONDON,
      '01:30',
      '2026-10-25T00:30:00Z',
      '2026-10-26T01:30:00Z',
    ],
    [
      'London, 01:00 on the day of the fold',
      LONDON,
      '01:00',
      '2026-10-24T12:00:00Z',
      '2026-10-25T00:00:00Z',
    ],
    [
      'London, 02:00 on the day of the fold',
      LONDON,
      '02:00',
      '2026-10-24T12:00:00Z',
      '2026-10-25T02:00:00Z',
    ],
    [
      'Lord Howe, 01:45 on the day of the fold (30 minutes)',
      LORD_HOWE,
      '01:45',
      '2026-04-04T00:00:00Z',
      '2026-04-04T14:45:00Z',
    ],
    [
      'Lord Howe, 01:45 after its first occurrence',
      LORD_HOWE,
      '01:45',
      '2026-04-04T14:45:00Z',
      '2026-04-05T15:15:00Z',
    ],
    [
      'Lord Howe, 01:30 on the day of the fold',
      LORD_HOWE,
      '01:30',
      '2026-04-04T00:00:00Z',
      '2026-04-04T14:30:00Z',
    ],
    [
      'Lord Howe, 02:00 on the day of the fold',
      LORD_HOWE,
      '02:00',
      '2026-04-04T00:00:00Z',
      '2026-04-04T15:30:00Z',
    ],
    [
      'Lord Howe, 01:15 on the day of the fold',
      LORD_HOWE,
      '01:15',
      '2026-04-04T00:00:00Z',
      '2026-04-04T14:15:00Z',
    ],
    // The same rules in the next year, and in the zones of the other half of the world.
    ['New York, 02:30 in 2027', NEW_YORK, '02:30', '2027-03-13T12:00:00Z', '2027-03-14T07:00:00Z'],
    ['New York, 01:30 in 2027', NEW_YORK, '01:30', '2027-11-06T12:00:00Z', '2027-11-07T05:30:00Z'],
    ['London, 01:30 in 2027', LONDON, '01:30', '2027-03-27T12:00:00Z', '2027-03-28T01:00:00Z'],
    [
      'Auckland, 02:30 on the day of the gap',
      'Pacific/Auckland',
      '02:30',
      '2026-09-26T00:00:00Z',
      '2026-09-26T14:00:00Z',
    ],
    [
      'Auckland, 02:30 on the day of the fold',
      'Pacific/Auckland',
      '02:30',
      '2026-04-04T00:00:00Z',
      '2026-04-04T13:30:00Z',
    ],
  ])(
    'offers a daily schedule once on a day of the clock: %s',
    (_name, zone, at, from, expected) => {
      expect(nextDue(daily(at), instant(from), zone)).toBe(instant(expected));
    },
  );

  it('offers a daily schedule once on each day through a gap and through a fold, never twice', () => {
    for (const [zone, at, from, days] of [
      [NEW_YORK, '02:30', '2026-03-05T00:00:00Z', 6],
      [NEW_YORK, '01:30', '2026-10-29T00:00:00Z', 6],
      [LONDON, '01:30', '2026-03-26T00:00:00Z', 6],
      [LONDON, '01:30', '2026-10-22T00:00:00Z', 6],
      [LORD_HOWE, '02:15', '2026-10-01T00:00:00Z', 6],
      [LORD_HOWE, '01:45', '2026-04-02T00:00:00Z', 6],
    ] as const) {
      const times: number[] = [];
      let cursor = instant(from);
      for (let count = 0; count < days; count += 1) {
        const due = nextDue(daily(at), cursor, zone);
        if (due === null) throw new Error('no next time');
        times.push(due);
        cursor = due;
      }
      const gaps = times.slice(1).map((time, index) => time - (times[index] ?? 0));
      // A day is 23, 24 or 25 hours, or in Lord Howe 23.5, 24 or 24.5, between two times that are of the same minute of the clock.
      for (const gap of gaps) {
        expect(gap, `${zone} ${at}`).toBeGreaterThanOrEqual(22 * HOUR);
        expect(gap, `${zone} ${at}`).toBeLessThanOrEqual(25 * HOUR);
      }
      expect(new Set(times).size).toBe(days);
    }
  });

  it('puts a weekly schedule on the day of the gap and of the fold when that day is one of its days', () => {
    // 2026-03-08 and 2026-11-01 are Sundays.
    expect(nextDue(weekly([0], '02:30'), instant('2026-03-02T00:00:00Z'), NEW_YORK)).toBe(
      instant('2026-03-08T07:00:00Z'),
    );
    expect(nextDue(weekly([0], '01:30'), instant('2026-10-26T00:00:00Z'), NEW_YORK)).toBe(
      instant('2026-11-01T05:30:00Z'),
    );
    expect(nextDue(weekly([0], '01:30'), instant('2026-11-01T05:30:00Z'), NEW_YORK)).toBe(
      instant('2026-11-08T06:30:00Z'),
    );
    expect(nextDue(weekly([1], '02:30'), instant('2026-03-02T00:00:00Z'), NEW_YORK)).toBe(
      instant('2026-03-02T07:30:00Z'),
    );
    // The day of the gap is a Sunday: a schedule of Mondays is not moved to it.
    expect(nextDue(weekly([1], '02:30'), instant('2026-03-06T00:00:00Z'), NEW_YORK)).toBe(
      instant('2026-03-09T06:30:00Z'),
    );
  });
});

// --- The properties ---------------------------------------------------------------------------------------------------------------------------------------

/** The clock of a zone as the number of milliseconds that the date and time on it make when they are read as UTC. */
function wallClock(zone: string): (at: number) => number {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  return (at) => {
    const parts = new Map(format.formatToParts(at).map((part) => [part.type, Number(part.value)]));
    return Date.UTC(
      parts.get('year') ?? 0,
      (parts.get('month') ?? 1) - 1,
      parts.get('day') ?? 1,
      (parts.get('hour') ?? 0) % 24,
      parts.get('minute') ?? 0,
      parts.get('second') ?? 0,
    );
  };
}

const TRANSITIONS = new Map<string, readonly number[]>();

/** The minutes of 2026 and 2027 at which the clock of a zone changes, found by looking at it. */
function transitionsOf(zone: string): readonly number[] {
  const known = TRANSITIONS.get(zone);
  if (known !== undefined) return known;
  const wall = wallClock(zone);
  const offsetAt = (at: number): number => wall(at) - Math.floor(at / 1000) * 1000;
  const found: number[] = [];
  const to = Date.UTC(2028, 0, 1);
  for (let from = Date.UTC(2026, 0, 1); from < to; from += 6 * HOUR) {
    const before = offsetAt(from);
    if (offsetAt(from + 6 * HOUR) === before) continue;
    let low = from;
    let high = from + 6 * HOUR;
    while (high - low > MINUTE) {
      const middle = low + Math.floor((high - low) / 2 / MINUTE) * MINUTE;
      if (offsetAt(middle) === before) low = middle;
      else high = middle;
    }
    found.push(high);
  }
  TRANSITIONS.set(zone, found);
  return found;
}

/**
 * Whether a minute is a time of the schedule, by looking at the clock minute after minute and not by calculating: a time of the day
 * is reached when the clock passes it upwards on a day of the schedule, and it is a time of the schedule when no pass of it came
 * before in the hours behind (a minute that is lived twice counts at its first pass; a minute that is skipped counts when the clock
 * jumps over it).
 */
function isTimeOf(schedule: Schedule, zone: string): (minute: number) => boolean {
  if (schedule.kind === 'every') {
    const step = schedule.every * MINUTE;
    return (minute) => minute % step === 0;
  }
  const read = wallClock(zone);
  const memory = new Map<number, number>();
  const wall = (at: number): number => {
    let value = memory.get(at);
    if (value === undefined) {
      value = read(at);
      memory.set(at, value);
    }
    return value;
  };
  const [hours = 0, minutes = 0] = schedule.at.split(':').map(Number);
  const timeOfDay = (hours * 60 + minutes) * MINUTE;
  const days = schedule.kind === 'weekly' ? schedule.days : null;
  const startOfDay = (value: number): number => Math.floor(value / DAY) * DAY;
  const passes = (at: number, target: number): boolean =>
    wall(at - MINUTE) < target && target <= wall(at);
  return (minute) => {
    const dates = new Set([startOfDay(wall(minute - MINUTE)), startOfDay(wall(minute))]);
    for (const date of dates) {
      const target = date + timeOfDay;
      if (days !== null && !days.includes(new Date(date).getUTCDay())) continue;
      if (!passes(minute, target)) continue;
      for (let back = 1; back <= 180; back += 1) {
        if (passes(minute - back * MINUTE, target)) return false;
      }
      return true;
    }
    return false;
  };
}

const TIMES_OF_NOTE = [
  '00:00',
  '00:30',
  '01:00',
  '01:15',
  '01:30',
  '01:45',
  '02:00',
  '02:15',
  '02:30',
  '02:45',
  '03:00',
  '23:59',
];
const EVERY_OF_NOTE = [5, 10, 15, 30, 45, 60, 90, 120, 720, 1440];

function randomTime(random: Random): string {
  if (random.chance(0.5)) return random.pick(TIMES_OF_NOTE);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(random.int(0, 23))}:${pad(random.int(0, 59))}`;
}

function randomDays(random: Random): number[] {
  const all = [0, 1, 2, 3, 4, 5, 6];
  const chosen = all.filter(() => random.chance(0.35));
  return chosen.length > 0 ? chosen : [random.pick(all)];
}

function randomSchedule(random: Random, only?: Schedule['kind']): Schedule {
  const kind = only ?? random.pick(['daily', 'weekly', 'every'] as const);
  const common = { id: 'prop', workflowId: 'wf-prop', paused: false };
  if (kind === 'daily') return { ...common, kind, at: randomTime(random) };
  if (kind === 'weekly')
    return { ...common, kind, at: randomTime(random), days: randomDays(random) };
  return {
    ...common,
    kind,
    every: random.chance(0.5) ? random.pick(EVERY_OF_NOTE) : random.int(5, 1440),
  };
}

/** A time of 2026 or 2027, half of them near a change of the clock of the zone, and with a part of a minute as often as not. */
function randomInstant(random: Random, zone: string): number {
  const transitions = transitionsOf(zone);
  const part = random.chance(0.5) ? random.int(0, MINUTE - 1) : 0;
  if (transitions.length > 0 && random.chance(0.5)) {
    return random.pick(transitions) + random.int(-3 * DAY, 3 * DAY) + part;
  }
  return random.int(Date.UTC(2026, 0, 1), Date.UTC(2027, 11, 31)) + part;
}

describe('properties of the next time', () => {
  // One test for each kind, so that each has the time of a test of its own: looking at the clock minute after minute is slow.
  for (const [kind, runs] of [
    ['daily', 40],
    ['weekly', 30],
    ['every', 60],
  ] as const) {
    property(
      `is strictly after, is a time of a ${kind} schedule, and is the first one: no minute before it is`,
      (random) => {
        const zone = random.pick(ZONES);
        const schedule = randomSchedule(random, kind);
        const after = randomInstant(random, zone);
        const label = `${zone} ${JSON.stringify(schedule)} after ${new Date(after).toISOString()}`;
        const due = nextDue(schedule, after, zone);
        if (due === null) throw new Error(`no next time: ${label}`);
        if (!(due > after))
          throw new Error(`not after: ${label} gave ${new Date(due).toISOString()}`);
        if (due % MINUTE !== 0) throw new Error(`not on a minute: ${label}`);
        const isTime = isTimeOf(schedule, zone);
        if (!isTime(due))
          throw new Error(
            `not a time of the schedule: ${label} gave ${new Date(due).toISOString()}`,
          );
        for (
          let minute = Math.floor(after / MINUTE) * MINUTE + MINUTE;
          minute < due;
          minute += MINUTE
        ) {
          if (isTime(minute)) {
            throw new Error(
              `${new Date(minute).toISOString()} is earlier: ${label} gave ${new Date(due).toISOString()}`,
            );
          }
        }
      },
      { runs },
    );
  }

  property(
    'goes on from a time of its own: the next one is later, and asking from just before gives the same',
    (random) => {
      const zone = random.pick(ZONES);
      const schedule = randomSchedule(random);
      const first = nextDue(schedule, randomInstant(random, zone), zone);
      if (first === null) throw new Error('no first time');
      const second = nextDue(schedule, first, zone);
      if (second === null || !(second > first))
        throw new Error(`the next is not later: ${String(second)} after ${first}`);
      if (nextDue(schedule, first - 1, zone) !== first)
        throw new Error('asking from a moment before gave another time');
      if (nextDue(schedule, first - MINUTE, zone) !== first)
        throw new Error('asking from a minute before gave another time');
    },
  );

  property(
    'puts the times of a daily schedule on the days one after the other, and of a weekly on its days',
    (random) => {
      const zone = random.pick(ZONES);
      const at = randomTime(random);
      const days = randomDays(random);
      const wall = wallClock(zone);
      const dailyOnes = { id: 'p', workflowId: 'wf-p', paused: false, kind: 'daily', at } as const;
      const weeklyOnes = {
        id: 'p',
        workflowId: 'wf-p',
        paused: false,
        kind: 'weekly',
        at,
        days,
      } as const;
      let cursor = randomInstant(random, zone);
      let previousDate: number | null = null;
      for (let count = 0; count < 10; count += 1) {
        const due = nextDue(dailyOnes, cursor, zone);
        if (due === null) throw new Error('no next time');
        const date = Math.floor(wall(due) / DAY) * DAY;
        if (previousDate !== null && date - previousDate !== DAY) {
          throw new Error(
            `the days are not one after the other: ${new Date(previousDate).toISOString()} then ${new Date(date).toISOString()} (${zone} ${at})`,
          );
        }
        previousDate = date;
        cursor = due;
      }
      cursor = randomInstant(random, zone);
      for (let count = 0; count < 6; count += 1) {
        const due = nextDue(weeklyOnes, cursor, zone);
        if (due === null) throw new Error('no next time');
        const weekday = new Date(wall(due)).getUTCDay();
        if (!days.includes(weekday))
          throw new Error(
            `a day that is not of the schedule: ${weekday} (${days.join(',')}) in ${zone} at ${at}`,
          );
        cursor = due;
      }
    },
    { runs: 60 },
  );

  property(
    'puts the times of an `every` schedule exactly that many real minutes apart, in every zone',
    (random) => {
      const zone = random.pick(ZONES);
      const minutes = random.chance(0.5) ? random.pick(EVERY_OF_NOTE) : random.int(5, 1440);
      const schedule = every(minutes);
      let cursor = randomInstant(random, zone);
      let previous: number | null = null;
      for (let count = 0; count < 12; count += 1) {
        const due = nextDue(schedule, cursor, zone);
        if (due === null) throw new Error('no next time');
        if (previous !== null && due - previous !== minutes * MINUTE) {
          throw new Error(`${due - previous} ms apart and not ${minutes} minutes (${zone})`);
        }
        previous = due;
        cursor = due;
      }
    },
  );

  property(
    'gives the same times for the same input whatever came before: it keeps nothing',
    (random) => {
      const zone = random.pick(ZONES);
      const schedule = randomSchedule(random);
      const after = randomInstant(random, zone);
      const first = nextDue(schedule, after, zone);
      nextDue(randomSchedule(random), randomInstant(random, zone), random.pick(ZONES));
      expect(nextDue(schedule, after, zone)).toBe(first);
    },
  );
});

function garbage(random: Random): unknown {
  if (random.chance(0.1)) return undefined;
  return random.pick([
    null,
    true,
    0,
    7,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '',
    'x',
    '08:00',
    'daily',
    'SECRET-TEXT',
    [],
    [1],
    ['SECRET-TEXT'],
    {},
    { SECRET: 'SECRET-TEXT' },
  ]);
}

describe('properties of reading', () => {
  property('keeps what it reads exactly, and reads again what it wrote', (random) => {
    const schedule = randomSchedule(random);
    const withPause = { ...schedule, paused: random.chance(0.5) };
    const result = parseSchedule(JSON.parse(JSON.stringify(withPause)));
    expect(result).toEqual({ ok: true, schedule: withPause });
    if (result.ok)
      expect(parseSchedule(JSON.parse(JSON.stringify(result.schedule)))).toEqual(result);
  });

  property(
    'either keeps a schedule that is within the limits or says one code, never a word that was sent',
    (random) => {
      const draft: Record<string, unknown> = { ...randomSchedule(random) };
      for (const key of Object.keys(draft)) {
        if (random.chance(0.25)) draft[key] = garbage(random);
        else if (random.chance(0.1)) delete draft[key];
      }
      if (random.chance(0.2)) draft['SECRET-KEY'] = garbage(random);
      const result = parseSchedule(draft);
      if (!result.ok) {
        expect(SCHEDULE_PROBLEMS).toContain(result.problem);
        expect(JSON.stringify(result)).not.toContain('SECRET');
        expect(nextDue(draft as unknown as Schedule, Date.UTC(2026, 5, 10), 'UTC')).toBeNull();
        return;
      }
      const schedule = result.schedule;
      expect(schedule.id).toMatch(/^[A-Za-z0-9_-]{1,40}$/);
      expect(schedule.workflowId).toMatch(/^[A-Za-z0-9_-]{1,40}$/);
      expect(typeof schedule.paused).toBe('boolean');
      if (schedule.kind !== 'every') expect(schedule.at).toMatch(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);
      if (schedule.kind === 'weekly') {
        expect(schedule.days.length).toBeGreaterThanOrEqual(1);
        expect([...schedule.days]).toEqual([...new Set(schedule.days)].sort((a, b) => a - b));
        expect(schedule.days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)).toBe(
          true,
        );
      }
      if (schedule.kind === 'every') {
        expect(Number.isInteger(schedule.every)).toBe(true);
        expect(schedule.every).toBeGreaterThanOrEqual(SCHEDULE_LIMITS.everyMin);
        expect(schedule.every).toBeLessThanOrEqual(SCHEDULE_LIMITS.everyMax);
      }
      expect(nextDue(schedule, Date.UTC(2026, 5, 10), 'UTC')).not.toBeNull();
    },
  );
});

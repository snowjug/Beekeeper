import { describe, expect, it } from 'vitest';
import {
  addUsage,
  emptyUsage,
  emptyUsageFile,
  monthKeyOf,
  pruneMonths,
  remainingUnderLimit,
  totalUsage,
  UsageFileSchema,
  type UsageCounts,
} from '@shared/ai/usage';

const counts = (overrides: Partial<UsageCounts> = {}): UsageCounts => ({
  ...emptyUsage(),
  ...overrides,
});

describe('what is left under the limit', () => {
  it('is the limit less what was spent, to a millionth of a dollar, and never below zero', () => {
    expect(remainingUnderLimit(10, 0.5)).toBe(9.5);
    expect(remainingUnderLimit(0.3, 0.1 + 0.2)).toBe(0);
    expect(remainingUnderLimit(1, 0.7)).toBe(0.3);
    expect(remainingUnderLimit(5, 12)).toBe(0);
    expect(remainingUnderLimit(0, 0)).toBe(0);
  });

  it('is nothing at all when there is no limit', () => {
    expect(remainingUnderLimit(null, 0)).toBeNull();
    expect(remainingUnderLimit(null, 99)).toBeNull();
  });
});

describe('adding up usage', () => {
  it('adds every count', () => {
    expect(
      addUsage(
        counts({
          requests: 1,
          inputTokens: 10,
          outputTokens: 5,
          costUsd: 0.25,
          unpricedRequests: 1,
        }),
        counts({
          requests: 2,
          inputTokens: 20,
          outputTokens: 7,
          costUsd: 0.5,
          unpricedRequests: 0,
        }),
      ),
    ).toEqual({
      requests: 3,
      inputTokens: 30,
      outputTokens: 12,
      costUsd: 0.75,
      unpricedRequests: 1,
    });
  });

  it('does not let dollars drift when many small amounts are added', () => {
    let total = emptyUsage();
    for (let i = 0; i < 1000; i += 1) total = addUsage(total, counts({ costUsd: 0.0001 }));
    expect(total.costUsd).toBe(0.1);
  });

  it('adds the providers of a month into one total, and an empty month into nothing', () => {
    expect(
      totalUsage({
        a: counts({ requests: 2, costUsd: 1 }),
        b: counts({ requests: 3, costUsd: 0.5 }),
      }),
    ).toMatchObject({ requests: 5, costUsd: 1.5 });
    expect(totalUsage({})).toEqual(emptyUsage());
  });
});

describe('the month a moment belongs to', () => {
  it('is the calendar month in the user’s time zone, with two digits', () => {
    expect(monthKeyOf(new Date(2026, 0, 5, 12).getTime())).toBe('2026-01');
    expect(monthKeyOf(new Date(2026, 11, 31, 23, 59).getTime())).toBe('2026-12');
    expect(monthKeyOf(new Date(2027, 0, 1, 0, 0).getTime())).toBe('2027-01');
  });
});

describe('keeping the last thirteen calendar months', () => {
  // December 2026.
  const NOW = new Date(2026, 11, 18, 12).getTime();
  const stored = (...keys: string[]) =>
    Object.fromEntries(keys.map((key) => [key, { a: counts() }]));

  it('drops every month that is more than twelve months before this one, however few were recorded', () => {
    const kept = pruneMonths(
      stored('2019-06', '2023-05', '2025-11', '2025-12', '2026-01', '2026-12'),
      NOW,
    );
    expect(Object.keys(kept).sort()).toEqual(['2025-12', '2026-01', '2026-12']);
  });

  it('keeps the thirteenth month, which is this one and the twelve before it, and drops the one before', () => {
    expect(Object.keys(pruneMonths(stored('2025-11', '2025-12'), NOW))).toEqual(['2025-12']);
    // Across a year the way the calendar goes: January 2027 reaches back to January 2026.
    const january = new Date(2027, 0, 9, 12).getTime();
    expect(
      Object.keys(pruneMonths(stored('2025-12', '2026-01', '2027-01'), january)).sort(),
    ).toEqual(['2026-01', '2027-01']);
  });

  it('keeps a month that is ahead of now: the clock may have been set back', () => {
    expect(Object.keys(pruneMonths(stored('2027-03', '2020-01'), NOW))).toEqual(['2027-03']);
  });

  it('takes how many months to keep from the caller, and always keeps this one', () => {
    const months = stored('2026-09', '2026-10', '2026-11', '2026-12');
    expect(Object.keys(pruneMonths(months, NOW, 3)).sort()).toEqual([
      '2026-10',
      '2026-11',
      '2026-12',
    ]);
    expect(Object.keys(pruneMonths(months, NOW, 0))).toEqual(['2026-12']);
  });

  it('leaves what is recent as it is, and keeps the counts of what stays', () => {
    const months = stored('2026-11', '2026-12');
    expect(pruneMonths(months, NOW)).toEqual(months);
    expect(pruneMonths({}, NOW)).toEqual({});
  });
});

describe('the usage file', () => {
  it('starts empty and accepts what it wrote', () => {
    const file = emptyUsageFile();
    expect(UsageFileSchema.parse(file)).toEqual(file);
    const filled = { version: 1, months: { '2026-12': { 'azure-main': counts({ requests: 4 }) } } };
    expect(UsageFileSchema.parse(filled)).toEqual(filled);
  });

  it.each([
    ['another version', { version: 2, months: {} }],
    ['a month that is not a month', { version: 1, months: { '2026-13': {} } }],
    ['a month written another way', { version: 1, months: { 'Dec 2026': {} } }],
    ['a negative count', { version: 1, months: { '2026-12': { a: counts({ requests: -1 }) } } }],
    [
      'a fraction of a request',
      { version: 1, months: { '2026-12': { a: counts({ requests: 1.5 }) } } },
    ],
    ['a missing count', { version: 1, months: { '2026-12': { a: { requests: 1 } } } }],
    ['not a number', { version: 1, months: { '2026-12': { a: counts({ costUsd: Number.NaN }) } } }],
    ['no months', { version: 1 }],
  ])('refuses %s', (_name, value) => {
    expect(UsageFileSchema.safeParse(value).success).toBe(false);
  });
});

/**
 * When the doctor says by itself that something needs attention (DO-17): the levels, the looks in a row and the limits on how often, held here so that the notices stay rare.
 */
import { describe, expect, it } from 'vitest';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import {
  NOTICE_KINDS,
  choose,
  emptyNotices,
  nextStreaks,
  noStreaks,
  noted,
  problemsOf,
  type Look,
  type NoticeKind,
  type Streaks,
} from '@main/hive/doctor/notices';
import { property } from '../../../support/property';

const GIB = 1024 ** 3;
const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 11, 22, 12);

const look = (memory: number, cpu: number | null, freeGiB: number | null = 100): Look => ({
  cpuPercent: cpu,
  memory: { usedBytes: (memory / 100) * 16 * GIB, totalBytes: 16 * GIB },
  systemDrive:
    freeGiB === null ? null : { name: 'C:', freeBytes: freeGiB * GIB, totalBytes: 200 * GIB },
});

const streaked = (...kinds: NoticeKind[]): Streaks => {
  let streaks = noStreaks();
  for (let count = 0; count < THRESHOLDS.notices.streak; count += 1) {
    streaks = nextStreaks(streaks, kinds);
  }
  return streaks;
};

describe('what a look says is a problem', () => {
  it('is only the level of a problem, and never a figure that could not be read', () => {
    expect(problemsOf(look(92.9, 91.9, 10))).toEqual([]);
    expect(problemsOf(look(93, 92, 9))).toEqual(['disk', 'memory', 'processor']);
    expect(problemsOf(look(50, null, null))).toEqual([]);
    // A drive with little of what it holds left is a problem only when little is left at all.
    expect(problemsOf(look(50, 10, 11))).toEqual([]);
    expect(problemsOf(look(50, 10, 1.5))).toEqual(['disk']);
  });

  it('counts the looks in a row, and begins again when one is well', () => {
    const twice = nextStreaks(nextStreaks(noStreaks(), ['memory']), ['memory', 'processor']);
    expect(twice).toEqual({ disk: 0, memory: 2, processor: 1 });
    expect(nextStreaks(twice, [])).toEqual(noStreaks());
  });
});

describe('when a notice is made', () => {
  it('needs the looks in a row, and takes the drive before the memory before the processor', () => {
    expect(choose(nextStreaks(noStreaks(), ['memory']), emptyNotices(), NOW)).toBeNull();
    expect(choose(streaked('processor', 'memory', 'disk'), emptyNotices(), NOW)).toBe('disk');
    expect(choose(streaked('processor', 'memory'), emptyNotices(), NOW)).toBe('memory');
  });

  it('is at most one a day, and one of a kind a week: a kind that was said lately does not hide another', () => {
    const said = noted(emptyNotices(), 'disk', NOW);
    expect(choose(streaked('disk', 'memory'), said, NOW + DAY - 1)).toBeNull();
    expect(choose(streaked('disk', 'memory'), said, NOW + DAY)).toBe('memory');
    expect(choose(streaked('disk'), said, NOW + DAY)).toBeNull();
    expect(choose(streaked('disk'), said, NOW + 7 * DAY)).toBe('disk');
  });

  it('is not held back for ever, nor made again at once, when the clock is moved', () => {
    const said = noted(emptyNotices(), 'memory', NOW);
    expect(choose(streaked('memory'), said, NOW - DAY / 2)).toBeNull();
    expect(choose(streaked('memory'), said, NOW - 30 * DAY)).toBe('memory');
  });

  it('keeps only the times that still say something', () => {
    const before = { version: 1 as const, last: NOW - 8 * DAY, kinds: { disk: NOW - 8 * DAY } };
    expect(noted(before, 'memory', NOW)).toEqual({ version: 1, last: NOW, kinds: { memory: NOW } });
  });

  property(
    'over any stretch of looks, never more than one a day nor one of a kind a week',
    (rnd) => {
      let streaks = noStreaks();
      let state = emptyNotices();
      let now = NOW;
      const said: Array<{ kind: NoticeKind; at: number }> = [];
      for (let step = 0; step < 400; step += 1) {
        now += rnd.pick([60_000, 60_000, 3_600_000, DAY / 3, 2 * DAY]);
        const problems = NOTICE_KINDS.filter(() => rnd.chance(0.7));
        streaks = nextStreaks(streaks, problems);
        const kind = choose(streaks, state, now);
        if (kind === null) continue;
        expect(streaks[kind]).toBeGreaterThanOrEqual(THRESHOLDS.notices.streak);
        state = noted(state, kind, now);
        said.push({ kind, at: now });
      }
      // The times only move on, so that the last notice and the last of its kind are the nearest ones: the others are farther.
      let previous = -Infinity;
      const lastOfKind = new Map<NoticeKind, number>();
      for (const one of said) {
        expect(one.at - previous).toBeGreaterThanOrEqual(DAY);
        expect(one.at - (lastOfKind.get(one.kind) ?? -Infinity)).toBeGreaterThanOrEqual(7 * DAY);
        previous = one.at;
        lastOfKind.set(one.kind, one.at);
      }
    },
  );

  it('keeps the numbers that it is judged by', () => {
    expect(THRESHOLDS.notices).toEqual({
      everyMs: 60_000,
      streak: 3,
      anyMs: DAY,
      kindMs: 7 * DAY,
    });
  });
});

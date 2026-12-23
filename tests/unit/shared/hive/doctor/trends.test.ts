/**
 * The history of how busy this PC is (DO-11): ten-minute buckets of numbers, and what they show over the last day and over the weeks.
 */
import { describe, expect, it } from 'vitest';
import {
  TREND_VERSION,
  TRENDS,
  TrendHistorySchema,
  emptyTrends,
  prunedTrends,
  trendsOf,
  withBucket,
  withLook,
  type TrendBucket,
  type TrendHistory,
  type TrendLook,
} from '@shared/hive/doctor/trends';
import { property } from '../../../support/property';

const GIB = 1024 ** 3;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 22, 12);

const bucket = (at: number, more: Partial<TrendBucket> = {}): TrendBucket => ({
  at,
  looks: 10,
  memory: 50,
  memoryHigh: 0,
  cpuLooks: 10,
  cpu: 10,
  cpuHigh: 0,
  free: 100 * GIB,
  size: 200 * GIB,
  ...more,
});

const history = (buckets: TrendBucket[]): TrendHistory => ({ version: TREND_VERSION, buckets });

/** The last `hours` of looks, ten a bucket, as `of` says for each of them. */
const recent = (hours: number, of: (index: number) => Partial<TrendBucket> = () => ({})) =>
  history(
    Array.from({ length: hours * 6 }, (_unused, index) =>
      bucket(NOW - (hours * 6 - index) * 10 * MINUTE, of(index)),
    ),
  );

/** One record a day of a drive, oldest first; the last is one hour ago. */
const drive = (freeGiB: number[], size = 200 * GIB) =>
  history(
    freeGiB.map((free, index) =>
      bucket(NOW - HOUR - (freeGiB.length - 1 - index) * DAY, { free: free * GIB, size }),
    ),
  );

describe('the buckets of the history', () => {
  const look: TrendLook = {
    cpuPercent: 90,
    memoryPercent: 86,
    drive: { freeBytes: 50 * GIB, totalBytes: 200 * GIB },
  };

  it('puts the looks of ten minutes into one bucket, with their means and how many were high', () => {
    const first = withLook(null, look, NOW + MINUTE);
    const second = withLook(
      first,
      { ...look, cpuPercent: null, memoryPercent: 40 },
      NOW + 9 * MINUTE,
    );

    expect(first.at).toBe(NOW);
    expect(second).toEqual({
      at: NOW,
      looks: 2,
      memory: 63,
      memoryHigh: 1,
      cpuLooks: 1,
      cpu: 90,
      cpuHigh: 1,
      free: 50 * GIB,
      size: 200 * GIB,
    });
    expect(withLook(second, look, NOW + 10 * MINUTE).looks).toBe(1);
  });

  it('keeps the days that are asked for, and nothing from a clock that is ahead', () => {
    const kept = prunedTrends(
      history([bucket(NOW - 3 * DAY), bucket(NOW - DAY), bucket(NOW + HOUR)]),
      NOW,
      2,
    );

    expect(kept.buckets.map((one) => one.at)).toEqual([NOW - DAY]);
  });

  it('takes a finished bucket in the order of time, and what a clock that went back left over goes', () => {
    const next = withBucket(
      history([bucket(NOW - HOUR), bucket(NOW)]),
      bucket(NOW - MINUTE * 30),
      NOW,
      7,
    );

    expect(next.buckets.map((one) => one.at)).toEqual([NOW - HOUR, NOW - MINUTE * 30]);
    expect(TrendHistorySchema.safeParse(next).success).toBe(true);
  });
});

describe('what the history shows', () => {
  it('says nothing of the last day until six hours of looks are there', () => {
    expect(
      trendsOf(
        recent(5, () => ({ memoryHigh: 10 })),
        NOW,
      ).day,
    ).toBeNull();
    expect(
      trendsOf(
        recent(6, () => ({ memoryHigh: 10 })),
        NOW,
      ).day,
    ).toEqual({
      hours: 6,
      memoryShare: 1,
      cpuShare: 0,
    });
    expect(trendsOf(emptyTrends(), NOW)).toEqual({ day: null, drive: null });
  });

  it('counts the shares of the looks that were high, and the processor only when it was seen for six hours', () => {
    const half = recent(8, (index) => ({
      memoryHigh: index % 2 === 0 ? 10 : 0,
      cpuHigh: 3,
    }));
    expect(trendsOf(half, NOW).day).toEqual({ hours: 8, memoryShare: 0.5, cpuShare: 0.3 });

    const unknownCpu = recent(8, (index) => (index > 0 ? { cpuLooks: 0, cpu: 0 } : {}));
    expect(trendsOf(unknownCpu, NOW).day?.cpuShare).toBeNull();
  });

  it('sees a drive that loses room day after day, and says when it is full at that rate', () => {
    const trends = trendsOf(drive([60, 58, 56, 54, 52, 50]), NOW);

    expect(trends.drive).toEqual({
      lostBytes: 10 * GIB,
      perDayBytes: 2 * GIB,
      days: 6,
      freeBytes: 50 * GIB,
      fullInDays: 25,
    });
  });

  it('says nothing of a drive for one big download, a loss that is small or slow, too few days or old records', () => {
    expect(trendsOf(drive([100, 100, 80, 80, 80, 80]), NOW).drive).toBeNull();
    expect(trendsOf(drive([60, 59, 58, 57]), NOW).drive).toBeNull();
    expect(trendsOf(drive([900, 898, 896, 894, 892, 890]), NOW).drive).toBeNull();
    expect(trendsOf(drive([60, 55, 50]), NOW).drive).toBeNull();
    expect(trendsOf(drive([60, 55, 50, 45]), NOW + 2 * DAY).drive).toBeNull();
    // A drive of another size is another drive: what was before says nothing of it.
    const changed = drive([60, 55, 50, 45]);
    changed.buckets[3] = { ...changed.buckets[3]!, size: 400 * GIB };
    expect(trendsOf(changed, NOW).drive).toBeNull();
  });

  property('holds its bounds for any history', (random) => {
    const series = random.list(0, 40, (index) =>
      bucket(NOW - (40 - index) * random.int(1, 36) * HOUR, {
        looks: random.int(1, 10),
        memoryHigh: 0,
        cpuLooks: random.int(0, 10),
        free: random.chance(0.1) ? null : random.int(0, 200) * GIB,
        size: random.chance(0.9) ? 200 * GIB : 500 * GIB,
      }),
    );
    const trends = trendsOf(history(series.sort((a, b) => a.at - b.at)), NOW);

    if (trends.day !== null) {
      expect(trends.day.hours).toBeGreaterThanOrEqual(TRENDS.minHours);
      expect(trends.day.memoryShare).toBe(0);
    }
    if (trends.drive !== null) {
      expect(trends.drive.lostBytes).toBeGreaterThanOrEqual(TRENDS.driveLostBytes);
      expect(trends.drive.days).toBeGreaterThanOrEqual(TRENDS.driveDays);
      expect(trends.drive.fullInDays).toBeGreaterThanOrEqual(0);
      expect(trends.drive.fullInDays).toBeLessThanOrEqual(TRENDS.driveFullWithinDays);
    }
  });
});

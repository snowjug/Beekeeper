/**
 * The history of how busy this PC is (DO-11), when the user keeps one: ten-minute buckets of numbers, and what they show over time. Pure: looks go in, buckets and trends come out.
 * Numbers only: no program, file or name is in it.
 */
import { z } from 'zod';

export const TRENDS = {
  bucketMs: 10 * 60_000,
  /** A look counts as high from these percentages. */
  memoryHigh: 85,
  cpuHigh: 80,
  /** The memory and the processor are judged on the last day, when at least this many hours of looks are there. */
  windowMs: 24 * 60 * 60_000,
  minHours: 6,
  memoryShare: 0.5,
  cpuShare: 0.3,
  /** The drive of Windows: it lost at least this much, over at least this many days of records, and at the middle rate of loss is full within this many days. */
  driveLostBytes: 5 * 1024 ** 3,
  driveDays: 4,
  driveFullWithinDays: 56,
  /** The most buckets that are kept: thirty days of ten minutes. */
  maxBuckets: 30 * 24 * 6,
  fileBytes: 1024 * 1024,
} as const;

const DAY_MS = 24 * 60 * 60_000;

export const TREND_VERSION = 1;

const Count = z.number().int().min(0).max(1000);
const Percent = z.number().min(0).max(100);

const BucketSchema = z
  .object({
    /** The start of the bucket, in epoch milliseconds. */
    at: z.number().int().nonnegative(),
    looks: z.number().int().min(1).max(1000),
    memory: Percent,
    memoryHigh: Count,
    /** The looks that had a figure of the processors, its mean and how many of them were high. */
    cpuLooks: Count,
    cpu: Percent,
    cpuHigh: Count,
    /** The free bytes of the drive of Windows at the last look, and its size, when they could be told. */
    free: z.number().int().nonnegative().nullable(),
    size: z.number().int().positive().nullable(),
  })
  .strict();

export type TrendBucket = z.infer<typeof BucketSchema>;

export const TrendHistorySchema = z
  .object({
    version: z.literal(TREND_VERSION),
    buckets: z.array(BucketSchema).max(TRENDS.maxBuckets),
  })
  .strict();

export type TrendHistory = z.infer<typeof TrendHistorySchema>;

export const emptyTrends = (): TrendHistory => ({ version: TREND_VERSION, buckets: [] });

/** What one look gives the history. */
export interface TrendLook {
  cpuPercent: number | null;
  memoryPercent: number;
  drive: { freeBytes: number; totalBytes: number } | null;
}

const oneDecimal = (value: number): number => Math.round(value * 10) / 10;

const mean = (before: number, count: number, value: number): number =>
  oneDecimal((before * count + value) / (count + 1));

/** The bucket of `at` with one look more (a new bucket when `bucket` is not of that time). */
export function withLook(bucket: TrendBucket | null, look: TrendLook, at: number): TrendBucket {
  const start = Math.floor(at / TRENDS.bucketMs) * TRENDS.bucketMs;
  const base =
    bucket !== null && bucket.at === start
      ? bucket
      : {
          at: start,
          looks: 0,
          memory: 0,
          memoryHigh: 0,
          cpuLooks: 0,
          cpu: 0,
          cpuHigh: 0,
          free: null,
          size: null,
        };
  const memory = Math.min(100, Math.max(0, look.memoryPercent));
  const cpu = look.cpuPercent;
  return {
    at: start,
    looks: Math.min(1000, base.looks + 1),
    memory: mean(base.memory, base.looks, memory),
    memoryHigh: base.memoryHigh + (memory >= TRENDS.memoryHigh ? 1 : 0),
    cpuLooks: base.cpuLooks + (cpu === null ? 0 : 1),
    cpu: cpu === null ? base.cpu : mean(base.cpu, base.cpuLooks, Math.min(100, Math.max(0, cpu))),
    cpuHigh: base.cpuHigh + (cpu !== null && cpu >= TRENDS.cpuHigh ? 1 : 0),
    free: look.drive?.freeBytes ?? base.free,
    size: look.drive?.totalBytes ?? base.size,
  };
}

/** The history without what is older than `days` days, and without what a clock that went back left ahead of now. */
export function prunedTrends(history: TrendHistory, now: number, days: number): TrendHistory {
  const oldest = now - days * DAY_MS;
  return {
    version: TREND_VERSION,
    buckets: history.buckets.filter((one) => one.at >= oldest && one.at <= now),
  };
}

/** The history with a finished bucket, pruned. */
export function withBucket(
  history: TrendHistory,
  bucket: TrendBucket,
  now: number,
  days: number,
): TrendHistory {
  const kept = prunedTrends(history, now, days).buckets.filter((one) => one.at < bucket.at);
  return { version: TREND_VERSION, buckets: [...kept, bucket].slice(-TRENDS.maxBuckets) };
}

export interface Trends {
  /** Of the last day, when enough of it was watched: hours of looks, and the shares of them that were high. */
  day: { hours: number; memoryShare: number; cpuShare: number | null } | null;
  /** The drive of Windows, when it is filling up: what it lost, what it usually loses a day, what is free and in how long it is full at that rate. */
  drive: {
    lostBytes: number;
    perDayBytes: number;
    days: number;
    freeBytes: number;
    fullInDays: number;
  } | null;
}

export function trendsOf(history: TrendHistory, now: number): Trends {
  const recent = history.buckets.filter((one) => one.at >= now - TRENDS.windowMs && one.at <= now);
  const looks = recent.reduce((sum, one) => sum + one.looks, 0);
  const cpuLooks = recent.reduce((sum, one) => sum + one.cpuLooks, 0);
  const hours = looks / 60;
  const day =
    hours < TRENDS.minHours
      ? null
      : {
          hours,
          memoryShare: recent.reduce((sum, one) => sum + one.memoryHigh, 0) / looks,
          cpuShare:
            cpuLooks / 60 < TRENDS.minHours
              ? null
              : recent.reduce((sum, one) => sum + one.cpuHigh, 0) / cpuLooks,
        };
  return { day, drive: driveTrend(history, now) };
}

/** The middle of these numbers. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? 0) + upper) / 2;
}

/** Judged by the last record of each day, and by the middle of the losses from one day to the next, so that one big download says nothing. */
function driveTrend(history: TrendHistory, now: number): Trends['drive'] {
  const known = history.buckets.filter(
    (one): one is TrendBucket & { free: number; size: number } =>
      one.free !== null && one.size !== null && one.at <= now,
  );
  const last = known.at(-1);
  if (last === undefined || now - last.at > DAY_MS) return null;
  const daily = new Map<number, number>();
  for (const one of known) {
    // Another size is another drive (or a drive made bigger): what was before says nothing of it.
    if (one.size === last.size) daily.set(Math.floor(one.at / DAY_MS), one.free);
  }
  const days = [...daily].sort((a, b) => a[0] - b[0]);
  if (days.length < TRENDS.driveDays) return null;
  const losses = days.slice(1).map(([day, free], index) => {
    const [before, was] = days[index] ?? [day - 1, free];
    return (was - free) / Math.max(1, day - before);
  });
  const perDay = median(losses);
  const lostBytes = (days[0]?.[1] ?? last.free) - last.free;
  if (perDay <= 0 || lostBytes < TRENDS.driveLostBytes) return null;
  const fullInDays = last.free / perDay;
  return fullInDays > TRENDS.driveFullWithinDays
    ? null
    : { lostBytes, perDayBytes: perDay, days: days.length, freeBytes: last.free, fullInDays };
}

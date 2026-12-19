/**
 * What Beekeeper has used of each language model this month: counts only, never what was asked or
 * answered. The file is small, lives on this PC and is the same one the Settings page reads.
 */
import { z } from 'zod';

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

export const UsageCountsSchema = z.object({
  requests: z.number().int().min(0),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  /** US dollars, estimated from the prices the user entered. */
  costUsd: z.number().min(0),
  /** Requests whose cost could not be estimated because no price was entered. */
  unpricedRequests: z.number().int().min(0),
});

export type UsageCounts = z.infer<typeof UsageCountsSchema>;

export const UsageFileSchema = z.object({
  version: z.literal(1),
  /** "2026-12" -> provider id -> counts. */
  months: z.record(
    z.string().regex(MONTH_KEY),
    z.record(z.string().min(1).max(64), UsageCountsSchema),
  ),
});

export type UsageFile = z.infer<typeof UsageFileSchema>;

/** How many months are kept: a year, and the one before it for comparison. */
export const MONTHS_KEPT = 13;

export function emptyUsage(): UsageCounts {
  return { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpricedRequests: 0 };
}

export function emptyUsageFile(): UsageFile {
  return { version: 1, months: {} };
}

/** Whether any usage is kept, for any month: what clearing takes away, whichever month it is from. */
export function hasStoredUsage(file: UsageFile): boolean {
  return Object.values(file.months).some((providers) => Object.keys(providers).length > 0);
}

/** Dollars are kept to a millionth, so sums do not drift. */
function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function addUsage(a: UsageCounts, b: UsageCounts): UsageCounts {
  return {
    requests: a.requests + b.requests,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    costUsd: roundUsd(a.costUsd + b.costUsd),
    unpricedRequests: a.unpricedRequests + b.unpricedRequests,
  };
}

export function totalUsage(providers: Readonly<Record<string, UsageCounts>>): UsageCounts {
  return Object.values(providers).reduce(addUsage, emptyUsage());
}

/** "2026-12": the calendar month of a moment, in the user's time zone. */
export function monthKeyOf(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/** Keeps the newest `keep` months. */
export function pruneMonths(
  months: UsageFile['months'],
  keep: number = MONTHS_KEPT,
): UsageFile['months'] {
  const newest = Object.keys(months).sort().slice(-keep);
  return Object.fromEntries(newest.map((key) => [key, months[key] ?? {}]));
}

/** Dollars left before the limit (never below 0), or null when there is no limit. */
export function remainingUnderLimit(limitUsd: number | null, spentUsd: number): number | null {
  return limitUsd === null ? null : Math.max(0, roundUsd(limitUsd - spentUsd));
}

/** What the Settings page shows for the current month. */
export interface UsageSummary {
  month: string;
  total: UsageCounts;
  byProvider: Array<{ id: string; counts: UsageCounts }>;
  /** The monthly limit in US dollars, or null when there is none. */
  limitUsd: number | null;
  /** Dollars left before the limit (never below 0), or null when there is no limit. */
  remainingUsd: number | null;
  /**
   * Whether any usage is kept at all, also from months before this one. Clearing deletes all of it, so this, and not the
   * count of this month, is what says that there is something to clear.
   */
  stored: boolean;
}

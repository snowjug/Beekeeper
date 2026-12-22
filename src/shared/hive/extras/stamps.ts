/**
 * The times that Beekeeper keeps of what it learned: whole milliseconds since 1970, no later than the last moment of the year 9999, which is the last that a month can be told of with four digits.
 * A stamp that is later is not read (the file that holds it is not one that Beekeeper made), and one that is made is held to the bound, so that what is folded by month can always be placed.
 */
import { z } from 'zod';

/** 9999-12-31T23:59:59.999Z. */
export const STAMP_MAX = 253_402_300_799_999;

export const stampSchema = z.number().int().min(0).max(STAMP_MAX);

/** A time as it is kept: whole, not before 1970 and not after `STAMP_MAX`. */
export function stampOf(time: number): number {
  return Math.min(STAMP_MAX, Math.max(0, Math.round(time)));
}

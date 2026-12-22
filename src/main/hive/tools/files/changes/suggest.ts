/**
 * Which way of sorting a folder to suggest, from what a look at it found (`surveyFolder`). It is a table of rules and no model: the user's own rules come first, then whether the files can be
 * told apart at all, then whether kinds or months tell them apart better. What it says why is counts and the names that the code itself gives folders, never the name of a file.
 */
import type { Strategy } from './organize';
import type { FolderSurvey, WaySummary } from './survey';

/** When one kind holds this share of the files, or more, months tell them apart better than kinds (if they span enough of them). */
export const ONE_KIND_SHARE = 0.8;
/** The months that files must span for months to be worth a folder each. */
export const MONTHS_WORTH = 3;
/** The files, the months and the kinds from which a folder for each kind and, in it, one for each month is worth it. */
export const MANY_FILES = 100;
export const MANY_MONTHS = 6;
export const MANY_KINDS = 3;

export type Suggestion =
  /** The rules of the user place some of the files. */
  | { strategy: 'rules'; why: 'rules'; placed: number }
  /** Every way puts all the files into one folder: sorting would not tell them apart. */
  | { strategy: null; why: 'one-place' }
  /** They are all of one kind, and only the month tells them apart. */
  | { strategy: 'month'; why: 'one-kind'; folder: string; months: number }
  /** Most of them are of one kind, and they span several months. */
  | { strategy: 'month'; why: 'mostly-one-kind'; folder: string; count: number; months: number }
  /** There are many of them, of several kinds, over many months. */
  | { strategy: 'kind-and-month'; why: 'many'; kinds: number; months: number }
  /** They are of several kinds. */
  | { strategy: 'kind'; why: 'kinds'; kinds: number };

const way = (survey: FolderSurvey, strategy: Strategy): WaySummary['folders'] =>
  survey.ways.find((candidate) => candidate.strategy === strategy)?.folders ?? [];

export function suggestWay(survey: FolderSurvey): Suggestion {
  if (survey.ruled > 0) return { strategy: 'rules', why: 'rules', placed: survey.ruled };
  const kinds = way(survey, 'kind');
  const months = way(survey, 'month');
  if (kinds.length <= 1 && months.length <= 1) return { strategy: null, why: 'one-place' };
  const [top] = kinds;
  if (kinds.length === 1 && top !== undefined) {
    return { strategy: 'month', why: 'one-kind', folder: top.name, months: months.length };
  }
  if (
    top !== undefined &&
    top.count >= survey.files * ONE_KIND_SHARE &&
    months.length >= MONTHS_WORTH
  ) {
    return {
      strategy: 'month',
      why: 'mostly-one-kind',
      folder: top.name,
      count: top.count,
      months: months.length,
    };
  }
  if (survey.files >= MANY_FILES && months.length >= MANY_MONTHS && kinds.length >= MANY_KINDS) {
    return { strategy: 'kind-and-month', why: 'many', kinds: kinds.length, months: months.length };
  }
  return { strategy: 'kind', why: 'kinds', kinds: kinds.length };
}

/** A row of the manual checklist (docs/WINDOWS-VERIFICATION.md): its id and the title of its heading. */
export interface DocRow {
  readonly id: string;
  readonly title: string;
}

/** What a test of the Windows project reported. */
export type CheckStatus = 'passed' | 'failed' | 'skipped';

/** One automated check: the title of a test (which starts with the tag of its rows) and how it ended. */
export interface CheckResult {
  title: string;
  status: CheckStatus;
  /** Why a check failed. */
  message?: string;
  /** What a check saw where Windows may legitimately differ; the report lists it. */
  observed?: readonly string[];
}

export type RowStatus = 'PASS' | 'FAIL' | 'SKIPPED' | 'MANUAL';

export interface RowFailure {
  title: string;
  message: string;
}

export interface RowObservation {
  title: string;
  text: string;
}

/** What is known of one row after a run. */
export interface RowSummary {
  id: string;
  title: string;
  status: RowStatus;
  /** How many automated checks name the row: those that passed, failed and were skipped. */
  checks: number;
  passed: number;
  failed: number;
  skipped: number;
  failures: RowFailure[];
  observations: RowObservation[];
  note: string;
  /** A row of the harness itself (WIN-HELPERS), not of the roadmap. */
  pseudo?: true;
  /** A tag of a check that is not a row of the checklist, or a check without a tag: a typo is never silent. */
  unknown?: true;
}

/** The rows in the order of the checklist, then the rows of the harness, then the unknown ones. */
export type Summary = RowSummary[];

export const PSEUDO_ROWS: readonly DocRow[];

/** The rows of the manual checklist, in order, from its headings `### XX-NN: Title` and `#### XX-NN: Title`. */
export function rowsInDoc(markdown: string): DocRow[];

/** The rows tagged at the start of the title of a test: `[VI-10] ...`, `[VI-09, VI-10] ...`. */
export function rowsOfTitle(title: string): string[];

/** The titles of the tests and groups (`it`, `test`, `describe`) of a test file's text, comments left out. */
export function testTitlesInSource(
  source: string,
): { kind: 'it' | 'test' | 'describe'; title: string }[];

/** The rows tagged in the titles of a test file's text, once each, in the order they are first met. */
export function taggedRowsInSource(source: string): string[];

export function summarise(input: { doc: string; results: readonly CheckResult[] }): Summary;

export function renderReport(input: {
  summary: Summary;
  platform: string;
  windowsVersion: string;
  nodeVersion: string;
  when: Date | string | number;
}): string;

export function renderConsole(summary: Summary): string;

/** 1 when a row failed, else 0: a row with no automated check, or whose checks did not run, never fails. */
export function exitCodeOf(summary: Summary): 0 | 1;

/** The checks of a JSON report of Vitest (`--reporter=json`). Throws when it is not one. */
export function resultsOfVitestReport(report: unknown): CheckResult[];

import { canonicalJson } from '@shared/hive/workflow';
import {
  parseRunInput,
  parseRunRecord,
  type RunInput,
  type RunRecord,
} from '@shared/hive/workflowHistory';
import { NOW, type Json } from './support';

/** The id that run n has: 10 characters. */
export const runIdOf = (n: number): string => `run-${String(n).padStart(6, '0')}`;

/** The data of run n as the file holds it: two steps, both done; the later the run, the later it began. */
export function rawRunOf(n: number, change: (draft: Json) => void = () => undefined): Json {
  const draft: Json = {
    id: runIdOf(n),
    workflowId: 'wf-000001',
    digest: 'a1'.repeat(32),
    startedAt: NOW + n * 1000,
    durationMs: 1000 + n,
    ending: 'done',
    steps: [
      { stepId: 's1', result: 'done', durationMs: 600 },
      { stepId: 's2', result: 'done', durationMs: 400 + n },
    ],
  };
  change(draft);
  return draft;
}

/** Run n as the history holds it: read again as every record is, and frozen. */
export function runOf(n: number, change: (draft: Json) => void = () => undefined): RunRecord {
  const read = parseRunRecord(rawRunOf(n, change));
  if (!read.ok) throw new Error(`Not a run: ${read.problem}`);
  return read.record;
}

/** What the one who ran the workflow hands in for run n: the record without its id. */
export function inputOf(n: number, change: (draft: Json) => void = () => undefined): RunInput {
  const read = parseRunInput(
    rawRunOf(n, (draft) => {
      delete draft['id'];
      change(draft);
    }),
  );
  if (!read.ok) throw new Error(`Not a run: ${read.problem}`);
  return read.run;
}

/** The text of a file of these runs (data or records), as the history writes it. */
export const historyText = (runs: readonly unknown[]): string =>
  canonicalJson({ version: 1, runs });

/**
 * A check that no program can make: it needs another Windows user, an antivirus, a share, or the packaged app. It runs nothing. It is
 * listed in the report of `npm run verify:windows` as a check that a person makes, with its steps and what they must find, under the
 * row that it is tagged with: the steps are the only evidence for what it covers.
 */
import { it, type TestContext } from 'vitest';

declare module 'vitest' {
  interface TaskMeta {
    /** The steps of a check that only a person can make, and what they must find; the report lists it. */
    manual?: { steps: string[]; expected: string };
  }
}

export interface ManualCheck {
  /** What the person does, one step to a line, as it would be written in a checklist. */
  steps: readonly string[];
  /** What they must see when it is as it should be. */
  expected: string;
}

/** Says on the task of a test that a person makes it, which is where the report takes it from (with a copy of the steps). */
export function markManual(task: TestContext['task'], check: ManualCheck): void {
  task.meta.manual = { steps: [...check.steps], expected: check.expected };
}

/** A check that a person makes. The test is skipped: nothing is run, and the result carries the steps. */
export function manualCheck(title: string, check: ManualCheck): void {
  it(title, (context) => {
    markManual(context.task, check);
    context.skip('A person makes this check: the report has its steps.');
  });
}

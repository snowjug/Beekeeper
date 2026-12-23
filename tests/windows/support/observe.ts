import type { TestContext } from 'vitest';

declare module 'vitest' {
  interface TaskMeta {
    /** What a check saw where Windows may legitimately differ; the report of `npm run verify:windows` lists it. */
    observed?: string[];
  }
}

/**
 * Says what a check saw where Windows may legitimately differ, so that a person reading the report knows it. It goes to the
 * output of the test, and into the result of the test, which is where the report takes it from (the reporter of Vitest that
 * writes the result keeps no output).
 */
export function observe(task: TestContext['task'], text: string): void {
  console.info(text);
  task.meta.observed = [...(task.meta.observed ?? []), text];
}

/**
 * What the tests of the tidying (ME-13) share: a moment for "now", the newest record that everything is as old as, and builders of the records of a learned document, with `mixed()`: one
 * of each kind of thing that is old, and one of each that is not.
 */
import type { LearnedFile, Outcome } from '@shared/hive/extras/learned';
import { emptyLearned } from '@shared/hive/extras/learned';
import type { Rollup } from '@shared/hive/extras/tidy';
import {
  noUsage,
  withAppOpened,
  withChoice,
  type AppUse,
  type Choice,
  type FolderUse,
  type UsageParts,
} from '@shared/hive/extras/usage';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
/** The newest record of `mixed()`: what everything in it is as old as. */
export const REF = NOW - HOUR;
export const NOTHING = { folded: 0, apps: 0, picks: 0, folders: 0, months: 0 };

export function outcome(n: number, changes: Partial<Outcome> = {}): Outcome {
  return {
    id: `task-${String(n).padStart(6, '0')}`,
    at: REF,
    result: 'succeeded',
    kinds: ['launch'],
    tools: ['open_app'],
    steps: 1,
    problems: 0,
    asked: false,
    screen: false,
    bees: 0,
    seconds: 3,
    ...changes,
  };
}

export const app = (key: string, last: number, changes: Partial<AppUse> = {}): AppUse => ({
  key,
  name: key,
  kind: 'shortcut',
  count: 2,
  first: last - DAY,
  last,
  ...changes,
});

export const pick = (query: string, key: string, last: number): Choice => ({
  query,
  key,
  kind: 'shortcut',
  count: 1,
  last,
});

export const folder = (parts: string[], last: number): FolderUse => ({
  root: 'documents',
  parts,
  count: 1,
  last,
});

export function rollup(month: string, changes: Partial<Rollup> = {}): Rollup {
  return {
    month,
    succeeded: 1,
    failed: 0,
    cancelled: 0,
    kinds: [{ kind: 'launch', succeeded: 1, failed: 0, cancelled: 0 }],
    ...changes,
  };
}

/**
 * One old task, one stale app with its pick, one fresh app with a recent and an old pick, one stale folder and one fresh, and what the user decided of the stale app: the newest record is
 * `REF`. Tidied as of `NOW` it folds 1 task, forgets 1 app, 2 picks (the one of the app and an old one of the app that is kept) and 1 folder, and keeps the decision.
 */
export function mixed(): LearnedFile {
  return {
    ...emptyLearned(),
    outcomes: [
      outcome(1),
      outcome(2, { at: REF - 31 * DAY, result: 'failed', kinds: ['launch', 'mail'] }),
    ],
    apps: [app('notes', REF - DAY), app('old editor', REF - 91 * DAY)],
    choices: [
      pick('notes', 'notes', REF - 2 * DAY),
      pick('write', 'notes', REF - 100 * DAY),
      pick('code', 'old editor', REF - 91 * DAY),
    ],
    folders: [folder(['Clients'], REF - 5 * DAY), folder(['Old'], REF - 120 * DAY)],
    prefs: [
      {
        kind: 'app',
        subject: 'code',
        state: 'on',
        app: { key: 'old editor', name: 'old editor', kind: 'shortcut' },
        at: REF - 100 * DAY,
      },
    ],
  };
}

export const CODE = {
  key: 'visual studio code',
  name: 'Visual Studio Code',
  kind: 'shortcut',
} as const;
export const BLOCKS = { key: 'code blocks', name: 'Code Blocks', kind: 'shortcut' } as const;

/** Counters in which the words were answered `times` times with this app (opened, and picked, each time): ME-07 suggests the app from three. */
export function answeredWords(
  times: number,
  words = 'code',
  app: { key: string; name: string; kind: string } = CODE,
): UsageParts {
  let parts = noUsage();
  for (let n = 0; n < times; n += 1) {
    const opened = withAppOpened(parts, app, NOW + n);
    if (opened === null) throw new Error('not counted');
    const chosen = withChoice(opened, words, app, NOW + n);
    if (chosen === null) throw new Error('not counted');
    parts = chosen;
  }
  return parts;
}

/** A document in which one app is suggested for some words and nothing is decided or was said of suggestions. */
export function noticed(): LearnedFile {
  return { ...emptyLearned(), ...answeredWords(3) };
}

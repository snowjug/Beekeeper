import { describe, expect, it } from 'vitest';
import { canonicalJson, parseWorkflow } from '@shared/hive/workflow';
import {
  isRunId,
  isStepId,
  parseRunInput,
  parseRunRecord,
  RUN_ENDINGS,
  RUN_PROBLEMS,
  STEP_RESULTS,
  WORKFLOW_HISTORY_LIMITS,
  type RunProblem,
} from '@shared/hive/workflowHistory';
import { property, type Random } from '../../support/property';

type Raw = Record<string, unknown>;

const LIMITS = WORKFLOW_HISTORY_LIMITS;
const NOW = 1_700_000_000_000;
const DIGEST = '0123456789abcdef'.repeat(4);

// The closed words, written out here once more: what the page, the file and the report are made of is this list and no other.
const ENDINGS = [
  'done',
  'stopped',
  'declined',
  'refused',
  'failed',
  'not-allowed',
  'not-approved',
  'missing-value',
  'too-long',
];
const RESULTS = ['done', 'declined', 'stopped', 'denied', 'refused', 'failed', 'not-reached'];

const bytes = (text: string): number => new TextEncoder().encode(text).length;

function rawStep(n: number, change: (draft: Raw) => void = () => undefined): Raw {
  const draft: Raw = { stepId: `s${n}`, result: 'done', durationMs: 10 * n };
  change(draft);
  return draft;
}

function rawRun(change: (draft: Raw) => void = () => undefined): Raw {
  const draft: Raw = {
    id: 'run-0000001',
    workflowId: 'wf-000001',
    digest: DIGEST,
    startedAt: NOW,
    durationMs: 1234,
    ending: 'done',
    steps: [rawStep(1), rawStep(2)],
  };
  change(draft);
  return draft;
}

const stepsOf = (draft: Raw): Raw[] => draft['steps'] as Raw[];

function stepAt(draft: Raw, at: number): Raw {
  const step = stepsOf(draft)[at];
  if (step === undefined) throw new Error(`There is no step ${at}.`);
  return step;
}

function problemOf(raw: unknown): RunProblem | 'accepted' {
  const read = parseRunRecord(raw);
  return read.ok ? 'accepted' : read.problem;
}

/** A run of `count` distinct steps. */
const withSteps = (count: number): Raw =>
  rawRun((draft) => {
    draft['steps'] = Array.from({ length: count }, (_unused, at) => rawStep(at + 1));
  });

function nested(depth: number, inner: unknown): unknown {
  let value = inner;
  for (let level = 0; level < depth; level += 1) value = [value];
  return value;
}

describe('the closed words', () => {
  it('are the ways that a run of a workflow ends and the results that a step can have, and no others', () => {
    expect([...RUN_ENDINGS]).toEqual(ENDINGS);
    expect([...STEP_RESULTS]).toEqual(RESULTS);
  });

  it('name every way that a record can be refused, once each', () => {
    expect(new Set(RUN_PROBLEMS).size).toBe(RUN_PROBLEMS.length);
    expect([...RUN_PROBLEMS].sort()).toEqual(
      [
        'bad-digest',
        'bad-duration',
        'bad-ending',
        'bad-id',
        'bad-result',
        'bad-step-id',
        'bad-steps',
        'bad-time',
        'bad-workflow-id',
        'missing-field',
        'no-steps',
        'not-an-object',
        'repeated-step',
        'too-many-steps',
        'unknown-field',
        'unreadable',
      ].sort(),
    );
  });
});

describe('parseRunRecord: what it accepts', () => {
  it('reads a record into a frozen copy that holds the known fields and nothing else', () => {
    const raw = rawRun();
    const read = parseRunRecord(raw);
    if (!read.ok) throw new Error(`refused: ${read.problem}`);
    expect(read.record).toEqual(raw);
    expect(read.record).not.toBe(raw);
    expect(read.record.steps).not.toBe(raw['steps']);
    expect(Object.isFrozen(read.record)).toBe(true);
    expect(Object.isFrozen(read.record.steps)).toBe(true);
    for (const step of read.record.steps) expect(Object.isFrozen(step)).toBe(true);
    expect(Object.keys(read.record).sort()).toEqual([
      'digest',
      'durationMs',
      'ending',
      'id',
      'startedAt',
      'steps',
      'workflowId',
    ]);
    // It is a copy: the object that it was read from can be changed after, and what was read does not change.
    stepAt(raw, 0)['result'] = 'failed';
    raw['ending'] = 'failed';
    expect(read.record.ending).toBe('done');
    expect(read.record.steps[0]?.result).toBe('done');
  });

  it('reads an object that is frozen, and changes nothing in it', () => {
    const raw = rawRun();
    for (const step of stepsOf(raw)) Object.freeze(step);
    Object.freeze(stepsOf(raw));
    Object.freeze(raw);
    expect(problemOf(raw)).toBe('accepted');
  });

  it('reads an object that has no prototype, as JSON.parse and a literal make theirs', () => {
    const bare = Object.assign(Object.create(null) as Raw, rawRun());
    expect(problemOf(bare)).toBe('accepted');
    expect(problemOf(JSON.parse(JSON.stringify(rawRun())))).toBe('accepted');
  });

  it.each(ENDINGS)('accepts the ending %s', (ending) => {
    expect(problemOf(rawRun((draft) => (draft['ending'] = ending)))).toBe('accepted');
  });

  it.each(RESULTS)('accepts the result %s', (result) => {
    expect(problemOf(rawRun((draft) => (stepAt(draft, 0)['result'] = result)))).toBe('accepted');
  });

  it('accepts the values at the edges of what is allowed, and not one past them', () => {
    const edge = (change: (draft: Raw) => void): RunProblem | 'accepted' =>
      problemOf(rawRun(change));
    expect(edge((draft) => (draft['startedAt'] = 0))).toBe('accepted');
    expect(edge((draft) => (draft['startedAt'] = LIMITS.timeMs))).toBe('accepted');
    expect(edge((draft) => (draft['startedAt'] = LIMITS.timeMs + 1))).toBe('bad-time');
    expect(edge((draft) => (draft['durationMs'] = 0))).toBe('accepted');
    expect(edge((draft) => (draft['durationMs'] = LIMITS.durationMs))).toBe('accepted');
    expect(edge((draft) => (draft['durationMs'] = LIMITS.durationMs + 1))).toBe('bad-duration');
    expect(edge((draft) => (stepAt(draft, 0)['durationMs'] = 0))).toBe('accepted');
    expect(edge((draft) => (stepAt(draft, 0)['durationMs'] = LIMITS.durationMs))).toBe('accepted');
    expect(edge((draft) => (stepAt(draft, 0)['durationMs'] = LIMITS.durationMs + 1))).toBe(
      'bad-duration',
    );
    for (const id of ['i'.repeat(8), 'i'.repeat(40), 'AZaz09_-', 'a-_'.repeat(13)]) {
      expect(
        edge((draft) => (draft['id'] = id)),
        id,
      ).toBe('accepted');
      expect(
        edge((draft) => (draft['workflowId'] = id)),
        id,
      ).toBe('accepted');
    }
    for (const id of ['i'.repeat(7), 'i'.repeat(41)]) {
      expect(
        edge((draft) => (draft['id'] = id)),
        id,
      ).toBe('bad-id');
      expect(
        edge((draft) => (draft['workflowId'] = id)),
        id,
      ).toBe('bad-workflow-id');
    }
    for (const id of ['a', 'z', 'a'.repeat(40), 'a0_-', 'x9-_']) {
      expect(
        edge((draft) => (stepAt(draft, 0)['stepId'] = id)),
        id,
      ).toBe('accepted');
    }
    expect(edge((draft) => (stepAt(draft, 0)['stepId'] = 'a'.repeat(41)))).toBe('bad-step-id');
  });

  it('accepts an id that names a property of an object: it is a value, and nothing looks it up', () => {
    for (const name of ['__proto__', 'constructor', 'prototype', 'hasOwnProperty']) {
      const read = parseRunRecord(
        rawRun((draft) => {
          draft['id'] = name.padEnd(8, '_');
          draft['workflowId'] = name.padEnd(8, '_');
          draft['steps'] = [rawStep(1, (step) => (step['stepId'] = 'constructor'))];
        }),
      );
      expect(read.ok, name).toBe(true);
    }
  });

  it('accepts the most steps that a workflow has, and not one more', () => {
    expect(LIMITS.steps).toBe(50);
    expect(problemOf(withSteps(1))).toBe('accepted');
    expect(problemOf(withSteps(50))).toBe('accepted');
    expect(problemOf(withSteps(51))).toBe('too-many-steps');
    expect(problemOf(withSteps(1000))).toBe('too-many-steps');
    expect(problemOf(withSteps(0))).toBe('no-steps');
  });

  it('writes a zero that is negative as zero', () => {
    const read = parseRunRecord(
      rawRun((draft) => {
        draft['startedAt'] = -0;
        draft['durationMs'] = -0;
        stepAt(draft, 0)['durationMs'] = -0;
      }),
    );
    if (!read.ok) throw new Error('refused');
    expect(Object.is(read.record.startedAt, 0)).toBe(true);
    expect(Object.is(read.record.durationMs, 0)).toBe(true);
    expect(Object.is(read.record.steps[0]?.durationMs, 0)).toBe(true);
  });

  it('reads again, to the same record, what the file holds of it', () => {
    const read = parseRunRecord(rawRun());
    if (!read.ok) throw new Error('refused');
    const again = parseRunRecord(JSON.parse(canonicalJson(read.record)));
    expect(again).toEqual(read);
  });
});

describe('parseRunRecord: what it refuses, and says of it', () => {
  const NOT_NUMBERS: unknown[] = [
    '5',
    '',
    null,
    undefined,
    true,
    [5],
    {},
    5n,
    Symbol('five'),
    Object(5),
    () => 5,
  ];
  const BAD_NUMBERS: unknown[] = [
    -1,
    1.5,
    0.1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    2 ** 53,
    2 ** 53 + 2,
    1e21,
    -1e21,
    Number.MAX_VALUE,
    ...NOT_NUMBERS,
  ];
  const NOT_STRINGS: unknown[] = [
    1,
    null,
    undefined,
    true,
    [],
    ['done'],
    {},
    { toString: () => 'done' },
    Symbol('done'),
    () => 'done',
  ];
  const SENTENCES = [
    'Step 3 did not work, so the rest of the workflow was not run.',
    'Stopped. The rest of the workflow was not run.',
    'ENOENT: no such file or directory, open C:\\Users\\someone\\notes.txt',
    '/home/someone/secret.txt',
    'My morning routine',
  ];
  const MEGABYTE = 'x'.repeat(1_000_000);
  /** What is no text, and reads as the text that it holds when a pattern is tried on it: an array that holds it, and an object that says it. */
  const coercing = (text: string): unknown[] => [[text], { toString: () => text }];

  const cases: Array<[string, unknown, RunProblem]> = [];
  const add = (label: string, raw: unknown, problem: RunProblem): void => {
    cases.push([label, raw, problem]);
  };

  for (const raw of [
    null,
    undefined,
    'a record',
    42,
    true,
    [],
    [rawRun()],
    () => rawRun(),
    new Map(),
    new Date(NOW),
    Object.create(rawRun()) as unknown,
  ]) {
    add(`not an object: ${typeof raw}`, raw, 'not-an-object');
  }
  add('an instance of a class', new (class Run {})(), 'not-an-object');
  add(
    'an instance of a class that has the fields',
    Object.assign(new (class Run {})(), rawRun()),
    'not-an-object',
  );

  add('an extra field', { ...rawRun(), note: 'a note' }, 'unknown-field');
  add('a field that holds a name', { ...rawRun(), name: 'My workflow' }, 'unknown-field');
  add('a field that holds a path', { ...rawRun(), path: 'C:\\Users\\me' }, 'unknown-field');
  add('a field that holds an error', { ...rawRun(), error: 'ENOENT' }, 'unknown-field');
  add('a field whose name has a newline', { ...rawRun(), 'a\nb': 1 }, 'unknown-field');
  add('a field of the same name in another case', { ...rawRun(), Id: 'x' }, 'unknown-field');
  add(
    'the own key __proto__ that a parsed file can have',
    JSON.parse(JSON.stringify(rawRun()).replace('{', '{"__proto__":{"polluted":true},')),
    'unknown-field',
  );
  add('the own key constructor', { ...rawRun(), constructor: 'x' }, 'unknown-field');
  add('a key that is a symbol', { ...rawRun(), [Symbol('hidden')]: 1 }, 'unknown-field');
  add(
    'a key that cannot be listed',
    Object.defineProperty(rawRun(), 'hidden', { value: 'x', enumerable: false }),
    'unknown-field',
  );
  const FIELDS: Array<[string, RunProblem]> = [
    ['id', 'bad-id'],
    ['workflowId', 'bad-workflow-id'],
    ['digest', 'bad-digest'],
    ['startedAt', 'bad-time'],
    ['durationMs', 'bad-duration'],
    ['ending', 'bad-ending'],
    ['steps', 'bad-steps'],
  ];
  for (const [name, problem] of FIELDS) {
    add(
      `no ${name}`,
      rawRun((draft) => {
        delete draft[name];
      }),
      'missing-field',
    );
    add(
      `${name} that is there and undefined`,
      rawRun((draft) => (draft[name] = undefined)),
      problem,
    );
  }

  for (const id of [
    '',
    'short-7',
    'x'.repeat(41),
    'has space 1',
    'dot.in.id.12',
    'slash/in/id/12',
    'new\nline-123',
    'trailing-12\n',
    'ünïcödé-123',
    MEGABYTE,
    ...coercing('run-0000001'),
    ...NOT_STRINGS,
    ...SENTENCES,
  ]) {
    add(
      `id ${typeof id}`,
      rawRun((draft) => (draft['id'] = id)),
      'bad-id',
    );
    add(
      `workflowId ${typeof id}`,
      rawRun((draft) => (draft['workflowId'] = id)),
      'bad-workflow-id',
    );
  }
  for (const digest of [
    '',
    'A'.repeat(64),
    'a'.repeat(63),
    'a'.repeat(65),
    'g'.repeat(64),
    `sha256:${'a'.repeat(64)}`,
    `${'a'.repeat(64)}\n`,
    ` ${'a'.repeat(63)}`,
    MEGABYTE,
    ...coercing(DIGEST),
    ...NOT_STRINGS,
    ...SENTENCES,
  ]) {
    add(
      `digest ${typeof digest}`,
      rawRun((draft) => (draft['digest'] = digest)),
      'bad-digest',
    );
  }
  for (const value of [...BAD_NUMBERS, LIMITS.timeMs + 1]) {
    add(
      `startedAt ${typeof value}`,
      rawRun((draft) => (draft['startedAt'] = value)),
      'bad-time',
    );
  }
  for (const value of [...BAD_NUMBERS, LIMITS.durationMs + 1]) {
    add(
      `durationMs ${typeof value}`,
      rawRun((draft) => (draft['durationMs'] = value)),
      'bad-duration',
    );
    add(
      `step durationMs ${typeof value}`,
      rawRun((draft) => (stepAt(draft, 1)['durationMs'] = value)),
      'bad-duration',
    );
  }
  for (const word of [
    '',
    'unknown',
    'DONE',
    'Done',
    ' done',
    'done ',
    'done\n',
    'constructor',
    '__proto__',
    'toString',
    'hasOwnProperty',
    'valueOf',
    'ok',
    'success',
    'succeeded',
    'cancelled',
    'not reached',
    'not-reached',
    'denied',
    MEGABYTE,
    ...NOT_STRINGS,
    ...SENTENCES,
  ]) {
    add(
      `ending ${typeof word}`,
      rawRun((draft) => (draft['ending'] = word)),
      'bad-ending',
    );
  }
  for (const word of [
    '',
    'unknown',
    'DONE',
    ' done',
    'done ',
    'done\n',
    'constructor',
    '__proto__',
    'toString',
    'hasOwnProperty',
    'ok',
    'succeeded',
    'cancelled',
    'skipped',
    'not reached',
    'not_reached',
    'not-allowed',
    'missing-value',
    'too-long',
    MEGABYTE,
    ...NOT_STRINGS,
    ...SENTENCES,
  ]) {
    add(
      `result ${typeof word}`,
      rawRun((draft) => (stepAt(draft, 0)['result'] = word)),
      'bad-result',
    );
  }
  for (const id of [
    '',
    'S1',
    '1a',
    '_a',
    '-a',
    'a'.repeat(41),
    'a\n',
    '\na',
    'a b',
    'a.b',
    '../etc',
    'a/b',
    'ü',
    'A',
    'step id',
    MEGABYTE,
    ...coercing('s1'),
    ...NOT_STRINGS,
    ...SENTENCES,
  ]) {
    add(
      `stepId ${typeof id}`,
      rawRun((draft) => (stepAt(draft, 1)['stepId'] = id)),
      'bad-step-id',
    );
  }

  for (const steps of [{}, 's1', null, undefined, 5, new Set(), { length: 1, 0: rawStep(1) }]) {
    add(
      `steps that is ${typeof steps}`,
      rawRun((draft) => (draft['steps'] = steps)),
      'bad-steps',
    );
  }
  add('no step', withSteps(0), 'no-steps');
  add('51 steps', withSteps(51), 'too-many-steps');
  add(
    'an array of the length of the largest array, with no step in it',
    rawRun((draft) => (draft['steps'] = new Array<unknown>(2 ** 32 - 1))),
    'too-many-steps',
  );
  add(
    'a hole in the steps',
    rawRun((draft) => {
      const steps = new Array<unknown>(3);
      steps[0] = rawStep(1);
      steps[2] = rawStep(3);
      draft['steps'] = steps;
    }),
    'not-an-object',
  );
  for (const step of [null, undefined, 's1', 5, [], [rawStep(1)], () => rawStep(1)]) {
    add(
      `a step that is ${typeof step}`,
      rawRun((draft) => (draft['steps'] = [rawStep(1), step])),
      'not-an-object',
    );
  }
  add(
    'a step with an extra field',
    rawRun((draft) => (stepAt(draft, 0)['tool'] = 'open_app')),
    'unknown-field',
  );
  add(
    'a step with a note',
    rawRun((draft) => (stepAt(draft, 1)['note'] = 'it did not work')),
    'unknown-field',
  );
  for (const name of ['stepId', 'result', 'durationMs']) {
    add(
      `a step with no ${name}`,
      rawRun((draft) => {
        delete stepAt(draft, 1)[name];
      }),
      'missing-field',
    );
  }
  add(
    'a step id that is repeated next to itself',
    rawRun((draft) => (draft['steps'] = [rawStep(1), rawStep(1)])),
    'repeated-step',
  );
  add(
    'a step id that is repeated after another',
    rawRun((draft) => (draft['steps'] = [rawStep(1), rawStep(2), rawStep(1)])),
    'repeated-step',
  );
  add(
    'the last of 50 steps that has the id of the first',
    rawRun((draft) => {
      const steps = Array.from({ length: 50 }, (_unused, at) => rawStep(at + 1));
      steps[49] = rawStep(1);
      draft['steps'] = steps;
    }),
    'repeated-step',
  );

  it.each(cases)('refuses %s', (_label, raw, problem) => {
    expect(problemOf(raw)).toBe(problem);
  });

  it('says only a word of a closed list, and never what it was given: no part of the input is in the answer', () => {
    const marker = 'SECRET-MARKER-7391';
    const hostile = [
      rawRun((draft) => (draft['ending'] = `${marker} did not work`)),
      rawRun((draft) => (draft['workflowId'] = `${marker} My workflow`)),
      rawRun((draft) => (stepAt(draft, 0)['stepId'] = `C:\\Users\\${marker}`)),
      rawRun((draft) => (stepAt(draft, 1)['result'] = marker)),
      rawRun((draft) => (draft[marker] = marker)),
      rawRun((draft) => (draft['digest'] = marker.repeat(10))),
      { [marker]: marker },
    ];
    for (const raw of hostile) {
      const read = parseRunRecord(raw);
      expect(read.ok).toBe(false);
      const text = JSON.stringify(read);
      expect(text).not.toContain(marker);
      expect(Object.keys(read)).toEqual(['ok', 'problem']);
      expect(RUN_PROBLEMS).toContain(read.ok ? '' : read.problem);
      expect(text.length).toBeLessThan(60);
    }
  });

  it('does not pollute what every object inherits, whatever a file says', () => {
    const text = `{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"id":"x"}`;
    expect(parseRunRecord(JSON.parse(text)).ok).toBe(false);
    expect(parseRunInput(JSON.parse(text)).ok).toBe(false);
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
    expect(({} as Raw)['polluted']).toBeUndefined();
  });

  it('does not walk into what is nested: a value that is a hundred thousand levels deep is refused as any other', () => {
    const deep = nested(100_000, 'done');
    expect(problemOf(deep)).toBe('not-an-object');
    expect(problemOf(rawRun((draft) => (draft['ending'] = deep)))).toBe('bad-ending');
    expect(problemOf(rawRun((draft) => (draft['id'] = deep)))).toBe('bad-id');
    expect(problemOf(rawRun((draft) => (stepAt(draft, 0)['stepId'] = deep)))).toBe('bad-step-id');
    expect(problemOf(rawRun((draft) => (draft['steps'] = [deep])))).toBe('not-an-object');
    expect(problemOf(rawRun((draft) => (draft['steps'] = nested(100_000, rawStep(1)))))).toBe(
      'not-an-object',
    );
    let object: Raw = { done: true };
    for (let level = 0; level < 100_000; level += 1) object = { inner: object };
    expect(problemOf(rawRun((draft) => (draft['workflowId'] = object)))).toBe('bad-workflow-id');
    expect(problemOf(rawRun((draft) => (draft['steps'] = [object])))).toBe('unknown-field');
  });

  it('does not throw, whatever the object does when it is read, and does not say what it threw', () => {
    const fail = (): never => {
      throw new Error('SECRET-MARKER C:\\Users\\someone');
    };
    /** The objects that throw when they are read, as a record has them, or as an input has them (no id). */
    const hostile = (withId: boolean): unknown[] => {
      const base = (change: (draft: Raw) => void = () => undefined): Raw =>
        rawRun((draft) => {
          if (!withId) delete draft['id'];
          change(draft);
        });
      const getter = base();
      Object.defineProperty(getter, 'ending', { enumerable: true, get: fail });
      const stepGetter = base();
      Object.defineProperty(stepAt(stepGetter, 0), 'result', { enumerable: true, get: fail });
      return [
        getter,
        stepGetter,
        new Proxy(base(), { ownKeys: fail }),
        new Proxy(base(), { getPrototypeOf: fail }),
        new Proxy(base(), { get: fail }),
        base((draft) => (draft['steps'] = new Proxy([rawStep(1)], { get: fail }))),
      ];
    };
    for (const raw of hostile(true)) {
      const read = parseRunRecord(raw);
      expect(read, 'a record').toEqual({ ok: false, problem: 'unreadable' });
      expect(JSON.stringify(read)).not.toContain('SECRET');
    }
    for (const raw of hostile(false)) {
      const read = parseRunInput(raw);
      expect(read, 'an input').toEqual({ ok: false, problem: 'unreadable' });
      expect(JSON.stringify(read)).not.toContain('SECRET');
    }
  });

  it('reads what a getter says once, so that a value that changes between two reads is not checked as one and written as another', () => {
    let reads = 0;
    const raw = rawRun();
    Object.defineProperty(raw, 'ending', {
      enumerable: true,
      get: () => {
        reads += 1;
        return reads === 1 ? 'done' : 'My secret words';
      },
    });
    const read = parseRunRecord(raw);
    if (!read.ok) throw new Error('refused');
    expect(read.record.ending).toBe('done');
    expect(reads).toBe(1);
  });
});

describe('parseRunInput: what the integrator hands in', () => {
  it('reads a run that has no id, to a frozen copy of it', () => {
    const raw = rawRun((draft) => {
      delete draft['id'];
    });
    const read = parseRunInput(raw);
    if (!read.ok) throw new Error(`refused: ${read.problem}`);
    expect(read.run).toEqual(raw);
    expect(read.run).not.toBe(raw);
    expect(Object.isFrozen(read.run)).toBe(true);
    expect(Object.isFrozen(read.run.steps)).toBe(true);
    expect(Object.isFrozen(read.run.steps[0])).toBe(true);
  });

  it('refuses a run that has an id: the store makes it, and what a caller says of it is not taken', () => {
    expect(parseRunInput(rawRun())).toEqual({ ok: false, problem: 'unknown-field' });
  });

  it('refuses what a record is refused for', () => {
    const run = (change: (draft: Raw) => void): unknown =>
      rawRun((draft) => {
        delete draft['id'];
        change(draft);
      });
    expect(parseRunInput(run(() => undefined)).ok).toBe(true);
    expect(parseRunInput(run((draft) => (draft['ending'] = 'My words')))).toEqual({
      ok: false,
      problem: 'bad-ending',
    });
    expect(parseRunInput(run((draft) => delete draft['digest']))).toEqual({
      ok: false,
      problem: 'missing-field',
    });
    expect(parseRunInput(run((draft) => (draft['steps'] = [])))).toEqual({
      ok: false,
      problem: 'no-steps',
    });
    expect(parseRunInput(null)).toEqual({ ok: false, problem: 'not-an-object' });
  });
});

describe('the ids', () => {
  it('says what an id of a run is: letters, digits, - and _, 8 to 40 of them', () => {
    expect(isRunId('run-0000001')).toBe(true);
    expect(isRunId('a'.repeat(8))).toBe(true);
    expect(isRunId('a'.repeat(40))).toBe(true);
    for (const bad of [
      'a'.repeat(7),
      'a'.repeat(41),
      'a b c d e f',
      'a.b.c.d.e.f',
      'run\n12345',
      5,
      null,
      undefined,
    ]) {
      expect(isRunId(bad)).toBe(false);
    }
  });

  it('says what an id of a step is', () => {
    expect(isStepId('s1')).toBe(true);
    expect(isStepId('a'.repeat(40))).toBe(true);
    for (const bad of ['', 'S1', '1a', 'a'.repeat(41), 'a\n', 5, null, undefined]) {
      expect(isStepId(bad)).toBe(false);
    }
  });

  property('agrees with the format of the id of a step in a workflow, for any text', (random) => {
    const alphabet = [...'abcxyzABZ09_- .\n/é'];
    const id = random.text(0, 44, alphabet);
    const workflow = {
      format: 'beekeeper-workflow',
      version: 1,
      name: 'A workflow',
      description: 'What it is for',
      params: [],
      steps: [
        { id, tool: 'open_app', args: { name: 'x' }, intent: '', maxRisk: 'low', derived: [] },
      ],
      source: 'written',
    };
    expect(isStepId(id), JSON.stringify(id)).toBe(parseWorkflow(workflow).ok);
  });

  it('agrees with the format of the id of a step in a workflow, at the edges', () => {
    for (const id of ['a', 'a'.repeat(40), 'a'.repeat(41), '', 'A', '0', '_', 'a\n', 'a-b_c9']) {
      const workflow = {
        format: 'beekeeper-workflow',
        version: 1,
        name: 'A workflow',
        description: 'What it is for',
        params: [],
        steps: [
          { id, tool: 'open_app', args: { name: 'x' }, intent: '', maxRisk: 'low', derived: [] },
        ],
        source: 'written',
      };
      expect(isStepId(id), JSON.stringify(id)).toBe(parseWorkflow(workflow).ok);
    }
  });
});

describe('how much a file of runs can be', () => {
  const longest = (words: readonly string[]): string =>
    [...words].sort((a, b) => b.length - a.length)[0] ?? '';

  it('is never more than the file may be: the longest of 200 runs, with the most steps, the longest ids and the largest numbers, is not past it', () => {
    const run = {
      id: 'i'.repeat(40),
      workflowId: 'w'.repeat(40),
      digest: 'f'.repeat(64),
      startedAt: LIMITS.timeMs,
      durationMs: LIMITS.durationMs,
      ending: longest(RUN_ENDINGS),
      steps: Array.from({ length: LIMITS.steps }, (_unused, at) => ({
        stepId: `s${String(at).padStart(2, '0')}`.padEnd(40, 'z'),
        result: longest(STEP_RESULTS),
        durationMs: LIMITS.durationMs,
      })),
    };
    expect(parseRunRecord(run).ok).toBe(true);
    expect(LIMITS.runs).toBe(200);
    const record = bytes(canonicalJson(run));
    const file = bytes(
      canonicalJson({ version: 1, runs: Array.from({ length: LIMITS.runs }, () => run) }),
    );
    // The figures that the comment of the limit gives.
    expect(record).toBe(5_370);
    expect(file).toBe(1_074_222);
    expect(file).toBeLessThan(LIMITS.fileBytes);
    expect(LIMITS.fileBytes).toBeLessThanOrEqual(2 * file);
  });

  it('has the caps that the format is read and written by: 200 runs, 50 steps, ids of 8 to 40 characters, 366 days, the last time that a Date can show, and 2 MiB; and a time past the last makes a Date that cannot be shown', () => {
    expect({ ...LIMITS }).toEqual({
      runs: 200,
      steps: 50,
      idMin: 8,
      idMax: 40,
      durationMs: 366 * 24 * 60 * 60 * 1000,
      timeMs: 8_640_000_000_000_000,
      fileBytes: 2 * 1024 * 1024,
    });
    expect(new Date(LIMITS.timeMs).toISOString()).toBe('+275760-09-13T00:00:00.000Z');
    expect(() => new Date(LIMITS.timeMs + 1).toISOString()).toThrow('Invalid time value');
  });
});

// --- Properties ------------------------------------------------------------------------------------------------------------------------------------------------------

const ID_FORMAT = /^[A-Za-z0-9_-]{8,40}$/;
const STEP_FORMAT = /^[a-z][a-z0-9_-]{0,39}$/;
const DIGEST_FORMAT = /^[0-9a-f]{64}$/;

function whole(value: unknown, most: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= most;
}

/** What a record must be, written once more and apart from the reader: every string is a closed word or has the form of an id, and every number is whole and within its cap. */
function mustBeAccepted(raw: Raw): boolean {
  const steps = raw['steps'];
  const exactly = (value: Raw, names: string[]): boolean =>
    Object.keys(value).sort().join() === names.sort().join();
  if (!exactly(raw, ['id', 'workflowId', 'digest', 'startedAt', 'durationMs', 'ending', 'steps'])) {
    return false;
  }
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 50) return false;
  const objects = steps as unknown[];
  if (!objects.every((step) => typeof step === 'object' && step !== null && !Array.isArray(step))) {
    return false;
  }
  const list = objects as Raw[];
  if (new Set(list.map((step) => step['stepId'])).size !== list.length) return false;
  const text = (value: unknown, format: RegExp): boolean =>
    typeof value === 'string' && format.test(value);
  const word = (value: unknown, words: string[]): boolean =>
    typeof value === 'string' && words.includes(value);
  return (
    text(raw['id'], ID_FORMAT) &&
    text(raw['workflowId'], ID_FORMAT) &&
    text(raw['digest'], DIGEST_FORMAT) &&
    whole(raw['startedAt'], 8_640_000_000_000_000) &&
    whole(raw['durationMs'], 31_622_400_000) &&
    word(raw['ending'], ENDINGS) &&
    list.every(
      (step) =>
        exactly(step, ['stepId', 'result', 'durationMs']) &&
        text(step['stepId'], STEP_FORMAT) &&
        word(step['result'], RESULTS) &&
        whole(step['durationMs'], 31_622_400_000),
    )
  );
}

const ID_CHARS = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'];
const HEX = [...'0123456789abcdef'];
const WORD_CHARS = [...'abcdefghijklmnopqrstuvwxyz0123456789_-'];

function validRun(random: Random): Raw {
  return {
    id: random.text(8, 40, ID_CHARS),
    workflowId: random.text(8, 40, ID_CHARS),
    digest: random.text(64, 64, HEX),
    startedAt: random.int(0, 4_000_000_000_000),
    durationMs: random.int(0, 3_000_000),
    ending: random.pick(ENDINGS),
    steps: random.list(1, 50, (at) => ({
      stepId: `s${at}_${random.text(0, 10, WORD_CHARS)}`,
      result: random.pick(RESULTS),
      durationMs: random.int(0, 300_000),
    })),
  };
}

/** A value that may stand where a word, an id or a number should: some of them do, most do not. */
function anything(random: Random): unknown {
  switch (random.int(0, 11)) {
    case 0:
      return random.text(0, 60);
    case 1:
      return random.text(0, 50, WORD_CHARS);
    case 2:
      return random.pick([...ENDINGS, ...RESULTS]);
    case 3:
      return random.int(-5, 3_000_000);
    case 4:
      return random.pick([
        Number.NaN,
        Number.POSITIVE_INFINITY,
        1.5,
        -0,
        2 ** 53,
        1e21,
        LIMITS.timeMs,
        LIMITS.timeMs + 1,
        LIMITS.durationMs,
        LIMITS.durationMs + 1,
      ]);
    case 5:
      return random.chance(0.2)
        ? undefined
        : random.pick([null, true, false, [], {}, [1], { a: 1 }, ['done']]);
    case 6:
      return random.text(8, 40, ID_CHARS);
    case 7:
      return random.text(60, 70, HEX);
    case 8:
      return random.text(0, 45, [...'abcxyz09_-']);
    case 9:
      return `${random.pick(ENDINGS)}${random.pick(['', '\n', ' ', 'x'])}`;
    case 10:
      return random.pick(['x'.repeat(10_000), 'x'.repeat(1_000_000)]);
    default:
      return random.pick(['constructor', '__proto__', 'toString', 'hasOwnProperty']);
  }
}

/** A value for a slot, of the kind that it takes: often one that fits, otherwise anything. */
function valueFor(
  random: Random,
  kind: 'id' | 'digest' | 'time' | 'duration' | 'ending' | 'stepId' | 'result',
): unknown {
  if (random.chance(0.5)) {
    switch (kind) {
      case 'id':
        return random.text(8, 40, ID_CHARS);
      case 'digest':
        return random.text(64, 64, HEX);
      case 'time':
        return random.pick([0, LIMITS.timeMs, random.int(0, 4_000_000_000_000)]);
      case 'duration':
        return random.pick([0, LIMITS.durationMs, random.int(0, 3_000_000)]);
      case 'ending':
        return random.pick(ENDINGS);
      case 'stepId':
        return `x${random.text(0, 12, WORD_CHARS)}`;
      case 'result':
        return random.pick(RESULTS);
    }
  }
  return anything(random);
}

/**
 * Does one damage to a record that was valid: a field or a step is given a value that fits it or is anything, an extra key is added, a key is taken away, a step is repeated, or the steps
 * are replaced. False once the steps are no longer a list of steps.
 */
function damage(random: Random, raw: Raw): boolean {
  const list: unknown = raw['steps'];
  if (!Array.isArray(list)) return false;
  const steps = list as Raw[];
  const step = random.pick(steps);
  switch (random.int(0, 12)) {
    case 0:
      raw['id'] = valueFor(random, 'id');
      break;
    case 1:
      raw['workflowId'] = valueFor(random, 'id');
      break;
    case 2:
      raw['digest'] = valueFor(random, 'digest');
      break;
    case 3:
      raw['startedAt'] = valueFor(random, 'time');
      break;
    case 4:
      raw['durationMs'] = valueFor(random, 'duration');
      break;
    case 5:
      raw['ending'] = valueFor(random, 'ending');
      break;
    case 6:
      step['stepId'] = valueFor(random, 'stepId');
      break;
    case 7:
      step['result'] = valueFor(random, 'result');
      break;
    case 8:
      step['durationMs'] = valueFor(random, 'duration');
      break;
    case 9: {
      const target = random.chance() ? raw : step;
      target[random.text(1, 12)] = anything(random);
      break;
    }
    case 10: {
      const target = random.chance() ? raw : step;
      const keys = Object.keys(target);
      if (keys.length > 0) delete target[random.pick(keys)];
      break;
    }
    case 11:
      steps.push({ ...step });
      break;
    default:
      raw['steps'] = anything(random);
      return false;
  }
  return true;
}

describe('parseRunRecord: properties', () => {
  property(
    'accepts a record when, and only when, every string in it is a closed word or has the form of an id and every number is whole and within its cap',
    (random) => {
      const raw = validRun(random);
      expect(parseRunRecord(raw).ok).toBe(true);
      const turns = random.int(1, 4);
      for (let turn = 0; turn < turns; turn += 1) {
        if (!damage(random, raw)) break;
      }
      const read = parseRunRecord(raw);
      expect(read.ok, JSON.stringify(raw).slice(0, 300)).toBe(mustBeAccepted(raw));
      if (read.ok) {
        expect(canonicalJson(read.record)).toBe(canonicalJson(raw));
      } else {
        expect(RUN_PROBLEMS).toContain(read.problem);
        expect(JSON.stringify(read).length).toBeLessThan(60);
      }
    },
    { runs: 400 },
  );

  property('keeps what it accepts through the text of a file and back', (random) => {
    const raw = validRun(random);
    const read = parseRunRecord(raw);
    if (!read.ok) throw new Error(`refused: ${read.problem}`);
    const again = parseRunRecord(JSON.parse(canonicalJson(read.record)));
    expect(again).toEqual(read);
  });
});

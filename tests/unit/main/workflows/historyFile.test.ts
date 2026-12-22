import { describe, expect, it } from 'vitest';
import { canonicalJson } from '@shared/hive/workflow';
import { WORKFLOW_HISTORY_LIMITS, type RunRecord } from '@shared/hive/workflowHistory';
import { HistoryFile, historyFileText, type HistoryLoad } from '@main/workflows/historyFile';
import { WorkflowWriteError } from '@main/workflows/ports';
import { propertyAsync } from '../../support/property';
import { historyText, rawRunOf, runIdOf, runOf } from './historySupport';
import {
  errno,
  FakeWorkflowFiles,
  flush,
  gate,
  NOW,
  raise,
  raised,
  rejection,
  sha256,
  utf8,
  type Json,
} from './support';

const NAME = 'workflow-history.json';
const MEBIBYTE = 1024 * 1024;
const LIMIT = WORKFLOW_HISTORY_LIMITS.runs;

function setup() {
  const files = new FakeWorkflowFiles();
  const pauses: number[] = [];
  const file = new HistoryFile({
    files,
    sha256,
    pause: (ms) => {
      pauses.push(ms);
    },
  });
  return { files, file, pauses };
}

function ready(load: HistoryLoad): Extract<HistoryLoad, { state: 'ready' }> {
  if (load.state !== 'ready') throw new Error(`It is not ready: ${JSON.stringify(load)}`);
  return load;
}

/** The fingerprint of the damaged file that a load found. */
function fingerprintIn(load: HistoryLoad): string {
  if (load.state !== 'damaged') throw new Error(`It is not damaged: ${JSON.stringify(load)}`);
  return load.fingerprint;
}

const idsOf = (load: HistoryLoad): string[] => ready(load).runs.map((one) => one.id);

/** The runs that the file holds: none when there is no file yet. */
const heldBy = (load: HistoryLoad): readonly RunRecord[] =>
  load.state === 'absent' ? [] : ready(load).runs;

/** The runs 1 to `count`, the newest (the highest number) first, as the file lists them. */
const newestFirst = (count: number): Json[] =>
  Array.from({ length: count }, (_unused, at) => rawRunOf(count - at));

/** A record that is not what a record is, though it is typed as one: what a bug in the one who asks would hand in. */
const forged = (change: Json, n = 1): RunRecord => ({ ...runOf(n), ...change });

describe('HistoryFile: opening the file', () => {
  it('finds nothing when there is no file, and reads workflow-history.json and no other file', () => {
    const { files, file } = setup();
    files.seed('workflows.json', 'the workflows');
    expect(file.load()).toEqual({ state: 'absent' });
    expect(files.log.filter((line) => line.startsWith('read '))).toEqual([`read ${NAME}`]);
  });

  it('reads every run again as a run is read: frozen, in the order of the file, newest first', () => {
    const { files, file } = setup();
    files.seed(NAME, historyText([rawRunOf(3), rawRunOf(2), rawRunOf(1)]));
    const load = ready(file.load());
    expect(load.runs).toEqual([runOf(3), runOf(2), runOf(1)]);
    expect(load.dropped).toBe(0);
    for (const run of load.runs) {
      expect(Object.isFrozen(run)).toBe(true);
      expect(Object.isFrozen(run.steps)).toBe(true);
    }
  });

  it('is ready, and not absent, for a file with no run in it', () => {
    const { files, file } = setup();
    files.seed(NAME, historyText([]));
    expect(file.load()).toEqual({ state: 'ready', runs: [], dropped: 0 });
  });

  it('reads a file again at every look, and does not clean again once it has cleaned', () => {
    const { files, file } = setup();
    files.seed(NAME, historyText([rawRunOf(1)]));
    expect(idsOf(file.load())).toEqual([runIdOf(1)]);
    files.seed(NAME, historyText([rawRunOf(2), rawRunOf(1)]));
    expect(idsOf(file.load())).toEqual([runIdOf(2), runIdOf(1)]);
    expect(files.reads()).toBe(2);
    expect(files.staleCalls).toBe(1);
  });
});

describe('HistoryFile: runs that are left out', () => {
  const marker = 'My secret workflow';
  const withProtoKey = JSON.parse(
    JSON.stringify(rawRunOf(5)).replace('{', '{"__proto__":{"polluted":true},'),
  ) as unknown;
  const bad: Array<[string, unknown]> = [
    ['not an object', 'a run'],
    ['null', null],
    ['a list', [rawRunOf(5)]],
    ['a number', 5],
    ['a run with a field of its own', { ...rawRunOf(5), note: marker }],
    ['a run with the own key __proto__', withProtoKey],
    [
      'a run with no ending',
      rawRunOf(5, (draft) => {
        delete draft['ending'];
      }),
    ],
    [
      'a run with an ending that is not a word of the list',
      rawRunOf(5, (d) => (d['ending'] = 'cancelled')),
    ],
    ['a run whose workflow is a name', rawRunOf(5, (d) => (d['workflowId'] = marker))],
    ['a run with an id of seven characters', rawRunOf(5, (d) => (d['id'] = 'run-007'))],
    ['a run with a digest that is not one', rawRunOf(5, (d) => (d['digest'] = 'A'.repeat(64)))],
    ['a run with a time that has a fraction', rawRunOf(5, (d) => (d['startedAt'] = 1.5))],
    ['a run with a duration below zero', rawRunOf(5, (d) => (d['durationMs'] = -1))],
    ['a run with no step', rawRunOf(5, (d) => (d['steps'] = []))],
    [
      'a run with 51 steps',
      rawRunOf(5, (d) => {
        d['steps'] = Array.from({ length: 51 }, (_unused, at) => ({
          stepId: `s${at}`,
          result: 'done',
          durationMs: 1,
        }));
      }),
    ],
    [
      'a run with a step id that has a newline',
      rawRunOf(5, (d) => (d['steps'] = [{ stepId: 's1\n', result: 'done', durationMs: 1 }])),
    ],
    [
      'a run with a step id that is repeated',
      rawRunOf(5, (d) => {
        d['steps'] = [
          { stepId: 's1', result: 'done', durationMs: 1 },
          { stepId: 's1', result: 'failed', durationMs: 1 },
        ];
      }),
    ],
    [
      'a run with a step whose result is a sentence',
      rawRunOf(5, (d) => {
        d['steps'] = [{ stepId: 's1', result: 'It did not work: ENOENT', durationMs: 1 }];
      }),
    ],
  ];

  it.each(bad)(
    'leaves out a run that is %s, counts it, and keeps the runs around it',
    (_what, run) => {
      const { files, file } = setup();
      files.seed(NAME, historyText([rawRunOf(3), run, rawRunOf(1)]));
      expect(file.load()).toEqual({ state: 'ready', runs: [runOf(3), runOf(1)], dropped: 1 });
      expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
    },
  );

  it('keeps the first of two runs that have the same id, leaves out the second, and counts it', () => {
    const { files, file } = setup();
    const again = rawRunOf(2, (draft) => (draft['ending'] = 'failed'));
    files.seed(NAME, historyText([rawRunOf(2), rawRunOf(1), again]));
    expect(file.load()).toEqual({ state: 'ready', runs: [runOf(2), runOf(1)], dropped: 1 });
  });

  it('keeps two runs that are the same in everything but their id', () => {
    const { files, file } = setup();
    const twin = rawRunOf(1, (draft) => (draft['id'] = runIdOf(2)));
    files.seed(NAME, historyText([rawRunOf(1), twin]));
    expect(ready(file.load()).runs).toHaveLength(2);
  });

  it('counts every run that is left out, of every kind', () => {
    const { files, file } = setup();
    files.seed(
      NAME,
      historyText([
        'not a run',
        rawRunOf(4),
        { ...rawRunOf(3), note: 'x' },
        rawRunOf(4),
        rawRunOf(2),
        null,
      ]),
    );
    expect(file.load()).toEqual({
      state: 'ready',
      runs: [runOf(4), runOf(2)],
      dropped: 4,
    });
  });

  it('keeps 200 runs and no more: it is the first 200, the newest, and the ones past them are counted', () => {
    expect(LIMIT).toBe(200);
    for (const [count, kept, dropped] of [
      [199, 199, 0],
      [200, 200, 0],
      [201, 200, 1],
      [250, 200, 50],
    ] as const) {
      const { files, file } = setup();
      files.seed(NAME, historyText(newestFirst(count)));
      const load = ready(file.load());
      expect(load.runs, String(count)).toHaveLength(kept);
      expect(load.dropped, String(count)).toBe(dropped);
      expect(load.runs[0]?.id).toBe(runIdOf(count));
      expect(load.runs[kept - 1]?.id).toBe(runIdOf(count - kept + 1));
    }
  });

  it('takes the first 200 that are valid, so that a run that is left out does not take the place of one that is kept', () => {
    const { files, file } = setup();
    const runs = newestFirst(205);
    runs[100] = { not: 'a run' };
    files.seed(NAME, historyText(runs));
    const load = ready(file.load());
    expect(load.runs).toHaveLength(200);
    expect(load.dropped).toBe(5);
    expect(load.runs.map((one) => one.id)).not.toContain(runIdOf(205 - 100));
    expect(load.runs[199]?.id).toBe(runIdOf(205 - 200));
  });
});

describe('HistoryFile: a file that is damaged', () => {
  /** A file that is valid but for one byte inside an id, which is not UTF-8: read as text it would be an id with a replacement character in it. */
  function invalidUtf8(): Uint8Array {
    const bytes = utf8(historyText([rawRunOf(1)]));
    bytes[bytes.indexOf('r'.charCodeAt(0))] = 0xff;
    return bytes;
  }

  const damaged: Array<[string, string | Uint8Array, string]> = [
    ['not JSON', 'not json', 'parse'],
    ['empty', '', 'parse'],
    ['cut off', '{"runs":[', 'parse'],
    ['written with a byte-order mark', `\ufeff${historyText([rawRunOf(1)])}`, 'parse'],
    ['not UTF-8, in the middle of a text that is otherwise valid', invalidUtf8(), 'parse'],
    ['a list', '[]', 'schema'],
    ['null', 'null', 'schema'],
    ['a number', '7', 'schema'],
    ['a text', '"runs"', 'schema'],
    ['of another version', JSON.stringify({ version: 2, runs: [] }), 'version'],
    ['of version zero', JSON.stringify({ version: 0, runs: [] }), 'version'],
    ['of a version that is a text', JSON.stringify({ version: '1', runs: [] }), 'version'],
    ['of no version', JSON.stringify({ runs: [] }), 'version'],
    ['of another version, and of another shape too', JSON.stringify({ version: 2 }), 'version'],
    [
      'with a field that it should not have',
      JSON.stringify({ version: 1, runs: [], x: 1 }),
      'schema',
    ],
    ['with no runs', JSON.stringify({ version: 1 }), 'schema'],
    ['with runs that are no list', JSON.stringify({ version: 1, runs: {} }), 'schema'],
    ['with runs that are text', JSON.stringify({ version: 1, runs: 'none' }), 'schema'],
    ['the file of the workflows', JSON.stringify({ version: 1, records: [] }), 'schema'],
    [
      'nested a hundred thousand levels deep',
      `${'['.repeat(100_000)}${']'.repeat(100_000)}`,
      'schema',
    ],
  ];

  it.each(damaged)('is damaged when it is %s, and says why', (_what, content, reason) => {
    const { files, file } = setup();
    files.seed(NAME, content);
    expect(file.load()).toMatchObject({ state: 'damaged', reason });
  });

  it('is kept as it is: a read puts nothing aside, writes nothing and deletes nothing', () => {
    const { files, file } = setup();
    files.seed(NAME, 'not json');
    files.seed('workflows.json', 'the workflows');
    expect(file.load().state).toBe('damaged');
    expect(file.load().state).toBe('damaged');
    expect(files.log.filter((line) => /moveAside|write|replaced/.test(line))).toEqual([]);
    expect(files.text(NAME)).toBe('not json');
    expect(files.text('workflows.json')).toBe('the workflows');
  });

  describe('its size', () => {
    /** A file of one run whose size is `size` bytes: the blanks after the JSON are not part of it. */
    const padded = (size: number): Uint8Array => {
      const text = historyText([rawRunOf(1)]);
      return utf8(text + ' '.repeat(size - utf8(text).length));
    };

    it('is read when it is exactly 2 MiB', () => {
      const { files, file } = setup();
      expect(WORKFLOW_HISTORY_LIMITS.fileBytes).toBe(2 * MEBIBYTE);
      files.seed(NAME, padded(2 * MEBIBYTE));
      expect(idsOf(file.load())).toEqual([runIdOf(1)]);
    });

    it('is damaged when it is a byte more, though it is JSON, and it is not read', () => {
      const { files, file } = setup();
      files.seed(NAME, padded(2 * MEBIBYTE + 1));
      expect(file.load()).toMatchObject({ state: 'damaged', reason: 'size' });
    });
  });
});

function asString(bytes: Uint8Array | undefined): string {
  return Buffer.from(bytes ?? []).toString('utf8');
}

describe('HistoryFile: starting fresh', () => {
  it('puts workflow-history.json aside, and no other file, and finds nothing after that', () => {
    const { files, file } = setup();
    files.seed(NAME, 'not json');
    files.seed('workflows.json', 'the workflows');
    file.startFresh(fingerprintIn(file.load()));
    expect(files.aside.map((one) => one.name)).toEqual([NAME]);
    expect(asString(files.aside[0]?.bytes)).toBe('not json');
    expect(files.text('workflows.json')).toBe('the workflows');
    expect(file.load()).toEqual({ state: 'absent' });
  });

  it('refuses a file that is not the damaged one that was seen, and leaves it under its name', () => {
    const { files, file } = setup();
    files.seed(NAME, 'not json');
    const seen = fingerprintIn(file.load());
    files.seed(NAME, 'another damaged file');
    expect(raised(() => file.startFresh(seen))).toMatchObject({ kind: 'refused' });
    expect(files.aside).toEqual([]);
    expect(files.text(NAME)).toBe('another damaged file');
  });

  it('says that it could not, with a failure of its own and no path, when the file cannot be put aside', () => {
    const { files, file } = setup();
    files.seed(NAME, 'not json');
    const seen = fingerprintIn(file.load());
    files.moveAsideError = errno('EBUSY');
    const error = raised(() => file.startFresh(seen));
    expect(error).toBeInstanceOf(WorkflowWriteError);
    expect(error).toMatchObject({ kind: 'io' });
    expect((error as Error).message).toContain(NAME);
    expect((error as Error).message).not.toMatch(/someone|Users|EBUSY/);
    expect(files.text(NAME)).toBe('not json');
  });

  it('lets the next write go through, as the file that was damaged is gone', async () => {
    const { files, file } = setup();
    files.seed(NAME, 'not json');
    file.startFresh(fingerprintIn(file.load()));
    await file.commit([runOf(1)]);
    expect(files.text(NAME)).toBe(historyFileText([runOf(1)]));
    expect(idsOf(file.load())).toEqual([runIdOf(1)]);
  });
});

describe('HistoryFile: a file that cannot be read now', () => {
  const BUSY = ['EPERM', 'EBUSY', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE'];

  it.each(BUSY)(
    'says that it is locked after five tries in half a second, when the file says %s every time',
    (code) => {
      const { files, file, pauses } = setup();
      files.seed(NAME, historyText([rawRunOf(1)]));
      files.readFails = errno(code);
      expect(file.load()).toEqual({ state: 'locked' });
      expect(files.reads()).toBe(5);
      expect(pauses).toEqual([50, 100, 150, 200]);
    },
  );

  it('goes on with the file when a try finds it free, and does not wait any longer', () => {
    const { files, file, pauses } = setup();
    files.seed(NAME, historyText([rawRunOf(1)]));
    files.readScript.push({ fail: errno('EBUSY') }, { fail: errno('EPERM') }, 'ok');
    expect(idsOf(file.load())).toEqual([runIdOf(1)]);
    expect(files.reads()).toBe(3);
    expect(pauses).toEqual([50, 100]);
  });

  it('says that it is unavailable, at once and with no wait, for a failure that is not of a file that is held', () => {
    const { files, file, pauses } = setup();
    files.seed(NAME, historyText([rawRunOf(1)]));
    for (const code of ['EIO', 'ENOTDIR', 'EISDIR', 'ENOSPC']) {
      files.readFails = errno(code);
      expect(file.load(), code).toEqual({ state: 'unavailable' });
    }
    files.readFails = new Error('no code at all');
    expect(file.load()).toEqual({ state: 'unavailable' });
    expect(pauses).toEqual([]);
  });

  it('tries five times at the first look only: a look after it tries once, and does not wait', () => {
    const { files, file, pauses } = setup();
    files.seed(NAME, historyText([rawRunOf(1)]));
    files.readFails = errno('EBUSY');
    expect(file.load().state).toBe('locked');
    expect(files.reads()).toBe(5);
    expect(file.load().state).toBe('locked');
    expect(files.reads()).toBe(6);
    expect(pauses).toEqual([50, 100, 150, 200]);
  });

  it('is read at the next look when it was locked, and what it holds is what is', () => {
    const { files, file } = setup();
    files.seed(NAME, historyText([rawRunOf(1)]));
    files.readFails = errno('EBUSY');
    expect(file.load().state).toBe('locked');
    files.readFails = null;
    expect(idsOf(file.load())).toEqual([runIdOf(1)]);
  });

  it('takes the first look for the first whatever it came to: a file that was unavailable then is not given five tries later', () => {
    const { files, file, pauses } = setup();
    files.seed(NAME, historyText([rawRunOf(1)]));
    files.readFails = errno('EIO');
    expect(file.load().state).toBe('unavailable');
    files.readFails = errno('EBUSY');
    expect(file.load().state).toBe('locked');
    expect(files.reads()).toBe(2);
    expect(pauses).toEqual([]);
  });

  it('never throws, whatever goes wrong while it looks: that is what the file is said to be', () => {
    const files = new FakeWorkflowFiles();
    files.seed(NAME, historyText([rawRunOf(1)]));
    files.readFails = errno('EBUSY');
    const noWaiting = new HistoryFile({
      files,
      sha256,
      pause: () => raise(new Error('cannot wait')),
    });
    expect(noWaiting.load()).toEqual({ state: 'unavailable' });
    const odd = setup();
    odd.files.readFails = { not: 'an error' };
    expect(odd.file.load()).toEqual({ state: 'unavailable' });
  });
});

describe('HistoryFile: writing the file', () => {
  it('writes the runs as canonical JSON: the version and the runs, and of each every field and each step, with the keys in order', async () => {
    const { files, file } = setup();
    await file.commit([runOf(1)]);
    const digest = 'a1'.repeat(32);
    expect(files.text(NAME)).toBe(
      `{"runs":[{"digest":"${digest}","durationMs":1001,"ending":"done","id":"run-000001","startedAt":${NOW + 1000},"steps":[{"durationMs":600,"result":"done","stepId":"s1"},{"durationMs":401,"result":"done","stepId":"s2"}],"workflowId":"wf-000001"}],"version":1}`,
    );
    expect(files.text(NAME)).toBe(historyFileText([runOf(1)]));
    expect(files.text(NAME)).toBe(canonicalJson({ version: 1, runs: [rawRunOf(1)] }));
  });

  it('writes the runs in the order that it is given them, and an empty list as a file with no run', async () => {
    const { files, file } = setup();
    await file.commit([runOf(3), runOf(1)]);
    expect(idsOf(file.load())).toEqual([runIdOf(3), runIdOf(1)]);
    await file.commit([]);
    expect(files.text(NAME)).toBe('{"runs":[],"version":1}');
    expect(file.load()).toEqual({ state: 'ready', runs: [], dropped: 0 });
  });

  it('writes workflow-history.json, once, and no other file, and asks right before it puts it in place', async () => {
    const { files, file } = setup();
    let asked = 0;
    await file.commit([runOf(1)], () => {
      asked += 1;
      return true;
    });
    expect(asked).toBe(1);
    expect(files.writes()).toEqual([`write ${NAME}`, `replaced ${NAME}`]);
    expect(files.asked).toEqual([NAME]);
    expect([...files.stored.keys()]).toEqual([NAME]);
  });

  it('puts nothing in place, and says that it was refused, when the one who asks says no', async () => {
    const { files, file } = setup();
    await file.commit([runOf(1)]);
    const before = files.text(NAME);
    const error = await rejection(file.commit([runOf(2), runOf(1)], () => false));
    expect(error).toBeInstanceOf(WorkflowWriteError);
    expect(error).toMatchObject({ kind: 'refused' });
    expect(files.text(NAME)).toBe(before);
  });

  it('reads back what it wrote, by another file over the same folder', async () => {
    const { files, file } = setup();
    const runs = [runOf(3), runOf(2), runOf(1)];
    await file.commit(runs);
    const again = new HistoryFile({ files, sha256, pause: () => undefined });
    expect(again.load()).toEqual({ state: 'ready', runs, dropped: 0 });
  });

  it('writes every one of the nine endings and seven results, and reads them back', async () => {
    const { files, file } = setup();
    const endings = [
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
    const results = ['done', 'declined', 'stopped', 'denied', 'refused', 'failed', 'not-reached'];
    const runs = endings.map((ending, at) =>
      runOf(at + 1, (draft) => {
        draft['ending'] = ending;
        draft['steps'] = results.map((result, place) => ({
          stepId: `s${place}`,
          result,
          durationMs: place,
        }));
      }),
    );
    await file.commit(runs);
    const again = new HistoryFile({ files, sha256, pause: () => undefined });
    expect(again.load()).toEqual({ state: 'ready', runs, dropped: 0 });
  });

  it('writes 200 runs, and the file that it writes is not past what it reads', async () => {
    const { files, file } = setup();
    const runs = Array.from({ length: LIMIT }, (_unused, at) => runOf(LIMIT - at));
    await file.commit(runs);
    expect(ready(file.load()).runs).toHaveLength(LIMIT);
    expect(files.stored.get(NAME)?.length).toBeLessThan(WORKFLOW_HISTORY_LIMITS.fileBytes);
    expect(files.writes()).toEqual([`write ${NAME}`, `replaced ${NAME}`]);
  });

  describe('what it refuses to write, and writes nothing of', () => {
    const marker = 'My secret workflow';
    const refusals: Array<[string, () => RunRecord[]]> = [
      ['a run with a field of its own', () => [forged({ note: marker })]],
      ['a run with a name where the id of the workflow is', () => [forged({ workflowId: marker })]],
      [
        'a run with a sentence where an ending is',
        () => [forged({ ending: `${marker} did not work` })],
      ],
      ['a run with a word that is not of the endings', () => [forged({ ending: 'cancelled' })]],
      [
        'a run with a path where a step id is',
        () => [forged({ steps: [{ stepId: 'C:\\Users\\me', result: 'done', durationMs: 1 }] })],
      ],
      [
        'a run with a text where a result is',
        () => [forged({ steps: [{ stepId: 's1', result: marker, durationMs: 1 }] })],
      ],
      [
        'a run whose step has a field of its own',
        () => [forged({ steps: [{ stepId: 's1', result: 'done', durationMs: 1, error: marker }] })],
      ],
      ['an id that is too short', () => [forged({ id: 'run-007' })]],
      ['an id that is too long', () => [forged({ id: 'x'.repeat(41) })]],
      ['an id with a blank', () => [forged({ id: 'run 0000001' })]],
      ['an id that is used twice', () => [runOf(1), forged({ id: runIdOf(1) }, 2)]],
      ['a digest that is not one', () => [forged({ digest: 'f'.repeat(63) })]],
      ['a time below zero', () => [forged({ startedAt: -1 })]],
      ['a time with a fraction', () => [forged({ startedAt: 1.5 })]],
      ['a time that is not a number', () => [forged({ startedAt: Number.NaN })]],
      ['a time past the last that a date holds', () => [forged({ startedAt: 8.64e15 + 1 })]],
      ['a duration that is not finite', () => [forged({ durationMs: Number.POSITIVE_INFINITY })]],
      ['a duration past 366 days', () => [forged({ durationMs: 31_622_400_001 })]],
      ['no step', () => [forged({ steps: [] })]],
      [
        '51 steps',
        () => [
          forged({
            steps: Array.from({ length: 51 }, (_unused, at) => ({
              stepId: `s${at}`,
              result: 'done',
              durationMs: 1,
            })),
          }),
        ],
      ],
      [
        'a step id that is repeated',
        () => [
          forged({
            steps: [
              { stepId: 's1', result: 'done', durationMs: 1 },
              { stepId: 's1', result: 'done', durationMs: 1 },
            ],
          }),
        ],
      ],
      [
        'more than 200 runs',
        () => Array.from({ length: LIMIT + 1 }, (_unused, at) => runOf(at + 1)),
      ],
    ];

    it.each(refusals)('refuses %s', async (_what, make) => {
      const { files, file } = setup();
      const error = await rejection(file.commit(make()));
      expect(error).toBeInstanceOf(WorkflowWriteError);
      expect(error).toMatchObject({ kind: 'io' });
      expect((error as Error).message).toMatch(/not valid|more runs/);
      expect((error as Error).message).not.toContain(marker);
      expect(files.writes()).toEqual([]);
      expect(files.stored.size).toBe(0);
    });

    it('says in words what is wrong: that a run is not valid, or that there are more of them than may be kept', async () => {
      const { file } = setup();
      const invalid = await rejection(file.commit([forged({ id: 'x' })]));
      expect((invalid as Error).message).toBe('the runs to keep are not valid');
      const many = await rejection(
        file.commit(Array.from({ length: LIMIT + 1 }, (_unused, at) => runOf(at + 1))),
      );
      expect((many as Error).message).toBe('there are more runs to keep than may be kept');
    });

    it('writes what it checked, and not what the run says when it is read again: a run that changes between two reads is written as it was checked', async () => {
      const { files, file } = setup();
      let reads = 0;
      const sly = { ...runOf(1) };
      Object.defineProperty(sly, 'ending', {
        enumerable: true,
        get: () => {
          reads += 1;
          return reads === 1 ? 'done' : `${marker} did not work`;
        },
      });
      await file.commit([sly]);
      expect(files.text(NAME)).toBe(historyFileText([runOf(1)]));
      expect(files.text(NAME)).not.toContain(marker);
    });

    it('refuses, with a failure of its own and nothing written, a run that throws when it is read', async () => {
      const { files, file } = setup();
      const hostile = { ...runOf(1) };
      Object.defineProperty(hostile, 'ending', {
        enumerable: true,
        get: () => raise(new Error('SECRET C:\\Users\\someone')),
      });
      const error = await rejection(file.commit([hostile]));
      expect(error).toBeInstanceOf(WorkflowWriteError);
      expect(error).toMatchObject({ kind: 'io' });
      expect((error as Error).message).not.toContain('SECRET');
      expect(files.writes()).toEqual([]);
    });

    it('refuses with a failure of its own, and nothing written, a list that throws when it is read', async () => {
      const { files, file } = setup();
      const list = [runOf(1)];
      Object.defineProperty(list, Symbol.iterator, {
        value: () => raise(new Error('SECRET C:\\Users\\someone')),
      });
      const error = await rejection(file.commit(list));
      expect(error).toBeInstanceOf(WorkflowWriteError);
      expect(error).toMatchObject({ kind: 'io' });
      expect((error as Error).message).toBe('the runs to keep could not be checked or written');
      expect(files.writes()).toEqual([]);
    });

    it('does not throw, but refuses with a promise, so that the one who asks has one way to hear of it', async () => {
      const { file } = setup();
      let promise!: Promise<void>;
      expect(() => {
        promise = file.commit([forged({ id: 'x' })]);
      }).not.toThrow();
      await rejection(promise);
    });
  });

  describe('when the write goes wrong', () => {
    it('says what the write said, when it is a failure of the file', async () => {
      const { files, file } = setup();
      const failure = new WorkflowWriteError('io', 'disk full');
      files.plan(NAME, { fail: failure });
      expect(await rejection(file.commit([runOf(1)]))).toBe(failure);
      expect(files.stored.size).toBe(0);
    });

    it('says that it is not known, when the file was put in place and the write failed after', async () => {
      const { files, file } = setup();
      const failure = new WorkflowWriteError('unknown-outcome', 'maybe');
      files.plan(NAME, { replaceThenFail: failure });
      expect(await rejection(file.commit([runOf(1)]))).toBe(failure);
      expect(files.text(NAME)).toBe(historyFileText([runOf(1)]));
    });

    it.each([
      ['an error with a code', errno('ENOSPC')],
      ['an error with no code', new Error('it broke')],
      ['a text', 'a text, and no error'],
    ])(
      'says that it could not write, with the name of the file and no path, when the write fails with %s',
      async (_what, failure) => {
        const { files, file } = setup();
        files.plan(NAME, { fail: failure });
        const error = await rejection(file.commit([runOf(1)]));
        expect(error).toBeInstanceOf(WorkflowWriteError);
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain(NAME);
        expect((error as Error).message).not.toMatch(/someone|Users|broke|ENOSPC/);
      },
    );

    it('looks at the file again at the next write when it is not known whether it was put in place, and not otherwise', async () => {
      const { files, file } = setup();
      await file.commit([runOf(1)]);
      expect(files.reads()).toBe(1);
      files.plan(NAME, { fail: new WorkflowWriteError('io', 'disk full') });
      await rejection(file.commit([runOf(2)]));
      await file.commit([runOf(2)]);
      expect(files.reads()).toBe(1);
      files.plan(NAME, { replaceThenFail: new WorkflowWriteError('unknown-outcome', 'maybe') });
      await rejection(file.commit([runOf(3)]));
      await file.commit([runOf(3)]);
      expect(files.reads()).toBe(2);
    });

    it('does not write over a file that turns out to be damaged when it looks again after a write whose outcome was not known', async () => {
      const { files, file } = setup();
      await file.commit([runOf(1)]);
      files.plan(NAME, { replaceThenFail: new WorkflowWriteError('unknown-outcome', 'maybe') });
      await rejection(file.commit([runOf(2)]));
      files.seed(NAME, 'not json');
      const error = await rejection(file.commit([runOf(3)]));
      expect(error).toMatchObject({ kind: 'io' });
      expect(files.text(NAME)).toBe('not json');
    });
  });

  describe('a file that was not read is not written over', () => {
    const states: Array<[string, (files: FakeWorkflowFiles) => void]> = [
      ['damaged', (files) => files.seed(NAME, 'not json')],
      ['locked', (files) => (files.readFails = errno('EBUSY'))],
      ['unavailable', (files) => (files.readFails = errno('EIO'))],
    ];

    it.each(states)(
      'refuses to write over a file that is %s, whether or not it looked before',
      async (_what, make) => {
        const looked = setup();
        looked.files.seed(NAME, 'the bytes that were there');
        make(looked.files);
        expect(looked.file.load().state).not.toBe('ready');
        expect(await rejection(looked.file.commit([runOf(1)]))).toMatchObject({ kind: 'io' });
        expect(looked.files.writes()).toEqual([]);

        const fresh = setup();
        fresh.files.seed(NAME, 'the bytes that were there');
        make(fresh.files);
        const before = fresh.files.text(NAME);
        expect(await rejection(fresh.file.commit([runOf(1)]))).toMatchObject({ kind: 'io' });
        expect(fresh.files.writes()).toEqual([]);
        expect(fresh.files.text(NAME)).toBe(before);
      },
    );

    it('writes over a file that is absent or ready, with a look of its own when it did not look before, and one only', async () => {
      const absent = setup();
      await absent.file.commit([runOf(1)]);
      expect(absent.files.reads()).toBe(1);
      await absent.file.commit([runOf(2), runOf(1)]);
      expect(absent.files.reads()).toBe(1);

      const present = setup();
      present.files.seed(NAME, historyText([rawRunOf(5)]));
      await present.file.commit([runOf(1)]);
      expect(present.files.text(NAME)).toBe(historyFileText([runOf(1)]));
    });

    it('writes once the file can be read again', async () => {
      const { files, file } = setup();
      files.seed(NAME, historyText([rawRunOf(5)]));
      files.readFails = errno('EBUSY');
      expect(file.load().state).toBe('locked');
      await rejection(file.commit([runOf(1)]));
      files.readFails = null;
      expect(idsOf(file.load())).toEqual([runIdOf(5)]);
      await file.commit([runOf(6), runOf(5)]);
      expect(idsOf(file.load())).toEqual([runIdOf(6), runIdOf(5)]);
    });
  });

  describe('one write at a time', () => {
    it('writes one file at a time, in the order that it was asked, whatever the speed of each', async () => {
      const { files, file } = setup();
      const hold = gate();
      files.plan(NAME, { wait: hold.promise });
      const first = file.commit([runOf(1)]);
      const second = file.commit([runOf(2), runOf(1)]);
      await flush();
      expect(files.writes()).toEqual([`write ${NAME}`]);
      hold.open();
      await Promise.all([first, second]);
      expect(files.maxActive).toBe(1);
      expect(idsOf(file.load())).toEqual([runIdOf(2), runIdOf(1)]);
    });

    it('goes on with the next write when one fails', async () => {
      const { files, file } = setup();
      files.plan(NAME, { fail: new WorkflowWriteError('io', 'disk full') });
      const first = file.commit([runOf(1)]);
      const second = file.commit([runOf(2)]);
      expect(await rejection(first)).toMatchObject({ kind: 'io' });
      await second;
      expect(idsOf(file.load())).toEqual([runIdOf(2)]);
    });
  });
});

describe('HistoryFile: what a write that was cut off left behind', () => {
  it('is removed at the first look, before anything is read, and at the first write when there was no look', async () => {
    const looked = setup();
    looked.file.load();
    expect(looked.files.log.slice(0, 2)).toEqual(['removeStale', `read ${NAME}`]);

    const written = setup();
    await written.file.commit([runOf(1)]);
    expect(written.files.log[0]).toBe('removeStale');
    expect(written.files.staleCalls).toBe(1);
  });

  it('is tried again at the next look when it could not be removed, and not again when it was', () => {
    const { files, file } = setup();
    files.staleError = errno('EBUSY');
    file.load();
    file.load();
    expect(files.staleCalls).toBe(2);
    files.staleError = null;
    file.load();
    expect(files.staleCalls).toBe(3);
    file.load();
    expect(files.staleCalls).toBe(3);
  });

  it('does not let a failure to remove it keep the file from being read or written', async () => {
    const { files, file } = setup();
    files.staleError = errno('EBUSY');
    files.seed(NAME, historyText([rawRunOf(1)]));
    expect(idsOf(file.load())).toEqual([runIdOf(1)]);
    await file.commit([runOf(2), runOf(1)]);
    expect(idsOf(file.load())).toEqual([runIdOf(2), runIdOf(1)]);
  });

  it('is tried again before a write that follows a look that could not remove it', async () => {
    const { files, file } = setup();
    files.staleError = errno('EBUSY');
    file.load();
    files.staleError = null;
    await file.commit([runOf(1)]);
    expect(files.staleCalls).toBe(2);
    expect(files.log.lastIndexOf('removeStale')).toBeLessThan(files.log.indexOf(`write ${NAME}`));
  });

  it('is tried again by retryCleanup when it is still to do, and nothing else is done: no file is read', () => {
    const { files, file } = setup();
    files.staleError = errno('EBUSY');
    file.load();
    const reads = files.reads();
    file.retryCleanup();
    expect(files.staleCalls).toBe(2);
    files.staleError = null;
    file.retryCleanup();
    expect(files.staleCalls).toBe(3);
    file.retryCleanup();
    file.retryCleanup();
    expect(files.staleCalls).toBe(3);
    expect(files.reads()).toBe(reads);
  });

  it('is not tried again by retryCleanup when the first look removed it', () => {
    const { files, file } = setup();
    file.load();
    file.retryCleanup();
    expect(files.staleCalls).toBe(1);
  });

  it('does not let retryCleanup throw when it still cannot', () => {
    const { files, file } = setup();
    files.staleError = errno('EBUSY');
    file.load();
    expect(() => file.retryCleanup()).not.toThrow();
  });

  it('is looked for again after a write that failed, which may have left a file that it could not remove, and not after one that went well', async () => {
    const { files, file } = setup();
    file.load();
    await file.commit([runOf(1)]);
    file.retryCleanup();
    expect(files.staleCalls).toBe(1);
    files.plan(NAME, { fail: new WorkflowWriteError('io', 'disk full') });
    await rejection(file.commit([runOf(2)]));
    file.retryCleanup();
    expect(files.staleCalls).toBe(2);
    file.retryCleanup();
    expect(files.staleCalls).toBe(2);
  });
});

describe('HistoryFile: properties', () => {
  propertyAsync(
    'reads back what the last write that went through left, whatever failed: a failed write leaves the file as it was, and one that failed after the file was put in place leaves the new one',
    async (random) => {
      const { files, file } = setup();
      let kept: RunRecord[] = [];
      for (let step = 0; step < 25; step += 1) {
        const next = random
          .list(0, 6, () => random.int(1, 9))
          .filter((n, at, all) => all.indexOf(n) === at)
          .map((n) => runOf(n));
        const roll = random.next();
        if (roll < 0.2) files.plan(NAME, { fail: new WorkflowWriteError('io', 'disk full') });
        else if (roll < 0.35) {
          files.plan(NAME, {
            replaceThenFail: new WorkflowWriteError('unknown-outcome', 'maybe'),
          });
        }
        try {
          await file.commit(next);
          kept = next;
        } catch (error) {
          if (error instanceof WorkflowWriteError && error.kind === 'unknown-outcome') kept = next;
        }
        const again = new HistoryFile({ files, sha256, pause: () => undefined });
        expect(heldBy(again.load()), `after step ${step}`).toEqual(kept);
        expect(heldBy(file.load())).toEqual(kept);
      }
    },
    { runs: 40 },
  );
});

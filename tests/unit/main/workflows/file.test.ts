import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  parseWorkflow,
  workflowDigest,
  workflowDigestText,
} from '@shared/hive/workflow';
import { isWorkflowId, WORKFLOW_STORE_LIMITS } from '@shared/hive/workflowStore';
import { storedFileSize, storedFileText, WorkflowFile } from '@main/workflows/file';
import { WorkflowWriteError, type StoredWorkflow, type WorkflowLoad } from '@main/workflows/ports';
import { property, propertyAsync, type Random } from '../../support/property';
import {
  bulkyRecords,
  errno,
  FakeWorkflowFiles,
  flush,
  gate,
  idOf,
  NOW,
  raise,
  raised,
  recordOf,
  rejection,
  rawWorkflow,
  sha256,
  utf8,
  workflowOf,
  type Json,
} from './support';

const MEBIBYTE = 1024 * 1024;

function setup() {
  const files = new FakeWorkflowFiles();
  const pauses: number[] = [];
  const file = new WorkflowFile({
    files,
    sha256,
    pause: (ms) => {
      pauses.push(ms);
    },
  });
  return { files, file, pauses };
}

/** What the file holds for record n, as the data of the file. */
const entry = (n: number, change: (draft: Json) => void = () => undefined): Json => {
  const draft: Json = {
    id: idOf(n),
    createdAt: NOW + n,
    updatedAt: NOW + n,
    workflow: rawWorkflow(n),
  };
  change(draft);
  return draft;
};

const fileOf = (records: unknown[]): string => canonicalJson({ version: 1, records });

function ready(load: WorkflowLoad): Extract<WorkflowLoad, { state: 'ready' }> {
  if (load.state !== 'ready') throw new Error(`It is not ready: ${JSON.stringify(load)}`);
  return load;
}

/** The fingerprint that a load of a damaged file carries. */
function fingerprintOf(load: WorkflowLoad): string {
  if (load.state !== 'damaged') throw new Error(`It is not damaged: ${JSON.stringify(load)}`);
  return load.fingerprint;
}

const idsOf = (load: WorkflowLoad): string[] => ready(load).records.map((one) => one.id);

describe('what an id is', () => {
  it.each([
    'abcdefgh',
    'A_b-C123',
    'x'.repeat(WORKFLOW_STORE_LIMITS.idMax),
    '12345678',
    '--------',
  ])('takes %s', (id) => {
    expect(isWorkflowId(id)).toBe(true);
  });

  it.each([
    ['seven characters', 'abcdefg'],
    ['41 characters', 'x'.repeat(41)],
    ['a blank', 'abc defgh'],
    ['a dot', 'abcdefg.h'],
    ['a slash', 'abcdefg/h'],
    ['a backslash', 'abcdefg\\h'],
    ['a letter of another script', 'abcdéfgh'],
    ['a line break at its end', 'abcdefgh\n'],
    ['nothing', ''],
  ])('does not take %s', (_what, id) => {
    expect(isWorkflowId(id)).toBe(false);
  });

  it('does not take what is no text', () => {
    for (const id of [7, null, undefined, {}, ['abcdefgh'], { toString: () => 'abcdefgh' }]) {
      expect(isWorkflowId(id)).toBe(false);
    }
  });
});

describe('WorkflowFile: opening the file', () => {
  it('finds nothing when there is no file, and reads workflows.json and no other file', () => {
    const { files, file } = setup();
    files.seed('workflow-history.json', 'not for this');
    expect(file.load()).toEqual({ state: 'absent' });
    expect(files.log).toEqual(['removeStale', 'read workflows.json']);
  });

  it('reads every record again as a workflow: frozen, with its id and times, in the order of the file, and with the digest that is computed from it', () => {
    const { files, file } = setup();
    files.seed('workflows.json', fileOf([entry(2), entry(1), entry(3)]));
    const load = ready(file.load());
    expect(load.dropped).toBe(0);
    expect(load.records).toEqual([recordOf(2), recordOf(1), recordOf(3)]);
    for (const one of load.records) {
      expect(Object.isFrozen(one)).toBe(true);
      expect(Object.isFrozen(one.workflow)).toBe(true);
      expect(Object.isFrozen(one.workflow.steps[0]?.args)).toBe(true);
    }
  });

  it('is ready, and not absent, for a file with no record in it', () => {
    const { files, file } = setup();
    files.seed('workflows.json', fileOf([]));
    expect(file.load()).toEqual({ state: 'ready', records: [], dropped: 0 });
  });

  it('computes the digest from the workflow that it reads, whatever the order of the keys in the file, and never reads one from the file', () => {
    const { files, file } = setup();
    const scrambled = JSON.stringify({
      records: [
        {
          workflow: Object.fromEntries(Object.entries(rawWorkflow(1)).reverse()),
          updatedAt: NOW + 1,
          createdAt: NOW + 1,
          id: idOf(1),
        },
      ],
      version: 1,
    });
    files.seed('workflows.json', scrambled);
    expect(ready(file.load()).records[0]?.digest).toBe(workflowDigest(workflowOf(1), sha256));
  });

  it('uses the hash that it is given, on the text of the digest of the workflow, and nothing else', () => {
    const files = new FakeWorkflowFiles();
    const asked: string[] = [];
    const file = new WorkflowFile({
      files,
      sha256: (text) => {
        asked.push(text);
        return `fake-${asked.length}`;
      },
      pause: () => undefined,
    });
    files.seed('workflows.json', fileOf([entry(1), entry(2)]));
    expect(ready(file.load()).records.map((one) => one.digest)).toEqual(['fake-1', 'fake-2']);
    expect(asked).toEqual([workflowDigestText(workflowOf(1)), workflowDigestText(workflowOf(2))]);
  });

  it('keeps the source of a workflow, though the digest does not hold it', () => {
    const { files, file } = setup();
    files.seed(
      'workflows.json',
      fileOf([
        entry(1, (draft) => {
          draft['workflow'] = rawWorkflow(1, (workflow) => {
            workflow['source'] = 'imported';
          });
        }),
      ]),
    );
    const one = ready(file.load()).records[0];
    expect(one?.workflow.source).toBe('imported');
    expect(one?.digest).toBe(workflowDigest(workflowOf(1), sha256));
  });

  it('reads a file again at every look, and does not clean again once it has cleaned', () => {
    const { files, file } = setup();
    expect(file.load()).toEqual({ state: 'absent' });
    files.seed('workflows.json', fileOf([entry(1)]));
    expect(idsOf(file.load())).toEqual([idOf(1)]);
    expect(files.reads()).toBe(2);
    expect(files.staleCalls).toBe(1);
  });
});

describe('WorkflowFile: records that are left out', () => {
  const bad: Array<[string, unknown]> = [
    ['not an object', 'text'],
    ['a list', []],
    ['nothing', null],
    ['a number', 7],
    [
      'a workflow that is not valid',
      entry(9, (draft) => {
        draft['workflow'] = rawWorkflow(9, (workflow) => {
          workflow['steps'] = [];
        });
      }),
    ],
    [
      'a workflow with a field that workflows do not have',
      entry(9, (draft) => {
        draft['workflow'] = rawWorkflow(9, (workflow) => {
          workflow['extra'] = 1;
        });
      }),
    ],
    ['a workflow that is not an object', entry(9, (draft) => (draft['workflow'] = 'a workflow'))],
    [
      'no workflow',
      entry(9, (draft) => {
        delete draft['workflow'];
      }),
    ],
    ['an id of seven characters', entry(9, (draft) => (draft['id'] = 'abcdefg'))],
    ['an id of 41 characters', entry(9, (draft) => (draft['id'] = 'x'.repeat(41)))],
    ['an id with a blank', entry(9, (draft) => (draft['id'] = 'abc defgh'))],
    ['an id with a dot', entry(9, (draft) => (draft['id'] = 'abcdefg.h'))],
    ['an id with a letter of another script', entry(9, (draft) => (draft['id'] = 'abcdéfgh'))],
    ['an id that is a number', entry(9, (draft) => (draft['id'] = 12345678))],
    [
      'no id',
      entry(9, (draft) => {
        delete draft['id'];
      }),
    ],
    ['a creation time below zero', entry(9, (draft) => (draft['createdAt'] = -1))],
    ['a creation time with a fraction', entry(9, (draft) => (draft['createdAt'] = 1.5))],
    ['a creation time that is a text', entry(9, (draft) => (draft['createdAt'] = '12'))],
    ['a creation time past the safe integers', entry(9, (draft) => (draft['createdAt'] = 2 ** 53))],
    [
      'no creation time',
      entry(9, (draft) => {
        delete draft['createdAt'];
      }),
    ],
    ['an update time below zero', entry(9, (draft) => (draft['updatedAt'] = -1))],
    ['an update time with a fraction', entry(9, (draft) => (draft['updatedAt'] = 0.5))],
    ['an update time that is a text', entry(9, (draft) => (draft['updatedAt'] = null))],
    [
      'no update time',
      entry(9, (draft) => {
        delete draft['updatedAt'];
      }),
    ],
    ['a field that a record does not have', entry(9, (draft) => (draft['extra'] = 1))],
    [
      'a digest of its own, which is never believed',
      entry(9, (draft) => (draft['digest'] = workflowDigest(workflowOf(9), sha256))),
    ],
  ];

  it.each(bad)(
    'leaves out a record that is %s, counts it, and keeps the records on both sides of it',
    (_what, record) => {
      const { files, file } = setup();
      files.seed('workflows.json', fileOf([entry(1), record, entry(2)]));
      const load = ready(file.load());
      expect(load.records.map((one) => one.id)).toEqual([idOf(1), idOf(2)]);
      expect(load.dropped).toBe(1);
    },
  );

  it('takes a time of zero, and an id of eight characters and one of forty', () => {
    const { files, file } = setup();
    files.seed(
      'workflows.json',
      fileOf([
        entry(1, (draft) => {
          draft['id'] = 'abcdefgh';
          draft['createdAt'] = 0;
          draft['updatedAt'] = 0;
        }),
        entry(2, (draft) => (draft['id'] = 'y'.repeat(40))),
      ]),
    );
    const load = ready(file.load());
    expect(load.records.map((one) => one.id)).toEqual(['abcdefgh', 'y'.repeat(40)]);
    expect(load.records[0]).toMatchObject({ createdAt: 0, updatedAt: 0 });
    expect(load.dropped).toBe(0);
  });

  it('keeps the first of two records that have the same id, leaves out the second, and counts it', () => {
    const { files, file } = setup();
    files.seed(
      'workflows.json',
      fileOf([entry(1), entry(2, (draft) => (draft['id'] = idOf(1))), entry(3)]),
    );
    const load = ready(file.load());
    expect(load.records).toEqual([recordOf(1), recordOf(3)]);
    expect(load.dropped).toBe(1);
  });

  it('keeps two records that are the same workflow under two ids: that is for the one who saves to see', () => {
    const { files, file } = setup();
    files.seed('workflows.json', fileOf([entry(1), entry(1, (draft) => (draft['id'] = idOf(2)))]));
    const load = ready(file.load());
    expect(load.records.map((one) => one.id)).toEqual([idOf(1), idOf(2)]);
    expect(load.records[0]?.digest).toBe(load.records[1]?.digest);
  });

  it('counts every record that is left out, of every kind', () => {
    const { files, file } = setup();
    files.seed(
      'workflows.json',
      fileOf([
        'text',
        entry(1),
        entry(2, (draft) => (draft['id'] = idOf(1))),
        entry(3, (draft) => (draft['id'] = 'short')),
        entry(4),
      ]),
    );
    const load = ready(file.load());
    expect(load.records.map((one) => one.id)).toEqual([idOf(1), idOf(4)]);
    expect(load.dropped).toBe(3);
  });

  it('keeps 100 records, and leaves out the ones past them, and counts those', () => {
    const { files, file } = setup();
    const hundred = Array.from({ length: 100 }, (_unused, at) => entry(at + 1));
    files.seed('workflows.json', fileOf(hundred));
    expect(ready(file.load())).toMatchObject({ dropped: 0 });
    expect(idsOf(file.load())).toHaveLength(100);
    files.seed('workflows.json', fileOf([...hundred, entry(101), entry(102), entry(103)]));
    const load = ready(file.load());
    expect(load.records.map((one) => one.id)).toEqual(hundred.map((one) => one['id']));
    expect(load.dropped).toBe(3);
  });

  it('does not count a record that it keeps, or leave out the one after a bad one', () => {
    const { files, file } = setup();
    files.seed('workflows.json', fileOf(['text', 'text', entry(1)]));
    expect(ready(file.load())).toMatchObject({ dropped: 2 });
    expect(idsOf(file.load())).toEqual([idOf(1)]);
  });
});

describe('WorkflowFile: a file that is damaged', () => {
  /** A file that is valid but for one byte inside the name of a workflow, which is not UTF-8: read as text it would be a name with a replacement character in it. */
  function invalidUtf8(): Uint8Array {
    const bytes = utf8(fileOf([entry(1)]));
    bytes[bytes.indexOf('W'.charCodeAt(0))] = 0xff;
    return bytes;
  }

  const damaged: Array<[string, string | Uint8Array, string]> = [
    ['not JSON', 'not json', 'parse'],
    ['empty', '', 'parse'],
    ['cut off', '{"records":[', 'parse'],
    ['written with a byte-order mark', `\ufeff${fileOf([entry(1)])}`, 'parse'],
    ['not UTF-8, in the middle of a text that is otherwise valid', invalidUtf8(), 'parse'],
    ['a list', '[]', 'schema'],
    ['null', 'null', 'schema'],
    ['a number', '7', 'schema'],
    ['a text', '"records"', 'schema'],
    ['of another version', JSON.stringify({ version: 2, records: [] }), 'version'],
    ['of version zero', JSON.stringify({ version: 0, records: [] }), 'version'],
    ['of a version that is a text', JSON.stringify({ version: '1', records: [] }), 'version'],
    ['of no version', JSON.stringify({ records: [] }), 'version'],
    ['of another version, and of another shape too', JSON.stringify({ version: 2 }), 'version'],
    [
      'with a field that it should not have',
      JSON.stringify({ version: 1, records: [], x: 1 }),
      'schema',
    ],
    ['with no records', JSON.stringify({ version: 1 }), 'schema'],
    ['with records that are no list', JSON.stringify({ version: 1, records: {} }), 'schema'],
    ['with records that are text', JSON.stringify({ version: 1, records: 'none' }), 'schema'],
  ];

  it.each(damaged)('is damaged when it is %s, and says why', (_what, content, reason) => {
    const { files, file } = setup();
    files.seed('workflows.json', content);
    const load = file.load();
    expect(load).toMatchObject({ state: 'damaged', reason });
    expect(fingerprintOf(load)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('tells two files of the table apart: no two of them have the same fingerprint', () => {
    const prints = damaged.map(([, content]) => {
      const { files, file } = setup();
      files.seed('workflows.json', content);
      return fingerprintOf(file.load());
    });
    expect(new Set(prints).size).toBe(damaged.length);
  });

  it('is kept as it is: a read puts nothing aside, writes nothing and deletes nothing', () => {
    const { files, file } = setup();
    files.seed('workflows.json', 'not json');
    files.seed('workflow-history.json', 'the history');
    expect(file.load().state).toBe('damaged');
    expect(file.load().state).toBe('damaged');
    expect(files.log.filter((line) => /moveAside|copyAside|write|replaced/.test(line))).toEqual([]);
    expect(files.text()).toBe('not json');
    expect(files.text('workflow-history.json')).toBe('the history');
  });

  describe('its size', () => {
    /** A file of one workflow whose size is `size` bytes: the blanks after the JSON are not part of it. */
    const padded = (size: number): Uint8Array => {
      const text = fileOf([entry(1)]);
      return utf8(text + ' '.repeat(size - utf8(text).length));
    };

    it('is read when it is exactly 8 MB', () => {
      const { files, file } = setup();
      files.seed('workflows.json', padded(8 * MEBIBYTE));
      expect(idsOf(file.load())).toEqual([idOf(1)]);
    });

    it('is damaged when it is a byte more, though it is JSON, and it is not read: its fingerprint is the one of the bytes that were read', () => {
      const { files, file } = setup();
      const bytes = padded(8 * MEBIBYTE + 1);
      files.seed('workflows.json', bytes);
      expect(file.load()).toEqual({
        state: 'damaged',
        reason: 'size',
        fingerprint: createHash('sha256').update(bytes).digest('hex'),
      });
    });
  });
});

describe('WorkflowFile: the fingerprint of a damaged file', () => {
  it('is the SHA-256 of the bytes that were read, as lowercase hex, for a file that is text of one byte for each character', () => {
    const { files, file } = setup();
    files.seed('workflows.json', '{"version":1,"records":[ nobody can read this');
    expect(fingerprintOf(file.load())).toBe(
      createHash('sha256')
        .update(Buffer.from('{"version":1,"records":[ nobody can read this'))
        .digest('hex'),
    );
  });

  it('is the same for the same bytes, at every look', () => {
    const { files, file } = setup();
    files.seed('workflows.json', 'not json');
    expect(fingerprintOf(file.load())).toBe(fingerprintOf(file.load()));
  });

  it('tells two files apart that differ in one byte, whatever the byte is, also where it is not text', () => {
    const prints = new Set<string>();
    for (const byte of [0x80, 0xfe, 0xff, 0x00, 0x7f, 0xc3]) {
      const { files, file } = setup();
      files.seed('workflows.json', new Uint8Array([0x7b, byte, 0x7d]));
      prints.add(fingerprintOf(file.load()));
    }
    expect(prints.size).toBe(6);
  });

  it('gives the hash the bytes as text of one character for each byte, so that a file that is not UTF-8 is not made the same text as another one', () => {
    const asked: string[] = [];
    const files = new FakeWorkflowFiles();
    const file = new WorkflowFile({
      files,
      sha256: (text) => {
        asked.push(text);
        return sha256(text);
      },
      pause: () => undefined,
    });
    files.seed('workflows.json', new Uint8Array([0xff, 0x61, 0xc3, 0xa9]));
    file.load();
    expect(asked).toEqual(['\u00ffa\u00c3\u00a9']);
  });

  it('is not asked of a file that is not damaged, which has no use for it, and the hash that fails makes the file unavailable and does not throw', () => {
    const { files, file } = setup();
    files.seed('workflows.json', fileOf([entry(1)]));
    expect(file.load().state).toBe('ready');
    const failing = new FakeWorkflowFiles();
    failing.seed('workflows.json', 'not json');
    const hashing = new WorkflowFile({
      files: failing,
      sha256: () => {
        throw new Error('no hashing');
      },
      pause: () => undefined,
    });
    expect(hashing.load()).toEqual({ state: 'unavailable' });
  });
});

describe('WorkflowFile: starting fresh', () => {
  /** A file that is damaged, as it was seen: the fingerprint that the one who looked at it holds. */
  function damagedFile() {
    const world = setup();
    world.files.seed('workflows.json', 'not json');
    world.files.seed('workflow-history.json', 'the history');
    const fingerprint = fingerprintOf(world.file.load());
    return { ...world, fingerprint };
  }

  it('puts workflows.json aside, and no other file, and finds nothing after that, when it is the file that was seen', () => {
    const { files, file, fingerprint } = damagedFile();
    file.startFresh(fingerprint);
    expect(files.aside.map((one) => one.name)).toEqual(['workflows.json']);
    expect(asString(files.aside[0]?.bytes)).toBe('not json');
    expect(files.text('workflow-history.json')).toBe('the history');
    expect(file.load()).toEqual({ state: 'absent' });
  });

  it('reads the file again, once, to know it, and puts it aside only then', () => {
    const { files, file, fingerprint } = damagedFile();
    files.log.length = 0;
    file.startFresh(fingerprint);
    expect(files.log).toEqual(['read workflows.json', 'moveAside workflows.json']);
  });

  it('says that it was refused, and puts nothing aside, when the file is not the one that was seen', () => {
    const { files, file, fingerprint } = damagedFile();
    files.seed('workflows.json', 'not json, but another file');
    const error = raised(() => file.startFresh(fingerprint));
    expect(error).toBeInstanceOf(WorkflowWriteError);
    expect(error).toMatchObject({ kind: 'refused' });
    expect((error as Error).message).toContain('workflows.json');
    expect((error as Error).message).not.toMatch(/someone|Users/);
    expect(files.aside).toEqual([]);
    expect(files.log).not.toContain('moveAside workflows.json');
    expect(files.text()).toBe('not json, but another file');
  });

  it('refuses a file that differs by one byte, also when it is as long, and one that is a list of workflows now', () => {
    const { files, file, fingerprint } = damagedFile();
    files.seed('workflows.json', 'not jsoN');
    expect(raised(() => file.startFresh(fingerprint))).toMatchObject({ kind: 'refused' });
    files.seed('workflows.json', fileOf([entry(1)]));
    expect(raised(() => file.startFresh(fingerprint))).toMatchObject({ kind: 'refused' });
    expect(files.aside).toEqual([]);
  });

  it('refuses whatever fingerprint is not the one of the file: one that is empty, or in capitals, or the one of another file', () => {
    const { files, file, fingerprint } = damagedFile();
    for (const given of ['', fingerprint.toUpperCase(), sha256('another file')]) {
      expect(raised(() => file.startFresh(given))).toMatchObject({ kind: 'refused' });
    }
    expect(files.aside).toEqual([]);
  });

  it('does not make the file writable when it refuses: a write is still not put in place over the file that is there', async () => {
    const { files, file, fingerprint } = damagedFile();
    files.seed('workflows.json', 'another file');
    raised(() => file.startFresh(fingerprint));
    expect(await rejection(file.commit([recordOf(1)]))).toMatchObject({ kind: 'io' });
    expect(files.text()).toBe('another file');
  });

  // c-adv 214847 F1 [P0]: a look at the file is not the last word, for a file can come in the place of the one that was seen right after it was looked at.
  it('asks about the file that is moved, and not only about the one that was looked at: a file that comes in the place of the damaged one in between is refused, and is left where it is', () => {
    const { files, file, fingerprint } = damagedFile();
    files.beforeMove = () => files.seed('workflows.json', fileOf([entry(1)]));
    expect(raised(() => file.startFresh(fingerprint))).toMatchObject({ kind: 'refused' });
    expect(files.log).toContain('moveAside workflows.json');
    expect(files.aside).toEqual([]);
    expect(files.text()).toBe(fileOf([entry(1)]));
  });

  it('does not make the file writable when that is the reason that it refuses: a write is still not put in place over the file that came', async () => {
    const { files, file, fingerprint } = damagedFile();
    files.beforeMove = () => files.seed('workflows.json', 'another file');
    raised(() => file.startFresh(fingerprint));
    expect(await rejection(file.commit([recordOf(1)]))).toMatchObject({ kind: 'io' });
    expect(files.text()).toBe('another file');
  });

  it('is no failure, and puts nothing aside, when the file is not there any more', () => {
    const { files, file, fingerprint } = damagedFile();
    files.stored.delete('workflows.json');
    expect(() => file.startFresh(fingerprint)).not.toThrow();
    expect(files.aside).toEqual([]);
    expect(files.log).not.toContain('moveAside workflows.json');
    expect(file.load()).toEqual({ state: 'absent' });
  });

  it('says that it could not, with a failure of its own and no path, when the file cannot be read again', () => {
    const { files, file, fingerprint } = damagedFile();
    files.readFails = errno('EBUSY');
    const error = raised(() => file.startFresh(fingerprint));
    expect(error).toBeInstanceOf(WorkflowWriteError);
    expect(error).toMatchObject({ kind: 'io' });
    expect((error as Error).message).toContain('workflows.json');
    expect((error as Error).message).not.toMatch(/someone|Users|EBUSY/);
    expect(files.aside).toEqual([]);
    expect(files.text()).toBe('not json');
  });

  it('says that it could not, with a failure of its own, when the hash fails', () => {
    const files = new FakeWorkflowFiles();
    files.seed('workflows.json', 'not json');
    let working = true;
    const file = new WorkflowFile({
      files,
      sha256: (text) => {
        if (!working) throw new Error('no hashing');
        return sha256(text);
      },
      pause: () => undefined,
    });
    const fingerprint = fingerprintOf(file.load());
    working = false;
    expect(raised(() => file.startFresh(fingerprint))).toMatchObject({ kind: 'io' });
    expect(files.aside).toEqual([]);
  });

  it('says that it could not, with a failure of its own and no path, when the file cannot be put aside', () => {
    const { files, file, fingerprint } = damagedFile();
    files.moveAsideError = errno('EBUSY');
    const error = raised(() => file.startFresh(fingerprint));
    expect(error).toBeInstanceOf(WorkflowWriteError);
    expect(error).toMatchObject({ kind: 'io' });
    expect((error as Error).message).toContain('workflows.json');
    expect((error as Error).message).not.toMatch(/someone|Users|EBUSY/);
    expect(files.text()).toBe('not json');
  });

  it('lets the next write go through, as the file that was damaged is gone', async () => {
    const { files, file, fingerprint } = damagedFile();
    file.startFresh(fingerprint);
    await file.commit([recordOf(1)]);
    expect(files.text()).toBe(storedFileText([recordOf(1)]));
    expect(idsOf(file.load())).toEqual([idOf(1)]);
  });
});

describe('WorkflowFile: keeping the file as it is before it is written over', () => {
  it('asks for a copy of workflows.json, and of no other file, and reads and writes nothing', async () => {
    const { files, file } = setup();
    files.seed('workflows.json', 'not json');
    files.seed('workflow-history.json', 'the history');
    files.log.length = 0;
    await file.backup();
    expect(files.log).toEqual(['copyAside workflows.json']);
    expect(files.copies.map((one) => one.name)).toEqual(['workflows.json']);
    expect(asString(files.copies[0]?.bytes)).toBe('not json');
    expect(files.text()).toBe('not json');
  });

  it('keeps no copy, and does not fail, when there is no file', async () => {
    const { files, file } = setup();
    await file.backup();
    expect(files.copies).toEqual([]);
  });

  it('keeps a copy of a file that is a list of workflows, byte for byte', async () => {
    const { files, file } = setup();
    files.seed('workflows.json', fileOf([entry(1), { not: 'a record' }]));
    expect(ready(file.load()).dropped).toBe(1);
    await file.backup();
    expect(asString(files.copies[0]?.bytes)).toBe(fileOf([entry(1), { not: 'a record' }]));
  });

  it('says that it could not, with a failure of its own and no path, when the copy cannot be kept', async () => {
    const { files, file } = setup();
    files.seed('workflows.json', 'not json');
    files.copyAsideError = errno('ENOSPC');
    const error = await rejection(file.backup());
    expect(error).toBeInstanceOf(WorkflowWriteError);
    expect(error).toMatchObject({ kind: 'io' });
    expect((error as Error).message).toContain('workflows.json');
    expect((error as Error).message).not.toMatch(/someone|Users|ENOSPC/);
    expect(files.copies).toEqual([]);
  });

  it('is over when the copy is made, and not before', async () => {
    const { files, file } = setup();
    files.seed('workflows.json', 'not json');
    const hold = gate();
    files.copyWait = hold.promise;
    let over = false;
    const backing = file.backup().then(() => {
      over = true;
    });
    await flush();
    expect(over).toBe(false);
    hold.open();
    await backing;
    expect(over).toBe(true);
    expect(files.copies).toHaveLength(1);
  });
});

function asString(bytes: Uint8Array | undefined): string {
  return Buffer.from(bytes ?? []).toString('utf8');
}

describe('WorkflowFile: a file that cannot be read now', () => {
  const BUSY = ['EPERM', 'EBUSY', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE'];

  it.each(BUSY)(
    'says that it is locked after five tries in half a second, when the file says %s every time',
    (code) => {
      const { files, file, pauses } = setup();
      files.seed('workflows.json', fileOf([entry(1)]));
      files.readFails = errno(code);
      expect(file.load()).toEqual({ state: 'locked' });
      expect(files.reads()).toBe(5);
      expect(pauses).toEqual([50, 100, 150, 200]);
    },
  );

  it('goes on with the file when a try finds it free, and does not wait any longer', () => {
    const { files, file, pauses } = setup();
    files.seed('workflows.json', fileOf([entry(1)]));
    files.readScript.push({ fail: errno('EBUSY') }, { fail: errno('EPERM') }, 'ok');
    expect(idsOf(file.load())).toEqual([idOf(1)]);
    expect(files.reads()).toBe(3);
    expect(pauses).toEqual([50, 100]);
  });

  it('is free at the fifth try', () => {
    const { files, file } = setup();
    files.seed('workflows.json', fileOf([entry(1)]));
    for (let at = 0; at < 4; at += 1) files.readScript.push({ fail: errno('EACCES') });
    expect(file.load().state).toBe('ready');
    expect(files.reads()).toBe(5);
  });

  it.each(['EIO', 'EISDIR', 'ENOTDIR', 'ELOOP', 'ERR_FS_FILE_TOO_LARGE'])(
    'says that it is unavailable at once, and does not wait, when the file says %s',
    (code) => {
      const { files, file, pauses } = setup();
      files.readFails = errno(code);
      expect(file.load()).toEqual({ state: 'unavailable' });
      expect(files.reads()).toBe(1);
      expect(pauses).toEqual([]);
    },
  );

  it.each([
    ['an error that has no code', new Error('no code')],
    ['a text', 'a text, and no error'],
  ])('says that it is unavailable when the read fails with %s', (_what, failure) => {
    const { files, file } = setup();
    files.readFails = failure;
    expect(file.load()).toEqual({ state: 'unavailable' });
    expect(files.reads()).toBe(1);
  });

  it('tries five times at the first look only: a look after it tries once, and does not wait', () => {
    const { files, file, pauses } = setup();
    files.readFails = errno('EBUSY');
    expect(file.load().state).toBe('locked');
    expect(files.reads()).toBe(5);
    expect(file.load().state).toBe('locked');
    expect(files.reads()).toBe(6);
    expect(pauses).toEqual([50, 100, 150, 200]);
  });

  it('is read at the next look when it was locked, and what it holds is what is', () => {
    const { files, file } = setup();
    files.seed('workflows.json', fileOf([entry(1), entry(2)]));
    files.readFails = errno('EBUSY');
    expect(file.load().state).toBe('locked');
    files.readFails = null;
    expect(idsOf(file.load())).toEqual([idOf(1), idOf(2)]);
  });

  it('takes the first look for the first whatever it came to: the five tries are for the start, and a file that was unavailable then is not given them later', () => {
    const { files, file, pauses } = setup();
    files.readFails = errno('EIO');
    expect(file.load().state).toBe('unavailable');
    files.readFails = errno('EBUSY');
    expect(file.load().state).toBe('locked');
    expect(files.reads()).toBe(2);
    expect(pauses).toEqual([]);
  });

  it('never throws, whatever goes wrong while it looks: that is what the file is said to be', () => {
    const files = new FakeWorkflowFiles();
    files.seed('workflows.json', fileOf([entry(1)]));
    const noHash = new WorkflowFile({
      files,
      sha256: () => raise(new Error('no hashing here')),
      pause: () => undefined,
    });
    expect(noHash.load()).toEqual({ state: 'unavailable' });
    files.readFails = errno('EBUSY');
    const noWaiting = new WorkflowFile({
      files,
      sha256,
      pause: () => raise(new Error('cannot wait')),
    });
    expect(noWaiting.load()).toEqual({ state: 'unavailable' });
  });
});

describe('WorkflowFile: writing the file', () => {
  it('writes the records as canonical JSON: the version and the records, and of each its id, its times and its workflow, with the keys in order and no digest', async () => {
    const { files, file } = setup();
    await file.commit([recordOf(1)]);
    expect(files.text()).toBe(
      '{"records":[{"createdAt":1700000000001,"id":"wf-000001","updatedAt":1700000000001,"workflow":{"description":"What number 1 is for","format":"beekeeper-workflow","name":"Workflow 1","params":[],"source":"written","steps":[{"args":{"name":"app-1"},"derived":[],"id":"s1","intent":"","maxRisk":"low","tool":"open_app"}],"version":1}}],"version":1}',
    );
    expect(files.text()).not.toContain('digest');
  });

  it('writes the records in the order that it is given them, and an empty list as a file with no record', async () => {
    const { files, file } = setup();
    await file.commit([recordOf(3), recordOf(1)]);
    expect(idsOf(file.load())).toEqual([idOf(3), idOf(1)]);
    await file.commit([]);
    expect(files.text()).toBe('{"records":[],"version":1}');
    expect(file.load()).toEqual({ state: 'ready', records: [], dropped: 0 });
  });

  it('writes workflows.json, once, and no other file, and asks right before it puts it in place', async () => {
    const { files, file } = setup();
    let asked = 0;
    await file.commit([recordOf(1)], () => {
      asked += 1;
      return true;
    });
    expect(asked).toBe(1);
    expect(files.writes()).toEqual(['write workflows.json', 'replaced workflows.json']);
    expect(files.asked).toEqual(['workflows.json']);
    expect([...files.stored.keys()]).toEqual(['workflows.json']);
  });

  it('puts nothing in place, and says that it was refused, when the one who asks says no', async () => {
    const { files, file } = setup();
    await file.commit([recordOf(1)]);
    const before = files.text();
    const error = await rejection(file.commit([recordOf(2)], () => false));
    expect(error).toBeInstanceOf(WorkflowWriteError);
    expect(error).toMatchObject({ kind: 'refused' });
    expect(files.text()).toBe(before);
  });

  it('reads back what it wrote, with the digests that are computed, by another file over the same folder', async () => {
    const { files, file } = setup();
    const records = [recordOf(1), recordOf(2), recordOf(3)];
    await file.commit(records);
    const again = new WorkflowFile({ files, sha256, pause: () => undefined });
    expect(again.load()).toEqual({ state: 'ready', records, dropped: 0 });
  });

  it('keeps every character of a name and of a text, those of two bytes, of three and of four too', async () => {
    const { files, file } = setup();
    const odd = recordOf(
      1,
      workflowOf(1, (draft) => {
        draft['name'] = 'Café 🐝 日本語 ß';
        draft['description'] = 'Ünïcödé — “quotes” \u{1F41D}';
        draft['steps'] = [
          {
            id: 's1',
            tool: 'add_note',
            args: { text: 'naïve 😀 \u{1F41D}', n: 0.1 },
            intent: 'Écrire',
            maxRisk: 'low',
            derived: [],
          },
        ];
      }),
    );
    await file.commit([odd]);
    const again = new WorkflowFile({ files, sha256, pause: () => undefined });
    expect(again.load()).toEqual({ state: 'ready', records: [odd], dropped: 0 });
    expect(Buffer.from(files.stored.get('workflows.json') ?? []).toString('utf8')).toContain(
      'Café 🐝 日本語 ß',
    );
  });

  describe('what it refuses to write, and writes nothing of', () => {
    const refusals: Array<[string, () => StoredWorkflow[]]> = [
      ['an id that is too short', () => [{ ...recordOf(1), id: 'abcdefg' }]],
      ['an id that is too long', () => [{ ...recordOf(1), id: 'x'.repeat(41) }]],
      ['an id with a blank', () => [{ ...recordOf(1), id: 'abc defgh' }]],
      ['an id that is used twice', () => [recordOf(1), { ...recordOf(2), id: idOf(1) }]],
      ['a creation time below zero', () => [{ ...recordOf(1), createdAt: -1 }]],
      ['a creation time with a fraction', () => [{ ...recordOf(1), createdAt: 1.5 }]],
      ['a creation time that is not a number', () => [{ ...recordOf(1), createdAt: Number.NaN }]],
      ['a creation time past the safe integers', () => [{ ...recordOf(1), createdAt: 2 ** 53 }]],
      ['an update time below zero', () => [{ ...recordOf(1), updatedAt: -1 }]],
      ['an update time with a fraction', () => [{ ...recordOf(1), updatedAt: 0.5 }]],
      ['an update time that is not finite', () => [{ ...recordOf(1), updatedAt: Infinity }]],
      [
        'a digest that is not the one of its workflow',
        () => [{ ...recordOf(1), digest: sha256('x') }],
      ],
      [
        'the digest of the workflow of another record',
        () => [{ ...recordOf(1), digest: recordOf(2).digest }],
      ],
      ['a digest that is empty', () => [{ ...recordOf(1), digest: '' }]],
      [
        'more than 100 records',
        () => Array.from({ length: 101 }, (_unused, at) => recordOf(at + 1)),
      ],
    ];

    it.each(refusals)('refuses %s', async (_what, make) => {
      const { files, file } = setup();
      const error = await rejection(file.commit(make()));
      expect(error).toBeInstanceOf(WorkflowWriteError);
      expect(error).toMatchObject({ kind: 'io' });
      expect((error as Error).message).toMatch(/not valid|more workflows/);
      expect(files.writes()).toEqual([]);
      expect(files.stored.size).toBe(0);
    });

    it('says in words what is wrong: that a record is not valid, or that there are more of them than may be kept', async () => {
      const { file } = setup();
      const invalid = await rejection(file.commit([{ ...recordOf(1), id: 'x' }]));
      expect((invalid as Error).message).toBe('the workflows to keep are not valid');
      const many = await rejection(
        file.commit(Array.from({ length: 101 }, (_unused, at) => recordOf(at + 1))),
      );
      expect((many as Error).message).toBe('there are more workflows to keep than may be kept');
    });

    it('refuses with a failure of its own, and writes nothing, when what it asks for the digest of cannot be hashed', async () => {
      const files = new FakeWorkflowFiles();
      const file = new WorkflowFile({
        files,
        sha256: () => raise(new Error('no hashing here')),
        pause: () => undefined,
      });
      const error = await rejection(file.commit([recordOf(1)]));
      expect(error).toBeInstanceOf(WorkflowWriteError);
      expect(error).toMatchObject({ kind: 'io' });
      expect((error as Error).message).toBe(
        'the workflows to keep could not be checked or written',
      );
      expect(files.writes()).toEqual([]);
    });

    it('does not throw, but refuses with a promise, so that the one who asks has one way to hear of it', async () => {
      const { file } = setup();
      let promise!: Promise<void>;
      expect(() => {
        promise = file.commit([{ ...recordOf(1), id: 'x' }]);
      }).not.toThrow();
      await rejection(promise);
    });

    it('writes 100 records', async () => {
      const { files, file } = setup();
      await file.commit(Array.from({ length: 100 }, (_unused, at) => recordOf(at + 1)));
      expect(idsOf(file.load())).toHaveLength(100);
      expect(files.writes()).toEqual(['write workflows.json', 'replaced workflows.json']);
    });
  });

  describe('its size', () => {
    it('writes a file of exactly 8 MB, and refuses one that is a byte more', async () => {
      const { files, file } = setup();
      const exact = bulkyRecords(1, 8 * MEBIBYTE, [], storedFileSize);
      expect(storedFileSize(exact)).toBe(8 * MEBIBYTE);
      await file.commit(exact);
      expect(files.stored.get('workflows.json')?.length).toBe(8 * MEBIBYTE);
      expect(ready(file.load()).records).toHaveLength(exact.length);

      const over = bulkyRecords(1, 8 * MEBIBYTE + 1, [], storedFileSize);
      expect(storedFileSize(over)).toBe(8 * MEBIBYTE + 1);
      const before = files.text();
      const error = await rejection(file.commit(over));
      expect(error).toMatchObject({ kind: 'io' });
      expect((error as Error).message).toBe('the workflows to keep are too big');
      expect(files.text()).toBe(before);
    }, 120_000);

    it('counts the bytes of the file and not the characters of its text: a workflow of letters of three bytes each', () => {
      const wide = recordOf(
        1,
        workflowOf(1, (draft) => {
          draft['description'] = '日'.repeat(10);
        }),
      );
      const narrow = recordOf(
        1,
        workflowOf(1, (draft) => {
          draft['description'] = 'd'.repeat(10);
        }),
      );
      expect(storedFileSize([wide])).toBe(storedFileSize([narrow]) + 20);
      expect(storedFileSize([narrow])).toBe(utf8(storedFileText([narrow])).length);
    });
  });

  describe('when the write goes wrong', () => {
    it('says what the write said, when it is a failure of the file', async () => {
      const { files, file } = setup();
      const failure = new WorkflowWriteError('io', 'disk full');
      files.plan('workflows.json', { fail: failure });
      expect(await rejection(file.commit([recordOf(1)]))).toBe(failure);
      expect(files.stored.size).toBe(0);
    });

    it('says that it is not known, when the file was put in place and the write failed after', async () => {
      const { files, file } = setup();
      const failure = new WorkflowWriteError('unknown-outcome', 'maybe');
      files.plan('workflows.json', { replaceThenFail: failure });
      expect(await rejection(file.commit([recordOf(1)]))).toBe(failure);
      expect(files.text()).toBe(storedFileText([recordOf(1)]));
    });

    it.each([
      ['an error with a code', errno('ENOSPC')],
      ['an error with no code', new Error('it broke')],
      ['a text', 'a text, and no error'],
    ])(
      'says that it could not write, with the name of the file and no path, when the write fails with %s',
      async (_what, failure) => {
        const { files, file } = setup();
        files.plan('workflows.json', { fail: failure });
        const error = await rejection(file.commit([recordOf(1)]));
        expect(error).toBeInstanceOf(WorkflowWriteError);
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain('workflows.json');
        expect((error as Error).message).not.toMatch(/someone|Users|broke|ENOSPC/);
      },
    );

    it('looks at the file again at the next write when it is not known whether it was put in place, and not otherwise', async () => {
      const { files, file } = setup();
      await file.commit([recordOf(1)]);
      expect(files.reads()).toBe(1);
      files.plan('workflows.json', { fail: new WorkflowWriteError('io', 'disk full') });
      await rejection(file.commit([recordOf(2)]));
      await file.commit([recordOf(2)]);
      expect(files.reads()).toBe(1);
      files.plan('workflows.json', {
        replaceThenFail: new WorkflowWriteError('unknown-outcome', 'maybe'),
      });
      await rejection(file.commit([recordOf(3)]));
      await file.commit([recordOf(3)]);
      expect(files.reads()).toBe(2);
    });

    it('does not write over a file that turns out to be damaged when it looks again after a write whose outcome was not known', async () => {
      const { files, file } = setup();
      await file.commit([recordOf(1)]);
      files.plan('workflows.json', {
        replaceThenFail: new WorkflowWriteError('unknown-outcome', 'maybe'),
      });
      await rejection(file.commit([recordOf(2)]));
      files.seed('workflows.json', 'not json');
      const error = await rejection(file.commit([recordOf(3)]));
      expect(error).toMatchObject({ kind: 'io' });
      expect(files.text()).toBe('not json');
    });
  });

  describe('a file that was not read is not written over', () => {
    const states: Array<[string, (files: FakeWorkflowFiles) => void]> = [
      ['damaged', (files) => files.seed('workflows.json', 'not json')],
      ['locked', (files) => (files.readFails = errno('EBUSY'))],
      ['unavailable', (files) => (files.readFails = errno('EIO'))],
    ];

    it.each(states)(
      'refuses to write over a file that is %s, whether or not it looked before',
      async (_what, make) => {
        const looked = setup();
        looked.files.seed('workflows.json', 'the bytes that were there');
        make(looked.files);
        expect(looked.file.load().state).not.toBe('ready');
        expect(await rejection(looked.file.commit([recordOf(1)]))).toMatchObject({ kind: 'io' });
        expect(looked.files.writes()).toEqual([]);

        const fresh = setup();
        fresh.files.seed('workflows.json', 'the bytes that were there');
        make(fresh.files);
        const before = fresh.files.text();
        expect(await rejection(fresh.file.commit([recordOf(1)]))).toMatchObject({ kind: 'io' });
        expect(fresh.files.writes()).toEqual([]);
        expect(fresh.files.text()).toBe(before);
      },
    );

    it('writes over a file that is absent or ready, with a look of its own when it did not look before, and one only', async () => {
      const absent = setup();
      await absent.file.commit([recordOf(1)]);
      expect(absent.files.reads()).toBe(1);
      await absent.file.commit([recordOf(1), recordOf(2)]);
      expect(absent.files.reads()).toBe(1);

      const present = setup();
      present.files.seed('workflows.json', fileOf([entry(5)]));
      await present.file.commit([recordOf(1)]);
      expect(present.files.text()).toBe(storedFileText([recordOf(1)]));
    });

    it('writes once the file can be read again', async () => {
      const { files, file } = setup();
      files.seed('workflows.json', fileOf([entry(5)]));
      files.readFails = errno('EBUSY');
      expect(file.load().state).toBe('locked');
      await rejection(file.commit([recordOf(1)]));
      files.readFails = null;
      expect(idsOf(file.load())).toEqual([idOf(5)]);
      await file.commit([recordOf(5), recordOf(1)]);
      expect(idsOf(file.load())).toEqual([idOf(5), idOf(1)]);
    });
  });

  describe('one write at a time', () => {
    it('writes one file at a time, in the order that it was asked, whatever the speed of each', async () => {
      const { files, file } = setup();
      const hold = gate();
      files.plan('workflows.json', { wait: hold.promise });
      const first = file.commit([recordOf(1)]);
      const second = file.commit([recordOf(1), recordOf(2)]);
      await flush();
      expect(files.writes()).toEqual(['write workflows.json']);
      hold.open();
      await Promise.all([first, second]);
      expect(files.maxActive).toBe(1);
      expect(idsOf(file.load())).toEqual([idOf(1), idOf(2)]);
    });

    it('goes on with the next write when one fails', async () => {
      const { files, file } = setup();
      files.plan('workflows.json', { fail: new WorkflowWriteError('io', 'disk full') });
      const first = file.commit([recordOf(1)]);
      const second = file.commit([recordOf(2)]);
      expect(await rejection(first)).toMatchObject({ kind: 'io' });
      await second;
      expect(idsOf(file.load())).toEqual([idOf(2)]);
    });
  });
});

describe('WorkflowFile: what a write that was cut off left behind', () => {
  it('is removed at the first look, before anything is read, and at the first write when there was no look', async () => {
    const looked = setup();
    looked.file.load();
    expect(looked.files.log.slice(0, 2)).toEqual(['removeStale', 'read workflows.json']);

    const written = setup();
    await written.file.commit([recordOf(1)]);
    expect(written.files.log.indexOf('removeStale')).toBeLessThan(
      written.files.log.indexOf('write workflows.json'),
    );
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
    file.load();
    expect(files.staleCalls).toBe(3);
  });

  it('does not let a failure to remove it keep the file from being read or written', async () => {
    const { files, file } = setup();
    files.staleError = errno('EBUSY');
    files.seed('workflows.json', fileOf([entry(1)]));
    expect(idsOf(file.load())).toEqual([idOf(1)]);
    await file.commit([recordOf(2)]);
    expect(idsOf(file.load())).toEqual([idOf(2)]);
  });

  it('is tried again before a write that follows a look that could not remove it', async () => {
    const { files, file } = setup();
    files.staleError = errno('EBUSY');
    file.load();
    files.staleError = null;
    await file.commit([recordOf(1)]);
    expect(files.staleCalls).toBe(2);
    expect(files.log.lastIndexOf('removeStale')).toBeLessThan(
      files.log.indexOf('write workflows.json'),
    );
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
    await file.commit([recordOf(1)]);
    file.retryCleanup();
    expect(files.staleCalls).toBe(1);
    files.plan('workflows.json', { fail: new WorkflowWriteError('io', 'disk full') });
    await rejection(file.commit([recordOf(2)]));
    file.retryCleanup();
    expect(files.staleCalls).toBe(2);
    file.retryCleanup();
    expect(files.staleCalls).toBe(2);
  });
});

function listOf(random: Random, count: number): StoredWorkflow[] {
  const alphabet = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'];
  const ids = new Set<string>();
  while (ids.size < count) ids.add(random.text(8, 40, alphabet));
  return [...ids].map((id, at) => {
    const letters = [...'abcdefghijklmnopqrstuvwxyz0123456789'];
    const workflow = workflowOf(at + 1, (draft) => {
      draft['name'] = `W ${random.text(1, 20, letters)}`;
      draft['description'] = random.text(0, 60, [...letters, ' ', 'é', '日', '🐝']).trim();
      draft['steps'] = random.list(1, 4, (step) => ({
        id: `s${step + 1}`,
        tool: 'add_note',
        args: { text: random.text(0, 80, [...letters, ' ', '"', '\\', '{', '}', 'é', '😀']) },
        intent: '',
        maxRisk: 'low',
        derived: [],
      }));
    });
    return {
      id,
      workflow,
      digest: workflowDigest(workflow, sha256),
      createdAt: random.int(0, 2 ** 40),
      updatedAt: random.int(0, 2 ** 40),
    };
  });
}

describe('WorkflowFile: properties', () => {
  propertyAsync(
    'reads back what it wrote, for any list of records',
    async (random) => {
      const records = listOf(random, random.int(0, 12));
      const files = new FakeWorkflowFiles();
      await new WorkflowFile({ files, sha256, pause: () => undefined }).commit(records);
      const again = new WorkflowFile({ files, sha256, pause: () => undefined });
      expect(again.load()).toEqual({ state: 'ready', records, dropped: 0 });
    },
    { runs: 60 },
  );

  property(
    'never throws, and never gives a record that is not valid, for a file that was damaged in any way',
    (random) => {
      const records = listOf(random, random.int(1, 6));
      const bytes = [...utf8(storedFileText(records))];
      const damage = random.int(0, 3);
      if (damage === 0) bytes.length = random.int(0, bytes.length);
      else if (damage === 1) bytes[random.int(0, bytes.length - 1)] = random.int(0, 255);
      else if (damage === 2) bytes.splice(random.int(0, bytes.length - 1), random.int(1, 8));
      else
        bytes.splice(
          random.int(0, bytes.length),
          0,
          ...random.list(1, 6, () => random.int(0, 255)),
        );
      const files = new FakeWorkflowFiles();
      files.seed('workflows.json', Uint8Array.from(bytes));
      const load = new WorkflowFile({ files, sha256, pause: () => undefined }).load();
      expect(['ready', 'damaged']).toContain(load.state);
      if (load.state !== 'ready') return;
      expect(load.records.length + load.dropped).toBeLessThanOrEqual(records.length);
      expect(new Set(load.records.map((one) => one.id)).size).toBe(load.records.length);
      for (const one of load.records) {
        expect(isWorkflowId(one.id)).toBe(true);
        expect(parseWorkflow(JSON.parse(JSON.stringify(one.workflow)) as unknown).ok).toBe(true);
        expect(one.digest).toBe(workflowDigest(one.workflow, sha256));
      }
    },
    { runs: 150 },
  );
});

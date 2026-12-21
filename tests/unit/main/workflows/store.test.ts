import { describe, expect, it } from 'vitest';
import { workflowDigest, workflowDigestText, type Workflow } from '@shared/hive/workflow';
import { WORKFLOW_STORE_LIMITS, type SaveOutcome } from '@shared/hive/workflowStore';
import { storedFileSize } from '@main/workflows/file';
import {
  WorkflowWriteError,
  type StoredWorkflow,
  type WorkflowFileApi,
  type WorkflowLoad,
} from '@main/workflows/ports';
import { WorkflowStore } from '@main/workflows/store';
import { propertyAsync } from '../../support/property';
import {
  bulkyRecord,
  flush,
  gate,
  idOf,
  NOW,
  rawWorkflow,
  recordOf,
  sha256,
  workflowOf,
} from './support';

const FILE_LIMIT = WORKFLOW_STORE_LIMITS.fileBytes;

type Fate = 'none' | 'io' | 'unknown-outcome';

/** A file of workflows that is a list in memory, which a test can make fail, make slow, or leave in doubt. */
class FakeFile implements WorkflowFileApi {
  /** What the file holds on disk. */
  stored: StoredWorkflow[] | null = null;
  /** What `load` says when it is not what the file holds. */
  load_: WorkflowLoad | null = null;
  /** What `load` says was left out of the file, when it holds records. */
  dropped = 0;
  loads = 0;
  commits: StoredWorkflow[][] = [];
  freshened = 0;
  /** How a commit goes: after how long, and whether it fails (before the file is replaced), or fails with the file replaced. */
  delay = 0;
  fail: Fate = 'none';
  /** The fate of the next commits, one for each, before `fail` is looked at. */
  script: Fate[] = [];
  failStartFresh = false;
  /** How many were in flight at once, at most. */
  active = 0;
  mostActive = 0;
  /** A hook that runs as a commit begins. */
  onCommit: (() => void) | null = null;
  /** A hook that runs right before the file would be put in place, after whatever the commit waited for. */
  beforeReplace: (() => void) | null = null;
  /** A commit that begins waits for this to be settled before the file is replaced: a change that is queued behind it waits too. */
  held: Promise<void> | null = null;
  /** How many times a look at a list that is kept asked for what a write that was cut off left behind to be tried again. */
  retries = 0;

  load(): WorkflowLoad {
    this.loads += 1;
    if (this.load_ !== null) return this.load_;
    return this.stored === null
      ? { state: 'absent' }
      : { state: 'ready', records: [...this.stored], dropped: this.dropped };
  }

  async commit(records: readonly StoredWorkflow[], mayReplace?: () => boolean): Promise<void> {
    this.active += 1;
    this.mostActive = Math.max(this.mostActive, this.active);
    try {
      this.onCommit?.();
      this.commits.push([...records]);
      const fate = this.script.shift() ?? this.fail;
      if (this.held !== null) await this.held;
      if (this.delay > 0) await new Promise((resolve) => setTimeout(resolve, this.delay));
      if (fate === 'io') throw new WorkflowWriteError('io', 'disk full');
      // As the file does: right before the file is put in place the one who changes the list is asked, and a no puts nothing in place.
      this.beforeReplace?.();
      if (mayReplace?.() === false) throw new WorkflowWriteError('refused', 'not put in place');
      this.stored = [...records];
      this.load_ = null;
      if (fate === 'unknown-outcome') throw new WorkflowWriteError('unknown-outcome', 'maybe');
    } finally {
      this.active -= 1;
    }
  }

  startFresh(): void {
    if (this.failStartFresh) throw new WorkflowWriteError('io', 'cannot move');
    this.freshened += 1;
    this.stored = null;
    this.load_ = null;
  }

  retryCleanup(): void {
    this.retries += 1;
  }
}

interface World {
  file: FakeFile;
  store: WorkflowStore;
  mode: { enabled: boolean; isPrivate: boolean };
  clock: { at: number };
  /** The names of what the store listed each time that it said that the list changed. */
  changes: string[][];
}

function setup(
  options: { changed?: () => void; newId?: () => string; sha256?: (text: string) => string } = {},
): World {
  const file = new FakeFile();
  const mode = { enabled: true, isPrivate: false };
  const clock = { at: 1_000 };
  const changes: string[][] = [];
  let ids = 0;
  const store: WorkflowStore = new WorkflowStore({
    file,
    sha256: options.sha256 ?? sha256,
    newId: options.newId ?? (() => idOf((ids += 1))),
    now: () => clock.at,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    changed: () => {
      changes.push(store.list().map((one) => one.name));
      options.changed?.();
    },
  });
  return { file, store, mode, clock, changes };
}

const UNREADABLE: Array<[string, WorkflowLoad]> = [
  ['locked', { state: 'locked' }],
  ['damaged', { state: 'damaged', reason: 'parse' }],
  ['unavailable', { state: 'unavailable' }],
];

/** Keeps these workflows (numbers), one after the other, and leaves the file and the notices as they were before any of it was asked. */
async function keep(world: World, ...numbers: number[]): Promise<string[]> {
  const ids: string[] = [];
  for (const n of numbers) {
    const result = await world.store.save(workflowOf(n));
    if (result.outcome !== 'saved') throw new Error(`not kept: ${n}`);
    ids.push(result.id);
  }
  world.file.commits = [];
  world.changes.length = 0;
  return ids;
}

const namesOf = (store: WorkflowStore): string[] => store.list().map((one) => one.name);
const idsOf = (store: WorkflowStore): string[] => store.list().map((one) => one.id);
const digestOf = (n: number): string => workflowDigest(workflowOf(n), sha256);

/** A source of ids that begins at the id of record n, for a test that seeds the file with the ids of the first ones. */
function idsFrom(n: number): () => string {
  let next = n;
  return () => idOf(next++);
}

describe('WorkflowStore: what it holds', () => {
  it('has nothing, and has not been written, until something is saved', () => {
    const { store, file } = setup();
    expect(store.view()).toEqual({
      state: 'ready',
      enabled: true,
      private: false,
      dropped: 0,
      workflows: [],
    });
    expect(store.list()).toEqual([]);
    expect(file.commits).toEqual([]);
  });

  it('reads the file once, and not at every look', () => {
    const { store, file } = setup();
    store.view();
    store.view();
    store.list();
    store.get(idOf(1));
    expect(file.loads).toBe(1);
  });

  it('says what the switch and the private session are, and lists the workflows whichever they are', async () => {
    const { store, mode } = setup();
    await store.save(workflowOf(1));
    mode.enabled = false;
    mode.isPrivate = true;
    expect(store.view()).toMatchObject({ enabled: false, private: true });
    expect(store.view().workflows).toHaveLength(1);
    expect(store.list()).toHaveLength(1);
  });

  it('shows what the file holds, in the order that it was kept, as summaries, and a copy of them', () => {
    const { store, file } = setup();
    file.stored = [
      {
        ...recordOf(
          2,
          workflowOf(2, (draft) => (draft['source'] = 'imported')),
        ),
        updatedAt: NOW + 20,
      },
      recordOf(1),
    ];
    const view = store.view();
    expect(view.state).toBe('ready');
    expect(view.workflows).toEqual([
      {
        id: idOf(2),
        name: 'Workflow 2',
        description: 'What number 2 is for',
        digest: digestOf(2),
        source: 'imported',
        stepCount: 1,
        paramCount: 0,
        createdAt: NOW + 2,
        updatedAt: NOW + 20,
      },
      {
        id: idOf(1),
        name: 'Workflow 1',
        description: 'What number 1 is for',
        digest: digestOf(1),
        source: 'written',
        stepCount: 1,
        paramCount: 0,
        createdAt: NOW + 1,
        updatedAt: NOW + 1,
      },
    ]);
    expect(store.list()).toEqual(view.workflows);
    const listed = store.list() as unknown[];
    listed.pop();
    const first = store.list()[0] as { name: string };
    first.name = 'changed by someone else';
    expect(namesOf(store)).toEqual(['Workflow 2', 'Workflow 1']);
  });

  it('counts the steps and the parameters of each workflow', () => {
    const { store, file } = setup();
    file.stored = [
      recordOf(
        1,
        workflowOf(1, (draft) => {
          draft['params'] = [
            { name: 'who', label: 'Whom to write to', type: 'text', default: 'Maya' },
            { name: 'loud', label: 'Loud', type: 'boolean' },
          ];
          draft['steps'] = [
            { id: 's1', tool: 'add_note', args: { text: { param: 'who' } }, maxRisk: 'low' },
            { id: 's2', tool: 'set_volume', args: { mute: { param: 'loud' } }, maxRisk: 'low' },
            { id: 's3', tool: 'open_app', args: { name: 'notepad' }, maxRisk: 'low' },
          ];
        }),
      ),
    ];
    expect(store.list()[0]).toMatchObject({ stepCount: 3, paramCount: 2 });
  });

  it('tells no word of a step: a summary is the id, the name, what it is for, the digest, the source, how many steps and parameters, and the dates, and nothing else', () => {
    const { store, file } = setup();
    file.stored = [
      recordOf(
        1,
        workflowOf(1, (draft) => {
          draft['params'] = [
            { name: 'who', label: 'The label of a parameter', type: 'text', default: 'a-default' },
          ];
          draft['steps'] = [
            {
              id: 'the-step',
              tool: 'add_note',
              args: { text: 'hunter2-a-literal', list: ['another-literal'], who: { param: 'who' } },
              intent: 'the intent of the step',
              maxRisk: 'low',
              derived: ['/text'],
            },
          ];
        }),
      ),
    ];
    expect(Object.keys(store.list()[0] ?? {}).sort()).toEqual([
      'createdAt',
      'description',
      'digest',
      'id',
      'name',
      'paramCount',
      'source',
      'stepCount',
      'updatedAt',
    ]);
    const told = JSON.stringify(store.view());
    for (const word of [
      'hunter2-a-literal',
      'another-literal',
      'the intent of the step',
      'the-step',
      'add_note',
      'The label of a parameter',
      'a-default',
      '/text',
    ]) {
      expect(told, word).not.toContain(word);
    }
  });

  it.each(UNREADABLE)('shows no workflows at all when the file is %s', (state, load) => {
    const { store, file } = setup();
    file.load_ = load;
    expect(store.view()).toMatchObject({ state, workflows: [], dropped: 0 });
    expect(store.list()).toEqual([]);
  });

  it('reads a file that could not be read again the next time: it may be free by then', () => {
    const { store, file } = setup();
    file.load_ = { state: 'unavailable' };
    expect(store.view().state).toBe('unavailable');
    file.load_ = null;
    expect(store.view().state).toBe('ready');
    expect(file.loads).toBe(2);
  });

  it('reads a file that was locked again the next time, and goes on from what it holds', () => {
    const { store, file } = setup();
    file.stored = [recordOf(1), recordOf(2)];
    file.load_ = { state: 'locked' };
    expect(store.view().state).toBe('locked');
    expect(store.get(idOf(1))).toBeNull();
    file.load_ = null;
    expect(idsOf(store)).toEqual([idOf(1), idOf(2)]);
    expect(store.view().state).toBe('ready');
  });

  it('does not read a file that is damaged again: it stays as it is until the user starts fresh', () => {
    const { store, file } = setup();
    file.load_ = { state: 'damaged', reason: 'schema' };
    store.view();
    store.view();
    store.list();
    expect(file.loads).toBe(1);
  });

  it('says how many records were left out when the file was read, and none once the file was written, which holds no more than what is kept', async () => {
    const { store, file } = setup();
    file.stored = [recordOf(1)];
    file.dropped = 2;
    expect(store.view()).toMatchObject({ state: 'ready', dropped: 2 });
    expect(store.view().workflows).toHaveLength(1);
    await store.save(workflowOf(2));
    expect(store.view()).toMatchObject({ dropped: 0 });
  });

  it('asks the file to try the removal of a leftover again at every look at a list that it holds, and not at the look that reads the file', () => {
    const { store, file } = setup();
    store.view();
    expect(file.retries).toBe(0);
    store.view();
    expect(file.retries).toBe(1);
    store.list();
    store.get(idOf(1));
    expect(file.retries).toBe(3);
  });

  it('asks it also of the look that a change is made from, and for a list that is damaged', async () => {
    const { store, file } = setup();
    store.view();
    await store.delete(idOf(9));
    expect(file.retries).toBe(1);
    const damaged = setup();
    damaged.file.load_ = { state: 'damaged', reason: 'parse' };
    damaged.store.view();
    damaged.store.view();
    expect(damaged.file.retries).toBe(1);
  });

  it('reads a list that could not be read before it asks anything else of the file, as it reads the file then', () => {
    const { store, file } = setup();
    file.load_ = { state: 'unavailable' };
    store.view();
    file.load_ = null;
    store.view();
    expect(file.loads).toBe(2);
    expect(file.retries).toBe(0);
  });

  it('does not make the list change, or read again, for the retry of a cleanup', () => {
    const { store, file } = setup();
    file.stored = [recordOf(1)];
    const first = store.view();
    const generation = store.generation;
    store.view();
    expect(store.view()).toEqual(first);
    expect(store.generation).toBe(generation);
    expect(file.loads).toBe(1);
  });

  it('asks nothing of a file that has no way to try the removal again: the method is optional in the port', () => {
    const file: WorkflowFileApi = {
      load: () => ({ state: 'ready', records: [recordOf(1)], dropped: 0 }),
      commit: () => Promise.resolve(),
      startFresh: () => undefined,
    };
    const store = new WorkflowStore({
      file,
      sha256,
      newId: () => idOf(2),
      now: () => 1,
      enabled: () => true,
      isPrivate: () => false,
    });
    store.view();
    expect(() => store.view()).not.toThrow();
    expect(namesOf(store)).toEqual(['Workflow 1']);
  });
});

describe('WorkflowStore: the workflow that the review and the run use', () => {
  it('gives the record that the file holds, whole and frozen: the workflow, its digest and its times', () => {
    const { store, file } = setup();
    file.stored = [recordOf(1), recordOf(2)];
    const one = store.get(idOf(2));
    expect(one).toEqual(recordOf(2));
    expect(Object.isFrozen(one)).toBe(true);
    expect(Object.isFrozen(one?.workflow)).toBe(true);
    expect(Object.isFrozen(one?.workflow.steps)).toBe(true);
    expect(Object.isFrozen(one?.workflow.steps[0]?.args)).toBe(true);
    expect(() => {
      (one as { digest: string }).digest = 'another';
    }).toThrow();
    expect(store.get(idOf(2))?.digest).toBe(digestOf(2));
  });

  it('gives a workflow that was saved, as it was saved, and the same one that the list tells of', async () => {
    const { store } = setup();
    const result = await store.save(workflowOf(1));
    if (result.outcome !== 'saved') throw new Error('not saved');
    const one = store.get(result.id);
    expect(one?.workflow).toEqual(workflowOf(1));
    expect(one?.digest).toBe(result.digest);
    expect(store.list()[0]).toMatchObject({ id: result.id, digest: result.digest });
  });

  it('gives nothing for an id that is not kept, for what is no id, and when the file cannot be read', () => {
    const { store, file } = setup();
    file.stored = [recordOf(1)];
    expect(store.get(idOf(9))).toBeNull();
    expect(store.get('')).toBeNull();
    expect(store.get('constructor')).toBeNull();
    expect(store.get('__proto__')).toBeNull();
    const damaged = setup();
    damaged.file.load_ = { state: 'damaged', reason: 'size' };
    expect(damaged.store.get(idOf(1))).toBeNull();
  });

  it('gives what is kept in a private session too: it reads, and it changes nothing', () => {
    const { store, file, mode } = setup();
    file.stored = [recordOf(1)];
    mode.isPrivate = true;
    expect(store.get(idOf(1))).toEqual(recordOf(1));
    expect(store.list()).toHaveLength(1);
  });
});

describe('WorkflowStore: saving', () => {
  it('keeps a workflow under the id that it makes, with the time of the turn of the change, and answers after the file holds it', async () => {
    const { store, file, clock } = setup();
    clock.at = 123_456;
    const result = await store.save(workflowOf(1));
    expect(result).toEqual({ outcome: 'saved', id: idOf(1), digest: digestOf(1) });
    expect(file.stored).toEqual([
      {
        id: idOf(1),
        workflow: workflowOf(1),
        digest: digestOf(1),
        createdAt: 123_456,
        updatedAt: 123_456,
      },
    ]);
    expect(store.view().workflows).toEqual([
      expect.objectContaining({ id: idOf(1), createdAt: 123_456, updatedAt: 123_456 }) as unknown,
    ]);
    expect(store.get(idOf(1))).toEqual(file.stored?.[0]);
  });

  it('computes the digest with the hash that it is given, on the text of the digest of the workflow', async () => {
    const asked: string[] = [];
    const { store } = setup({
      sha256: (text) => {
        asked.push(text);
        return `fake-${text.length}`;
      },
    });
    const result = await store.save(workflowOf(1));
    expect(result).toEqual({
      outcome: 'saved',
      id: idOf(1),
      digest: `fake-${workflowDigestText(workflowOf(1)).length}`,
    });
    expect(asked).toEqual([workflowDigestText(workflowOf(1))]);
    expect(store.get(idOf(1))?.digest).toBe(`fake-${workflowDigestText(workflowOf(1)).length}`);
  });

  it.each(['saved-task', 'written', 'imported'] as const)(
    'keeps the source that the workflow has: %s',
    async (source) => {
      const { store, file } = setup();
      await store.save(workflowOf(1, (draft) => (draft['source'] = source)));
      expect(store.get(idOf(1))?.workflow.source).toBe(source);
      expect(store.list()[0]?.source).toBe(source);
      expect(file.stored?.[0]?.workflow.source).toBe(source);
    },
  );

  it('keeps each workflow after the others, and writes the whole of the list each time', async () => {
    const { store, file } = setup();
    await store.save(workflowOf(1));
    await store.save(workflowOf(2));
    await store.save(workflowOf(3));
    expect(namesOf(store)).toEqual(['Workflow 1', 'Workflow 2', 'Workflow 3']);
    expect(file.commits.map((records) => records.length)).toEqual([1, 2, 3]);
  });

  it('keeps a copy of its own: what the caller does with the workflow afterwards is not what is kept, and what is kept is frozen', async () => {
    const { store } = setup();
    const given = rawWorkflow(1) as unknown as Workflow;
    await store.save(given);
    (given as unknown as { name: string }).name = 'Changed afterwards';
    (given.steps[0] as unknown as { args: { name: string } }).args.name = 'changed-app';
    expect(store.get(idOf(1))?.workflow).toEqual(workflowOf(1));
    expect(store.get(idOf(1))?.workflow).not.toBe(given);
    expect(Object.isFrozen(store.get(idOf(1))?.workflow)).toBe(true);
  });

  it('keeps the workflow as it was when it was asked for, and not as it is when its turn comes', async () => {
    const { store, file } = setup();
    const hold = gate();
    await store.save(workflowOf(1));
    file.held = hold.promise;
    const slow = store.save(workflowOf(2));
    const given = rawWorkflow(3) as unknown as Workflow;
    const waiting = store.save(given);
    (given as unknown as { name: string }).name = 'Changed while it waited';
    hold.open();
    await Promise.all([slow, waiting]);
    expect(namesOf(store)).toEqual(['Workflow 1', 'Workflow 2', 'Workflow 3']);
  });

  it.each([
    ['nothing', null],
    ['a text', 'a workflow'],
    ['an empty object', {}],
    ['a workflow with a field that workflows do not have', { ...rawWorkflow(1), extra: 1 }],
    ['a workflow with no step', { ...rawWorkflow(1), steps: [] }],
    ['a workflow with a name that is empty', { ...rawWorkflow(1), name: '' }],
    ['a workflow of another format', { ...rawWorkflow(1), format: 'other' }],
  ])(
    'says that it is not a workflow, and keeps nothing, when it is given %s',
    async (_what, given) => {
      const { store, file, changes } = setup();
      expect(await store.save(given as unknown as Workflow)).toEqual({ outcome: 'invalid' });
      expect(file.commits).toEqual([]);
      expect(file.loads).toBe(0);
      expect(changes).toEqual([]);
      expect(store.list()).toEqual([]);
    },
  );

  it('says unchanged, with the id and the digest of the one that is kept, and writes nothing and tells nobody, when the same workflow is kept', async () => {
    const { store, file, changes } = setup();
    await store.save(workflowOf(1));
    file.commits = [];
    changes.length = 0;
    expect(await store.save(workflowOf(1))).toEqual({
      outcome: 'unchanged',
      id: idOf(1),
      digest: digestOf(1),
    });
    expect(file.commits).toEqual([]);
    expect(changes).toEqual([]);
    expect(idsOf(store)).toEqual([idOf(1)]);
  });

  it('sees the same workflow in another source as the same, as the digest does, and keeps the one that is kept as it is', async () => {
    const { store } = setup();
    await store.save(workflowOf(1));
    const again = await store.save(workflowOf(1, (draft) => (draft['source'] = 'imported')));
    expect(again).toEqual({ outcome: 'unchanged', id: idOf(1), digest: digestOf(1) });
    expect(store.get(idOf(1))?.workflow.source).toBe('written');
    expect(store.list()).toHaveLength(1);
  });

  it('keeps a workflow that differs in one step from the one that is kept', async () => {
    const { store } = setup();
    await store.save(workflowOf(1));
    const other = await store.save(
      workflowOf(1, (draft) => {
        draft['steps'] = [
          { id: 's1', tool: 'open_app', args: { name: 'another-app' }, maxRisk: 'low' },
        ];
      }),
    );
    expect(other).toMatchObject({ outcome: 'saved', id: idOf(2) });
    expect(store.list()).toHaveLength(2);
  });

  it('says unchanged before it says full: a workflow that is kept is not turned away when the list is full', async () => {
    const { store, file } = setup();
    file.stored = Array.from({ length: 100 }, (_unused, at) => recordOf(at + 1));
    expect(await store.save(workflowOf(7))).toEqual({
      outcome: 'unchanged',
      id: idOf(7),
      digest: digestOf(7),
    });
    expect(file.commits).toEqual([]);
  });

  it('keeps nothing in a private session, writes nothing, and does not look at the file', async () => {
    const { store, file, mode, changes } = setup();
    mode.isPrivate = true;
    expect(await store.save(workflowOf(1))).toEqual({ outcome: 'private' });
    expect(file.commits).toEqual([]);
    expect(file.loads).toBe(0);
    expect(changes).toEqual([]);
    expect(await store.save(workflowOf(1))).toEqual({ outcome: 'private' });
  });

  it('says private before it says unchanged, for a session that is private keeps nothing and tells nothing', async () => {
    const { store, mode } = setup();
    await store.save(workflowOf(1));
    mode.isPrivate = true;
    expect(await store.save(workflowOf(1))).toEqual({ outcome: 'private' });
  });

  it.each(UNREADABLE)(
    'keeps nothing, and writes nothing over the file, when it is %s',
    async (_state, load) => {
      const { store, file, changes } = setup();
      file.load_ = load;
      expect(await store.save(workflowOf(1))).toEqual({ outcome: 'unreadable' });
      expect(file.commits).toEqual([]);
      expect(file.freshened).toBe(0);
      expect(changes).toEqual([]);
    },
  );

  it('keeps nothing while the file is locked, whatever number of times it is asked, and goes on from what the file holds once it can be read', async () => {
    const { store, file } = setup();
    file.stored = [recordOf(1)];
    file.load_ = { state: 'locked' };
    for (let at = 0; at < 3; at += 1) {
      expect(await store.save(workflowOf(5))).toEqual({ outcome: 'unreadable' });
    }
    expect(file.commits).toEqual([]);
    file.load_ = null;
    expect(await store.save(workflowOf(5))).toMatchObject({ outcome: 'saved' });
    expect(file.stored.map((one) => one.workflow.name)).toEqual(['Workflow 1', 'Workflow 5']);
    expect(file.stored[0]).toEqual(recordOf(1));
    expect(namesOf(store)).toEqual(['Workflow 1', 'Workflow 5']);
  });

  it('keeps the 100th workflow and no more than 100, and says that it is full', async () => {
    const { store, file } = setup({ newId: idsFrom(500) });
    for (let n = 1; n <= 99; n += 1) file.stored = [...(file.stored ?? []), recordOf(n)];
    expect(await store.save(workflowOf(100))).toMatchObject({ outcome: 'saved' });
    expect(store.list()).toHaveLength(100);
    file.commits = [];
    expect(await store.save(workflowOf(101))).toEqual({ outcome: 'full' });
    expect(store.list()).toHaveLength(100);
    expect(file.commits).toEqual([]);
  });

  it('keeps one again once one is deleted', async () => {
    const { store, file } = setup({ newId: idsFrom(500) });
    file.stored = Array.from({ length: 100 }, (_unused, at) => recordOf(at + 1));
    expect(await store.save(workflowOf(101))).toEqual({ outcome: 'full' });
    expect(await store.delete(idOf(1))).toEqual({ outcome: 'deleted' });
    expect(await store.save(workflowOf(101))).toMatchObject({ outcome: 'saved' });
    expect(store.list()).toHaveLength(100);
  });

  describe('how big the file may be', () => {
    /** The record that the store makes of workflow n, saved first with the clock at NOW + n: the file that it would write is of it and of what is kept. */
    const made = (n: number, workflow: Workflow = workflowOf(n)): StoredWorkflow =>
      recordOf(n, workflow);

    it('keeps a workflow that makes the file exactly 8 MB, and says that it is full for one that makes it a byte more', async () => {
      const world = setup();
      world.clock.at = NOW + 1;
      const small = workflowOf(1);
      const exact = bulkyRecord(2, FILE_LIMIT, [made(1, small)], storedFileSize);
      expect(storedFileSize([exact, made(1, small)])).toBe(FILE_LIMIT);
      world.file.stored = [exact];
      expect(await world.store.save(small)).toMatchObject({ outcome: 'saved', id: idOf(1) });
      expect(storedFileSize(world.file.stored ?? [])).toBe(FILE_LIMIT);

      const next = setup();
      next.clock.at = NOW + 1;
      const over = bulkyRecord(2, FILE_LIMIT + 1, [made(1, small)], storedFileSize);
      expect(storedFileSize([over, made(1, small)])).toBe(FILE_LIMIT + 1);
      next.file.stored = [over];
      expect(await next.store.save(small)).toEqual({ outcome: 'full' });
      expect(next.file.commits).toEqual([]);
      expect(next.store.list()).toHaveLength(1);
    }, 120_000);

    it('keeps one workflow that is by itself exactly 8 MB, and says that it is full for one that is a byte more', async () => {
      const exact = setup();
      exact.clock.at = NOW + 1;
      const whole = bulkyRecord(1, FILE_LIMIT, [], storedFileSize);
      expect(await exact.store.save(whole.workflow)).toMatchObject({ outcome: 'saved' });
      expect(storedFileSize(exact.file.stored ?? [])).toBe(FILE_LIMIT);

      const over = setup();
      over.clock.at = NOW + 1;
      const more = bulkyRecord(1, FILE_LIMIT + 1, [], storedFileSize);
      expect(await over.store.save(more.workflow)).toEqual({ outcome: 'full' });
      expect(over.file.commits).toEqual([]);
    }, 120_000);

    it('counts the file as it would be written, and not what is kept in memory: a delete makes room', async () => {
      const world = setup();
      world.clock.at = NOW + 1;
      const small = workflowOf(1);
      const over = bulkyRecord(2, FILE_LIMIT + 1, [made(1, small)], storedFileSize);
      world.file.stored = [over];
      expect(await world.store.save(small)).toEqual({ outcome: 'full' });
      expect(await world.store.delete(idOf(2))).toEqual({ outcome: 'deleted' });
      expect(await world.store.save(small)).toMatchObject({ outcome: 'saved' });
    }, 120_000);
  });

  it('gives each workflow an id of its own', async () => {
    const { store } = setup();
    for (let n = 1; n <= 5; n += 1) await store.save(workflowOf(n));
    expect(new Set(idsOf(store)).size).toBe(5);
  });

  it('asks for another id when the one that it was given is the id of a workflow that is kept, and keeps the workflow under that', async () => {
    const asked = [idOf(1), idOf(1), idOf(2)];
    const { store } = setup({ newId: () => asked.shift() ?? 'unexpected-id' });
    await store.save(workflowOf(1));
    expect(await store.save(workflowOf(2))).toMatchObject({ outcome: 'saved', id: idOf(2) });
    expect(idsOf(store)).toEqual([idOf(1), idOf(2)]);
    expect(asked).toEqual([]);
  });

  it('does not give an id that a workflow had that was deleted, within the run', async () => {
    const asked = [idOf(1), idOf(1), idOf(2)];
    const { store } = setup({ newId: () => asked.shift() ?? 'unexpected-id' });
    await store.save(workflowOf(1));
    await store.delete(idOf(1));
    expect(await store.save(workflowOf(2))).toMatchObject({ outcome: 'saved', id: idOf(2) });
    expect(asked).toEqual([]);
  });

  it('does not give an id that a workflow had that was deleted with all of them, within the run', async () => {
    const asked = [idOf(1), idOf(2), idOf(1), idOf(3)];
    const { store } = setup({ newId: () => asked.shift() ?? 'unexpected-id' });
    await store.save(workflowOf(1));
    await store.save(workflowOf(2));
    await store.clear();
    expect(await store.save(workflowOf(3))).toMatchObject({ outcome: 'saved', id: idOf(3) });
  });

  it('does not give an id that a workflow of the file had that was deleted, within the run', async () => {
    const asked = [idOf(1), idOf(2)];
    const { store, file } = setup({ newId: () => asked.shift() ?? 'unexpected-id' });
    file.stored = [recordOf(1)];
    await store.delete(idOf(1));
    expect(await store.save(workflowOf(2))).toMatchObject({ outcome: 'saved', id: idOf(2) });
  });

  it('keeps the workflow under the id that the third try gave: three tries are made, and the last is one too', async () => {
    const asked = [idOf(1), idOf(1), idOf(1), idOf(3)];
    const { store } = setup({ newId: () => asked.shift() ?? 'unexpected-id' });
    await store.save(workflowOf(1));
    expect(await store.save(workflowOf(2))).toMatchObject({ outcome: 'saved', id: idOf(3) });
    expect(asked).toEqual([]);
  });

  it('says that it failed, and keeps nothing, when three ids in a row are ids that cannot be used, and tries again at the next save', async () => {
    const asked = [idOf(1), idOf(1), idOf(1), idOf(1), idOf(4)];
    const { store, file } = setup({ newId: () => asked.shift() ?? 'unexpected-id' });
    await store.save(workflowOf(1));
    file.commits = [];
    expect(await store.save(workflowOf(2))).toEqual({ outcome: 'failed' });
    expect(file.commits).toEqual([]);
    expect(asked).toEqual([idOf(4)]);
    expect(await store.save(workflowOf(2))).toMatchObject({ outcome: 'saved', id: idOf(4) });
  });

  it.each([
    ['too short', 'abcdefg'],
    ['too long', 'x'.repeat(41)],
    ['with a blank', 'abc defgh'],
    ['with a dot', 'abcdefg.h'],
    ['empty', ''],
  ])('does not use an id that is %s', async (_what, bad) => {
    const asked = [bad, idOf(5)];
    const { store } = setup({ newId: () => asked.shift() ?? 'unexpected-id' });
    expect(await store.save(workflowOf(1))).toMatchObject({ outcome: 'saved', id: idOf(5) });
  });

  it('says that it failed, and keeps the list as it was, when the file cannot be written', async () => {
    const { store, file, changes } = setup();
    await store.save(workflowOf(1));
    changes.length = 0;
    file.fail = 'io';
    expect(await store.save(workflowOf(2))).toEqual({ outcome: 'failed' });
    expect(namesOf(store)).toEqual(['Workflow 1']);
    expect(file.stored?.map((one) => one.id)).toEqual([idOf(1)]);
    expect(file.loads).toBe(1);
    expect(changes).toEqual([]);
    file.fail = 'none';
    expect(await store.save(workflowOf(2))).toMatchObject({ outcome: 'saved' });
  });

  it('does not say that it saved, or that it did not, when the file may have been replaced: it says so, tells the page, and reads the file again', async () => {
    const { store, file, changes } = setup();
    file.fail = 'unknown-outcome';
    expect(await store.save(workflowOf(1))).toEqual({ outcome: 'unknown' });
    expect(changes).toEqual([['Workflow 1']]);
    expect(file.loads).toBe(2);
    expect(namesOf(store)).toEqual(['Workflow 1']);
  });

  it('answers failed, and goes on with the next change, when something that it asks of the one who made it throws', async () => {
    let asked = 0;
    const { store, file } = setup({
      newId: () => {
        asked += 1;
        if (asked === 1) throw new Error('no random numbers');
        return idOf(asked);
      },
    });
    const throwing = store.save(workflowOf(1));
    const next = store.save(workflowOf(2));
    expect(await throwing).toEqual({ outcome: 'failed' });
    expect(await next).toMatchObject({ outcome: 'saved' });
    expect(namesOf(store)).toEqual(['Workflow 2']);
    expect(file.commits).toHaveLength(1);

    const hashing = setup({
      sha256: () => {
        throw new Error('no hashing');
      },
    });
    expect(await hashing.store.save(workflowOf(1))).toEqual({ outcome: 'failed' });
    expect(hashing.file.commits).toEqual([]);
    const timing = setup();
    const clockless = new WorkflowStore({
      file: timing.file,
      sha256,
      newId: () => idOf(1),
      now: () => {
        throw new Error('no clock');
      },
      enabled: () => true,
      isPrivate: () => false,
    });
    expect(await clockless.save(workflowOf(1))).toEqual({ outcome: 'failed' });
  });

  it('does not keep a workflow that was saved with a source that is not one', async () => {
    const { store } = setup();
    const given = { ...rawWorkflow(1), source: 'invented' } as unknown as Workflow;
    expect(await store.save(given)).toEqual({ outcome: 'invalid' });
  });
});

describe('WorkflowStore: deleting', () => {
  it('deletes the one that is named by its id, and answers after the file holds the rest', async () => {
    const { store, file } = setup();
    file.stored = [recordOf(1), recordOf(2)];
    expect(await store.delete(idOf(1))).toEqual({ outcome: 'deleted' });
    expect(file.stored.map((one) => one.id)).toEqual([idOf(2)]);
    expect(idsOf(store)).toEqual([idOf(2)]);
    expect(store.get(idOf(1))).toBeNull();
    expect(store.get(idOf(2))).toEqual(recordOf(2));
  });

  it('deletes the last one, and the file then holds an empty list', async () => {
    const { store, file } = setup();
    file.stored = [recordOf(1)];
    expect(await store.delete(idOf(1))).toEqual({ outcome: 'deleted' });
    expect(file.stored).toEqual([]);
    expect(store.view()).toMatchObject({ state: 'ready', workflows: [] });
  });

  it('says missing for an id that is not kept, and for what is no id, and does not write or tell anybody', async () => {
    const { store, file, changes } = setup();
    file.stored = [recordOf(1)];
    for (const id of [idOf(9), '', 'constructor', '__proto__', idOf(1).toUpperCase()]) {
      expect(await store.delete(id), id).toEqual({ outcome: 'missing' });
    }
    expect(file.commits).toEqual([]);
    expect(changes).toEqual([]);
    expect(idsOf(store)).toEqual([idOf(1)]);
  });

  it('says missing when there is no file at all, and makes none', async () => {
    const { store, file } = setup();
    expect(await store.delete(idOf(1))).toEqual({ outcome: 'missing' });
    expect(file.commits).toEqual([]);
  });

  it('deletes nothing in a private session', async () => {
    const { store, file, mode } = setup();
    file.stored = [recordOf(1)];
    mode.isPrivate = true;
    expect(await store.delete(idOf(1))).toEqual({ outcome: 'private' });
    expect(file.commits).toEqual([]);
    expect(file.loads).toBe(0);
    expect(idsOf(store)).toEqual([idOf(1)]);
  });

  it('deletes when the switch is off: the page may delete what the assistant no longer uses', async () => {
    const { store, file, mode } = setup();
    file.stored = [recordOf(1)];
    mode.enabled = false;
    expect(await store.delete(idOf(1))).toEqual({ outcome: 'deleted' });
  });

  it.each(UNREADABLE)(
    'deletes nothing, and writes nothing over the file, when it is %s',
    async (_state, load) => {
      const { store, file } = setup();
      file.load_ = load;
      expect(await store.delete(idOf(1))).toEqual({ outcome: 'unreadable' });
      expect(file.commits).toEqual([]);
    },
  );

  it('keeps what it was told to delete when the file cannot be written, and says so', async () => {
    const { store, file, changes } = setup();
    file.stored = [recordOf(1), recordOf(2)];
    file.fail = 'io';
    expect(await store.delete(idOf(1))).toEqual({ outcome: 'failed' });
    expect(idsOf(store)).toEqual([idOf(1), idOf(2)]);
    expect(changes).toEqual([]);
    expect(file.loads).toBe(1);
  });

  it('says that it is not sure when the file may have been replaced, and then shows what the file holds', async () => {
    const { store, file, changes } = setup();
    file.stored = [recordOf(1), recordOf(2)];
    file.fail = 'unknown-outcome';
    expect(await store.delete(idOf(1))).toEqual({ outcome: 'unknown' });
    expect(idsOf(store)).toEqual([idOf(2)]);
    expect(changes).toEqual([['Workflow 2']]);
  });

  it('says so once, with the list as it is, when the file already holds the change', async () => {
    const { store, file, changes } = setup();
    file.stored = [recordOf(1), recordOf(2)];
    await store.delete(idOf(1));
    expect(changes).toEqual([['Workflow 2']]);
  });
});

describe('WorkflowStore: deleting all of them', () => {
  it('deletes all of them in one write, and answers after the file holds the empty list', async () => {
    const { store, file, changes } = setup();
    file.stored = [recordOf(1), recordOf(2), recordOf(3)];
    expect(await store.clear()).toEqual({ outcome: 'cleared' });
    expect(file.commits).toEqual([[]]);
    expect(file.stored).toEqual([]);
    expect(store.list()).toEqual([]);
    expect(changes).toEqual([[]]);
  });

  it('has nothing to delete when the list is empty, and makes no file for that, and tells nobody', async () => {
    const { store, file, changes } = setup();
    expect(await store.clear()).toEqual({ outcome: 'cleared' });
    expect(file.commits).toEqual([]);
    expect(changes).toEqual([]);
    file.stored = [];
    expect(await store.clear()).toEqual({ outcome: 'cleared' });
    expect(file.commits).toEqual([]);
  });

  it('writes the empty list when the file holds records that were left out and none that were kept: they are in the file, and are deleted with the rest', async () => {
    const { store, file } = setup();
    file.stored = [];
    file.dropped = 3;
    expect(store.view().dropped).toBe(3);
    expect(await store.clear()).toEqual({ outcome: 'cleared' });
    expect(file.commits).toEqual([[]]);
    expect(store.view().dropped).toBe(0);
  });

  it('deletes nothing in a private session', async () => {
    const { store, file, mode } = setup();
    file.stored = [recordOf(1)];
    mode.isPrivate = true;
    expect(await store.clear()).toEqual({ outcome: 'private' });
    expect(file.commits).toEqual([]);
    expect(file.loads).toBe(0);
  });

  it.each(UNREADABLE)(
    'deletes nothing, and writes nothing over the file, when it is %s',
    async (_state, load) => {
      const { store, file } = setup();
      file.load_ = load;
      expect(await store.clear()).toEqual({ outcome: 'unreadable' });
      expect(file.commits).toEqual([]);
    },
  );

  it('keeps all of them when the file cannot be written, and says so', async () => {
    const { store, file, changes } = setup();
    file.stored = [recordOf(1), recordOf(2)];
    file.fail = 'io';
    expect(await store.clear()).toEqual({ outcome: 'failed' });
    expect(idsOf(store)).toEqual([idOf(1), idOf(2)]);
    expect(changes).toEqual([]);
  });

  it('says that it is not sure when the file may have been replaced, and then shows what the file holds', async () => {
    const { store, file, changes } = setup();
    file.stored = [recordOf(1), recordOf(2)];
    file.fail = 'unknown-outcome';
    expect(await store.clear()).toEqual({ outcome: 'unknown' });
    expect(store.list()).toEqual([]);
    expect(changes).toEqual([[]]);
  });

  it('answers cleared to a clear that comes after a clear, which finds nothing, and writes once', async () => {
    const { store, file } = setup();
    file.stored = [recordOf(1)];
    const hold = gate();
    file.held = hold.promise;
    const first = store.clear();
    const second = store.clear();
    hold.open();
    expect(await Promise.all([first, second])).toEqual([
      { outcome: 'cleared' },
      { outcome: 'cleared' },
    ]);
    expect(file.commits).toEqual([[]]);
  });
});

describe('WorkflowStore: starting fresh', () => {
  const damaged: WorkflowLoad = { state: 'damaged', reason: 'parse' };

  it('puts a damaged file aside, begins again with nothing, tells the page, and then keeps workflows', async () => {
    const { store, file, changes } = setup();
    file.load_ = damaged;
    expect(store.view().state).toBe('damaged');
    expect(await store.startFresh()).toEqual({ outcome: 'started' });
    expect(file.freshened).toBe(1);
    expect(store.view()).toMatchObject({ state: 'ready', workflows: [] });
    expect(changes).toEqual([[]]);
    expect(await store.save(workflowOf(1))).toMatchObject({ outcome: 'saved' });
    expect(namesOf(store)).toEqual(['Workflow 1']);
  });

  it('looks at the file for itself: a file that it did not look at yet and finds damaged is put aside', async () => {
    const { store, file } = setup();
    file.load_ = damaged;
    expect(await store.startFresh()).toEqual({ outcome: 'started' });
    expect(file.freshened).toBe(1);
  });

  it.each<[string, WorkflowLoad | null]>([
    ['absent', null],
    ['ready', { state: 'ready', records: [recordOf(1)], dropped: 0 }],
    ['locked', { state: 'locked' }],
    ['unavailable', { state: 'unavailable' }],
  ])(
    'does not put the file aside when it is %s: only a file that is damaged is',
    async (_state, load) => {
      const { store, file } = setup();
      file.load_ = load;
      expect(await store.startFresh()).toEqual({ outcome: 'not-needed' });
      expect(file.freshened).toBe(0);
    },
  );

  it('does not start fresh in a private session', async () => {
    const { store, file, mode } = setup();
    file.load_ = damaged;
    mode.isPrivate = true;
    expect(await store.startFresh()).toEqual({ outcome: 'private' });
    expect(file.freshened).toBe(0);
    expect(file.loads).toBe(0);
  });

  it('says that it could not, and leaves the damaged file as it was, when the file cannot be put aside', async () => {
    const { store, file, changes } = setup();
    file.load_ = damaged;
    file.failStartFresh = true;
    expect(await store.startFresh()).toEqual({ outcome: 'failed' });
    expect(store.view().state).toBe('damaged');
    expect(changes).toEqual([]);
    expect(await store.save(workflowOf(1))).toEqual({ outcome: 'unreadable' });
  });

  it('makes what was begun before it stale', async () => {
    const { store, file } = setup();
    file.load_ = damaged;
    store.view();
    const before = store.generation;
    await store.startFresh();
    expect(store.generation).toBe(before + 1);
  });
});

describe('WorkflowStore: one change at a time', () => {
  it('makes two saves that are asked together one after the other, from the list as the one before it left it, and keeps both', async () => {
    const { store, file } = setup();
    file.delay = 5;
    const results = await Promise.all([store.save(workflowOf(1)), store.save(workflowOf(2))]);
    expect(results.map((one) => one.outcome)).toEqual(['saved', 'saved']);
    expect(file.mostActive).toBe(1);
    expect(namesOf(store)).toEqual(['Workflow 1', 'Workflow 2']);
    expect(file.stored?.map((one) => one.workflow.name)).toEqual(['Workflow 1', 'Workflow 2']);
    expect(new Set(idsOf(store)).size).toBe(2);
  });

  it('keeps every one of a number of saves that are asked together, with the writes made one at a time', async () => {
    const { store, file } = setup();
    file.delay = 2;
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => store.save(workflowOf(n))));
    expect(results.every((one) => one.outcome === 'saved')).toBe(true);
    expect(file.mostActive).toBe(1);
    expect(namesOf(store)).toEqual([1, 2, 3, 4, 5].map((n) => `Workflow ${n}`));
    expect(file.stored).toHaveLength(5);
  });

  it('says that the same workflow that is saved twice together is saved once, and unchanged the second time', async () => {
    const { store, file } = setup();
    file.delay = 2;
    const results = await Promise.all([store.save(workflowOf(1)), store.save(workflowOf(1))]);
    expect(results.map((one) => one.outcome)).toEqual(['saved', 'unchanged']);
    expect(file.commits).toHaveLength(1);
    expect(store.list()).toHaveLength(1);
  });

  it('does not bring back what was deleted by a change that was made from the list as it was: nothing is lost or revived', async () => {
    const { store, file } = setup();
    file.stored = [recordOf(1)];
    file.delay = 5;
    const [deleted, kept] = await Promise.all([store.delete(idOf(1)), store.save(workflowOf(2))]);
    expect(deleted).toEqual({ outcome: 'deleted' });
    expect(kept).toMatchObject({ outcome: 'saved' });
    expect(namesOf(store)).toEqual(['Workflow 2']);
    expect(file.stored?.map((one) => one.workflow.name)).toEqual(['Workflow 2']);
  });

  it('lets a delete that waits behind a save find the workflow that the save kept', async () => {
    const { store, file } = setup();
    file.delay = 3;
    const saving = store.save(workflowOf(1));
    const deleting = store.delete(idOf(1));
    expect((await saving).outcome).toBe('saved');
    expect(await deleting).toEqual({ outcome: 'deleted' });
    expect(store.list()).toEqual([]);
  });

  it('does not let a change that fails keep the ones after it from being made', async () => {
    const { store, file } = setup();
    file.script = ['io'];
    const failing = store.save(workflowOf(1));
    const next = store.save(workflowOf(2));
    expect(await failing).toEqual({ outcome: 'failed' });
    expect(await next).toMatchObject({ outcome: 'saved' });
    expect(namesOf(store)).toEqual(['Workflow 2']);
  });

  it('looks at the private session when a change is made, and not when it was asked for', async () => {
    const { store, file, mode } = setup();
    file.delay = 5;
    const slow = store.save(workflowOf(1));
    const waiting = store.save(workflowOf(2));
    // The first is in its commit by now, and the second waits for it.
    await new Promise((resolve) => setTimeout(resolve, 1));
    mode.isPrivate = true;
    expect((await slow).outcome).toBe('private');
    expect(await waiting).toEqual({ outcome: 'private' });
    expect(file.stored).toBeNull();
  });
});

// A private session keeps nothing and deletes nothing, and the check was made when the turn of a change came, before the file was staged. A write whose rename is tried again while a
// program has the old file open can take more than a second, and a private session that began meanwhile saw the file replaced. The store asks the file to ask it again right before
// the file is put in place, and a change that is refused then is a change of nothing: the list is as it was, and nobody is told that it changed.
describe('WorkflowStore: a private session that begins while the file is being written', () => {
  async function withTwo() {
    const world = setup();
    const ids = await keep(world, 1, 2);
    return { ...world, ids };
  }
  const changes: Array<[string, (store: WorkflowStore, ids: string[]) => Promise<unknown>]> = [
    ['save', (store) => store.save(workflowOf(3))],
    ['delete', (store, ids) => store.delete(ids[0] ?? '')],
    ['delete all', (store) => store.clear()],
  ];

  it.each(changes)(
    'refuses %s as private and leaves the list as it was, when the session begins right before the file is put in place',
    async (_what, change) => {
      const { store, file, mode, ids, changes: told } = await withTwo();
      const before = namesOf(store);
      file.beforeReplace = () => {
        mode.isPrivate = true;
      };
      const answer = await change(store, ids);
      expect(answer).toMatchObject({ outcome: 'private' });
      expect(file.stored?.map((one) => one.workflow.name)).toEqual(before);
      expect(namesOf(store)).toEqual(before);
      expect(told).toHaveLength(0);
    },
  );

  it.each(changes)(
    'puts the file in place as it did for %s when no session begins',
    async (_what, change) => {
      const { store, file, ids } = await withTwo();
      const answer = (await change(store, ids)) as { outcome: string };
      expect(['saved', 'deleted', 'cleared']).toContain(answer.outcome);
      expect(file.commits).toHaveLength(1);
    },
  );

  it('asks whether the session is on at the moment that it is asked, and not when the change began', async () => {
    const { store, file, mode, ids } = await withTwo();
    const answers: boolean[] = [];
    const commit = file.commit.bind(file);
    file.commit = (items, mayReplace) =>
      commit(items, () => {
        const answer = mayReplace?.() ?? true;
        answers.push(answer);
        return answer;
      });
    await store.delete(ids[0] ?? '');
    file.beforeReplace = () => {
      mode.isPrivate = true;
    };
    await store.delete(ids[1] ?? '');
    expect(answers).toEqual([true, false]);
  });

  it('puts the file in place when a session began and ended during the wait: it is asked at the moment, and nothing else is carried over', async () => {
    const { store, file, mode } = await withTwo();
    file.held = Promise.resolve();
    file.beforeReplace = () => {
      mode.isPrivate = true;
      mode.isPrivate = false;
    };
    expect(await store.save(workflowOf(3))).toMatchObject({ outcome: 'saved' });
  });
});

// Clear is the user taking everything away. What was asked before it, and has not been made yet, is not made after it: it would put a list in place that holds what the user has just
// cleared, for the time of a write, and for good when the clear then fails. A change that is asked after it is made as any other: it is a new thing.
describe('WorkflowStore: a clear while changes wait', () => {
  /** A list of one, and a write that waits wherever it is: a change that begins is in its commit and stays there until `release`, and the ones asked after it wait behind it. */
  async function withAWriteThatWaits() {
    const world = setup();
    await keep(world, 1);
    const hold = gate();
    world.file.held = hold.promise;
    return { ...world, release: hold.open };
  }

  /** Asks for a save and lets it get to its commit, where it waits: a write that is under way when the next thing is asked. */
  async function underWay(world: World, n: number): Promise<{ answer: Promise<SaveOutcome> }> {
    const answer = world.store.save(workflowOf(n));
    await flush();
    expect(world.file.active).toBe(1);
    // In a box: a promise that an async function returns is waited for, and this one is settled only when the write is let go.
    return { answer };
  }

  it('makes none of the changes that were asked before it, and answers failed for each, with the list as it was: the write that is under way is not put in place, and the one that waits is not made', async () => {
    const world = await withAWriteThatWaits();
    const { store, file, changes, release } = world;
    const { answer: under } = await underWay(world, 2);
    const waiting = store.save(workflowOf(3));
    const clearing = store.clear();
    release();
    expect(await under).toEqual({ outcome: 'failed' });
    expect(await waiting).toEqual({ outcome: 'failed' });
    expect(await clearing).toEqual({ outcome: 'cleared' });
    expect(file.stored).toEqual([]);
    expect(store.list()).toEqual([]);
    // The write that was under way was asked to put its list in place and was refused; the one that waited never began; the clear wrote the empty list.
    expect(file.commits.map((records) => records.length)).toEqual([2, 0]);
    expect(changes).toEqual([[]]);
  });

  it('makes none of the changes that were asked before it when none of them was under way yet: they are all asked in the same breath', async () => {
    const { store, file, release } = await withAWriteThatWaits();
    const first = store.save(workflowOf(2));
    const second = store.save(workflowOf(3));
    const clearing = store.clear();
    release();
    expect(await first).toEqual({ outcome: 'failed' });
    expect(await second).toEqual({ outcome: 'failed' });
    expect(await clearing).toEqual({ outcome: 'cleared' });
    expect(file.commits.map((records) => records.length)).toEqual([0]);
    expect(store.list()).toEqual([]);
  });

  it('leaves the list as it was when the clear itself fails: what was asked before it was not made either', async () => {
    const world = await withAWriteThatWaits();
    const { store, file, changes, release } = world;
    file.script = ['none', 'io'];
    const { answer: under } = await underWay(world, 2);
    const waiting = store.save(workflowOf(3));
    const clearing = store.clear();
    release();
    expect(await under).toEqual({ outcome: 'failed' });
    expect(await waiting).toEqual({ outcome: 'failed' });
    expect(await clearing).toEqual({ outcome: 'failed' });
    expect(namesOf(store)).toEqual(['Workflow 1']);
    expect(file.stored?.map((one) => one.workflow.name)).toEqual(['Workflow 1']);
    expect(changes).toEqual([]);
  });

  it('does not make a delete that was asked before it either', async () => {
    const world = setup();
    await keep(world, 1, 2);
    const hold = gate();
    world.file.held = hold.promise;
    const { answer: under } = await underWay(world, 3);
    const deleting = world.store.delete(idOf(1));
    const clearing = world.store.clear();
    hold.open();
    expect(await under).toEqual({ outcome: 'failed' });
    expect(await deleting).toEqual({ outcome: 'failed' });
    expect(await clearing).toEqual({ outcome: 'cleared' });
    expect(world.file.commits.map((records) => records.length)).toEqual([3, 0]);
  });

  it('makes a change that is asked after it, as any other', async () => {
    const world = await withAWriteThatWaits();
    const { store, file, release } = world;
    const { answer: under } = await underWay(world, 2);
    const clearing = store.clear();
    const after = store.save(workflowOf(4));
    release();
    expect(await under).toEqual({ outcome: 'failed' });
    expect(await clearing).toEqual({ outcome: 'cleared' });
    expect(await after).toMatchObject({ outcome: 'saved' });
    expect(namesOf(store)).toEqual(['Workflow 4']);
    expect(file.stored?.map((one) => one.workflow.name)).toEqual(['Workflow 4']);
  });

  it('is not made to fail by a clear that is asked after it: two clears are both made', async () => {
    const { store, file, release } = await withAWriteThatWaits();
    const first = store.clear();
    const second = store.clear();
    release();
    expect(await first).toEqual({ outcome: 'cleared' });
    expect(await second).toEqual({ outcome: 'cleared' });
    expect(file.stored).toEqual([]);
  });

  it('does not fail a change when no clear was asked, whatever else came before it', async () => {
    const world = await withAWriteThatWaits();
    const { answer: under } = await underWay(world, 2);
    const waiting = world.store.save(workflowOf(3));
    world.release();
    expect((await under).outcome).toBe('saved');
    expect((await waiting).outcome).toBe('saved');
  });

  it('is told before the file is changed, so that what was made from the list is stale by then', async () => {
    const { store, file } = setup();
    file.stored = [recordOf(1)];
    let seen = -1;
    file.onCommit = () => {
      seen = store.generation;
    };
    const before = store.generation;
    await store.clear();
    expect(seen).toBe(before + 1);
  });
});

describe('WorkflowStore: the generation', () => {
  it('goes up at every delete, delete all and start fresh, and at no save or look', async () => {
    const { store } = setup();
    const start = store.generation;
    await store.save(workflowOf(1));
    await store.save(workflowOf(2));
    store.view();
    store.get(idOf(1));
    expect(store.generation).toBe(start);
    await store.delete(idOf(1));
    expect(store.generation).toBe(start + 1);
    await store.clear();
    expect(store.generation).toBe(start + 2);
    await store.clear();
    expect(store.generation).toBe(start + 3);
  });

  it('goes up when the switch is turned, and when a private session begins or ends', () => {
    const { store, mode } = setup();
    const start = store.generation;
    mode.enabled = false;
    expect(store.generation).toBe(start + 1);
    mode.isPrivate = true;
    expect(store.generation).toBe(start + 2);
    mode.isPrivate = false;
    mode.enabled = true;
    expect(store.generation).toBe(start + 3);
    expect(store.generation).toBe(start + 3);
  });

  it('does not go up for a delete that was refused: no such workflow, a private session, a file that cannot be read', async () => {
    const missing = setup();
    missing.file.stored = [recordOf(1)];
    const start = missing.store.generation;
    await missing.store.delete(idOf(9));
    expect(missing.store.generation).toBe(start);

    const inPrivate = setup();
    inPrivate.file.stored = [recordOf(1)];
    inPrivate.mode.isPrivate = true;
    const begun = inPrivate.store.generation;
    await inPrivate.store.delete(idOf(1));
    await inPrivate.store.clear();
    expect(inPrivate.store.generation).toBe(begun);

    const locked = setup();
    locked.file.load_ = { state: 'locked' };
    const before = locked.store.generation;
    await locked.store.delete(idOf(1));
    await locked.store.clear();
    expect(locked.store.generation).toBe(before);
  });

  // The mode is looked at only when the list is used, so a private session that began and ended (or the switch that was turned off and on) between two looks left everything as it was
  // seen, and what was begun before it (a review that was shown, a confirmation) stayed good. Whoever changes the mode says so, and every change that is told of counts, whether or
  // not it was undone before the list was looked at.
  it('goes up for every change of the switch or of the private session that is told of, also for one that was undone before the list was looked at', () => {
    const { store, mode } = setup();
    const start = store.generation;
    mode.isPrivate = true;
    store.modeChanged();
    mode.isPrivate = false;
    store.modeChanged();
    expect(store.generation).toBe(start + 2);
    mode.enabled = false;
    store.modeChanged();
    mode.enabled = true;
    store.modeChanged();
    expect(store.generation).toBe(start + 4);
  });

  it('counts a change that is told of once, and not again when the list is looked at after it', () => {
    const { store, mode } = setup();
    const start = store.generation;
    mode.isPrivate = true;
    store.modeChanged();
    expect(store.generation).toBe(start + 1);
    store.view();
    store.list();
    expect(store.generation).toBe(start + 1);
    // What is not told of is seen as before, against what was seen last.
    mode.isPrivate = false;
    expect(store.generation).toBe(start + 2);
  });

  it('counts a change of the mode that any look saw, and not only the look at the generation: a look that comes between a change and its undoing is the one that sees it', async () => {
    const looks: Array<[string, (store: WorkflowStore) => unknown]> = [
      ['view', (store) => store.view()],
      ['list', (store) => store.list()],
      ['get', (store) => store.get(idOf(1))],
      ['a change of the list', (store) => store.delete(idOf(9))],
    ];
    for (const [what, look] of looks) {
      const { store, mode } = setup();
      const start = store.generation;
      mode.isPrivate = true;
      await look(store);
      mode.isPrivate = false;
      expect(store.generation, what).toBe(start + 2);
    }
  });
});

describe('WorkflowStore: saying that the list changed', () => {
  it('says so once for each workflow that was kept or deleted, when the file already holds it', async () => {
    const { store, changes } = setup();
    await store.save(workflowOf(1));
    await store.save(workflowOf(2));
    expect(changes).toEqual([['Workflow 1'], ['Workflow 1', 'Workflow 2']]);
    await store.delete(idOf(1));
    expect(changes.at(-1)).toEqual(['Workflow 2']);
    await store.clear();
    expect(changes.at(-1)).toEqual([]);
    expect(changes).toHaveLength(4);
  });

  it('says nothing for a change that was refused or that failed, since nothing changed', async () => {
    const { store, file, mode, changes } = setup();
    await store.save(workflowOf(1));
    changes.length = 0;
    expect(await store.save(workflowOf(1))).toMatchObject({ outcome: 'unchanged' });
    expect(await store.save({ nothing: true } as unknown as Workflow)).toMatchObject({
      outcome: 'invalid',
    });
    expect(await store.delete(idOf(9))).toMatchObject({ outcome: 'missing' });
    file.script = ['io'];
    expect(await store.save(workflowOf(2))).toMatchObject({ outcome: 'failed' });
    mode.isPrivate = true;
    expect(await store.save(workflowOf(3))).toMatchObject({ outcome: 'private' });
    expect(await store.delete(idOf(1))).toMatchObject({ outcome: 'private' });
    expect(await store.clear()).toMatchObject({ outcome: 'private' });
    expect(changes).toEqual([]);
  });

  it('says nothing for a workflow that is not saved because the list is full', async () => {
    const { store, file, changes } = setup();
    file.stored = Array.from({ length: 100 }, (_unused, at) => recordOf(at + 1));
    expect(await store.save(workflowOf(500))).toEqual({ outcome: 'full' });
    expect(changes).toEqual([]);
  });

  it('says so when the file may or may not have been replaced, with what the file holds', async () => {
    const { store, file, changes } = setup();
    file.script = ['unknown-outcome'];
    expect(await store.save(workflowOf(1))).toEqual({ outcome: 'unknown' });
    expect(changes).toEqual([['Workflow 1']]);
  });

  it('says so when a file that could not be opened is started again', async () => {
    const { store, file, changes } = setup();
    file.load_ = { state: 'damaged', reason: 'schema' };
    store.view();
    expect(await store.startFresh()).toEqual({ outcome: 'started' });
    expect(changes).toEqual([[]]);
  });

  it('does not let a notice that throws take the answer with it, or keep the changes after it from being made', async () => {
    const { store } = setup({
      changed: () => {
        throw new Error('the window is gone');
      },
    });
    expect(await store.save(workflowOf(1))).toMatchObject({ outcome: 'saved' });
    expect(await store.save(workflowOf(2))).toMatchObject({ outcome: 'saved' });
    expect(await store.delete(idOf(1))).toEqual({ outcome: 'deleted' });
    expect(store.list()).toHaveLength(1);
  });

  it('tells the page after the list holds the change, and not before', async () => {
    const seen: number[] = [];
    const world = setup();
    const store = new WorkflowStore({
      file: world.file,
      sha256,
      newId: () => idOf(1),
      now: () => 1,
      enabled: () => true,
      isPrivate: () => false,
      changed: () => {
        seen.push(world.file.stored?.length ?? -1);
      },
    });
    await store.save(workflowOf(1));
    expect(seen).toEqual([1]);
  });
});

describe('WorkflowStore: a run of changes that go wrong now and then, against a list kept by hand', () => {
  propertyAsync(
    'keeps the store and the file the same as a plain map through any run of saves, deletes, deletes of all and private sessions, with failures: nothing is lost, revived or kept twice',
    async (random) => {
      const { store, file, mode } = setup();
      const pool = Array.from({ length: 14 }, (_unused, at) => workflowOf(at + 1));
      const model = new Map<string, string>();
      const everIssued = new Set<string>();
      const steps: string[] = [];
      try {
        for (let step = 0; step < 70; step += 1) {
          mode.isPrivate = random.chance(0.12);
          file.fail = random.chance(0.18)
            ? random.chance(0.5)
              ? 'io'
              : 'unknown-outcome'
            : 'none';
          const roll = random.next();
          if (roll < 0.55) {
            const workflow = random.pick(pool);
            const digest = workflowDigest(workflow, sha256);
            steps.push(`save ${workflow.name} fail=${file.fail} private=${mode.isPrivate}`);
            const answer = await store.save(workflow);
            const held = [...model].find(([, kept]) => kept === digest);
            if (mode.isPrivate) {
              expect(answer).toEqual({ outcome: 'private' });
            } else if (held !== undefined) {
              expect(answer).toEqual({ outcome: 'unchanged', id: held[0], digest });
            } else if (file.fail === 'io') {
              expect(answer).toEqual({ outcome: 'failed' });
            } else if (answer.outcome === 'saved' || answer.outcome === 'unknown') {
              const ids = (file.stored ?? []).map((one) => one.id).filter((id) => !model.has(id));
              expect(ids).toHaveLength(1);
              const id = ids[0] ?? '';
              expect(everIssued.has(id)).toBe(false);
              everIssued.add(id);
              model.set(id, digest);
              expect(answer.outcome).toBe(file.fail === 'none' ? 'saved' : 'unknown');
              if (answer.outcome === 'saved')
                expect(answer).toEqual({ outcome: 'saved', id, digest });
            } else {
              throw new Error(`unexpected answer ${JSON.stringify(answer)}`);
            }
          } else if (roll < 0.85) {
            const ids = [...model.keys()];
            const target = ids.length > 0 && random.chance(0.8) ? random.pick(ids) : idOf(900);
            steps.push(`delete ${target} fail=${file.fail} private=${mode.isPrivate}`);
            const answer = await store.delete(target);
            if (mode.isPrivate) expect(answer).toEqual({ outcome: 'private' });
            else if (!model.has(target)) expect(answer).toEqual({ outcome: 'missing' });
            else if (file.fail === 'io') expect(answer).toEqual({ outcome: 'failed' });
            else {
              model.delete(target);
              expect(answer.outcome).toBe(file.fail === 'none' ? 'deleted' : 'unknown');
            }
          } else {
            steps.push(`clear fail=${file.fail} private=${mode.isPrivate}`);
            const answer = await store.clear();
            if (mode.isPrivate) expect(answer).toEqual({ outcome: 'private' });
            else if (model.size === 0) expect(answer).toEqual({ outcome: 'cleared' });
            else if (file.fail === 'io') expect(answer).toEqual({ outcome: 'failed' });
            else {
              model.clear();
              expect(answer.outcome).toBe(file.fail === 'none' ? 'cleared' : 'unknown');
            }
          }
          file.fail = 'none';
          mode.isPrivate = false;
          expect(store.list().map((one) => [one.id, one.digest])).toEqual([...model]);
          expect((file.stored ?? []).map((one) => [one.id, one.digest])).toEqual([...model]);
          expect(new Set(idsOf(store)).size).toBe(model.size);
        }
      } catch (error) {
        throw new Error(`after: ${steps.slice(-6).join(' | ')}`, { cause: error });
      }
    },
    { runs: 40 },
  );

  propertyAsync(
    'never gives an id that a workflow has or had in the run, whatever ids the source of ids gives: it tries three times, and then says failed',
    async (random) => {
      const candidates: string[] = [];
      const { store, file } = setup({
        newId: () => {
          const id = idOf(random.int(1, 9));
          candidates.push(id);
          return id;
        },
      });
      const had = new Set<string>();
      const kept = new Set<string>();
      for (let step = 0; step < 40; step += 1) {
        candidates.length = 0;
        if (random.chance(0.7)) {
          const answer = await store.save(workflowOf(100 + step));
          const taken = (id: string): boolean => had.has(id) || kept.has(id);
          if (answer.outcome === 'saved') {
            expect(taken(answer.id)).toBe(false);
            expect(candidates.find((id) => !taken(id))).toBe(answer.id);
            had.add(answer.id);
            kept.add(answer.id);
          } else if (answer.outcome === 'failed') {
            expect(candidates).toHaveLength(3);
            expect(candidates.every(taken)).toBe(true);
          } else {
            expect(answer.outcome).toBe('full');
          }
        } else {
          const target = [...kept][random.int(0, Math.max(0, kept.size - 1))];
          if (target === undefined) continue;
          expect(await store.delete(target)).toEqual({ outcome: 'deleted' });
          kept.delete(target);
        }
        expect(file.stored?.map((one) => one.id).sort() ?? []).toEqual([...kept].sort());
      }
    },
    { runs: 40 },
  );
});

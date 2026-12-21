import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalJson, parseWorkflow, workflowDigest } from '@shared/hive/workflow';
import { createDiskWorkflowFiles } from '@main/workflows/diskFiles';
import { storedFileText, WorkflowFile } from '@main/workflows/file';
import { WorkflowWriteError, type StoredWorkflow, type WorkflowFiles } from '@main/workflows/ports';
import type { WorkflowStore } from '@main/workflows/store';
import { propertyAsync } from '../../support/property';
import { DIR, FakeFs, temp } from './fakeFs';
import {
  errno,
  FakeWorkflowFiles,
  flush,
  gate,
  idOf,
  NOW,
  PageStore,
  rawWorkflow,
  recordOf,
  sha256,
  workflowOf,
} from './support';

/** The real file and the real store over some files: what `app.ts` puts together, with the ids that it makes. */
function open(files: WorkflowFiles) {
  const mode = { enabled: true, isPrivate: false };
  const clock = { at: NOW };
  const pauses: number[] = [];
  const changes: string[][] = [];
  const file = new WorkflowFile({
    files,
    sha256,
    pause: (ms) => {
      pauses.push(ms);
    },
  });
  const store: PageStore = new PageStore({
    file,
    sha256,
    newId: () => randomBytes(12).toString('base64url'),
    now: () => clock.at,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    changed: () => {
      changes.push(store.list().map((one) => one.name));
    },
  });
  return { store, file, mode, clock, pauses, changes };
}

const namesOf = (store: WorkflowStore): string[] => store.list().map((one) => one.name);

describe('the store of workflows, over the real file and a fake folder', () => {
  it('keeps what is saved through a restart: the same ids, digests, dates, sources and frozen workflows, and what was deleted or cleared stays so', async () => {
    const files = new FakeWorkflowFiles();
    const first = open(files);
    const a = await first.store.save(workflowOf(1));
    const b = await first.store.save(workflowOf(2, (draft) => (draft['source'] = 'imported')));
    const c = await first.store.save(workflowOf(3, (draft) => (draft['source'] = 'saved-task')));
    if (a.outcome !== 'saved' || b.outcome !== 'saved' || c.outcome !== 'saved') {
      throw new Error('not saved');
    }
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);

    const second = open(files);
    expect(second.store.list()).toEqual(first.store.list());
    expect(second.store.list().map((one) => one.source)).toEqual([
      'written',
      'imported',
      'saved-task',
    ]);
    for (const saved of [a, b, c]) {
      const record = second.store.get(saved.id);
      expect(record).toEqual(first.store.get(saved.id));
      expect(record?.digest).toBe(saved.digest);
      expect(Object.isFrozen(record?.workflow)).toBe(true);
    }
    expect(second.store.get(b.id)?.workflow).toEqual(
      workflowOf(2, (draft) => (draft['source'] = 'imported')),
    );

    expect(await second.store.delete(b.id)).toEqual({ outcome: 'deleted' });
    const third = open(files);
    expect(namesOf(third.store)).toEqual(['Workflow 1', 'Workflow 3']);
    expect(third.store.get(b.id)).toBeNull();

    expect(await third.store.clear()).toEqual({ outcome: 'cleared' });
    expect(files.text()).toBe('{"records":[],"version":1}');
    expect(open(files).store.view()).toMatchObject({ state: 'ready', workflows: [], dropped: 0 });
  });

  it('writes a file that the strict reader of the format reads again: canonical JSON, the four fields of a record, a workflow that parses, and no digest', async () => {
    const files = new FakeWorkflowFiles();
    const { store } = open(files);
    await store.save(workflowOf(1));
    await store.save(workflowOf(2));
    const text = files.text() ?? '';
    const data = JSON.parse(text) as { version: number; records: Array<Record<string, unknown>> };
    expect(canonicalJson(data)).toBe(text);
    expect(data.version).toBe(1);
    expect(Object.keys(data)).toEqual(['records', 'version']);
    expect(data.records).toHaveLength(2);
    for (const record of data.records) {
      expect(Object.keys(record)).toEqual(['createdAt', 'id', 'updatedAt', 'workflow']);
      expect(parseWorkflow(record['workflow']).ok).toBe(true);
    }
    expect(text).not.toContain('digest');
    expect(text).toBe(
      storedFileText(store.list().map((one) => store.get(one.id) as StoredWorkflow)),
    );
  });

  it('computes the digest of what is in the file, so that a workflow that was changed in the file has the digest of what it is now', async () => {
    const files = new FakeWorkflowFiles();
    const first = open(files);
    const saved = await first.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('not saved');
    const data = JSON.parse(files.text() ?? '') as {
      records: Array<{ workflow: { steps: Array<{ args: Record<string, unknown> }> } }>;
    };
    (data.records[0]?.workflow.steps[0] as { args: Record<string, unknown> }).args['name'] =
      'another-app';
    files.seed('workflows.json', JSON.stringify(data));
    const second = open(files);
    const changed = second.store.get(saved.id);
    expect(changed?.digest).not.toBe(saved.digest);
    expect(changed?.digest).toBe(workflowDigest(changed?.workflow ?? workflowOf(9), sha256));
    expect(changed?.workflow.steps[0]?.args).toEqual({ name: 'another-app' });
  });

  it('keeps a file that is damaged byte for byte through every change that is refused, and begins again, with the old file put aside, when the user says so', async () => {
    const files = new FakeWorkflowFiles();
    files.seed('workflows.json', '{"version":1,"records":[ nobody can read this');
    const before = files.text();
    const { store, changes } = open(files);
    expect(store.view()).toMatchObject({ state: 'damaged', workflows: [] });
    expect(await store.save(workflowOf(1))).toEqual({ outcome: 'unreadable' });
    expect(await store.delete(idOf(1))).toEqual({ outcome: 'unreadable' });
    expect(await store.clear()).toEqual({ outcome: 'unreadable' });
    expect(files.text()).toBe(before);
    expect(files.writes()).toEqual([]);
    expect(files.aside).toEqual([]);
    expect(changes).toEqual([]);

    expect(await store.startFresh()).toEqual({ outcome: 'started' });
    expect(files.aside).toHaveLength(1);
    expect(Buffer.from(files.aside[0]?.bytes ?? []).toString('utf8')).toBe(before);
    expect(store.view()).toMatchObject({ state: 'ready', workflows: [] });
    expect(await store.save(workflowOf(1))).toMatchObject({ outcome: 'saved' });
    expect(open(files).store.list()).toHaveLength(1);
  });

  it('keeps a file of another version as it is: it is damaged, and is not written over', async () => {
    const files = new FakeWorkflowFiles();
    files.seed('workflows.json', JSON.stringify({ version: 2, records: [] }));
    const { store } = open(files);
    expect(store.view().state).toBe('damaged');
    expect(await store.save(workflowOf(1))).toEqual({ outcome: 'unreadable' });
    expect(files.text()).toBe('{"version":2,"records":[]}');
  });

  it('does not write over a file that is locked at the start, for as long as it is locked, and goes on from what is in it once it can be read, losing none of it', async () => {
    const files = new FakeWorkflowFiles();
    const { store: seeder } = open(files);
    await seeder.save(workflowOf(1));
    await seeder.save(workflowOf(2));
    const before = files.text();
    files.log.length = 0;

    files.readFails = errno('EBUSY');
    const { store, pauses, changes } = open(files);
    expect(store.view().state).toBe('locked');
    expect(files.reads()).toBe(5);
    expect(pauses).toEqual([50, 100, 150, 200]);
    for (let at = 0; at < 3; at += 1) {
      expect(await store.save(workflowOf(5))).toEqual({ outcome: 'unreadable' });
    }
    expect(await store.delete(idOf(1))).toEqual({ outcome: 'unreadable' });
    expect(await store.clear()).toEqual({ outcome: 'unreadable' });
    expect(files.writes()).toEqual([]);
    expect(files.text()).toBe(before);
    expect(changes).toEqual([]);
    // After the five tries of the first look, a look makes one, and does not wait.
    expect(pauses).toEqual([50, 100, 150, 200]);

    files.readFails = null;
    expect(namesOf(store)).toEqual(['Workflow 1', 'Workflow 2']);
    expect(await store.save(workflowOf(5))).toMatchObject({ outcome: 'saved' });
    expect(namesOf(open(files).store)).toEqual(['Workflow 1', 'Workflow 2', 'Workflow 5']);
  });

  it('says that a file that cannot be read for another reason is unavailable, does not write over it, and reads it again at the next look', async () => {
    const files = new FakeWorkflowFiles();
    files.seed('workflows.json', storedFileText([recordOf(1)]));
    files.readFails = errno('EIO');
    const { store, pauses } = open(files);
    expect(store.view().state).toBe('unavailable');
    expect(await store.save(workflowOf(2))).toEqual({ outcome: 'unreadable' });
    expect(pauses).toEqual([]);
    files.readFails = null;
    expect(namesOf(store)).toEqual(['Workflow 1']);
  });

  it('counts the records that were left out when it read the file, writes nothing over them, and holds only what is kept once the file is repaired, with a copy of the file as it was', async () => {
    const files = new FakeWorkflowFiles();
    const entry = (n: number): Record<string, unknown> => ({
      id: idOf(n),
      createdAt: NOW,
      updatedAt: NOW,
      workflow: rawWorkflow(n),
    });
    const original = canonicalJson({
      version: 1,
      records: [entry(1), { ...entry(2), workflow: { not: 'a workflow' } }, entry(1), entry(3)],
    });
    files.seed('workflows.json', original);
    const { store } = open(files);
    expect(store.view()).toMatchObject({ state: 'ready', dropped: 2 });
    expect(namesOf(store)).toEqual(['Workflow 1', 'Workflow 3']);
    expect(await store.save(workflowOf(4))).toEqual({ outcome: 'needs-repair' });
    expect(await store.delete(idOf(1))).toEqual({ outcome: 'needs-repair' });
    expect(files.text()).toBe(original);
    expect(files.writes()).toEqual([]);
    expect(await store.repair()).toEqual({ outcome: 'repaired' });
    expect(files.copies).toHaveLength(1);
    expect(Buffer.from(files.copies[0]?.bytes ?? []).toString('utf8')).toBe(original);
    expect(store.view().dropped).toBe(0);
    const data = JSON.parse(files.text() ?? '') as { records: unknown[] };
    expect(data.records).toHaveLength(2);
    expect(await store.save(workflowOf(4))).toMatchObject({ outcome: 'saved' });
    expect(open(files).store.view()).toMatchObject({ dropped: 0 });
  });

  it('refuses a time that the file would not read back, and writes nothing: the answer is failed, and the list is as it was', async () => {
    const files = new FakeWorkflowFiles();
    const { store, clock } = open(files);
    await store.save(workflowOf(1));
    const before = files.text();
    for (const bad of [-1, Number.NaN, 1.5, Number.POSITIVE_INFINITY]) {
      clock.at = bad;
      expect(await store.save(workflowOf(2)), String(bad)).toEqual({ outcome: 'failed' });
    }
    expect(files.text()).toBe(before);
    expect(namesOf(store)).toEqual(['Workflow 1']);
  });

  it('keeps 100 workflows and says that it is full at the 101st, with a file that reads back', async () => {
    const files = new FakeWorkflowFiles();
    const { store } = open(files);
    for (let n = 1; n <= 100; n += 1) {
      expect(await store.save(workflowOf(n)), String(n)).toMatchObject({ outcome: 'saved' });
    }
    expect(await store.save(workflowOf(101))).toEqual({ outcome: 'full' });
    expect(open(files).store.list()).toHaveLength(100);
  }, 60_000);

  it('does not put a write in place that a private session that began while it waited refused, and leaves the file as it was', async () => {
    const files = new FakeWorkflowFiles();
    const { store, mode, changes } = open(files);
    await store.save(workflowOf(1));
    const before = files.text();
    const hold = gate();
    files.plan('workflows.json', { wait: hold.promise });
    const saving = store.save(workflowOf(2));
    await flush();
    expect(files.active).toBe(1);
    mode.isPrivate = true;
    hold.open();
    expect(await saving).toEqual({ outcome: 'private' });
    expect(files.text()).toBe(before);
    expect(namesOf(store)).toEqual(['Workflow 1']);
    expect(changes).toEqual([['Workflow 1']]);
  });

  it('says that it is not known, and shows what the file holds, when the write failed after the file was put in place', async () => {
    const files = new FakeWorkflowFiles();
    const { store, changes } = open(files);
    files.plan('workflows.json', {
      replaceThenFail: new WorkflowWriteError('unknown-outcome', 'maybe'),
    });
    expect(await store.save(workflowOf(1))).toEqual({ outcome: 'unknown' });
    expect(changes).toEqual([['Workflow 1']]);
    expect(namesOf(store)).toEqual(['Workflow 1']);
    expect(await store.save(workflowOf(2))).toMatchObject({ outcome: 'saved' });
    expect(namesOf(open(files).store)).toEqual(['Workflow 1', 'Workflow 2']);
  });

  it('says that it failed, and keeps the list as it was, when the file cannot be written, and the next change goes through', async () => {
    const files = new FakeWorkflowFiles();
    const { store, changes } = open(files);
    await store.save(workflowOf(1));
    changes.length = 0;
    files.plan('workflows.json', { fail: errno('ENOSPC') });
    expect(await store.save(workflowOf(2))).toEqual({ outcome: 'failed' });
    expect(namesOf(store)).toEqual(['Workflow 1']);
    expect(namesOf(open(files).store)).toEqual(['Workflow 1']);
    expect(changes).toEqual([]);
    expect(await store.save(workflowOf(2))).toMatchObject({ outcome: 'saved' });
  });

  it('keeps both of two saves that are asked at once, one after the other, none lost, with one write at a time', async () => {
    const files = new FakeWorkflowFiles();
    const { store } = open(files);
    const hold = gate();
    files.plan('workflows.json', { wait: hold.promise });
    const first = store.save(workflowOf(1));
    const second = store.save(workflowOf(2));
    await flush();
    expect(files.writes()).toEqual(['write workflows.json']);
    hold.open();
    expect((await first).outcome).toBe('saved');
    expect((await second).outcome).toBe('saved');
    expect(files.maxActive).toBe(1);
    expect(namesOf(open(files).store)).toEqual(['Workflow 1', 'Workflow 2']);
  });

  it('makes none of what was asked before a clear and not made yet, and the clear empties the file', async () => {
    const files = new FakeWorkflowFiles();
    const { store, changes } = open(files);
    await store.save(workflowOf(1));
    changes.length = 0;
    const hold = gate();
    files.plan('workflows.json', { wait: hold.promise });
    const under = store.save(workflowOf(2));
    await flush();
    expect(files.active).toBe(1);
    const waiting = store.save(workflowOf(3));
    const clearing = store.clear();
    hold.open();
    expect(await under).toEqual({ outcome: 'failed' });
    expect(await waiting).toEqual({ outcome: 'failed' });
    expect(await clearing).toEqual({ outcome: 'cleared' });
    expect(files.text()).toBe('{"records":[],"version":1}');
    expect(store.list()).toEqual([]);
    expect(changes).toEqual([[]]);
  });

  propertyAsync(
    'lists after a restart what the live store lists, whatever was changed and whatever failed: the file always holds what the last answered change left',
    async (random) => {
      const files = new FakeWorkflowFiles();
      const live = open(files);
      const pool = Array.from({ length: 10 }, (_unused, at) => workflowOf(at + 1));
      const steps: string[] = [];
      try {
        for (let step = 0; step < 40; step += 1) {
          if (random.chance(0.2)) {
            files.plan(
              'workflows.json',
              random.chance(0.5)
                ? { fail: new WorkflowWriteError('io', 'disk full') }
                : { replaceThenFail: new WorkflowWriteError('unknown-outcome', 'maybe') },
            );
          }
          const roll = random.next();
          if (roll < 0.6) {
            steps.push('save');
            await live.store.save(random.pick(pool));
          } else if (roll < 0.85) {
            const ids = live.store.list().map((one) => one.id);
            steps.push('delete');
            await live.store.delete(ids.length > 0 ? random.pick(ids) : 'nothing-is-kept');
          } else {
            steps.push('clear');
            await live.store.clear();
          }
          expect(open(files).store.list()).toEqual(live.store.list());
        }
      } catch (error) {
        throw new Error(`after: ${steps.slice(-6).join(' | ')}`, { cause: error });
      }
    },
    { runs: 25 },
  );
});

// c-cor 042713 F2: a look at the memory that came while a write waited for the rename ran the cleanup of what a write that was cut off left behind, and the cleanup deleted the
// temporary file of the write that was under way, which then failed with ENOENT though what it had staged was valid.
describe('a look at the list while a write waits, over the real adapter and a fake file system', () => {
  it('does not delete the temporary file of the write that waits, though an older leftover cannot be removed and the look tries again: the write goes through', async () => {
    const fs = new FakeFs();
    fs.seed(
      temp('workflows.json', 90),
      'a copy of the workflows that a write that was cut off left',
    );
    fs.fail('unlinkSync', errno('EBUSY'), { on: temp('workflows.json', 90) });
    let draws = 0;
    const files = createDiskWorkflowFiles(DIR, {
      fs,
      sleep: () => Promise.resolve(),
      random: (bytes) => {
        draws += 1;
        return new Uint8Array(bytes).fill(draws);
      },
      now: () => NOW,
      platform: 'linux',
    });
    const { store } = open(files);
    // The first look: nothing is kept, and the leftover is held by a program, so it stays and is tried again at later looks.
    expect(store.view().state).toBe('ready');
    expect(fs.names()).toEqual([temp('workflows.json', 90)]);

    const rename = fs.hold('rename');
    const saving = store.save(workflowOf(1));
    await rename.reached;
    expect(fs.names()).toContain(temp('workflows.json', 1));
    const unlinksBefore = fs.log.filter((line) => line.startsWith('unlinkSync')).length;

    store.view();
    store.list();
    expect(fs.log.filter((line) => line.startsWith('unlinkSync')).length).toBeGreaterThan(
      unlinksBefore,
    );
    expect(fs.names()).toContain(temp('workflows.json', 1));

    rename.release();
    expect(await saving).toMatchObject({ outcome: 'saved' });
    expect(fs.names()).toEqual([temp('workflows.json', 90), 'workflows.json'].sort());
    expect(namesOf(open(files).store)).toEqual(['Workflow 1']);
  });
});

describe('the store of workflows, over a real folder', () => {
  let scratch: string;

  beforeEach(() => {
    const root = join(process.cwd(), 'test-results');
    mkdirSync(root, { recursive: true });
    scratch = mkdtempSync(join(root, 'workflows-store-'));
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  it('keeps workflows through a restart, writes one file and no leftover, and starts fresh from a damaged file by putting it aside', async () => {
    const dir = join(scratch, 'user-data', 'workflows');
    const first = open(createDiskWorkflowFiles(dir));
    expect(first.store.view()).toMatchObject({ state: 'ready', workflows: [] });
    const a = await first.store.save(workflowOf(1));
    await first.store.save(workflowOf(2));
    await first.store.save(workflowOf(3));
    expect(readdirSync(dir)).toEqual(['workflows.json']);

    const second = open(createDiskWorkflowFiles(dir));
    expect(second.store.list()).toEqual(first.store.list());
    expect(second.store.get(a.outcome === 'saved' ? a.id : '')?.workflow).toEqual(workflowOf(1));
    expect(await second.store.delete(a.outcome === 'saved' ? a.id : '')).toEqual({
      outcome: 'deleted',
    });
    expect(namesOf(open(createDiskWorkflowFiles(dir)).store)).toEqual(['Workflow 2', 'Workflow 3']);

    writeFileSync(join(dir, 'workflows.json'), 'damaged by something else');
    const damaged = open(createDiskWorkflowFiles(dir));
    expect(damaged.store.view().state).toBe('damaged');
    expect(await damaged.store.save(workflowOf(9))).toEqual({ outcome: 'unreadable' });
    expect(readFileSync(join(dir, 'workflows.json'), 'utf8')).toBe('damaged by something else');
    expect(await damaged.store.startFresh()).toEqual({ outcome: 'started' });
    expect(readdirSync(dir)).toHaveLength(1);
    expect(await damaged.store.save(workflowOf(9))).toMatchObject({ outcome: 'saved' });
    const names = readdirSync(dir).sort();
    expect(names).toHaveLength(2);
    expect(names.some((name) => /^workflows\.json\..+\.old$/.test(name))).toBe(true);
    expect(readFileSync(join(dir, names.find((name) => /\.old$/.test(name)) ?? ''), 'utf8')).toBe(
      'damaged by something else',
    );
    expect(namesOf(open(createDiskWorkflowFiles(dir)).store)).toEqual(['Workflow 9']);
  });

  it('removes what a write that was cut off left behind when it is opened, and not what is not its own', async () => {
    const dir = join(scratch, 'workflows');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'workflows.json.0123456789ab.tmp'), 'left behind');
    writeFileSync(join(dir, 'notes.tmp'), 'not of the workflows');
    const { store } = open(createDiskWorkflowFiles(dir));
    expect(store.view().state).toBe('ready');
    expect(readdirSync(dir)).toEqual(['notes.tmp']);
    expect(await store.save(workflowOf(1))).toMatchObject({ outcome: 'saved' });
    expect(readdirSync(dir).sort()).toEqual(['notes.tmp', 'workflows.json']);
  });
});

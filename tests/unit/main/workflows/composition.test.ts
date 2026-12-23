import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalJson, parseWorkflow, workflowDigest } from '@shared/hive/workflow';
import { createDiskWorkflowFiles } from '@main/workflows/diskFiles';
import { storedFileText } from '@main/workflows/file';
import { WorkflowWriteError, type StoredWorkflow } from '@main/workflows/ports';
import type { WorkflowStore } from '@main/workflows/store';
import { propertyAsync } from '../../support/property';
import { DIR, FakeFs, temp } from './fakeFs';
import {
  adapterOver,
  asideOf,
  copyOf,
  leftOutFile,
  openStore as open,
  rawRecord,
} from './storeWorld';
import {
  asText,
  errno,
  FakeWorkflowFiles,
  flush,
  gate,
  idOf,
  NOW,
  rawWorkflow,
  recordOf,
  sha256,
  workflowOf,
  type PageStore,
} from './support';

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

  it('repairs a file that has records that cannot be read, and keeps a copy of it, as it was, beside it: a second repair has nothing to do and keeps no second copy', async () => {
    const dir = join(scratch, 'workflows');
    mkdirSync(dir, { recursive: true });
    const original = canonicalJson({
      version: 1,
      records: [rawRecord(1), { ...rawRecord(2), id: 'bad id' }, rawRecord(3)],
    });
    writeFileSync(join(dir, 'workflows.json'), original);
    const { store } = open(createDiskWorkflowFiles(dir));
    expect(store.view()).toMatchObject({ state: 'ready', dropped: 1 });
    expect(await store.save(workflowOf(4))).toEqual({ outcome: 'needs-repair' });
    expect(readFileSync(join(dir, 'workflows.json'), 'utf8')).toBe(original);
    expect(await store.repair()).toEqual({ outcome: 'repaired' });
    const copies = readdirSync(dir).filter((name) => /^workflows\.json\..+\.bak$/.test(name));
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatch(/^workflows\.json\.20\d\d-\d\d-\d\dT\d\d-\d\d-\d\dZ-1\.bak$/);
    expect(readFileSync(join(dir, copies[0] ?? ''), 'utf8')).toBe(original);
    expect(namesOf(open(createDiskWorkflowFiles(dir)).store)).toEqual(['Workflow 1', 'Workflow 3']);
    expect(await store.repair()).toEqual({ outcome: 'not-needed' });
    expect(readdirSync(dir).sort()).toEqual([...copies, 'workflows.json'].sort());
  });

  it('puts a damaged file aside only while it is the file that was seen: another file is left where it is, and the one that was seen is put aside under a name that no file has', async () => {
    const dir = join(scratch, 'workflows');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'workflows.json'), 'damaged by something');
    const { store } = open(createDiskWorkflowFiles(dir));
    const revision = store.view().revision;
    writeFileSync(join(dir, 'workflows.json'), 'damaged by something else');
    expect(await store.startFresh(revision)).toEqual({ outcome: 'changed' });
    expect(readdirSync(dir)).toEqual(['workflows.json']);
    expect(readFileSync(join(dir, 'workflows.json'), 'utf8')).toBe('damaged by something else');
    const seen = store.view();
    expect(seen).toMatchObject({ state: 'damaged', revision: revision + 1 });
    expect(await store.startFresh(seen.revision)).toEqual({ outcome: 'started' });
    const aside = readdirSync(dir);
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(dir, aside[0] ?? ''), 'utf8')).toBe('damaged by something else');
  });
});

describe('the store of workflows over the real file and a fake folder: a file that has records that cannot be read', () => {
  propertyAsync(
    'is kept byte for byte through every save and delete, and is repaired to a copy of what it was and the records that can be read, and no other, whatever the records that it cannot read are',
    async (random) => {
      const left = leftOutFile(random, { pastTheLimit: random.chance(0.1) });
      const files = new FakeWorkflowFiles();
      files.seed('workflows.json', left.text);
      const { store, changes } = open(files);
      expect(store.view()).toMatchObject({ state: 'ready', dropped: left.dropped });
      expect(store.list().map((one) => one.id)).toEqual(left.kept.map(idOf));
      const asks: Array<() => Promise<{ outcome: string }>> = [
        () => store.save(workflowOf(500)),
        () => store.save(workflowOf(left.kept[0] ?? 500)),
        () => store.delete(idOf(left.kept[0] ?? 500)),
        () => store.delete(idOf(900)),
      ];
      for (const ask of asks) {
        expect(await ask()).toEqual({ outcome: 'needs-repair' });
        expect(files.text()).toBe(left.text);
      }
      expect(files.writes()).toEqual([]);
      expect(files.copies).toEqual([]);
      expect(changes).toEqual([]);

      expect(await store.repair()).toEqual({ outcome: 'repaired' });
      expect(files.copies).toHaveLength(1);
      expect(asText(files.copies[0]?.bytes ?? null)).toBe(left.text);
      const written = JSON.parse(files.text() ?? '') as { version: number; records: unknown[] };
      expect(written.version).toBe(1);
      expect(written.records).toEqual(left.keptRaw);
      expect(store.view()).toMatchObject({ dropped: 0 });
      expect(await store.repair()).toEqual({ outcome: 'not-needed' });
      expect(files.copies).toHaveLength(1);
      expect(open(files).store.view()).toMatchObject({ dropped: 0 });
      expect((await store.save(workflowOf(500))).outcome).toBe(
        left.kept.length >= 100 ? 'full' : 'saved',
      );
    },
    { runs: 40 },
  );

  propertyAsync(
    'is cleared to a copy of what it was and the empty list, and is not cleared at all when the copy cannot be kept: the records that could not be read are not lost',
    async (random) => {
      const left = leftOutFile(random);
      const files = new FakeWorkflowFiles();
      files.seed('workflows.json', left.text);
      const { store } = open(files);
      files.copyAsideError = errno('ENOSPC');
      expect(await store.clear()).toEqual({ outcome: 'failed' });
      expect(files.text()).toBe(left.text);
      expect(files.copies).toEqual([]);
      expect(store.view()).toMatchObject({ dropped: left.dropped });
      files.copyAsideError = null;
      expect(await store.clear()).toEqual({ outcome: 'cleared' });
      expect(asText(files.copies[0]?.bytes ?? null)).toBe(left.text);
      expect(files.text()).toBe('{"records":[],"version":1}');
      expect(open(files).store.view()).toMatchObject({ state: 'ready', dropped: 0, workflows: [] });
    },
    { runs: 40 },
  );
});

describe('the store of workflows over the real adapter and a fake file system: the copies and the files put aside are never written over', () => {
  /** A store over a folder that holds this file, as the page sees it: its first view is taken. */
  function opened(fs: FakeFs, text: string) {
    fs.seed('workflows.json', text);
    const world = open(adapterOver(fs));
    world.store.view();
    return world;
  }

  const left = {
    first: canonicalJson({ version: 1, records: [rawRecord(1), 7, rawRecord(2)] }),
    second: canonicalJson({ version: 1, records: [rawRecord(3), { not: 'a record' }] }),
  };

  it('keeps two copies when it repairs two files in the same second, and writes over neither', async () => {
    const fs = new FakeFs();
    const one = opened(fs, left.first);
    expect(await one.store.repair()).toEqual({ outcome: 'repaired' });
    const two = opened(fs, left.second);
    expect(await two.store.repair()).toEqual({ outcome: 'repaired' });
    expect(fs.names().filter((name) => name.endsWith('.bak'))).toEqual([copyOf(1), copyOf(2)]);
    expect(fs.content(copyOf(1))).toBe(left.first);
    expect(fs.content(copyOf(2))).toBe(left.second);
    expect(fs.replacedBackups()).toEqual([]);
  });

  it('keeps a copy when it clears a file that has records that cannot be read, and none when nothing was left out', async () => {
    const fs = new FakeFs();
    const damaged = opened(fs, left.first);
    expect(await damaged.store.clear()).toEqual({ outcome: 'cleared' });
    expect(fs.content(copyOf(1))).toBe(left.first);
    expect(fs.content('workflows.json')).toBe('{"records":[],"version":1}');
    const plain = opened(fs, canonicalJson({ version: 1, records: [rawRecord(1)] }));
    expect(await plain.store.clear()).toEqual({ outcome: 'cleared' });
    expect(fs.names().filter((name) => name.endsWith('.bak'))).toEqual([copyOf(1)]);
  });

  it('writes nothing, and says failed, when the copy cannot be made, and goes on from the file as it was', async () => {
    const fs = new FakeFs();
    const { store } = opened(fs, left.first);
    fs.fail('open', errno('ENOSPC'), { on: '.bak', times: 1 });
    expect(await store.repair()).toEqual({ outcome: 'failed' });
    expect(fs.content('workflows.json')).toBe(left.first);
    expect(fs.names()).toEqual(['workflows.json']);
    expect(store.view()).toMatchObject({ dropped: 1 });
    expect(await store.repair()).toEqual({ outcome: 'repaired' });
    expect(fs.content(copyOf(1))).toBe(left.first);
  });

  it('writes nothing, and says failed, when the copy cannot be flushed: the file is as it was, and the next repair keeps a copy of its own under the next number', async () => {
    const fs = new FakeFs();
    const { store } = opened(fs, left.first);
    fs.fail('syncFolder', errno('EIO'), { times: 1 });
    expect(await store.repair()).toEqual({ outcome: 'failed' });
    expect(fs.content('workflows.json')).toBe(left.first);
    expect(await store.repair()).toEqual({ outcome: 'repaired' });
    expect(fs.content(copyOf(1))).toBe(left.first);
    expect(fs.content(copyOf(2))).toBe(left.first);
    expect(fs.replacedBackups()).toEqual([]);
  });

  it('takes the next number when a file of the name of the copy appears just before the copy is made, and leaves what appeared as it was', async () => {
    const fs = new FakeFs();
    const { store } = opened(fs, left.first);
    fs.before('open', copyOf(1), () => fs.seed(copyOf(1), 'a file that someone made just now'));
    expect(await store.repair()).toEqual({ outcome: 'repaired' });
    expect(fs.content(copyOf(1))).toBe('a file that someone made just now');
    expect(fs.content(copyOf(2))).toBe(left.first);
    expect(fs.replaced).toEqual(['workflows.json']);
  });

  it('puts a damaged file aside, the one that was seen, under a name that no file has, and keeps what was put aside before', async () => {
    const fs = new FakeFs();
    fs.seed(asideOf(1), 'put aside before');
    const { store } = opened(fs, 'damaged by something');
    expect(await store.startFresh()).toEqual({ outcome: 'started' });
    expect(fs.content(asideOf(1))).toBe('put aside before');
    expect(fs.content(asideOf(2))).toBe('damaged by something');
    expect(fs.names()).toEqual([asideOf(1), asideOf(2)]);
    expect(fs.replacedBackups()).toEqual([]);
    expect(store.view()).toMatchObject({ state: 'ready', workflows: [] });
  });

  it('does not put a damaged file aside when it is another file by the time of the click, and says changed: the file is where it was, and what the store holds of it is read again', async () => {
    const fs = new FakeFs();
    const { store } = opened(fs, 'damaged by something');
    const revision = store.revision;
    fs.seed('workflows.json', 'damaged by something else');
    expect(await store.startFresh(revision)).toEqual({ outcome: 'changed' });
    expect(fs.names()).toEqual(['workflows.json']);
    expect(fs.content('workflows.json')).toBe('damaged by something else');
    expect(fs.log.filter((line) => /^(?:openSync|unlinkSync|renameSync)/.test(line))).toEqual([]);
    expect(store.view()).toMatchObject({ state: 'damaged', revision: revision + 1 });
    expect(await store.startFresh(revision + 1)).toEqual({ outcome: 'started' });
    expect(fs.content(asideOf(1))).toBe('damaged by something else');
  });

  it('puts two damaged files aside in the same millisecond, one after the other, and keeps both', async () => {
    const fs = new FakeFs();
    const first = opened(fs, 'the first damaged file');
    expect(await first.store.startFresh()).toEqual({ outcome: 'started' });
    const second = opened(fs, 'the second damaged file');
    expect(await second.store.startFresh()).toEqual({ outcome: 'started' });
    expect(fs.content(asideOf(1))).toBe('the first damaged file');
    expect(fs.content(asideOf(2))).toBe('the second damaged file');
    expect(fs.replacedBackups()).toEqual([]);
  });

  it('keeps the damaged file where it is, and says failed, when it cannot be put aside, and the next try puts it aside', async () => {
    const fs = new FakeFs();
    const { store } = opened(fs, 'damaged by something');
    fs.fail('openSync', errno('ENOSPC'), { times: 1 });
    expect(await store.startFresh()).toEqual({ outcome: 'failed' });
    expect(fs.names()).toEqual(['workflows.json']);
    expect(store.view().state).toBe('damaged');
    expect(await store.startFresh()).toEqual({ outcome: 'started' });
    expect(fs.content(asideOf(1))).toBe('damaged by something');
  });

  // c-adv 214847 F1 [P0]: the file was compared with what had been copied and then removed by its name, and a file that was put in its place between the two was removed with no copy of it.
  describe('when a file is put in the place of the damaged one while it is put aside', () => {
    const restored = canonicalJson({ version: 1, records: [rawRecord(2)] });

    it('does not remove it when it comes right after the damaged file was moved: it stays in its place, the store holds it and not an empty list, and the next change is made from it', async () => {
      const fs = new FakeFs();
      const { store } = opened(fs, 'damaged by something');
      // After the damaged file was moved, while it is asked about: a file that someone restored takes its place.
      fs.before('readFileSync', '.old', () => fs.seed('workflows.json', restored));
      expect(await store.startFresh()).toEqual({ outcome: 'started' });
      expect(fs.content('workflows.json')).toBe(restored);
      expect(fs.content(asideOf(1))).toBe('damaged by something');
      expect(fs.log.filter((line) => line.startsWith('unlinkSync'))).toEqual([]);
      expect(namesOf(store)).toEqual(['Workflow 2']);
      expect(await store.save(workflowOf(9))).toMatchObject({ outcome: 'saved' });
      expect(namesOf(store)).toEqual(['Workflow 2', 'Workflow 9']);
    });

    it('says changed and leaves it where it is when it comes after the damaged file was looked at and before it is moved: the damaged file is not put aside, and the store holds what is there now', async () => {
      const fs = new FakeFs();
      const { store } = opened(fs, 'damaged by something');
      const revision = store.revision;
      // After the look at the file, and before it is moved.
      fs.before('renameSync', 'workflows.json', () => fs.seed('workflows.json', restored));
      expect(await store.startFresh(revision)).toEqual({ outcome: 'changed' });
      expect(fs.names()).toEqual(['workflows.json']);
      expect(fs.content('workflows.json')).toBe(restored);
      expect(store.view()).toMatchObject({ state: 'ready', revision: revision + 1 });
      expect(namesOf(store)).toEqual(['Workflow 2']);
    });

    it('keeps both when a third file takes the name while the second is given back: the second stays where it was put aside', async () => {
      const fs = new FakeFs();
      const { store } = opened(fs, 'damaged by something');
      fs.before('renameSync', 'workflows.json', () => fs.seed('workflows.json', restored));
      fs.before('linkSync', 'workflows.json', () =>
        fs.seed('workflows.json', 'a file that someone made after'),
      );
      expect(await store.startFresh()).toEqual({ outcome: 'changed' });
      expect(fs.content('workflows.json')).toBe('a file that someone made after');
      expect(fs.content(asideOf(1))).toBe(restored);
    });
  });
});

// The mode (the switch, a private session) as the application tells the store of it (`modeChanged`): a change whose write waits for the file, behind another or for a program that has the file open, is not
// put in place after a private session began and ended, or the switch went off and on, while it waited.
describe('the store of workflows over the real file and a fake folder: a write that waits while the mode goes away and comes back', () => {
  const changes: Array<
    [string, (store: PageStore, ids: string[]) => Promise<{ outcome: string }>]
  > = [
    ['a save', (store) => store.save(workflowOf(3))],
    ['a delete', (store, ids) => store.delete(ids[0] ?? '')],
    ['a clear', (store) => store.clear()],
  ];
  const modes = [
    ['a private session began and ended', 'isPrivate', true],
    ['the switch was turned off and on again', 'enabled', false],
  ] as const;

  async function withTwo(files: FakeWorkflowFiles) {
    const world = open(files);
    const ids: string[] = [];
    for (const n of [1, 2]) {
      const saved = await world.store.save(workflowOf(n));
      if (saved.outcome !== 'saved') throw new Error('not saved');
      ids.push(saved.id);
    }
    world.changes.length = 0;
    return { ...world, ids };
  }

  describe.each(changes)('%s', (_what, change) => {
    it.each(modes)(
      'is not put in place when %s while it waited for the file: it says failed, the file is as it was, and nobody is told',
      async (_when, key, during) => {
        const files = new FakeWorkflowFiles();
        const { store, mode, changes: told, ids } = await withTwo(files);
        const bytes = files.text();
        const hold = gate();
        files.plan('workflows.json', { wait: hold.promise });
        const pending = change(store, ids);
        await flush();
        expect(files.active).toBe(1);
        const usual = mode[key];
        mode[key] = during;
        store.modeChanged();
        mode[key] = usual;
        store.modeChanged();
        hold.open();
        expect(await pending).toEqual({ outcome: 'failed' });
        expect(files.text()).toBe(bytes);
        expect(namesOf(store)).toEqual(['Workflow 1', 'Workflow 2']);
        expect(told).toEqual([]);
        expect(namesOf(open(files).store)).toEqual(['Workflow 1', 'Workflow 2']);
      },
    );

    it('is put in place when nothing changed while it waited', async () => {
      const files = new FakeWorkflowFiles();
      const { store, ids } = await withTwo(files);
      const bytes = files.text();
      const hold = gate();
      files.plan('workflows.json', { wait: hold.promise });
      const pending = change(store, ids);
      await flush();
      hold.open();
      expect(['saved', 'deleted', 'cleared']).toContain((await pending).outcome);
      expect(files.text()).not.toBe(bytes);
    });
  });

  it('does not put a write in place that waited behind another that waited, and makes the change that is asked after the mode came back', async () => {
    const files = new FakeWorkflowFiles();
    const { store, mode, ids } = await withTwo(files);
    const bytes = files.text();
    const hold = gate();
    files.plan('workflows.json', { wait: hold.promise });
    const first = store.save(workflowOf(3));
    const second = store.delete(ids[0] ?? '');
    await flush();
    mode.isPrivate = true;
    store.modeChanged();
    mode.isPrivate = false;
    store.modeChanged();
    const third = store.save(workflowOf(4));
    hold.open();
    expect(await first).toEqual({ outcome: 'failed' });
    expect(await second).toEqual({ outcome: 'failed' });
    expect(await third).toMatchObject({ outcome: 'saved' });
    expect(files.text()).not.toBe(bytes);
    expect(namesOf(open(files).store)).toEqual(['Workflow 1', 'Workflow 2', 'Workflow 4']);
  });

  it('does not put the file in place when a private session began and ended while a program had the file open, and the rename was tried again: the temporary file is removed, and the file is as it was', async () => {
    const fs = new FakeFs();
    const waiting = gate();
    let waits = 0;
    const files = adapterOver(fs, {
      sleep: () => {
        waits += 1;
        return waits === 1 ? waiting.promise : Promise.resolve();
      },
    });
    const { store, mode } = open(files);
    await store.save(workflowOf(1));
    const bytes = fs.content('workflows.json');
    fs.fail('rename', errno('EBUSY'), { times: 1 });
    const pending = store.save(workflowOf(2));
    await flush();
    expect(waits).toBe(1);
    mode.isPrivate = true;
    store.modeChanged();
    mode.isPrivate = false;
    store.modeChanged();
    waiting.open();
    expect(await pending).toEqual({ outcome: 'failed' });
    expect(fs.content('workflows.json')).toBe(bytes);
    expect(fs.names()).toEqual(['workflows.json']);
    expect(await store.save(workflowOf(2))).toMatchObject({ outcome: 'saved' });
  });
});

import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalJson } from '@shared/hive/workflow';
import { WORKFLOW_HISTORY_LIMITS, type RunInput } from '@shared/hive/workflowHistory';
import { createDiskWorkflowFiles } from '@main/workflows/diskFiles';
import { WorkflowFile } from '@main/workflows/file';
import { WorkflowHistory, type RunTicket } from '@main/workflows/history';
import { HistoryFile, historyFileText } from '@main/workflows/historyFile';
import { WorkflowWriteError, type WorkflowFiles } from '@main/workflows/ports';
import { WorkflowStore } from '@main/workflows/store';
import { propertyAsync, type Random } from '../../support/property';
import { DIR, FakeFs, temp, type Op } from './fakeFs';
import { historyText, inputOf, rawRunOf } from './historySupport';
import { errno, FakeWorkflowFiles, flush, gate, NOW, sha256, workflowOf } from './support';

const NAME = 'workflow-history.json';
const LIMIT = WORKFLOW_HISTORY_LIMITS.runs;

/** The real file and the real history over some files: what `app.ts` puts together, with the ids that it makes. */
function open(files: WorkflowFiles) {
  const mode = { enabled: true, isPrivate: false };
  const pauses: number[] = [];
  const changes: string[][] = [];
  const file = new HistoryFile({
    files,
    sha256,
    pause: (ms) => {
      pauses.push(ms);
    },
  });
  const history: WorkflowHistory = new WorkflowHistory({
    file,
    newId: () => randomBytes(12).toString('base64url'),
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    changed: () => {
      changes.push(history.view().runs.map((one) => one.id));
    },
  });
  return { history, file, mode, pauses, changes };
}

type Open = ReturnType<typeof open>;

/** A run that begins and ends at once, as run n. */
async function record(world: Open, n = 1): Promise<string> {
  return (await world.history.finish(world.history.begin(), inputOf(n))).outcome;
}

function setPrivate(world: Open, on: boolean): void {
  world.mode.isPrivate = on;
  world.history.modeChanged();
}

function setEnabled(world: Open, on: boolean): void {
  world.mode.enabled = on;
  world.history.modeChanged();
}

const durationsOf = (world: Open): number[] =>
  world.history.view().runs.map((one) => one.durationMs);

function ticketOf(world: Open): RunTicket {
  const ticket = world.history.begin();
  if (ticket === null) throw new Error('There is no ticket.');
  return ticket;
}

describe('the history of runs, over the real file and a fake folder', () => {
  it('keeps what is recorded through a restart: the same ids, fields and order, and what was cleared stays so', async () => {
    const files = new FakeWorkflowFiles();
    const first = open(files);
    for (const n of [1, 2, 3]) expect(await record(first, n)).toBe('recorded');
    expect(durationsOf(first)).toEqual([1003, 1002, 1001]);

    const second = open(files);
    expect(second.history.view().runs).toEqual(first.history.view().runs);
    expect(second.history.view().runs[0]).toMatchObject(inputOf(3));
    expect(Object.isFrozen(second.history.view().runs[0])).toBe(true);
    expect(await second.history.clear()).toEqual({ outcome: 'cleared' });
    expect(files.text(NAME)).toBe('{"runs":[],"version":1}');
    expect(open(files).history.view()).toMatchObject({ state: 'ready', runs: [], dropped: 0 });
  });

  it('writes a file that the strict reader of the format reads again: canonical JSON, the version and the runs, and of each of them its seven fields and its steps of three', async () => {
    const files = new FakeWorkflowFiles();
    const world = open(files);
    await record(world, 1);
    await record(world, 2);
    const text = files.text(NAME) ?? '';
    const data = JSON.parse(text) as { version: number; runs: Array<Record<string, unknown>> };
    expect(canonicalJson(data)).toBe(text);
    expect(data.version).toBe(1);
    expect(Object.keys(data)).toEqual(['runs', 'version']);
    expect(data.runs).toHaveLength(2);
    for (const run of data.runs) {
      expect(Object.keys(run)).toEqual([
        'digest',
        'durationMs',
        'ending',
        'id',
        'startedAt',
        'steps',
        'workflowId',
      ]);
      for (const step of run['steps'] as Array<Record<string, unknown>>) {
        expect(Object.keys(step)).toEqual(['durationMs', 'result', 'stepId']);
      }
    }
    expect(text).toBe(historyFileText(world.history.view().runs));
  });

  it('keeps a file that is damaged byte for byte through every change that is refused, and begins again, with the old file put aside, when the user says so', async () => {
    const files = new FakeWorkflowFiles();
    files.seed(NAME, '{"version":1,"runs":[ nobody can read this');
    const before = files.text(NAME);
    const world = open(files);
    expect(world.history.view()).toMatchObject({ state: 'damaged', runs: [] });
    expect(await record(world, 1)).toBe('unreadable');
    expect(await world.history.clear()).toEqual({ outcome: 'unreadable' });
    expect(files.text(NAME)).toBe(before);
    expect(files.writes()).toEqual([]);
    expect(files.aside).toEqual([]);
    expect(world.changes).toEqual([]);

    expect(await world.history.startFresh()).toEqual({ outcome: 'started' });
    expect(files.aside).toHaveLength(1);
    expect(Buffer.from(files.aside[0]?.bytes ?? []).toString('utf8')).toBe(before);
    expect(world.history.view()).toMatchObject({ state: 'ready', runs: [] });
    expect(await record(world, 1)).toBe('recorded');
    expect(open(files).history.view().runs).toHaveLength(1);
  });

  it('puts aside only the damaged file that was seen: a history that was put in its place keeps its name, and is what is shown (c-sec 051311 F1)', async () => {
    const files = new FakeWorkflowFiles();
    files.seed(NAME, 'damaged');
    const world = open(files);
    expect(world.history.view().state).toBe('damaged');
    // What a sync or a restore does while the page shows the damaged one.
    const restored = historyFileText([{ id: 'restored-run-1', ...inputOf(1) }]);
    files.seed(NAME, restored);

    expect(await world.history.startFresh()).toEqual({ outcome: 'changed' });
    expect(files.aside).toEqual([]);
    expect(files.text(NAME)).toBe(restored);
    expect(world.history.view()).toMatchObject({
      state: 'ready',
      runs: [{ id: 'restored-run-1' }],
    });
  });

  it('keeps a file of another version as it is: it is damaged, and is not written over', async () => {
    const files = new FakeWorkflowFiles();
    files.seed(NAME, JSON.stringify({ version: 2, runs: [] }));
    const world = open(files);
    expect(world.history.view().state).toBe('damaged');
    expect(await record(world, 1)).toBe('unreadable');
    expect(files.text(NAME)).toBe('{"version":2,"runs":[]}');
  });

  it('does not write over a file that is locked at the start, for as long as it is locked, and goes on from what is in it once it can be read, losing none of it', async () => {
    const files = new FakeWorkflowFiles();
    const seeder = open(files);
    await record(seeder, 1);
    await record(seeder, 2);
    const before = files.text(NAME);
    files.log.length = 0;

    files.readFails = errno('EBUSY');
    const world = open(files);
    expect(world.history.view().state).toBe('locked');
    expect(files.reads()).toBe(5);
    expect(world.pauses).toEqual([50, 100, 150, 200]);
    for (let at = 0; at < 3; at += 1) expect(await record(world, 5)).toBe('unreadable');
    expect(await world.history.clear()).toEqual({ outcome: 'unreadable' });
    expect(files.writes()).toEqual([]);
    expect(files.text(NAME)).toBe(before);
    expect(world.changes).toEqual([]);
    expect(world.pauses).toEqual([50, 100, 150, 200]);

    files.readFails = null;
    expect(durationsOf(world)).toEqual([1002, 1001]);
    expect(await record(world, 5)).toBe('recorded');
    expect(durationsOf(open(files))).toEqual([1005, 1002, 1001]);
  });

  it('says that a file that cannot be read for another reason is unavailable, does not write over it, and reads it again at the next look', async () => {
    const files = new FakeWorkflowFiles();
    files.seed(NAME, historyText([rawRunOf(1)]));
    files.readFails = errno('EIO');
    const world = open(files);
    expect(world.history.view().state).toBe('unavailable');
    expect(await record(world, 2)).toBe('unreadable');
    expect(world.pauses).toEqual([]);
    files.readFails = null;
    expect(durationsOf(world)).toEqual([1001]);
  });

  it('counts the records that were left out when it read the file, and the file holds only what is kept once it is written', async () => {
    const files = new FakeWorkflowFiles();
    files.seed(
      NAME,
      historyText([rawRunOf(3), { ...rawRunOf(2), note: 'a text' }, rawRunOf(3), rawRunOf(1)]),
    );
    const world = open(files);
    expect(world.history.view()).toMatchObject({ state: 'ready', dropped: 2 });
    expect(durationsOf(world)).toEqual([1003, 1001]);
    await record(world, 4);
    expect(world.history.view().dropped).toBe(0);
    const data = JSON.parse(files.text(NAME) ?? '') as { runs: unknown[] };
    expect(data.runs).toHaveLength(3);
    expect(open(files).history.view()).toMatchObject({ dropped: 0 });
  });

  it('keeps 200 runs and puts the oldest out at the 201st, the file reading back what it holds, one run at a time', async () => {
    const files = new FakeWorkflowFiles();
    const world = open(files);
    for (let n = 1; n <= LIMIT; n += 1) {
      expect(await record(world, n), String(n)).toBe('recorded');
    }
    expect(world.history.view().runs).toHaveLength(LIMIT);
    expect(await record(world, LIMIT + 1)).toBe('recorded');
    const kept = open(files).history.view();
    expect(kept).toMatchObject({ state: 'ready', dropped: 0 });
    expect(kept.runs).toHaveLength(LIMIT);
    expect(kept.runs[0]?.durationMs).toBe(1000 + LIMIT + 1);
    expect(kept.runs[LIMIT - 1]?.durationMs).toBe(1002);
    expect(kept.runs.map((one) => one.durationMs)).not.toContain(1001);
  }, 60_000);

  it('does not put a record in place that a private session that began while it waited refused, and leaves the file as it was', async () => {
    const files = new FakeWorkflowFiles();
    const world = open(files);
    await record(world, 1);
    const before = files.text(NAME);
    const hold = gate();
    files.plan(NAME, { wait: hold.promise });
    const recording = world.history.finish(ticketOf(world), inputOf(2));
    await flush();
    expect(files.active).toBe(1);
    setPrivate(world, true);
    hold.open();
    expect(await recording).toEqual({ outcome: 'private' });
    expect(files.text(NAME)).toBe(before);
    expect(durationsOf(world)).toEqual([1001]);
    expect(world.changes).toHaveLength(1);
  });

  it('says that it is not known, and shows what the file holds, when the write failed after the file was put in place', async () => {
    const files = new FakeWorkflowFiles();
    const world = open(files);
    files.plan(NAME, { replaceThenFail: new WorkflowWriteError('unknown-outcome', 'maybe') });
    expect(await record(world, 1)).toBe('unknown');
    expect(world.changes).toHaveLength(1);
    expect(durationsOf(world)).toEqual([1001]);
    expect(await record(world, 2)).toBe('recorded');
    expect(durationsOf(open(files))).toEqual([1002, 1001]);
  });

  it('says that it failed, and keeps the list as it was, when the file cannot be written, and the next run goes through', async () => {
    const files = new FakeWorkflowFiles();
    const world = open(files);
    await record(world, 1);
    world.changes.length = 0;
    files.plan(NAME, { fail: errno('ENOSPC') });
    expect(await record(world, 2)).toBe('failed');
    expect(durationsOf(world)).toEqual([1001]);
    expect(durationsOf(open(files))).toEqual([1001]);
    expect(world.changes).toEqual([]);
    expect(await record(world, 2)).toBe('recorded');
  });

  it('keeps both of two runs that are over at once, one after the other, none lost, with one write at a time', async () => {
    const files = new FakeWorkflowFiles();
    const world = open(files);
    const hold = gate();
    files.plan(NAME, { wait: hold.promise });
    const first = world.history.finish(ticketOf(world), inputOf(1));
    const second = world.history.finish(ticketOf(world), inputOf(2));
    await flush();
    expect(files.writes()).toEqual([`write ${NAME}`]);
    hold.open();
    expect((await first).outcome).toBe('recorded');
    expect((await second).outcome).toBe('recorded');
    expect(files.maxActive).toBe(1);
    expect(durationsOf(open(files))).toEqual([1002, 1001]);
  });

  it('makes none of the runs that were over and not recorded yet when the history is cleared, and the clear empties the file', async () => {
    const files = new FakeWorkflowFiles();
    const world = open(files);
    await record(world, 1);
    world.changes.length = 0;
    const hold = gate();
    files.plan(NAME, { wait: hold.promise });
    const under = world.history.finish(ticketOf(world), inputOf(2));
    await flush();
    expect(files.active).toBe(1);
    const waiting = world.history.finish(ticketOf(world), inputOf(3));
    const clearing = world.history.clear();
    hold.open();
    expect(await under).toEqual({ outcome: 'cleared' });
    expect(await waiting).toEqual({ outcome: 'cleared' });
    expect(await clearing).toEqual({ outcome: 'cleared' });
    expect(files.text(NAME)).toBe('{"runs":[],"version":1}');
    expect(world.history.view().runs).toEqual([]);
    expect(world.changes).toEqual([[]]);
  });

  it('keeps no run that began before a private session or during it, whatever order they end in, and keeps the one that began after it was over', async () => {
    const files = new FakeWorkflowFiles();
    const world = open(files);
    const before = ticketOf(world);
    setPrivate(world, true);
    const during = world.history.begin();
    setPrivate(world, false);
    const after = ticketOf(world);
    expect(await world.history.finish(after, inputOf(3))).toEqual({ outcome: 'recorded' });
    expect(await world.history.finish(during, inputOf(2))).toEqual({ outcome: 'skipped' });
    expect(await world.history.finish(before, inputOf(1))).toEqual({ outcome: 'private' });
    expect(files.writes()).toEqual([`write ${NAME}`, `replaced ${NAME}`]);
    expect(durationsOf(open(files))).toEqual([1003]);
    expect(await record(world, 4)).toBe('recorded');
    expect(durationsOf(open(files))).toEqual([1004, 1003]);
  });

  it('keeps no history while the switch is off, and keeps the runs that begin after it is turned on', async () => {
    const files = new FakeWorkflowFiles();
    const world = open(files);
    setEnabled(world, false);
    expect(await record(world, 1)).toBe('skipped');
    expect(files.text(NAME)).toBeNull();
    setEnabled(world, true);
    expect(await record(world, 2)).toBe('recorded');
    expect(durationsOf(open(files))).toEqual([1002]);
  });

  describe('what the file holds is the closed words, ids and numbers, and nothing that a run could have said', () => {
    const marker = 'My secret workflow';
    const tokens = {
      endings: [
        'done',
        'stopped',
        'declined',
        'refused',
        'failed',
        'not-allowed',
        'not-approved',
        'missing-value',
        'too-long',
      ],
      results: ['done', 'declined', 'stopped', 'denied', 'refused', 'failed', 'not-reached'],
    };
    const step = `\\{"durationMs":\\d+,"result":"(?:${tokens.results.join('|')})","stepId":"[a-z][a-z0-9_-]{0,39}"\\}`;
    const run = `\\{"digest":"[0-9a-f]{64}","durationMs":\\d+,"ending":"(?:${tokens.endings.join('|')})","id":"[A-Za-z0-9_-]{8,40}","startedAt":\\d+,"steps":\\[${step}(?:,${step}){0,49}\\],"workflowId":"[A-Za-z0-9_-]{8,40}"\\}`;
    /** A file of the history is, from its first character to its last, the version and runs of exactly these tokens: there is no place in it for another word. */
    const WHOLE = new RegExp(`^\\{"runs":\\[(?:${run}(?:,${run})*)?\\],"version":1\\}$`);

    const hostile = (): unknown[] => [
      { ...inputOf(1), workflowId: marker },
      { ...inputOf(1), workflowId: 'C:\\Users\\me\\workflows' },
      { ...inputOf(1), ending: `${marker} did not work` },
      { ...inputOf(1), ending: 'cancelled' },
      { ...inputOf(1), note: marker },
      { ...inputOf(1), error: 'ENOENT: no such file' },
      { ...inputOf(1), id: marker.padEnd(10, 'x') },
      { ...inputOf(1), steps: [{ stepId: marker, result: 'done', durationMs: 1 }] },
      { ...inputOf(1), steps: [{ stepId: 's1', result: `${marker} failed`, durationMs: 1 }] },
      { ...inputOf(1), steps: [{ stepId: 's1', result: 'done', durationMs: 1, text: marker }] },
      { ...inputOf(1), digest: marker },
      { ...inputOf(1), steps: [{ stepId: '../etc/passwd', result: 'done', durationMs: 1 }] },
      null,
      marker,
      [marker],
    ];

    it('refuses a run that holds a name, a path, a sentence or a field of its own: it is invalid, and the file is never made', async () => {
      const files = new FakeWorkflowFiles();
      const world = open(files);
      for (const raw of hostile()) {
        const outcome = await world.history.finish(ticketOf(world), raw as RunInput);
        expect(outcome, JSON.stringify(raw).slice(0, 80)).toEqual({ outcome: 'invalid' });
      }
      expect(files.writes()).toEqual([]);
      expect(files.stored.size).toBe(0);
      expect(files.reads()).toBe(0);
    });

    it('does not let what was refused into the file that valid runs make after it', async () => {
      const files = new FakeWorkflowFiles();
      const world = open(files);
      for (const raw of hostile()) await world.history.finish(ticketOf(world), raw as RunInput);
      for (let n = 1; n <= 5; n += 1) await record(world, n);
      const text = files.text(NAME) ?? '';
      expect(text).not.toContain(marker);
      expect(text).not.toContain('Users');
      expect(text).not.toContain('ENOENT');
      expect(text).not.toContain('passwd');
      expect(text).toMatch(WHOLE);
    });

    function randomRun(random: Random, at: number): RunInput {
      const ids = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'];
      return {
        workflowId: random.text(8, 40, ids),
        digest: random.text(64, 64, [...'0123456789abcdef']),
        startedAt: random.int(0, 4_000_000_000_000),
        durationMs: random.int(0, 3_000_000),
        ending: random.pick(tokens.endings) as RunInput['ending'],
        steps: random.list(1, 12, (place) => ({
          stepId: `s${place}_${random.text(0, 8, [...'abc_-09'])}`,
          result: random.pick(tokens.results) as RunInput['steps'][number]['result'],
          durationMs: random.int(0, at * 1000 + 5000),
        })),
      };
    }

    propertyAsync(
      'is always a file of nothing but those tokens, whatever was handed in: what is valid is kept, and what is not leaves no trace of itself',
      async (random) => {
        const files = new FakeWorkflowFiles();
        const world = open(files);
        for (let at = 0; at < 12; at += 1) {
          const run: unknown = randomRun(random, at);
          const bad = random.chance(0.4);
          const input = bad ? damaged(random, run as RunInput) : (run as RunInput);
          const outcome = await world.history.finish(ticketOf(world), input);
          if (!bad) expect(outcome).toEqual({ outcome: 'recorded' });
          const text = files.text(NAME);
          if (text !== null) {
            expect(text).toMatch(WHOLE);
            expect(text).not.toContain('SECRET');
          }
        }
      },
      { runs: 30 },
    );

    /** The run with one of its words or ids replaced by a text that is not one. */
    function damaged(random: Random, run: RunInput): RunInput {
      const text = `SECRET ${random.text(1, 20)}`;
      const copy = structuredClone(run) as unknown as Record<string, unknown>;
      const steps = copy['steps'] as Array<Record<string, unknown>>;
      const step = random.pick(steps);
      switch (random.int(0, 5)) {
        case 0:
          copy['workflowId'] = text;
          break;
        case 1:
          copy['ending'] = text;
          break;
        case 2:
          copy['digest'] = text;
          break;
        case 3:
          step['stepId'] = text;
          break;
        case 4:
          step['result'] = text;
          break;
        default:
          copy[`SECRET${random.int(0, 9)}`] = text;
      }
      return copy as unknown as RunInput;
    }
  });

  propertyAsync(
    'lists after a restart what the live history lists, whatever was recorded, cleared or changed and whatever failed: the file always holds what the last answered change left, and no run that a private session, a clear or the switch overlapped',
    async (random) => {
      const files = new FakeWorkflowFiles();
      const live = open(files);
      const steps: string[] = [];
      /** The durations that mark the runs that must not be in the file: those that a private session, a clear or the switch overlapped. */
      const forbidden = new Set<number>();
      try {
        for (let step = 0; step < 35; step += 1) {
          if (random.chance(0.2)) {
            files.plan(
              NAME,
              random.chance(0.5)
                ? { fail: new WorkflowWriteError('io', 'disk full') }
                : { replaceThenFail: new WorkflowWriteError('unknown-outcome', 'maybe') },
            );
          }
          const roll = random.next();
          const n = step + 1;
          if (roll < 0.45) {
            steps.push('record');
            await record(live, n);
          } else if (roll < 0.55) {
            steps.push('clear');
            await live.history.clear();
          } else if (roll < 0.7) {
            steps.push('a run that a private session overlaps');
            const ticket = live.history.begin();
            setPrivate(live, true);
            if (random.chance(0.5)) setPrivate(live, false);
            if (ticket !== null) forbidden.add(1000 + n);
            await live.history.finish(ticket, inputOf(n));
            if (live.mode.isPrivate) setPrivate(live, false);
          } else if (roll < 0.8) {
            steps.push('a run that the switch overlaps');
            const ticket = live.history.begin();
            setEnabled(live, false);
            if (random.chance(0.5)) setEnabled(live, true);
            if (ticket !== null) forbidden.add(1000 + n);
            await live.history.finish(ticket, inputOf(n));
            if (!live.mode.enabled) setEnabled(live, true);
          } else if (roll < 0.9) {
            steps.push('a run that a clear overlaps');
            const ticket = live.history.begin();
            await live.history.clear();
            if (ticket !== null) forbidden.add(1000 + n);
            await live.history.finish(ticket, inputOf(n));
          } else {
            steps.push('two runs at once');
            const first = live.history.begin();
            const second = live.history.begin();
            await Promise.all([
              live.history.finish(first, inputOf(n)),
              live.history.finish(second, inputOf(n + 100)),
            ]);
          }
          const restarted = durationsOf(open(files));
          expect(restarted).toEqual(durationsOf(live));
          for (const bad of forbidden) expect(restarted).not.toContain(bad);
        }
      } catch (error) {
        throw new Error(`after: ${steps.slice(-6).join(' | ')}`, { cause: error });
      }
    },
    { runs: 25 },
  );
});

// c-cor 042713 F2, as it is for the history: a look at the list that came while a write of the other file waited for the rename ran the cleanup of what a write that was cut off left behind,
// and deleted the temporary file of the write that was under way. The two files are over one object, which claims the temporary file of every write that is not over.
describe('the history and the store of workflows, over one real adapter and a fake file system', () => {
  function adapter(fs: FakeFs, sleep: (ms: number) => Promise<void> = () => Promise.resolve()) {
    let draws = 0;
    return createDiskWorkflowFiles(DIR, {
      fs,
      sleep,
      random: (bytes) => {
        draws += 1;
        return new Uint8Array(bytes).fill(draws);
      },
      now: () => NOW,
      platform: 'linux',
    });
  }

  function openStore(files: WorkflowFiles) {
    return new WorkflowStore({
      file: new WorkflowFile({ files, sha256, pause: () => undefined }),
      sha256,
      newId: () => randomBytes(12).toString('base64url'),
      now: () => NOW,
      enabled: () => true,
      isPrivate: () => false,
    });
  }

  it('does not delete the temporary file of a write of the store when the history looks while it waits, though an older leftover cannot be removed and every look tries again', async () => {
    const fs = new FakeFs();
    fs.seed(temp(NAME, 90), 'a copy of the history that a write that was cut off left');
    fs.fail('unlinkSync', errno('EBUSY'), { on: temp(NAME, 90) });
    const files = adapter(fs);
    const store = openStore(files);
    const world = open(files);
    expect(store.view().state).toBe('ready');
    expect(world.history.view().state).toBe('ready');
    expect(fs.names()).toEqual([temp(NAME, 90)]);

    const rename = fs.hold('rename', 'workflows.json');
    const saving = store.save(workflowOf(1));
    await rename.reached;
    expect(fs.names()).toContain(temp('workflows.json', 1));
    const unlinksBefore = fs.log.filter((line) => line.startsWith('unlinkSync')).length;

    world.history.view();
    world.history.report();
    expect(fs.log.filter((line) => line.startsWith('unlinkSync')).length).toBeGreaterThan(
      unlinksBefore,
    );
    expect(fs.names()).toContain(temp('workflows.json', 1));

    rename.release();
    expect(await saving).toMatchObject({ outcome: 'saved' });
    expect(fs.names()).toEqual([temp(NAME, 90), 'workflows.json'].sort());
    expect(
      openStore(files)
        .list()
        .map((one) => one.name),
    ).toEqual(['Workflow 1']);
  });

  it('writes both files when a workflow is saved and a run is recorded at once, each with a temporary file of its own, and leaves nothing behind', async () => {
    const fs = new FakeFs();
    const files = adapter(fs);
    const store = openStore(files);
    const world = open(files);
    const saving = store.save(workflowOf(1));
    const recording = record(world, 1);
    expect(await saving).toMatchObject({ outcome: 'saved' });
    expect(await recording).toBe('recorded');
    expect(fs.names()).toEqual([NAME, 'workflows.json']);
    expect(fs.content(NAME)).toBe(historyFileText(world.history.view().runs));
    expect(openStore(files).list()).toHaveLength(1);
    expect(durationsOf(open(files))).toEqual([1001]);
  });

  describe('when the file system fails at every step of a write', () => {
    const stages: Array<[string, Op, 'failed' | 'unknown']> = [
      ['the folder is made', 'mkdir', 'failed'],
      ['the temporary file is opened', 'open', 'failed'],
      ['the bytes are written', 'writeFile', 'failed'],
      ['the temporary file is flushed', 'sync', 'failed'],
      ['the temporary file is closed', 'close', 'failed'],
      ['the file is put in place', 'rename', 'failed'],
      ['the folder is flushed after the file was put in place', 'syncFolder', 'unknown'],
    ];

    it.each(stages)(
      'says so, leaves no partial file, and lists what the file holds, when %s fails',
      async (_what, op, expected) => {
        const fs = new FakeFs();
        fs.seed(NAME, historyText([rawRunOf(1)]));
        const world = open(adapter(fs));
        expect(world.history.view().runs).toHaveLength(1);
        fs.fail(op, errno('EIO'), { times: 1 });
        expect(await record(world, 2)).toBe(expected);
        expect(fs.names()).toEqual([NAME]);
        const held = expected === 'unknown' ? [1002, 1001] : [1001];
        if (expected === 'failed') {
          expect(fs.content(NAME)).toBe(historyText([rawRunOf(1)]));
        } else {
          expect((JSON.parse(fs.content(NAME)) as { runs: unknown[] }).runs).toHaveLength(2);
        }
        expect(durationsOf(world)).toEqual(held);
        expect(durationsOf(open(adapter(fs)))).toEqual(held);
        expect(await record(world, 3)).toBe('recorded');
        expect(durationsOf(open(adapter(fs)))).toEqual([1003, ...held]);
      },
    );

    it('does not put the file in place when a private session began during the wait between two tries of the rename, and removes the temporary file', async () => {
      const fs = new FakeFs();
      fs.seed(NAME, historyText([rawRunOf(1)]));
      const wait = gate();
      const slept: number[] = [];
      const files = adapter(fs, (ms) => {
        slept.push(ms);
        return wait.promise;
      });
      const world = open(files);
      expect(world.history.view().runs).toHaveLength(1);
      fs.fail('rename', errno('EBUSY'), { times: 1 });
      const recording = world.history.finish(ticketOf(world), inputOf(2));
      await flush();
      await flush();
      expect(slept).toEqual([20]);
      expect(fs.names()).toContain(temp(NAME, 1));
      setPrivate(world, true);
      wait.open();
      expect(await recording).toEqual({ outcome: 'private' });
      expect(fs.names()).toEqual([NAME]);
      expect(durationsOf(open(adapter(fs)))).toEqual([1001]);
      expect(fs.log.filter((line) => line.startsWith('rename '))).toHaveLength(1);
    });

    it('does not put the file in place when a private session began and ended during that wait: the session is counted, not only looked at', async () => {
      const fs = new FakeFs();
      const wait = gate();
      const files = adapter(fs, () => wait.promise);
      const world = open(files);
      fs.fail('rename', errno('EBUSY'), { times: 1 });
      const recording = world.history.finish(ticketOf(world), inputOf(1));
      await flush();
      await flush();
      setPrivate(world, true);
      setPrivate(world, false);
      wait.open();
      expect(await recording).toEqual({ outcome: 'private' });
      expect(fs.names()).toEqual([]);
    });
  });
});

describe('the history of runs, over a real folder', () => {
  let scratch: string;

  beforeEach(() => {
    const root = join(process.cwd(), 'test-results');
    mkdirSync(root, { recursive: true });
    scratch = mkdtempSync(join(root, 'workflows-history-'));
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  it('keeps runs through a restart, writes one file and no leftover, and starts fresh from a damaged file by putting it aside', async () => {
    const dir = join(scratch, 'user-data', 'workflows');
    const first = open(createDiskWorkflowFiles(dir));
    expect(first.history.view()).toMatchObject({ state: 'ready', runs: [] });
    for (const n of [1, 2, 3]) expect(await record(first, n)).toBe('recorded');
    expect(readdirSync(dir)).toEqual([NAME]);

    const second = open(createDiskWorkflowFiles(dir));
    expect(second.history.view().runs).toEqual(first.history.view().runs);
    expect(durationsOf(second)).toEqual([1003, 1002, 1001]);
    expect(await second.history.clear()).toEqual({ outcome: 'cleared' });
    expect(readFileSync(join(dir, NAME), 'utf8')).toBe('{"runs":[],"version":1}');
    expect(readdirSync(dir)).toEqual([NAME]);

    writeFileSync(join(dir, NAME), 'damaged by something else');
    const damaged = open(createDiskWorkflowFiles(dir));
    expect(damaged.history.view().state).toBe('damaged');
    expect(await record(damaged, 9)).toBe('unreadable');
    expect(readFileSync(join(dir, NAME), 'utf8')).toBe('damaged by something else');
    expect(await damaged.history.startFresh()).toEqual({ outcome: 'started' });
    expect(readdirSync(dir)).toHaveLength(1);
    expect(await record(damaged, 9)).toBe('recorded');
    const names = readdirSync(dir).sort();
    expect(names).toHaveLength(2);
    expect(names.some((name) => /^workflow-history\.json\..+\.old$/.test(name))).toBe(true);
    expect(readFileSync(join(dir, names.find((name) => /\.old$/.test(name)) ?? ''), 'utf8')).toBe(
      'damaged by something else',
    );
    expect(durationsOf(open(createDiskWorkflowFiles(dir)))).toEqual([1009]);
  });

  it('keeps 200 runs, and no more, in a file that is read back', async () => {
    const dir = join(scratch, 'history');
    mkdirSync(dir, { recursive: true });
    // A file of 199 runs is made at once, and four runs are then recorded through the real adapter, one flush of the disk each: that is 203 runs of which 200 are kept.
    writeFileSync(
      join(dir, NAME),
      historyText(Array.from({ length: LIMIT - 1 }, (_unused, at) => rawRunOf(LIMIT - 1 - at))),
    );
    const world = open(createDiskWorkflowFiles(dir));
    expect(world.history.view().runs).toHaveLength(LIMIT - 1);
    for (const n of [500, 501, 502, 503]) expect(await record(world, n)).toBe('recorded');
    const text = readFileSync(join(dir, NAME), 'utf8');
    expect((JSON.parse(text) as { runs: unknown[] }).runs).toHaveLength(LIMIT);
    expect(Buffer.byteLength(text)).toBeLessThan(WORKFLOW_HISTORY_LIMITS.fileBytes);
    const again = open(createDiskWorkflowFiles(dir)).history.view();
    expect(again).toMatchObject({ state: 'ready', dropped: 0 });
    expect(again.runs).toHaveLength(LIMIT);
    expect(again.runs.map((one) => one.durationMs).slice(0, 4)).toEqual([1503, 1502, 1501, 1500]);
    expect(again.runs[LIMIT - 1]?.durationMs).toBe(1000 + 4);
    expect(readdirSync(dir)).toEqual([NAME]);
  }, 60_000);

  it('removes what a write that was cut off left behind when it is opened, and not what is not its own', async () => {
    const dir = join(scratch, 'workflows');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'workflow-history.json.0123456789ab.tmp'), 'left behind');
    writeFileSync(join(dir, 'notes.tmp'), 'not of the history');
    const world = open(createDiskWorkflowFiles(dir));
    expect(world.history.view().state).toBe('ready');
    expect(readdirSync(dir)).toEqual(['notes.tmp']);
    expect(await record(world, 1)).toBe('recorded');
    expect(readdirSync(dir).sort()).toEqual(['notes.tmp', NAME]);
  });

  it('keeps the history and the store side by side in one folder, each in its own file, without one touching the other', async () => {
    const dir = join(scratch, 'both');
    const files = createDiskWorkflowFiles(dir);
    const store = new WorkflowStore({
      file: new WorkflowFile({ files, sha256, pause: () => undefined }),
      sha256,
      newId: () => randomBytes(12).toString('base64url'),
      now: () => NOW,
      enabled: () => true,
      isPrivate: () => false,
    });
    const world = open(files);
    await Promise.all([store.save(workflowOf(1)), record(world, 1)]);
    await Promise.all([record(world, 2), store.save(workflowOf(2))]);
    expect(readdirSync(dir).sort()).toEqual([NAME, 'workflows.json']);
    expect(store.list()).toHaveLength(2);
    expect(durationsOf(world)).toEqual([1002, 1001]);
    expect(await world.history.clear()).toEqual({ outcome: 'cleared' });
    expect(store.list()).toHaveLength(2);
  });
});

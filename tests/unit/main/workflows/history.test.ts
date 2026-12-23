import { describe, expect, it } from 'vitest';
import {
  RUN_ENDINGS,
  STEP_RESULTS,
  WORKFLOW_HISTORY_CLEAR_OUTCOMES,
  WORKFLOW_HISTORY_LIMITS,
  WORKFLOW_RECORD_OUTCOMES,
  type RunEnding,
  type RunInput,
  type RunRecord,
  type StepResult,
} from '@shared/hive/workflowHistory';
import { reportOf } from '@shared/hive/workflowReport';
import type { StepStatus } from '@main/hive/tools/executor';
import type { WORKFLOW_ANSWERS } from '@main/hive/workflows/runner';
import { WorkflowHistory, type RunTicket } from '@main/workflows/history';
import type { HistoryFileApi, HistoryLoad } from '@main/workflows/historyFile';
import { WorkflowWriteError } from '@main/workflows/ports';
import { propertyAsync } from '../../support/property';
import { inputOf, runIdOf, runOf } from './historySupport';
import { flush, gate, raise } from './support';

const LIMIT = WORKFLOW_HISTORY_LIMITS.runs;

type Fate = 'none' | 'io' | 'unknown-outcome';

/** A look at a damaged file, with the fingerprint that it is known by. */
const damagedLoad = (
  reason: 'parse' | 'schema',
  fingerprint = 'the-damaged-file',
): HistoryLoad => ({ state: 'damaged', reason, fingerprint });

/** The file of the history as a list in memory, which a test can make fail, make slow, or leave in doubt. */
class FakeFile implements HistoryFileApi {
  /** What the file holds on disk. */
  stored: RunRecord[] | null = null;
  /** What `load` says when it is not what the file holds. */
  load_: HistoryLoad | null = null;
  /** What `load` says was left out of the file, when it holds runs. */
  dropped = 0;
  loads = 0;
  commits: RunRecord[][] = [];
  freshened = 0;
  /** How a commit goes: whether it fails (before the file is replaced), or fails with the file replaced. */
  fail: Fate = 'none';
  /** The fate of the next commits, one for each, before `fail` is looked at. */
  script: Fate[] = [];
  failStartFresh = false;
  /** What a commit throws, as it begins, in place of all else. */
  commitThrows: unknown = null;
  /** What a commit throws once it has waited for `held`, in place of all else that is left to do. */
  throwsAfterHold: unknown = null;
  /** What `load` throws. */
  loadThrows: unknown = null;
  /** How many were in flight at once, at most. */
  active = 0;
  mostActive = 0;
  /** A hook that runs right before the file would be put in place, after whatever the commit waited for. */
  beforeReplace: (() => void) | null = null;
  /** A commit that begins waits for this to be settled before the file is replaced: a change that is queued behind it waits too. */
  held: Promise<void> | null = null;
  /** How many times a look at a list that is kept asked for what a write that was cut off left behind to be tried again. */
  retries = 0;

  load(): HistoryLoad {
    this.loads += 1;
    if (this.loadThrows !== null) raise(this.loadThrows);
    if (this.load_ !== null) return this.load_;
    return this.stored === null
      ? { state: 'absent' }
      : { state: 'ready', runs: [...this.stored], dropped: this.dropped };
  }

  async commit(runs: readonly RunRecord[], mayReplace?: () => boolean): Promise<void> {
    this.active += 1;
    this.mostActive = Math.max(this.mostActive, this.active);
    try {
      if (this.commitThrows !== null) raise(this.commitThrows);
      this.commits.push([...runs]);
      const fate = this.script.shift() ?? this.fail;
      if (this.held !== null) await this.held;
      if (this.throwsAfterHold !== null) raise(this.throwsAfterHold);
      if (fate === 'io') throw new WorkflowWriteError('io', 'disk full');
      // As the file does: right before the file is put in place the one who changes the list is asked, and a no puts nothing in place.
      this.beforeReplace?.();
      if (mayReplace?.() === false) throw new WorkflowWriteError('refused', 'not put in place');
      this.stored = [...runs];
      this.load_ = null;
      if (fate === 'unknown-outcome') throw new WorkflowWriteError('unknown-outcome', 'maybe');
    } finally {
      this.active -= 1;
    }
  }

  startFresh(fingerprint: string): void {
    if (this.failStartFresh) throw new WorkflowWriteError('io', 'cannot move');
    if (this.load_?.state === 'damaged' && this.load_.fingerprint !== fingerprint) {
      throw new WorkflowWriteError('refused', 'not the file that was damaged');
    }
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
  history: WorkflowHistory;
  mode: { enabled: boolean; isPrivate: boolean };
  /** The ids of the runs that the history listed each time that it said that the list changed. */
  changes: string[][];
}

function setup(options: { changed?: () => void; newId?: () => string } = {}): World {
  const file = new FakeFile();
  const mode = { enabled: true, isPrivate: false };
  const changes: string[][] = [];
  let ids = 0;
  const history: WorkflowHistory = new WorkflowHistory({
    file,
    newId: options.newId ?? (() => runIdOf((ids += 1))),
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    changed: () => {
      changes.push(history.view().runs.map((one) => one.id));
      options.changed?.();
    },
  });
  return { file, history, mode, changes };
}

const UNREADABLE: Array<[string, HistoryLoad]> = [
  ['locked', { state: 'locked' }],
  ['damaged', damagedLoad('parse')],
  ['unavailable', { state: 'unavailable' }],
];

/** A run that is handed in, though it is not one: what a bug in the one who runs a workflow would give. */
const hostile = (value: unknown): RunInput => value as RunInput;

const idsOf = (history: WorkflowHistory): string[] => history.view().runs.map((one) => one.id);

function ticketOf(world: World): RunTicket {
  const ticket = world.history.begin();
  if (ticket === null) throw new Error('There is no ticket.');
  return ticket;
}

/** A run that begins and ends at once, as run n: what the outcome of recording it is. */
async function record(world: World, n = 1): Promise<string> {
  const result = await world.history.finish(world.history.begin(), inputOf(n));
  return result.outcome;
}

/** Records these runs (numbers), one after the other, and leaves the file and the notices as they were before any of it was asked. */
async function keep(world: World, ...numbers: number[]): Promise<void> {
  for (const n of numbers) {
    if ((await record(world, n)) !== 'recorded') throw new Error(`not kept: ${n}`);
  }
  world.file.commits = [];
  world.changes.length = 0;
}

/** Tells the history that a private session began or ended, as the one who changes it does. */
function setPrivate(world: World, on: boolean): void {
  world.mode.isPrivate = on;
  world.history.modeChanged();
}

function setEnabled(world: World, on: boolean): void {
  world.mode.enabled = on;
  world.history.modeChanged();
}

/** A list of `count` runs, the newest (the highest number) first, as a file holds it. */
const listOf = (count: number): RunRecord[] =>
  Array.from({ length: count }, (_unused, at) => runOf(count - at));

/** A source of ids that begins at the id of run n, for a test that seeds the file with the ids of the first ones. */
function idsFrom(n: number): () => string {
  let next = n;
  return () => runIdOf(next++);
}

describe('the closed words of the history, and what the runner of a workflow says', () => {
  // The word of a way that the runner ends, one for each of its answers: a new answer of the runner is a key that is missing here, and tsc says so.
  const ENDING_OF_ANSWER = {
    done: 'done',
    stopped: 'stopped',
    declined: 'declined',
    refused: 'refused',
    failed: 'failed',
    notAllowed: 'not-allowed',
    notApproved: 'not-approved',
    missingValue: 'missing-value',
    tooLong: 'too-long',
  } as const satisfies Record<keyof typeof WORKFLOW_ANSWERS, RunEnding>;
  // The word of a result for each status that a step can end with, and the word of a step that was never reached.
  const RESULT_OF_STATUS = {
    done: 'done',
    declined: 'declined',
    stopped: 'stopped',
    denied: 'denied',
    refused: 'refused',
    failed: 'failed',
  } as const satisfies Record<StepStatus, StepResult>;

  it('has a word of the endings for every way that the runner ends, and none that it does not', () => {
    expect(Object.values(ENDING_OF_ANSWER).sort()).toEqual([...RUN_ENDINGS].sort());
  });

  it('has a word of the results for every status of a step, and the word of a step that was never reached', () => {
    expect([...Object.values(RESULT_OF_STATUS), 'not-reached'].sort()).toEqual(
      [...STEP_RESULTS].sort(),
    );
  });
});

describe('WorkflowHistory: what it holds', () => {
  it('has nothing, and has not been written, until a run is recorded', () => {
    const { history, file } = setup();
    expect(history.view()).toEqual({
      state: 'ready',
      enabled: true,
      private: false,
      dropped: 0,
      runs: [],
    });
    expect(history.report()).toEqual(reportOf([]));
    expect(file.commits).toEqual([]);
  });

  it('reads the file once, and not at every look; and begins a run without reading it at all', () => {
    const { history, file } = setup();
    history.begin();
    history.begin();
    expect(file.loads).toBe(0);
    history.view();
    history.view();
    history.report();
    expect(file.loads).toBe(1);
  });

  it('says what the switch and the private session are, and lists the runs whichever they are', async () => {
    const world = setup();
    await keep(world, 1);
    world.mode.enabled = false;
    world.mode.isPrivate = true;
    expect(world.history.view()).toMatchObject({ enabled: false, private: true });
    expect(world.history.view().runs).toHaveLength(1);
    expect(world.history.report().runs).toBe(1);
  });

  it('shows what the file holds, in the order that it was kept, newest first, as records that are frozen and as a copy of the list', () => {
    const { history, file } = setup();
    file.stored = [runOf(3), runOf(2), runOf(1)];
    const view = history.view();
    expect(view.state).toBe('ready');
    expect(view.runs).toEqual([runOf(3), runOf(2), runOf(1)]);
    for (const run of view.runs) expect(Object.isFrozen(run)).toBe(true);
    (view.runs as RunRecord[]).pop();
    (view.runs as RunRecord[]).push(runOf(9));
    expect(history.view().runs).toEqual([runOf(3), runOf(2), runOf(1)]);
  });

  it('says how many records of the file were left out when it was read', () => {
    const { history, file } = setup();
    file.stored = [runOf(1)];
    file.dropped = 3;
    expect(history.view()).toMatchObject({ state: 'ready', dropped: 3 });
  });

  it.each(UNREADABLE)('says that the file is %s, and lists nothing', (_name, load) => {
    const { history, file } = setup();
    file.load_ = load;
    expect(history.view()).toEqual({
      state: load.state,
      enabled: true,
      private: false,
      dropped: 0,
      runs: [],
    });
    expect(history.report()).toEqual(reportOf([]));
  });

  it('reads the file again at the next look when it was locked or not readable, and not when it was damaged', () => {
    for (const [state, again] of [
      ['locked', 2],
      ['unavailable', 2],
      ['damaged', 1],
    ] as const) {
      const { history, file } = setup();
      file.load_ = state === 'damaged' ? damagedLoad('parse') : { state };
      expect(history.view().state).toBe(state);
      file.load_ = null;
      file.stored = [runOf(1)];
      history.view();
      expect(file.loads, state).toBe(again);
      expect(history.view().runs, state).toHaveLength(again === 2 ? 1 : 0);
    }
  });

  it('asks for the leftovers of a write that was cut off to be tried again at a look at a list that it holds, and not at the one that reads', () => {
    const { history, file } = setup();
    file.stored = [runOf(1)];
    history.view();
    expect(file.retries).toBe(0);
    history.view();
    history.report();
    expect(file.retries).toBe(2);
  });

  it('gives the report of the runs that are kept, and an empty report for a file that cannot be read', () => {
    const { history, file } = setup();
    file.stored = [runOf(2), runOf(1, (draft) => (draft['ending'] = 'failed'))];
    const report = history.report();
    expect(report).toEqual(reportOf([runOf(2), runOf(1, (draft) => (draft['ending'] = 'failed'))]));
    expect(report.runs).toBe(2);
    expect(report.workflows[0]?.endings).toMatchObject({ done: 1, failed: 1 });
    const locked = setup();
    locked.file.load_ = { state: 'locked' };
    expect(locked.history.report()).toEqual(reportOf([]));
  });
});

describe('WorkflowHistory: begin', () => {
  it('gives a ticket when the history is on and no private session is, and a different one each time', () => {
    const { history } = setup();
    const first = history.begin();
    const second = history.begin();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first).not.toBe(second);
    expect(Object.isFrozen(first)).toBe(true);
  });

  it('gives none when the history is off, and nothing of that run is kept', async () => {
    const world = setup();
    world.mode.enabled = false;
    const ticket = world.history.begin();
    expect(ticket).toBeNull();
    expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'skipped' });
    expect(world.file.commits).toEqual([]);
    expect(world.file.loads).toBe(0);
  });

  it('gives none when a private session is on, and the end of the session does not make one for that run', async () => {
    const world = setup();
    setPrivate(world, true);
    const ticket = world.history.begin();
    expect(ticket).toBeNull();
    setPrivate(world, false);
    expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'skipped' });
    expect(world.file.commits).toEqual([]);
    expect(world.history.begin()).not.toBeNull();
  });

  it('gives none, and does not throw, when it cannot tell what the mode is', () => {
    const history = new WorkflowHistory({
      file: new FakeFile(),
      newId: idsFrom(1),
      enabled: () => {
        throw new Error('no settings');
      },
      isPrivate: () => false,
    });
    expect(history.begin()).toBeNull();
  });
});

describe('WorkflowHistory: recording a run', () => {
  it('puts the run at the head of the list and writes the file whole, and says so only after the file was replaced', async () => {
    const { history, file, changes } = setup();
    file.stored = [runOf(50)];
    const hold = gate();
    file.held = hold.promise;
    const pending = history.finish(history.begin(), inputOf(1));
    let answered = false;
    void pending.then(() => {
      answered = true;
    });
    await flush();
    expect(file.active).toBe(1);
    expect(answered).toBe(false);
    expect(file.stored).toEqual([runOf(50)]);
    hold.open();
    expect(await pending).toEqual({ outcome: 'recorded' });
    expect(file.commits).toHaveLength(1);
    expect(file.commits[0]).toEqual([{ ...inputOf(1), id: runIdOf(1) }, runOf(50)]);
    expect(file.stored).toEqual(file.commits[0]);
    expect(idsOf(history)).toEqual([runIdOf(1), runIdOf(50)]);
    expect(changes).toEqual([[runIdOf(1), runIdOf(50)]]);
  });

  it('keeps a frozen record that holds the run as it was handed in, with the id that was made for it', async () => {
    const world = setup({ newId: () => 'made-by-the-history' });
    await record(world, 3);
    const [run] = world.history.view().runs;
    expect(run).toEqual({ ...inputOf(3), id: 'made-by-the-history' });
    expect(Object.isFrozen(run)).toBe(true);
    expect(Object.isFrozen(run?.steps)).toBe(true);
  });

  it('keeps every ending and every result that a run can have', async () => {
    const world = setup();
    for (const ending of RUN_ENDINGS) {
      const outcome = await world.history.finish(
        world.history.begin(),
        inputOf(1, (draft) => {
          draft['ending'] = ending;
          draft['steps'] = STEP_RESULTS.map((result, at) => ({
            stepId: `s${at}`,
            result,
            durationMs: at,
          }));
        }),
      );
      expect(outcome, ending).toEqual({ outcome: 'recorded' });
    }
    const runs = world.history.view().runs;
    expect(runs.map((run) => run.ending)).toEqual([...RUN_ENDINGS].reverse());
    expect(runs[0]?.steps.map((step) => step.result)).toEqual([...STEP_RESULTS]);
  });

  it('keeps the run that it was handed, and not what the caller makes of its object after: it is read again when it is handed in', async () => {
    const world = setup();
    const run = structuredClone(inputOf(1)) as unknown as {
      ending: string;
      steps: Array<{ result: string }>;
    };
    const pending = world.history.finish(world.history.begin(), run as unknown as RunInput);
    run.ending = 'My secret words';
    const first = run.steps[0];
    if (first !== undefined) first.result = 'oops';
    expect(await pending).toEqual({ outcome: 'recorded' });
    expect(world.file.commits[0]?.[0]).toMatchObject({ ending: 'done' });
    expect(world.file.commits[0]?.[0]?.steps[0]?.result).toBe('done');
  });

  it('keeps 200 runs: the 200th is kept with none put out, and the 201st puts the oldest out, never the newest', async () => {
    const world = setup({ newId: idsFrom(1000) });
    world.file.stored = listOf(LIMIT - 1);
    expect(await record(world, 500)).toBe('recorded');
    expect(world.history.view().runs).toHaveLength(LIMIT);
    expect(idsOf(world.history)[0]).toBe(runIdOf(1000));
    expect(idsOf(world.history)[LIMIT - 1]).toBe(runIdOf(1));

    expect(await record(world, 501)).toBe('recorded');
    const ids = idsOf(world.history);
    expect(ids).toHaveLength(LIMIT);
    expect(ids[0]).toBe(runIdOf(1001));
    expect(ids[1]).toBe(runIdOf(1000));
    expect(ids).not.toContain(runIdOf(1));
    expect(ids[LIMIT - 1]).toBe(runIdOf(2));
    expect(world.file.commits.at(-1)).toHaveLength(LIMIT);
    expect(world.file.stored?.map((one) => one.id)).toEqual(ids);
  });

  it('keeps 200 runs when the file holds 200 and a run is recorded', async () => {
    const world = setup({ newId: idsFrom(1000) });
    world.file.stored = listOf(LIMIT);
    expect(await record(world, 500)).toBe('recorded');
    const ids = idsOf(world.history);
    expect(ids).toHaveLength(LIMIT);
    expect(ids[0]).toBe(runIdOf(1000));
    expect(ids[1]).toBe(runIdOf(LIMIT));
    expect(ids).not.toContain(runIdOf(1));
  });

  it('writes the file without the records that it left out when it read it: they are gone once it is written', async () => {
    const world = setup();
    world.file.stored = [runOf(51)];
    world.file.dropped = 4;
    expect(world.history.view().dropped).toBe(4);
    await record(world, 1);
    expect(world.history.view().dropped).toBe(0);
    expect(world.file.commits[0]).toHaveLength(2);
  });

  describe('the id of a run', () => {
    it('is asked for again when it is not an id or a run has it, up to three times in all', async () => {
      const gives = ['not an id', runIdOf(50), 'good-id-0001'];
      const world = setup({ newId: () => gives.shift() ?? 'never-asked-again' });
      world.file.stored = [runOf(50)];
      expect(await record(world, 1)).toBe('recorded');
      expect(world.history.view().runs[0]?.id).toBe('good-id-0001');
      expect(gives).toEqual([]);
    });

    it('says that it failed, and writes nothing, when three that were asked for could not be used', async () => {
      const gives = ['short', 'x'.repeat(41), runIdOf(50), 'good-id-0001'];
      const world = setup({ newId: () => gives.shift() ?? 'never-asked-again' });
      world.file.stored = [runOf(50)];
      expect(await record(world, 1)).toBe('failed');
      expect(gives).toEqual(['good-id-0001']);
      expect(world.file.commits).toEqual([]);
      expect(idsOf(world.history)).toEqual([runIdOf(50)]);
    });

    it.each(['', 'a b c d e f', 'dot.dot.dot', 'new\nline-1234', 'x'.repeat(7), 'x'.repeat(41)])(
      'is not given as %j',
      async (bad) => {
        const gives = [bad, bad, bad];
        const world = setup({ newId: () => gives.shift() ?? bad });
        expect(await record(world, 1)).toBe('failed');
        expect(world.file.commits).toEqual([]);
      },
    );
  });

  it('keeps both of two runs that are over at once, one after the other, none lost, with one write at a time, the one that was over last at the head', async () => {
    const world = setup();
    const hold = gate();
    world.file.held = hold.promise;
    const first = world.history.finish(world.history.begin(), inputOf(1));
    const second = world.history.finish(world.history.begin(), inputOf(2));
    await flush();
    expect(world.file.commits).toHaveLength(1);
    hold.open();
    expect((await first).outcome).toBe('recorded');
    expect((await second).outcome).toBe('recorded');
    expect(world.file.mostActive).toBe(1);
    expect(world.history.view().runs.map((run) => run.durationMs)).toEqual([1002, 1001]);
    expect(world.file.stored).toHaveLength(2);
  });

  it.each(UNREADABLE)(
    'does not write over a file that is %s: it says that it is unreadable, and the ticket is spent',
    async (_name, load) => {
      const world = setup();
      world.file.load_ = load;
      const ticket = ticketOf(world);
      expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'unreadable' });
      expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'skipped' });
      expect(world.file.commits).toEqual([]);
      expect(world.changes).toEqual([]);
    },
  );

  it('records once a file that was locked can be read', async () => {
    const world = setup();
    world.file.load_ = { state: 'locked' };
    expect(await record(world, 1)).toBe('unreadable');
    world.file.load_ = null;
    expect(await record(world, 2)).toBe('recorded');
    expect(world.file.commits).toHaveLength(1);
  });
});

describe('WorkflowHistory: a ticket', () => {
  it('is none for a run that has none: skipped, and nothing is read or written', async () => {
    const world = setup();
    expect(await world.history.finish(null, inputOf(1))).toEqual({ outcome: 'skipped' });
    expect(world.file.loads).toBe(0);
    expect(world.file.commits).toEqual([]);
  });

  it('is good for one record: the same ticket a second time is skipped, and the list has the run once', async () => {
    const world = setup();
    const ticket = ticketOf(world);
    expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'recorded' });
    expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'skipped' });
    expect(world.file.commits).toHaveLength(1);
    expect(world.history.view().runs).toHaveLength(1);
  });

  it('is good for one record, even when two are asked for at once', async () => {
    const world = setup();
    const ticket = ticketOf(world);
    const first = world.history.finish(ticket, inputOf(1));
    const second = world.history.finish(ticket, inputOf(2));
    expect([(await first).outcome, (await second).outcome]).toEqual(['recorded', 'skipped']);
    expect(world.history.view().runs).toHaveLength(1);
  });

  it('is not one that another history made, or one that was made up: skipped', async () => {
    const world = setup();
    const other = setup();
    const foreign = ticketOf(other);
    expect(await world.history.finish(foreign, inputOf(1))).toEqual({ outcome: 'skipped' });
    const forged: RunTicket = { kind: 'run-ticket' };
    expect(await world.history.finish(forged, inputOf(1))).toEqual({ outcome: 'skipped' });
    expect(world.file.commits).toEqual([]);
    expect(await other.history.finish(foreign, inputOf(1))).toEqual({ outcome: 'recorded' });
  });

  it('is spent by a run that is not valid, which is not recorded and says so', async () => {
    const world = setup();
    const ticket = ticketOf(world);
    expect(await world.history.finish(ticket, hostile(null))).toEqual({ outcome: 'invalid' });
    expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'skipped' });
    expect(world.file.commits).toEqual([]);
  });

  describe('and a private session', () => {
    it('that began after it was made makes the run private, though it is over by the time that the run is', async () => {
      const world = setup();
      const ticket = ticketOf(world);
      setPrivate(world, true);
      setPrivate(world, false);
      expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'private' });
      expect(world.file.commits).toEqual([]);
      expect(world.file.loads).toBe(0);
      expect(world.changes).toEqual([]);
    });

    it('that is on when the run is over makes it private, whether or not anyone said that it began', async () => {
      const told = setup();
      const toldTicket = ticketOf(told);
      setPrivate(told, true);
      expect(await told.history.finish(toldTicket, inputOf(1))).toEqual({ outcome: 'private' });

      const untold = setup();
      const untoldTicket = ticketOf(untold);
      untold.mode.isPrivate = true;
      expect(await untold.history.finish(untoldTicket, inputOf(1))).toEqual({ outcome: 'private' });
      expect(told.file.commits).toEqual([]);
      expect(untold.file.commits).toEqual([]);
    });

    it('that began and ended, and was told of once only after both, still makes the run private: a change that was not seen is counted', async () => {
      const world = setup();
      const ticket = ticketOf(world);
      world.mode.isPrivate = true;
      world.mode.isPrivate = false;
      world.history.modeChanged();
      expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'private' });
      expect(world.file.commits).toEqual([]);
    });

    const LOOKS: Array<[string, (history: WorkflowHistory) => unknown]> = [
      ['view', (history) => history.view()],
      ['report', (history) => history.report()],
      ['begin', (history) => history.begin()],
    ];

    it.each(LOOKS)(
      'that began and ended with a look at the history in between (%s) makes the run private, though nobody told the history of it',
      async (_name, look) => {
        const world = setup();
        const ticket = ticketOf(world);
        world.mode.isPrivate = true;
        look(world.history);
        world.mode.isPrivate = false;
        look(world.history);
        expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'private' });
        expect(world.file.commits).toEqual([]);
      },
    );

    it.each(LOOKS)(
      'and a switch that was turned off and on with a look in between (%s) makes the run off, though nobody told the history of it',
      async (_name, look) => {
        const world = setup();
        const ticket = ticketOf(world);
        world.mode.enabled = false;
        look(world.history);
        world.mode.enabled = true;
        look(world.history);
        expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'off' });
        expect(world.file.commits).toEqual([]);
      },
    );

    it('that began and ended before the ticket was made does not touch the run: it is recorded', async () => {
      const world = setup();
      setPrivate(world, true);
      setPrivate(world, false);
      expect(await record(world, 1)).toBe('recorded');
    });

    it('does not make a run private that began after it ended: its ticket is good', async () => {
      const world = setup();
      setPrivate(world, true);
      setPrivate(world, false);
      const ticket = ticketOf(world);
      world.history.view();
      expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'recorded' });
    });
  });

  describe('and the history being cleared', () => {
    it('voids the ticket when the clear was asked after it was made: cleared, and the run is not in the list', async () => {
      const world = setup();
      await keep(world, 1, 2);
      const ticket = ticketOf(world);
      expect(await world.history.clear()).toEqual({ outcome: 'cleared' });
      expect(await world.history.finish(ticket, inputOf(3))).toEqual({ outcome: 'cleared' });
      expect(world.file.stored).toEqual([]);
      expect(world.history.view().runs).toEqual([]);
    });

    it('voids it when the clear was asked and is not over: the run that is over after it is cleared too', async () => {
      const world = setup();
      await keep(world, 1);
      const ticket = ticketOf(world);
      const clearing = world.history.clear();
      const finishing = world.history.finish(ticket, inputOf(2));
      expect((await clearing).outcome).toBe('cleared');
      expect((await finishing).outcome).toBe('cleared');
      expect(world.file.stored).toEqual([]);
    });

    it('voids it though the clear came to nothing: nothing was in the list to clear', async () => {
      const world = setup();
      const ticket = ticketOf(world);
      expect(await world.history.clear()).toEqual({ outcome: 'cleared' });
      expect(world.file.commits).toEqual([]);
      expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'cleared' });
    });

    it('does not void a ticket that was made after the clear was asked: the run is recorded after it', async () => {
      const world = setup();
      await keep(world, 1);
      const clearing = world.history.clear();
      const ticket = ticketOf(world);
      const finishing = world.history.finish(ticket, inputOf(2));
      expect((await clearing).outcome).toBe('cleared');
      expect((await finishing).outcome).toBe('recorded');
      expect(world.history.view().runs).toHaveLength(1);
      expect(world.history.view().runs[0]?.durationMs).toBe(1002);
    });
  });

  describe('and the switch', () => {
    it('turned off after it was made makes the run off, whether or not anyone said so', async () => {
      const told = setup();
      const toldTicket = ticketOf(told);
      setEnabled(told, false);
      expect(await told.history.finish(toldTicket, inputOf(1))).toEqual({ outcome: 'off' });

      const untold = setup();
      const untoldTicket = ticketOf(untold);
      untold.mode.enabled = false;
      expect(await untold.history.finish(untoldTicket, inputOf(1))).toEqual({ outcome: 'off' });
      expect(told.file.commits).toEqual([]);
      expect(untold.file.commits).toEqual([]);
    });

    it('turned off and on again after it was made still makes the run off: it was not kept while the switch was off', async () => {
      const world = setup();
      const ticket = ticketOf(world);
      setEnabled(world, false);
      setEnabled(world, true);
      expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'off' });
      expect(world.file.commits).toEqual([]);
    });

    it('turned on after the run began does not make a ticket: there is none, and the run is skipped', async () => {
      const world = setup();
      world.mode.enabled = false;
      const ticket = world.history.begin();
      setEnabled(world, true);
      expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'skipped' });
    });

    it('turned off and on again before the ticket was made does not touch the run: it is recorded', async () => {
      const world = setup();
      setEnabled(world, false);
      setEnabled(world, true);
      expect(await record(world, 1)).toBe('recorded');
    });
  });

  describe('and a change that was told of and that nothing showed for', () => {
    it('before the ticket was made does not touch the run: it is recorded', async () => {
      const world = setup();
      world.history.modeChanged();
      world.history.modeChanged();
      expect(await record(world, 1)).toBe('recorded');
    });

    it('after the ticket was made makes the run private, for it may have been a private session', async () => {
      const world = setup();
      const ticket = ticketOf(world);
      world.history.modeChanged();
      expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'private' });
      expect(world.file.commits).toEqual([]);
    });

    it('after the ticket was made makes the run private whatever was seen of the mode before it: a switch that was turned off and on, a private session that began and ended', async () => {
      const world = setup();
      setEnabled(world, false);
      setEnabled(world, true);
      setPrivate(world, true);
      setPrivate(world, false);
      setEnabled(world, false);
      setEnabled(world, true);
      const ticket = ticketOf(world);
      world.history.modeChanged();
      expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'private' });
      expect(world.file.commits).toEqual([]);
    });

    it('is not told of twice when it was seen: the change that a look saw, and that was then told of, is one', async () => {
      const world = setup();
      const ticket = ticketOf(world);
      world.mode.enabled = false;
      world.history.view();
      world.mode.enabled = true;
      world.history.view();
      world.history.modeChanged();
      // The switch was turned off and on: it is `off`, as it is when nothing is told of.
      expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'off' });
    });
  });

  describe('and more than one thing that makes it stale', () => {
    it('is private before it is off or cleared, and off before it is cleared', async () => {
      const everything = setup();
      await keep(everything, 1);
      const a = ticketOf(everything);
      await everything.history.clear();
      setEnabled(everything, false);
      setPrivate(everything, true);
      expect(await everything.history.finish(a, inputOf(2))).toEqual({ outcome: 'private' });

      const offAndCleared = setup();
      const b = ticketOf(offAndCleared);
      await offAndCleared.history.clear();
      setEnabled(offAndCleared, false);
      expect(await offAndCleared.history.finish(b, inputOf(2))).toEqual({ outcome: 'off' });
    });

    it('is off, and not private, when the switch changed and a change was told of that nothing showed for', async () => {
      const world = setup();
      const ticket = ticketOf(world);
      world.mode.enabled = false;
      world.history.view();
      world.history.modeChanged();
      expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'off' });
    });
  });
});

describe('WorkflowHistory: a run that is not valid', () => {
  const marker = 'My secret workflow';
  const invalid: Array<[string, unknown]> = [
    ['null', null],
    ['a text', 'a run'],
    ['a list', [inputOf(1)]],
    ['a run with an id of its own', { ...inputOf(1), id: runIdOf(9) }],
    ['a run with a field of its own', { ...inputOf(1), note: marker }],
    ['a run with the name of the workflow', { ...inputOf(1), workflowId: marker }],
    ['a run with a sentence as its ending', { ...inputOf(1), ending: `${marker} did not work` }],
    ['a run with an ending that is not one', { ...inputOf(1), ending: 'cancelled' }],
    [
      'a run with a path as a step id',
      { ...inputOf(1), steps: [{ stepId: 'C:\\Users\\me\\a.txt', result: 'done', durationMs: 1 }] },
    ],
    [
      'a run with a text as a result',
      { ...inputOf(1), steps: [{ stepId: 's1', result: marker, durationMs: 1 }] },
    ],
    [
      'a run with a step that has a field of its own',
      { ...inputOf(1), steps: [{ stepId: 's1', result: 'done', durationMs: 1, error: marker }] },
    ],
    ['a run with a digest that is not one', { ...inputOf(1), digest: marker }],
    ['a run with a time that has a fraction', { ...inputOf(1), startedAt: 1.5 }],
    ['a run with a duration below zero', { ...inputOf(1), durationMs: -1 }],
    ['a run with no steps', { ...inputOf(1), steps: [] }],
  ];

  it.each(invalid)('says that it is invalid, and writes nothing, for %s', async (_name, run) => {
    const world = setup();
    expect(await world.history.finish(ticketOf(world), hostile(run))).toEqual({
      outcome: 'invalid',
    });
    expect(world.file.commits).toEqual([]);
    expect(world.file.loads).toBe(0);
    expect(world.changes).toEqual([]);
  });

  it('is refused at once, before the turn of the run: a record of the list is not read or written for it', async () => {
    const world = setup();
    await keep(world, 1);
    const hold = gate();
    world.file.held = hold.promise;
    const waiting = world.history.finish(ticketOf(world), inputOf(2));
    await flush();
    expect(await world.history.finish(ticketOf(world), hostile({ nothing: 'a run' }))).toEqual({
      outcome: 'invalid',
    });
    hold.open();
    expect((await waiting).outcome).toBe('recorded');
    expect(world.history.view().runs).toHaveLength(2);
  });

  it('does not take an object that throws when it is read, and says nothing of what it threw', async () => {
    const world = setup();
    const run = { ...inputOf(1) };
    Object.defineProperty(run, 'ending', {
      enumerable: true,
      get: () => {
        throw new Error('SECRET C:\\Users\\someone');
      },
    });
    const result = await world.history.finish(ticketOf(world), run);
    expect(result).toEqual({ outcome: 'invalid' });
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });
});

describe('WorkflowHistory: a write that waits', () => {
  it('does not put the file in place when a private session began while it waited, and leaves the file and the list as they were', async () => {
    const world = setup();
    await keep(world, 1);
    const before = world.file.stored;
    const hold = gate();
    world.file.held = hold.promise;
    const finishing = world.history.finish(ticketOf(world), inputOf(2));
    await flush();
    expect(world.file.active).toBe(1);
    setPrivate(world, true);
    hold.open();
    expect(await finishing).toEqual({ outcome: 'private' });
    expect(world.file.stored).toBe(before);
    expect(idsOf(world.history)).toEqual([runIdOf(1)]);
    expect(world.changes).toEqual([]);
  });

  it('does not put the file in place when a private session began and ended while it waited: it is asked right before, and what was seen then is counted', async () => {
    const world = setup();
    await keep(world, 1);
    const before = world.file.stored;
    const hold = gate();
    world.file.held = hold.promise;
    const finishing = world.history.finish(ticketOf(world), inputOf(2));
    await flush();
    setPrivate(world, true);
    setPrivate(world, false);
    hold.open();
    expect(await finishing).toEqual({ outcome: 'private' });
    expect(world.file.stored).toBe(before);
  });

  it('does not put the file in place when a private session began with no word to the history, for it asks the session itself', async () => {
    const world = setup();
    await keep(world, 1);
    const before = world.file.stored;
    world.file.beforeReplace = () => {
      world.mode.isPrivate = true;
    };
    expect(await world.history.finish(ticketOf(world), inputOf(2))).toEqual({
      outcome: 'private',
    });
    expect(world.file.stored).toBe(before);
  });

  it('does not put the file in place when the switch was turned off while it waited: off', async () => {
    const world = setup();
    await keep(world, 1);
    const before = world.file.stored;
    const hold = gate();
    world.file.held = hold.promise;
    const finishing = world.history.finish(ticketOf(world), inputOf(2));
    await flush();
    setEnabled(world, false);
    hold.open();
    expect(await finishing).toEqual({ outcome: 'off' });
    expect(world.file.stored).toBe(before);
    expect(world.changes).toEqual([]);
  });

  it('does not put the file in place when the history was cleared while it waited, and the clear empties the file', async () => {
    const world = setup();
    await keep(world, 1);
    const hold = gate();
    world.file.held = hold.promise;
    const finishing = world.history.finish(ticketOf(world), inputOf(2));
    await flush();
    expect(world.file.active).toBe(1);
    const clearing = world.history.clear();
    hold.open();
    expect(await finishing).toEqual({ outcome: 'cleared' });
    expect(await clearing).toEqual({ outcome: 'cleared' });
    expect(world.file.stored).toEqual([]);
    expect(world.history.view().runs).toEqual([]);
    expect(world.changes).toEqual([[]]);
  });

  it('records none of the runs that wait for the lock when the history is cleared: they say cleared, and the clear empties the file', async () => {
    const world = setup();
    await keep(world, 1);
    const hold = gate();
    world.file.held = hold.promise;
    const first = world.history.finish(ticketOf(world), inputOf(2));
    await flush();
    const second = world.history.finish(ticketOf(world), inputOf(3));
    const third = world.history.finish(ticketOf(world), inputOf(4));
    const clearing = world.history.clear();
    hold.open();
    expect((await first).outcome).toBe('cleared');
    expect((await second).outcome).toBe('cleared');
    expect((await third).outcome).toBe('cleared');
    expect((await clearing).outcome).toBe('cleared');
    expect(world.file.stored).toEqual([]);
    expect(world.changes).toEqual([[]]);
  });
});

describe('WorkflowHistory: when a write goes wrong', () => {
  it('says that it failed, keeps the list as it was, and tells nobody that it changed, when the file cannot be written; the next run goes through', async () => {
    const world = setup();
    await keep(world, 1);
    world.file.script.push('io');
    expect(await record(world, 2)).toBe('failed');
    expect(idsOf(world.history)).toEqual([runIdOf(1)]);
    expect(world.file.stored?.map((one) => one.id)).toEqual([runIdOf(1)]);
    expect(world.changes).toEqual([]);
    expect(await record(world, 3)).toBe('recorded');
    expect(world.history.view().runs).toHaveLength(2);
  });

  it('says that it is not known, and shows what the file holds, when the write failed after the file was put in place', async () => {
    const world = setup();
    await keep(world, 1);
    world.file.script.push('unknown-outcome');
    expect(await record(world, 2)).toBe('unknown');
    expect(world.changes).toHaveLength(1);
    expect(world.file.loads).toBe(2);
    expect(world.history.view().runs).toHaveLength(2);
    expect(world.changes[0]).toHaveLength(2);
    expect(await record(world, 3)).toBe('recorded');
    expect(world.history.view().runs).toHaveLength(3);
  });

  it('reads the file again after a write whose outcome is not known, and what it then holds is what is', async () => {
    const file = new FakeFile();
    const history = new WorkflowHistory({
      file,
      newId: idsFrom(1),
      enabled: () => true,
      isPrivate: () => false,
    });
    const run = async (n: number): Promise<string> =>
      (await history.finish(history.begin(), inputOf(n))).outcome;
    expect(await run(1)).toBe('recorded');
    file.script.push('unknown-outcome');
    expect(await run(2)).toBe('unknown');
    const loads = file.loads;
    // Something else changed the file meanwhile: what it holds is what is shown.
    file.stored = [runOf(77)];
    expect(history.view().runs.map((one) => one.id)).toEqual([runIdOf(77)]);
    expect(file.loads).toBe(loads + 1);
    expect(history.view().runs).toHaveLength(1);
    expect(file.loads).toBe(loads + 1);
  });

  it('says that it failed, whatever the file throws, and goes on with the next change', async () => {
    const world = setup();
    for (const failure of [new Error('it broke'), 'a text', { not: 'an error' }, 0]) {
      world.file.commitThrows = failure;
      expect(await record(world, 1)).toBe('failed');
    }
    world.file.commitThrows = null;
    expect(await record(world, 1)).toBe('recorded');
  });

  it('says that it failed, and goes on, when the file throws as it is read, which it should not', async () => {
    const world = setup();
    world.file.loadThrows = new Error('no reading');
    expect(await record(world, 1)).toBe('failed');
    world.file.loadThrows = null;
    expect(await record(world, 1)).toBe('recorded');
  });

  it('says that it failed, and goes on, when the id cannot be made', async () => {
    let broken = true;
    const world = setup({
      newId: () => {
        if (broken) throw new Error('no randomness');
        return 'a-good-id-0001';
      },
    });
    expect(await record(world, 1)).toBe('failed');
    expect(world.file.commits).toEqual([]);
    broken = false;
    expect(await record(world, 1)).toBe('recorded');
  });

  it('says that it failed, and goes on, when the session cannot be asked when the run is over, and gives no ticket while it cannot', async () => {
    const flaky = { broken: false };
    const history = new WorkflowHistory({
      file: new FakeFile(),
      newId: idsFrom(1),
      enabled: () => true,
      isPrivate: () => {
        if (flaky.broken) throw new Error('no session');
        return false;
      },
    });
    const ticket = history.begin();
    flaky.broken = true;
    expect(history.begin()).toBeNull();
    expect(await history.finish(ticket, inputOf(1))).toEqual({ outcome: 'failed' });
    flaky.broken = false;
    expect(await history.finish(history.begin(), inputOf(1))).toEqual({ outcome: 'recorded' });
  });

  it('does not throw when it is told of a change by a page that cannot be told, and the change is made and answered all the same', async () => {
    const world = setup({
      changed: () => {
        throw new Error('the page is gone');
      },
    });
    expect(await record(world, 1)).toBe('recorded');
    expect(idsOf(world.history)).toHaveLength(1);
    expect(await world.history.clear()).toEqual({ outcome: 'cleared' });
    expect(world.file.stored).toEqual([]);
  });

  it('says that it failed, and does not throw, when the file says that a write was refused that it did not refuse', async () => {
    const world = setup();
    world.file.commitThrows = new WorkflowWriteError('refused', 'nobody asked');
    expect(await record(world, 1)).toBe('failed');
  });

  it('does not take what is thrown for a failure of the file because it says so of itself: an error of another kind that has the word of one is a failure', async () => {
    const world = setup();
    await keep(world, 1);
    for (const failure of [{ kind: 'unknown-outcome' }, { kind: 'refused' }, { kind: 'io' }]) {
      world.file.commitThrows = failure;
      expect(await record(world, 2), JSON.stringify(failure)).toBe('failed');
      expect(await world.history.clear(), JSON.stringify(failure)).toEqual({ outcome: 'failed' });
    }
    world.file.commitThrows = null;
    expect(world.changes).toEqual([]);
    expect(world.file.loads).toBe(1);
    expect(world.history.view().runs).toHaveLength(1);
  });

  it('says what is the case, and not what a thing that is thrown says of itself, when the state of the history changed while the write waited', async () => {
    const stale = setup();
    await keep(stale, 1);
    const hold = gate();
    stale.file.held = hold.promise;
    stale.file.throwsAfterHold = { kind: 'refused' };
    const recording = stale.history.finish(ticketOf(stale), inputOf(2));
    await flush();
    setPrivate(stale, true);
    hold.open();
    expect(await recording).toEqual({ outcome: 'failed' });

    const clearing = setup();
    await keep(clearing, 1);
    const wait = gate();
    clearing.file.held = wait.promise;
    clearing.file.throwsAfterHold = { kind: 'refused' };
    const clear = clearing.history.clear();
    await flush();
    setPrivate(clearing, true);
    wait.open();
    expect(await clear).toEqual({ outcome: 'failed' });
  });
});

describe('WorkflowHistory: clearing it', () => {
  it('empties the list in one write, and says so only after the file was replaced, and tells the page', async () => {
    const world = setup();
    await keep(world, 1, 2, 3);
    expect(await world.history.clear()).toEqual({ outcome: 'cleared' });
    expect(world.file.commits).toEqual([[]]);
    expect(world.file.stored).toEqual([]);
    expect(world.history.view().runs).toEqual([]);
    expect(world.changes).toEqual([[]]);
  });

  it('writes no file when there is nothing to clear, and one when records were left out of the file', async () => {
    const empty = setup();
    expect(await empty.history.clear()).toEqual({ outcome: 'cleared' });
    expect(empty.file.commits).toEqual([]);
    expect(empty.changes).toEqual([]);

    const dropped = setup();
    dropped.file.stored = [];
    dropped.file.dropped = 2;
    expect(await dropped.history.clear()).toEqual({ outcome: 'cleared' });
    expect(dropped.file.commits).toEqual([[]]);
    expect(dropped.history.view().dropped).toBe(0);
  });

  it('clears nothing in a private session, writes nothing, and leaves the list as it was', async () => {
    const world = setup();
    await keep(world, 1, 2);
    setPrivate(world, true);
    expect(await world.history.clear()).toEqual({ outcome: 'private' });
    expect(world.file.commits).toEqual([]);
    expect(world.history.view().runs).toHaveLength(2);
    expect(world.changes).toEqual([]);
  });

  it('clears when the switch is off: what is kept may be cleared whether or not more is kept', async () => {
    const world = setup();
    await keep(world, 1);
    setEnabled(world, false);
    expect(await world.history.clear()).toEqual({ outcome: 'cleared' });
    expect(world.history.view().runs).toEqual([]);
  });

  it.each(UNREADABLE)('does not write over a file that is %s: unreadable', async (_name, load) => {
    const world = setup();
    world.file.load_ = load;
    expect(await world.history.clear()).toEqual({ outcome: 'unreadable' });
    expect(world.file.commits).toEqual([]);
    expect(world.changes).toEqual([]);
  });

  it('says that it failed, and keeps the list as it was, when the file cannot be written', async () => {
    const world = setup();
    await keep(world, 1);
    world.file.script.push('io');
    expect(await world.history.clear()).toEqual({ outcome: 'failed' });
    expect(world.history.view().runs).toHaveLength(1);
    expect(world.changes).toEqual([]);
  });

  it('says that it is not known, and shows what the file holds, when the write failed after the file was put in place', async () => {
    const world = setup();
    await keep(world, 1);
    world.file.script.push('unknown-outcome');
    expect(await world.history.clear()).toEqual({ outcome: 'unknown' });
    expect(world.changes).toEqual([[]]);
    expect(world.history.view().runs).toEqual([]);
  });

  it('does not put the file in place when a private session began while it waited: private, and the list is as it was', async () => {
    const world = setup();
    await keep(world, 1);
    const before = world.file.stored;
    const hold = gate();
    world.file.held = hold.promise;
    const clearing = world.history.clear();
    await flush();
    expect(world.file.active).toBe(1);
    setPrivate(world, true);
    hold.open();
    expect(await clearing).toEqual({ outcome: 'private' });
    expect(world.file.stored).toBe(before);
    expect(world.history.view().runs).toHaveLength(1);
    expect(world.changes).toEqual([]);
  });

  it('does not put the file in place when a stop came while it waited, or before its turn, and goes on for what is asked after (c-sec 075450 F1)', async () => {
    const world = setup();
    await keep(world, 1);
    const before = world.file.stored;
    const hold = gate();
    world.file.held = hold.promise;
    const clearing = world.history.clear();
    await flush();
    world.history.stopped();
    hold.open();
    expect(await clearing).toEqual({ outcome: 'failed' });
    expect(world.file.stored).toBe(before);
    world.file.held = null;

    const queued = world.history.clear();
    world.history.stopped();
    expect(await queued).toEqual({ outcome: 'failed' });
    expect(world.file.stored).toBe(before);

    world.file.load_ = damagedLoad('parse');
    const starting = world.history.startFresh();
    world.history.stopped();
    expect(await starting).toEqual({ outcome: 'failed' });
    expect(world.file.freshened).toBe(0);
    world.file.load_ = null;

    expect(await record(world, 2)).toBe('recorded');
    expect(await world.history.clear()).toEqual({ outcome: 'cleared' });
  });

  it('answers a clear that a stop reached before its turn as not made, of an empty history too', async () => {
    const world = setup();
    const asked = world.history.clear();
    world.history.stopped();
    expect(await asked).toEqual({ outcome: 'failed' });
  });

  it('is for what is kept, and a run that begins after it is kept', async () => {
    const world = setup();
    await keep(world, 1);
    await world.history.clear();
    expect(await record(world, 2)).toBe('recorded');
    expect(world.history.view().runs).toHaveLength(1);
  });

  it('says that it failed, and the list is as it was, when the file says that a write was refused that it did not refuse', async () => {
    const world = setup();
    await keep(world, 1);
    world.file.commitThrows = new WorkflowWriteError('refused', 'nobody asked');
    expect(await world.history.clear()).toEqual({ outcome: 'failed' });
    world.file.commitThrows = null;
    expect(world.history.view().runs).toHaveLength(1);
  });

  it('says that it failed, and goes on, when the file throws as it is read', async () => {
    const world = setup();
    world.file.loadThrows = new Error('no reading');
    expect(await world.history.clear()).toEqual({ outcome: 'failed' });
    world.file.loadThrows = null;
    expect(await world.history.clear()).toEqual({ outcome: 'cleared' });
  });
});

describe('WorkflowHistory: starting fresh', () => {
  it('puts a damaged file aside, begins again, tells the page, and records after that', async () => {
    const world = setup();
    world.file.load_ = damagedLoad('parse');
    expect(world.history.view().state).toBe('damaged');
    expect(await world.history.startFresh()).toEqual({ outcome: 'started' });
    expect(world.file.freshened).toBe(1);
    expect(world.history.view()).toMatchObject({ state: 'ready', runs: [] });
    expect(world.changes).toEqual([[]]);
    expect(await record(world, 1)).toBe('recorded');
  });

  it('puts aside only the file that was seen: a change that says so tells the page, which looks again (c-sec 051311 F1)', async () => {
    const world = setup();
    world.file.load_ = damagedLoad('parse', 'seen');
    expect(world.history.view().state).toBe('damaged');
    // Another file was put in its place since: the one that is there now is not the one that was seen.
    world.file.load_ = damagedLoad('parse', 'another');
    expect(await world.history.startFresh()).toEqual({ outcome: 'changed' });
    expect(world.file.freshened).toBe(0);
    expect(world.changes).toHaveLength(1);
    // What is there now is read, and is what a second look would put aside.
    expect(await world.history.startFresh()).toEqual({ outcome: 'started' });
    expect(world.file.freshened).toBe(1);
  });

  it('is not needed for a file that is not damaged, and does nothing to a file that is locked or not readable', async () => {
    for (const load of [
      { state: 'locked' },
      { state: 'unavailable' },
      { state: 'absent' },
    ] as const) {
      const world = setup();
      world.file.load_ = load;
      expect(await world.history.startFresh(), load.state).toEqual({ outcome: 'not-needed' });
      expect(world.file.freshened).toBe(0);
    }
    const ready = setup();
    await keep(ready, 1);
    expect(await ready.history.startFresh()).toEqual({ outcome: 'not-needed' });
    expect(ready.history.view().runs).toHaveLength(1);
  });

  it('does nothing in a private session', async () => {
    const world = setup();
    world.file.load_ = damagedLoad('parse');
    setPrivate(world, true);
    expect(await world.history.startFresh()).toEqual({ outcome: 'private' });
    expect(world.file.freshened).toBe(0);
    expect(world.history.view().state).toBe('damaged');
  });

  it('says that it failed, and the file is as damaged as it was, when it cannot be put aside', async () => {
    const world = setup();
    world.file.load_ = damagedLoad('schema');
    world.file.failStartFresh = true;
    expect(await world.history.startFresh()).toEqual({ outcome: 'failed' });
    expect(world.history.view().state).toBe('damaged');
    expect(world.changes).toEqual([]);
  });

  it('does not void a run that is under way: a ticket made before it is good for the fresh file', async () => {
    const world = setup();
    world.file.load_ = damagedLoad('parse');
    const ticket = ticketOf(world);
    await world.history.startFresh();
    expect(await world.history.finish(ticket, inputOf(1))).toEqual({ outcome: 'recorded' });
  });
});

describe('WorkflowHistory: the answers', () => {
  it('says every word of the closed list of what a run comes to, and no other: each is the answer to a run of its own', async () => {
    const said = new Set<string>();
    const note = async (promise: Promise<{ outcome: string }>): Promise<void> => {
      said.add((await promise).outcome);
    };
    const plain = setup();
    await note(plain.history.finish(plain.history.begin(), inputOf(1)));
    await note(plain.history.finish(null, inputOf(1)));

    const session = setup();
    const inPrivate = ticketOf(session);
    setPrivate(session, true);
    await note(session.history.finish(inPrivate, inputOf(1)));

    const clearing = setup();
    const beforeClear = ticketOf(clearing);
    await clearing.history.clear();
    await note(clearing.history.finish(beforeClear, inputOf(1)));

    const switching = setup();
    const beforeSwitch = ticketOf(switching);
    setEnabled(switching, false);
    await note(switching.history.finish(beforeSwitch, inputOf(1)));

    const locked = setup();
    locked.file.load_ = { state: 'locked' };
    await note(locked.history.finish(locked.history.begin(), inputOf(1)));

    const invalid = setup();
    await note(invalid.history.finish(ticketOf(invalid), hostile(null)));

    const failing = setup();
    failing.file.script.push('io');
    await note(failing.history.finish(failing.history.begin(), inputOf(1)));

    const unknown = setup();
    unknown.file.script.push('unknown-outcome');
    await note(unknown.history.finish(unknown.history.begin(), inputOf(1)));

    expect([...said].sort()).toEqual([...WORKFLOW_RECORD_OUTCOMES].sort());
  });

  it('says every word of the closed list of what a clear comes to, and no other: each is the answer to a clear of its own', async () => {
    const said = new Set<string>();
    const note = async (promise: Promise<{ outcome: string }>): Promise<void> => {
      said.add((await promise).outcome);
    };
    const plain = setup();
    await keep(plain, 1);
    await note(plain.history.clear());

    const session = setup();
    setPrivate(session, true);
    await note(session.history.clear());

    const locked = setup();
    locked.file.load_ = { state: 'locked' };
    await note(locked.history.clear());

    const failing = setup();
    await keep(failing, 1);
    failing.file.script.push('io');
    await note(failing.history.clear());

    const unknown = setup();
    await keep(unknown, 1);
    unknown.file.script.push('unknown-outcome');
    await note(unknown.history.clear());

    expect([...said].sort()).toEqual([...WORKFLOW_HISTORY_CLEAR_OUTCOMES].sort());
  });
});

describe('WorkflowHistory: properties', () => {
  propertyAsync(
    'keeps what a plain model says over any sequence of begins, runs that are over, clears, changes of the mode and failures of the file: the file always holds what the last answered change left, and no run that a private session, a clear or the switch overlapped is in it',
    async (random) => {
      const world = setup({ newId: idsFrom(1000) });
      // The id that the next run is given, from `idsFrom(1000)`: `next` is the last that was given.
      let next = 999;
      const start = random.chance(0.4) ? 195 : 0;
      world.file.stored = start > 0 ? listOf(start) : null;
      let list: string[] = listOf(start).map((one) => one.id);

      // The mode as the model has it, and the last step at which each thing that makes a run stale happened: a run is stale when one of them happened after it began.
      const model = { enabled: true, isPrivate: false };
      const last = { private: -1, switch: -1, told: -1, clear: -1 };
      interface Held {
        ticket: RunTicket;
        began: number;
        used: boolean;
      }
      const tickets: Held[] = [];
      const fates: Fate[] = [];
      const log: string[] = [];

      const staleness = (held: Held): string | null => {
        if (last.private > held.began) return 'private';
        if (last.switch > held.began) return 'off';
        if (last.told > held.began) return 'private';
        return last.clear > held.began ? 'cleared' : null;
      };
      const planned = (): Fate => fates.shift() ?? 'none';

      try {
        for (let step = 0; step < 45; step += 1) {
          const roll = random.next();
          if (roll < 0.22) {
            log.push('begin');
            const ticket = world.history.begin();
            if (!model.enabled || model.isPrivate) {
              expect(ticket).toBeNull();
            } else {
              expect(ticket).not.toBeNull();
              if (ticket !== null) tickets.push({ ticket, began: step, used: false });
            }
          } else if (roll < 0.5) {
            const held = tickets.length > 0 && random.chance(0.9) ? random.pick(tickets) : null;
            log.push(held === null ? 'finish (none)' : `finish (ticket from step ${held.began})`);
            const outcome = await world.history.finish(held?.ticket ?? null, inputOf(step + 1));
            if (held === null || held.used) {
              expect(outcome).toEqual({ outcome: 'skipped' });
            } else {
              held.used = true;
              const stale = staleness(held);
              if (stale !== null) {
                expect(outcome).toEqual({ outcome: stale });
              } else {
                next += 1;
                const fate = planned();
                if (fate === 'io') {
                  expect(outcome).toEqual({ outcome: 'failed' });
                } else {
                  list = [runIdOf(next), ...list].slice(0, LIMIT);
                  expect(outcome).toEqual({ outcome: fate === 'none' ? 'recorded' : 'unknown' });
                }
              }
            }
          } else if (roll < 0.62) {
            log.push('clear');
            last.clear = step;
            const outcome = await world.history.clear();
            if (model.isPrivate) {
              expect(outcome).toEqual({ outcome: 'private' });
            } else if (list.length === 0) {
              expect(outcome).toEqual({ outcome: 'cleared' });
            } else {
              const fate = planned();
              if (fate === 'io') {
                expect(outcome).toEqual({ outcome: 'failed' });
              } else {
                list = [];
                expect(outcome).toEqual({ outcome: fate === 'none' ? 'cleared' : 'unknown' });
              }
            }
          } else if (roll < 0.72) {
            log.push('private');
            model.isPrivate = !model.isPrivate;
            last.private = step;
            setPrivate(world, model.isPrivate);
          } else if (roll < 0.82) {
            log.push('switch');
            model.enabled = !model.enabled;
            last.switch = step;
            setEnabled(world, model.enabled);
          } else if (roll < 0.86) {
            log.push('told of nothing');
            last.told = step;
            world.history.modeChanged();
          } else if (roll < 0.95) {
            const fate: Fate = random.chance(0.5) ? 'io' : 'unknown-outcome';
            log.push(`the file will say ${fate}`);
            fates.push(fate);
            world.file.script.push(fate);
          } else {
            log.push('look');
            world.history.view();
          }
          expect(idsOf(world.history), `after ${log.at(-1)}`).toEqual(list);
          expect(world.file.stored?.map((one) => one.id) ?? [], 'the file').toEqual(list);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`after: ${log.slice(-8).join(' | ')}: ${reason}`, { cause: error });
      }
    },
    { runs: 60 },
  );
});

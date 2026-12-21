import { describe, expect, it } from 'vitest';
import { propertyAsync, Random } from '../../support/property';
import { FakeFs } from './fakeFs';
import { adapterOver, asideOf, copyOf, leftOutFile, openStore } from './storeWorld';
import { errno, flush, idOf, workflowOf } from './support';

// What the store, the file and the disk files do together, against a model that is as plain as it can be: a list of numbers of workflows, how many records of the file cannot be read, a revision, and the
// bytes that the file must hold. The first property asks changes one after the other, each with the revision of the store, or one that is behind, or one that is ahead, with failures that are made now and
// then and writes whose outcome is left in doubt. The second asks bursts of changes together, with the mode told to change between the asks (a private session that begins and ends, the switch that goes off
// and on), and a write that waits for the file in the middle of them while the mode changes again. For each change the model says what it comes to, and what the file and the folder are after it.

type Kind = 'save' | 'delete' | 'clear' | 'repair' | 'startFresh';
type Injection = 'none' | 'write-io' | 'write-unknown' | 'backup-fails' | 'aside-fails';

/** What the model of the store holds. */
class Model {
  state: 'ready' | 'damaged' = 'ready';
  /** The numbers of the workflows that are kept, in order. */
  list: number[] = [];
  /** How many records of the file were left out. */
  dropped = 0;
  rev = 0;
  /** The store has looked at the file: the first look is not a change. */
  looked = false;
  /** The damaged file as it is on the disk, and as the store holds it: numbers that name its bytes. */
  fileVersion = 0;
  heldVersion = 0;
  /** The store reads the file again at its next look: a start fresh found that it is not the file that it held. */
  reread = false;
  /** What workflows.json must hold, or null when there is none. */
  bytes: string | null = null;
  /** What the copies that were kept hold, in the order of their numbers, and what the files that were put aside hold. */
  copies: string[] = [];
  asides: string[] = [];

  /** What a look does to the revision: the first finds nothing to differ from, and a file that was read again and is another one makes it go up. */
  look(): void {
    if (!this.looked) {
      this.looked = true;
      this.heldVersion = this.fileVersion;
      return;
    }
    if (this.reread) {
      this.reread = false;
      if (this.heldVersion !== this.fileVersion) this.rev += 1;
      this.heldVersion = this.fileVersion;
    }
  }

  names(): string[] {
    return this.state === 'ready' ? this.list.map((n) => `Workflow ${n}`) : [];
  }

  clone(): Model {
    const copy = new Model();
    Object.assign(copy, this, {
      list: [...this.list],
      copies: [...this.copies],
      asides: [...this.asides],
    });
    return copy;
  }
}

interface Ask {
  kind: Kind;
  /** The number of the workflow that is saved or deleted. */
  n: number;
  revision: number;
}

/** What the model says that a change comes to, once the mode and the staleness of what was asked are settled. */
interface Decision {
  outcome: string;
  /** A copy of the file was kept first, and kept. */
  backupMade: boolean;
  /** The file holds what the change made, whether or not the outcome says so. */
  made: boolean;
  /** What the model becomes when it was made. */
  apply: () => void;
}

const nothing = (outcome: string): Decision => ({
  outcome,
  backupMade: false,
  made: false,
  apply: () => undefined,
});

/** Decides a change that was begun: the mode is not private and what was asked is not stale, so the file is looked at. */
function decide(model: Model, ask: Ask, injection: Injection): Decision {
  model.look();
  const writing = (success: string, backup: boolean, apply: () => void): Decision => {
    if (backup && injection === 'backup-fails') return nothing('failed');
    if (injection === 'write-io') {
      return { outcome: 'failed', backupMade: backup, made: false, apply: () => undefined };
    }
    return {
      outcome: injection === 'write-unknown' ? 'unknown' : success,
      backupMade: backup,
      made: true,
      apply: () => {
        apply();
        model.rev += 1;
      },
    };
  };
  if (ask.kind === 'save') {
    if (model.state === 'damaged') return nothing('unreadable');
    if (model.dropped > 0) return nothing('needs-repair');
    if (model.list.includes(ask.n)) return nothing('unchanged');
    return writing('saved', false, () => model.list.push(ask.n));
  }
  if (ask.revision !== model.rev) return nothing('changed');
  if (ask.kind === 'startFresh') {
    if (model.state === 'ready') return nothing('not-needed');
    if (model.heldVersion !== model.fileVersion) {
      model.reread = true;
      return nothing('changed');
    }
    if (injection === 'aside-fails') return nothing('failed');
    return {
      outcome: 'started',
      backupMade: false,
      made: true,
      apply: () => {
        model.asides.push(model.bytes ?? '');
        model.state = 'ready';
        model.list = [];
        model.dropped = 0;
        model.bytes = null;
        model.rev += 1;
      },
    };
  }
  if (model.state === 'damaged') return nothing('unreadable');
  if (ask.kind === 'delete') {
    if (model.dropped > 0) return nothing('needs-repair');
    if (!model.list.includes(ask.n)) return nothing('missing');
    return writing('deleted', false, () => {
      model.list = model.list.filter((one) => one !== ask.n);
    });
  }
  if (ask.kind === 'clear') {
    if (model.list.length === 0 && model.dropped === 0) return nothing('cleared');
    return writing('cleared', model.dropped > 0, () => {
      model.list = [];
      model.dropped = 0;
    });
  }
  if (model.dropped === 0) return nothing('not-needed');
  return writing('repaired', true, () => {
    model.dropped = 0;
  });
}

const fileText = (fs: FakeFs): string | null =>
  fs.names().includes('workflows.json') ? fs.content('workflows.json') : null;

/** The names of the workflows that a file holds, in order. */
function namesIn(text: string | null): string[] {
  if (text === null) return [];
  const data = JSON.parse(text) as { records: Array<{ workflow: { name: string } }> };
  return data.records.map((one) => one.workflow.name);
}

/** What is in the folder besides workflows.json: the copies and the files put aside are what the model says, none of them was ever written over, and no temporary file is left. */
function checkFolder(fs: FakeFs, model: Model): void {
  model.copies.forEach((text, at) => expect(fs.content(copyOf(at + 1))).toBe(text));
  model.asides.forEach((text, at) => expect(fs.content(asideOf(at + 1))).toBe(text));
  expect(fs.names().filter((name) => name.endsWith('.bak'))).toHaveLength(model.copies.length);
  expect(fs.names().filter((name) => name.endsWith('.old'))).toHaveLength(model.asides.length);
  expect(fs.names().filter((name) => name.endsWith('.tmp'))).toEqual([]);
  expect(fs.replacedBackups()).toEqual([]);
}

/** Makes the file system fail as the injection says, at the moment that it is asked for. */
function inject(fs: FakeFs, injection: Injection): void {
  if (injection === 'write-io') fs.fail('rename', errno('ENOSPC'), { times: 1 });
  if (injection === 'backup-fails') fs.fail('open', errno('ENOSPC'), { on: '.bak', times: 1 });
  if (injection === 'aside-fails') fs.fail('openSync', errno('ENOSPC'), { times: 1 });
  if (injection === 'write-unknown') {
    // After the file is put in place, and before the flush of its folder: the write is done, and it is not known to be kept.
    fs.before('rename', '.tmp', () => fs.fail('syncFolder', errno('EIO'), { times: 1 }));
  }
}

/** The file that a run begins with: none, a list, a list with records that cannot be read, or a damaged file. */
function seedFile(random: Random, fs: FakeFs, model: Model): void {
  const start = random.int(0, 3);
  if (start === 0) return;
  if (start === 3) {
    model.state = 'damaged';
    model.bytes = `damaged ${random.int(0, 99_999)}`;
    fs.seed('workflows.json', model.bytes);
    return;
  }
  const file = leftOutFile(random, { leave: start === 2 });
  model.list = file.kept;
  model.dropped = file.dropped;
  model.bytes = file.text;
  fs.seed('workflows.json', file.text);
}

type View = ReturnType<ReturnType<typeof openStore>['store']['view']>;

const numbersOf = (view: View): Map<number, string> =>
  new Map(view.workflows.map((one) => [Number(one.name.slice('Workflow '.length)), one.id]));

/** What the page sees after a change, against what the model says: the state, how many records were left out, the workflows, and the revision. */
function checkView(view: View, model: Model): void {
  expect(view.revision).toBe(model.rev);
  expect(view.state).toBe(model.state);
  expect(view.dropped).toBe(model.state === 'ready' ? model.dropped : 0);
  expect(view.workflows.map((one) => one.name)).toEqual(model.names());
}

const count = (seen: Map<string, number>, word: string): void => {
  seen.set(word, (seen.get(word) ?? 0) + 1);
};

/**
 * One run: the file that it begins with, and forty changes, looks and changes of the file by someone else, each checked against the model. `seen` counts what each kind of change came to, so that
 * a test can say that the runs that it is given come to all of it.
 */
async function playRun(random: Random, seen: Map<string, number>): Promise<void> {
  const fs = new FakeFs();
  const model = new Model();
  seedFile(random, fs, model);
  const { store, mode } = openStore(adapterOver(fs));
  // The ids that the workflows of the file have: the ones of the generator, until a look says what the store made of them.
  let ids = new Map<number, string>(model.list.map((n) => [n, idOf(n)]));
  let last = store.revision;
  const steps: string[] = [];
  try {
    for (let step = 0; step < 40; step += 1) {
      mode.isPrivate = random.chance(0.1);
      const roll = random.next();
      const injection = random.chance(0.3)
        ? random.pick<Injection>(['write-io', 'write-unknown', 'backup-fails', 'aside-fails'])
        : 'none';
      const before = fileText(fs);
      expect(store.revision).toBe(model.rev);
      if (roll < 0.05) {
        // Someone changes the damaged file that the store holds, as a program or the user can, between the look and the click.
        if (model.state === 'damaged' && model.looked) {
          model.fileVersion += 1;
          model.bytes = `damaged by someone ${model.fileVersion}`;
          fs.seed('workflows.json', model.bytes);
          steps.push('someone changes the damaged file');
        }
      } else if (roll < 0.1) {
        steps.push('look');
      } else {
        const kind = random.pick<Kind>([
          'save',
          'save',
          'save',
          'delete',
          'delete',
          'clear',
          'repair',
          'repair',
          'startFresh',
          'startFresh',
        ]);
        const n = model.list.length > 0 && random.chance(0.8) ? random.pick(model.list) : 900;
        const way = random.pick(['current', 'current', 'current', 'behind', 'ahead']);
        const revision =
          way === 'current'
            ? store.revision
            : way === 'behind'
              ? store.revision - random.int(1, 3)
              : store.revision + random.int(1, 3);
        const ask: Ask = { kind, n: kind === 'save' ? random.int(1, 12) : n, revision };
        steps.push(
          `${kind} ${ask.n} rev=${revision} (${way}) ${injection} private=${mode.isPrivate}`,
        );
        const decision: Decision = mode.isPrivate
          ? nothing('private')
          : decide(model, ask, injection);
        inject(fs, injection);
        const target = ids.get(ask.n) ?? idOf(900);
        const answer = await (kind === 'save'
          ? store.save(workflowOf(ask.n))
          : kind === 'delete'
            ? store.delete(target, revision)
            : kind === 'clear'
              ? store.clear(revision)
              : kind === 'repair'
                ? store.repair(revision)
                : store.startFresh(revision));
        expect(answer.outcome).toBe(decision.outcome);
        count(seen, `${kind}:${answer.outcome}`);
        fs.forgive();
        if (decision.backupMade) model.copies.push(before ?? '');
        if (decision.made) {
          decision.apply();
          const after = fileText(fs);
          if (kind === 'startFresh') {
            expect(after).toBeNull();
          } else {
            expect(namesIn(after)).toEqual(model.names());
            model.bytes = after;
          }
        } else {
          expect(fileText(fs)).toBe(before);
        }
      }
      checkFolder(fs, model);
      // The look that the page makes after every change.
      const view = store.view();
      model.look();
      checkView(view, model);
      ids = numbersOf(view);
      expect(store.revision).toBeGreaterThanOrEqual(last);
      last = store.revision;
      mode.isPrivate = false;
    }
  } catch (error) {
    throw new Error(`after: ${steps.slice(-6).join(' | ')}`, { cause: error });
  }
}

/** What each kind of change must be seen to come to, over the seeds that the test below gives: every answer that a change has, but the one that needs a list of 100. */
const ANSWERS: Record<Kind, string[]> = {
  save: ['saved', 'unchanged', 'private', 'unreadable', 'needs-repair', 'failed', 'unknown'],
  delete: [
    'deleted',
    'missing',
    'private',
    'changed',
    'unreadable',
    'needs-repair',
    'failed',
    'unknown',
  ],
  clear: ['cleared', 'private', 'changed', 'unreadable', 'failed', 'unknown'],
  repair: ['repaired', 'not-needed', 'private', 'changed', 'unreadable', 'failed', 'unknown'],
  startFresh: ['started', 'not-needed', 'private', 'changed', 'failed'],
};

describe('the store of workflows, the file and the disk files together, against a model', () => {
  propertyAsync(
    'says what each change comes to as the model says, binds a change that deletes to the revision that it was asked with, keeps a copy of the file before it is written over and never writes over one, through any run of changes with failures',
    (random) => playRun(random, new Map()),
    { runs: 30 },
  );

  it('comes to every answer of every change with the seeds that it is given, so that the property above is about runs that come to something', async () => {
    const seen = new Map<string, number>();
    for (let seed = 1; seed <= 80; seed += 1) await playRun(new Random(seed), seen);
    const missing = Object.entries(ANSWERS).flatMap(([kind, answers]) =>
      answers
        .filter((answer) => !seen.has(`${kind}:${answer}`))
        .map((answer) => `${kind}:${answer}`),
    );
    expect(missing).toEqual([]);
  });
});

/** A change of a burst, as it was asked: what it is, how many changes of the mode and how many clears had been told of and asked by then, and its answer. */
interface Queued {
  ask: Ask;
  askEpoch: number;
  askClears: number;
  run: Promise<{ outcome: string }>;
}

/** What the burst went through: the mode when its first changes began, and after the write that waited, the clears that were asked, and whether a write was made to wait. */
interface Timeline {
  epoch1: number;
  epoch2: number;
  private1: boolean;
  private2: boolean;
  clears: number;
  hold: boolean;
}

interface Played {
  outcome: string;
  backupMade: boolean;
  made: boolean;
  /** The write that waited was asked, right before it was put in place, and refused: because a private session is on, or because the mode changed. */
  gate?: 'private' | 'mode';
}

/**
 * Plays the queue as the store does: each change in its turn, from the list that the ones before it left. A change that begins in a private session is `private`; one that was asked before the mode
 * changed, or before a clear, is `failed`; the others are decided from the list. The first one that writes is the one that waits, when a write is made to wait: it is asked again right before the file is
 * put in place, after the mode changed again, and the ones after it begin after that.
 */
function playQueue(
  model: Model,
  queued: ReadonlyArray<Pick<Queued, 'ask' | 'askEpoch' | 'askClears'>>,
  t: Timeline,
): { plans: Played[]; heldAt: number } {
  const plans: Played[] = [];
  let heldAt = -1;
  for (const [at, one] of queued.entries()) {
    const late = heldAt >= 0 && at > heldAt;
    if (late ? t.private2 : t.private1) {
      plans.push({ outcome: 'private', backupMade: false, made: false });
      continue;
    }
    const stale =
      (late ? t.epoch2 : t.epoch1) !== one.askEpoch ||
      (one.ask.kind !== 'clear' && t.clears !== one.askClears);
    if (stale) {
      plans.push({ outcome: 'failed', backupMade: false, made: false });
      continue;
    }
    const decision = decide(model, one.ask, 'none');
    if (decision.made && t.hold && heldAt < 0) {
      heldAt = at;
      if (t.private2) {
        plans.push({
          outcome: 'private',
          backupMade: decision.backupMade,
          made: false,
          gate: 'private',
        });
        continue;
      }
      if (t.epoch2 !== one.askEpoch) {
        plans.push({
          outcome: 'failed',
          backupMade: decision.backupMade,
          made: false,
          gate: 'mode',
        });
        continue;
      }
    }
    if (decision.made) decision.apply();
    plans.push({ outcome: decision.outcome, backupMade: decision.backupMade, made: decision.made });
  }
  return { plans, heldAt };
}

/**
 * One run of bursts: each is a few changes asked together, with changes of the mode told between the asks, and often a write that is made to wait for the file, with more changes of the mode told while
 * it waits. What each change comes to is what `playQueue` says.
 */
async function playBursts(random: Random, seen: Map<string, number>): Promise<void> {
  const fs = new FakeFs();
  const model = new Model();
  const initial = leftOutFile(random, { leave: random.chance(0.4) });
  model.list = initial.kept;
  model.dropped = initial.dropped;
  model.bytes = initial.text;
  fs.seed('workflows.json', initial.text);
  const { store, mode } = openStore(adapterOver(fs));
  model.look();
  let ids = numbersOf(store.view());
  let epoch = 0;
  let last = store.revision;
  const steps: string[] = [];
  const tell = (what: string): void => {
    store.modeChanged();
    epoch += 1;
    steps.push(what);
  };
  const flip = (): void => {
    if (random.chance(0.5)) {
      mode.isPrivate = !mode.isPrivate;
      tell(`the private session ${mode.isPrivate ? 'begins' : 'ends'}`);
    } else {
      mode.enabled = !mode.enabled;
      tell(`the switch is turned ${mode.enabled ? 'on' : 'off'}`);
    }
  };
  try {
    for (let round = 0; round < 10; round += 1) {
      // The mode mostly comes back between two bursts, as a private session ends and the switch is turned on again.
      if (mode.isPrivate && random.chance(0.7)) {
        mode.isPrivate = false;
        tell('the private session ends');
      }
      if (!mode.enabled && random.chance(0.7)) {
        mode.enabled = true;
        tell('the switch is turned on');
      }
      const before = fileText(fs);
      const queued: Queued[] = [];
      let clears = 0;
      for (let asks = random.int(1, 4); asks > 0; asks -= 1) {
        if (random.chance(0.35)) flip();
        const kind = random.pick<Kind>(['save', 'save', 'delete', 'delete', 'clear', 'repair']);
        const n = model.list.length > 0 && random.chance(0.8) ? random.pick(model.list) : 900;
        const way = random.pick(['current', 'current', 'behind', 'ahead']);
        const revision =
          way === 'current'
            ? store.revision
            : way === 'behind'
              ? store.revision - 1
              : store.revision + 1;
        const ask: Ask = { kind, n: kind === 'save' ? random.int(1, 12) : n, revision };
        if (kind === 'clear') clears += 1;
        steps.push(`ask ${kind} ${ask.n} rev=${revision} (${way})`);
        const target = ids.get(ask.n) ?? idOf(900);
        queued.push({
          ask,
          askEpoch: epoch,
          askClears: clears,
          run:
            kind === 'save'
              ? store.save(workflowOf(ask.n))
              : kind === 'delete'
                ? store.delete(target, revision)
                : kind === 'clear'
                  ? store.clear(revision)
                  : store.repair(revision),
        });
      }
      if (random.chance(0.35)) flip();
      const epoch1 = epoch;
      const private1 = mode.isPrivate;
      // Which change would be the first to write, when nothing changes while it waits.
      const dry = playQueue(model.clone(), queued, {
        epoch1,
        epoch2: epoch1,
        private1,
        private2: private1,
        clears,
        hold: true,
      });
      const hold = dry.heldAt >= 0 && random.chance(0.7) ? fs.hold('sync', '.tmp') : null;
      let reached = false;
      if (hold !== null) {
        void hold.reached.then(() => {
          reached = true;
        });
      }
      await flush();
      if (hold !== null) {
        expect(reached, 'the write that was to wait is waiting').toBe(true);
        for (let more = random.int(0, 2); more > 0; more -= 1) flip();
      }
      const timeline: Timeline = {
        epoch1,
        epoch2: epoch,
        private1,
        private2: mode.isPrivate,
        clears,
        hold: hold !== null,
      };
      hold?.release();
      const answers = await Promise.all(queued.map((one) => one.run));
      const played = playQueue(model, queued, timeline);
      expect(answers.map((one) => one.outcome)).toEqual(played.plans.map((one) => one.outcome));
      for (const [at, one] of queued.entries())
        count(seen, `${one.ask.kind}:${answers[at]?.outcome}`);
      for (const one of played.plans) {
        if (one.gate !== undefined) count(seen, `gate:${one.gate}`);
        if (one.backupMade) model.copies.push(before ?? '');
      }
      if (played.plans.some((one) => one.made)) {
        const after = fileText(fs);
        expect(namesIn(after)).toEqual(model.names());
        model.bytes = after;
      } else {
        expect(fileText(fs)).toBe(before);
      }
      checkFolder(fs, model);
      expect(store.revision).toBe(model.rev);
      expect(store.revision).toBeGreaterThanOrEqual(last);
      last = store.revision;
      const view = store.view();
      model.look();
      checkView(view, model);
      ids = numbersOf(view);
    }
  } catch (error) {
    throw new Error(`after: ${steps.slice(-10).join(' | ')}`, { cause: error });
  }
}

describe('the store of workflows, the file and the disk files together: a burst of changes while the mode changes, against a model', () => {
  propertyAsync(
    'judges each change of a burst when its turn comes, from the list that the ones before it left, does not make what was asked before the mode changed or before a clear, and puts nothing in place that was refused, whatever the mode does while a write waits',
    (random) => playBursts(random, new Map()),
    { runs: 30 },
  );

  it('comes to what a burst can come to with the seeds that it is given: a write that waits and is refused for a private session, and for a change of the mode, changes that fail, are private, and are bound to a revision', async () => {
    const seen = new Map<string, number>();
    for (let seed = 1; seed <= 80; seed += 1) await playBursts(new Random(seed), seen);
    const wanted = [
      'gate:private',
      'gate:mode',
      'save:saved',
      'save:failed',
      'save:private',
      'save:needs-repair',
      'delete:deleted',
      'delete:failed',
      'delete:changed',
      'delete:private',
      'clear:cleared',
      'clear:failed',
      'clear:changed',
      'repair:repaired',
      'repair:failed',
      'repair:changed',
    ];
    expect(wanted.filter((word) => !seen.has(word))).toEqual([]);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { emptyLearned, type LearnedFile } from '@shared/hive/extras/learned';
import { learnedCodec } from '@main/hive/extras/learned/codec';
import { LearnedService, type BrowserMemory } from '@main/hive/extras/learned/service';
import { SealedFile } from '@main/hive/extras/sealed/file';
import { SealedStore } from '@main/hive/extras/sealed/store';
import { MemoryWriteError } from '@main/memory/ports';
import { app, DAY, HOUR, mixed, NOTHING, NOW, outcome } from '../../../../support/learnedFixtures';
import { Draws, FakeCipher, FakeFiles, flush, gate } from '../support/fakes';

const DONE = { folded: 1, apps: 1, picks: 2, folders: 1, months: 0 };

function storeOver(files: FakeFiles, mode: { enabled: boolean; isPrivate: boolean }) {
  return new SealedStore<LearnedFile>({
    file: new SealedFile({
      codec: learnedCodec,
      files,
      cipher: new FakeCipher(),
      random: new Draws(3).random,
    }),
    empty: emptyLearned,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
  });
}

function setup(browser?: BrowserMemory) {
  const files = new FakeFiles();
  const mode = { enabled: true, isPrivate: false };
  const store = storeOver(files, mode);
  const clock = { now: NOW };
  const service = new LearnedService(store, {
    now: () => clock.now,
    ...(browser === undefined ? {} : { browser }),
  });
  /** Puts a document in the file, as the program would have kept it, and forgets that anything was written so far. */
  const holding = async (file: LearnedFile): Promise<void> => {
    await store.edit(() => ({ kind: 'write', next: file, result: undefined }));
    files.log.length = 0;
  };
  return { files, mode, store, clock, service, holding };
}

describe('LearnedService.tidy: what was learned is tidied', () => {
  it('folds and forgets what is old, keeps the result in the file, and tells what it did', async () => {
    const { service, store, files, mode, holding } = setup();
    await holding(mixed());
    expect(await service.tidy()).toEqual({ ok: true, did: DONE });
    const kept = store.view().value;
    expect(kept.outcomes.map((one) => one.id)).toEqual(['task-000001']);
    expect(kept.rollups).toHaveLength(1);
    expect(kept.apps.map((one) => one.key)).toEqual(['notes']);
    expect(kept.consolidatedAt).toBe(NOW);
    expect(kept.log.map((line) => [line.action, line.count])).toEqual([
      ['folded', 1],
      ['expired-apps', 1],
      ['expired-picks', 2],
      ['expired-folders', 1],
    ]);
    // What the file holds is what was kept: another store over the same files reads the same.
    expect(storeOver(files, mode).view().value).toEqual(kept);
    const shown = service.view();
    expect(shown.tidy).toEqual({ at: NOW, log: kept.log });
    expect(shown.outcomes.total).toBe(2);
  });

  it('is refused while learning is off and in a private session, and reads no file for it', async () => {
    const { service, files, mode } = setup();
    mode.enabled = false;
    expect(await service.tidy()).toEqual({ ok: false, reason: 'off' });
    mode.enabled = true;
    mode.isPrivate = true;
    expect(await service.tidy()).toEqual({ ok: false, reason: 'private' });
    expect(files.reads()).toBe(0);
    expect(files.writes()).toEqual([]);
  });

  it('makes no file for a user who learned nothing', async () => {
    const { service, files } = setup();
    expect(await service.tidy()).toEqual({ ok: true, did: NOTHING });
    expect(files.stored.size).toBe(0);
    expect(files.writes()).toEqual([]);
  });

  it('is one tidying for everybody who asks while it is under way', async () => {
    const { service, files, holding } = setup();
    await holding(mixed());
    const held = gate();
    files.plan('memory.bin', { wait: held.promise });
    const first = service.tidy();
    const second = service.tidy({ scheduled: true });
    expect(second).toBe(first);
    await flush();
    held.open();
    expect(await first).toEqual({ ok: true, did: DONE });
    expect(files.writes().filter((line) => line.startsWith('replaced'))).toHaveLength(1);
    // When it is over, the next is a tidying of its own.
    expect(await service.tidy()).toEqual({ ok: true, did: NOTHING });
  });

  it('writes nothing when it is asked again within a minute and has nothing to do, and writes the time when it is not', async () => {
    const { service, files, clock, holding } = setup();
    await holding(mixed());
    await service.tidy();
    files.log.length = 0;
    clock.now = NOW + 10_000;
    expect(await service.tidy()).toEqual({ ok: true, did: NOTHING });
    expect(files.writes()).toEqual([]);
    clock.now = NOW + HOUR;
    expect(await service.tidy()).toEqual({ ok: true, did: NOTHING });
    expect(files.writes().filter((line) => line.startsWith('replaced'))).toHaveLength(1);
  });

  it('does only what is due when it is the daily one, and asks whether it is due when its turn comes', async () => {
    const { service, files, clock, holding } = setup();
    await holding(mixed());
    expect(await service.tidy({ scheduled: true })).toEqual({ ok: true, did: DONE });
    files.log.length = 0;
    clock.now = NOW + 2 * HOUR;
    expect(service.tidyDue()).toBe(false);
    expect(await service.tidy({ scheduled: true })).toEqual({ ok: true, did: NOTHING });
    expect(files.writes()).toEqual([]);
    clock.now = NOW + DAY;
    expect(service.tidyDue()).toBe(true);
    expect(await service.tidy({ scheduled: true })).toEqual({ ok: true, did: NOTHING });
    expect(files.writes().filter((line) => line.startsWith('replaced'))).toHaveLength(1);
  });

  describe('what happens while it waits', () => {
    async function waiting() {
      const world = setup();
      await world.holding(mixed());
      // A write that is held: what is asked for after it waits for it.
      const held = gate();
      world.files.plan('memory.bin', { wait: held.promise });
      const earlier = world.service.recordOutcome(outcome(9), world.service.ticket());
      await flush();
      return { ...world, held, earlier };
    }

    it('is not made when something was forgotten after it was asked for, and what was forgotten stays forgotten', async () => {
      const { service, store, held, earlier } = await waiting();
      const tidying = service.tidy();
      const forgetting = service.forget('usage');
      held.open();
      await earlier;
      expect(await tidying).toEqual({ ok: false, reason: 'stale' });
      expect(await forgetting).toEqual({ ok: true });
      const kept = store.view().value;
      expect(kept.rollups).toEqual([]);
      expect(kept.apps).toEqual([]);
      expect(kept.log).toEqual([]);
    });

    it('is not made when learning is turned off after it was asked for', async () => {
      const { service, store, held, mode, earlier } = await waiting();
      const tidying = service.tidy();
      mode.enabled = false;
      held.open();
      await earlier;
      expect(await tidying).toEqual({ ok: false, reason: 'stale' });
      expect(store.view().value.rollups).toEqual([]);
    });

    it('does not put the file in place when a private session begins while it is being written', async () => {
      const { service, store, files, mode, holding } = setup();
      await holding(mixed());
      const held = gate();
      files.plan('memory.bin', { wait: held.promise });
      const tidying = service.tidy();
      await flush();
      mode.isPrivate = true;
      held.open();
      expect(await tidying).toEqual({ ok: false, reason: 'private' });
      mode.isPrivate = false;
      expect(store.view().value.rollups).toEqual([]);
    });
  });

  describe('when the file cannot be written', () => {
    it('says that it could not be, and shows what the file still holds', async () => {
      const { service, files, holding } = setup();
      await holding(mixed());
      files.plan('memory.bin', { fail: new Error('the disk is full') });
      expect(await service.tidy()).toEqual({ ok: false, reason: 'write-failed' });
      expect(service.view().problem).toBe('write-failed');
      expect(service.view().outcomes.recent).toHaveLength(2);
    });

    it('says that it is not known whether it was', async () => {
      const { service, files, holding } = setup();
      await holding(mixed());
      files.plan('memory.bin', {
        replaceThenFail: new MemoryWriteError('unknown-outcome', 'the move may have been made'),
      });
      expect(await service.tidy()).toEqual({ ok: false, reason: 'unknown-outcome' });
      expect(service.view().problem).toBe('unknown-outcome');
    });
  });

  it('says that an older copy of the file stands, in what it answers and in the view, until it can be removed', async () => {
    const { service, files, holding } = setup();
    files.staleError = new Error('another program has it open');
    await holding(mixed());
    expect(await service.tidy()).toEqual({ ok: true, did: DONE, leftover: true });
    expect(service.view().leftover).toBe(true);
    files.staleError = null;
    expect(service.view().leftover).toBe(false);
  });
});

describe('LearnedService.tidyDue: whether the daily tidying is due', () => {
  it('is not due while learning is off or in a private session, and nothing is read to say so', () => {
    const { service, files, mode } = setup();
    mode.enabled = false;
    expect(service.tidyDue()).toBe(false);
    mode.enabled = true;
    mode.isPrivate = true;
    expect(service.tidyDue()).toBe(false);
    expect(files.reads()).toBe(0);
  });

  it('is not due for what holds nothing, is due for what was never tidied, and is due again a day after', async () => {
    const { service, clock, holding } = setup();
    expect(service.tidyDue()).toBe(false);
    await holding(mixed());
    expect(service.tidyDue()).toBe(true);
    await service.tidy();
    expect(service.tidyDue()).toBe(false);
    clock.now = NOW + DAY - 1;
    expect(service.tidyDue()).toBe(false);
    clock.now = NOW + DAY;
    expect(service.tidyDue()).toBe(true);
  });
});

describe('LearnedService.forget: what is forgotten leaves nothing that says how much it was', () => {
  async function tidied() {
    const world = setup();
    await world.holding({
      ...mixed(),
      rollups: [],
      log: [{ at: NOW - 3 * DAY, action: 'expired-months', count: 2 }],
    });
    await world.service.tidy();
    return world;
  }
  const actions = (file: LearnedFile): string[] => file.log.map((line) => line.action);

  it('takes the totals and the lines about tasks with the tasks that are forgotten, and no other line', async () => {
    const { service, store } = await tidied();
    expect(await service.forget('outcomes')).toEqual({ ok: true });
    const kept = store.view().value;
    expect(kept.rollups).toEqual([]);
    expect(actions(kept)).toEqual(['expired-apps', 'expired-picks', 'expired-folders']);
  });

  it('takes the lines about the counters with the counters that are forgotten, and no other line', async () => {
    const { service, store } = await tidied();
    expect(await service.forget('usage')).toEqual({ ok: true });
    const kept = store.view().value;
    expect(actions(kept)).toEqual(['folded', 'expired-months']);
    expect(kept.rollups).toHaveLength(1);
    expect(kept.prefs).toHaveLength(1);
  });

  it('forgets the log when it is asked to, and the time of the tidying stays', async () => {
    const { service, store } = await tidied();
    expect(await service.forget('log')).toEqual({ ok: true });
    const kept = store.view().value;
    expect(kept.log).toEqual([]);
    expect(kept.consolidatedAt).toBe(NOW);
    expect(kept.rollups).toHaveLength(1);
    expect(kept.apps).toHaveLength(1);
  });

  it('forgets all of it, the time of the tidying with it', async () => {
    const { service, store } = await tidied();
    expect(await service.forget('all')).toEqual({ ok: true });
    expect(store.view().value).toEqual(emptyLearned());
  });

  it('follows the checklist of the Windows check: the list is cleared right after a tidying that wrote it, before its source data is forgotten, and forgetting the counters and the tasks after that leaves what was decided (c-docs 001230 F2)', async () => {
    const { service, store } = await tidied();
    expect(store.view().value.log.length).toBeGreaterThan(0);
    expect(await service.forget('log')).toEqual({ ok: true });
    expect(store.view().value.log).toEqual([]);
    expect(await service.forget('usage')).toEqual({ ok: true });
    expect(await service.forget('outcomes')).toEqual({ ok: true });
    const kept = store.view().value;
    expect(kept.log).toEqual([]);
    expect(kept.rollups).toEqual([]);
    expect(kept.outcomes).toEqual([]);
    expect(kept.apps).toEqual([]);
    expect(kept.prefs).toHaveLength(1);
  });
});

describe('what the tidying reads: never the memory that the user asked Beekeeper to keep', () => {
  it('asks the memory nothing when it tidies, when it is asked whether it is due, and when a task is kept; only a view that the page asked for does', async () => {
    const memory = {
      browserOf: vi.fn((name: string) => (name.includes('edge') ? 'Edge' : null)),
      state: vi.fn(() => 'unknown' as const),
      remember: vi.fn(() => Promise.resolve({ ok: true as const })),
    };
    const { service, holding } = setup(memory);
    await holding({ ...mixed(), apps: [...mixed().apps, app('microsoft edge', NOW - DAY)] });
    await service.recordOutcome(outcome(7), service.ticket());
    service.tidyDue();
    await service.tidy({ scheduled: true });
    await service.tidy();
    expect(memory.state).not.toHaveBeenCalled();
    expect(memory.browserOf).not.toHaveBeenCalled();
    expect(memory.remember).not.toHaveBeenCalled();
    service.view();
    expect(memory.state).toHaveBeenCalled();
  });
});

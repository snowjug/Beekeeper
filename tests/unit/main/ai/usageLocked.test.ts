/**
 * A request that is counted while the file of the count cannot be written (c-sec 5551e57 F3, P1): `record` dropped the count of a request that finished while a program had the file open, the reservation
 * of the request was let go, and the file that was read again held none of it, so that what was spent was spent again and the monthly limit did not hold. The count that could not be kept is kept in
 * memory, in the total that the limit is held to, until a write takes it (the next use of the meter, or a look by itself after a second, two, four, to half a minute), and is written once.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';
import type * as NodeFsPromises from 'node:fs/promises';
import { estimateCost, type ProviderInfo } from '@shared/ai/providers';
import {
  addUsage,
  emptyUsage,
  emptyUsageFile,
  hasStoredUsage,
  monthKeyOf,
  UsageFileSchema,
  type UsageCounts,
  type UsageFile,
} from '@shared/ai/usage';
import type { Logger } from '@shared/logger';
import { StoreLockedError } from '@shared/storeLocked';
import type { ChatRequest } from '@main/ai/chat';
import { AiError } from '@main/ai/errors';
import type { RunEvent } from '@main/ai/fallback';
import type { UsageStore } from '@main/ai/usageMeter';
import { property } from '../../support/property';
import { createFakeLogger } from '../commands/helpers';
import { FakeClock } from '../commands/productivity/fakes';
import { locks } from '../services/lockedFiles';

vi.mock('node:fs', async (original) => {
  const { faultyFs } = await import('../services/lockedFiles');
  return faultyFs(await original<typeof NodeFs>());
});
vi.mock('node:fs/promises', async (original) => {
  const { faultyFsPromises } = await import('../services/lockedFiles');
  return faultyFsPromises(await original<typeof NodeFsPromises>());
});

const { UsageMeter } = await import('@main/ai/usageMeter');
const { JsonStore } = await import('@main/services/jsonStore');

const NOW = new Date(2026, 11, 21, 12).getTime();
const MONTH = monthKeyOf(NOW);
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

function info(id: string, overrides: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    id,
    label: id.toUpperCase(),
    kind: 'openai-compatible',
    model: `${id}-model`,
    local: false,
    tier: 'balanced',
    capabilities: [],
    // $2 per million tokens in, $8 per million out
    price: { inputPerMillion: 2, outputPerMillion: 8 },
    ...overrides,
  };
}

const CLOUD = info('cloud');
const OTHER = info('other');
const LOCAL = info('local', { local: true, price: null });
const REQUEST: ChatRequest = { messages: [{ role: 'user', content: 'x'.repeat(400) }] };

/** What an earlier run could not write: one request of `CLOUD` of this month, $2. */
const OWED: UsageFile = {
  version: 1,
  months: {
    [MONTH]: {
      cloud: {
        requests: 1,
        inputTokens: 1_000_000,
        outputTokens: 0,
        costUsd: 2,
        unpricedRequests: 0,
      },
    },
  },
};

const quiet = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

/** A store whose file can be held by a program, as the document of the count is: while it is held a change is refused, and what stands for the document holds nothing. */
class HeldStore implements UsageStore {
  file: UsageFile = emptyUsageFile();
  held = false;
  /** The look says that the file cannot be read, though it can be: a program let go of it right after it. */
  looksHeld = false;
  updates = 0;
  looks: number[] = [];

  constructor(private readonly clock: () => number) {}

  get(): UsageFile {
    return this.held ? emptyUsageFile() : this.file;
  }

  update(mutate: (current: UsageFile) => UsageFile | void): UsageFile {
    if (this.held) throw new StoreLockedError();
    this.updates += 1;
    const result = mutate(this.file);
    if (result !== undefined) this.file = result;
    return this.file;
  }

  isReady(): boolean {
    this.looks.push(this.clock());
    return !this.held && !this.looksHeld;
  }
}

function setup(options: { limit?: number | null } = {}) {
  const clock = new FakeClock(NOW);
  const store = new HeldStore(() => clock.time);
  const logger = createFakeLogger();
  const limit = { value: options.limit === undefined ? null : options.limit };
  const meter = new UsageMeter({
    store,
    now: clock.now,
    limitUsd: () => limit.value,
    logger,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { clock, store, meter, logger, limit };
}

async function* events(list: readonly RunEvent[]): AsyncGenerator<RunEvent> {
  for (const event of list) yield await Promise.resolve(event);
}

async function drain(source: AsyncIterable<RunEvent>): Promise<void> {
  for await (const event of source) void event;
}

const provider = (i: ProviderInfo): RunEvent => ({ type: 'provider', info: i });
const text = (delta: string): RunEvent => ({ type: 'text', delta });
const usage = (inputTokens: number, outputTokens: number): RunEvent => ({
  type: 'usage',
  inputTokens,
  outputTokens,
});
const done: RunEvent = { type: 'done', reason: 'stop' };

function failure(run: () => void): AiError | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof AiError ? error : undefined;
  }
  return undefined;
}

describe('a request that finishes while the file of the count cannot be written', () => {
  it('is in the total at once, and in the file when it can be written, once: the cost is not spent again', async () => {
    const { meter, store } = setup({ limit: 10 });
    const run = meter.tally(REQUEST);
    run.admit(CLOUD);
    store.held = true;

    await drain(
      run.observe(events([provider(CLOUD), text('hi'), usage(1_000_000, 500_000), done])),
    );

    // $2 for what went in and $4 for what came out: it is in the total that the limit is held to, and nothing could be written.
    expect(meter.summary().total).toMatchObject({
      requests: 1,
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      costUsd: 6,
    });
    expect(store.file).toEqual(emptyUsageFile());
    store.held = false;

    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 6 });
    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 6 });
    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 6 });
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 2, costUsd: 8 });
    expect(meter.summary().total).toMatchObject({ requests: 2, costUsd: 8 });
  });

  it('holds the limit that it reaches: a cloud model is kept out for the money that was spent, while the file cannot be read and after it can', async () => {
    const { meter, store } = setup({ limit: 5 });
    const run = meter.tally(REQUEST);
    run.admit(CLOUD);
    store.held = true;
    await drain(
      run.observe(events([provider(CLOUD), text('hi'), usage(1_000_000, 500_000), done])),
    );

    // While the file cannot be read nothing is known of what was spent before: no model in the cloud is used.
    expect(failure(() => meter.assertAllowed(CLOUD))?.message).toMatch(/cannot be read right now/);
    store.held = false;

    const refused = failure(() => meter.assertAllowed(CLOUD));
    expect(refused).toMatchObject({ kind: 'budget' });
    expect(refused?.message).not.toMatch(/cannot be read right now/);
    expect(() => meter.assertAllowed(LOCAL)).not.toThrow();
    expect(meter.summary().remainingUsd).toBe(0);
  });

  it('is counted for what the limit is, with the money that was spent before it, though the file that stands for the document holds nothing', () => {
    const { meter, store } = setup({ limit: 7 });
    store.file = {
      version: 1,
      months: {
        [MONTH]: {
          cloud: { requests: 1, inputTokens: 1, outputTokens: 1, costUsd: 2, unpricedRequests: 0 },
        },
      },
    };
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    store.held = true;
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 500_000 });
    store.held = false;

    // $2 that was kept, $2 that was written, and $6 that could not be: $10, over a limit of $7, in one number of the total.
    expect(meter.summary().total.costUsd).toBe(10);
    expect(failure(() => meter.assertAllowed(CLOUD))).toMatchObject({ kind: 'budget' });
  });

  it('keeps the requests and the tokens of a model on this PC as well: they cost nothing, and they were made', () => {
    const { meter, store } = setup();
    store.held = true;
    meter.record(LOCAL, { inputTokens: 100, outputTokens: 50 });
    meter.record(LOCAL, { inputTokens: 10, outputTokens: 5 });

    expect(meter.summary().total).toMatchObject({
      requests: 2,
      inputTokens: 110,
      outputTokens: 55,
      costUsd: 0,
    });
    // What is kept is what Clear usage is for: the page offers it.
    expect(meter.summary().stored).toBe(true);
    store.held = false;

    expect(meter.summary().byProvider).toEqual([
      {
        id: 'local',
        counts: {
          requests: 2,
          inputTokens: 110,
          outputTokens: 55,
          costUsd: 0,
          unpricedRequests: 0,
        },
      },
    ]);
  });

  it('keeps the requests of each model apart, and of each month: a count is written to the month that it was made in', () => {
    const { meter, store, clock } = setup();
    store.held = true;
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    meter.record(OTHER, { inputTokens: 500_000, outputTokens: 0 });
    clock.jump(20 * 24 * 60 * MINUTE);
    const later = monthKeyOf(clock.time);
    meter.record(CLOUD, { inputTokens: 250_000, outputTokens: 0 });
    // This month is the later one: what was counted in the month before is not in it.
    expect(meter.summary()).toMatchObject({ month: later, total: { requests: 1, costUsd: 0.5 } });
    store.held = false;

    meter.prune();

    expect(later).not.toBe(MONTH);
    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
    expect(store.file.months[MONTH]?.['other']).toMatchObject({ requests: 1, costUsd: 1 });
    expect(store.file.months[later]?.['cloud']).toMatchObject({ requests: 1, costUsd: 0.5 });
  });

  it('does not make a request that a model of the cloud answers fail, and says in the log that it could not be counted yet', () => {
    const { meter, store, logger } = setup();
    store.held = true;

    expect(() => meter.record(CLOUD, { inputTokens: 1, outputTokens: 1 })).not.toThrow();

    expect(logger.warn).toHaveBeenCalled();
  });

  it('is counted for a store that says nothing of being ready: it refuses the change with the lock, and takes it later', () => {
    let held = true;
    const file = { value: emptyUsageFile() };
    const store: UsageStore = {
      get: () => (held ? emptyUsageFile() : file.value),
      update: (mutate) => {
        if (held) throw new StoreLockedError();
        const result = mutate(file.value);
        if (result !== undefined) file.value = result;
        return file.value;
      },
    };
    const clock = new FakeClock(NOW);
    const meter = new UsageMeter({
      store,
      now: clock.now,
      limitUsd: () => null,
      logger: quiet(),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    expect(meter.summary().total.costUsd).toBe(2);
    held = false;
    clock.advance(SECOND);

    expect(file.value.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
  });

  it('is told in the log, and does not make a use of the meter fail, when what was kept cannot be written for another reason than the lock, and is looked at again', () => {
    const clock = new FakeClock(NOW);
    const logger = createFakeLogger();
    const state = { updates: 0 };
    const store: UsageStore = {
      get: emptyUsageFile,
      update: () => {
        state.updates += 1;
        if (state.updates === 1) throw new StoreLockedError();
        throw new Error('the disk is full');
      },
    };
    const meter = new UsageMeter({
      store,
      now: clock.now,
      limitUsd: () => null,
      logger,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    logger.warn.mockClear();

    expect(() => meter.summary()).not.toThrow();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 2 });
    expect(clock.pending).toBe(1);
  });

  it.each([
    ['the lock', () => new StoreLockedError()],
    ['another failure', () => new Error('the disk is full')],
  ])(
    'holds the limit with what was kept, though the store that says nothing of being ready cannot take it again (%s)',
    (_name, refusal) => {
      const clock = new FakeClock(NOW);
      const state = { updates: 0 };
      const store: UsageStore = {
        get: emptyUsageFile,
        update: () => {
          state.updates += 1;
          throw state.updates === 1 ? new StoreLockedError() : refusal();
        },
      };
      const meter = new UsageMeter({
        store,
        now: clock.now,
        limitUsd: () => 1.5,
        logger: quiet(),
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
      });
      meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });

      expect(failure(() => meter.assertAllowed(CLOUD))).toMatchObject({ kind: 'budget' });
      expect(() => meter.assertAllowed(LOCAL)).not.toThrow();
    },
  );

  it('is not kept when the store fails for another reason, which is told as before, and nothing is looked for', () => {
    const clock = new FakeClock(NOW);
    const store: UsageStore = {
      get: emptyUsageFile,
      update: () => {
        throw new Error('the disk is full');
      },
    };
    const meter = new UsageMeter({
      store,
      now: clock.now,
      limitUsd: () => null,
      logger: quiet(),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    expect(() => meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 })).toThrow(
      'the disk is full',
    );

    expect(meter.summary().total.requests).toBe(0);
    expect(clock.pending).toBe(0);
  });
});

describe('the count that could not be written, until a write takes it', () => {
  it.each(['record', 'summary', 'prune', 'assertAllowed'] as const)(
    'is written by the next %s once the file can be written, with nobody waiting for a look',
    (use) => {
      const { meter, store, limit, clock } = setup();
      limit.value = 100;
      store.held = true;
      meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
      clock.jump(100); // not enough for the look that is waited for
      store.held = false;

      if (use === 'record') meter.record(LOCAL, { inputTokens: 1, outputTokens: 1 });
      else if (use === 'summary') meter.summary();
      else if (use === 'prune') meter.prune();
      else meter.assertAllowed(CLOUD);

      expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
      expect(clock.pending).toBe(0);
    },
  );

  it('is written by a look of the meter itself when the file can be written, though nothing is asked of the meter', () => {
    const { meter, store, clock } = setup();
    store.held = true;
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    expect(clock.remaining()).toEqual([SECOND]);
    clock.advance(1_500);
    store.held = false;

    clock.advance(2 * SECOND);

    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
    expect(store.updates).toBe(1);
    expect(clock.pending).toBe(0);
  });

  it('looks after a second, then as late again each time, to half a minute, and no more than six times a minute, for an hour', () => {
    const { meter, store, clock } = setup();
    store.held = true;
    meter.record(CLOUD, { inputTokens: 1, outputTokens: 1 });
    const waits: number[] = [];
    for (let look = 0; look < 8; look += 1) {
      waits.push(...clock.remaining());
      clock.advance(clock.remaining()[0] ?? 0);
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 30, 30, 30].map((seconds) => seconds * SECOND));

    store.looks.length = 0;
    clock.advance(60 * MINUTE);
    for (const from of store.looks) {
      expect(
        store.looks.filter((at) => at >= from && at < from + MINUTE).length,
      ).toBeLessThanOrEqual(6);
    }
    expect(store.looks.length).toBeGreaterThan(100);
  });

  it('is not looked for when nothing was kept, or when what was kept was written', () => {
    const { meter, store, clock } = setup();
    meter.record(CLOUD, { inputTokens: 1, outputTokens: 1 });
    expect(clock.pending).toBe(0);

    store.held = true;
    meter.record(CLOUD, { inputTokens: 1, outputTokens: 1 });
    expect(clock.pending).toBe(1);
    store.held = false;
    meter.record(CLOUD, { inputTokens: 1, outputTokens: 1 });

    expect(clock.pending).toBe(0);
    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 3 });
  });

  it('is forgotten by a clear that the file can take, and a clear that it cannot take is refused and forgets none of it', () => {
    const { meter, store, clock } = setup();
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    store.held = true;
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });

    expect(() => meter.clear()).toThrow(StoreLockedError);
    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 2 });
    store.held = false;
    expect(meter.summary().total).toMatchObject({ requests: 2, costUsd: 4 });

    store.held = true;
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    store.held = false;
    meter.clear();

    expect(meter.summary().total).toEqual(emptyUsage());
    expect(store.file).toEqual(emptyUsageFile());
    expect(clock.pending).toBe(0);
    clock.advance(10 * MINUTE);
    expect(store.file).toEqual(emptyUsageFile());
  });
});

describe('the count of what was spent, on the store of the program, held at the start', () => {
  let dir: string;
  const open = (filePath: string, options: { retryMs?: number } = {}) =>
    new JsonStore<UsageFile>({
      filePath,
      defaults: emptyUsageFile,
      parse: (raw) => UsageFileSchema.parse(raw),
      logger: quiet(),
      ...options,
    });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    dir = mkdtempSync(join(tmpdir(), 'beekeeper-usage-held-'));
    locks.reset();
    vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
  });

  afterEach(() => {
    locks.reset();
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('holds a request that was let in with no limit set, and is in the total with what the file holds once, when the program lets go', async () => {
    const filePath = join(dir, 'usage.json');
    const kept: UsageFile = {
      version: 1,
      months: {
        [MONTH]: {
          cloud: {
            requests: 3,
            inputTokens: 10,
            outputTokens: 10,
            costUsd: 2,
            unpricedRequests: 0,
          },
        },
      },
    };
    writeFileSync(filePath, JSON.stringify(kept));
    locks.hold('usage.json', ['read']);
    const store = open(filePath);
    const clock = new FakeClock(NOW);
    const meter = new UsageMeter({
      store,
      now: () => NOW,
      limitUsd: () => null,
      logger: quiet(),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    // No limit is set: a model in the cloud is let in, as it always was, and its request is counted when it ends.
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 2 });
    locks.release();
    vi.setSystemTime(Date.now() + 300);

    expect(meter.summary().total).toMatchObject({ requests: 4, costUsd: 4 });
    expect(await store.flush()).toBe(true);
    const onDisk = UsageFileSchema.parse(JSON.parse(readFileSync(filePath, 'utf8')));
    expect(onDisk.months[MONTH]?.['cloud']).toMatchObject({ requests: 4, costUsd: 4 });
    expect(meter.summary().total).toMatchObject({ requests: 4, costUsd: 4 });
  });

  // c-sec 192847 F2 [P1]: the end of the program does not write to a file that a program holds, and what was counted meanwhile was only in memory.
  it('is counted again at the next start when the program ended while a program held the file of the count: what could not be written is left in a file of its own, and the new meter holds the limit with it', async () => {
    const filePath = join(dir, 'usage.json');
    const leftPath = join(dir, 'usage.unsaved.json');
    const kept: UsageFile = {
      version: 1,
      months: {
        [MONTH]: {
          cloud: {
            requests: 3,
            inputTokens: 10,
            outputTokens: 10,
            costUsd: 2,
            unpricedRequests: 0,
          },
        },
      },
    };
    writeFileSync(filePath, JSON.stringify(kept));
    locks.hold('usage.json', ['read']);
    const clock = new FakeClock(NOW);
    const store = open(filePath);
    const leftover = open(leftPath);
    const meter = new UsageMeter({
      store,
      leftover,
      now: () => NOW,
      limitUsd: () => null,
      logger: quiet(),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });

    // The end of the program writes what the stores hold back: the file of the count is held, and is left as it is; the file of its own takes what is owed.
    store.flushSync();
    leftover.flushSync();
    locks.release();
    const owed = UsageFileSchema.parse(JSON.parse(readFileSync(leftPath, 'utf8')));
    expect(owed.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
    const counted = UsageFileSchema.parse(JSON.parse(readFileSync(filePath, 'utf8')));
    expect(counted.months[MONTH]?.['cloud']).toMatchObject({ requests: 3, costUsd: 2 });

    // The next start: the program has let go of the file, and the limit is held with the request that could not be written.
    const nextStore = open(filePath);
    const nextLeftover = open(leftPath);
    const next = new UsageMeter({
      store: nextStore,
      leftover: nextLeftover,
      now: () => NOW,
      limitUsd: () => 4,
      logger: quiet(),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    expect(next.summary().total).toMatchObject({ requests: 4, costUsd: 4 });
    expect(failure(() => next.assertAllowed(CLOUD))).toMatchObject({ kind: 'budget' });
    // Nothing is owed any more once the file of the count has it on the disk.
    await vi.waitFor(() => expect(hasStoredUsage(nextLeftover.get())).toBe(false));
    nextStore.flushSync();
    nextLeftover.flushSync();
    const written = UsageFileSchema.parse(JSON.parse(readFileSync(filePath, 'utf8')));
    expect(written.months[MONTH]?.['cloud']).toMatchObject({ requests: 4, costUsd: 4 });
  });

  // c-adv 044752 F2, c-sec 040317 F2, c-win 044244 F2 [P1]: a write of the file of the count that did not reach the disk lost what had been taken out of the file of its own.
  it('does not lose what is owed when a program holds the file of the count at the rename: the end of the program leaves it in the file of its own, and the next start counts it', async () => {
    const filePath = join(dir, 'usage.json');
    const leftPath = join(dir, 'usage.unsaved.json');
    const owed: UsageFile = {
      version: 1,
      months: {
        [MONTH]: {
          cloud: {
            requests: 1,
            inputTokens: 1_000_000,
            outputTokens: 0,
            costUsd: 2,
            unpricedRequests: 0,
          },
        },
      },
    };
    writeFileSync(leftPath, JSON.stringify(owed));
    // The file of the count is there, and a program holds it: a rename over it fails.
    writeFileSync(filePath, JSON.stringify({ version: 1, months: {} }));
    locks.hold('usage.json', ['rename']);
    const clock = new FakeClock(NOW);
    const meterOn = (store: UsageStore, leftover: UsageStore) =>
      new UsageMeter({
        store,
        leftover,
        now: () => NOW,
        limitUsd: () => 1,
        logger: quiet(),
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
      });
    const store = open(filePath);
    const leftover = open(leftPath);
    const meter = meterOn(store, leftover);
    expect(meter.summary().total.costUsd).toBe(2);
    expect(await store.flush()).toBe(false);

    // The end of the program writes what the stores hold back.
    store.flushSync();
    leftover.flushSync();
    expect(UsageFileSchema.parse(JSON.parse(readFileSync(leftPath, 'utf8')))).toEqual(owed);

    locks.release();
    const next = meterOn(open(filePath), open(leftPath));
    expect(next.summary().total.costUsd).toBe(2);
    expect(failure(() => next.assertAllowed(CLOUD))).toMatchObject({ kind: 'budget' });
  });

  /** A run of the program over the two files, made as `app.ts` makes it. `end` does what `app.ts` does at the end of the program, then lets the writes under way (which the end of a process cuts off) finish. */
  function start(limit: number | null = null) {
    const clock = new FakeClock(NOW);
    const store = open(join(dir, 'usage.json'), { retryMs: MINUTE });
    const leftover = open(join(dir, 'usage.unsaved.json'), { retryMs: MINUTE });
    const meter = new UsageMeter({
      store,
      leftover,
      now: () => NOW,
      limitUsd: () => limit,
      logger: quiet(),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    const end = async () => {
      store.flushSync();
      leftover.flushSync();
      await store.flush();
      await leftover.flush();
    };
    return { clock, store, leftover, meter, end };
  }

  const inFileOfCount = () =>
    UsageFileSchema.parse(JSON.parse(readFileSync(join(dir, 'usage.json'), 'utf8'))).months[
      MONTH
    ]?.['cloud'];

  // c-adv, c-cor, c-sec, c-win F1 [P1]: a program that lets the file of the count be read and not replaced refuses only the write, after the count was taken, and what was newly counted was not in the file of
  // its own then: it was lost with the program, and spent again.
  it.each([
    ['nothing owed from before', undefined],
    ['a request that an earlier run left owed', OWED],
  ])(
    'keeps a request that is counted while the file of the count cannot be replaced, with %s: the next start counts it, and once',
    async (_, left) => {
      writeFileSync(join(dir, 'usage.json'), JSON.stringify(emptyUsageFile()));
      if (left !== undefined) writeFileSync(join(dir, 'usage.unsaved.json'), JSON.stringify(left));
      const requests = left === undefined ? 1 : 2;
      const spent = { requests, costUsd: 2 * requests };
      locks.hold('usage.json', ['rename']);

      // The program ends as soon as the request is counted, before the write of the file of the count has failed.
      const first = start();
      first.meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
      await first.end();

      const second = start(spent.costUsd);
      expect(second.meter.summary().total).toMatchObject(spent);
      expect(failure(() => second.meter.assertAllowed(CLOUD))).toMatchObject({ kind: 'budget' });
      await second.end();

      locks.release();
      const third = start();
      expect(third.meter.summary().total).toMatchObject(spent);
      await vi.waitFor(() => expect(hasStoredUsage(third.leftover.get())).toBe(false));
      await third.end();
      expect(inFileOfCount()).toMatchObject(spent);
      expect(start().meter.summary().total).toMatchObject(spent);
    },
  );

  it('takes a newly counted request out of the file of its own once a look of the meter has it in the file of the count, and counts it once', async () => {
    writeFileSync(join(dir, 'usage.json'), JSON.stringify(emptyUsageFile()));
    locks.hold('usage.json', ['rename']);
    const run = start();
    run.meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    expect(await run.store.flush()).toBe(false);
    expect(run.leftover.get().months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });

    locks.release();
    run.clock.advance(MINUTE);
    await vi.waitFor(() => expect(hasStoredUsage(run.leftover.get())).toBe(false));
    await run.end();

    expect(inFileOfCount()).toMatchObject({ requests: 1, costUsd: 2 });
    expect(start().meter.summary().total).toMatchObject({ requests: 1, costUsd: 2 });
  });
});

// c-sec 192847 F2 [P1]: what could not be written because a program held the file was kept in memory only, so the end of the program lost it, and the next start spent what had been spent again.
describe('the count that could not be written, when the program ends before it can be', () => {
  /** A meter over a file of the count and a file of its own, either of which a program may hold; `left` is what an earlier run left in the file of its own. */
  function withLeftover(
    options: { limit?: number; left?: UsageFile; held?: boolean; leftHeld?: boolean } = {},
  ) {
    const clock = new FakeClock(NOW);
    const store = new HeldStore(() => clock.time);
    const leftover = new HeldStore(() => clock.time);
    if (options.left !== undefined) leftover.file = options.left;
    store.held = options.held ?? false;
    leftover.held = options.leftHeld ?? false;
    const logger = createFakeLogger();
    const meter = new UsageMeter({
      store,
      leftover,
      now: clock.now,
      limitUsd: () => options.limit ?? null,
      logger,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    return { clock, store, leftover, logger, meter };
  }

  it('keeps it in the file of its own as well, for each month and provider, as it is kept in memory', () => {
    const { meter, store, leftover } = withLeftover({ held: true });

    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    meter.record(OTHER, { inputTokens: 500_000, outputTokens: 0 });
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });

    expect(leftover.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 2, costUsd: 4 });
    expect(leftover.file.months[MONTH]?.['other']).toMatchObject({ requests: 1, costUsd: 1 });
    expect(Object.keys(store.file.months)).toEqual([]);
  });

  it('takes it out of the file of its own when the file of the count has it: nothing is owed twice', () => {
    const { meter, store, leftover } = withLeftover({ held: true });
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    store.held = false;

    meter.summary();

    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
    expect(hasStoredUsage(leftover.file)).toBe(false);
  });

  it('takes it out of the file of its own when the next request is counted with it: the write of the file of the count has what was kept in it, and it is not owed any more', () => {
    const { meter, store, leftover } = withLeftover({ held: true });
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    expect(hasStoredUsage(leftover.file)).toBe(true);
    store.held = false;

    meter.record(OTHER, { inputTokens: 500_000, outputTokens: 0 });

    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
    expect(store.file.months[MONTH]?.['other']).toMatchObject({ requests: 1, costUsd: 1 });
    expect(hasStoredUsage(leftover.file)).toBe(false);
  });

  it('counts what an earlier run left, at once, in the total and in the limit, and writes it to the file of the count once', () => {
    const { meter, store, leftover } = withLeftover({ left: OWED, limit: 2 });

    expect(failure(() => meter.assertAllowed(CLOUD))?.kind).toBe('budget');
    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 2 });
    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 2 });

    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
    expect(hasStoredUsage(leftover.file)).toBe(false);
  });

  it('counts it while the file of the count is held, and writes it by a look of the meter itself when that can be written, though nothing is asked of the meter', () => {
    const { meter, store, leftover, clock } = withLeftover({ left: OWED, held: true });

    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 2 });
    expect(Object.keys(store.file.months)).toEqual([]);
    store.held = false;
    clock.advance(1_100);

    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
    expect(hasStoredUsage(leftover.file)).toBe(false);
    expect(clock.pending).toBe(0);
  });

  it('takes what an earlier run left once the file of its own can be read, when a program held that one at the start', () => {
    const { meter, leftover } = withLeftover({ left: OWED, leftHeld: true });
    expect(meter.summary().total.requests).toBe(0);

    leftover.held = false;

    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 2 });
  });

  it('does not make a file of its own for nothing: no change goes to it while the file of the count takes every count, nor for a clear', () => {
    const { meter, leftover } = withLeftover();

    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    meter.record(OTHER, { inputTokens: 500_000, outputTokens: 0 });
    meter.summary();
    meter.clear();

    expect(leftover.updates).toBe(0);
  });

  it('forgets it in the file of its own as well, when the file of the count takes a clear', () => {
    const { meter, store, leftover } = withLeftover({ held: true });
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    store.held = false;

    meter.clear();

    expect(hasStoredUsage(leftover.file)).toBe(false);
    expect(meter.summary().stored).toBe(false);
  });

  it('goes on with the count in memory, as it did, when the file of its own is held as well', () => {
    const { meter, store, leftover, logger } = withLeftover({ held: true, leftHeld: true });

    expect(() => meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 })).not.toThrow();

    // The file of the count being held is told, and the file of its own being held is not told again: it is the same count.
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 2 });
    expect(leftover.updates).toBe(0);
    store.held = false;
    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 2 });
    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
  });

  it('tells it, and goes on, when the file of its own fails for another reason than the lock', () => {
    const { meter, leftover, logger } = withLeftover({ held: true });
    leftover.update = () => {
      throw new Error('the disk is full');
    };

    expect(() => meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 })).not.toThrow();

    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 2 });
    expect(logger.warn).toHaveBeenCalledWith(
      'What could not be counted yet could not be kept in a file of its own either',
      expect.anything(),
    );
  });

  it('keeps a provider whose id is "__proto__" or "constructor" in the file of its own, as the file of the count keeps it', () => {
    const { meter, leftover } = withLeftover({ held: true });

    meter.record(info('__proto__'), { inputTokens: 1_000_000, outputTokens: 0 });
    meter.record(info('constructor'), { inputTokens: 1_000_000, outputTokens: 0 });

    const providers = leftover.file.months[MONTH] ?? {};
    expect(Object.keys(providers).sort()).toEqual(['__proto__', 'constructor']);
    expect(Object.getOwnPropertyDescriptor(providers, '__proto__')?.value).toMatchObject({
      requests: 1,
    });
  });

  // c-adv 044752 F3, c-sec 040317 F1, c-win 044244 F1 [P1]: what an earlier run could not write was not counted against the limit while the file that holds it could not be read.
  it('lets no model of the cloud in while the file of its own cannot be read and a limit is set, since what an earlier run could not write is spent too', () => {
    const { meter, leftover } = withLeftover({ left: OWED, leftHeld: true, limit: 10 });

    const refused = failure(() => meter.assertAllowed(CLOUD));
    expect(refused).toMatchObject({ kind: 'budget' });
    expect(refused?.message).toContain('cannot be read');
    expect(failure(() => meter.reserve(CLOUD, REQUEST))).toMatchObject({ kind: 'budget' });
    expect(() => meter.assertAllowed(LOCAL)).not.toThrow();

    leftover.held = false;
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
  });

  it('lets a model of the cloud in while the file of its own cannot be read when no limit is set', () => {
    const { meter } = withLeftover({ left: OWED, leftHeld: true });

    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
    expect(meter.reserve(CLOUD, REQUEST)).toBeNull();
  });

  it('never writes the file of its own before what it holds was taken, though the program lets go of it between the look and the write', () => {
    const { meter, leftover } = withLeftover({ left: OWED, leftHeld: true, held: true });
    // The program lets go of the file right after the meter looked: a write would go through, and take what an earlier run left with it.
    leftover.held = false;
    leftover.looksHeld = true;

    meter.record(CLOUD, { inputTokens: 500_000, outputTokens: 0 });

    expect(leftover.file).toEqual(OWED);
  });

  // c-adv 044752 F4 [P1]: a request that was counted after the file of its own could be read, and before anything else looked, wrote over what an earlier run had left in it.
  it('takes what an earlier run left before it writes the file of its own, though nothing was asked of the meter since that file could be read', () => {
    const { meter, store, leftover } = withLeftover({ left: OWED, leftHeld: true });
    leftover.held = false;

    meter.record(CLOUD, { inputTokens: 500_000, outputTokens: 0 });

    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 2, costUsd: 3 });
    expect(meter.summary().total).toMatchObject({ requests: 2, costUsd: 3 });
    expect(hasStoredUsage(leftover.file)).toBe(false);
  });

  it('keeps what an earlier run left with the new count when the file of the count is held as that file can first be read', () => {
    const { meter, leftover } = withLeftover({ left: OWED, leftHeld: true, held: true });
    leftover.held = false;

    meter.record(CLOUD, { inputTokens: 500_000, outputTokens: 0 });

    expect(leftover.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 2, costUsd: 3 });
  });

  // c-adv 044752 F5, c-cor 042546 F1 [P1]: a clear was answered as done while what an earlier run left could not be read, and came back when it could.
  it('refuses a clear while the file of its own cannot be read, and forgets nothing: what it holds would come back', () => {
    const { meter, store, leftover } = withLeftover({ left: OWED, leftHeld: true });
    meter.record(OTHER, { inputTokens: 500_000, outputTokens: 0 });

    expect(() => meter.clear()).toThrow(StoreLockedError);
    expect(store.file.months[MONTH]?.['other']).toMatchObject({ requests: 1 });
    expect(leftover.file).toEqual(OWED);

    leftover.held = false;
    meter.clear();
    expect(meter.summary().total.requests).toBe(0);
    expect(hasStoredUsage(leftover.file)).toBe(false);
  });

  /** A file of the count whose writes may not reach the disk: a change is taken in memory, and `flush` says whether it is on the disk. */
  class SlowDisk extends HeldStore {
    reaches = true;
    flushes = 0;

    flush(): Promise<boolean> {
      this.flushes += 1;
      return Promise.resolve(this.reaches);
    }
  }

  const written = (): Promise<unknown> => new Promise((resolve) => setImmediate(resolve));

  // c-adv 044752 F2, c-sec 040317 F2, c-win 044244 F2 [P1]: the debt was taken out of the file of its own as soon as the document of the count had it in memory.
  it('keeps it in the file of its own until the file of the count has it on the disk, and looks again, as late again each time, until it has', async () => {
    const clock = new FakeClock(NOW);
    const store = new SlowDisk(() => clock.time);
    const leftover = new HeldStore(() => clock.time);
    const meter = new UsageMeter({
      store,
      leftover,
      now: clock.now,
      limitUsd: () => null,
      logger: createFakeLogger(),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    store.held = true;
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    store.held = false;
    store.reaches = false;

    clock.advance(1_000);
    await written();
    expect(store.flushes).toBe(1);
    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
    expect(leftover.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
    // The next look is two seconds later, not one: the waits grow while the disk does not take it.
    clock.advance(1_000);
    await written();
    expect(store.flushes).toBe(1);
    clock.advance(1_000);
    await written();
    expect(store.flushes).toBe(2);

    // A request that cannot be written meanwhile is owed with what is not known to be on the disk, and none of it twice.
    store.held = true;
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    expect(leftover.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 2, costUsd: 4 });

    store.held = false;
    store.reaches = true;
    clock.advance(60_000);
    await written();
    expect(store.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 2, costUsd: 4 });
    expect(hasStoredUsage(leftover.file)).toBe(false);
    expect(meter.summary().total).toMatchObject({ requests: 2, costUsd: 4 });
    expect(clock.pending).toBe(0);
  });

  it('looks at a disk that did not take it by itself, though the last use of the meter was a request that was counted', async () => {
    const clock = new FakeClock(NOW);
    const store = new SlowDisk(() => clock.time);
    const leftover = new HeldStore(() => clock.time);
    leftover.file = OWED;
    store.reaches = false;
    const meter = new UsageMeter({
      store,
      leftover,
      now: clock.now,
      limitUsd: () => null,
      logger: createFakeLogger(),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    await written();
    // The disk has neither what was owed nor what was just counted: the file of its own holds both.
    expect(leftover.file).toEqual({
      version: 1,
      months: {
        [MONTH]: {
          cloud: {
            requests: 2,
            inputTokens: 2_000_000,
            outputTokens: 0,
            costUsd: 4,
            unpricedRequests: 0,
          },
        },
      },
    });

    store.reaches = true;
    clock.advance(60_000);
    await written();
    expect(hasStoredUsage(leftover.file)).toBe(false);
    expect(clock.pending).toBe(0);
  });

  it('puts a newly counted request that the disk has not taken in the file of its own as soon as that can be read, when a program held it at the count', async () => {
    const clock = new FakeClock(NOW);
    const store = new SlowDisk(() => clock.time);
    const leftover = new HeldStore(() => clock.time);
    store.reaches = false;
    leftover.held = true;
    const meter = new UsageMeter({
      store,
      leftover,
      now: clock.now,
      limitUsd: () => null,
      logger: createFakeLogger(),
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    await written();
    expect(leftover.updates).toBe(0);

    leftover.held = false;
    clock.advance(1_000);
    await written();

    expect(leftover.file.months[MONTH]?.['cloud']).toMatchObject({ requests: 1, costUsd: 2 });
  });
});

/**
 * The model: requests of a model of the cloud and of one on this PC are counted, the file is held and let go of, the clock moves (and with it the looks of the meter), the usage is read, cleared and
 * pruned, in any order. What the meter says is what the model says at every step (the total of every request that was counted since the last clear, whether the file could take it or not), and when
 * the file is let go of and the clock has moved for half a minute, the file holds all of it, once.
 */
describe('the count, whatever the order of the requests, the locks, the looks and the clears', () => {
  property(
    'is what the model says it is, and is written once',
    (random) => {
      const { meter, store, clock } = setup();
      const providers = [CLOUD, OTHER, LOCAL];
      const expected = new Map<string, UsageCounts>();
      const sum = (): UsageCounts =>
        [...expected.values()].reduce((total, counts) => addUsage(total, counts), emptyUsage());
      const checkTotals = (): void => {
        const summary = meter.summary();
        const total = sum();
        expect(summary.total.requests).toBe(total.requests);
        expect(summary.total.inputTokens).toBe(total.inputTokens);
        expect(summary.total.outputTokens).toBe(total.outputTokens);
        expect(summary.total.costUsd).toBeCloseTo(total.costUsd, 9);
        for (const [id, counts] of expected) {
          const shown = summary.byProvider.find((entry) => entry.id === id)?.counts;
          expect(shown?.requests).toBe(counts.requests);
          expect(shown?.costUsd).toBeCloseTo(counts.costUsd, 9);
        }
      };

      for (let step = 0; step < 40; step += 1) {
        const op = random.pick([
          'record',
          'record',
          'hold',
          'let-go',
          'wait',
          'read',
          'prune',
          'clear',
        ]);
        switch (op) {
          case 'record': {
            const used = random.pick(providers);
            const inputTokens = random.int(1, 400) * 1_000;
            const outputTokens = random.int(0, 400) * 1_000;
            meter.record(used, { inputTokens, outputTokens });
            const delta: UsageCounts = {
              requests: 1,
              inputTokens,
              outputTokens,
              costUsd: estimateCost(used, inputTokens, outputTokens) ?? 0,
              unpricedRequests: 0,
            };
            expected.set(used.id, addUsage(expected.get(used.id) ?? emptyUsage(), delta));
            break;
          }
          case 'hold':
            store.held = true;
            break;
          case 'let-go':
            store.held = false;
            break;
          case 'wait':
            clock.advance(random.int(1, 40) * SECOND);
            break;
          case 'read':
            // While the file is held the document that stands for it holds nothing of what was written before: only what was kept is seen.
            if (!store.held) checkTotals();
            break;
          case 'prune':
            meter.prune();
            break;
          case 'clear': {
            if (store.held) {
              expect(() => meter.clear()).toThrow(StoreLockedError);
            } else {
              meter.clear();
              expected.clear();
            }
            break;
          }
        }
      }

      store.held = false;
      checkTotals();
      clock.advance(40 * SECOND);
      expect(clock.pending).toBe(0);
      const month = store.file.months[MONTH] ?? {};
      const written = Object.values(month).reduce(
        (total, counts) => addUsage(total, counts),
        emptyUsage(),
      );
      const total = sum();
      expect(written.requests).toBe(total.requests);
      expect(written.inputTokens).toBe(total.inputTokens);
      expect(written.costUsd).toBeCloseTo(total.costUsd, 9);
    },
    { runs: 60 },
  );
});

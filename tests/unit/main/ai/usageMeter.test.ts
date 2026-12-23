import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { LlmProviderSchema } from '@shared/ai/settings';
import type { ProviderInfo } from '@shared/ai/providers';
import { emptyUsageFile, UsageFileSchema, type UsageFile } from '@shared/ai/usage';
import type { ChatProvider, ChatRequest } from '@main/ai/chat';
import { AiError, type AiErrorKind } from '@main/ai/errors';
import {
  describeFallback,
  requestForProvider,
  streamWithFallback,
  type RunEvent,
} from '@main/ai/fallback';
import { createWireProvider } from '@main/ai/openaiWire';
import {
  estimateInputTokens,
  estimateTokens,
  UsageMeter,
  type CountedUsage,
  type UsageStore,
} from '@main/ai/usageMeter';
import { JsonStore } from '@main/services/jsonStore';
import { property } from '../../support/property';

const DEC_18 = new Date(2026, 11, 18, 12).getTime();
const DEC_31 = new Date(2026, 11, 31, 23, 30).getTime();
const JAN_01 = new Date(2027, 0, 1, 0, 30).getTime();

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
const LOCAL = info('local', { local: true, price: null });
const NO_PRICE = info('noprice', { price: null });

class MemoryStore implements UsageStore {
  file: UsageFile = emptyUsageFile();
  updates = 0;
  get(): UsageFile {
    return this.file;
  }
  update(mutate: (current: UsageFile) => UsageFile | void): UsageFile {
    this.updates += 1;
    const result = mutate(this.file);
    if (result !== undefined) this.file = result;
    return this.file;
  }
}

function setup(limit: number | null = null, start = DEC_18) {
  const store = new MemoryStore();
  const clock = { time: start };
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const limitUsd = { value: limit };
  const meter = new UsageMeter({
    store,
    now: () => clock.time,
    limitUsd: () => limitUsd.value,
    logger,
  });
  return { meter, store, clock, logger, limitUsd };
}

const REQUEST: ChatRequest = { messages: [{ role: 'user', content: 'x'.repeat(400) }] };

async function* events(list: readonly RunEvent[]): AsyncGenerator<RunEvent> {
  for (const event of list) yield await Promise.resolve(event);
}

async function drain(source: AsyncIterable<RunEvent>): Promise<RunEvent[]> {
  const seen: RunEvent[] = [];
  for await (const event of source) seen.push(event);
  return seen;
}

const provider = (i: ProviderInfo): RunEvent => ({ type: 'provider', info: i });
const text = (delta: string): RunEvent => ({ type: 'text', delta });
const usage = (inputTokens: number, outputTokens: number): RunEvent => ({
  type: 'usage',
  inputTokens,
  outputTokens,
});
const withheld = (characters: number): RunEvent => ({ type: 'withheld', characters });
const done: RunEvent = { type: 'done', reason: 'stop' };

// AG-16: what the meter counted for a run is told to whoever asked, request by request, so that what a task used is the very figure that the page of spending shows.
describe('telling what a run was counted for', () => {
  const told = () => {
    const list: CountedUsage[] = [];
    return { list, hook: (counted: CountedUsage) => list.push(counted) };
  };

  it('tells the tokens and the cost of each provider that was counted, as they were counted', async () => {
    const { meter } = setup();
    const { list, hook } = told();
    await drain(
      meter
        .tally(REQUEST, hook)
        .observe(events([provider(CLOUD), text('hi'), usage(1_000, 500), done])),
    );
    // $2 per million in, $8 per million out.
    expect(list).toEqual([{ inputTokens: 1_000, outputTokens: 500, costUsd: 0.006 }]);
    expect(meter.summary().total).toMatchObject({
      requests: 1,
      inputTokens: 1_000,
      outputTokens: 500,
    });
  });

  it('tells what it estimated when the provider did not say, nothing for a model on this PC, and no cost for a model with no price', async () => {
    const { meter } = setup();
    const { list, hook } = told();
    await drain(
      meter.tally(REQUEST, hook).observe(events([provider(LOCAL), text('abcdefgh'), done])),
    );
    await drain(
      meter.tally(REQUEST, hook).observe(events([provider(NO_PRICE), text('abcdefgh'), done])),
    );
    // The question is 400 characters, 100 tokens, and the answer 8 characters, 2 tokens.
    expect(list).toEqual([
      { inputTokens: 100, outputTokens: 2, costUsd: 0 },
      { inputTokens: 100, outputTokens: 2, costUsd: null },
    ]);
  });

  it('tells each attempt of a run that went on to another provider, the one that failed after its request was sent included', async () => {
    const { meter } = setup();
    const { list, hook } = told();
    await drain(
      meter
        .tally(REQUEST, hook)
        .observe(
          events([
            provider(CLOUD),
            { type: 'attempt-failed', info: CLOUD, billable: true },
            provider(LOCAL),
            text('ok'),
            done,
          ]),
        ),
    );
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ inputTokens: 100, outputTokens: 0 });
    expect(list[1]).toMatchObject({ costUsd: 0 });
  });

  it('tells nothing for a provider that said nothing, and for a run that was not given anyone to tell', async () => {
    const { meter, logger } = setup();
    const { list, hook } = told();
    await drain(meter.tally(REQUEST, hook).observe(events([provider(CLOUD)])));
    expect(list).toEqual([]);
    await drain(meter.tally(REQUEST).observe(events([provider(CLOUD), text('hi'), done])));
    expect(meter.summary().total.requests).toBe(1);
    // Nobody was told, and nothing went wrong in not telling.
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('counts the request all the same when what it is told to throws', async () => {
    const { meter, logger } = setup();
    await drain(
      meter
        .tally(REQUEST, () => {
          throw new Error('the listener broke');
        })
        .observe(events([provider(CLOUD), text('hi'), done])),
    );
    expect(meter.summary().total.requests).toBe(1);
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('counting a request', () => {
  it('adds the requests, the tokens and an estimate in dollars to the month of the provider', () => {
    const { meter } = setup();
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 500_000 });
    meter.record(CLOUD, { inputTokens: 500_000, outputTokens: 0 });
    expect(meter.summary().byProvider).toEqual([
      {
        id: 'cloud',
        counts: {
          requests: 2,
          inputTokens: 1_500_000,
          outputTokens: 500_000,
          // 1.5M in at $2 + 0.5M out at $8
          costUsd: 7,
          unpricedRequests: 0,
        },
      },
    ]);
  });

  it('counts a model on this PC as free', () => {
    const { meter } = setup();
    meter.record(LOCAL, { inputTokens: 5000, outputTokens: 1000 });
    expect(meter.summary().total).toMatchObject({ requests: 1, costUsd: 0, unpricedRequests: 0 });
  });

  it('counts a request of a model with no price without inventing a cost, and says so', () => {
    const { meter } = setup();
    meter.record(NO_PRICE, { inputTokens: 5000, outputTokens: 1000 });
    expect(meter.summary().total).toMatchObject({
      requests: 1,
      inputTokens: 5000,
      costUsd: 0,
      unpricedRequests: 1,
    });
  });

  it('keeps each provider apart, the most expensive first', () => {
    const { meter } = setup();
    meter.record(LOCAL, { inputTokens: 100, outputTokens: 100 });
    meter.record(CLOUD, { inputTokens: 100_000, outputTokens: 0 });
    meter.record(NO_PRICE, { inputTokens: 100, outputTokens: 100 });
    expect(meter.summary().byProvider.map((entry) => entry.id)).toEqual([
      'cloud',
      'local',
      'noprice',
    ]);
  });

  it('starts a new month at nothing and keeps the old one', () => {
    const { meter, clock, store } = setup(null, DEC_31);
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    clock.time = JAN_01;
    expect(meter.summary()).toMatchObject({ month: '2027-01', total: { requests: 0, costUsd: 0 } });
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    expect(Object.keys(store.file.months).sort()).toEqual(['2026-12', '2027-01']);
    expect(meter.summary().total.costUsd).toBe(2);
  });

  describe('what is kept of the months before this one', () => {
    const old = {
      cloud: { requests: 3, inputTokens: 9, outputTokens: 9, costUsd: 1, unpricedRequests: 0 },
    };

    it('is the last thirteen calendar months: an old month is dropped when usage is recorded, though few were recorded', () => {
      const { meter, store } = setup(null, DEC_18);
      store.file = { version: 1, months: { '2019-06': old, '2025-11': old, '2025-12': old } };
      meter.record(CLOUD, { inputTokens: 10, outputTokens: 10 });
      expect(Object.keys(store.file.months).sort()).toEqual(['2025-12', '2026-12']);
    });

    it('is dropped at start-up and every day too, with nothing recorded, and says how many months went', () => {
      const { meter, store } = setup(null, DEC_18);
      store.file = { version: 1, months: { '2019-06': old, '2023-02': old, '2026-11': old } };
      expect(meter.prune()).toBe(2);
      expect(Object.keys(store.file.months)).toEqual(['2026-11']);
    });

    it('is not written again when there is nothing to drop', () => {
      const { meter, store } = setup(null, DEC_18);
      store.file = { version: 1, months: { '2026-11': old } };
      store.updates = 0;
      expect(meter.prune()).toBe(0);
      expect(store.updates).toBe(0);
    });
  });

  it('does not trust a provider that reports nonsense', () => {
    const { meter } = setup();
    meter.record(CLOUD, { inputTokens: -50, outputTokens: Number.NaN });
    meter.record(CLOUD, { inputTokens: 10.9, outputTokens: Number.POSITIVE_INFINITY });
    expect(meter.summary().total).toMatchObject({ requests: 2, inputTokens: 10, outputTokens: 0 });
  });

  it('counts a model whose id is the name of something every object has, like any other', () => {
    // "constructor" is a valid id: the name of a model that a user may well choose.
    const odd = info('constructor');
    const { meter, store } = setup(0.0001);
    meter.record(odd, { inputTokens: 1_000_000, outputTokens: 1_000_000 });
    meter.record(odd, { inputTokens: 1_000_000, outputTokens: 0 });
    const counts = store.file.months['2026-12']?.['constructor'];
    expect(counts).toEqual({
      requests: 2,
      inputTokens: 2_000_000,
      outputTokens: 1_000_000,
      costUsd: 12,
      unpricedRequests: 0,
    });
    expect(meter.summary().total.costUsd).toBe(12);
    // What is written is numbers, so that it can be read back: nothing became "NaN", which a file makes null.
    expect(UsageFileSchema.safeParse(JSON.parse(JSON.stringify(store.file))).success).toBe(true);
    // And the limit still holds: the spending was counted, so the next request of a cloud model is refused.
    expect(() => meter.assertAllowed(CLOUD)).toThrow(/spending limit/);
  });

  it('keeps a model with that id apart from the others', () => {
    const { meter } = setup();
    meter.record(info('constructor'), { inputTokens: 100, outputTokens: 0 });
    meter.record(CLOUD, { inputTokens: 100, outputTokens: 0 });
    expect(
      meter
        .summary()
        .byProvider.map((entry) => entry.id)
        .sort(),
    ).toEqual(['cloud', 'constructor']);
  });

  property('counts a model with any id that Settings accepts, and no other model', (random) => {
    const names = ['constructor', 'prototype', 'valueof', 'tostring', 'length', 'name', 'a', 'z9'];
    const id = random.chance(0.3)
      ? random.pick(names)
      : random.text(1, 31, [...'abcdefghijklmnopqrstuvwxyz0123456789-']).replace(/^-+/, 'a');
    if (!LlmProviderSchema.shape.id.safeParse(id).success) return;
    const { meter, store } = setup();
    const model = info(id);
    meter.record(model, { inputTokens: 1000, outputTokens: 500 });
    meter.record(model, { inputTokens: 1000, outputTokens: 500 });
    const counts = store.file.months['2026-12']?.[id];
    expect(counts, id).toMatchObject({ requests: 2, inputTokens: 2000, outputTokens: 1000 });
    expect(Number.isFinite(counts?.costUsd), id).toBe(true);
    expect(meter.summary().byProvider.map((entry) => entry.id)).toEqual([id]);
    expect(UsageFileSchema.safeParse(JSON.parse(JSON.stringify(store.file))).success, id).toBe(
      true,
    );
  });

  it('can be cleared by the user', () => {
    const { meter, store } = setup();
    meter.record(CLOUD, { inputTokens: 1000, outputTokens: 1000 });
    meter.clear();
    expect(store.file).toEqual(emptyUsageFile());
    expect(meter.summary().total.requests).toBe(0);
  });

  it('stores numbers and ids only, never what was asked or answered', async () => {
    const { meter, store } = setup();
    await drain(meter.observe(events([provider(CLOUD), text('The secret answer'), done]), REQUEST));
    const stored = JSON.stringify(store.file);
    expect(stored).not.toContain('xxxx');
    expect(stored).not.toContain('secret');
    expect(Object.keys(store.file.months['2026-12']?.['cloud'] ?? {}).sort()).toEqual([
      'costUsd',
      'inputTokens',
      'outputTokens',
      'requests',
      'unpricedRequests',
    ]);
  });
});

describe('the spending limit', () => {
  it('lets everything through when there is no limit', () => {
    const { meter } = setup(null);
    meter.record(CLOUD, { inputTokens: 100_000_000, outputTokens: 100_000_000 });
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
    expect(() => meter.assertAllowed(NO_PRICE)).not.toThrow();
  });

  it('lets a cloud model through while the estimate is under the limit', () => {
    const { meter } = setup(10);
    meter.record(CLOUD, { inputTokens: 4_000_000, outputTokens: 0 }); // $8
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
  });

  it('stops a cloud model the moment the estimate reaches the limit, with a clear message', () => {
    const { meter } = setup(10);
    meter.record(CLOUD, { inputTokens: 5_000_000, outputTokens: 0 }); // $10
    expect(() => meter.assertAllowed(CLOUD)).toThrow(AiError);
    try {
      meter.assertAllowed(CLOUD);
    } catch (error) {
      expect(error).toMatchObject({ kind: 'budget' });
      expect((error as AiError).message).toMatch(/monthly spending limit is reached/);
      expect((error as AiError).message).toMatch(/Settings > AI/);
    }
  });

  it('never stops a model on this PC, because it costs nothing', () => {
    const { meter } = setup(0);
    meter.record(CLOUD, { inputTokens: 5_000_000, outputTokens: 0 });
    expect(() => meter.assertAllowed(LOCAL)).not.toThrow();
  });

  it('lets a limit of zero keep every cloud model out', () => {
    const { meter } = setup(0);
    expect(() => meter.assertAllowed(CLOUD)).toThrow(/spending limit/);
  });

  it('keeps a cloud model with no price out while there is a limit, and says what to do', () => {
    const { meter } = setup(10);
    expect(() => meter.assertAllowed(NO_PRICE)).toThrow(AiError);
    expect(() => meter.assertAllowed(NO_PRICE)).toThrow(/no price in Settings > AI/);
    expect(() => meter.assertAllowed(NO_PRICE)).toThrow(/switch the limit off/);
  });

  it('says of a cloud model with no price that it has none, and of one with a price that the limit is reached', () => {
    const thrownBy = (action: () => void): unknown => {
      try {
        action();
      } catch (error) {
        return error;
      }
      return undefined;
    };
    const { meter } = setup(10);
    expect(thrownBy(() => meter.assertAllowed(NO_PRICE))).toMatchObject({ kind: 'unpriced' });
    meter.record(CLOUD, { inputTokens: 5_000_000, outputTokens: 0 }); // $10
    expect(thrownBy(() => meter.assertAllowed(CLOUD))).toMatchObject({ kind: 'budget' });
  });

  it('applies a change of the limit at once, in both directions', () => {
    const { meter, limitUsd } = setup(10);
    meter.record(CLOUD, { inputTokens: 5_000_000, outputTokens: 0 });
    expect(() => meter.assertAllowed(CLOUD)).toThrow();
    limitUsd.value = 20;
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
    limitUsd.value = 5;
    expect(() => meter.assertAllowed(CLOUD)).toThrow();
    limitUsd.value = null;
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
  });

  it('starts again with the new month', () => {
    const { meter, clock } = setup(10, DEC_31);
    meter.record(CLOUD, { inputTokens: 5_000_000, outputTokens: 0 });
    expect(() => meter.assertAllowed(CLOUD)).toThrow();
    clock.time = JAN_01;
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
  });

  it('is counted over every provider of the month together', () => {
    const { meter } = setup(10);
    const other = info('other');
    meter.record(CLOUD, { inputTokens: 3_000_000, outputTokens: 0 });
    meter.record(other, { inputTokens: 2_000_000, outputTokens: 0 });
    expect(() => meter.assertAllowed(other)).toThrow(/spending limit/);
  });

  it('says how much is left, and never less than nothing', () => {
    const { meter } = setup(10);
    meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
    expect(meter.summary()).toMatchObject({ limitUsd: 10, remainingUsd: 8 });
    meter.record(CLOUD, { inputTokens: 10_000_000, outputTokens: 0 });
    expect(meter.summary().remainingUsd).toBe(0);
    expect(setup(null).meter.summary()).toMatchObject({ limitUsd: null, remainingUsd: null });
  });

  it('says that usage is kept whatever the month it is from, which is what clearing deletes', () => {
    const { meter, clock } = setup(null, DEC_31);
    expect(meter.summary().stored).toBe(false);
    meter.record(CLOUD, { inputTokens: 1000, outputTokens: 10 });
    expect(meter.summary().stored).toBe(true);
    // The month is over: nothing is counted in the new one, and what was counted before is still kept.
    clock.time = JAN_01;
    expect(meter.summary()).toMatchObject({ total: { requests: 0 }, byProvider: [], stored: true });
    meter.clear();
    expect(meter.summary().stored).toBe(false);
  });
});

describe('requests that are in flight', () => {
  // The request is 100 tokens, which at $2 a million is a promise of $0.0002 for each request that is let in.
  const OTHER = info('other');
  const failure = (attempt: () => void): unknown => {
    try {
      attempt();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  it('keeps a request out when the ones in flight have promised what is left, though it would have been let in alone', () => {
    const { meter } = setup(0.0003); // one promise fits, and two do not
    const first = meter.tally(REQUEST);
    const second = meter.tally(REQUEST);
    first.admit(CLOUD);
    expect(failure(() => second.admit(CLOUD))).toBeInstanceOf(AiError);
    expect(failure(() => second.admit(CLOUD))).toMatchObject({ kind: 'budget' });
    expect(() => second.admit(CLOUD)).toThrow(/monthly spending limit is reached/);
  });

  it('lets requests in together while what is left covers all that they promised', () => {
    const { meter } = setup(0.0005);
    meter.tally(REQUEST).admit(CLOUD);
    meter.tally(REQUEST).admit(CLOUD); // $0.0004 is promised
    expect(() => meter.tally(REQUEST).admit(CLOUD)).toThrow(/spending limit/); // $0.0006 would not fit
  });

  it('counts what was spent and what is promised together', () => {
    const { meter } = setup(0.0005);
    meter.record(CLOUD, { inputTokens: 100, outputTokens: 0 }); // $0.0002 spent
    meter.tally(REQUEST).admit(CLOUD);
    expect(() => meter.tally(REQUEST).admit(CLOUD)).toThrow(/spending limit/);
  });

  it('lets a request that is alone through though it promises more than is left: its length is not known in advance', () => {
    const { meter } = setup(0.0001);
    expect(() => meter.tally(REQUEST).admit(CLOUD)).not.toThrow();
  });

  it('keeps every request out, from a plain check too, once what is in flight has promised the limit', () => {
    const { meter } = setup(0.00015);
    meter.tally(REQUEST).admit(CLOUD);
    expect(() => meter.assertAllowed(CLOUD)).toThrow(/spending limit/);
    expect(() => meter.tally(REQUEST).admit(OTHER)).toThrow(/spending limit/);
  });

  it('promises nothing for a model on this PC, and nothing when there is no limit', () => {
    const unlimited = setup(null);
    for (let count = 0; count < 5; count += 1) unlimited.meter.tally(REQUEST).admit(CLOUD);
    // A limit that is set later finds nothing promised before it: the first request is alone.
    unlimited.limitUsd.value = 0.0001;
    expect(() => unlimited.meter.tally(REQUEST).admit(CLOUD)).not.toThrow();

    const limited = setup(0.0001).meter;
    limited.tally(REQUEST).admit(LOCAL);
    limited.tally(REQUEST).admit(LOCAL);
    expect(() => limited.tally(REQUEST).admit(CLOUD)).not.toThrow();
  });

  it('keeps a model with no price out as before, and promises nothing for it', () => {
    const { meter } = setup(5);
    expect(failure(() => meter.tally(REQUEST).admit(NO_PRICE))).toMatchObject({ kind: 'unpriced' });
    expect(() => meter.tally(REQUEST).admit(CLOUD)).not.toThrow();
    expect(() => meter.tally(REQUEST).admit(CLOUD)).not.toThrow();
  });

  it('lets go of the promise when the run is over, and counts what it used instead, once', async () => {
    const { meter } = setup(0.0001);
    const run = meter.tally(REQUEST);
    run.admit(CLOUD);
    await drain(run.observe(events([provider(CLOUD), text('hi'), usage(10, 1), done])));
    // 10 tokens in and 1 out is $0.000028: under the limit once the promise of $0.0002 is gone.
    expect(meter.summary().total).toMatchObject({ requests: 1, inputTokens: 10, outputTokens: 1 });
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
  });

  it('lets go of the promise when the run fails after the provider said how much it used', async () => {
    const { meter } = setup(0.0001);
    async function* failing(): AsyncGenerator<RunEvent> {
      yield provider(CLOUD);
      yield usage(10, 1);
      await Promise.resolve();
      throw new AiError('network', 'cut off');
    }
    const run = meter.tally(REQUEST);
    run.admit(CLOUD);
    await expect(drain(run.observe(failing()))).rejects.toThrow('cut off');
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
  });

  it('lets go of the promise when the one who reads the run stops', async () => {
    const { meter } = setup(0.0001);
    const run = meter.tally(REQUEST);
    run.admit(CLOUD);
    for await (const event of run.observe(
      events([provider(CLOUD), usage(10, 1), text('read'), text('never read')]),
    )) {
      if (event.type === 'text') break;
    }
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
  });

  it('lets go of the promise of a provider that said nothing, and of one that was never asked', async () => {
    const { meter } = setup(0.0001);
    const silent = meter.tally(REQUEST);
    silent.admit(CLOUD);
    await drain(silent.observe(events([provider(CLOUD)])));
    expect(meter.summary().total.requests).toBe(0);
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();

    const unopened = meter.tally(REQUEST);
    unopened.admit(CLOUD);
    await drain(unopened.observe(events([])));
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
  });

  it('holds only what a run asks of the provider it asks now: it does not keep itself out with the one before', () => {
    const { meter } = setup(0.0001);
    const run = meter.tally(REQUEST);
    run.admit(CLOUD);
    expect(() => run.admit(OTHER)).not.toThrow();
    expect(() => meter.tally(REQUEST).admit(CLOUD)).toThrow(/spending limit/);
  });

  it('lets go of the promise of a provider that failed as soon as it is counted, not when the run is over', async () => {
    const { meter } = setup(0.0001);
    const run = meter.tally(REQUEST);
    run.admit(CLOUD);
    let meanwhile: unknown = 'not seen';
    const list: RunEvent[] = [
      provider(CLOUD),
      { type: 'attempt-failed', info: CLOUD },
      provider(OTHER),
      text('hi'),
      done,
    ];
    for await (const event of run.observe(events(list))) {
      if (event.type === 'attempt-failed') meanwhile = failure(() => meter.assertAllowed(CLOUD));
    }
    expect(meanwhile).toBeUndefined();
  });

  it('keeps what it holds for the provider it let in next when it counts the one before', async () => {
    const { meter } = setup(0.0001);
    const run = meter.tally(REQUEST);
    run.admit(CLOUD);
    let meanwhile: unknown = 'not seen';
    const list = [provider(CLOUD), provider(OTHER), text('hi'), done];
    for await (const event of run.observe(events(list))) {
      // The next provider is let in before it is announced, as a run does.
      if (event.type === 'provider' && event.info.id === 'cloud') run.admit(OTHER);
      if (event.type === 'provider' && event.info.id === 'other') {
        meanwhile = failure(() => meter.assertAllowed(OTHER));
      }
    }
    expect(meanwhile).toMatchObject({ kind: 'budget' });
  });

  it('lets go of the promise of the provider that failed before it lets in the next', async () => {
    const { meter } = setup(0.00025);
    const open = (chosen: ProviderInfo): ChatProvider => ({
      info: chosen,
      async *stream() {
        await Promise.resolve();
        if (chosen.id === 'cloud') throw new AiError('network', 'down');
        yield { type: 'text', delta: 'From the other' } as const;
        yield { type: 'done', reason: 'stop' } as const;
      },
    });
    const run = meter.tally(REQUEST);
    const seen = await drain(
      run.observe(
        streamWithFallback([CLOUD, OTHER], REQUEST, new AbortController().signal, {
          open,
          allow: (chosen) => run.admit(chosen),
        }),
      ),
    );
    expect(seen).toContainEqual({ type: 'text', delta: 'From the other' });
    expect(meter.summary().byProvider.map((entry) => entry.id)).toEqual(['other']);
  });
});

describe('what the user is told when the meter keeps a model out of a run', () => {
  async function switchFrom(favourite: ProviderInfo, meter: UsageMeter) {
    const asked: string[] = [];
    const open = (chosen: ProviderInfo): ChatProvider => ({
      info: chosen,
      async *stream() {
        asked.push(chosen.id);
        yield await Promise.resolve({ type: 'text', delta: 'From this PC' } as const);
        yield { type: 'done', reason: 'stop' } as const;
      },
    });
    const seen = await drain(
      meter.observe(
        streamWithFallback([favourite, LOCAL], REQUEST, new AbortController().signal, {
          open,
          allow: (chosen) => meter.assertAllowed(chosen),
        }),
        REQUEST,
      ),
    );
    const switched = seen.find((event) => event.type === 'fallback');
    return { asked, sentence: switched === undefined ? '' : describeFallback(switched) };
  }

  it('is that the favourite has no price, and not that the limit is reached, when nothing was spent', async () => {
    const { meter } = setup(5);
    const { asked, sentence } = await switchFrom(NO_PRICE, meter);
    expect(sentence).toBe(
      'Switched from NOPRICE to LOCAL: it has no price, so it cannot be counted against the spending limit.',
    );
    expect(asked).toEqual(['local']);
    expect(meter.summary()).toMatchObject({ remainingUsd: 5, total: { costUsd: 0 } });
  });

  it('is that the limit is reached when the favourite has a price and the limit is reached', async () => {
    const { meter } = setup(10);
    meter.record(CLOUD, { inputTokens: 5_000_000, outputTokens: 0 }); // $10
    const { asked, sentence } = await switchFrom(CLOUD, meter);
    expect(sentence).toBe('Switched from CLOUD to LOCAL: the monthly spending limit is reached.');
    expect(asked).toEqual(['local']);
  });
});

describe('counting a run, whatever way it ends', () => {
  it('passes every event through unchanged', async () => {
    const { meter } = setup();
    const list = [provider(CLOUD), text('Hello'), usage(100, 20), done];
    expect(await drain(meter.observe(events(list), REQUEST))).toEqual(list);
  });

  it('counts what the provider reported', async () => {
    const { meter } = setup();
    await drain(
      meter.observe(events([provider(CLOUD), text('Hello'), usage(1234, 56), done]), REQUEST),
    );
    expect(meter.summary().total).toMatchObject({
      requests: 1,
      inputTokens: 1234,
      outputTokens: 56,
    });
  });

  it('estimates the tokens when the provider did not report them', async () => {
    const { meter } = setup();
    await drain(
      meter.observe(
        events([provider(CLOUD), text('a'.repeat(40)), text('b'.repeat(40)), done]),
        REQUEST,
      ),
    );
    // 400 characters in at four to a token, 80 characters out
    expect(meter.summary().total).toMatchObject({
      requests: 1,
      inputTokens: 100,
      outputTokens: 20,
    });
  });

  it('counts only the provider that answered when the first failed before saying anything', async () => {
    const { meter } = setup();
    await drain(
      meter.observe(
        events([
          provider(CLOUD),
          { type: 'fallback', from: CLOUD, to: LOCAL, reason: 'network' },
          provider(LOCAL),
          text('From this PC'),
          done,
        ]),
        REQUEST,
      ),
    );
    expect(meter.summary().byProvider.map((entry) => entry.id)).toEqual(['local']);
  });

  it('counts what a cancelled run had used when the caller stops reading', async () => {
    const { meter } = setup();
    const run = meter.observe(
      events([provider(CLOUD), text('x'.repeat(80)), text('never read')]),
      REQUEST,
    );
    for await (const event of run) {
      if (event.type === 'text') break;
    }
    expect(meter.summary().total).toMatchObject({ requests: 1, outputTokens: 20 });
  });

  it('counts what a failed run had used and lets the failure through', async () => {
    const { meter } = setup();
    async function* failing(): AsyncGenerator<RunEvent> {
      yield provider(CLOUD);
      yield text('x'.repeat(40));
      await Promise.resolve();
      throw new AiError('network', 'cut off');
    }
    await expect(drain(meter.observe(failing(), REQUEST))).rejects.toThrow('cut off');
    expect(meter.summary().total).toMatchObject({ requests: 1, outputTokens: 10 });
  });

  it('counts nothing for a provider that said nothing', async () => {
    const { meter, store } = setup();
    await drain(meter.observe(events([provider(CLOUD)]), REQUEST));
    expect(meter.summary().total.requests).toBe(0);
    expect(store.updates).toBe(0);
  });

  it('counts a tool call as output', async () => {
    const { meter } = setup();
    const call = { id: 'c1', name: 'open_app', arguments: '{"name":"notepad"}' };
    await drain(
      meter.observe(
        events([
          provider(CLOUD),
          { type: 'tool-call', call },
          { type: 'done', reason: 'tool-calls' },
        ]),
        REQUEST,
      ),
    );
    expect(meter.summary().total.outputTokens).toBe(
      estimateTokens(call.name.length + call.arguments.length),
    );
  });

  it('never lets a failure to count break the answer, and says so in the log', async () => {
    const { meter, store, logger } = setup();
    store.update = () => {
      throw new Error('disk full');
    };
    const list: RunEvent[] = [provider(CLOUD), text('Hello'), done];
    expect(await drain(meter.observe(events(list), REQUEST))).toEqual(list);
    // What kind of failure it was; its words (a path, a name) are not written.
    expect(logger.warn).toHaveBeenCalledWith(
      'The usage of a language model could not be counted',
      expect.stringMatching(/^Error(?: \||$)/),
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('disk full');
  });
});

describe('counting a request that gave nothing to show for it', () => {
  it('counts an answer that was nothing at all: the request was made, and it is counted from what was sent', async () => {
    const { meter } = setup();
    await drain(meter.observe(events([provider(CLOUD), done]), REQUEST));
    expect(meter.summary().total).toMatchObject({ requests: 1, inputTokens: 100, outputTokens: 0 });
  });

  it('counts what the model wrote and was not handed over, as output', async () => {
    const { meter } = setup();
    const list = [provider(CLOUD), withheld(400), { type: 'done', reason: 'length' } as const];
    await drain(meter.observe(events(list), REQUEST));
    expect(meter.summary().total).toMatchObject({
      requests: 1,
      inputTokens: 100,
      outputTokens: 100,
    });
  });

  it('counts a refused answer even when nothing came of it, and lets the refusal through', async () => {
    const { meter } = setup();
    async function* refused(): AsyncGenerator<RunEvent> {
      yield provider(CLOUD);
      yield withheld(0);
      await Promise.resolve();
      throw new AiError('content-filter', 'declined');
    }
    await expect(drain(meter.observe(refused(), REQUEST))).rejects.toThrow('declined');
    expect(meter.summary().total).toMatchObject({ requests: 1, inputTokens: 100 });
  });

  it('holds the limit against requests that gave nothing to show', async () => {
    const { meter } = setup(0.0001);
    const list = [provider(CLOUD), withheld(4000), { type: 'done', reason: 'length' } as const];
    await drain(meter.observe(events(list), REQUEST));
    expect(() => meter.assertAllowed(CLOUD)).toThrow(/spending limit/);
  });
});

describe('counting a request that was sent and failed before anything came of it', () => {
  // A provider may have taken the request, and bill for what its input holds, when a cancel or a failure comes before a word,
  // a call, a count or an end of the answer: the run counts what its input is expected to cost, as an estimate of the
  // input alone, unless the provider that sent it says that it was refused or never left (`billable` of the failure).
  const sent = (kind: AiErrorKind = 'network'): AiError =>
    Object.assign(new AiError(kind, 'it was cut'), { billable: true });
  const failed = (info: ProviderInfo, billable = true): RunEvent =>
    billable ? { type: 'attempt-failed', info, billable: true } : { type: 'attempt-failed', info };
  async function* endingIn(list: readonly RunEvent[], error: Error): AsyncGenerator<RunEvent> {
    for (const event of list) yield await Promise.resolve(event);
    throw error;
  }

  it('counts what its input is expected to cost when the attempt failed after it was sent and the run goes on to another provider', async () => {
    const { meter } = setup();
    const other = info('other');
    const list = [provider(CLOUD), failed(CLOUD), provider(other), text('x'.repeat(80)), done];
    await drain(meter.observe(events(list), REQUEST));
    const byId = Object.fromEntries(
      meter.summary().byProvider.map((entry) => [entry.id, entry.counts]),
    );
    expect(byId['cloud']).toMatchObject({ requests: 1, inputTokens: 100, outputTokens: 0 });
    expect(byId['other']).toMatchObject({ requests: 1, inputTokens: 100, outputTokens: 20 });
  });

  it('counts it when the run ends in that failure, and lets the failure through', async () => {
    const { meter } = setup();
    await expect(
      drain(meter.observe(endingIn([provider(CLOUD)], sent('aborted')), REQUEST)),
    ).rejects.toThrow('it was cut');
    expect(meter.summary().total).toMatchObject({ requests: 1, inputTokens: 100, outputTokens: 0 });
  });

  it('counts nothing when the failure does not say that the request was sent: a provider that failed before saying anything counts for nothing', async () => {
    const { meter } = setup();
    await expect(
      drain(meter.observe(endingIn([provider(CLOUD)], new AiError('network', 'down')), REQUEST)),
    ).rejects.toThrow('down');
    await drain(meter.observe(events([provider(CLOUD), failed(CLOUD, false)]), REQUEST));
    expect(meter.summary().total.requests).toBe(0);
  });

  it('counts an attempt once when the run ends with the failure of an attempt that was counted as it failed', async () => {
    const { meter } = setup();
    await expect(
      drain(meter.observe(endingIn([provider(CLOUD), failed(CLOUD)], sent()), REQUEST)),
    ).rejects.toThrow('it was cut');
    expect(meter.summary().total).toMatchObject({ requests: 1, inputTokens: 100, outputTokens: 0 });
  });

  it('does not carry what one attempt may owe over to the next one, which failed without having been sent', async () => {
    const { meter } = setup();
    const other = info('other');
    const list = [provider(CLOUD), failed(CLOUD), provider(other), failed(other, false)];
    await drain(meter.observe(events(list), REQUEST));
    expect(meter.summary().byProvider.map((entry) => entry.id)).toEqual(['cloud']);
  });

  it('counts what the provider reported, and what was seen of the answer, once, and not the input as well', async () => {
    const { meter } = setup();
    await drain(meter.observe(events([provider(CLOUD), usage(50, 3), failed(CLOUD)]), REQUEST));
    const spoke = [provider(CLOUD), text('x'.repeat(80)), failed(CLOUD)];
    await drain(meter.observe(events(spoke), REQUEST));
    expect(meter.summary().total).toMatchObject({
      requests: 2,
      inputTokens: 150,
      outputTokens: 23,
    });
  });

  it('counts nothing for a model on this PC: it has no bill', async () => {
    const { meter } = setup();
    await drain(meter.observe(events([provider(LOCAL), failed(LOCAL)]), REQUEST));
    await expect(
      drain(meter.observe(endingIn([provider(LOCAL)], sent()), REQUEST)),
    ).rejects.toThrow('it was cut');
    expect(meter.summary().total.requests).toBe(0);
  });

  it('keeps the next cloud request out when the limit is reached by requests like that, and lets it in when they were not sent', async () => {
    const { meter } = setup(0.0001);
    const refused = meter.tally(REQUEST);
    refused.admit(CLOUD);
    await drain(refused.observe(events([provider(CLOUD), failed(CLOUD, false)])));
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
    const billed = meter.tally(REQUEST);
    billed.admit(CLOUD);
    await drain(billed.observe(events([provider(CLOUD), failed(CLOUD)])));
    // The input alone is $0.0002: over the limit of $0.0001, and the promise that was kept for it is let go.
    expect(() => meter.assertAllowed(CLOUD)).toThrow(/spending limit/);
  });
});

describe('a request that the real provider sent, and that failed before anything came of it', () => {
  /** A run of a cloud model by the wire provider and the meter, against a server that does what the test says. */
  function sentTo(
    respond: (init: RequestInit) => Response | Promise<Response>,
    options: {
      signal?: AbortSignal;
      headerTimeoutMs?: number;
      headers?: () => Record<string, string>;
    } = {},
  ) {
    const { meter } = setup(0.0001);
    const fetchMock = vi.fn((_url: string, init: RequestInit) => Promise.resolve(respond(init)));
    const wire = createWireProvider({
      info: CLOUD,
      url: 'http://unused.invalid/v1/chat/completions',
      headers: options.headers ?? (() => ({})),
      body: {},
      fetch: fetchMock as unknown as typeof fetch,
      ...(options.headerTimeoutMs === undefined
        ? {}
        : { headerTimeoutMs: options.headerTimeoutMs }),
    });
    const tally = meter.tally(REQUEST);
    const seen: RunEvent[] = [];
    let failure: unknown;
    const finished = (async () => {
      try {
        const run = streamWithFallback(
          [CLOUD],
          REQUEST,
          options.signal ?? new AbortController().signal,
          { open: () => wire, allow: (candidate) => tally.admit(candidate) },
        );
        for await (const event of tally.observe(run)) seen.push(event);
      } catch (error) {
        failure = error;
      }
    })();
    return { meter, seen, fetchMock, finished, failure: () => failure };
  }

  const hangs = (init: RequestInit): Promise<Response> =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  const COUNTED = { requests: 1, inputTokens: 100, outputTokens: 0 };

  it.each([
    [
      'an answer that broke off before its first word',
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new TypeError('terminated'));
            },
          }),
          { status: 200 },
        ),
    ],
    ['an answer that ended with nothing in it', () => new Response('', { status: 200 })],
    [
      'an answer that says that the server failed',
      () =>
        new Response('data: {"error":{"message":"overloaded","code":500}}\n\n', { status: 200 }),
    ],
    [
      'an answer that cannot be read',
      () =>
        new Response('data: {"choices":[{"delta":{"tool_calls":[INVALID]}}]}\n\n', { status: 200 }),
    ],
  ])(
    'counts the input of a request that got %s, and keeps the next cloud request out',
    async (_what, respond) => {
      const { meter, finished, failure } = sentTo(respond);
      await finished;
      expect(failure()).toBeInstanceOf(AiError);
      expect(meter.summary().total).toMatchObject(COUNTED);
      expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
    },
  );

  it('counts it when the connection was cut while the answer was awaited, as far as it is known to have left', async () => {
    const { meter, finished } = sentTo(() => {
      throw new TypeError('terminated');
    });
    await finished;
    expect(meter.summary().total).toMatchObject(COUNTED);
    expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
  });

  it('counts it when it was cancelled while the answer was awaited', async () => {
    const controller = new AbortController();
    const { meter, finished, fetchMock, failure } = sentTo(hangs, { signal: controller.signal });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    controller.abort();
    await finished;
    expect(failure()).toMatchObject({ kind: 'aborted' });
    expect(meter.summary().total).toMatchObject(COUNTED);
    expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
  });

  it('counts it when the provider did not start to answer in time', async () => {
    const { meter, finished, failure } = sentTo(hangs, { headerTimeoutMs: 20 });
    await finished;
    expect(failure()).toMatchObject({ kind: 'timeout' });
    expect(meter.summary().total).toMatchObject(COUNTED);
  });

  it('counts it once when another provider answers after it', async () => {
    const { meter } = setup();
    const other = info('other');
    const broken = createWireProvider({
      info: CLOUD,
      url: 'http://unused.invalid/v1/chat/completions',
      headers: () => ({}),
      body: {},
      fetch: () => Promise.reject(new TypeError('terminated')),
    });
    const answering = createWireProvider({
      info: other,
      url: 'http://unused.invalid/v1/chat/completions',
      headers: () => ({}),
      body: {},
      fetch: () =>
        Promise.resolve(
          new Response(
            'data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            { status: 200 },
          ),
        ),
    });
    const tally = meter.tally(REQUEST);
    const run = streamWithFallback([CLOUD, other], REQUEST, new AbortController().signal, {
      open: (candidate) => (candidate.id === CLOUD.id ? broken : answering),
      allow: (candidate) => tally.admit(candidate),
    });
    await drain(tally.observe(run));
    const byId = Object.fromEntries(
      meter.summary().byProvider.map((entry) => [entry.id, entry.counts]),
    );
    expect(byId['cloud']).toMatchObject(COUNTED);
    expect(byId['other']).toMatchObject({ requests: 1, inputTokens: 100 });
  });

  it.each([
    ['a key that was refused', 401],
    ['a model that is not there', 404],
    ['a request that is too big', 400],
    ['a rate limit', 429],
  ])(
    'counts nothing for a request that the provider answered with %s: it did not take it',
    async (_what, status) => {
      const { meter, finished, failure } = sentTo(() => new Response('{"error":"no"}', { status }));
      await finished;
      expect(failure()).toMatchObject({ status });
      expect(meter.summary().total.requests).toBe(0);
      expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
    },
  );

  // A status of 500 or more does not say that the provider did not take the request: a gateway can answer so after what is behind
  // it took the request and went on with it. It is counted as any request that was sent and gave nothing to show for it.
  it.each([
    ['a server that failed', 500],
    ['a bad gateway', 502],
    ['a service that is not there', 503],
    ['a gateway that gave up', 504],
  ])(
    'counts the input of a request that the provider answered with %s, and keeps the next cloud request out',
    async (_what, status) => {
      const { meter, finished, failure } = sentTo(() => new Response('{"error":"no"}', { status }));
      await finished;
      expect(failure()).toMatchObject({ status });
      expect(meter.summary().total).toMatchObject(COUNTED);
      expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
    },
  );

  it.each([
    ['an address that is not found', () => new TypeError('net::ERR_NAME_NOT_RESOLVED')],
    ['nobody listening', () => new TypeError('fetch failed: ECONNREFUSED 10.0.0.9:443')],
    ['no network', () => new TypeError('net::ERR_INTERNET_DISCONNECTED')],
    ['a certificate that is not accepted', () => new TypeError('net::ERR_CERT_AUTHORITY_INVALID')],
  ])(
    'counts nothing when the connection failed before it could carry the request: %s',
    async (_what, make) => {
      const { meter, finished, failure } = sentTo(() => {
        throw make();
      });
      await finished;
      expect(failure()).toMatchObject({ kind: 'network' });
      expect(meter.summary().total.requests).toBe(0);
      expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
    },
  );

  it('counts nothing for a request that was cancelled before it was sent, nor for one whose credentials could not be had', async () => {
    const cancelled = new AbortController();
    cancelled.abort();
    const before = sentTo(() => new Response('', { status: 200 }), { signal: cancelled.signal });
    await before.finished;
    expect(before.fetchMock).not.toHaveBeenCalled();
    expect(before.meter.summary().total.requests).toBe(0);

    const keyless = sentTo(() => new Response('', { status: 200 }), {
      headers: () => {
        throw new AiError('unconfigured', 'no key');
      },
    });
    await keyless.finished;
    expect(keyless.fetchMock).not.toHaveBeenCalled();
    expect(keyless.failure()).toMatchObject({ kind: 'unconfigured' });
    expect(keyless.meter.summary().total.requests).toBe(0);
  });
});

/** The frames of a server, read by the real wire provider and counted by the meter, as a run of a cloud model is. */
async function ran(frames: readonly unknown[], limit: number | null, model: ProviderInfo = CLOUD) {
  const { meter } = setup(limit);
  const provider = createWireProvider({
    info: model,
    url: 'http://unused.invalid/v1/chat/completions',
    headers: () => ({}),
    body: {},
    fetch: () =>
      Promise.resolve(
        new Response(
          frames.map((one) => `data: ${JSON.stringify(one)}\n\n`).join('') + 'data: [DONE]\n\n',
          { status: 200 },
        ),
      ),
  });
  const tally = meter.tally(REQUEST);
  const seen: RunEvent[] = [];
  let failure: unknown;
  try {
    const run = streamWithFallback([model], REQUEST, new AbortController().signal, {
      open: () => provider,
      allow: (candidate) => tally.admit(candidate),
    });
    for await (const event of tally.observe(run)) seen.push(event);
  } catch (error) {
    failure = error;
  }
  return { meter, seen, failure };
}

describe('an answer that was declined and went on being written', () => {
  const frame = (delta: Record<string, unknown>, finish: string | null = null) => ({
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  const call = (args: string) => ({
    tool_calls: [{ index: 0, id: 'c', function: { name: 'open_app', arguments: args } }],
  });

  // The request is 100 tokens, and what the answer wrote is 100 more: together they cost more than the limit allows.
  it.each([
    ['in the frame of the refusal', [frame({ content: 'x'.repeat(400), refusal: 'No' })]],
    [
      'in a frame after the refusal',
      [frame({ refusal: 'No' }), frame({ content: 'x'.repeat(400) })],
    ],
    ['in pieces of the refusal', [frame({ refusal: 'No' }), frame({ refusal: 'x'.repeat(400) })]],
    ['in a call after the refusal', [frame({ refusal: 'No' }), frame(call('x'.repeat(400)))]],
  ])('counts what was written %s, and keeps the next cloud request out', async (_where, frames) => {
    const { meter, seen, failure } = await ran([...frames, frame({}, 'content_filter')], 0.0005);
    expect(failure).toBeInstanceOf(AiError);
    expect(failure).toMatchObject({ kind: 'content-filter' });
    expect(seen.some((event) => event.type === 'text' || event.type === 'tool-call')).toBe(false);
    expect(meter.summary().total).toMatchObject({ requests: 1, inputTokens: 100 });
    // A refusal is counted as words are: about four characters to a token, rounded up. It is an estimate.
    expect(meter.summary().total.outputTokens).toBeGreaterThanOrEqual(100);
    expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
  });

  it('counts what the provider reported and not the estimate, whatever was written after the refusal', async () => {
    const reported = { choices: [], usage: { prompt_tokens: 50, completion_tokens: 3 } };
    const { meter } = await ran(
      [
        frame({ refusal: 'No' }),
        frame({ content: 'x'.repeat(4000) }),
        reported,
        frame({}, 'content_filter'),
      ],
      0.0005,
    );
    expect(meter.summary().total).toMatchObject({ requests: 1, inputTokens: 50, outputTokens: 3 });
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow();
  });

  // The words are billed whether or not the rest of their frame is well made: a field that is broken beside them (a list of
  // calls that is no list) takes nothing out of the count. The refusal and what follows it are 402 characters, which are 101
  // tokens as an estimate.
  it.each([
    [
      'in a frame after the refusal',
      [frame({ refusal: 'No' }), frame({ content: 'x'.repeat(400), tool_calls: {} })],
    ],
    [
      'in the frame of the refusal',
      [frame({ content: 'x'.repeat(400), refusal: 'No', tool_calls: 'invalid' })],
    ],
    [
      'in pieces of the refusal',
      [frame({ refusal: 'No' }), frame({ refusal: 'x'.repeat(400), tool_calls: [7] })],
    ],
  ])(
    'counts what was written %s beside a field that is broken, and keeps the next cloud request out',
    async (_where, frames) => {
      const { meter, seen, failure } = await ran([...frames, frame({}, 'content_filter')], 0.0005);
      expect(failure).toMatchObject({ kind: 'content-filter' });
      expect(seen.some((event) => event.type === 'text' || event.type === 'tool-call')).toBe(false);
      expect(seen).toContainEqual({ type: 'withheld', characters: 402 });
      expect(meter.summary().total).toMatchObject({
        requests: 1,
        inputTokens: 100,
        outputTokens: 101,
      });
      expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
    },
  );

  // A call that was handed over takes nothing more. What comes for its index after that was written, and billed, all the same, and
  // it is counted with what is withheld: whether the answer is declined after the call was handed over, or goes on without a refusal,
  // or the frame that carries it is lost, and whether or not a count follows. The call is 15 characters, what comes after it 400.
  describe('and a call that had been handed over before', () => {
    const more = (args: string) => ({ tool_calls: [{ index: 0, function: { arguments: args } }] });
    const handedOver = [frame(call('{"a":1}')), frame({}, 'tool_calls')];

    it.each([
      ['in the frame of the refusal', [frame({ refusal: 'No', ...more('x'.repeat(400)) })]],
      ['in a frame after the refusal', [frame({ refusal: 'No' }), frame(more('x'.repeat(400)))]],
    ])(
      'counts the arguments that came %s for it, and keeps the next cloud request out',
      async (_where, after) => {
        const { meter, seen, failure } = await ran(
          [...handedOver, ...after, frame({}, 'content_filter')],
          0.0005,
        );
        expect(failure).toMatchObject({ kind: 'content-filter' });
        expect(seen.filter((event) => event.type === 'tool-call')).toHaveLength(1);
        expect(seen).toContainEqual({ type: 'withheld', characters: 402 });
        expect(meter.summary().total).toMatchObject({
          requests: 1,
          inputTokens: 100,
          outputTokens: 105,
        });
        expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
      },
    );

    it('counts the arguments that came for it when the answer was not declined either', async () => {
      const { meter, seen, failure } = await ran(
        [...handedOver, frame(more('x'.repeat(400))), frame({}, 'stop')],
        0.0005,
      );
      expect(failure).toBeUndefined();
      expect(seen).toContainEqual({ type: 'withheld', characters: 400 });
      expect(seen.at(-1)).toEqual({ type: 'done', reason: 'tool-calls' });
      expect(meter.summary().total).toMatchObject({
        requests: 1,
        inputTokens: 100,
        outputTokens: 104,
      });
      expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
    });

    it('counts the arguments that came for it in a frame that is lost', async () => {
      const { meter, seen, failure } = await ran(
        [...handedOver, frame({ content: 7, ...more('x'.repeat(400)) })],
        0.0005,
      );
      expect(failure).toMatchObject({ kind: 'server' });
      expect(seen).toContainEqual({ type: 'withheld', characters: 400 });
      expect(meter.summary().total).toMatchObject({
        requests: 1,
        inputTokens: 100,
        outputTokens: 104,
      });
      expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
    });

    it('does not count twice what came for a call that was not handed over', async () => {
      // The call is begun, and the answer is declined before it ends: its name, its first arguments and the rest are 8 + 5 + 400
      // characters, and the refusal 2, each counted once.
      const { seen } = await ran(
        [
          frame(call('{"a":')),
          frame({ refusal: 'No', ...more('x'.repeat(400)) }),
          frame({}, 'content_filter'),
        ],
        0.0005,
      );
      expect(seen).toContainEqual({ type: 'withheld', characters: 415 });
    });
  });
});

// The bound of a stream is on what is written, and what crosses it was written, and billed, all the same: it is handed over to no one (not
// put on a call, not run, not said), and is counted with what is withheld before the answer is refused, so that the spending says what the
// model wrote and not the part of it that came before the limit. A line of a stream is no longer than a million characters, so the pieces
// of these answers are of 500,000 and of 600,000.
describe('an answer that goes on past the limit of a stream', () => {
  const frame = (delta: Record<string, unknown>, finish: string | null = null) => ({
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  const begins = (name: string, args: string) => ({
    tool_calls: [{ index: 0, id: 'c0', function: { name, arguments: args } }],
  });
  const goes = (args: string) => ({ tool_calls: [{ index: 0, function: { arguments: args } }] });
  const texts = (...sizes: number[]) => sizes.map((size) => frame({ content: 'a'.repeat(size) }));
  const callsOf = (seen: readonly RunEvent[]) =>
    seen.flatMap((event) => (event.type === 'tool-call' ? [event.call] : []));
  const withheldOf = (seen: readonly RunEvent[]) =>
    seen.filter((event) => event.type === 'withheld');

  it('counts the piece of a call that was handed over that crosses the limit, and keeps the next cloud request out', async () => {
    const priced: ProviderInfo = { ...CLOUD, price: { inputPerMillion: 0, outputPerMillion: 4 } };
    const handedOver = JSON.stringify({ text: 'a'.repeat(900_000) });
    const { meter, seen, failure } = await ran(
      [
        frame(begins('save', handedOver), 'tool_calls'),
        frame(goes('b'.repeat(200_000))),
        frame(goes('c'.repeat(900_000))),
      ],
      2,
      priced,
    );
    expect(failure).toMatchObject({ kind: 'server', billable: true });
    // The call is the one that was handed over, and nothing of what came after it was put on it.
    expect(callsOf(seen).map((call) => call.arguments.length)).toEqual([handedOver.length]);
    // 200,000 that came for it, and the 900,000 that crossed the limit.
    expect(withheldOf(seen)).toEqual([{ type: 'withheld', characters: 1_100_000 }]);
    // The call is 4 + 900,011 characters, and what was withheld 1,100,000: 2,000,015 characters, which are 500,004 tokens, over $2.
    expect(meter.summary().total).toMatchObject({
      requests: 1,
      inputTokens: 100,
      outputTokens: 500_004,
    });
    expect(() => meter.assertAllowed(priced)).toThrow(/monthly spending limit/i);
  });

  // The words and the calls are 1,500,000 characters, and what comes after them 600,000: 2,100,000 characters, which are 525,000
  // tokens and cost $4.20, where the 1,500,000 that came before the limit cost $3.00, which a limit of $3.50 lets by. A call that is
  // begun takes 64 of the room besides what it says, and its id: the last rows are cut off just there, in the cost of the call, in its
  // id and in its name, and what the call wrote (its name, 8, and its arguments, 10) is counted all the same.
  it.each([
    ['the words that it says', texts(500_000, 500_000, 500_000, 600_000), 600_000, 525_000],
    [
      'the arguments of a call that was not handed over',
      [
        frame(begins('open_app', 'x'.repeat(500_000))),
        frame(goes('x'.repeat(500_000))),
        frame(goes('x'.repeat(500_000))),
        frame(goes('x'.repeat(600_000))),
      ],
      // The name and the 1,500,000 that were put on the call, and the 600,000 that were not.
      8 + 2_100_000,
      525_002,
    ],
    [
      'the arguments of a call that is begun by them',
      [...texts(500_000, 500_000, 500_000), frame(begins('open_app', 'x'.repeat(600_000)))],
      // The name, which was put on the call, and the 600,000 that were not.
      8 + 600_000,
      525_002,
    ],
    [
      'the name of a call',
      [...texts(500_000, 500_000, 500_000), frame(begins('n'.repeat(600_000), ''))],
      600_000,
      525_000,
    ],
    [
      'the room that a call takes',
      [...texts(500_000, 500_000, 500_000, 499_950), frame(begins('open_app', 'x'.repeat(10)))],
      8 + 10,
      499_992,
    ],
    [
      'the id of a call',
      [...texts(500_000, 500_000, 500_000, 499_935), frame(begins('open_app', 'x'.repeat(10)))],
      8 + 10,
      499_989,
    ],
    [
      'the name of a call that is cut off in it',
      [...texts(500_000, 500_000, 500_000, 499_930), frame(begins('open_app', 'x'.repeat(10)))],
      8 + 10,
      499_987,
    ],
  ])(
    'counts what crosses the limit in %s, hands it over to no one, and keeps the next cloud request out',
    async (_where, frames, held, tokens) => {
      const { meter, seen, failure } = await ran(frames, 3.5);
      expect(failure).toMatchObject({ kind: 'server', billable: true });
      expect(callsOf(seen)).toEqual([]);
      expect(withheldOf(seen)).toEqual([{ type: 'withheld', characters: held }]);
      expect(meter.summary().total).toMatchObject({ requests: 1, outputTokens: tokens });
      expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
    },
  );

  it('says nothing of what it did not write when the answer is within the limit, whatever its size', async () => {
    const { seen, failure } = await ran(
      [500_000, 500_000, 500_000].map((size) => frame({ content: 'a'.repeat(size) }, 'stop')),
      null,
    );
    expect(failure).toBeUndefined();
    expect(withheldOf(seen)).toEqual([]);
  });

  // c-cor 234612 F2 [P1]: a frame is counted whole. The piece that crossed the limit was counted and the frame refused there, so what the same
  // frame wrote after that piece (the calls that come after the words of the same delta, the next call, the next alternative) was in no figure of
  // the spending, and a request that the provider did not give a count for was let by with less than the model wrote. All of it was written, and
  // billed, and is counted with what is withheld once, and handed over to no one. A frame is no longer than a million characters, so the frames
  // here are of 750,000 and less. The words that come before the frame cost $3.00 (1,500,000 characters) and a limit of $4.30 lets them by.
  describe('and the frame that crosses it holds more than the piece that crosses', () => {
    const call = (index: number, name: string, args: string) => ({
      index,
      id: `c${index}`,
      function: { name, arguments: args },
    });
    const alternatives = (
      ...choices: Array<{ index: number; delta: Record<string, unknown> }>
    ) => ({
      choices,
    });
    const said = (seen: readonly RunEvent[]) =>
      seen.flatMap((event) => (event.type === 'text' ? [event.delta.length] : []));

    it.each([
      [
        'the arguments of a call, when the words of the same piece cross it',
        [
          frame({
            content: 'a'.repeat(600_000),
            tool_calls: [call(0, 'save', 'x'.repeat(200_000))],
          }),
        ],
        // The words that crossed, and the name and the arguments of the call that came after them.
        600_000 + 4 + 200_000,
        1_500_000,
        575_001,
      ],
      [
        'the words of the next alternative, when the words of the first cross it',
        [
          alternatives(
            { index: 0, delta: { content: 'a'.repeat(600_000) } },
            { index: 1, delta: { content: 'b'.repeat(300_000) } },
          ),
        ],
        600_000 + 300_000,
        1_500_000,
        600_000,
      ],
      [
        'the next call of the same piece, when the arguments of the first call cross it',
        [
          frame({
            content: 'a'.repeat(300_000),
            tool_calls: [
              call(0, 'save', 'x'.repeat(300_000)),
              call(1, 'open_app', 'y'.repeat(100_000)),
            ],
          }),
        ],
        // The 300,000 of the first call that crossed, its name, and the name and the arguments of the second call.
        300_000 + 4 + 8 + 100_000,
        1_800_000,
        550_003,
      ],
      [
        'the words of the next alternative, when the arguments of a call cross it',
        [
          alternatives(
            { index: 0, delta: { tool_calls: [call(0, 'save', 'x'.repeat(600_000))] } },
            { index: 1, delta: { content: 'b'.repeat(100_000) } },
          ),
        ],
        600_000 + 4 + 100_000,
        1_500_000,
        550_001,
      ],
      [
        'the next alternative and its calls, when an alternative that is not the answer crosses it',
        [
          alternatives(
            { index: 1, delta: { content: 'b'.repeat(600_000) } },
            {
              index: 0,
              delta: {
                content: 'a'.repeat(100_000),
                tool_calls: [call(0, 'save', 'x'.repeat(50_000))],
              },
            },
          ),
        ],
        600_000 + 100_000 + 4 + 50_000,
        1_500_000,
        562_501,
      ],
    ])(
      'counts all that the frame wrote when %s, once, and hands none of it over',
      async (_where, crossing, held, handedOver, tokens) => {
        const { meter, seen, failure } = await ran(
          [...texts(500_000, 500_000, 500_000), ...crossing],
          4.3,
        );
        expect(failure).toMatchObject({ kind: 'server', billable: true });
        expect(callsOf(seen)).toEqual([]);
        // Only the words that came before the frame, and what of the frame came before the piece that crossed, were said.
        expect(said(seen).reduce((sum, size) => sum + size, 0)).toBe(handedOver);
        expect(withheldOf(seen)).toEqual([{ type: 'withheld', characters: held }]);
        expect(meter.summary().total).toMatchObject({ requests: 1, outputTokens: tokens });
        expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
      },
    );

    // What an answer that was refused goes on to write is counted up to the same bound, and a frame of it that crosses the bound is counted whole.
    it('counts all that a frame wrote after a refusal when it crosses the limit, the calls that come after its words as well', async () => {
      const { meter, seen, failure } = await ran(
        [
          frame({ refusal: 'No' }),
          ...texts(500_000, 500_000, 500_000),
          frame({
            content: 'a'.repeat(600_000),
            tool_calls: [call(0, 'save', 'x'.repeat(200_000))],
          }),
        ],
        4.3,
      );
      expect(failure).toMatchObject({ kind: 'content-filter', billable: true });
      expect(seen.some((event) => event.type === 'text' || event.type === 'tool-call')).toBe(false);
      // The refusal, the three pieces of words, the words of the frame that crossed and the name and the arguments of its call.
      expect(withheldOf(seen)).toEqual([
        { type: 'withheld', characters: 2 + 1_500_000 + 600_000 + 4 + 200_000 },
      ]);
      expect(meter.summary().total).toMatchObject({ requests: 1, outputTokens: 575_002 });
      expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
    });

    it('counts the call that comes after the one that crosses the limit in a frame after a refusal, and the one that crosses once', async () => {
      const { meter, seen, failure } = await ran(
        [
          frame({ refusal: 'No' }),
          ...texts(500_000, 500_000, 500_000),
          frame({
            content: 'a'.repeat(300_000),
            tool_calls: [
              call(0, 'save', 'x'.repeat(300_000)),
              call(1, 'open_app', 'y'.repeat(100_000)),
            ],
          }),
        ],
        4.3,
      );
      expect(failure).toMatchObject({ kind: 'content-filter', billable: true });
      expect(callsOf(seen)).toEqual([]);
      // The refusal, the three pieces of words and the words of the frame; the call that crossed (its 300,000 and its name) and the next call
      // (its name and its 100,000).
      expect(withheldOf(seen)).toEqual([
        { type: 'withheld', characters: 2 + 1_500_000 + 300_000 + 300_000 + 4 + 8 + 100_000 },
      ]);
      expect(meter.summary().total).toMatchObject({ requests: 1, outputTokens: 550_004 });
      expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
    });

    // A frame that tells of an error is counted for what it wrote beside the error, and when that is what crosses the limit, as the others are.
    it('counts all that a frame wrote beside an error when it crosses the limit, the calls that come after its words as well', async () => {
      const failed = {
        error: { message: 'The server is overloaded', code: 'server_error' },
        choices: [
          {
            index: 0,
            delta: {
              content: 'a'.repeat(600_000),
              tool_calls: [call(0, 'save', 'x'.repeat(200_000))],
            },
          },
        ],
      };
      const { meter, seen, failure } = await ran(
        [...texts(500_000, 500_000, 500_000), failed],
        4.3,
      );
      expect(failure).toMatchObject({ kind: 'server', billable: true });
      expect(callsOf(seen)).toEqual([]);
      expect(withheldOf(seen)).toEqual([{ type: 'withheld', characters: 600_000 + 4 + 200_000 }]);
      expect(meter.summary().total).toMatchObject({ requests: 1, outputTokens: 575_001 });
      expect(() => meter.assertAllowed(CLOUD)).toThrow(/monthly spending limit/i);
    });
  });
});

describe('a count the provider gives only in part, or wrongly', () => {
  it('estimates the count it left out and uses the one it gave', async () => {
    const { meter } = setup();
    await drain(
      meter.observe(
        events([provider(CLOUD), text('x'.repeat(80)), { type: 'usage', inputTokens: 7 }, done]),
        REQUEST,
      ),
    );
    expect(meter.summary().total).toMatchObject({ inputTokens: 7, outputTokens: 20 });
  });

  it('does the same the other way round', async () => {
    const { meter } = setup();
    await drain(
      meter.observe(
        events([provider(CLOUD), text('x'.repeat(80)), { type: 'usage', outputTokens: 5 }, done]),
        REQUEST,
      ),
    );
    expect(meter.summary().total).toMatchObject({ inputTokens: 100, outputTokens: 5 });
  });

  it('does not take a count of zero for a real one: nothing is sent, or written, in no tokens', async () => {
    const { meter } = setup(0.0001);
    await drain(
      meter.observe(events([provider(CLOUD), text('x'.repeat(80)), usage(0, 0), done]), REQUEST),
    );
    expect(meter.summary().total).toMatchObject({ inputTokens: 100, outputTokens: 20 });
    expect(() => meter.assertAllowed(CLOUD)).toThrow(/spending limit/);
  });

  it.each([
    ['more than a request can hold', 1e15],
    ['beyond what a number can count exactly', Number.MAX_SAFE_INTEGER + 1],
    ['not a number', Number.NaN],
    ['without end', Number.POSITIVE_INFINITY],
    ['below nothing', -5],
  ])('does not take a count that is %s for a real one', async (_why, nonsense) => {
    const { meter } = setup();
    await drain(
      meter.observe(
        events([provider(CLOUD), text('x'.repeat(80)), usage(nonsense, nonsense), done]),
        REQUEST,
      ),
    );
    expect(meter.summary().total).toMatchObject({ inputTokens: 100, outputTokens: 20 });
  });

  it('keeps what was spent before when a provider reports a count that no file could hold, even after a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'beekeeper-usage-'));
    try {
      const open = (): JsonStore<UsageFile> =>
        new JsonStore({
          filePath: join(dir, 'usage.json'),
          defaults: emptyUsageFile,
          parse: (raw) => UsageFileSchema.parse(raw),
        });
      const store = open();
      const meter = new UsageMeter({ store, now: () => DEC_18, limitUsd: () => 1_000 });
      meter.record(CLOUD, { inputTokens: 1_000_000, outputTokens: 0 });
      meter.record(CLOUD, { inputTokens: Number.MAX_SAFE_INTEGER + 1, outputTokens: 1e300 });
      store.flushSync();
      const again = new UsageMeter({ store: open(), now: () => DEC_18, limitUsd: () => 1_000 });
      expect(again.summary().total.requests).toBe(2);
      expect(again.summary().total.costUsd).toBeGreaterThanOrEqual(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('many requests that each cost less than a microdollar', () => {
  // A token of this model costs a ten-millionth of a dollar: what it costs is not lost to the rounding of a request.
  const CHEAP = info('cheap', { price: { inputPerMillion: 0.1, outputPerMillion: 0.1 } });
  const LIMIT = 0.001;
  const recordMany = (meter: UsageMeter, times: number): void => {
    for (let at = 0; at < times; at += 1) meter.record(CHEAP, { inputTokens: 1, outputTokens: 0 });
  };
  const thrownBy = (action: () => void): unknown => {
    try {
      action();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  it('add up to what they cost, and a limit that they reach is reached, in this meter and in one that is made after a restart', () => {
    const { meter, store, clock } = setup(LIMIT);
    recordMany(meter, 10_000);
    expect(meter.summary().total.costUsd).toBeCloseTo(0.001, 8);
    expect(() => meter.assertAllowed(CHEAP)).toThrow(/spending limit/);
    const restarted = new UsageMeter({ store, now: () => clock.time, limitUsd: () => LIMIT });
    expect(thrownBy(() => restarted.assertAllowed(CHEAP))).toMatchObject({ kind: 'budget' });
    expect(thrownBy(() => restarted.reserve(CHEAP, REQUEST))).toMatchObject({ kind: 'budget' });
  });

  it('are not yet the limit when they come to less than it', () => {
    const { meter } = setup(LIMIT);
    recordMany(meter, 9_999);
    expect(() => meter.assertAllowed(CHEAP)).not.toThrow();
  });

  it('are what the file holds after a restart: what is written and read again is the same sum, and the limit stands', () => {
    const dir = mkdtempSync(join(tmpdir(), 'beekeeper-usage-'));
    try {
      const open = (): JsonStore<UsageFile> =>
        new JsonStore({
          filePath: join(dir, 'usage.json'),
          defaults: emptyUsageFile,
          parse: (raw) => UsageFileSchema.parse(raw),
        });
      const store = open();
      recordMany(new UsageMeter({ store, now: () => DEC_18, limitUsd: () => LIMIT }), 10_000);
      store.flushSync();
      const again = new UsageMeter({ store: open(), now: () => DEC_18, limitUsd: () => LIMIT });
      expect(again.summary().total.costUsd).toBe(0.001);
      expect(again.summary().remainingUsd).toBe(0);
      expect(thrownBy(() => again.assertAllowed(CHEAP))).toMatchObject({ kind: 'budget' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('estimating what a request sends', () => {
  const tokens = (request: ChatRequest): number => estimateInputTokens(request);

  it('goes by four characters to a token, rounded up', () => {
    expect(estimateTokens(0)).toBe(0);
    expect(estimateTokens(1)).toBe(1);
    expect(estimateTokens(4)).toBe(1);
    expect(estimateTokens(5)).toBe(2);
  });

  it('counts the text of every message, the tool calls and the tool descriptions', () => {
    const request: ChatRequest = {
      messages: [
        { role: 'system', content: 'a'.repeat(40) },
        { role: 'user', content: [{ type: 'text', text: 'b'.repeat(40) }] },
        {
          role: 'assistant',
          content: 'c'.repeat(40),
          toolCalls: [{ id: '1', name: 'tool', arguments: '{"x":1}' }],
        },
        { role: 'tool', toolCallId: '1', content: 'd'.repeat(40) },
      ],
      tools: [{ name: 'tool', description: 'e'.repeat(8), parameters: { type: 'object' } }],
    };
    const characters =
      40 * 4 + 'tool'.length + '{"x":1}'.length + 'tool'.length + 8 + '{"type":"object"}'.length;
    expect(tokens(request)).toBe(estimateTokens(characters));
  });

  it('counts a picture as a fixed amount of tokens, whatever its bytes', () => {
    const picture = (data: string): ChatRequest => ({
      messages: [{ role: 'user', content: [{ type: 'image', mimeType: 'image/png', data }] }],
    });
    expect(tokens(picture('AAAA'))).toBe(800);
    expect(tokens(picture('A'.repeat(100_000)))).toBe(800);
  });
});

describe('counting a request that carries memories', () => {
  const OTHER = info('other');
  // 40 characters of question: 10 tokens. With 400 characters of memories as a message: 110.
  const asked: ChatRequest = {
    messages: [{ role: 'user', content: 'q'.repeat(40) }],
    memory: 'm'.repeat(400),
  };
  const memory = (i: ProviderInfo, included: boolean): RunEvent => ({
    type: 'memory',
    included,
    info: i,
  });
  const input = (meter: UsageMeter, id: string): number | undefined =>
    meter.summary().byProvider.find((entry) => entry.id === id)?.counts.inputTokens;

  it('counts the memories for the provider that was given them', async () => {
    const { meter } = setup();
    await drain(
      meter.observe(events([provider(CLOUD), memory(CLOUD, true), text('Hi'), done]), asked),
    );
    expect(input(meter, 'cloud')).toBe(110);
  });

  it('does not count them for a provider that was not given them', async () => {
    const { meter } = setup();
    await drain(
      meter.observe(events([provider(CLOUD), memory(CLOUD, false), text('Hi'), done]), asked),
    );
    expect(input(meter, 'cloud')).toBe(10);
  });

  it('does not count them for a provider that was told nothing about them', async () => {
    const { meter } = setup();
    await drain(meter.observe(events([provider(CLOUD), text('Hi'), done]), asked));
    expect(input(meter, 'cloud')).toBe(10);
  });

  it('counts each attempt for what it was sent: the first was given them and failed after its request went out, the next was not', async () => {
    const { meter } = setup();
    await drain(
      meter.observe(
        events([
          provider(CLOUD),
          memory(CLOUD, true),
          { type: 'attempt-failed', info: CLOUD, billable: true },
          { type: 'fallback', from: CLOUD, to: OTHER, reason: 'network' },
          provider(OTHER),
          memory(OTHER, false),
          text('Hi'),
          done,
        ]),
        asked,
      ),
    );
    expect(input(meter, 'cloud')).toBe(110);
    expect(input(meter, 'other')).toBe(10);
  });

  it('does not carry what one attempt was given over to the next, which was told nothing', async () => {
    const { meter } = setup();
    await drain(
      meter.observe(
        events([
          provider(CLOUD),
          memory(CLOUD, true),
          { type: 'attempt-failed', info: CLOUD, billable: true },
          { type: 'fallback', from: CLOUD, to: OTHER, reason: 'network' },
          provider(OTHER),
          text('Hi'),
          done,
        ]),
        asked,
      ),
    );
    expect(input(meter, 'other')).toBe(10);
  });

  it('goes by what the provider reported, with the memories or without', async () => {
    const { meter } = setup();
    await drain(
      meter.observe(
        events([provider(CLOUD), memory(CLOUD, true), text('Hi'), usage(77, 5), done]),
        asked,
      ),
    );
    expect(input(meter, 'cloud')).toBe(77);
  });

  it('does not count the field itself: what is sent to a provider is counted, as the message it goes as', () => {
    expect(estimateInputTokens(asked)).toBe(10);
  });

  // p5-code-review P1 (spending): a provider is let in for the request that it is sent, which holds the memories when it is given them and is the
  // question alone when it is not. The first of these used to say that whether a provider is given the memories is not known when it is let in,
  // and held the question alone whatever the provider was sent: a request that carried a block was charged for it when it was counted, and had not
  // been looked at against the limit with it.
  describe('let in for the request that it is sent', () => {
    // Room for the question (10 tokens, $0.00002) but not for the memories as well (110 tokens, $0.00022), with one question in flight.
    const withMemories = requestForProvider(asked, true);
    const questionAlone = requestForProvider(asked, false);

    it('holds what the request that it is sent is expected to cost: the memories as well, for a provider that is given them', () => {
      const { meter } = setup(0.0002);
      meter.tally(asked).admit(CLOUD, withMemories);
      expect(() => meter.tally(asked).admit(OTHER)).toThrow(/monthly spending limit/i);
    });

    it('holds the question alone for a provider that is not given them', () => {
      const { meter } = setup(0.0002);
      meter.tally(asked).admit(CLOUD, questionAlone);
      expect(() => meter.tally(asked).admit(OTHER)).not.toThrow();
    });

    it('holds the request as it was given when no other is said, which is the question alone: the memories go to a provider only when the filter says so', () => {
      const { meter } = setup(0.0002);
      meter.tally(asked).admit(CLOUD);
      expect(() => meter.tally(asked).admit(OTHER)).not.toThrow();
    });

    it('refuses a provider whose request does not fit among the ones in flight, though the question alone would, and holds nothing for it', () => {
      const { meter } = setup(0.00023);
      meter.tally(asked).admit(CLOUD, questionAlone);
      expect(() => meter.tally(asked).admit(OTHER, withMemories)).toThrow(
        /monthly spending limit/i,
      );
      // Nothing is held for the one that was refused: another question fits in what is left.
      expect(() => meter.tally(asked).admit(OTHER, questionAlone)).not.toThrow();
    });

    it('holds what the last admission asked for, and lets go of what it held before for the same run', () => {
      const { meter } = setup(0.0002);
      const tally = meter.tally(asked);
      tally.admit(CLOUD, withMemories);
      tally.admit(OTHER, questionAlone);
      expect(() => meter.tally(asked).admit(CLOUD)).not.toThrow();
    });

    it('lets go of what it held when it refuses the next: a run does not keep a promise for a provider that was kept out', () => {
      // Two questions in flight ($0.00004) leave room for a third ($0.00002 more), but not for one that holds the memories as well.
      const { meter } = setup(0.00005);
      const tally = meter.tally(asked);
      tally.admit(CLOUD, questionAlone);
      meter.tally(asked).admit(OTHER, questionAlone);
      expect(() => tally.admit(CLOUD, withMemories)).toThrow(/monthly spending limit/i);
      // Its own promise went with the refusal: had it been kept, there would be no room for another question.
      expect(() => meter.tally(asked).admit(OTHER, questionAlone)).not.toThrow();
    });
  });
});

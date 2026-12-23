import { describe, expect, it, vi } from 'vitest';
import type { TidyResult } from '@shared/hive/extras/learned';
import { DAILY, DailyTidy } from '@main/hive/extras/learned/daily';
import { createFakeLogger } from '../../../commands/helpers';
import { flush, gate } from '../support/fakes';
import { FakeTimers } from '../support/timers';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const DID: TidyResult = { ok: true, did: { folded: 0, apps: 0, picks: 0, folders: 0, months: 0 } };

function setup() {
  const state = { enabled: true, due: true, result: DID };
  const run = vi.fn<() => Promise<TidyResult>>(() => Promise.resolve(state.result));
  const timers = new FakeTimers();
  const logger = createFakeLogger();
  const daily = new DailyTidy({
    enabled: () => state.enabled,
    due: () => state.due,
    run,
    timers,
    logger,
  });
  // One object, so that what a test sets is what the tidying looks at.
  return Object.assign(state, { run, timers, logger, daily });
}

describe('DailyTidy: the daily tidying of what was learned', () => {
  it('has no timer at all while learning is off, and has one when it is turned on, and none again when it is turned off', () => {
    const world = setup();
    world.enabled = false;
    world.daily.start();
    expect(world.timers.count).toBe(0);
    world.enabled = true;
    world.daily.modeChanged();
    expect(world.timers.waits).toEqual([DAILY.first]);
    world.enabled = false;
    world.daily.modeChanged();
    expect(world.timers.count).toBe(0);
  });

  it('looks for the first time two minutes after it was started, and tidies only when it is due, and looks again an hour later', async () => {
    const world = setup();
    world.daily.start();
    expect(world.timers.waits).toEqual([2 * MINUTE]);
    world.due = false;
    await world.timers.fire();
    expect(world.run).not.toHaveBeenCalled();
    expect(world.timers.waits).toEqual([HOUR]);
    world.due = true;
    await world.timers.fire();
    expect(world.run).toHaveBeenCalledTimes(1);
    expect(world.timers.waits).toEqual([HOUR]);
  });

  it('does not look at what was learned while learning is off, whatever a timer that was set before says', async () => {
    const world = setup();
    world.daily.start();
    world.enabled = false;
    await world.timers.fire();
    expect(world.run).not.toHaveBeenCalled();
    expect(world.timers.count).toBe(0);
  });

  it('is one timer however often it is started or told of the switch, and none after it was stopped', async () => {
    const world = setup();
    world.daily.start();
    world.daily.start();
    world.daily.modeChanged();
    world.daily.modeChanged();
    expect(world.timers.count).toBe(1);
    const callback = world.timers.callback();
    world.daily.stop();
    expect(world.timers.count).toBe(0);
    callback();
    await flush();
    expect(world.run).not.toHaveBeenCalled();
    world.daily.modeChanged();
    expect(world.timers.count).toBe(0);
  });

  it('does not set a second timer while a tidying is under way, and sets one when it is over', async () => {
    const world = setup();
    const held = gate();
    world.run.mockImplementationOnce(async () => {
      await held.promise;
      return DID;
    });
    world.daily.start();
    const fired = world.timers.fire();
    await flush();
    world.enabled = false;
    world.daily.modeChanged();
    world.enabled = true;
    world.daily.modeChanged();
    expect(world.timers.count).toBe(0);
    held.open();
    await fired;
    expect(world.timers.count).toBe(1);
  });

  it('sets no timer when it is stopped while a tidying is under way', async () => {
    const world = setup();
    const held = gate();
    world.run.mockImplementationOnce(async () => {
      await held.promise;
      return DID;
    });
    world.daily.start();
    const fired = world.timers.fire();
    await flush();
    world.daily.stop();
    held.open();
    await fired;
    expect(world.timers.count).toBe(0);
  });

  it('starts the waits over when a look finds that nothing is due, after tidyings that failed', async () => {
    const world = setup();
    world.result = { ok: false, reason: 'write-failed' };
    world.daily.start();
    await world.timers.fire();
    await world.timers.fire();
    expect(world.timers.waits).toEqual([4 * HOUR]);
    world.due = false;
    await world.timers.fire();
    expect(world.timers.waits).toEqual([HOUR]);
  });

  it('tries again later and later when the file cannot be written, a day at the most, and starts over when it is', async () => {
    const world = setup();
    world.result = { ok: false, reason: 'write-failed' };
    world.daily.start();
    const waits: number[] = [];
    for (let n = 0; n < 7; n += 1) {
      await world.timers.fire();
      waits.push(...world.timers.waits);
    }
    expect(waits).toEqual([2 * HOUR, 4 * HOUR, 8 * HOUR, 16 * HOUR, DAY, DAY, DAY]);
    world.result = DID;
    await world.timers.fire();
    expect(world.timers.waits).toEqual([HOUR]);
  });

  it('does not take a refusal that is none of the disk for a failure: a private session, learning off or a change while it waited', async () => {
    const world = setup();
    world.daily.start();
    for (const reason of ['private', 'off', 'stale'] as const) {
      world.result = { ok: false, reason };
      await world.timers.fire();
      expect(world.timers.waits).toEqual([HOUR]);
    }
  });

  it('says in fixed words that it could not, and goes on, when it throws', async () => {
    const world = setup();
    world.run.mockRejectedValueOnce(new Error('C:\\Users\\Someone\\secret.docx'));
    world.daily.start();
    await world.timers.fire();
    expect(world.logger.warn).toHaveBeenCalledTimes(1);
    expect(world.logger.warn).toHaveBeenCalledWith(
      'The daily tidying of what was learned could not be made',
      expect.anything(),
    );
    expect(world.timers.waits).toEqual([2 * HOUR]);
  });
});

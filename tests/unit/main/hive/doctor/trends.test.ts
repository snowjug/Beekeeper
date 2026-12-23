/**
 * What kept happening over time (DO-11) said with a check of the PC: from the history that the user keeps, and never read for a private request.
 */
import { describe, expect, it, vi } from 'vitest';
import { TREND_VERSION, type TrendBucket, type TrendHistory } from '@shared/hive/doctor/trends';
import { call, done, text } from '../tools/support/queenHarness';
import { queenFor, run, toldAfter } from './queenSupport';
import { GIB, START, setup } from './support';

/** Eight hours of looks before the start, with the memory almost full all the time. */
const busyHistory = (): TrendHistory => ({
  version: TREND_VERSION,
  buckets: Array.from({ length: 48 }, (_unused, index): TrendBucket => ({
    at: START - (48 - index) * 600_000,
    looks: 10,
    memory: 90,
    memoryHigh: 10,
    cpuLooks: 10,
    cpu: 85,
    cpuHigh: 5,
    free: 100 * GIB,
    size: 200 * GIB,
  })),
});

function world(history: TrendHistory | null = busyHistory()) {
  let reads = 0;
  const s = setup(undefined, {
    trends: {
      read: () => {
        reads += 1;
        return history;
      },
      changed: () => () => false,
    },
  });
  return { s, reads: () => reads };
}

const signal = () => new AbortController().signal;

describe('what kept happening, with a check of the PC', () => {
  // c-cor 141559 F2: the rate that is said is the one that the days left are counted with, not the loss over all the days.
  it('says how much the drive usually loses a day, which is the rate of its forecast', async () => {
    const days = [100, 40, 38, 36, 34];
    const falling: TrendHistory = {
      version: TREND_VERSION,
      buckets: days.map((free, index): TrendBucket => ({
        at: START - (days.length - 1 - index) * 86_400_000,
        looks: 10,
        memory: 40,
        memoryHigh: 0,
        cpuLooks: 0,
        cpu: 0,
        cpuHigh: 0,
        free: free * GIB,
        size: 200 * GIB,
      })),
    };
    const { s } = world(falling);
    const found = await s.service.diagnose('task:task-1', signal());
    if (!found.ok) throw new Error('no check');
    const drive = s.service
      .withTrends(found.diagnosis, false)
      .findings.find((one) => one.rule === 'trend-disk');
    expect(drive?.summary).toContain('usually about 2 GB a day. At that rate');
  });

  it('adds the findings of the last day with their records, the worst first', async () => {
    const { s } = world();
    const found = await s.service.diagnose('task:task-1', signal());
    if (!found.ok) throw new Error('no check');

    const told = s.service.withTrends(found.diagnosis, false);

    expect(told.findings.map((one) => one.rule)).toEqual(
      expect.arrayContaining(['trend-memory', 'trend-cpu']),
    );
    expect(told.findings.find((one) => one.rule === 'trend-memory')?.summary).toContain(
      '100% of the 8 hours that Beekeeper watched',
    );
    expect(told.evidence.map((one) => one.id)).toEqual(
      expect.arrayContaining(['trend.memory', 'trend.cpu']),
    );
    const ranks = told.findings.map((one) => ['info', 'warning', 'problem'].indexOf(one.severity));
    expect(ranks).toEqual([...ranks].sort((a, b) => b - a));
  });

  it('reads nothing for a private request, or while the doctor is off, and says nothing where there is no history', async () => {
    const { s, reads } = world();
    const found = await s.service.diagnose('task:task-1', signal());
    if (!found.ok) throw new Error('no check');

    expect(s.service.withTrends(found.diagnosis, true)).toBe(found.diagnosis);
    s.state.enabled = false;
    expect(s.service.withTrends(found.diagnosis, false)).toBe(found.diagnosis);
    expect(reads()).toBe(0);

    const none = world(null);
    const other = await none.s.service.diagnose('task:task-1', signal());
    if (!other.ok) throw new Error('no check');
    expect(none.s.service.withTrends(other.diagnosis, false)).toBe(other.diagnosis);
  });

  it('is told in the health view too', async () => {
    const { s } = world();
    const found = await s.service.look(signal());

    expect(found.ok && found.diagnosis.findings.map((one) => one.rule)).toContain('trend-memory');
  });

  it('is told to the model by check_pc', async () => {
    const { s } = world();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [text('Your memory has often been full.'), done],
    ]);

    await run(built);

    expect(toldAfter(built, 1)).toContain('Memory is often almost full');
    expect(toldAfter(built, 1)).toContain('The processor is often busy');
  });

  it('is not remembered again as a finding of the day', async () => {
    const { s } = world();
    const noted = vi.spyOn(s.service, 'noteSeen');
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [text('ok'), done],
    ]);

    await run(built);

    expect(noted).toHaveBeenCalled();
    expect(noted.mock.calls[0]?.[1].findings.map((one) => one.rule)).not.toContain('trend-memory');
  });
});

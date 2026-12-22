/**
 * The notices of the doctor (DO-17): a look once a minute while they are on, and only then; a notice after the level has held, seldom, and never in a private session, under Guardian's
 * Never, on a locked screen, from a look that was under way when something changed, or when its time could not be written first.
 */
import { describe, expect, it, vi } from 'vitest';
import { createDoctorMonitor, createSampler } from '@main/doctor/monitor';
import { createNoticeStore } from '@main/doctor/noticeStore';
import { createTrendStore } from '@main/doctor/trendStore';
import type { Look } from '@main/hive/doctor/notices';
import type { Notice } from '@main/notifier';
import { createFakeLogger } from '../commands/helpers';
import { FakeFiles } from '../hive/extras/support/fakes';

const GIB = 1024 ** 3;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SAFE = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(text, 'utf8'),
  decryptString: (sealed: Buffer) => sealed.toString('utf8'),
};

const look = (memory: number, cpu: number | null = 5, freeGiB = 100): Look => ({
  cpuPercent: cpu,
  memory: { usedBytes: (memory / 100) * 16 * GIB, totalBytes: 16 * GIB },
  systemDrive: { name: 'C:', freeBytes: freeGiB * GIB, totalBytes: 200 * GIB },
});

function world() {
  const state = {
    on: true,
    allowed: true,
    locked: false,
    private: false,
    holding: false,
    mono: 0,
    wall: Date.UTC(2026, 11, 22, 12),
    figures: look(96),
    /** A look that is under way waits for this. */
    gate: Promise.resolve(),
    sampled: 0,
    opened: 0,
    history: false,
    answer: 'shown' as 'shown' | 'held',
  };
  const files = new FakeFiles();
  const trendFiles = new FakeFiles();
  const notices: Notice[] = [];
  const timers: Array<{ milliseconds: number; cancelled: boolean }> = [];
  const logger = createFakeLogger();
  /** A monitor as a start of the program makes it: over the same files. */
  const start = () => {
    const store = createNoticeStore({
      dir: 'unused',
      secret: SAFE,
      enabled: () => state.on,
      isPrivate: () => state.private,
      logger,
      files,
    });
    const trends = createTrendStore({
      dir: 'unused',
      secret: SAFE,
      enabled: () => state.history,
      isPrivate: () => state.private,
      days: () => 7,
      now: () => state.wall,
      logger,
      files: () => trendFiles,
    });
    const monitor = createDoctorMonitor({
      on: () => state.on,
      history: { on: () => state.history, store: trends },
      allowed: () => state.allowed && !state.private,
      locked: () => state.locked,
      store,
      notifier: {
        notify: (notice) => {
          notices.push(notice);
          return state.answer;
        },
        holding: () => state.holding,
      },
      open: () => (state.opened += 1),
      logger,
      sampler: () => async () => {
        state.sampled += 1;
        await state.gate;
        return state.figures;
      },
      now: () => state.wall,
      monotonic: () => state.mono,
      every: (milliseconds) => {
        const timer = { milliseconds, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    });
    return { store, monitor, trends };
  };
  const first = start();
  /** So many looks, a minute apart. */
  const pass = async (looks = 1, monitor = first.monitor): Promise<void> => {
    for (let count = 0; count < looks; count += 1) {
      state.mono += MINUTE;
      state.wall += MINUTE;
      await monitor.look();
    }
  };
  const later = (milliseconds: number): void => {
    state.mono += milliseconds;
    state.wall += milliseconds;
  };
  const titles = () => notices.map((notice) => notice.title);
  return { state, files, notices, titles, timers, start, pass, later, ...first };
}

describe('the looks', () => {
  it('has no timer and takes no look while it is off, and forgets the times when it is turned off', async () => {
    const w = world();
    w.state.on = false;
    w.monitor.refresh();
    await w.pass(5);
    expect(w.timers).toEqual([]);
    expect(w.state.sampled).toBe(0);
    expect(w.files.stored.size).toBe(0);

    w.state.on = true;
    w.monitor.refresh();
    expect(w.timers).toEqual([{ milliseconds: MINUTE, cancelled: false }]);
    await w.pass(3);
    expect(w.notices).toHaveLength(1);
    expect(w.store.view().value.last).toBe(w.state.wall);

    w.state.on = false;
    w.monitor.refresh();
    await w.store.idle();
    expect(w.timers[0]?.cancelled).toBe(true);
    expect(w.store.view().value).toEqual({ version: 1, last: null, kinds: {} });
  });

  it('says it once the level has held for three looks, in fixed words, and a click opens the bar', async () => {
    const w = world();
    await w.pass(2);
    expect(w.notices).toEqual([]);
    await w.pass(1);
    expect(w.notices).toEqual([
      {
        title: 'Your PC’s memory is almost full',
        body: 'Ask Beekeeper “why is my PC slow?” to see what is using it.',
        kind: 'informational',
        onClick: expect.any(Function) as () => void,
      },
    ]);
    w.notices[0]?.onClick?.();
    expect(w.state.opened).toBe(1);
    await w.pass(30);
    expect(w.notices).toHaveLength(1);
  });

  it('is quiet for a day, after a restart too, and then says another kind', async () => {
    const w = world();
    await w.pass(3);
    const again = w.start();
    w.state.figures = look(96, 5, 1);
    await w.pass(3, again.monitor);
    expect(w.notices).toHaveLength(1);
    w.later(DAY);
    await w.pass(3, again.monitor);
    expect(w.titles()).toEqual([
      'Your PC’s memory is almost full',
      'The drive of Windows is almost full',
    ]);
  });

  it('reads nothing in a private session or under Never, and nothing on a locked screen', async () => {
    const w = world();
    for (const quiet of [
      () => (w.state.private = true),
      () => (w.state.allowed = false),
      () => (w.state.locked = true),
    ]) {
      Object.assign(w.state, { private: false, allowed: true, locked: false });
      quiet();
      await w.pass(4);
    }
    expect(w.state.sampled).toBe(0);
    expect(w.notices).toEqual([]);
  });

  it('begins the three looks again after a late one (a PC that slept), and after a look that was not high', async () => {
    const w = world();
    await w.pass(2);
    w.later(10 * MINUTE);
    await w.pass(2);
    w.state.figures = look(50);
    await w.pass(1);
    w.state.figures = look(96);
    await w.pass(2);
    expect(w.notices).toEqual([]);
    await w.pass(1);
    expect(w.notices).toHaveLength(1);
  });

  it('makes none and counts none while focus mode asks for quiet', async () => {
    const w = world();
    w.state.holding = true;
    await w.pass(5);
    expect(w.notices).toEqual([]);
    expect(w.files.stored.size).toBe(0);
    w.state.holding = false;
    await w.pass(1);
    expect(w.notices).toHaveLength(1);
  });

  it('does nothing with a look that was under way when it was switched off and on again', async () => {
    const w = world();
    await w.pass(2);
    let open: () => void = () => undefined;
    w.state.gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const under = w.pass(1);
    w.state.on = false;
    w.monitor.refresh();
    w.state.on = true;
    w.monitor.refresh();
    open();
    await under;
    expect(w.notices).toEqual([]);
    // What was seen before is not one stretch with what is seen after.
    await w.pass(2);
    expect(w.notices).toEqual([]);
    await w.pass(1);
    expect(w.notices).toHaveLength(1);
  });

  it('shows none whose time could not be written, and tries again at the next look', async () => {
    const w = world();
    w.files.plan('memory.bin', { fail: new Error('disk full') });
    await w.pass(3);
    expect(w.notices).toEqual([]);
    await w.pass(1);
    expect(w.notices).toHaveLength(1);
  });

  // c-adv 120211 F3, c-cor 105851 F1: a notice that was never shown counted for the day and the week.
  it('does not count a notice that a lock or focus mode keeps from being shown, while or after its time is written', async () => {
    for (const block of ['locked', 'holding'] as const) {
      const w = world();
      let open = (): void => undefined;
      w.files.plan('memory.bin', { wait: new Promise<void>((resolve) => (open = resolve)) });
      await w.pass(2);
      const third = w.pass(1);
      await vi.waitFor(() => expect(w.files.log).toContain('write memory.bin'));
      w.state[block] = true;
      open();
      await third;
      expect(w.notices, block).toEqual([]);
      w.state[block] = false;
      await w.pass(3);
      expect(w.notices, block).toHaveLength(1);
    }

    const held = world();
    held.state.answer = 'held';
    await held.pass(3);
    expect(held.store.view().value).toEqual({ version: 1, last: null, kinds: {} });
    held.state.answer = 'shown';
    await held.pass(1);
    expect(held.notices).toHaveLength(2);
  });

  it('puts a damaged file aside, and waits as if a notice had just been made', async () => {
    const w = world();
    await w.pass(3);
    const bytes = w.files.stored.get('memory.bin');
    if (bytes === undefined) throw new Error('nothing was written');
    bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 0xff;
    const again = w.start();
    w.later(2 * DAY);
    await w.pass(3, again.monitor);
    expect(w.files.aside).toHaveLength(1);
    expect(w.notices).toHaveLength(1);
    expect(again.store.view().value.last).not.toBeNull();
    w.later(DAY);
    w.state.figures = look(50, 99);
    await w.pass(3, again.monitor);
    expect(w.notices).toHaveLength(2);
  });
});

describe('the history of the figures (DO-11)', () => {
  /** The ten-minute marks of the buckets that are kept, in minutes after the start, and how many looks each holds. */
  const kept = (w: ReturnType<typeof world>) =>
    w.trends
      .read()
      ?.buckets.map((one) => [(one.at - Date.UTC(2026, 11, 22, 12)) / MINUTE, one.looks]) ?? [];

  it('keeps ten minutes at a time while the history is on, and says nothing unless the notices are', async () => {
    const w = world();
    w.state.on = false;
    w.state.history = true;
    w.monitor.refresh();
    expect(w.timers).toEqual([{ milliseconds: MINUTE, cancelled: false }]);

    await w.pass(25);

    expect(kept(w)).toEqual([
      [0, 9],
      [10, 10],
    ]);
    expect(w.trends.read()?.buckets[1]).toMatchObject({ memoryHigh: 10, cpuHigh: 0 });
    expect(w.notices).toEqual([]);
    expect(w.files.stored.size).toBe(0);
    w.state.history = false;
    w.monitor.refresh();
    expect(w.timers.at(-1)?.cancelled).toBe(true);
  });

  it('drops what was being filled on a locked screen, under Never and in a private session', async () => {
    for (const [pause, resume] of [
      ['locked', false],
      ['allowed', true],
      ['private', false],
    ] as const) {
      const w = world();
      w.state.history = true;
      await w.pass(3);
      w.state[pause] = !resume;
      await w.pass(1);
      w.state[pause] = resume;
      await w.pass(6);

      // Of 12:00 to 12:09 only the looks after the pause are kept.
      expect(kept(w), pause).toEqual([[0, 5]]);
    }
  });
});

describe('a look of the processors', () => {
  it('is the average since the look before, so the first has none', async () => {
    let ticks = 0;
    const sample = createSampler({
      cpus: () => [{ times: { user: 90 * ticks, nice: 0, sys: 0, idle: 10 * ticks, irq: 0 } }],
      totalmem: () => 16 * GIB,
      freemem: () => 4 * GIB,
      statfs: () => Promise.resolve({ bsize: 4096, blocks: 100, bavail: 10 }),
      env: { SystemDrive: 'C:' },
    });
    ticks = 1;
    expect((await sample()).cpuPercent).toBeNull();
    ticks = 2;
    expect(await sample()).toEqual({
      cpuPercent: 90,
      memory: { usedBytes: 12 * GIB, totalBytes: 16 * GIB },
      systemDrive: { name: 'C:', freeBytes: 40_960, totalBytes: 409_600 },
    });
  });
});

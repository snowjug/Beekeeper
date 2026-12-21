/**
 * The timers that a file holds, while a program has the file open and after it lets go (c-cor aa44e55 F2, P1): nothing is armed from the empty document that stands for a file that cannot be read,
 * and nothing looked at the file again, so that the alarms and the reminders of the user stayed silent after the lock was let go, until some other operation read the document. The service now looks
 * at the file again by itself (after a second, two, four, to half a minute), arms what it holds, and looks no more once it is read or after it is disposed.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';
import type * as NodeFsPromises from 'node:fs/promises';
import type { Logger } from '@shared/logger';
import { property } from '../../support/property';
import { FakeClock } from '../commands/productivity/fakes';
import { locks } from './lockedFiles';

vi.mock('node:fs', async (original) => {
  const { faultyFs } = await import('./lockedFiles');
  return faultyFs(await original<typeof NodeFs>());
});
vi.mock('node:fs/promises', async (original) => {
  const { faultyFsPromises } = await import('./lockedFiles');
  return faultyFsPromises(await original<typeof NodeFsPromises>());
});

const { TimersServiceImpl, openTimersStore } = await import('@main/services/timers');

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const START = Date.UTC(2026, 11, 21, 12, 0, 0);

let dir: string;
let clock: FakeClock;
/** The stores that a test opened: what they hold is written before the folder is taken away, so that no write comes later and makes the folder again. */
const opened: Array<{ flushSync(): void }> = [];

const quiet = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-timers-locked-'));
  clock = new FakeClock(START);
  locks.reset();
  // The store asks for a file that cannot be read at most four times a second, by the clock that it is given: it is the clock of the test.
  vi.spyOn(Date, 'now').mockImplementation(() => clock.time);
  // A file that is held when the store starts is waited for, half a second in all: no test waits for it.
  vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
});

afterEach(() => {
  locks.reset();
  for (const store of opened.splice(0)) store.flushSync();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

interface Kept {
  label: string;
  /** When it ends, in milliseconds after the start of the test (before it when it is negative). */
  in: number;
}

/** A file of timers that was kept: the records are reminders that are running. */
function keep(name: string, records: readonly Kept[]): string {
  const filePath = join(dir, name);
  writeFileSync(
    filePath,
    JSON.stringify({
      version: 1,
      records: records.map((record, index) => ({
        id: `kept-${index}`,
        type: 'reminder',
        label: record.label,
        durationMs: 1_000,
        startedAt: START - 1_000,
        endsAt: START + record.in,
        state: 'running',
      })),
    }),
  );
  return filePath;
}

interface Fired {
  label: string;
  missed: boolean;
  at: number;
}

function service(filePath: string) {
  const store = openTimersStore(filePath, quiet());
  opened.push(store);
  const fired: Fired[] = [];
  let ids = 0;
  const timers = new TimersServiceImpl({
    store,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    newId: () => {
      ids += 1;
      return `new-${ids}`;
    },
    logger: quiet(),
  });
  timers.onFire((record, info) =>
    fired.push({ label: record.label, missed: info.missed, at: clock.time }),
  );
  return { store, timers, fired };
}

/** The reads of the file that were attempted, from the one after the `since` that were attempted before. */
const reads = (name: string, since = 0) => locks.attemptsOn(name, 'read').slice(since);

describe('the timers of a file that a program has open', () => {
  it('are armed when the program lets go of the file, though nobody asks for a timer, and what was due while it was held is fired as missed', () => {
    const filePath = keep('timers.json', [
      { label: 'tea', in: 60 * SECOND },
      { label: 'soon', in: 10 * SECOND },
      { label: 'old', in: -5 * SECOND },
    ]);
    locks.hold('timers.json', ['read']);
    const { timers, fired } = service(filePath);
    timers.start();
    expect(fired).toEqual([]);
    expect(clock.remaining()).toEqual([SECOND]);

    // The first look, after a second, finds the file held; the program lets go of it after that; the second look is two seconds later.
    clock.advance(1_500);
    expect(fired).toEqual([]);
    locks.release();
    clock.advance(1_500);

    expect(fired).toEqual([{ label: 'old', missed: true, at: START + 3 * SECOND }]);
    // Seven seconds are left of the ten of 'soon' and fifty-seven of the sixty of 'tea': the look that found the file is not waited for any more.
    expect(clock.remaining()).toEqual([7 * SECOND, 57 * SECOND]);
    clock.advance(7 * SECOND);
    expect(fired.map((entry) => [entry.label, entry.missed])).toEqual([
      ['old', true],
      ['soon', false],
    ]);
    clock.advance(MINUTE);
    expect(fired.map((entry) => entry.label)).toEqual(['old', 'soon', 'tea']);
    expect(clock.pending).toBe(0);
  });

  it.each(['EBUSY', 'EPERM', 'EACCES', 'UNKNOWN', 'EIO'])(
    'are armed when the file that could not be read (%s) can be: every failure but a missing file is a file that cannot be read now',
    (code) => {
      const filePath = keep('timers.json', [{ label: 'tea', in: 60 * SECOND }]);
      locks.hold('timers.json', ['read'], Number.POSITIVE_INFINITY, code);
      const { timers, fired } = service(filePath);
      timers.start();
      expect(clock.remaining()).toEqual([SECOND]);

      // The looks are at one, three and seven seconds: the file is held for the first two.
      clock.advance(5 * SECOND);
      expect(clock.remaining()).toEqual([2 * SECOND]);
      locks.release();
      clock.advance(2 * SECOND);

      expect(clock.remaining()).toEqual([53 * SECOND]);
      clock.advance(53 * SECOND);
      expect(fired.map((entry) => entry.label)).toEqual(['tea']);
    },
  );

  it('are armed by the first look after the lock, whenever in the half minute it is let go of', () => {
    for (const unlockedAfter of [0, 1_000, 4_000, 29_000, 61_000, 5 * MINUTE]) {
      locks.reset();
      clock = new FakeClock(START);
      const name = `timers-${unlockedAfter}.json`;
      const filePath = keep(name, [{ label: 'tea', in: 10 * MINUTE }]);
      locks.hold(name, ['read']);
      const { timers } = service(filePath);
      timers.start();

      clock.advance(unlockedAfter);
      locks.release();
      clock.advance(30 * SECOND);

      // Whichever look it was that found the file, the record is armed for the moment that it ends.
      expect(clock.remaining(), `unlocked after ${unlockedAfter} ms`).toEqual([
        10 * MINUTE - unlockedAfter - 30 * SECOND,
      ]);
    }
  });

  it('look at the file again after a second, then after as long again each time, to half a minute', () => {
    const filePath = keep('timers.json', [{ label: 'tea', in: 60 * SECOND }]);
    locks.hold('timers.json', ['read']);
    const { timers } = service(filePath);
    timers.start();

    const waits: number[] = [];
    for (let look = 0; look < 9; look += 1) {
      waits.push(...clock.remaining());
      clock.advance(clock.remaining()[0] ?? 0);
    }

    expect(waits).toEqual([1, 2, 4, 8, 16, 30, 30, 30, 30].map((seconds) => seconds * SECOND));
  });

  it('read the file no more than six times in any minute that it is held, an hour long', () => {
    const filePath = keep('timers.json', [{ label: 'tea', in: 60 * SECOND }]);
    locks.hold('timers.json', ['read']);
    const { timers } = service(filePath);
    timers.start();
    const before = reads('timers.json').length;

    clock.advance(60 * MINUTE);

    const looks = reads('timers.json', before).map((attempt) => attempt.at);
    expect(looks.length).toBeGreaterThan(100);
    for (const from of looks) {
      expect(looks.filter((at) => at >= from && at < from + MINUTE).length).toBeLessThanOrEqual(6);
    }
  });

  it('are not looked for any more once the file is read: nothing is waited for, and the file is not read again', () => {
    const filePath = keep('timers.json', [{ label: 'tea', in: 10 * MINUTE }]);
    locks.hold('timers.json', ['read']);
    const { timers } = service(filePath);
    timers.start();
    clock.advance(2 * SECOND);
    locks.release();
    clock.advance(3 * SECOND);
    expect(clock.pending).toBe(1);
    const before = reads('timers.json').length;

    clock.advance(8 * MINUTE);

    expect(clock.pending).toBe(1);
    expect(reads('timers.json', before)).toEqual([]);
  });

  it('are not looked for any more when somebody else reads the file after the program lets go of it, and are armed then', () => {
    const filePath = keep('timers.json', [{ label: 'tea', in: 10 * MINUTE }]);
    locks.hold('timers.json', ['read']);
    const { timers } = service(filePath);
    timers.start();
    expect(clock.pending).toBe(1);
    clock.advance(500);
    locks.release();
    clock.advance(300);

    // Somebody asks for the timers before the look that is waited for (it is due at a second): the file is read, what it holds is armed, and the look is not waited for any more.
    expect(timers.list().map((timer) => timer.label)).toEqual(['tea']);

    expect(clock.remaining()).toEqual([10 * MINUTE - 800]);
    const before = reads('timers.json').length;
    clock.advance(10 * MINUTE);
    expect(reads('timers.json', before)).toEqual([]);
  });

  it('stop looking once the store says that it is ready, whoever it was that read the file', () => {
    const filePath = keep('timers.json', []);
    const { store, timers } = service(filePath);
    const ready = { now: false };
    vi.spyOn(store, 'isReady').mockImplementation(() => ready.now);
    timers.start();
    expect(clock.remaining()).toEqual([SECOND]);

    clock.advance(SECOND);
    expect(clock.remaining()).toEqual([2 * SECOND]);
    ready.now = true;
    clock.advance(2 * SECOND);

    expect(clock.pending).toBe(0);
  });

  it('are not looked for after a file that holds nothing was read', () => {
    const filePath = keep('timers.json', []);
    locks.hold('timers.json', ['read']);
    const { timers } = service(filePath);
    timers.start();
    locks.release();

    clock.advance(SECOND);

    expect(clock.pending).toBe(0);
  });

  it('are not looked for at all when the file could be read at the start', () => {
    const filePath = keep('timers.json', [{ label: 'tea', in: 10 * MINUTE }]);
    const { timers } = service(filePath);
    timers.start();

    expect(clock.pending).toBe(1);
    clock.advance(30 * MINUTE);
    expect(reads('timers.json')).toHaveLength(1);
  });

  it('are not looked for twice when the timers are started again while the file is held, as they are when the PC wakes or is unlocked', () => {
    const filePath = keep('timers.json', [{ label: 'tea', in: 60 * SECOND }]);
    locks.hold('timers.json', ['read']);
    const { timers } = service(filePath);

    for (let start = 0; start < 100; start += 1) {
      timers.start();
      expect(clock.pending).toBe(1);
      clock.advance(10);
    }

    // The look that has been waited for since the first start came at the end of the second, found the file held, and waits twice as long now.
    expect(clock.remaining()).toEqual([2 * SECOND]);
  });

  it('stop being looked for when the service is disposed, and what the file holds is not armed after it', () => {
    const filePath = keep('timers.json', [{ label: 'soon', in: 10 * SECOND }]);
    locks.hold('timers.json', ['read']);
    const { timers, fired } = service(filePath);
    timers.start();
    clock.advance(5 * SECOND);
    expect(clock.pending).toBe(1);

    timers.dispose();

    expect(clock.pending).toBe(0);
    locks.release();
    const before = reads('timers.json').length;
    clock.advance(10 * MINUTE);
    expect(clock.pending).toBe(0);
    expect(fired).toEqual([]);
    expect(reads('timers.json', before)).toEqual([]);
  });
});

describe('the timers that a file holds, at every moment of a lock that is let go of', () => {
  property(
    'are armed once, fired once and looked for no more than six times a minute, and are not looked for after the service is disposed',
    (random) => {
      locks.reset();
      clock = new FakeClock(START);
      const name = `timers-${random.int(0, 1_000_000)}.json`;
      const records = random
        .list(0, 4, (index) => ({
          label: `r${index}`,
          in: random.int(-20 * SECOND, 200 * SECOND),
        }))
        .map((record) => ({ ...record, endsAt: START + record.in }));
      const filePath = keep(name, records);
      const heldAtStart = random.chance(0.85);
      const unlockedAt = START + random.int(0, 150 * SECOND);
      const disposedAt = random.chance(0.3) ? START + random.int(0, 150 * SECOND) : Infinity;
      const code = random.pick(['EBUSY', 'EPERM', 'EACCES', 'UNKNOWN', 'EIO']);
      if (heldAtStart) locks.hold(name, ['read'], Number.POSITIVE_INFINITY, code);
      const { store, timers, fired } = service(filePath);
      const seen: { recoveredAt?: number } = {};
      store.onRecovered(() => {
        seen.recoveredAt = clock.time;
      });
      timers.start();
      const startedLooking = reads(name).length;
      let disposed = false;
      let released = !heldAtStart;

      const events: Array<{ at: number; run: () => void }> = [
        { at: START + 400 * SECOND, run: () => undefined },
      ];
      if (heldAtStart) {
        events.push({
          at: unlockedAt,
          run: () => {
            locks.release();
            released = true;
          },
        });
      }
      if (disposedAt !== Infinity) {
        events.push({
          at: disposedAt,
          run: () => {
            timers.dispose();
            disposed = true;
          },
        });
      }
      events.sort((a, b) => a.at - b.at);

      const verify = (): void => {
        const now = clock.time;
        const readAt = heldAtStart ? seen.recoveredAt : START;
        const ended = disposed ? Math.min(now, disposedAt) : now;
        const expected =
          readAt === undefined
            ? []
            : records.filter((record) => record.endsAt <= ended).map((record) => record.label);
        expect(fired.map((entry) => entry.label).sort()).toEqual([...expected].sort());
        for (const entry of fired) {
          const record = records.find((candidate) => candidate.label === entry.label);
          const missed = record !== undefined && readAt !== undefined && record.endsAt <= readAt;
          expect(entry.missed).toBe(missed);
          expect(entry.at).toBe(missed ? readAt : record?.endsAt);
        }
        if (disposed) expect(clock.pending).toBe(0);
        else if (readAt === undefined) expect(clock.pending).toBe(1);
        else expect(clock.pending).toBe(records.filter((record) => record.endsAt > now).length);
        if (heldAtStart && released && !disposed && now >= unlockedAt + 30 * SECOND) {
          expect(seen.recoveredAt).toBeDefined();
          expect((seen.recoveredAt ?? Infinity) - unlockedAt).toBeLessThanOrEqual(30 * SECOND);
        }
        if (heldAtStart && !released) expect(seen.recoveredAt).toBeUndefined();
      };

      for (const event of events) {
        while (clock.time < event.at) {
          clock.advance(Math.min(random.int(1, 9 * SECOND), event.at - clock.time));
          verify();
        }
        event.run();
        verify();
      }

      const looks = reads(name, startedLooking).map((attempt) => attempt.at);
      for (const from of looks) {
        expect(looks.filter((at) => at >= from && at < from + MINUTE).length).toBeLessThanOrEqual(
          6,
        );
      }
      if (disposed) expect(looks.filter((at) => at > disposedAt)).toEqual([]);
      const recoveredAt = seen.recoveredAt;
      if (recoveredAt !== undefined) expect(looks.filter((at) => at > recoveredAt)).toEqual([]);
    },
    { runs: 40 },
  );
});

/**
 * Looking again, by itself, at what could not be done and is to be done when it can (a file that a program has open, which it lets go of a moment later): the first look comes after a second, each
 * one after it is as late again as the one before, to half a minute, and a look is never made twice at once, after it said that it is done, or after the looks were cancelled.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backoff, FIRST_LOOK_MS, LONGEST_LOOK_MS } from '@main/services/backoff';
import { FakeClock } from '../commands/productivity/fakes';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

afterEach(() => {
  vi.restoreAllMocks();
});

function setup(look: () => boolean) {
  const clock = new FakeClock(1_000_000);
  const backoff = new Backoff({ look, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  return { clock, backoff };
}

describe('the waits between two looks', () => {
  it('are a second, and then as long again as the last one, to half a minute and no longer', () => {
    const { clock, backoff } = setup(() => false);
    backoff.arm();
    const waits: number[] = [];
    for (let look = 0; look < 9; look += 1) {
      waits.push(...clock.remaining());
      clock.advance(clock.remaining()[0] ?? 0);
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 30, 30, 30, 30].map((seconds) => seconds * SECOND));
    expect(FIRST_LOOK_MS).toBe(SECOND);
    expect(LONGEST_LOOK_MS).toBe(30 * SECOND);
  });

  it('are never looked at more than six times in a minute, whatever the minute, for an hour', () => {
    const looks: number[] = [];
    const { clock, backoff } = setup(() => {
      looks.push(clock.time);
      return false;
    });
    backoff.arm();
    clock.advance(60 * MINUTE);

    expect(looks.length).toBeGreaterThan(100);
    for (const from of looks) {
      expect(looks.filter((at) => at >= from && at < from + MINUTE).length).toBeLessThanOrEqual(6);
    }
  });
});

describe('arming', () => {
  it('does not wait twice for a look that is waited for, and does not shorten its wait', () => {
    const { clock, backoff } = setup(() => false);
    backoff.arm();
    clock.advance(SECOND);
    expect(clock.remaining()).toEqual([2 * SECOND]);

    backoff.arm();
    backoff.arm();

    expect(clock.pending).toBe(1);
    expect(clock.remaining()).toEqual([2 * SECOND]);
    expect(backoff.waiting).toBe(true);
  });

  it('looks when the wait is over, and once for each wait', () => {
    const look = vi.fn(() => false);
    const { clock, backoff } = setup(look);
    backoff.arm();
    clock.advance(SECOND - 1);
    expect(look).not.toHaveBeenCalled();
    clock.advance(1);
    expect(look).toHaveBeenCalledTimes(1);
    clock.advance(2 * SECOND);
    expect(look).toHaveBeenCalledTimes(2);
  });
});

describe('being done', () => {
  it('stops looking once a look says that it is done, and begins from the first wait the next time', () => {
    let done = false;
    const look = vi.fn(() => done);
    const { clock, backoff } = setup(look);
    backoff.arm();
    clock.advance(SECOND);
    clock.advance(2 * SECOND);
    done = true;
    clock.advance(4 * SECOND);
    expect(look).toHaveBeenCalledTimes(3);

    expect(clock.pending).toBe(0);
    expect(backoff.waiting).toBe(false);
    clock.advance(10 * MINUTE);
    expect(look).toHaveBeenCalledTimes(3);

    done = false;
    backoff.arm();
    expect(clock.remaining()).toEqual([SECOND]);
  });

  it('stops when it is cancelled, takes its timer away, and begins from the first wait the next time', () => {
    const look = vi.fn(() => false);
    const { clock, backoff } = setup(look);
    backoff.arm();
    clock.advance(SECOND);
    clock.advance(2 * SECOND);
    expect(clock.remaining()).toEqual([4 * SECOND]);

    backoff.cancel();

    expect(clock.pending).toBe(0);
    expect(backoff.waiting).toBe(false);
    clock.advance(10 * MINUTE);
    expect(look).toHaveBeenCalledTimes(2);
    backoff.arm();
    expect(clock.remaining()).toEqual([SECOND]);
  });

  it('is not harmed by being cancelled when nothing is waited for', () => {
    const { clock, backoff } = setup(() => false);
    expect(() => backoff.cancel()).not.toThrow();
    expect(clock.pending).toBe(0);
  });

  it('can be cancelled by the look itself, though the look says that it is not done, and does not look again', () => {
    const holder: { backoff?: Backoff } = {};
    const look = vi.fn(() => {
      holder.backoff?.cancel();
      return false;
    });
    const { clock, backoff } = setup(look);
    holder.backoff = backoff;
    backoff.arm();

    clock.advance(SECOND);

    expect(clock.pending).toBe(0);
    clock.advance(10 * MINUTE);
    expect(look).toHaveBeenCalledTimes(1);
  });

  it('keeps the look that the look itself asked for after a cancel, and does not ask for another', () => {
    const holder: { backoff?: Backoff } = {};
    const look = vi.fn(() => {
      holder.backoff?.cancel();
      holder.backoff?.arm();
      return false;
    });
    const { clock, backoff } = setup(look);
    holder.backoff = backoff;
    backoff.arm();

    clock.advance(SECOND);

    expect(clock.remaining()).toEqual([SECOND]);
    expect(look).toHaveBeenCalledTimes(1);
  });

  it('goes on looking after a look that failed, and lets the failure through', () => {
    let attempts = 0;
    const { clock, backoff } = setup(() => {
      attempts += 1;
      if (attempts === 1) throw new Error('the look failed');
      return attempts >= 3;
    });
    backoff.arm();

    expect(() => clock.advance(SECOND)).toThrow('the look failed');
    expect(clock.remaining()).toEqual([2 * SECOND]);
    clock.advance(2 * SECOND);
    clock.advance(4 * SECOND);

    expect(attempts).toBe(3);
    expect(clock.pending).toBe(0);
  });
});

describe('its timers', () => {
  it('never keep the process alive, and are taken away with clearTimeout', () => {
    const unref = vi.fn();
    const handle = { unref };
    const set = vi.spyOn(globalThis, 'setTimeout').mockImplementation((() => handle) as never);
    const clear = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(() => undefined);
    const backoff = new Backoff({ look: () => false });

    backoff.arm();

    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0]?.[1]).toBe(FIRST_LOOK_MS);
    expect(unref).toHaveBeenCalledTimes(1);
    backoff.cancel();
    expect(clear).toHaveBeenCalledWith(handle);
  });
});

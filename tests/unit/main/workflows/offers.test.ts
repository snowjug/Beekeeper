import { describe, expect, it } from 'vitest';
import type { Schedule } from '@shared/hive/workflowSchedule';
import type { Trigger } from '@shared/hive/workflowTrigger';
import type { Notice } from '@main/notifier';
import { OFFER_CLICK_MS, WorkflowOffers } from '@main/workflows/offers';
import { createFakeLogger } from '../commands/helpers';

// LE-07: what a due time of a workflow comes to, over the real scheduler, on a clock of the test.

/** Monday 2026-12-21 07:00 UTC. */
const START = Date.UTC(2026, 11, 21, 7, 0);
const EIGHT: Schedule = {
  id: 'wf-000001',
  workflowId: 'wf-000001',
  kind: 'daily',
  at: '08:00',
  paused: false,
};

const holdsFake = (held = false) => {
  const holds: {
    value: boolean;
    held: () => boolean;
    hold: (next: boolean) => Promise<void>;
    known?: () => boolean;
  } = {
    value: held,
    held: () => holds.value,
    hold: (next: boolean) => {
      holds.value = next;
      return Promise.resolve();
    },
  };
  return holds;
};

function world(
  over: { enabled?: boolean; name?: string | null; holds?: ReturnType<typeof holdsFake> } = {},
) {
  const clock = { now: START };
  const timers = new Map<number, { at: number; run: () => void }>();
  let ids = 0;
  const notices: Notice[] = [];
  const opened: string[] = [];
  const logger = createFakeLogger();
  const holds = over.holds ?? holdsFake();
  const mode = {
    enabled: over.enabled ?? true,
    isPrivate: false,
    name: over.name === undefined ? 'Morning' : over.name,
    zone: 'UTC',
  };
  const offers = new WorkflowOffers({
    now: () => clock.now,
    timeZone: () => mode.zone,
    setTimer: (run, ms) => {
      ids += 1;
      timers.set(ids, { at: clock.now + ms, run });
      return ids;
    },
    clearTimer: (handle) => void timers.delete(handle as number),
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    nameOf: () => mode.name,
    notify: (notice) => notices.push(notice),
    open: (id) => opened.push(id),
    holds,
    logger,
  });
  /** Moves the clock to `to`, running each timer that is due on the way, in the order of its time. */
  const pass = (to: number): void => {
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (next === undefined || next[1].at > to) break;
      timers.delete(next[0]);
      clock.now = next[1].at;
      next[1].run();
    }
    clock.now = to;
  };
  const at = (hour: number, minute = 0, day = 21): number => Date.UTC(2026, 11, day, hour, minute);
  return { offers, clock, pass, at, notices, opened, mode, timers, holds, logger };
}

describe('a due time of a workflow', () => {
  it('is a notice with the name of the workflow, and only the click on it opens the window of its steps', () => {
    const w = world();
    w.offers.set([EIGHT]);
    w.pass(w.at(7, 59));
    expect(w.notices).toEqual([]);
    w.pass(w.at(8, 0));
    expect(w.notices).toMatchObject([
      {
        title: 'A workflow is due',
        body: 'It is time for “Morning”. Click to see its steps and run it.',
        kind: 'own',
      },
    ]);
    expect(w.opened).toEqual([]);
    w.notices[0]?.onClick?.();
    expect(w.opened).toEqual(['wf-000001']);
  });

  it('says that it passed, and opens nothing, when the notice is clicked too late', () => {
    const w = world();
    w.offers.set([EIGHT]);
    w.pass(w.at(8));
    w.clock.now = w.at(8) + OFFER_CLICK_MS + 1;
    w.notices[0]?.onClick?.();
    expect(w.opened).toEqual([]);
    expect(w.notices.at(-1)).toMatchObject({ title: 'That offer has passed' });
  });

  it.each([
    ['ui', undefined, false],
    ['voice', undefined, false],
    ['takeover', undefined, false],
    ['esc', undefined, true],
    ['voice', { dismissal: true } as const, true],
  ])('after a stop from %s (%j) opens the window: %s', (source, context, opens) => {
    const w = world();
    w.offers.set([EIGHT]);
    w.pass(w.at(8));
    w.clock.now = w.at(8, 1);
    w.offers.stopped(source as never, context);
    w.notices[0]?.onClick?.();
    expect(w.opened).toEqual(opens ? ['wf-000001'] : []);
  });

  it('is held back after an emergency stop until the offers are turned on again', () => {
    const w = world();
    w.offers.set([EIGHT]);
    w.offers.stopped('takeover');
    expect(w.offers.paused()).toBe(true);
    expect(w.holds.value).toBe(true);
    w.pass(w.at(9));
    expect(w.notices).toEqual([]);
    w.offers.resume();
    expect(w.offers.paused()).toBe(false);
    expect(w.holds.value).toBe(false);
    w.pass(w.at(8, 0, 22));
    expect(w.notices).toHaveLength(1);
  });

  it('is held back by the next start as well while the hold of an emergency stop is kept', () => {
    const w = world({ holds: holdsFake(true) });
    w.offers.set([EIGHT]);
    expect(w.offers.paused()).toBe(true);
    w.pass(w.at(9));
    expect(w.notices).toEqual([]);
  });

  it('keeps the hold once the file of the times that a stop found locked is read again (c-win 153329 F2, c-sec 142652 F1)', async () => {
    const holds = holdsFake();
    const write = holds.hold;
    let locked = true;
    holds.hold = (next) => (locked ? Promise.reject(new Error('locked')) : write(next));
    const w = world({ holds });
    w.offers.set([]);
    w.offers.stopped('takeover');
    await Promise.resolve();
    expect(holds.value).toBe(false);
    locked = false;
    // The file is read again: its times are handed in.
    w.offers.set([EIGHT]);
    expect(holds.value).toBe(true);
    expect(w.offers.paused()).toBe(true);
  });

  it('writes that the hold is let go, once the locked file is read again, when the offers were turned on meanwhile', async () => {
    const holds = holdsFake(true);
    const write = holds.hold;
    let locked = true;
    holds.hold = (next) => (locked ? Promise.reject(new Error('locked')) : write(next));
    // A file that cannot be read holds nothing that is known.
    holds.held = () => !locked && holds.value;
    const w = world({ holds });
    w.offers.set([]);
    w.offers.resume();
    await Promise.resolve();
    locked = false;
    w.offers.set([EIGHT]);
    expect(holds.value).toBe(false);
    expect(w.offers.paused()).toBe(false);
  });

  it('writes a letting go that could not be written after a hold that was', async () => {
    const holds = holdsFake();
    const write = holds.hold;
    let locked = false;
    holds.hold = (next) => (locked ? Promise.reject(new Error('locked')) : write(next));
    const w = world({ holds });
    w.offers.set([]);
    w.offers.stopped('takeover');
    // Another program takes the file before the offers are turned on again.
    locked = true;
    w.offers.resume();
    await Promise.resolve();
    locked = false;
    w.offers.set([EIGHT]);
    expect(holds.value).toBe(false);
  });

  it('is held back though the hold cannot be kept, which is logged', async () => {
    const holds = { ...holdsFake(), hold: () => Promise.reject(new Error('locked')) };
    const w = world({ holds });
    w.offers.set([EIGHT]);
    w.offers.stopped('takeover');
    await Promise.resolve();
    expect(w.offers.paused()).toBe(true);
    expect(w.logger.warn).toHaveBeenCalledTimes(1);
  });

  it.each<[string, (w: ReturnType<typeof world>) => void, boolean]>([
    ['the offers or the workflows are switched off', (w) => void (w.mode.enabled = false), false],
    ['its time was changed', (w) => w.offers.set([{ ...EIGHT, at: '09:00' }]), false],
    ['its time was taken away', (w) => w.offers.set([]), false],
    ['its time was saved as it was', (w) => w.offers.set([EIGHT]), true],
    ['the clock was put back far', (w) => void (w.clock.now = w.at(7, 57)), false],
    ['the clock was put back a little', (w) => void (w.clock.now = w.at(7, 59)), true],
    [
      'the user stopped after the clock was put back',
      (w) => {
        w.clock.now = w.at(7, 59);
        w.offers.stopped('ui');
      },
      false,
    ],
  ])('when %s, a click on the notice opens the window: %s', (_what, change, opens) => {
    const w = world();
    w.offers.set([EIGHT]);
    w.pass(w.at(8));
    change(w);
    w.notices[0]?.onClick?.();
    expect(w.opened).toEqual(opens ? ['wf-000001'] : []);
    expect(w.notices).toHaveLength(opens ? 1 : 2);
  });

  it.each([
    ['offers are off', { enabled: false }],
    ['the workflow is gone', { name: null }],
  ])('is nothing when %s', (_what, over) => {
    const w = world(over);
    w.offers.set([EIGHT]);
    w.pass(w.at(9));
    expect(w.notices).toEqual([]);
  });

  it('offers at the time of the new zone once the zone of the PC changes (c-cor 142657 F3)', () => {
    const w = world();
    w.offers.set([EIGHT]);
    // Eight in the Azores is nine in UTC in December.
    w.mode.zone = 'Atlantic/Azores';
    w.pass(w.at(8, 30));
    expect(w.notices).toEqual([]);
    w.pass(w.at(9));
    expect(w.notices).toHaveLength(1);
  });

  it('is worked out again after the PC woke, and offered when it is within the grace', () => {
    const w = world();
    w.offers.set([EIGHT]);
    w.timers.clear();
    w.clock.now = w.at(8, 1);
    w.offers.rearm();
    expect(w.notices).toHaveLength(1);
    w.offers.dispose();
    expect(w.timers.size).toBe(0);
  });
});

describe('a trigger of a workflow that happened (LE-08)', () => {
  const DOWNLOADS: Trigger = { kind: 'folder', folder: 'C:\\Users\\me\\Downloads' };
  const WORD: Trigger = { kind: 'program', program: 'winword.exe' };
  const triggered = (over: Parameters<typeof world>[0] = {}) => {
    const w = world(over);
    w.offers.setTriggers([['wf-000001', DOWNLOADS]]);
    return w;
  };

  it('is a notice that says what it is offered at, of what the user chose, and only the click on it opens the window of its steps', () => {
    const w = triggered();
    w.offers.happened('wf-000001');
    expect(w.notices).toMatchObject([
      {
        title: 'A workflow is due',
        body: '“Morning” is offered when a new file is in “Downloads”. Click to see its steps and run it.',
        kind: 'own',
      },
    ]);
    expect(w.opened).toEqual([]);
    w.notices[0]?.onClick?.();
    expect(w.opened).toEqual(['wf-000001']);

    w.offers.setTriggers([['wf-000001', WORD]]);
    w.offers.happened('wf-000001');
    expect(w.notices.at(-1)?.body).toContain('when winword.exe opens a window');
  });

  it('offers nothing while the file of the hold cannot be read, for a hold may be in it (c-adv 182814 F3)', () => {
    let readable = false;
    const w = triggered({ holds: { ...holdsFake(), known: () => readable } });
    w.offers.happened('wf-000001');
    expect(w.notices).toEqual([]);
    readable = true;
    w.offers.happened('wf-000001');
    expect(w.notices).toHaveLength(1);
  });

  it('keeps to the hold that reading the file brings back, though it is read at the very question', () => {
    const holds = holdsFake(true);
    let locked = true;
    holds.held = () => !locked && holds.value;
    const w = triggered({
      holds: {
        ...holds,
        held: () => holds.held(),
        // As the file does: read at the question, it tells who listens, which hands the times in again.
        known: () => {
          if (locked) {
            locked = false;
            w.offers.set([]);
          }
          return true;
        },
      },
    });
    w.offers.happened('wf-000001');
    expect(w.notices).toEqual([]);
    expect(w.offers.paused()).toBe(true);
  });

  it.each<[string, (w: ReturnType<typeof world>) => void]>([
    ['the offers or the workflows are off', (w) => void (w.mode.enabled = false)],
    ['a private session is on', (w) => void (w.mode.isPrivate = true)],
    ['an emergency stop holds the offers', (w) => w.offers.stopped('takeover')],
    ['the workflow may not be offered', (w) => void (w.mode.name = null)],
    ['its trigger was taken away', (w) => w.offers.setTriggers([])],
  ])('brings no notice when %s', (_what, change) => {
    const w = triggered();
    change(w);
    w.offers.happened('wf-000001');
    expect(w.notices).toEqual([]);
  });

  it.each<[string, (w: ReturnType<typeof world>) => void, boolean]>([
    ['its trigger was changed', (w) => w.offers.setTriggers([['wf-000001', WORD]]), false],
    ['its trigger was taken away', (w) => w.offers.setTriggers([]), false],
    [
      'its trigger was saved as it was',
      (w) => w.offers.setTriggers([['wf-000001', DOWNLOADS]]),
      true,
    ],
    ['the user pressed stop', (w) => w.offers.stopped('ui'), false],
    ['an hour and more went by', (w) => void (w.clock.now += OFFER_CLICK_MS + 1), false],
    ['the offers were switched off', (w) => void (w.mode.enabled = false), false],
  ])('when %s, a click on the notice opens the window: %s', (_what, change, opens) => {
    const w = triggered();
    w.offers.happened('wf-000001');
    change(w);
    w.notices[0]?.onClick?.();
    expect(w.opened).toEqual(opens ? ['wf-000001'] : []);
    if (!opens) expect(w.notices.at(-1)).toMatchObject({ title: 'That offer has passed' });
  });
});

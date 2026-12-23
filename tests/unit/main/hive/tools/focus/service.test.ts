/**
 * Focus mode (TO-16): a time that ends by itself, Beekeeper's own notices that arrive by themselves held back while it lasts, and the windows of the programs that were named kept minimized. The service is the
 * one place that decides when it begins and ends: the bar, the tray, the chip, the settings page and a stop all end in it. The windows are the real windows service over a PC that a test sets up.
 */
import { describe, expect, it } from 'vitest';
import { listed } from '../windows/support';
import { createFocus, type FocusStatus } from '@main/hive/tools/focus/service';
import type { KeeperOutcome } from '@main/hive/tools/windows/service';
import { createNotifier } from '@main/notifier';
import { DEFAULT_FOCUS_MS, MAX_FOCUS_MS } from '@shared/hive/tools/focus/model';
import { FakeClock, focusWorld, MINUTE } from './support';

const slack = listed('1', 'slack.exe');
const discord = listed('2', 'discord.exe');
const notepad = listed('3', 'notepad.exe');

describe('starting focus', () => {
  it('lasts the time that was asked for, and 25 minutes when none was', () => {
    const world = focusWorld();
    const started = world.focus.start({ durationMs: 90 * MINUTE });
    expect(started).toMatchObject({ ok: true, restarted: false });
    expect(world.focus.status()).toEqual({
      active: true,
      startedAt: world.clock.now,
      endsAt: world.clock.now + 90 * MINUTE,
      apps: [],
      keeping: 'none',
    });
    const other = focusWorld();
    other.focus.start({});
    expect(other.focus.status()).toMatchObject({
      active: true,
      endsAt: other.clock.now + DEFAULT_FOCUS_MS,
    });
  });

  it('is not started while the switch is off or read-only mode is on, and is not made to hold anything', () => {
    const world = focusWorld();
    world.policy.enabled = false;
    expect(world.focus.start({})).toEqual({ ok: false, reason: 'off' });
    world.policy.enabled = true;
    world.policy.readOnly = true;
    expect(world.focus.start({})).toEqual({ ok: false, reason: 'read-only' });
    expect(world.focus.status()).toEqual({ active: false });
    expect(world.notifier.holding()).toBe(false);
    expect(world.clock.pending()).toBe(0);
  });

  it('is not started for a time that is too short or too long, and says which', () => {
    const world = focusWorld();
    expect(world.focus.start({ durationMs: MINUTE - 1 })).toEqual({ ok: false, reason: 'short' });
    expect(world.focus.start({ durationMs: MAX_FOCUS_MS + 1 })).toEqual({
      ok: false,
      reason: 'long',
    });
    expect(world.focus.start({ durationMs: MAX_FOCUS_MS })).toMatchObject({ ok: true });
  });

  it('takes the list of programs that the settings hold when it begins, and is not changed by a change of the list after', async () => {
    const world = focusWorld({ windows: [slack, discord], policy: { apps: ['slack'] } });
    world.focus.start({});
    world.policy.apps = ['discord'];
    await world.clock.advance(0);
    expect(world.focus.status()).toMatchObject({ apps: ['slack'], keeping: 'keeping' });
    expect(world.windows?.placer.standings.get('1')?.state).toBe('minimized');
    expect(world.windows?.placer.standings.get('2')?.state).toBe('normal');
  });

  it('says that no program is kept out of the way when none is named, and when the arranging of windows is not there', () => {
    const none = focusWorld({ windows: [slack] });
    none.focus.start({});
    expect(none.focus.status()).toMatchObject({ keeping: 'none' });
    const without = focusWorld({ policy: { apps: ['slack'] } });
    without.focus.start({});
    expect(without.focus.status()).toMatchObject({ keeping: 'unavailable' });
  });

  it('starts again from now, with the time and the programs that are asked, and goes on holding what it held', async () => {
    const world = focusWorld({ policy: { apps: ['slack'] } });
    world.focus.start({ durationMs: 30 * MINUTE });
    world.notifier.notify({ title: 'Update', body: 'ready', kind: 'informational' });
    await world.clock.advance(10 * MINUTE);
    world.policy.apps = [];
    expect(world.focus.start({ durationMs: 15 * MINUTE })).toMatchObject({
      ok: true,
      restarted: true,
    });
    expect(world.focus.status()).toMatchObject({
      startedAt: world.clock.now,
      endsAt: world.clock.now + 15 * MINUTE,
      apps: [],
    });
    world.notifier.notify({ title: 'Update 2', body: 'ready', kind: 'informational' });
    expect(world.focus.end('user')).toMatchObject({ held: { count: 2 } });
  });
});

describe('what focus holds back', () => {
  it('holds the notices that arrive by themselves while it lasts, and not the ones that the person asked for', () => {
    const world = focusWorld();
    world.focus.start({});
    expect(world.notifier.notify({ title: 'Update', body: 'x', kind: 'informational' })).toBe(
      'held',
    );
    expect(world.notifier.notify({ title: 'Time is up', body: 'x', kind: 'own' })).toBe('shown');
    expect(world.notifier.notify({ title: 'A question', body: 'x', kind: 'essential' })).toBe(
      'shown',
    );
    world.focus.end('user');
    expect(world.notifier.notify({ title: 'Update', body: 'x', kind: 'informational' })).toBe(
      'shown',
    );
  });
});

describe('keeping windows out of the way', () => {
  it('minimizes the windows of the programs that were named at once, and the ones that come later at the next look, every two seconds', async () => {
    const world = focusWorld({ windows: [slack, notepad], policy: { apps: ['slack', 'discord'] } });
    world.focus.start({});
    expect(world.windows?.placer.placeCalls).toBe(0);
    await world.clock.advance(0);
    expect(world.windows?.placer.standings.get('1')?.state).toBe('minimized');
    expect(world.windows?.placer.standings.get('3')?.state).toBe('normal');
    const screen = world.windows?.screen;
    if (screen !== undefined) screen.windows = [...(screen.windows ?? []), discord];
    world.windows?.placer.add('2', discord.bounds);
    await world.clock.advance(1_999);
    expect(world.windows?.placer.standings.get('2')?.state).toBe('normal');
    await world.clock.advance(1);
    expect(world.windows?.placer.standings.get('2')?.state).toBe('minimized');
  });

  it('leaves alone a window that was brought back, for as long as the focus lasts', async () => {
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    world.focus.start({});
    await world.clock.advance(0);
    const standing = world.windows?.placer.standings.get('1');
    if (standing === undefined) throw new Error('there is a window');
    world.windows?.placer.standings.set('1', { ...standing, state: 'normal' });
    await world.clock.advance(20_000);
    expect(world.windows?.placer.standings.get('1')?.state).toBe('normal');
    expect(world.windows?.placer.placeCalls).toBe(1);
  });

  it('keeps no list of arrangements to put back', async () => {
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    world.focus.start({});
    await world.clock.advance(4_000);
    expect(world.windows?.arranger.hasUndo()).toBe(false);
  });

  it('says at once, when it begins, that arranging windows is off: the card that answers the start is made of that status', () => {
    const off = focusWorld({ windows: [slack], policy: { apps: ['slack'] }, windowsOff: true });
    expect(off.focus.start({})).toMatchObject({ ok: true, status: { keeping: 'windows-off' } });
    const on = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    expect(on.focus.start({})).toMatchObject({ ok: true, status: { keeping: 'keeping' } });
  });

  it('says that the arranging of windows is off, keeps nothing out of the way, and goes on when it is turned on', async () => {
    const world = focusWorld({
      windows: [slack],
      policy: { apps: ['slack'] },
      windowsOff: true,
    });
    world.focus.start({});
    await world.clock.advance(0);
    expect(world.focus.status()).toMatchObject({ keeping: 'windows-off' });
    expect(world.windows?.placer.placeCalls).toBe(0);
    if (world.windows !== undefined) world.windows.policy.enabled = true;
    await world.clock.advance(2_000);
    expect(world.focus.status()).toMatchObject({ keeping: 'keeping' });
    expect(world.windows?.placer.standings.get('1')?.state).toBe('minimized');
  });

  it('does not look at the windows when no program is named, but ends on time all the same', async () => {
    const world = focusWorld({ windows: [slack] });
    world.focus.start({ durationMs: 3 * MINUTE });
    await world.clock.advance(3 * MINUTE);
    expect(world.windows?.placer.readCalls).toBe(0);
    expect(world.focus.status()).toEqual({ active: false });
  });

  it('says that the windows cannot be looked at, keeps nothing out of the way, and goes on when they can: it is not made to fail by them', async () => {
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    if (world.windows !== undefined) world.windows.screen.windows = null;
    world.focus.start({});
    await world.clock.advance(4_000);
    expect(world.focus.status()).toMatchObject({ active: true, keeping: 'cannot-look' });
    if (world.windows !== undefined) world.windows.screen.windows = [slack];
    await world.clock.advance(2_000);
    expect(world.focus.status()).toMatchObject({ keeping: 'keeping' });
    expect(world.windows?.placer.standings.get('1')?.state).toBe('minimized');
  });

  it('is ended on time though a look at the windows never comes back: what asks Windows is never waited for by the clock', async () => {
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    const windows = world.windows;
    if (windows === undefined) throw new Error('there are windows');
    windows.probe.gate = new Promise<void>(() => undefined);
    world.focus.start({ durationMs: 5 * MINUTE });
    await world.clock.advance(5 * MINUTE);
    expect(world.focus.status()).toEqual({ active: false });
    expect(world.shown.at(-1)?.title).toBe('Focus is over');
    expect(world.clock.pending()).toBe(0);
  });

  it('is not changed by a look at the windows that comes back after focus ended: nothing is minimized, told or begun by it', async () => {
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    const windows = world.windows;
    if (windows === undefined) throw new Error('there are windows');
    let release: () => void = () => undefined;
    windows.probe.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.focus.start({ durationMs: 5 * MINUTE });
    await world.clock.advance(0);
    const told: string[] = [];
    world.focus.onChange((status) => told.push(status.active ? 'on' : 'off'));
    world.focus.end('user');
    release();
    await world.clock.settle();
    expect(windows.placer.placeCalls).toBe(0);
    expect(told).toEqual(['off']);
    expect(world.clock.pending()).toBe(0);
  });

  it('keeps one look at the windows under way at a time, while the time is looked at at every tick', async () => {
    const clock = new FakeClock();
    let looks = 0;
    let finish: () => void = () => undefined;
    const slow = new Promise<KeeperOutcome>((resolve) => {
      finish = () => resolve({ ok: true, minimized: 0, letGo: 0 });
    });
    const focus = createFocus({
      policy: () => ({ enabled: true, readOnly: false, apps: ['slack'] }),
      now: () => clock.now,
      monotonic: clock.monotonic,
      schedule: clock.schedule,
      notifier: createNotifier({ supported: () => true, show: () => undefined }),
      windows: {
        keeper: () => ({
          tick: () => {
            looks += 1;
            return looks === 1 ? slow : Promise.resolve({ ok: true, minimized: 0, letGo: 0 });
          },
          end: () => undefined,
        }),
        snapshot: () => Promise.resolve({ ok: false, reason: 'cannot-look' }),
        unavailable: () => null,
      },
    });
    focus.start({ durationMs: 25 * MINUTE });
    await clock.advance(10_000);
    expect(looks).toBe(1);
    finish();
    await clock.settle();
    await clock.advance(2_000);
    expect(looks).toBe(2);
    focus.dispose();
  });

  it('is not made to keep again by a look that was under way when the keeping was stopped, and asks for no other look', async () => {
    const clock = new FakeClock();
    let looks = 0;
    let finish: () => void = () => undefined;
    const slow = new Promise<KeeperOutcome>((resolve) => {
      finish = () => resolve({ ok: true, minimized: 0, letGo: 0 });
    });
    const focus = createFocus({
      policy: () => ({ enabled: true, readOnly: false, apps: ['slack'] }),
      now: () => clock.now,
      monotonic: clock.monotonic,
      schedule: clock.schedule,
      notifier: createNotifier({ supported: () => true, show: () => undefined }),
      windows: {
        keeper: () => ({
          tick: () => {
            looks += 1;
            return slow;
          },
          end: () => undefined,
        }),
        snapshot: () => Promise.resolve({ ok: false, reason: 'cannot-look' }),
        unavailable: () => null,
      },
    });
    focus.start({ durationMs: 25 * MINUTE });
    await clock.advance(0);
    expect(focus.stopKeeping()).toBe(true);
    finish();
    await clock.settle();
    expect(focus.status()).toMatchObject({ active: true, keeping: 'stopped' });
    await clock.advance(10_000);
    expect(looks).toBe(1);
    expect(focus.status()).toMatchObject({ keeping: 'stopped' });
    focus.dispose();
  });

  // c-win F2 (031159): the marks that focus puts on the windows that it remembers are taken off when it is done with them.
  it('lets go of the marks of the windows that it kept out of the way when it begins again, when the keeping is stopped and when it ends', async () => {
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    const marks = (): number => world.windows?.placer.marks.size ?? -1;
    world.focus.start({});
    await world.clock.advance(0);
    expect(marks()).toBe(1);
    world.focus.start({});
    await world.clock.advance(0);
    // The keeper that began again holds the window once, and the one before holds it no more.
    expect(world.windows?.placer.marks.get('1')?.holders).toBe(1);
    world.focus.stopKeeping();
    await world.clock.settle();
    expect(marks()).toBe(0);
    world.focus.start({});
    await world.clock.advance(0);
    expect(marks()).toBe(1);
    world.focus.end('user');
    await world.clock.settle();
    expect(marks()).toBe(0);
  });

  it('ends when the arranging of windows says that read-only mode is on, though its own policy has not said so yet', async () => {
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    world.focus.start({ durationMs: 25 * MINUTE });
    if (world.windows !== undefined) world.windows.policy.readOnly = true;
    await world.clock.advance(0);
    expect(world.focus.status()).toEqual({ active: false });
    expect(world.shown.at(-1)).toEqual({
      title: 'Focus ended',
      body: 'Read-only mode was turned on.',
    });
    expect(world.windows?.placer.placeCalls).toBe(0);
  });
});

describe('ending focus', () => {
  it('ends when the time is up: the notices that were held are shown again from then on, and the person is told, with how many were held', async () => {
    const world = focusWorld();
    world.focus.start({ durationMs: 25 * MINUTE });
    world.notifier.notify({ title: 'Update', body: 'x', kind: 'informational' });
    world.notifier.notify({ title: 'Task finished', body: 'y', kind: 'informational' });
    await world.clock.advance(25 * MINUTE);
    expect(world.focus.status()).toEqual({ active: false });
    expect(world.notifier.holding()).toBe(false);
    expect(world.shown.at(-1)).toEqual({
      title: 'Focus is over',
      body: 'You focused for 25 minutes. 2 notices were held back.',
    });
    expect(world.clock.pending()).toBe(0);
  });

  it('is told, a minute before it ends, once, and not for a focus that is only a few minutes', async () => {
    const world = focusWorld();
    world.focus.start({ durationMs: 10 * MINUTE });
    await world.clock.advance(9 * MINUTE - 2_000);
    expect(world.shown).toEqual([]);
    await world.clock.advance(2_000);
    expect(world.shown).toEqual([
      {
        title: 'Focus has 1 minute left',
        body: 'Say "extend focus by 10 minutes" to keep going.',
      },
    ]);
    await world.clock.advance(30_000);
    expect(world.shown).toHaveLength(1);

    const short = focusWorld();
    short.focus.start({ durationMs: 2 * MINUTE });
    await short.clock.advance(2 * MINUTE - 2_000);
    expect(short.shown).toEqual([]);
  });

  it('ends when it is asked to, by whatever way, says how long it ran and what it held, and ends once', async () => {
    const world = focusWorld();
    world.focus.start({ durationMs: 25 * MINUTE });
    world.notifier.notify({ title: 'Update', body: 'x', kind: 'informational' });
    await world.clock.advance(7 * MINUTE);
    expect(world.focus.end('user')).toEqual({
      reason: 'user',
      ranMs: 7 * MINUTE,
      held: { count: 1 },
      private: false,
    });
    expect(world.focus.end('user')).toBeNull();
    expect(world.focus.status()).toEqual({ active: false });
    expect(world.clock.pending()).toBe(0);
    // Whoever asked for it says so in their own way: no notice of the PC is made for it.
    expect(world.shown).toEqual([]);
  });

  it('can always be ended: with the switch off, and in read-only mode', () => {
    const world = focusWorld();
    world.focus.start({});
    world.policy.readOnly = true;
    expect(world.focus.end('user')).not.toBeNull();
    world.policy.readOnly = false;
    world.focus.start({});
    world.policy.enabled = false;
    expect(world.focus.end('user')).not.toBeNull();
    expect(world.focus.status()).toEqual({ active: false });
  });

  it('ends at once when the switch is turned off or read-only mode is turned on, and says why', async () => {
    for (const [turn, title, why] of [
      [
        (policy: { enabled: boolean; readOnly: boolean }) => {
          policy.enabled = false;
        },
        'Focus ended',
        'Focus mode was turned off in Settings.',
      ],
      [
        (policy: { enabled: boolean; readOnly: boolean }) => {
          policy.readOnly = true;
        },
        'Focus ended',
        'Read-only mode was turned on.',
      ],
    ] as const) {
      const world = focusWorld();
      world.focus.start({ durationMs: 25 * MINUTE });
      await world.clock.advance(MINUTE);
      turn(world.policy);
      world.focus.refresh();
      expect(world.focus.status()).toEqual({ active: false });
      expect(world.shown).toEqual([{ title, body: why }]);
      expect(world.notifier.holding()).toBe(false);
    }
  });

  it('ends at the next look when the switch or the mode turned and nobody said so', async () => {
    const world = focusWorld();
    world.focus.start({ durationMs: 25 * MINUTE });
    world.policy.readOnly = true;
    await world.clock.advance(2_000);
    expect(world.focus.status()).toEqual({ active: false });
    expect(world.shown.at(-1)?.body).toBe('Read-only mode was turned on.');
  });

  it('ends when it is stopped, and tells the person, as a stop is no word of theirs about focus', () => {
    const world = focusWorld();
    world.focus.start({});
    expect(world.focus.end('stop')).toMatchObject({ reason: 'stop' });
    expect(world.shown).toEqual([{ title: 'Focus ended', body: 'It was stopped.' }]);
  });

  it('ends at the first look after the PC wakes from sleep, though the clock of its timers did not run', async () => {
    const world = focusWorld();
    world.focus.start({ durationMs: 10 * MINUTE });
    world.clock.jump(3 * 60 * MINUTE);
    await world.clock.advance(2_000);
    expect(world.focus.status()).toEqual({ active: false });
    expect(world.shown.at(-1)?.title).toBe('Focus is over');
  });

  it('ends on time though the time of the PC is set back: the clock that only goes forward says that it is up, and what is shown of the end goes with the time that is set', async () => {
    const world = focusWorld();
    world.focus.start({ durationMs: 10 * MINUTE });
    await world.clock.advance(4 * MINUTE);
    world.clock.jump(-3 * 60 * MINUTE);
    // The end is shown by the time that the PC says now: six minutes from it.
    expect(world.focus.status()).toMatchObject({ endsAt: world.clock.now + 6 * MINUTE });
    await world.clock.advance(5 * MINUTE);
    expect(world.focus.status()).toMatchObject({ active: true });
    await world.clock.advance(MINUTE);
    expect(world.focus.status()).toEqual({ active: false });
    expect(world.shown.at(-1)).toEqual({
      title: 'Focus is over',
      body: 'You focused for 10 minutes.',
    });
  });

  it('tells again what it is when the time of the PC is set back or forward, so that a countdown that was shown follows the end that is, and not before', async () => {
    const world = focusWorld();
    const told: FocusStatus[] = [];
    world.focus.onChange((status) => told.push(status));
    world.focus.start({ durationMs: 10 * MINUTE });
    await world.clock.advance(4 * MINUTE);
    const before = told.length;
    // Nothing is told while the clocks go on together.
    await world.clock.advance(2_000);
    expect(told).toHaveLength(before);
    world.clock.jump(-60 * MINUTE);
    await world.clock.advance(2_000);
    expect(told.at(-1)).toEqual(world.focus.status());
    expect(told).toHaveLength(before + 1);
    // And once only: the end that was told is the end that is.
    await world.clock.advance(2_000);
    expect(told).toHaveLength(before + 1);
    world.clock.jump(30 * MINUTE);
    await world.clock.advance(2_000);
    expect(told.at(-1)).toEqual(world.focus.status());
    expect(told).toHaveLength(before + 2);
    // A few seconds are told as well: a countdown that is shown does not count down to an end that is that far off.
    world.clock.jump(5_000);
    await world.clock.advance(2_000);
    expect(told.at(-1)).toEqual(world.focus.status());
    expect(told).toHaveLength(before + 3);
  });

  it('does not tell again for the little that two reads of the clocks differ by', async () => {
    const world = focusWorld();
    const told: FocusStatus[] = [];
    world.focus.onChange((status) => told.push(status));
    world.focus.start({ durationMs: 10 * MINUTE });
    const before = told.length;
    // The clock of the PC is a few hundred milliseconds behind the one that only goes forward: no one needs to be told.
    world.clock.jump(-900);
    await world.clock.advance(2_000);
    expect(told).toHaveLength(before);
  });

  it('is ended in the middle of a look at the windows without a window being moved after it, and nothing is left waiting', async () => {
    const world = focusWorld({ windows: [slack, discord], policy: { apps: ['slack', 'discord'] } });
    world.focus.start({});
    const windows = world.windows;
    if (windows === undefined) throw new Error('there are windows');
    windows.placer.during = () => {
      world.focus.end('stop');
    };
    await world.clock.advance(0);
    expect(windows.placer.placeCalls).toBe(1);
    expect(world.focus.status()).toEqual({ active: false });
    await world.clock.advance(10_000);
    expect(windows.placer.placeCalls).toBe(1);
    expect(world.clock.pending()).toBe(0);
  });

  it('is ended without a notice when the app quits', () => {
    const world = focusWorld();
    world.focus.start({});
    world.focus.dispose();
    expect(world.focus.status()).toEqual({ active: false });
    expect(world.shown).toEqual([]);
    expect(world.clock.pending()).toBe(0);
    expect(world.notifier.holding()).toBe(false);
  });
});

describe('extending focus', () => {
  it('puts the end later, and gives the warning of the last minute again', async () => {
    const world = focusWorld();
    world.focus.start({ durationMs: 10 * MINUTE });
    await world.clock.advance(9 * MINUTE);
    expect(world.shown).toHaveLength(1);
    const extended = world.focus.extend(10 * MINUTE);
    expect(extended).toMatchObject({ ok: true });
    expect(world.focus.status()).toMatchObject({
      endsAt: world.clock.now - 9 * MINUTE + 20 * MINUTE,
    });
    await world.clock.advance(MINUTE);
    expect(world.shown).toHaveLength(1);
    await world.clock.advance(9 * MINUTE);
    expect(world.shown).toHaveLength(2);
    expect(world.shown[1]?.title).toBe('Focus has 1 minute left');
  });

  it('is refused when focus is not on, for a time that is none, past eight hours in all, and while the switch is off or the mode is on', () => {
    const world = focusWorld();
    expect(world.focus.extend(MINUTE)).toEqual({ ok: false, reason: 'not-on' });
    world.focus.start({ durationMs: 7 * 60 * MINUTE });
    expect(world.focus.extend(0)).toEqual({ ok: false, reason: 'short' });
    expect(world.focus.extend(61 * MINUTE)).toEqual({ ok: false, reason: 'long' });
    expect(world.focus.extend(60 * MINUTE)).toMatchObject({ ok: true });
    world.policy.readOnly = true;
    expect(world.focus.extend(MINUTE)).toEqual({ ok: false, reason: 'read-only' });
    world.policy.readOnly = false;
    world.policy.enabled = false;
    expect(world.focus.extend(MINUTE)).toEqual({ ok: false, reason: 'off' });
  });
});

describe('what is told of focus', () => {
  it('tells every listener of a start, an extension, a change in what is kept and an end, and is not broken by one that throws', async () => {
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    const seen: string[] = [];
    world.focus.onChange(() => {
      throw new Error('a listener that fails');
    });
    const off = world.focus.onChange((status) => {
      seen.push(status.active ? `on:${status.keeping}` : 'off');
    });
    world.focus.start({ durationMs: 10 * MINUTE });
    await world.clock.advance(0);
    world.focus.extend(5 * MINUTE);
    world.focus.end('user');
    expect(seen).toEqual(['on:keeping', 'on:keeping', 'off']);
    off();
    world.focus.start({});
    expect(seen).toHaveLength(3);
  });

  it('says what it knew when it ended, to the one that asked to be told of it', async () => {
    const world = focusWorld();
    const ended: string[] = [];
    world.focus.onEnded((info) => {
      ended.push(`${info.reason}:${String(info.ranMs / MINUTE)}:${String(info.held.count)}`);
    });
    world.focus.start({ durationMs: 5 * MINUTE });
    await world.clock.advance(5 * MINUTE);
    world.focus.start({});
    world.focus.end('user');
    expect(ended).toEqual(['timer:5:0', 'user:0:0']);
  });
});

describe('a stop of what focus does on its own', () => {
  it('stops the keeping of the windows and leaves the rest of the focus as it is: the time, what is held, and the way that it ends', async () => {
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    world.focus.start({ durationMs: 10 * MINUTE });
    await world.clock.advance(0);
    expect(world.focus.stopKeeping()).toBe(true);
    expect(world.focus.status()).toMatchObject({ active: true, keeping: 'stopped' });
    // A window that comes later is left as it is, and every other thing of focus goes on.
    const screen = world.windows?.screen;
    if (screen !== undefined)
      screen.windows = [...(screen.windows ?? []), listed('9', 'slack.exe')];
    world.windows?.placer.add('9', slack.bounds);
    await world.clock.advance(6_000);
    expect(world.windows?.placer.standings.get('9')?.state).toBe('normal');
    expect(world.notifier.notify({ title: 'Update', body: 'x', kind: 'informational' })).toBe(
      'held',
    );
    await world.clock.advance(10 * MINUTE);
    expect(world.focus.status()).toEqual({ active: false });
    expect(world.shown.at(-1)?.title).toBe('Focus is over');
  });

  it('has nothing to stop when no program is kept out of the way, when focus is not on, and when it was stopped already', () => {
    const none = focusWorld({ windows: [slack] });
    expect(none.focus.stopKeeping()).toBe(false);
    none.focus.start({});
    expect(none.focus.stopKeeping()).toBe(false);
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    world.focus.start({});
    expect(world.focus.stopKeeping()).toBe(true);
    expect(world.focus.stopKeeping()).toBe(false);
  });

  it('is ended in the middle of a look at the windows, and no window is minimized after it', async () => {
    const world = focusWorld({ windows: [slack, discord], policy: { apps: ['slack', 'discord'] } });
    const windows = world.windows;
    if (windows === undefined) throw new Error('there are windows');
    world.focus.start({});
    windows.placer.during = () => {
      world.focus.stopKeeping();
    };
    await world.clock.advance(0);
    expect(windows.placer.placeCalls).toBe(1);
    expect(world.focus.status()).toMatchObject({ active: true, keeping: 'stopped' });
    await world.clock.advance(10_000);
    expect(windows.placer.placeCalls).toBe(1);
  });

  it('keeps out of the way again when focus is begun again, by a keeper that has seen nothing', async () => {
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    world.focus.start({ durationMs: 10 * MINUTE });
    await world.clock.advance(0);
    world.focus.stopKeeping();
    const standing = world.windows?.placer.standings.get('1');
    if (standing !== undefined)
      world.windows?.placer.standings.set('1', { ...standing, state: 'normal' });
    world.focus.start({ durationMs: 10 * MINUTE });
    expect(world.focus.status()).toMatchObject({ keeping: 'keeping' });
    await world.clock.advance(0);
    expect(world.windows?.placer.standings.get('1')?.state).toBe('minimized');
  });
});

describe('focus and a private session', () => {
  it('makes no notice of the PC for a focus that was on while a private session was: not the last minute, not the end', async () => {
    const world = focusWorld();
    world.privateSession.on = true;
    world.focus.start({ durationMs: 10 * MINUTE });
    await world.clock.advance(10 * MINUTE);
    expect(world.focus.status()).toEqual({ active: false });
    expect(world.shown).toEqual([]);
  });

  it('is private for good once a private session was on at some look, though it is over: a notice would stay in the Notification Center', async () => {
    const world = focusWorld();
    world.focus.start({ durationMs: 10 * MINUTE });
    await world.clock.advance(MINUTE);
    world.privateSession.on = true;
    await world.clock.advance(2_000);
    world.privateSession.on = false;
    const ended = world.focus.end('stop');
    expect(ended).toMatchObject({ reason: 'stop', private: true });
    expect(world.shown).toEqual([]);
  });

  it('is private when a private session began between two looks too, and is told of when focus ends', () => {
    const world = focusWorld();
    world.focus.start({});
    world.privateSession.on = true;
    expect(world.focus.end('stop')).toMatchObject({ private: true });
    expect(world.shown).toEqual([]);
  });

  it('stays private when it is begun again after a private session, and is not private at all when none was on', () => {
    const world = focusWorld();
    world.privateSession.on = true;
    world.focus.start({});
    world.privateSession.on = false;
    world.focus.start({});
    expect(world.focus.end('stop')).toMatchObject({ private: true });
    world.focus.start({});
    expect(world.focus.end('stop')).toMatchObject({ private: false });
    expect(world.shown).toEqual([{ title: 'Focus ended', body: 'It was stopped.' }]);
  });

  it('says nothing to a stop that has something to write down of it when it was private: the keeping ends, and the stop has no count to give', () => {
    const world = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    world.privateSession.on = true;
    world.focus.start({});
    expect(world.focus.stopKeeping()).toBe(false);
    expect(world.focus.status()).toMatchObject({ keeping: 'stopped' });
    const open = focusWorld({ windows: [slack], policy: { apps: ['slack'] } });
    open.focus.start({});
    expect(open.focus.stopKeeping()).toBe(true);
  });
});

describe('the programs that can be picked in Settings', () => {
  it('are the programs that have a window, by name and once each, and not the windows that would never be touched', async () => {
    const world = focusWorld({
      windows: [
        slack,
        listed('4', 'Slack.exe'),
        notepad,
        listed('5', 'WINWORD.EXE'),
        listed('6', 'zoom.exe', undefined, { own: true }),
        listed('7', null),
      ],
    });
    expect(await world.focus.programs(world.signal)).toEqual({
      ok: true,
      programs: ['notepad', 'slack', 'winword'],
    });
    expect(world.windows?.placer.placeCalls).toBe(0);
  });

  it('are listed whatever the switch of focus and read-only mode say: it only looks, for a list that is the own of the person', async () => {
    const world = focusWorld({ windows: [slack] });
    world.policy.enabled = false;
    world.policy.readOnly = true;
    expect(await world.focus.programs(world.signal)).toEqual({ ok: true, programs: ['slack'] });
  });

  it('say why there is no list: arranging windows is off or is not there, the windows cannot be looked at, there are none, or it was stopped', async () => {
    const off = focusWorld({ windows: [slack], windowsOff: true });
    expect(await off.focus.programs(off.signal)).toEqual({ ok: false, reason: 'windows-off' });
    const none = focusWorld();
    expect(await none.focus.programs(none.signal)).toEqual({ ok: false, reason: 'unavailable' });
    const blind = focusWorld({ windows: [slack] });
    if (blind.windows !== undefined) blind.windows.screen.windows = null;
    expect(await blind.focus.programs(blind.signal)).toEqual({ ok: false, reason: 'cannot-look' });
    const empty = focusWorld({ windows: [] });
    expect(await empty.focus.programs(empty.signal)).toEqual({ ok: false, reason: 'no-windows' });
    const stopped = focusWorld({ windows: [slack] });
    const aborted = new AbortController();
    aborted.abort();
    expect(await stopped.focus.programs(aborted.signal)).toEqual({ ok: false, reason: 'stopped' });
  });
});

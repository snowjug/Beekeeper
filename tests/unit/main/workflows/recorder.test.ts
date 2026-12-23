import { describe, expect, it } from 'vitest';
import { RECORDING_LIMITS } from '@shared/hive/workflowRecording';
import { WorkflowRecorder, type SeenSettings } from '@main/workflows/recorder';
import { createFakeLogger } from '../commands/helpers';

// LE-01, LE-02: what a recording notes of what the user does, on a fake PC and a clock of the test.

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const QUIET: SeenSettings = {
  volume: { percent: 40, muted: false },
  brightness: 70,
  theme: 'light',
};

function world() {
  let now = 1_700_000_000_000;
  const timers = new Map<number, { at: number; run: () => void }>();
  let ids = 0;
  const pc = {
    windows: [{ id: '1', app: 'explorer.exe' }] as Array<{
      id: string;
      app: string | null;
      folder?: true;
    }> | null,
    away: [] as Array<{ id: string }> | null,
    settings: QUIET,
    fails: false,
    apps: new Map([
      ['notepad.exe', 'Notepad'],
      ['winword.exe', 'Word'],
    ]),
  };
  const told = { changed: 0, timedOut: 0 };
  const logger = createFakeLogger();
  /** What was read of the PC, and the reads that wait until they are let go. */
  const reads: string[] = [];
  const held = new Map<string, Promise<void>>();
  const hold = (port: string): (() => void) => {
    let release = (): void => undefined;
    held.set(port, new Promise<void>((resolve) => (release = resolve)));
    return () => {
      held.delete(port);
      release();
    };
  };
  const read = async <T>(port: string, value: () => T): Promise<T> => {
    reads.push(port);
    await held.get(port);
    return value();
  };
  const recorder = new WorkflowRecorder({
    ports: {
      windows: () =>
        read('windows', () => {
          if (pc.fails) throw new Error('no windows');
          return pc.windows && [...pc.windows];
        }),
      putAway: () => read('putAway', () => pc.away && [...pc.away]),
      settings: () => read('settings', () => pc.settings),
      appName: (program) => Promise.resolve(pc.apps.get(program) ?? null),
    },
    now: () => now,
    setTimer: (run, ms) => {
      ids += 1;
      timers.set(ids, { at: now + ms, run });
      return ids;
    },
    clearTimer: (handle) => void timers.delete(handle as number),
    logger,
    changed: () => (told.changed += 1),
    timedOut: () => (told.timedOut += 1),
  });
  const pass = async (ms: number): Promise<void> => {
    const to = now + ms;
    await flush();
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (next === undefined || next[1].at > to) break;
      timers.delete(next[0]);
      now = next[1].at;
      next[1].run();
      await flush();
    }
    now = to;
  };
  const open = (id: string, app: string | null) => pc.windows?.push({ id, app });
  const steps = async (): Promise<Array<[string, unknown]>> => {
    const done = await recorder.finish();
    return (done?.calls ?? []).map((call) => [call.tool, JSON.parse(call.arguments) as unknown]);
  };
  return { recorder, pc, pass, open, steps, told, timers, logger, reads, hold };
}

describe('a recording', () => {
  it('notes the programs that are opened, once each and in the order in which they are first seen, and not those that were open', async () => {
    const w = world();
    await expect(w.recorder.start()).resolves.toBe(true);
    w.open('2', 'explorer.exe');
    w.open('3', 'winword.exe');
    await w.pass(RECORDING_LIMITS.lookMs);
    w.open('4', 'notepad.exe');
    w.open('5', 'winword.exe');
    w.open('6', 'startmenuexperiencehost.exe');
    w.open('7', null);
    w.open('8', 'helper.exe');
    await w.pass(RECORDING_LIMITS.lookMs);
    expect(w.recorder.view()).toMatchObject({ state: 'recording', apps: 3 });
    // A program that no installed app starts is left out of the steps, and counted.
    await expect(w.steps()).resolves.toEqual([
      ['open_app', { name: 'Word' }],
      ['open_app', { name: 'Notepad' }],
    ]);
    await expect(w.recorder.finish()).resolves.toMatchObject({ unresolved: 1 });
  });

  it('notes File Explorer when a window of a folder opens, though its process runs the desktop already, and not when one was open (c-win 181814 F2)', async () => {
    const w = world();
    w.pc.apps.set('explorer.exe', 'File Explorer');
    await w.recorder.start();
    // Another taskbar, say: no folder.
    w.open('2', 'explorer.exe');
    await w.pass(RECORDING_LIMITS.lookMs);
    expect(w.recorder.view()).toMatchObject({ apps: 0 });
    w.pc.windows?.push({ id: '3', app: 'explorer.exe', folder: true });
    await expect(w.steps()).resolves.toEqual([['open_app', { name: 'File Explorer' }]]);

    const shown = world();
    shown.pc.apps.set('explorer.exe', 'File Explorer');
    shown.pc.windows?.push({ id: '2', app: 'explorer.exe', folder: true });
    await shown.recorder.start();
    shown.pc.windows?.push({ id: '3', app: 'explorer.exe', folder: true });
    await expect(shown.steps()).resolves.toEqual([]);
  });

  it('does not begin when what is put away cannot be told, for a window that came back would be noted (c-win 181814 F4)', async () => {
    const w = world();
    w.pc.away = null;
    await expect(w.recorder.start()).resolves.toBe(false);
    expect(w.recorder.view()).toBeNull();
  });

  it('does not note a window that was minimised or in the tray when it began and comes back, but does note a new window of its program', async () => {
    const w = world();
    w.pc.away = [{ id: '2' }];
    await w.recorder.start();
    w.open('2', 'winword.exe');
    await w.pass(RECORDING_LIMITS.lookMs);
    expect(w.recorder.view()).toMatchObject({ apps: 0 });
    w.open('3', 'winword.exe');
    await expect(w.steps()).resolves.toEqual([['open_app', { name: 'Word' }]]);
  });

  it('looks once more when it ends, so that a program opened right before is noted', async () => {
    const w = world();
    await w.recorder.start();
    w.open('2', 'notepad.exe');
    await expect(w.steps()).resolves.toEqual([['open_app', { name: 'Notepad' }]]);
  });

  it('says what the volume, the brightness and dark mode were left at when they changed', async () => {
    const w = world();
    await w.recorder.start();
    w.pc.settings = { volume: { percent: 20.4, muted: true }, brightness: 30, theme: 'dark' };
    await expect(w.steps()).resolves.toEqual([
      ['set_volume', { action: 'set', percent: 20 }],
      ['set_volume', { action: 'mute' }],
      ['set_brightness', { action: 'set', percent: 30 }],
      ['set_dark_mode', { mode: 'dark' }],
    ]);
  });

  it('unmutes before it sets the volume, and says nothing of what did not change or cannot be read', async () => {
    const w = world();
    w.pc.settings = { volume: { percent: 40, muted: true }, brightness: null, theme: null };
    await w.recorder.start();
    w.pc.settings = { volume: { percent: 50, muted: false }, brightness: 30, theme: 'dark' };
    await expect(w.steps()).resolves.toEqual([
      ['set_volume', { action: 'unmute' }],
      ['set_volume', { action: 'set', percent: 50 }],
    ]);
    const same = world();
    await same.recorder.start();
    await expect(same.steps()).resolves.toEqual([]);
  });

  // c-cor 175930 F1: the volume helper unmutes on a level above zero.
  it('mutes again after it sets a level that was changed while muted, so that nothing is heard that was not', async () => {
    const w = world();
    w.pc.settings = { volume: { percent: 40, muted: true }, brightness: null, theme: null };
    await w.recorder.start();
    w.pc.settings = { volume: { percent: 20, muted: true }, brightness: null, theme: null };
    await expect(w.steps()).resolves.toEqual([
      ['set_volume', { action: 'set', percent: 20 }],
      ['set_volume', { action: 'mute' }],
    ]);
  });

  it('stops watching after ten minutes and says so, and keeps what it noted for a review', async () => {
    const w = world();
    await w.recorder.start();
    w.open('2', 'notepad.exe');
    await w.pass(RECORDING_LIMITS.ms);
    expect(w.told.timedOut).toBe(1);
    expect(w.recorder.view()).toMatchObject({ state: 'ended', apps: 1 });
    expect(w.timers.size).toBe(0);
    w.open('3', 'winword.exe');
    await w.pass(RECORDING_LIMITS.lookMs * 3);
    await expect(w.steps()).resolves.toEqual([['open_app', { name: 'Notepad' }]]);
    // It stays until it is thrown away, and can be looked at again.
    await expect(w.steps()).resolves.toEqual([['open_app', { name: 'Notepad' }]]);
  });

  it('is watched no more once it is stopped or thrown away, and a new one takes its place', async () => {
    const w = world();
    await w.recorder.start();
    await w.recorder.stopWatching();
    expect(w.recorder.view()?.state).toBe('ended');
    expect(w.timers.size).toBe(0);
    w.recorder.discard();
    expect(w.recorder.view()).toBeNull();
    await expect(w.recorder.finish()).resolves.toBeNull();
    await w.recorder.start();
    w.open('9', 'notepad.exe');
    await w.pass(RECORDING_LIMITS.lookMs);
    await w.recorder.start();
    expect(w.recorder.view()).toMatchObject({ state: 'recording', apps: 0 });
  });

  it.each(['windows', 'putAway'])(
    'reads nothing more of the PC once it was thrown away while it read %s at its beginning',
    async (port) => {
      const w = world();
      const release = w.hold(port);
      const began = w.recorder.start();
      await flush();
      const readSoFar = [...w.reads];
      w.recorder.discard();
      release();
      await expect(began).resolves.toBe(false);
      expect(w.reads).toEqual(readSoFar);
    },
  );

  it('reads no setting once it was thrown away during the last look at its end', async () => {
    const w = world();
    await w.recorder.start();
    const release = w.hold('windows');
    const ended = w.recorder.finish();
    await flush();
    const readSoFar = [...w.reads];
    w.recorder.discard();
    release();
    await expect(ended).resolves.toBeNull();
    expect(w.reads).toEqual(readSoFar);
  });

  it('notes no more programs than it may', async () => {
    const w = world();
    await w.recorder.start();
    for (let n = 0; n < RECORDING_LIMITS.apps + 3; n += 1) w.open(`w${n}`, `p${n}.exe`);
    await w.pass(RECORDING_LIMITS.lookMs);
    expect(w.recorder.view()?.apps).toBe(RECORDING_LIMITS.apps);
  });

  it('does not begin when the windows cannot be told, nor when it was thrown away while they were read', async () => {
    const w = world();
    w.pc.windows = null;
    await expect(w.recorder.start()).resolves.toBe(false);
    w.pc.windows = [];
    w.pc.fails = true;
    await expect(w.recorder.start()).resolves.toBe(false);
    expect(w.recorder.view()).toBeNull();
    w.pc.fails = false;
    const starting = w.recorder.start();
    w.recorder.discard();
    await expect(starting).resolves.toBe(false);
    expect(w.recorder.view()).toBeNull();
    expect(w.timers.size).toBe(0);
  });
});

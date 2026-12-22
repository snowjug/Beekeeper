/**
 * Focus mode as the app composes it: the service is made by `createHiveTools` from the notifier that `app.ts` hands in; it is off in a fresh install and holds nothing while it is off, its own switch turns it
 * on at once, read-only mode stops it before the command begins (and ending is never stopped), the switch and the mode end a focus that is on, and the windows that it keeps out of the way are the ones of
 * arranging windows (with its switch).
 */
import { describe, expect, it } from 'vitest';
import { SettingsSchema, type Settings } from '@shared/settings';
import { AssistantService } from '@main/assistant/assistantService';
import { allCommands, createCommandEngine } from '@main/commands';
import { createHiveTools } from '@main/hive/tools/compose';
import { kindOfCommand } from '@main/hive/tools/effects';
import type { FileSearchPort } from '@main/hive/tools/ports';
import { createNotifier } from '@main/notifier';
import { createFakeLogger, createFakeServices, NOW } from '../../../commands/helpers';
import { FakePlacer, FULL, listed } from '../windows/support';
import { FakeClock, MINUTE } from './support';

function composed(initial: Partial<Settings['tools']> = {}, readOnly = false) {
  let settings: Settings = SettingsSchema.parse({
    tools: initial,
    guardian: { readOnly },
    privacy: { saveHistory: true },
  });
  const clock = new FakeClock();
  const shown: { title: string; body: string }[] = [];
  const notifier = createNotifier({
    supported: () => true,
    show: ({ title, body }) => {
      shown.push({ title, body });
    },
  });
  const flags = { private: false };
  const placer = new FakePlacer();
  const windows = [listed('1', 'slack.exe'), listed('2', 'notepad.exe')];
  for (const window of windows) placer.add(window.id, window.bounds);
  const asked = { visible: 0 };
  const tools = createHiveTools({
    files: {} as FileSearchPort,
    settings: () => settings,
    windows: {
      // A window that is minimized is not among the ones that can be seen, as on a PC.
      probe: {
        visible: () => {
          asked.visible += 1;
          return Promise.resolve(
            windows.filter((window) => placer.standings.get(window.id)?.state !== 'minimized'),
          );
        },
      },
      placer,
      monitors: () => [FULL],
      selfPid: 4242,
    },
    focus: {
      notifier,
      isPrivate: () => flags.private,
      now: () => clock.now,
      monotonic: clock.monotonic,
      schedule: clock.schedule,
    },
  });
  tools.refresh();
  const set = (next: Settings): void => {
    settings = next;
    tools.refresh();
  };
  const setTools = (change: Partial<Settings['tools']>): void =>
    set({ ...settings, tools: { ...settings.tools, ...change } });
  const setReadOnly = (readOnlyNow: boolean): void =>
    set({ ...settings, guardian: { ...settings.guardian, readOnly: readOnlyNow } });
  return {
    tools,
    clock,
    shown,
    notifier,
    flags,
    placer,
    asked,
    set,
    setTools,
    setReadOnly,
    settings: () => settings,
  };
}

/** The bar, over the real commands and the services that the everyday tools make. */
function bar(world: ReturnType<typeof composed>) {
  const services = createFakeServices(allCommands, { tools: world.tools.services });
  const logger = createFakeLogger();
  let counter = 0;
  return new AssistantService({
    engine: createCommandEngine({ modules: allCommands, logger }),
    getServices: () => services,
    getSettings: () => world.settings(),
    logger,
    streamer: null,
    emitStream: () => undefined,
    now: () => NOW,
    newId: () => `id-${(counter += 1)}`,
  });
}

const titleOf = (result: {
  cards: readonly { kind: string; title?: string }[];
}): string | undefined => result.cards[0]?.title;

describe('focus mode, as the app composes it', () => {
  it('is given to the commands as a service, and to nobody when no notifier is handed in', () => {
    const world = composed();
    expect(world.tools.services.focus).toBeDefined();
    const without = createHiveTools({
      files: {} as FileSearchPort,
      settings: () => SettingsSchema.parse({}),
    });
    expect(without.services.focus).toBeUndefined();
    expect(() => without.refresh()).not.toThrow();
    expect(() => without.dispose()).not.toThrow();
  });

  it('is off in a fresh install: the words are understood, nothing is held, and no window is looked at', async () => {
    const world = composed();
    const result = await bar(world).submit('focus for 25 minutes', 'text');
    expect(titleOf(result)).toBe('Focus mode is off');
    expect(world.tools.services.focus?.status()).toEqual({ active: false });
    expect(world.notifier.holding()).toBe(false);
    expect(world.clock.pending()).toBe(0);
    expect(world.asked.visible).toBe(0);
  });

  it('works as soon as its own switch is turned on, holds the notices that arrive by themselves, and ends by itself', async () => {
    const world = composed();
    const bars = bar(world);
    world.setTools({ focus: true });
    const started = await bars.submit('focus for 25 minutes', 'text');
    expect(titleOf(started)).toBe('Focus is on for 25 minutes');
    expect(world.notifier.holding()).toBe(true);
    expect(world.notifier.notify({ title: 'Update', body: 'x', kind: 'informational' })).toBe(
      'held',
    );
    await world.clock.advance(25 * MINUTE);
    expect(world.tools.services.focus?.status()).toEqual({ active: false });
    expect(world.notifier.holding()).toBe(false);
    expect(world.shown.at(-1)).toEqual({
      title: 'Focus is over',
      body: 'You focused for 25 minutes. 1 notice was held back.',
    });
  });

  it('is stopped by read-only mode before the command begins, and ending and asking are never stopped', async () => {
    const world = composed({ focus: true }, true);
    const bars = bar(world);
    expect(titleOf(await bars.submit('focus for 25 minutes', 'text'))).toBe('Read-only mode is on');
    expect(world.tools.services.focus?.status()).toEqual({ active: false });
    // Focus that began before the mode was turned on: it ends by the mode, and ending is never in its way.
    world.setReadOnly(false);
    await bars.submit('focus for 25 minutes', 'text');
    expect(world.tools.services.focus?.status()).toMatchObject({ active: true });
    world.setReadOnly(true);
    expect(world.tools.services.focus?.status()).toEqual({ active: false });
    expect(world.shown.at(-1)).toEqual({
      title: 'Focus ended',
      body: 'Read-only mode was turned on.',
    });
    expect(world.notifier.holding()).toBe(false);
    expect(titleOf(await bars.submit('how long is left in focus mode', 'text'))).toBe(
      'Focus is not on',
    );
    expect(titleOf(await bars.submit('end focus', 'text'))).toBe('Focus is not on');
  });

  it('answers "do not disturb" in read-only mode with what it is, and no button, since nothing is begun by those words; the words that begin focus are still stopped', async () => {
    const world = composed({ focus: true }, true);
    const bars = bar(world);
    const result = await bars.submit('do not disturb for an hour', 'text');
    expect(titleOf(result)).toBe('I cannot switch on Do Not Disturb in Windows');
    const card = result.cards[0];
    if (card?.kind !== 'status') throw new Error('not a status card');
    expect(card.detail).toContain('Read-only mode is on');
    expect(card.actions).toBeUndefined();
    expect(world.tools.services.focus?.status()).toEqual({ active: false });
    expect(titleOf(await bars.submit('focus for 25 minutes', 'text'))).toBe('Read-only mode is on');
  });

  it('ends when the switch is turned off, and says so', async () => {
    const world = composed({ focus: true });
    const bars = bar(world);
    await bars.submit('focus for 25 minutes', 'text');
    expect(world.notifier.holding()).toBe(true);
    world.setTools({ focus: false });
    expect(world.tools.services.focus?.status()).toEqual({ active: false });
    expect(world.notifier.holding()).toBe(false);
    expect(world.shown.at(-1)).toEqual({
      title: 'Focus ended',
      body: 'Focus mode was turned off in Settings.',
    });
  });

  it('keeps the windows of the programs that were named minimized only when arranging windows is on, and says which it is', async () => {
    const world = composed({ focus: true, windows: true, focusApps: ['slack'] });
    const bars = bar(world);
    await bars.submit('focus for 25 minutes', 'text');
    expect(world.tools.services.focus?.status()).toMatchObject({ keeping: 'keeping' });
    await world.clock.advance(0);
    expect(world.placer.standings.get('1')?.state).toBe('minimized');
    expect(world.placer.standings.get('2')?.state).toBe('normal');

    const off = composed({ focus: true, focusApps: ['slack'] });
    await bar(off).submit('focus for 25 minutes', 'text');
    await off.clock.advance(10_000);
    expect(off.tools.services.focus?.status()).toMatchObject({ keeping: 'windows-off' });
    expect(off.placer.placeCalls).toBe(0);
    expect(off.asked.visible).toBe(0);
  });

  it('stops keeping windows when arranging windows is turned off while focus is on, and goes on with the rest', async () => {
    const world = composed({ focus: true, windows: true, focusApps: ['slack'] });
    await bar(world).submit('focus for 25 minutes', 'text');
    await world.clock.advance(0);
    world.setTools({ windows: false });
    const standing = world.placer.standings.get('1');
    if (standing === undefined) throw new Error('there is a window');
    world.placer.standings.set('1', { ...standing, state: 'normal' });
    await world.clock.advance(10_000);
    expect(world.placer.standings.get('1')?.state).toBe('normal');
    expect(world.tools.services.focus?.status()).toMatchObject({ active: true });
  });

  it('is told that a private session is on: what ends of itself then makes no notice of the PC', async () => {
    const world = composed({ focus: true });
    const bars = bar(world);
    world.flags.private = true;
    await bars.submit('focus for 25 minutes', 'text');
    await world.clock.advance(25 * MINUTE);
    expect(world.tools.services.focus?.status()).toEqual({ active: false });
    expect(world.shown).toEqual([]);
  });

  it('lets go of what it holds, and tells nobody, when the app quits', async () => {
    const world = composed({ focus: true });
    await bar(world).submit('focus for 25 minutes', 'text');
    world.tools.dispose();
    expect(world.tools.services.focus?.status()).toEqual({ active: false });
    expect(world.notifier.holding()).toBe(false);
    expect(world.shown).toEqual([]);
    expect(world.clock.pending()).toBe(0);
  });
});

describe('what read-only mode makes of the commands of focus', () => {
  it.each([
    [{ action: 'start' }, 'window.arrange'],
    // Nothing is begun by "do not disturb": the person is only told what focus mode is.
    [{ action: 'start', doNotDisturb: true }, 'none'],
    [{ action: 'extend' }, 'window.arrange'],
    [{ action: 'end' }, 'none'],
    [{ action: 'end', doNotDisturb: true }, 'none'],
    [{ action: 'status' }, 'none'],
    [{ action: 'something new' }, 'window.arrange'],
    [{ action: 'something new', doNotDisturb: true }, 'window.arrange'],
    [null, 'window.arrange'],
  ])('%j is %s', (slots, kind) => {
    expect(kindOfCommand('focus', slots)).toBe(kind);
  });
});

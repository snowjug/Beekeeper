/**
 * What the bar and the page of Settings may ask of focus mode, through the real router: where it stands (no name of a program in the answer), to end it (the person's own button, which works whatever the
 * switch and read-only mode say), and the programs that have a window, for the picker of Settings, which only the settings window asks.
 */
import { describe, expect, it, vi } from 'vitest';
import type { FocusProgramsListing, FocusView } from '@shared/hive/tools/focus/ipc';
import { EVENT_CHANNELS, INVOKE_CHANNELS } from '@shared/ipc/channels';
import { SettingsSchema, type Settings } from '@shared/settings';
import { WINDOW_ROLES, type WindowRole } from '@shared/windows';
import { createHiveTools } from '@main/hive/tools/compose';
import type { FileSearchPort } from '@main/hive/tools/ports';
import { createNotifier } from '@main/notifier';
import { createFakeLogger } from '../../../commands/helpers';
import { FakePlacer, FULL, listed } from '../windows/support';
import { FakeClock, MINUTE } from './support';

const electron = vi.hoisted(() => {
  type Call = (event: unknown, raw: unknown) => Promise<unknown>;
  const handlers = new Map<string, Call>();
  return {
    handlers,
    module: { ipcMain: { handle: (channel: string, call: Call) => handlers.set(channel, call) } },
  };
});
vi.mock('electron', () => electron.module);

const { IpcRouter } = await import('@main/ipc/router');

function composed(initial: Partial<Settings['tools']> = {}) {
  electron.handlers.clear();
  let settings: Settings = SettingsSchema.parse({ tools: initial });
  const clock = new FakeClock();
  const notifier = createNotifier({ supported: () => true, show: () => undefined });
  const placer = new FakePlacer();
  const windows = [listed('1', 'slack.exe'), listed('2', 'Notepad.exe'), listed('3', 'slack.exe')];
  for (const window of windows) placer.add(window.id, window.bounds);
  const tools = createHiveTools({
    files: {} as FileSearchPort,
    settings: () => settings,
    windows: {
      probe: { visible: () => Promise.resolve(windows) },
      placer,
      monitors: () => [FULL],
      selfPid: 4242,
    },
    focus: {
      notifier,
      now: () => clock.now,
      monotonic: clock.monotonic,
      schedule: clock.schedule,
    },
  });
  const router = new IpcRouter({
    roleOf: (contents) => (contents as unknown as { role: WindowRole }).role,
    isTrustedSender: () => true,
    logger: createFakeLogger(),
  });
  tools.handle(router);
  const ask = (role: WindowRole, channel: string, input?: unknown): Promise<unknown> => {
    const call = electron.handlers.get(channel);
    if (!call) throw new Error(`no handler for ${channel}`);
    const frame = { url: 'beekeeper://app/x/index.html' };
    return call({ sender: { role, mainFrame: frame }, senderFrame: frame }, input);
  };
  const focus = tools.services.focus;
  if (focus === undefined) throw new Error('there is focus mode');
  return {
    focus,
    notifier,
    clock,
    ask,
    /** The settings change without the app being told, as they would for a moment between the change and the refresh. */
    change: (next: Settings) => {
      settings = next;
    },
    settings: () => settings,
  };
}

describe('where focus mode stands, for the bar and for Settings', () => {
  it('says that it is not on, and when it is on says when it ends and what it does of the windows, and no name of a program and no start time', async () => {
    const world = composed({ focus: true, windows: true, focusApps: ['slack'] });
    for (const role of ['assistant', 'settings'] as const) {
      expect(await world.ask(role, 'focus:status')).toEqual({ active: false });
    }
    world.focus.start({ durationMs: 30 * MINUTE });
    for (const role of ['assistant', 'settings'] as const) {
      const view = (await world.ask(role, 'focus:status')) as FocusView;
      expect(view).toEqual({
        active: true,
        endsAt: world.clock.now + 30 * MINUTE,
        keeping: 'keeping',
      });
      expect(Object.keys(view).sort()).toEqual(['active', 'endsAt', 'keeping']);
    }
  });

  it('follows the end of the time that is left: what the clock of the PC reads is what is said', async () => {
    const world = composed({ focus: true });
    world.focus.start({ durationMs: 10 * MINUTE });
    await world.clock.advance(10 * MINUTE);
    expect(await world.ask('assistant', 'focus:status')).toEqual({ active: false });
  });
});

describe('ending focus mode with the button of the bar or of Settings', () => {
  it('ends it, says that it is over, and lets go of what it held', async () => {
    const world = composed({ focus: true });
    world.focus.start({});
    expect(world.notifier.holding()).toBe(true);
    for (const role of ['assistant', 'settings'] as const) {
      world.focus.start({});
      expect(await world.ask(role, 'focus:end')).toEqual({ active: false });
      expect(world.focus.status()).toEqual({ active: false });
    }
    expect(world.notifier.holding()).toBe(false);
    // Asked again, there is nothing to end, and nothing was wrong.
    expect(await world.ask('assistant', 'focus:end')).toEqual({ active: false });
  });

  it('is never held back by the switch or by read-only mode', async () => {
    const world = composed({ focus: true });
    world.focus.start({});
    world.change(SettingsSchema.parse({ tools: { focus: false }, guardian: { readOnly: true } }));
    expect(await world.ask('assistant', 'focus:end')).toEqual({ active: false });
    expect(world.notifier.holding()).toBe(false);
  });
});

describe('the programs that have a window, for the picker of Settings', () => {
  it('lists them by name, once each, for the settings window', async () => {
    const world = composed({ windows: true });
    expect((await world.ask('settings', 'focus:programs')) as FocusProgramsListing).toEqual({
      ok: true,
      programs: ['notepad', 'slack'],
    });
  });

  it('says that arranging windows is off, and lists nothing, while it is: it is what looks at the windows', async () => {
    const world = composed();
    expect(await world.ask('settings', 'focus:programs')).toEqual({
      ok: false,
      reason: 'windows-off',
    });
  });
});

describe('who may ask', () => {
  it('lets in the bar and Settings for where it stands and for ending it, and Settings alone for the programs, and no other window', async () => {
    const world = composed({ focus: true, windows: true });
    const allowed = {
      'focus:status': ['assistant', 'settings'],
      'focus:end': ['assistant', 'settings'],
      'focus:programs': ['settings'],
    } as const;
    for (const [channel, roles] of Object.entries(allowed)) {
      expect(INVOKE_CHANNELS[channel as keyof typeof allowed], channel).toEqual(roles);
      for (const role of WINDOW_ROLES.filter(
        (one) => !(roles as readonly string[]).includes(one),
      )) {
        await expect(world.ask(role, channel), `${role} ${channel}`).rejects.toThrow();
      }
    }
    // The change of status goes to the two windows that show it, and no other.
    expect(EVENT_CHANNELS['focus:changed']).toEqual(['assistant', 'settings']);
  });

  it('refuses a call that carries something: there is nothing to say to them', async () => {
    const world = composed({ focus: true });
    for (const channel of ['focus:status', 'focus:end', 'focus:programs']) {
      await expect(world.ask('settings', channel, { all: true }), channel).rejects.toThrow();
    }
  });
});

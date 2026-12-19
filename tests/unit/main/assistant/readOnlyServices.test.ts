import { describe, expect, it, vi } from 'vitest';
import {
  guardForReadOnly,
  READ_ONLY_EFFECTS,
  ReadOnlyError,
  watchReadOnly,
} from '@main/assistant/readOnlyServices';
import type { CommandServices } from '@main/commands/types';
import type { InstalledApp, LastLook, ScreenshotResult, SystemApi } from '@main/system/types';
import { createFakeServices, createFakeSystem } from '../commands/helpers';

type Group = keyof typeof READ_ONLY_EFFECTS;

/** The calls of one group of services that the table says change something, with the group they belong to. */
const CHANGES = (Object.keys(READ_ONLY_EFFECTS) as Group[]).flatMap((group) =>
  Object.entries(READ_ONLY_EFFECTS[group])
    .filter(([, effect]) => effect === 'changes')
    .map(([call]) => [group, call] as const),
);
const LOOKS = (Object.keys(READ_ONLY_EFFECTS) as Group[]).flatMap((group) =>
  Object.entries(READ_ONLY_EFFECTS[group])
    .filter(([, effect]) => effect === 'looks')
    .map(([call]) => [group, call] as const),
);

function setup(readOnly: boolean) {
  const state = { readOnly };
  const services = createFakeServices();
  const guarded = guardForReadOnly(services, () => state.readOnly);
  const call = (group: Group, name: string): unknown =>
    (guarded[group] as unknown as Record<string, () => unknown>)[name]?.();
  const underlying = (group: Group, name: string): unknown =>
    (services[group] as unknown as Record<string, unknown>)[name];
  return { state, services, guarded, call, underlying };
}

describe('the services of a command, when read-only mode begins while it runs', () => {
  it('sorts every call that the services have, so that a call that is added is not left to chance', () => {
    const { services } = setup(false);
    for (const group of Object.keys(READ_ONLY_EFFECTS) as Group[]) {
      const have = Object.keys(services[group]).sort();
      expect(Object.keys(READ_ONLY_EFFECTS[group]).sort(), group).toEqual(have);
    }
  });

  it.each(CHANGES)(
    'refuses %s.%s once the mode is on, before the service is asked, and lets it through while it is off',
    (group, name) => {
      const on = setup(true);
      expect(() => on.call(group, name)).toThrow(ReadOnlyError);
      expect(on.underlying(group, name)).not.toHaveBeenCalled();

      const off = setup(false);
      off.call(group, name);
      expect(off.underlying(group, name)).toHaveBeenCalledOnce();
    },
  );

  it.each(LOOKS)('lets %s.%s through, with the mode on', (group, name) => {
    const { call, underlying } = setup(true);
    call(group, name);
    expect(underlying(group, name)).toHaveBeenCalledOnce();
  });

  it('looks at the mode at every call, and not at the time that the services were handed over', () => {
    const { state, call, underlying } = setup(false);
    call('system', 'launchApp');
    expect(underlying('system', 'launchApp')).toHaveBeenCalledOnce();

    state.readOnly = true;
    expect(() => call('system', 'launchApp')).toThrow(ReadOnlyError);
    expect(underlying('system', 'launchApp')).toHaveBeenCalledOnce();

    state.readOnly = false;
    call('system', 'launchApp');
    expect(underlying('system', 'launchApp')).toHaveBeenCalledTimes(2);
  });

  it('hands over what the service answers, and the arguments as they were given', async () => {
    const setVolume = vi.fn((_percent: number) => Promise.resolve({ percent: 70, muted: false }));
    const services = createFakeServices([], { system: createFakeSystem({ setVolume }) });
    const guarded = guardForReadOnly(services, () => false);
    await expect(guarded.system.getVolume()).resolves.toEqual({ percent: 40, muted: false });
    await expect(guarded.system.setVolume(70)).resolves.toEqual({ percent: 70, muted: false });
    expect(setVolume).toHaveBeenCalledWith(70);
    expect(guarded.listCommands()).toBe(services.listCommands());
  });

  it('leaves the services that change nothing on the PC as they are', () => {
    const services: CommandServices = createFakeServices();
    const guarded = guardForReadOnly(services, () => true);
    expect(guarded.weather).toBe(services.weather);
    expect(guarded.dictionary).toBe(services.dictionary);
    expect(guarded.history).toBe(services.history);
    expect(guarded.confirm).toBe(services.confirm);
  });
});

describe('what the services saw of read-only mode while a command ran', () => {
  function watched(readOnly: boolean) {
    const state = { readOnly };
    const services = createFakeServices();
    const watch = watchReadOnly(services, () => state.readOnly);
    return { state, watch };
  }

  it('saw nothing when the command only looked, whatever the mode was', async () => {
    const { watch } = watched(true);
    await watch.services.system.findApps('notepad');
    expect(watch.refused()).toBe(false);
    expect(watch.changed()).toBe(false);
  });

  it('saw a change when a call that changes something was let through', async () => {
    const { watch } = watched(false);
    await watch.services.system.setVolume(30);
    expect(watch.changed()).toBe(true);
    expect(watch.refused()).toBe(false);
  });

  it('saw a refusal, and no change, when the mode was on for the only call that changes something', () => {
    const { watch } = watched(true);
    expect(() => watch.services.system.setVolume(30)).toThrow(ReadOnlyError);
    expect(watch.refused()).toBe(true);
    expect(watch.changed()).toBe(false);
  });

  it('saw both when the mode was switched on after one call that changes something and before the next', async () => {
    const { state, watch } = watched(false);
    await watch.services.system.takeScreenshot();
    state.readOnly = true;
    expect(() =>
      watch.services.ui.openCaptureStudio({ path: 'C:\\a.png', width: 1, height: 1 }),
    ).toThrow(ReadOnlyError);
    expect(watch.changed()).toBe(true);
    expect(watch.refused()).toBe(true);
  });

  it('lets a step that is no call of the services (a file, a draft, a press on the screen) hold while the mode is off, and that is no change that the watch saw', () => {
    const { watch } = watched(false);
    expect(watch.holds()).toBe(true);
    expect(watch.refused()).toBe(false);
    expect(watch.changed()).toBe(false);
  });

  it('tells such a step that it does not hold once the mode is on, as a refusal and no change, however often it is asked', () => {
    const { state, watch } = watched(false);
    expect(watch.holds()).toBe(true);
    state.readOnly = true;
    expect(watch.holds()).toBe(false);
    expect(watch.holds()).toBe(false);
    expect(watch.refused()).toBe(true);
    expect(watch.changed()).toBe(false);
  });
});

describe('the last look that a screenshot is given, since the mode can be switched on while the screen is captured', () => {
  /** A screenshot that captures, then takes its last look, as the real one does, and answers what the look allows. */
  function capturing(state: { readOnly: boolean }, onCapture: () => void = () => undefined) {
    const seen: unknown[][] = [];
    const takeScreenshot = vi.fn(
      async (signal?: AbortSignal, lastLook?: LastLook): Promise<ScreenshotResult> => {
        seen.push([signal, lastLook]);
        await Promise.resolve();
        onCapture();
        lastLook?.(false);
        return { path: 'C:\\Shots\\a.png', width: 800, height: 600 };
      },
    );
    const services = createFakeServices([], { system: createFakeSystem({ takeScreenshot }) });
    const watch = watchReadOnly(services, () => state.readOnly);
    return { watch, seen, takeScreenshot };
  }

  it('is handed in as the second argument, whatever else the caller gave, and lets the picture be written while the mode is off', async () => {
    const state = { readOnly: false };
    const { watch, seen } = capturing(state);
    const first = new AbortController().signal;
    const shot = await watch.services.system.takeScreenshot(first);
    expect(shot.path).toBe('C:\\Shots\\a.png');
    expect(seen[0]?.[0]).toBe(first);
    expect(seen[0]?.[1]).toBeTypeOf('function');
    expect(watch.refused()).toBe(false);
    expect(watch.changed()).toBe(true);

    // The cancellation guard of a step adds the signal again at the end: the look still stands where it belongs.
    await watch.services.system.takeScreenshot(first, first as unknown as LastLook);
    expect(seen[1]?.[0]).toBe(first);
    expect(seen[1]?.[1]).toBeTypeOf('function');
  });

  it('says no, and the call is told as a refusal that changed nothing, when the mode comes on while the screen is captured', async () => {
    const state = { readOnly: false };
    const { watch } = capturing(state, () => {
      state.readOnly = true;
    });
    await expect(watch.services.system.takeScreenshot()).rejects.toBeInstanceOf(ReadOnlyError);
    expect(watch.refused()).toBe(true);
    expect(watch.changed()).toBe(false);
  });

  it('is not given to the calls that write nothing late', async () => {
    const state = { readOnly: false };
    const setVolume = vi.fn((_percent: number, _signal?: AbortSignal) =>
      Promise.resolve({ percent: 30, muted: false }),
    );
    const services = createFakeServices([], { system: createFakeSystem({ setVolume }) });
    const watch = watchReadOnly(services, () => state.readOnly);
    await watch.services.system.setVolume(30);
    expect(setVolume).toHaveBeenCalledWith(30);
  });
});

type CloseOptions = NonNullable<Parameters<SystemApi['closeApp']>[1]>;
const CLOSED = { status: 'closed' as const, processes: [] };

describe('the last look that starting a program and closing windows are given, since the mode can be switched on while the apps are looked for or the windows are listed', () => {
  const notepad: InstalledApp = {
    name: 'Notepad',
    key: 'notepad',
    kind: 'builtin',
    target: 'notepad.exe',
  };

  /** The services with a close that takes its looks as the real one does, and a start that takes its one. */
  function watching(
    state: { readOnly: boolean },
    behaviour: {
      launch?: (lastLook?: LastLook) => Promise<void>;
      close?: (options?: CloseOptions) => Promise<typeof CLOSED>;
    },
  ) {
    const launchApp = vi.fn(
      async (_app: InstalledApp, _signal?: AbortSignal, lastLook?: LastLook): Promise<void> => {
        await behaviour.launch?.(lastLook);
      },
    );
    const closeApp = vi.fn(async (_query: string, options?: CloseOptions) => {
      await Promise.resolve();
      return behaviour.close === undefined ? CLOSED : behaviour.close(options);
    });
    const services = createFakeServices([], {
      system: createFakeSystem({ launchApp, closeApp }),
    });
    return { watch: watchReadOnly(services, () => state.readOnly), launchApp, closeApp };
  }

  it('is the third argument of a start, after the app and the signal, and lets the program be started while the mode is off', async () => {
    const state = { readOnly: false };
    const looks: LastLook[] = [];
    const { watch, launchApp } = watching(state, {
      launch: (lastLook) => {
        if (lastLook !== undefined) looks.push(lastLook);
        lastLook?.(false);
        return Promise.resolve();
      },
    });
    const stop = new AbortController().signal;
    await watch.services.system.launchApp(notepad, stop);
    expect(launchApp).toHaveBeenCalledTimes(1);
    expect(launchApp.mock.calls[0]?.[0]).toBe(notepad);
    expect(launchApp.mock.calls[0]?.[1]).toBe(stop);
    expect(looks).toHaveLength(1);
    expect(watch.changed()).toBe(true);
    expect(watch.refused()).toBe(false);
  });

  it('says no to a start that the mode came on for while the apps were looked for, which is told as a refusal that started nothing', async () => {
    const state = { readOnly: false };
    const started = vi.fn();
    const { watch } = watching(state, {
      launch: async (lastLook) => {
        await Promise.resolve();
        state.readOnly = true;
        lastLook?.(false);
        started();
      },
    });
    await expect(watch.services.system.launchApp(notepad)).rejects.toBeInstanceOf(ReadOnlyError);
    expect(started).not.toHaveBeenCalled();
    expect(watch.refused()).toBe(true);
    expect(watch.changed()).toBe(false);
  });

  it('is put into the options of a close next to what the caller asked for, and takes the place of a look that the caller gave', async () => {
    const state = { readOnly: false };
    const seen: (CloseOptions | undefined)[] = [];
    const { watch } = watching(state, {
      close: (options) => {
        seen.push(options);
        return Promise.resolve(CLOSED);
      },
    });
    const stop = new AbortController().signal;
    const only = [{ pid: 7, name: 'notepad' }];
    const callers = vi.fn();
    await watch.services.system.closeApp('notepad', {
      force: true,
      signal: stop,
      only,
      lastLook: callers,
    });
    await watch.services.system.closeApp('notepad');
    expect(seen[0]).toMatchObject({ force: true, signal: stop, only });
    expect(seen[0]?.lastLook).toBeTypeOf('function');
    expect(seen[0]?.lastLook).not.toBe(callers);
    expect(seen[1]?.lastLook).toBeTypeOf('function');

    state.readOnly = true;
    expect(() => seen[0]?.lastLook?.(false)).toThrow(ReadOnlyError);
    expect(callers).not.toHaveBeenCalled();
  });

  it('is told as a refusal that closed nothing when the mode comes on before the first window is asked to close', async () => {
    const state = { readOnly: false };
    const { watch } = watching(state, {
      close: async (options) => {
        await Promise.resolve();
        state.readOnly = true;
        options?.lastLook?.(false);
        return CLOSED;
      },
    });
    await expect(watch.services.system.closeApp('notepad')).rejects.toBeInstanceOf(ReadOnlyError);
    expect(watch.refused()).toBe(true);
    expect(watch.changed()).toBe(false);
  });

  it('is told as a refusal after a change when the mode comes on once a program was ended, since that stands', async () => {
    const state = { readOnly: false };
    const { watch } = watching(state, {
      close: async (options) => {
        options?.lastLook?.(false);
        await Promise.resolve();
        // The first program was ended, and the mode is switched on before the second.
        state.readOnly = true;
        options?.lastLook?.(true);
        return CLOSED;
      },
    });
    await expect(watch.services.system.closeApp('notepad', { force: true })).rejects.toBeInstanceOf(
      ReadOnlyError,
    );
    expect(watch.refused()).toBe(true);
    expect(watch.changed()).toBe(true);
  });
});

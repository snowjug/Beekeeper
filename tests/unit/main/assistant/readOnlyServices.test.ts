import { describe, expect, it, vi } from 'vitest';
import {
  guardForReadOnly,
  READ_ONLY_EFFECTS,
  ReadOnlyError,
  watchReadOnly,
} from '@main/assistant/readOnlyServices';
import type { CommandServices } from '@main/commands/types';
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
});

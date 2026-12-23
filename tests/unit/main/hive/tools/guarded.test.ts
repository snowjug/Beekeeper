import { describe, expect, it, vi, type Mock } from 'vitest';
import { allCommands } from '@main/commands';
import type { CommandServices } from '@main/commands/types';
import { GUARDED_CALLS, guardServices } from '@main/hive/tools/guarded';
import { createFakeServices } from '../../commands/helpers';

type Guarded = keyof typeof GUARDED_CALLS;

const EVERY_CALL: Array<[Guarded, string, 'async' | 'sync']> = (
  Object.keys(GUARDED_CALLS) as Guarded[]
).flatMap((service) =>
  (['async', 'sync'] as const).flatMap((kind) =>
    GUARDED_CALLS[service][kind].map((call): [Guarded, string, 'async' | 'sync'] => [
      service,
      call,
      kind,
    ]),
  ),
);

/** The fake of one call of a service: every function of the fakes is a spy. */
const spyOf = (services: CommandServices, service: Guarded, call: string): Mock =>
  (services[service] as unknown as Record<string, Mock>)[call] as Mock;

describe('the services of a step that can be stopped', () => {
  it.each(EVERY_CALL)(
    'make no %s.%s once the step was stopped, and fail as the call would (%s)',
    (service, call, kind) => {
      const services = createFakeServices(allCommands);
      const stopped = new AbortController();
      const guarded = guardServices(services, stopped.signal);
      const run = (guarded[service] as unknown as Record<string, () => unknown>)[
        call
      ] as () => unknown;
      stopped.abort(new Error('stopped'));
      if (kind === 'async') {
        return expect(run())
          .rejects.toThrow('stopped')
          .then(() => {
            expect(spyOf(services, service, call)).not.toHaveBeenCalled();
          });
      }
      expect(() => run()).toThrow('stopped');
      expect(spyOf(services, service, call)).not.toHaveBeenCalled();
      return undefined;
    },
  );

  it.each(EVERY_CALL)(
    'pass %s.%s through while the step goes on, with what it was given',
    async (service, call) => {
      const services = createFakeServices(allCommands);
      const running = new AbortController();
      const guarded = guardServices(services, running.signal);
      const run = (guarded[service] as unknown as Record<string, (...args: unknown[]) => unknown>)[
        call
      ] as (...args: unknown[]) => unknown;
      await Promise.resolve(run('a', 'b'));
      const spy = spyOf(services, service, call);
      expect(spy).toHaveBeenCalledTimes(1);
      // The signal is given to the calls that look at it again before they start something, or end what they started, and
      // to no other: a program that is launched, and a helper or a program that changes something, get it as the last argument.
      const LAST = [...['a', 'b'], running.signal];
      const expected: Record<string, unknown[]> = {
        launchApp: LAST,
        closeApp: ['a', { signal: running.signal }],
        openSettingsPage: LAST,
        lockWorkstation: LAST,
        emptyRecycleBin: LAST,
        power: LAST,
        setDarkMode: LAST,
        takeScreenshot: LAST,
        setVolume: LAST,
        adjustVolume: LAST,
        setMuted: LAST,
        restoreVolume: LAST,
        setBrightness: LAST,
        pressMediaKey: LAST,
      };
      expect(spy.mock.calls[0]).toEqual(expected[call] ?? ['a', 'b']);
    },
  );

  it('asks the last word before an address is handed to Windows, when the step has one: nothing is opened when it says no, and nothing else is asked about', async () => {
    const services = createFakeServices(allCommands);
    const running = new AbortController();
    const answers = [false, true];
    const asked = vi.fn(() => Promise.resolve(answers.shift() ?? true));
    const guarded = guardServices(services, running.signal, asked);
    expect(await guarded.ui.openExternal('https://example.com/')).toBe(false);
    expect(spyOf(services, 'ui', 'openExternal')).not.toHaveBeenCalled();
    expect(await guarded.ui.openExternal('https://example.com/')).toBe(true);
    expect(spyOf(services, 'ui', 'openExternal')).toHaveBeenCalledTimes(1);
    expect(asked).toHaveBeenCalledTimes(2);
    await guarded.system.setVolume(30);
    guarded.ui.copyToClipboard('x');
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('does not open an address when the stop came while the last word was awaited', async () => {
    const services = createFakeServices(allCommands);
    const running = new AbortController();
    const guarded = guardServices(services, running.signal, () => {
      running.abort(new Error('stopped'));
      return Promise.resolve(true);
    });
    await expect(guarded.ui.openExternal('https://example.com/')).rejects.toThrow('stopped');
    expect(spyOf(services, 'ui', 'openExternal')).not.toHaveBeenCalled();
  });

  it('adds the signal to the options of closeApp, whatever else they say', async () => {
    const services = createFakeServices(allCommands);
    const running = new AbortController();
    const guarded = guardServices(services, running.signal);
    await guarded.system.closeApp('notepad');
    await guarded.system.closeApp('notepad', { force: true });
    expect(spyOf(services, 'system', 'closeApp').mock.calls).toEqual([
      ['notepad', { signal: running.signal }],
      ['notepad', { force: true, signal: running.signal }],
    ]);
  });

  it('refuse with the reason of the stop, or with an Error that carries it when the reason is not one', async () => {
    const services = createFakeServices(allCommands);
    const plain = new AbortController();
    plain.abort();
    await expect(
      guardServices(services, plain.signal).system.lockWorkstation(),
    ).rejects.toMatchObject({ name: 'AbortError' });
    const odd = new AbortController();
    odd.abort('because');
    await expect(
      guardServices(services, odd.signal).system.lockWorkstation(),
    ).rejects.toMatchObject({ message: 'The task was stopped.', cause: 'because' });
    expect(() => guardServices(services, odd.signal).notes.clear()).toThrow(
      'The task was stopped.',
    );
  });

  it('go on answering questions after a stop: reading changes nothing', async () => {
    const services = createFakeServices(allCommands);
    const stopped = new AbortController();
    const guarded = guardServices(services, stopped.signal);
    stopped.abort();
    await expect(guarded.system.findApps('notepad')).resolves.toEqual([]);
    await expect(guarded.system.getVolume()).resolves.toMatchObject({ percent: 40 });
    expect(guarded.notes.list()).toEqual({ notes: [], total: 0 });
    expect(guarded.timers.list()).toEqual([]);
  });

  it('keep a call that is not asynchronous as it is, and the service for `this`', () => {
    const services = createFakeServices(allCommands);
    const record = { id: 'timer-9' } as ReturnType<CommandServices['timers']['startTimer']>;
    (services.timers.startTimer as Mock).mockReturnValue(record);
    const guarded = guardServices(services, new AbortController().signal);
    expect(guarded.timers.startTimer({ durationMs: 1000, label: 'x' })).toBe(record);
  });

  it('name only calls that the services have, so that a call that is renamed is not left unguarded', () => {
    const services = createFakeServices(allCommands);
    for (const [service, call] of EVERY_CALL) {
      expect(typeof spyOf(services, service, call), `${service}.${call}`).toBe('function');
    }
  });

  it('leave no call of the services without an answer, guarded or read: a new call has to be classified', () => {
    const reads: Record<Guarded, string[]> = {
      system: [
        'findApps',
        'packagedAppsListed',
        'findAppsByProgram',
        'findOpenApps',
        'getVolume',
        'getBrightness',
        'getBattery',
        'getSystemInfo',
      ],
      ui: ['stopSpeaking', 'cancelPending', 'getLastAnswerText'],
      notes: ['list', 'assertReadable'],
      timers: ['list', 'assertReadable', 'onFire'],
    };
    const services = createFakeServices(allCommands);
    for (const service of Object.keys(GUARDED_CALLS) as Guarded[]) {
      const known = [
        ...GUARDED_CALLS[service].async,
        ...GUARDED_CALLS[service].sync,
        ...reads[service],
      ];
      const present = Object.keys(services[service]).sort();
      expect(present, service).toEqual([...known].sort());
    }
  });

  it('leave the services that change nothing as they were', () => {
    const services = createFakeServices(allCommands);
    const guarded = guardServices(services, new AbortController().signal);
    expect(guarded.weather).toBe(services.weather);
    expect(guarded.dictionary).toBe(services.dictionary);
    expect(guarded.history).toBe(services.history);
    expect(guarded.confirm).toBe(services.confirm);
    expect(spyOf(guarded, 'ui', 'cancelPending')).toBe(spyOf(services, 'ui', 'cancelPending'));
  });
});

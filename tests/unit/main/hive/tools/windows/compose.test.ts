/**
 * Arranging windows as the app composes it: the service is made by `createHiveTools` from the ports that `app.ts` hands in, it is off in a fresh install and asks the PC nothing while it is off, a switch
 * turns it on at once, read-only mode stops it before the command begins, and a private session lets go of what it moved. The PC is a list of windows that a test places.
 */
import { describe, expect, it } from 'vitest';
import { SettingsSchema, type Settings } from '@shared/settings';
import { AssistantService } from '@main/assistant/assistantService';
import { allCommands, createCommandEngine } from '@main/commands';
import { createHiveTools, type HiveToolsDeps } from '@main/hive/tools/compose';
import type { FileSearchPort } from '@main/hive/tools/ports';
import { createFakeLogger, createFakeServices, NOW } from '../../../commands/helpers';
import { FakePlacer, FULL, listed } from './support';

function composed(
  initial: Partial<Settings['tools']> = {},
  readOnly = false,
  more: Partial<NonNullable<HiveToolsDeps['windows']>> = {},
) {
  let settings: Settings = SettingsSchema.parse({
    tools: initial,
    guardian: { readOnly },
    privacy: { saveHistory: true },
  });
  const placer = new FakePlacer();
  const asked = { visible: 0, monitors: 0 };
  const windows = [
    listed('1', 'chrome', { x: 50, y: 50, width: 1000, height: 700 }),
    listed('2', 'notepad', { x: 200, y: 200, width: 600, height: 400 }),
  ];
  for (const window of windows) placer.add(window.id, window.bounds);
  placer.foreground = { id: '1', pid: 1001 };
  const tools = createHiveTools({
    files: {} as FileSearchPort,
    settings: () => settings,
    windows: {
      probe: {
        visible: () => {
          asked.visible += 1;
          return Promise.resolve(windows);
        },
      },
      placer,
      monitors: () => {
        asked.monitors += 1;
        return [FULL];
      },
      selfPid: 4242,
      ...more,
    },
  });
  const set = (next: Settings): void => {
    settings = next;
    tools.refresh();
  };
  return { tools, placer, asked, set, settings: () => settings };
}

/** The bar, over the real commands and the services that the everyday tools make. */
function bar(world: ReturnType<typeof composed>) {
  const services = createFakeServices(allCommands, { tools: world.tools.services });
  const logger = createFakeLogger();
  let counter = 0;
  const service = new AssistantService({
    engine: createCommandEngine({ modules: allCommands, logger }),
    getServices: () => services,
    getSettings: () => world.settings(),
    logger,
    streamer: null,
    emitStream: () => undefined,
    now: () => NOW,
    newId: () => `id-${(counter += 1)}`,
  });
  return service;
}

const titleOf = (result: {
  cards: readonly { kind: string; title?: string }[];
}): string | undefined => result.cards[0]?.title;

describe('arranging windows, as the app composes it', () => {
  it('is given to the commands as a service, and to nobody when the PC cannot be asked about its windows', () => {
    const world = composed();
    expect(world.tools.services.windows).toBeDefined();
    const without = createHiveTools({
      files: {} as FileSearchPort,
      settings: () => SettingsSchema.parse({}),
    });
    expect(without.services.windows).toBeUndefined();
    expect(() => without.noteForeground()).not.toThrow();
    expect(() => without.refresh()).not.toThrow();
    expect(() => without.endPrivateSession()).not.toThrow();
  });

  it('hands the names that people know apps by, which the PC has, on to the service: a name that the table knows finds the windows of that app', async () => {
    const world = composed({ windows: true }, false, {
      knownPrograms: (name) => (name === 'the editor' ? ['notepad'] : []),
    });
    const outcome = await world.tools.services.windows?.arrange(
      {
        operation: { kind: 'snap', where: 'left' },
        subject: { kind: 'apps', names: ['the editor'] },
      },
      new AbortController().signal,
    );
    expect(outcome).toMatchObject({ ok: true, windows: [{ app: 'notepad', result: 'moved' }] });
    expect(world.placer.placed.map((move) => move.id)).toEqual(['2']);
    // And without the table the same name is no app that has a window.
    const without = composed({ windows: true });
    expect(
      await without.tools.services.windows?.arrange(
        {
          operation: { kind: 'snap', where: 'left' },
          subject: { kind: 'apps', names: ['the editor'] },
        },
        new AbortController().signal,
      ),
    ).toEqual({ ok: false, reason: 'no-windows' });
  });

  it('is off in a fresh install: the words are understood, and nothing is listed or moved; only which window is in front is noted, for "close this window"', async () => {
    const world = composed();
    const service = bar(world);
    world.tools.noteForeground();
    const result = await service.submit('tile my windows', 'text');
    expect(titleOf(result)).toBe('Arranging windows is off');
    expect(world.placer.foregroundAsked).toBe(1);
    expect(world.placer.marks.size).toBe(1);
    expect(world.asked).toEqual({ visible: 0, monitors: 0 });
    expect(world.placer.placed).toEqual([]);
  });

  it('works as soon as the switch of Settings > Tools is turned on, for the window that was noted, and puts it back', async () => {
    const world = composed();
    const service = bar(world);
    world.set({ ...world.settings(), tools: { ...world.settings().tools, windows: true } });
    world.tools.noteForeground();
    expect(world.placer.foregroundAsked).toBe(1);
    expect(titleOf(await service.submit('snap this window left', 'text'))).toBe(
      'Snapped chrome to the left half',
    );
    expect(world.placer.placed.map((move) => move.id)).toEqual(['1']);
    expect(titleOf(await service.submit('undo', 'text'))).toBe('Put chrome back');
    expect(world.placer.standings.get('1')?.frame).toEqual({
      x: 50,
      y: 50,
      width: 1000,
      height: 700,
    });
  });

  it('is stopped by read-only mode before the command begins, and by turning the switch off', async () => {
    const readOnly = composed({ windows: true }, true);
    readOnly.tools.noteForeground();
    const refused = await bar(readOnly).submit('tile my windows', 'text');
    expect(titleOf(refused)).toBe('Read-only mode is on');
    expect(readOnly.placer.placed).toEqual([]);
    expect(readOnly.asked.visible).toBe(0);

    const world = composed({ windows: true });
    const service = bar(world);
    world.tools.noteForeground();
    await service.submit('maximize this window', 'text');
    world.set({ ...world.settings(), tools: { ...world.settings().tools, windows: false } });
    expect(titleOf(await service.submit('put my windows back', 'text'))).toBe(
      'Arranging windows is off',
    );
    world.set({ ...world.settings(), tools: { ...world.settings().tools, windows: true } });
    expect(titleOf(await service.submit('put my windows back', 'text'))).toBe(
      'There is no arrangement to put back',
    );
  });

  it('lets go of what a private session moved, and of the window that it noted, when it ends', async () => {
    const world = composed({ windows: true });
    const service = bar(world);
    world.tools.noteForeground();
    await service.submit('maximize this window', 'text');
    world.tools.endPrivateSession();
    expect(titleOf(await service.submit('put my windows back', 'text'))).toBe(
      'There is no arrangement to put back',
    );
    expect(titleOf(await service.submit('maximize this window', 'text'))).toBe(
      'I do not know which window you mean',
    );
  });

  it('takes the marks off the windows that it could put back when the app quits', async () => {
    const world = composed({ windows: true });
    world.tools.noteForeground();
    await bar(world).submit('maximize this window', 'text');
    expect(world.placer.marks.size).toBe(1);
    world.tools.dispose();
    expect(world.placer.marks.size).toBe(0);
  });
});

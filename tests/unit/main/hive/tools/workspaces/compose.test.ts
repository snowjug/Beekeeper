/**
 * Workspaces as the app composes them: the service is made by `createHiveTools` from the document that `app.ts` hands in; it is off in a fresh install and asks the PC nothing while it is off, its own switch
 * (and not the one of arranging windows) turns it on at once, read-only mode and a private session hold back what they must, and the settings window may list, keep and delete workspaces through the
 * real router while no other window may.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Card, ConfirmCard, StatusCard } from '@shared/cards';
import { SettingsSchema, type Settings } from '@shared/settings';
import type { WorkspaceItem } from '@shared/hive/tools/workspaces/model';
import type {
  WorkspaceDeleteResult,
  WorkspaceSaveResult,
  WorkspacesListing,
} from '@shared/hive/tools/workspaces/ipc';
import { INVOKE_CHANNELS } from '@shared/ipc/channels';
import { WORKSPACES_INVOKE } from '@shared/ipc/areas/workspaces.channels';
import { SAYABLE_NAME_RULE } from '@shared/hive/tools/workspaces/sayable';
import { WINDOW_ROLES, type WindowRole } from '@shared/windows';
import { AssistantService } from '@main/assistant/assistantService';
import { allCommands, createCommandEngine } from '@main/commands';
import type { ConfirmRequest } from '@main/commands/types';
import type { InstalledApp } from '@main/system/types';
import { createHiveTools } from '@main/hive/tools/compose';
import type { FileSearchPort } from '@main/hive/tools/ports';
import {
  createFakeLogger,
  createFakeServices,
  createFakeSystem,
  NOW,
} from '../../../commands/helpers';
import { FakePlacer, FULL, listed } from '../windows/support';
import { FakeStore, found, idOf, shortcut, workspace } from './support';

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

const word: WorkspaceItem = { kind: 'app', app: 'word', slot: 'left' };
const docs: WorkspaceItem = { kind: 'url', url: 'https://docs.example.com/plan' };
const writing = workspace('Writing', [word, docs], 1);

function composed(initial: Partial<Settings['tools']> = {}, readOnly = false) {
  electron.handlers.clear();
  let settings: Settings = SettingsSchema.parse({
    tools: initial,
    guardian: { readOnly },
    privacy: { saveHistory: true },
  });
  const store = new FakeStore([writing]);
  const flags = { private: false };
  const placer = new FakePlacer();
  const windows = [listed('1', 'winword.exe', { x: 100, y: 100, width: 800, height: 600 })];
  for (const window of windows) placer.add(window.id, window.bounds);
  const asked = { visible: 0, apps: 0, launched: [] as string[], urls: [] as string[] };
  let serial = 10;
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
      monitors: () => [FULL],
      selfPid: 4242,
    },
    workspaces: { store, isPrivate: () => flags.private, newId: () => idOf((serial += 1)) },
  });
  tools.refresh();
  const set = (next: Settings): void => {
    settings = next;
    tools.refresh();
  };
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
  return { tools, store, flags, placer, asked, set, settings: () => settings, ask };
}

/** The bar, over the real commands and the services that the everyday tools make, with Word installed. */
function bar(
  world: ReturnType<typeof composed>,
  options: {
    /** What starting a program does besides being counted: the time that it takes, in which things may turn. */
    launch?: (app: InstalledApp, signal: AbortSignal | undefined) => Promise<void>;
  } = {},
) {
  const system = createFakeSystem({
    findApps: vi.fn((query: string) => {
      world.asked.apps += 1;
      return Promise.resolve(
        query.toLowerCase() === 'word' ? [found(shortcut('Word', 'winword'))] : [],
      );
    }),
    launchApp: vi.fn((app: InstalledApp, signal?: AbortSignal) => {
      world.asked.launched.push(app.name);
      return options.launch?.(app, signal) ?? Promise.resolve();
    }),
  });
  const services = createFakeServices(allCommands, { system, tools: world.tools.services });
  services.ui.openExternal.mockImplementation((url) => {
    world.asked.urls.push(url);
    return Promise.resolve(true);
  });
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
  const question = (index = -1): ConfirmRequest => {
    const calls = (services.confirm.request as unknown as { mock: { calls: ConfirmRequest[][] } })
      .mock.calls;
    const [request] = calls.at(index) ?? [];
    if (request === undefined) throw new Error('nothing was asked');
    return request;
  };
  const questions = (): number =>
    (services.confirm.request as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
  const yes = async (request: ConfirmRequest = question()): Promise<Card | undefined> => {
    await request.run(new AbortController().signal);
    return request.outcome?.();
  };
  return { service, question, questions, yes };
}

const titleOf = (result: {
  cards: readonly { kind: string; title?: string }[];
}): string | undefined => result.cards[0]?.title;

/** The last card of an answer: where what opening an app says of the same words comes first, what the workspaces say after it. */
const lastTitleOf = (result: {
  cards: readonly { kind: string; title?: string }[];
}): string | undefined => result.cards.at(-1)?.title;

const status = (card: Card | undefined): StatusCard => {
  if (card?.kind !== 'status') throw new Error('not a status card');
  return card;
};

describe('workspaces, as the app composes them', () => {
  it('are given to the commands as a service, and to nobody when no document is handed in', () => {
    const world = composed();
    expect(world.tools.services.workspaces).toBeDefined();
    const without = createHiveTools({
      files: {} as FileSearchPort,
      settings: () => SettingsSchema.parse({}),
    });
    expect(without.services.workspaces).toBeUndefined();
    expect(() => without.refresh()).not.toThrow();
    expect(() => without.endPrivateSession()).not.toThrow();
    // The channels of the settings window are not registered either: there is nothing for them to ask.
    without.handle({ handle: () => expect.fail('a channel was registered') });
  });

  it('are off in a fresh install: the words are understood, no workspace is looked at, and nothing is started', async () => {
    const world = composed();
    const bars = bar(world);
    const result = await bars.service.submit('start my writing workspace', 'text');
    expect(lastTitleOf(result)).toBe('Workspaces are off');
    expect(bars.questions()).toBe(0);
    // Only what opening an app does of the same words: it looked for an app of that name, and found none. No window was looked at.
    expect(world.asked).toMatchObject({ visible: 0, apps: 1, launched: [], urls: [] });
  });

  it('are not turned on by the switch of arranging windows, and are turned on at once by their own', async () => {
    const world = composed({ windows: true });
    const bars = bar(world);
    expect(lastTitleOf(await bars.service.submit('start my writing workspace', 'text'))).toBe(
      'Workspaces are off',
    );
    world.set({ ...world.settings(), tools: { ...world.settings().tools, workspaces: true } });
    const result = await bars.service.submit('start my writing workspace', 'text');
    const [, , question] = result.cards;
    expect((question as ConfirmCard).action).toBe('workspace');
    expect(world.asked.launched).toEqual([]);
    const outcome = status(await bars.yes());
    expect(outcome.title).toBe('Opened the Writing workspace');
    expect(world.asked.launched).toEqual(['Word']);
    expect(world.asked.urls).toEqual(['https://docs.example.com/plan']);
    expect(world.placer.placed.map((move) => move.id)).toEqual(['1']);
  });

  it('start without giving the window its place when arranging windows is off, and say so', async () => {
    const world = composed({ workspaces: true });
    const bars = bar(world);
    await bars.service.submit('start my writing workspace', 'text');
    const outcome = status(await bars.yes());
    expect(outcome.tone).toBe('warning');
    expect(outcome.detail).toBe(
      'word: arranging windows is off, so its window was left where it is.',
    );
    expect(world.asked.launched).toEqual(['Word']);
    expect(world.placer.placed).toEqual([]);
  });

  it('are stopped by read-only mode before the command begins, except the words that only look at the list or delete from it', async () => {
    const world = composed({ workspaces: true, windows: true }, true);
    const bars = bar(world);
    expect(titleOf(await bars.service.submit('start my writing workspace', 'text'))).toBe(
      'Read-only mode is on',
    );
    expect(titleOf(await bars.service.submit('save my windows as other', 'text'))).toBe(
      'Read-only mode is on',
    );
    expect(bars.questions()).toBe(0);
    expect(world.asked).toMatchObject({ visible: 0, apps: 0, launched: [] });
    expect(titleOf(await bars.service.submit('list my workspaces', 'text'))).toBe(
      'Your workspaces',
    );
    const deletion = await bars.service.submit('delete the writing workspace', 'text');
    expect((deletion.cards[0] as ConfirmCard).action).toBe('workspace-delete');
  });

  it('are ended while a program is being started when the switch is turned off, by what the app tells the tools: the guard of read-only mode knows nothing of that switch', async () => {
    const world = composed({ workspaces: true });
    let ended: boolean | undefined;
    const bars = bar(world, {
      launch: (_app, signal) => {
        world.set({ ...world.settings(), tools: { ...world.settings().tools, workspaces: false } });
        ended = signal?.aborted;
        return Promise.resolve();
      },
    });
    await bars.service.submit('start my writing workspace', 'text');
    const outcome = status(await bars.yes());
    expect(ended).toBe(true);
    expect(outcome.detail).toContain('Workspaces were turned off while this was done');
    expect(world.asked.urls).toEqual([]);
  });

  it('are ended when read-only mode is turned on while a program is being started: no page is opened, and the mode is what is said', async () => {
    const world = composed({ workspaces: true, windows: true });
    const bars = bar(world, {
      launch: () => {
        world.set({
          ...world.settings(),
          guardian: { ...world.settings().guardian, readOnly: true },
        });
        return Promise.resolve();
      },
    });
    await bars.service.submit('start my writing workspace', 'text');
    const outcome = status(await bars.yes());
    expect(world.asked.urls).toEqual([]);
    expect(world.placer.placed).toEqual([]);
    expect(outcome.detail).toContain('Read-only mode was turned on while this was done');
    expect(outcome.detail).not.toContain('could not be opened');
  });

  it('are not started by a yes to a question that was asked before the switch was turned off', async () => {
    const world = composed({ workspaces: true });
    const bars = bar(world);
    await bars.service.submit('start my writing workspace', 'text');
    const waiting = bars.question();
    world.set({ ...world.settings(), tools: { ...world.settings().tools, workspaces: false } });
    expect(status(await bars.yes(waiting)).title).toBe('Workspaces are off');
    expect(world.asked.launched).toEqual([]);
  });

  it('are not made of the programs that are open while a private session is on, and a session that ends puts an old question out of date', async () => {
    const world = composed({ workspaces: true, windows: true });
    const bars = bar(world);
    world.flags.private = true;
    world.tools.refresh();
    expect(titleOf(await bars.service.submit('save my windows as other', 'text'))).toBe(
      'A private session is on',
    );
    expect(world.store.writes).toBe(0);
    world.flags.private = false;
    world.tools.refresh();
    await bars.service.submit('start my writing workspace', 'text');
    const waiting = bars.question();
    world.flags.private = true;
    world.tools.refresh();
    world.flags.private = false;
    world.tools.endPrivateSession();
    expect(status(await bars.yes(waiting)).title).toBe('That changed after you were asked');
    expect(world.asked.launched).toEqual([]);
  });
});

describe('the channels of the settings window for the workspaces', () => {
  it('are the three of the contract, for the settings window alone', () => {
    expect(Object.keys(WORKSPACES_INVOKE).sort()).toEqual([
      'workspaces:delete',
      'workspaces:list',
      'workspaces:save',
    ]);
    for (const channel of Object.keys(WORKSPACES_INVOKE) as (keyof typeof WORKSPACES_INVOKE)[]) {
      expect(INVOKE_CHANNELS[channel]).toEqual(['settings']);
    }
  });

  it('list what is kept, whatever the switch says, and say when the file cannot be read', async () => {
    const world = composed();
    const listing = (await world.ask('settings', 'workspaces:list')) as WorkspacesListing;
    expect(listing).toEqual({ ready: true, workspaces: [writing], onDisk: true });
    world.store.locked = true;
    expect(await world.ask('settings', 'workspaces:list')).toEqual({
      ready: false,
      workspaces: [],
      onDisk: false,
    });
  });

  it('keep a workspace, new or changed, as it is checked, and say what is wrong with one that is not', async () => {
    const world = composed();
    const made = (await world.ask('settings', 'workspaces:save', {
      name: ' Reading ',
      items: [
        { kind: 'app', app: 'kindle', slot: 'right' },
        { kind: 'url', url: 'https://example.com/a' },
      ],
    })) as WorkspaceSaveResult;
    expect(made).toMatchObject({
      ok: true,
      replaced: false,
      onDisk: true,
      workspace: { name: 'Reading' },
    });
    const changed = (await world.ask('settings', 'workspaces:save', {
      id: idOf(1),
      name: 'Writing',
      items: [{ kind: 'app', app: 'notepad' }],
    })) as WorkspaceSaveResult;
    expect(changed).toMatchObject({ ok: true, replaced: true, workspace: { id: idOf(1) } });
    for (const items of [
      [{ kind: 'app', app: 'C:\\Windows\\evil.exe' }],
      [{ kind: 'url', url: 'http://example.com' }],
      [{ kind: 'file', path: '\\\\server\\share\\a.txt' }],
      [{ kind: 'app', app: 'word', extra: true }],
      [],
    ]) {
      const refused = (await world.ask('settings', 'workspaces:save', {
        name: 'Bad',
        items,
      })) as WorkspaceSaveResult;
      expect(refused, JSON.stringify(items)).toMatchObject({ ok: false, reason: 'invalid' });
    }
    expect(world.store.read().workspaces.map((one) => one.name)).toEqual(['Writing', 'Reading']);
  });

  it('refuse a name that the words of the bar cannot start, and say which names are allowed, whatever the page did', async () => {
    const world = composed();
    for (const name of ['Work (client)', 'Work: Acme', 'Work/Study', 'New']) {
      const refused = (await world.ask('settings', 'workspaces:save', {
        name,
        items: [{ kind: 'app', app: 'word' }],
      })) as WorkspaceSaveResult;
      expect(refused, name).toEqual({ ok: false, reason: 'invalid', message: SAYABLE_NAME_RULE });
    }
    expect(world.store.read().workspaces.map((one) => one.name)).toEqual(['Writing']);
  });

  it('refuse a name that is kept, a workspace that is not there and a call that is not what a call may be', async () => {
    const world = composed();
    expect(
      await world.ask('settings', 'workspaces:save', {
        name: 'WRITING',
        items: [{ kind: 'app', app: 'x' }],
      }),
    ).toMatchObject({ ok: false, reason: 'exists' });
    expect(
      await world.ask('settings', 'workspaces:save', {
        id: idOf(99),
        name: 'Nope',
        items: [{ kind: 'app', app: 'x' }],
      }),
    ).toMatchObject({ ok: false, reason: 'unknown' });
    await expect(
      world.ask('settings', 'workspaces:save', { name: 'A', items: [], colour: 'red' }),
    ).rejects.toThrow();
    await expect(
      world.ask('settings', 'workspaces:save', { name: 'x'.repeat(201), items: [] }),
    ).rejects.toThrow();
    await expect(
      world.ask('settings', 'workspaces:delete', { id: 'x'.repeat(65) }),
    ).rejects.toThrow();
    await expect(
      world.ask('settings', 'workspaces:delete', { id: idOf(1), all: true }),
    ).rejects.toThrow();
  });

  it('say whether the file has a workspace that was kept, and write what waits when the list is asked for', async () => {
    const world = composed();
    world.store.onDisk = false;
    const input = { name: 'Reading', items: [{ kind: 'app', app: 'kindle' }] };
    expect(await world.ask('settings', 'workspaces:save', input)).toMatchObject({
      ok: true,
      onDisk: false,
    });
    expect(await world.ask('settings', 'workspaces:list')).toMatchObject({
      ready: true,
      onDisk: false,
    });
    world.store.onDisk = true;
    expect(await world.ask('settings', 'workspaces:list')).toMatchObject({
      ready: true,
      onDisk: true,
    });
    // A call that is refused kept nothing, and says nothing of the disk.
    expect(
      await world.ask('settings', 'workspaces:save', { name: 'WRITING', items: input.items }),
    ).toEqual({ ok: false, reason: 'exists' });
  });

  it('delete a workspace at once, in any mode, and say whether the file has it', async () => {
    const world = composed({}, true);
    expect(
      (await world.ask('settings', 'workspaces:delete', { id: idOf(99) })) as WorkspaceDeleteResult,
    ).toEqual({ ok: false, reason: 'unknown' });
    world.store.onDisk = false;
    expect(
      (await world.ask('settings', 'workspaces:delete', { id: idOf(1) })) as WorkspaceDeleteResult,
    ).toEqual({
      ok: true,
      onDisk: false,
    });
    expect(world.store.read().workspaces).toEqual([]);
    world.store.locked = true;
    expect(await world.ask('settings', 'workspaces:delete', { id: idOf(1) })).toEqual({
      ok: false,
      reason: 'locked',
    });
  });

  it('are refused to every other window', async () => {
    const world = composed();
    for (const role of WINDOW_ROLES.filter((one) => one !== 'settings')) {
      for (const [channel, input] of [
        ['workspaces:list', undefined],
        ['workspaces:save', { name: 'x', items: [{ kind: 'app', app: 'x' }] }],
        ['workspaces:delete', { id: idOf(1) }],
      ] as const) {
        await expect(world.ask(role, channel, input), `${role} ${channel}`).rejects.toThrow(
          'Forbidden',
        );
      }
    }
    expect(world.store.read().workspaces).toEqual([writing]);
  });
});

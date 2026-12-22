/**
 * AG-17: Settings and the plug-ins. The store and its files are the real ones over a fake folder; the native window is a fake that records what it was shown and answers as the test says.
 */
import { describe, expect, it, vi } from 'vitest';
import { registerPluginHandlers } from '@main/hive/plugins/handlers';
import { createPluginStore, type PinsFile, type PluginFiles } from '@main/hive/plugins/store';
import { validateInvoke } from '@main/ipc/validate';
import type { ConfirmPage } from '@main/workflows/confirmation';
import type { Confirmed } from '@main/workflows/confirmer';
import type { PluginApproval, PluginList } from '@shared/hive/plugins/view';
import { canInvoke } from '@shared/ipc/channels';
import { WINDOW_ROLES } from '@shared/windows';
import { createFakeLogger } from '../../commands/helpers';

const manifest = (change: Record<string, unknown> = {}): string =>
  JSON.stringify({
    format: 1,
    id: 'weather',
    name: 'Weather',
    description: 'The weather of a town.',
    hosts: ['api.example.org'],
    tools: [
      {
        name: 'today',
        description: 'The weather today.',
        params: { town: { type: 'string', description: 'The town.', maxLength: 40 } },
        url: 'https://api.example.org/v1/today?q={town}',
      },
    ],
    ...change,
  });

type Channel = 'plugins:list' | 'plugins:approve' | 'plugins:revoke' | 'plugins:openFolder';

function setup(
  options: {
    text?: string;
    answer?: Confirmed | (() => Confirmed);
    saved?: boolean;
    opened?: boolean;
    enabled?: boolean;
  } = {},
) {
  const folder: Record<string, string> = { weather: options.text ?? manifest(), other: '{' };
  let pins: PinsFile = { version: 1, pins: {} };
  const files: PluginFiles = {
    folders: (most) => Promise.resolve(Object.keys(folder).slice(0, most)),
    manifest: (name) => Promise.resolve(folder[name] ?? null),
  };
  const store = createPluginStore({
    files,
    pins: { get: () => pins, set: (next) => (pins = next) },
    logger: createFakeLogger(),
  });
  let enabled = options.enabled ?? true;
  const shown: ConfirmPage[][] = [];
  const confirm = vi.fn((pages: readonly ConfirmPage[]) => {
    shown.push([...pages]);
    const answer = options.answer ?? 'yes';
    return Promise.resolve(typeof answer === 'function' ? answer() : answer);
  });
  const handlers = new Map<string, (input?: unknown) => Promise<unknown>>();
  const saved = vi.fn(() => Promise.resolve(options.saved ?? true));
  registerPluginHandlers({
    router: {
      handle: (channel, handler) => {
        handlers.set(channel, handler as unknown as (input?: unknown) => Promise<unknown>);
      },
    },
    store,
    folder: 'C:\\data\\plugins',
    enabled: () => enabled,
    confirm,
    saved,
    openFolder: () => Promise.resolve(options.opened ?? true),
    notSaved: 'Not saved.',
  });
  const invoke = <T>(channel: Channel, input?: unknown): Promise<T> => {
    const handler = handlers.get(channel);
    if (handler === undefined) return Promise.reject(new Error(`no ${channel}`));
    return handler(input) as Promise<T>;
  };
  return {
    folder,
    shown,
    confirm,
    saved,
    pins: () => pins.pins,
    switchOff: () => {
      enabled = false;
    },
    list: () => invoke<PluginList>('plugins:list'),
    approve: (id = 'weather') => invoke<PluginApproval>('plugins:approve', { id }),
    revoke: (id = 'weather') => invoke<undefined>('plugins:revoke', { id }),
    open: () => invoke<undefined>('plugins:openFolder'),
  };
}

describe('the plug-ins in Settings', () => {
  it('are for the settings window alone, which names a plug-in by its folder and nothing else', () => {
    const channels = [
      'plugins:list',
      'plugins:approve',
      'plugins:revoke',
      'plugins:openFolder',
    ] as const;
    for (const channel of channels) {
      for (const role of WINDOW_ROLES) {
        expect(canInvoke(role, channel), `${role} ${channel}`).toBe(role === 'settings');
      }
    }
    expect(validateInvoke('plugins:approve', { id: 'weather' }).ok).toBe(true);
    expect(validateInvoke('plugins:approve', { id: '..\\weather' }).ok).toBe(false);
    expect(validateInvoke('plugins:approve', { id: 'weather', digest: 'x' }).ok).toBe(false);
    expect(validateInvoke('plugins:revoke', { id: 'Weather' }).ok).toBe(false);
  });

  it('are listed with how each stands, and where they are put', async () => {
    const world = setup();

    await expect(world.list()).resolves.toEqual({
      folder: 'C:\\data\\plugins',
      plugins: [
        { id: 'other', status: 'invalid', problem: 'Its plugin.json is not valid JSON.' },
        {
          id: 'weather',
          status: 'new',
          name: 'Weather',
          description: 'The weather of a town.',
          hosts: ['api.example.org'],
          tools: ['today'],
        },
      ],
    });
  });

  it('are approved only after the whole of one was shown in the native window and the user pressed Approve there', async () => {
    const world = setup();

    await expect(world.approve()).resolves.toEqual({ state: 'approved' });

    const pages = world.shown[0] ?? [];
    expect(pages.at(-1)?.ok).toBe('Approve');
    const all = pages.map((page) => page.detail).join('\n');
    for (const said of [
      '| Weather (weather)',
      '| The weather of a town.',
      '| api.example.org',
      '| today',
      '| The weather today.',
      '| {town}: a text of up to 40 characters. The town.',
      '| https://api.example.org/v1/today?q={town}',
    ]) {
      expect(all, said).toContain(said);
    }
    expect(Object.keys(world.pins())).toEqual(['weather']);
    expect(world.saved).toHaveBeenCalled();
    // Approved already: nothing is asked again.
    await expect(world.approve()).resolves.toEqual({ state: 'approved' });
    expect(world.confirm).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['said no', 'no' as const, { state: 'cancelled' }],
    [
      'has another question open',
      'busy' as const,
      { state: 'refused', message: 'Another question of Beekeeper is open: answer it first.' },
    ],
  ])('are not approved when the user %s', async (_what, answer, result) => {
    const world = setup({ answer });

    await expect(world.approve()).resolves.toEqual(result);
    expect(world.pins()).toEqual({});
  });

  it('are not approved when the plugin.json was changed while it was shown', async () => {
    const world = setup({
      answer: () => {
        // Changed, and still a plug-in that could be approved: only the one that was shown may be.
        world.folder['weather'] = manifest({
          hosts: ['api.other.org'],
          tools: [
            { name: 'today', description: 'The weather today.', url: 'https://api.other.org/' },
          ],
        });
        return 'yes';
      },
    });

    await expect(world.approve()).resolves.toMatchObject({ state: 'refused' });
    expect(world.pins()).toEqual({});
    await expect(world.list()).resolves.toMatchObject({
      plugins: [{ id: 'other' }, { id: 'weather', status: 'new', hosts: ['api.other.org'] }],
    });
  });

  it('are not approved when plug-ins are switched off, before the question or while it is open', async () => {
    const off = setup({ enabled: false });
    await expect(off.approve()).resolves.toEqual({
      state: 'refused',
      message: 'Switch plug-ins on first.',
    });
    expect(off.confirm).not.toHaveBeenCalled();

    const meanwhile = setup({
      answer: () => {
        meanwhile.switchOff();
        return 'yes';
      },
    });
    await expect(meanwhile.approve()).resolves.toMatchObject({ state: 'refused' });
    expect(meanwhile.pins()).toEqual({});
  });

  it('are not asked about when what cannot be used was named, or when all of one cannot be shown', async () => {
    const world = setup();
    await expect(world.approve('other')).resolves.toEqual({
      state: 'refused',
      message: 'Its plugin.json is not valid JSON.',
    });
    await expect(world.approve('nothing')).resolves.toMatchObject({ state: 'refused' });

    const tools = Array.from({ length: 8 }, (_, at) => ({
      name: `tool${at}`,
      description: 'd '.repeat(99),
      params: Object.fromEntries(
        Array.from({ length: 6 }, (_, param) => [
          `p${param}`,
          { type: 'string', description: 'e '.repeat(59) },
        ]),
      ),
      url: `https://api.example.org/{p0}{p1}{p2}{p3}{p4}{p5}`,
    }));
    const long = setup({ text: manifest({ tools }) });
    await expect(long.approve()).resolves.toEqual({
      state: 'refused',
      message: 'This plug-in is too long to be shown whole, so it cannot be approved.',
    });
    expect(long.confirm).not.toHaveBeenCalled();
    expect(world.confirm).not.toHaveBeenCalled();
  });

  it('lose their approval at once, and say so when it could not be written to the disk', async () => {
    const world = setup();
    await world.approve();

    await world.revoke();
    expect(world.pins()).toEqual({});

    const locked = setup({ saved: false });
    await expect(locked.approve()).rejects.toThrow('Not saved.');
    await expect(locked.revoke()).rejects.toThrow('Not saved.');
    expect(locked.pins()).toEqual({});
  });

  it('say when their folder could not be opened', async () => {
    await expect(setup().open()).resolves.toBeUndefined();
    await expect(setup({ opened: false }).open()).rejects.toThrow('could not be opened');
  });
});

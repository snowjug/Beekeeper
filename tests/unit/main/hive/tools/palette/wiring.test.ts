/**
 * The palette as the app puts it together: its channels, the file search and its switches, and what forgets the files that it listed (the bar going away, a change of the
 * settings, the end of a private session).
 */
import { describe, expect, it, vi } from 'vitest';
import type { PaletteAnswer, PaletteItem, PaletteOpenResult } from '@shared/hive/tools/palette';
import { SettingsSchema, type Settings } from '@shared/settings';
import { createHiveTools } from '@main/hive/tools/compose';
import type { IpcRouter } from '@main/ipc/router';
import { fakeSearchPort, TAX_RETURN } from '../support/fakeSearchPort';

function setup(withPalette = true) {
  const settings: Settings = SettingsSchema.parse({
    tools: { files: true, palette: true, paletteFiles: true },
  });
  const files = fakeSearchPort();
  const forget = vi.fn();
  const hive = createHiveTools({
    files: files.port,
    settings: () => settings,
    ...(withPalette
      ? {
          palette: {
            commands: () => [],
            routes: () => null,
            apps: { findApps: () => Promise.resolve([]) },
            newId: (() => {
              let id = 0;
              return () => `r${(id += 1)}`;
            })(),
            isPrivate: () => false,
            forget,
          },
        }
      : {}),
  });
  const handlers = new Map<string, (input: unknown) => unknown>();
  const router = {
    handle: (channel: string, handler: (input: unknown) => unknown) => {
      handlers.set(channel, handler);
    },
  } as unknown as Pick<IpcRouter, 'handle'>;
  hive.handle(router);
  const listed = async (): Promise<PaletteItem[]> => {
    const answer = handlers.get('palette:query')?.({ text: 'tax', part: 'slow' });
    return ((await answer) as PaletteAnswer).items;
  };
  const open = async (): Promise<PaletteOpenResult> =>
    (await handlers.get('palette:open')?.({ ref: 'r1' })) as PaletteOpenResult;
  return { hive, settings, files, handlers, listed, open, forget };
}

describe('the palette under the settings', () => {
  it('lists the files that the file search finds and opens them by their ref', async () => {
    const world = setup();
    expect((await world.listed()).map((item) => item.title)).toEqual([
      'tax return 2025.pdf',
      'Taxes',
    ]);
    await expect(world.open()).resolves.toEqual({ ok: true });
    expect(world.files.open).toHaveBeenCalledWith(
      TAX_RETURN.path,
      expect.any(AbortSignal),
      expect.any(Function),
    );
  });

  it('answers a stop with the number of opens that it ended', async () => {
    const world = setup();
    let release: () => void = () => undefined;
    world.files.open.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve(false))),
    );
    await world.listed();
    const opening = world.open();
    await vi.waitFor(() => expect(world.files.open).toHaveBeenCalled());
    // "forget that" asks this to tell a stop from a request of the memory.
    expect(world.hive.paletteOpening()).toBe(true);
    expect(world.hive.stopPalette()).toBe(1);
    release();
    await opening;
    expect(world.hive.stopPalette()).toBe(0);
    expect(world.hive.paletteOpening()).toBe(false);
  });

  it.each(['barHidden', 'refresh', 'endPrivateSession'] as const)(
    'forgets what it listed on %s',
    async (what) => {
      const world = setup();
      await world.listed();
      world.hive[what]();
      await expect(world.open()).resolves.toEqual({ ok: false, why: 'gone' });
      // The bar is told to forget its rows too, except when it went away by itself.
      expect(world.forget).toHaveBeenCalledTimes(what === 'barHidden' ? 0 : 1);
    },
  );

  it('has no channels without its ports', () => {
    expect([...setup(false).handlers.keys()]).not.toContain('palette:query');
  });
});

/**
 * AG-07: choosing the project folder. The dialog is a fake; the reader and its rules are the real ones over a fake disk, and the settings are a fake that records what is written.
 */
import { describe, expect, it, vi } from 'vitest';
import { registerDeveloperHandlers } from '@main/hive/developer/handlers';
import { createProjectReader } from '@main/hive/developer/project';
import { validateInvoke } from '@main/ipc/validate';
import type { ProjectFolderChoice } from '@shared/hive/developer/ipc';
import { canInvoke } from '@shared/ipc/channels';
import { WINDOW_ROLES } from '@shared/windows';
import { FakeDisk, fakeDrives } from './support/fakeDisk';

const PROFILE = 'C:\\Users\\Ana';
const ROOT = `${PROFILE}\\code\\shop`;

function setup(picks: Array<string | null | Promise<string | null>>, saved = true) {
  const disk = new FakeDisk();
  disk.file(`${ROOT}\\price.ts`, 'export const price = 1;\n');
  const handlers = new Map<string, () => Promise<ProjectFolderChoice>>();
  const update = vi.fn();
  const flush = vi.fn(() => Promise.resolve(saved));
  const pickFolder = vi.fn(() => Promise.resolve(picks.shift() ?? null));
  registerDeveloperHandlers({
    router: {
      handle: (channel, handler) => {
        handlers.set(channel, handler as unknown as () => Promise<ProjectFolderChoice>);
      },
    },
    reader: createProjectReader({
      disk,
      drives: fakeDrives(),
      protectedRoots: () => [`${PROFILE}\\AppData`],
      profile: () => PROFILE,
    }),
    settings: { update, flush },
    pickFolder,
    notSaved: 'Not saved.',
  });
  const choose = (): Promise<ProjectFolderChoice> => {
    const handler = handlers.get('developer:chooseFolder');
    if (handler === undefined) throw new Error('no handler');
    return handler();
  };
  return { choose, update, flush, pickFolder };
}

describe('choosing the project folder', () => {
  it('is for the settings window alone, with nothing that the page could send', () => {
    for (const role of WINDOW_ROLES) {
      expect(canInvoke(role, 'developer:chooseFolder'), role).toBe(role === 'settings');
    }
    expect(validateInvoke('developer:chooseFolder', undefined).ok).toBe(true);
    expect(validateInvoke('developer:chooseFolder', { folder: ROOT }).ok).toBe(false);
  });

  it('keeps the folder that was chosen, on the disk before the page is told', async () => {
    const { choose, update, flush } = setup([ROOT]);

    expect(await choose()).toEqual({ state: 'chosen' });
    expect(update).toHaveBeenCalledWith({ ai: { developerFolder: ROOT } });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it('changes nothing when the dialog is closed', async () => {
    const { choose, update } = setup([null]);

    expect(await choose()).toEqual({ state: 'cancelled' });
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    [PROFILE, /keeps agents out of/],
    ['C:\\', /choose a folder of your project/],
    [`${PROFILE}\\AppData\\Local`, /keeps agents out of/],
    [`${PROFILE}\\code\\gone`, /nothing of that name/],
  ])('says why %s cannot be it, and keeps the folder that was there', async (folder, why) => {
    const { choose, update } = setup([folder]);

    const result = await choose();

    expect(result).toMatchObject({ state: 'refused' });
    expect(result.state === 'refused' ? result.message : '').toMatch(why);
    expect(update).not.toHaveBeenCalled();
  });

  it('says that the choice was not written to the disk', async () => {
    const { choose } = setup([ROOT], false);

    await expect(choose()).rejects.toThrow('Not saved.');
  });

  it('opens one dialog at a time, and a new one once it is closed', async () => {
    let close: (folder: string | null) => void = () => undefined;
    const first = new Promise<string | null>((resolve) => {
      close = resolve;
    });
    const { choose, pickFolder } = setup([first, ROOT]);

    const waiting = choose();
    expect(await choose()).toEqual({ state: 'cancelled' });
    expect(pickFolder).toHaveBeenCalledTimes(1);
    close(null);
    expect(await waiting).toEqual({ state: 'cancelled' });
    expect(await choose()).toEqual({ state: 'chosen' });
    expect(pickFolder).toHaveBeenCalledTimes(2);
  });
});

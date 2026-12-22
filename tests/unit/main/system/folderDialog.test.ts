import type { BrowserWindow } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const showOpenDialog = vi.fn();
vi.mock('electron', () => ({ dialog: { showOpenDialog } }));

const { createFolderPicker } = await import('@main/system/folderDialog');

beforeEach(() => {
  showOpenDialog.mockReset();
  showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['C:\\code\\shop'] });
});

describe('the folder dialog for the project of agents', () => {
  it('asks for one folder, over the settings window, and gives what was chosen', async () => {
    const parent = { isDestroyed: () => false } as unknown as BrowserWindow;

    expect(await createFolderPicker(() => parent)()).toBe('C:\\code\\shop');

    expect(showOpenDialog).toHaveBeenCalledWith(parent, expect.anything());
    const [, options] = showOpenDialog.mock.calls[0] as [unknown, { properties: string[] }];
    expect(options.properties).toEqual(['openDirectory', 'dontAddToRecent']);
  });

  it('gives nothing when it is closed, and has no window to sit on when the settings are gone', async () => {
    showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
    const destroyed = { isDestroyed: () => true } as unknown as BrowserWindow;

    expect(await createFolderPicker(() => destroyed)()).toBeNull();
    expect(await createFolderPicker(() => undefined)()).toBeNull();

    for (const call of showOpenDialog.mock.calls) expect(call).toHaveLength(1);
  });
});

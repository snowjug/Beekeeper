import { beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  readText: vi.fn<() => Promise<string>>(),
  writeText: vi.fn<(text: string) => Promise<void>>(),
}));

vi.mock('electron', () => ({
  clipboard: { readText: electron.readText, writeText: electron.writeText },
}));

const { createElectronClipboardText } = await import('@main/system/clipboardText.electron');

describe('the clipboard of Electron as the smart clipboard history uses it', () => {
  beforeEach(() => {
    electron.readText.mockReset();
    electron.writeText.mockReset();
  });

  it('reads the text that is on the clipboard, asynchronously', async () => {
    electron.readText.mockResolvedValue('copied text');
    await expect(createElectronClipboardText().read()).resolves.toBe('copied text');
  });

  it('writes a text, asynchronously, and says when the clipboard would not take it', async () => {
    electron.writeText.mockResolvedValue(undefined);
    await createElectronClipboardText().write('put back');
    expect(electron.writeText).toHaveBeenCalledWith('put back');
    electron.writeText.mockRejectedValue(new Error('The clipboard is open in another program.'));
    await expect(createElectronClipboardText().write('again')).rejects.toThrow('another program');
  });

  it('lets a read that fails reject, for the history to try again', async () => {
    electron.readText.mockRejectedValue(new Error('The clipboard is open in another program.'));
    await expect(createElectronClipboardText().read()).rejects.toThrow('another program');
  });
});

import { describe, expect, it, vi } from 'vitest';
import { createFakeLogger, loggedText } from './commands/helpers';

vi.mock('electron', () => ({
  Tray: class {},
  Menu: { buildFromTemplate: (): object => ({}) },
  nativeImage: { createFromPath: (): { isEmpty: () => boolean } => ({ isEmpty: () => true }) },
}));

const { TrayController } = await import('@main/tray');

describe('what the tray writes to the log', () => {
  it('writes the name of an icon that is missing, and not the folder of the installation, which holds the name of the person', () => {
    const logger = createFakeLogger();
    const tray = new TrayController({
      assetsDir: 'C:\\Users\\Priya\\AppData\\Local\\Programs\\Beekeeper\\resources\\assets',
      actions: {
        toggleAssistant: vi.fn(),
        openCircle: vi.fn(),
        captureScreen: vi.fn(),
        startDictation: vi.fn(),
        openNotes: vi.fn(),
        openTimers: vi.fn(),
        openSettings: vi.fn(),
        setStartWithWindows: vi.fn(),
        checkForUpdates: vi.fn(),
        quit: vi.fn(),
      },
      startWithWindows: () => false,
      assistantHotkey: () => 'Ctrl+Shift+Space',
      version: '1.0.0',
      logger,
    });

    expect(tray.snapshot().iconMissing).toBe(true);

    expect(logger.warn).toHaveBeenCalledWith('Tray icon missing: tray-idle-dark.ico');
    expect(loggedText(logger)).not.toMatch(/Priya|Programs|AppData/);
  });
});

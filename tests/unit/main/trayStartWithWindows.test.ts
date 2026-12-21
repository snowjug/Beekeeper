import { describe, expect, it, vi } from 'vitest';
import { StoreLockedError } from '@shared/storeLocked';
import { createFakeLogger } from './commands/helpers';

interface MenuItem {
  label?: string;
  type?: string;
  checked?: boolean;
  click?: (item: { checked: boolean }) => void;
}

const built: MenuItem[][] = [];

vi.mock('electron', () => ({
  Tray: class {
    on(): void {}
    setImage(): void {}
    setToolTip(): void {}
    setContextMenu(): void {}
    isDestroyed(): boolean {
      return false;
    }
  },
  Menu: {
    buildFromTemplate: (template: MenuItem[]): object => {
      built.push(template);
      return {};
    },
  },
  nativeImage: { createFromPath: (): { isEmpty: () => boolean } => ({ isEmpty: () => false }) },
}));

const { TrayController } = await import('@main/tray');

/** A tray with its menu made, and the box of "Start with Windows" in the last menu that was made. */
function makeTray(setStartWithWindows: (enabled: boolean) => void, kept: () => boolean) {
  built.length = 0;
  const logger = createFakeLogger();
  const tray = new TrayController({
    assetsDir: 'C:\\assets',
    actions: {
      toggleAssistant: vi.fn(),
      openCircle: vi.fn(),
      captureScreen: vi.fn(),
      startDictation: vi.fn(),
      openNotes: vi.fn(),
      openTimers: vi.fn(),
      openSettings: vi.fn(),
      setStartWithWindows,
      checkForUpdates: vi.fn(),
      quit: vi.fn(),
    },
    startWithWindows: kept,
    assistantHotkey: () => 'Ctrl+Shift+Space',
    version: '1.0.0',
    logger,
  });
  tray.create();
  const box = (): MenuItem => {
    const item = built.at(-1)?.find((entry) => entry.label === 'Start with Windows');
    if (item === undefined) throw new Error('The menu has no "Start with Windows".');
    return item;
  };
  return { logger, box };
}

describe('the choice "Start with Windows" in the menu of the tray', () => {
  it('is passed on when it is made', () => {
    const setStartWithWindows = vi.fn();
    const { box, logger } = makeTray(setStartWithWindows, () => false);

    box().click?.({ checked: true });

    expect(setStartWithWindows).toHaveBeenCalledWith(true);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(built).toHaveLength(1);
  });

  it('that cannot be kept (the settings file is in use) fails nothing, is written down, and leaves the menu as what is kept', () => {
    const { box, logger } = makeTray(
      () => {
        throw new StoreLockedError();
      },
      () => true,
    );
    const ticked = box();
    expect(ticked.checked).toBe(true);

    expect(() => ticked.click?.({ checked: false })).not.toThrow();

    expect(built).toHaveLength(2);
    expect(box()).not.toBe(ticked);
    expect(box().checked).toBe(true);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('The setting could not be saved', expect.anything());
  });
});

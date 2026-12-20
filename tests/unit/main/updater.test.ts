import { describe, expect, it, vi } from 'vitest';
import { createFakeLogger, loggedText } from './commands/helpers';

type Listener = (...args: unknown[]) => void;

const updater = vi.hoisted(() => ({
  listeners: new Map<string, Listener>(),
  checkFailure: null as Error | null,
}));

vi.mock('electron-updater', () => ({
  autoUpdater: {
    on: (event: string, run: Listener) => {
      updater.listeners.set(event, run);
    },
    checkForUpdates: (): Promise<{ isUpdateAvailable: boolean }> =>
      updater.checkFailure
        ? Promise.reject(updater.checkFailure)
        : Promise.resolve({ isUpdateAvailable: false }),
    quitAndInstall: (): void => undefined,
  },
}));

const { UpdateController } = await import('@main/updater');

// What a failure says of an update can hold the address of the server and the folder it was meant for.
const WORDS = 'Cannot reach https://updates.example.com/Priya/quietly/tango';

function setup() {
  updater.listeners.clear();
  updater.checkFailure = null;
  const logger = createFakeLogger();
  const states: unknown[] = [];
  const controller = new UpdateController({
    enabled: true,
    disabledReason: 'off',
    autoUpdate: () => true,
    logger,
    onState: (state) => states.push(state),
  });
  return { controller, logger, states };
}

describe('what the updater writes to the log', () => {
  it('writes what kind of failure a check had, and not its words, and still tells the screen', async () => {
    const { controller, logger } = setup();
    updater.checkFailure = new RangeError(WORDS);
    const state = await controller.check();
    expect(state).toMatchObject({ status: 'error' });
    expect(logger.warn).toHaveBeenCalledWith(
      'Update check failed',
      expect.stringMatching(/^RangeError(?: \||$)/),
    );
    expect(loggedText(logger)).not.toMatch(/Priya|quietly|tango/);
  });

  it('writes what kind of failure a download had, and not its words, and still tells the screen', async () => {
    const { controller, logger } = setup();
    await controller.check();
    updater.listeners.get('error')?.(new TypeError(WORDS));
    expect(controller.getState()).toMatchObject({ status: 'error' });
    expect(logger.warn).toHaveBeenCalledWith(
      'Updater error',
      expect.stringMatching(/^TypeError(?: \||$)/),
    );
    expect(loggedText(logger)).not.toMatch(/Priya|quietly|tango/);
  });
});

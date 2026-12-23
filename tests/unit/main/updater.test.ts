import { describe, expect, it, vi } from 'vitest';
import { createFakeLogger, loggedText } from './commands/helpers';

type Listener = (...args: unknown[]) => void;

const updater = vi.hoisted(() => ({
  listeners: new Map<string, Listener>(),
  checkFailure: null as Error | null,
  available: false,
}));

vi.mock('electron-updater', () => ({
  autoUpdater: {
    on: (event: string, run: Listener) => {
      updater.listeners.set(event, run);
    },
    checkForUpdates: (): Promise<{ isUpdateAvailable: boolean }> =>
      updater.checkFailure
        ? Promise.reject(updater.checkFailure)
        : Promise.resolve({ isUpdateAvailable: updater.available }),
    quitAndInstall: (): void => undefined,
  },
}));

const { UpdateController } = await import('@main/updater');

// What a failure says of an update can hold the address of the server and the folder it was meant for.
const WORDS = 'Cannot reach https://updates.example.com/Priya/quietly/tango';

function setup() {
  updater.listeners.clear();
  updater.checkFailure = null;
  updater.available = false;
  const logger = createFakeLogger();
  const states: unknown[] = [];
  const reports: Array<{ status: string; requested: boolean }> = [];
  const controller = new UpdateController({
    enabled: true,
    disabledReason: 'off',
    autoUpdate: () => true,
    logger,
    onState: (state, report) => {
      states.push(state);
      reports.push({ status: state.status, requested: report.requested });
    },
  });
  return { controller, logger, states, reports };
}

/** What electron-updater says once a check found an update: it is told of, and then downloaded. */
function downloaded(version = '2.0.0'): void {
  updater.listeners.get('update-available')?.({ version });
  updater.listeners.get('update-downloaded')?.({ version });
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

describe('whether the person asked for the check that a state comes of', () => {
  it('is told of every state of a check that the person asked for, up to the update that is ready', async () => {
    const { controller, reports } = setup();
    updater.available = true;
    await controller.check(true);
    downloaded();
    expect(reports).toEqual([
      { status: 'checking', requested: true },
      { status: 'available', requested: true },
      { status: 'ready', requested: true },
    ]);
  });

  it('says that the schedule made the check when it did, and that the person did not ask for it', async () => {
    const { controller, reports } = setup();
    updater.available = true;
    await controller.check(false);
    downloaded();
    expect(reports).toEqual([
      { status: 'checking', requested: false },
      { status: 'available', requested: false },
      { status: 'ready', requested: false },
    ]);
  });

  it('takes the button for a request to be told of the check that is already under way', async () => {
    const { controller, reports } = setup();
    updater.available = true;
    await controller.check(false);
    await controller.check(true);
    downloaded();
    expect(reports.at(-1)).toEqual({ status: 'ready', requested: true });
  });

  it('ends the request with the update that is ready: the next check of the schedule is not the answer to the button', async () => {
    const { controller, reports } = setup();
    updater.available = true;
    await controller.check(true);
    downloaded();
    expect(reports.at(-1)).toEqual({ status: 'ready', requested: true });
    await controller.check(false);
    downloaded('3.0.0');
    expect(reports.slice(-3)).toEqual([
      { status: 'checking', requested: false },
      { status: 'available', requested: false },
      { status: 'ready', requested: false },
    ]);
  });

  it.each([
    [
      'nothing new',
      () => {
        updater.available = false;
      },
    ],
    [
      'a failure',
      () => {
        updater.checkFailure = new Error('offline');
      },
    ],
  ])(
    'ends the request with the answer ("%s"): a download of the schedule after it is not an answer to the button',
    async (_answer, arrange) => {
      const { controller, reports } = setup();
      arrange();
      await controller.check(true);
      expect(reports.at(-1)).toMatchObject({ requested: true });
      updater.checkFailure = null;
      updater.available = true;
      await controller.check(false);
      downloaded();
      expect(reports.slice(-3)).toEqual([
        { status: 'checking', requested: false },
        { status: 'available', requested: false },
        { status: 'ready', requested: false },
      ]);
    },
  );
});

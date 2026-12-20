import { describe, expect, it, vi } from 'vitest';
import { WindowManager } from '@main/windows/manager';
import type { AppPaths } from '@main/paths';
import { createFakeLogger, loggedText } from '../commands/helpers';

type Listener = (...args: unknown[]) => void;

const world = vi.hoisted(() => ({
  contents: [] as Array<{ listeners: Map<string, Listener> }>,
  loadFailure: null as Error | null,
}));

vi.mock('electron', () => {
  class FakeContents {
    readonly id = 11;
    readonly listeners = new Map<string, Listener>();
    constructor() {
      world.contents.push(this);
    }
    on(event: string, run: Listener): void {
      this.listeners.set(event, run);
    }
    send(): void {}
  }
  class BrowserWindow {
    readonly webContents = new FakeContents();
    on(): void {}
    loadURL(): Promise<void> {
      return world.loadFailure ? Promise.reject(world.loadFailure) : Promise.resolve();
    }
    isDestroyed(): boolean {
      return false;
    }
    destroy(): void {}
  }
  return { BrowserWindow, nativeTheme: { shouldUseDarkColors: false } };
});

// A path with the name of the person, a name that was made up: what a failure says can hold them.
const WORDS = 'Cannot load C:\\Users\\Priya\\quietly\\tango.html';

function setup() {
  world.contents.length = 0;
  world.loadFailure = null;
  const logger = createFakeLogger();
  const manager = new WindowManager({
    paths: { preloadDir: 'C:\\app\\preload' } as AppPaths,
    logger,
    dev: false,
    devOrigin: null,
  });
  return { manager, logger };
}

describe('what the window manager writes to the log', () => {
  it('writes which window could not load its page and what kind of failure it was, but not its words', async () => {
    const { manager, logger } = setup();
    world.loadFailure = new RangeError(WORDS);
    manager.ensure('worker');
    manager.createExtra('pin');
    await vi.waitFor(() => expect(logger.error).toHaveBeenCalledTimes(2));

    const KIND = /^RangeError(?: \||$)/;
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to load the worker window',
      expect.stringMatching(KIND),
    );
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to load an extra pin window',
      expect.stringMatching(KIND),
    );
    expect(loggedText(logger)).not.toMatch(/Priya|quietly|tango/);
  });

  it('writes that a settings view was refused and what kind of failure it was, but not its words', () => {
    const { manager, logger } = setup();
    manager.ensure('assistant');
    // Reading what is sent fails with words that hold a path.
    const unreadable = {
      get secrets(): never {
        throw new RangeError(WORDS);
      },
    };

    manager.send('assistant', 'settings:changed', unreadable as never);

    expect(logger.error).toHaveBeenCalledWith(
      'Refused to send settings:changed to the assistant window',
      expect.stringMatching(/^RangeError(?: \||$)/),
    );
    expect(loggedText(logger)).not.toMatch(/Priya|quietly|tango/);
  });

  it('writes why the process of a page is gone only as one of the reasons that Electron gives', () => {
    const { manager, logger } = setup();
    manager.ensure('worker');
    const gone = world.contents[0]?.listeners.get('render-process-gone');

    gone?.({}, { reason: 'oom' });
    gone?.({}, { reason: 'Priya quietly tango' });

    expect(logger.error).toHaveBeenNthCalledWith(1, 'Renderer for worker gone', 'oom');
    expect(logger.error).toHaveBeenNthCalledWith(2, 'Renderer for worker gone', 'other');
    expect(loggedText(logger)).not.toMatch(/Priya|quietly|tango/);
  });
});

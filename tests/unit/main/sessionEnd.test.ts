import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JsonStore } from '@main/services/jsonStore';
import { flushWhenTheSessionEnds, type SessionWindow } from '@main/system/sessionEnd';
import { createFakeLogger, loggedText } from './commands/helpers';

// c-win 081847 F1 [P1]: Windows ends the session (shutdown, restart, log off) without Electron's `before-quit`, and what the stores still held back (a debounced write, one that waits to be tried again) was lost.
// Each window is told that the session ends, and the stores are written out then.

class FakeWindow implements SessionWindow {
  private readonly listeners = new Map<string, Array<() => void>>();

  on(event: 'session-end', listener: () => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  /** Windows says that the session ends. */
  endSession(): void {
    for (const listener of this.listeners.get('session-end') ?? []) listener();
  }

  has(event: string): boolean {
    return (this.listeners.get(event) ?? []).length > 0;
  }
}

function setup(existing: FakeWindow[] = []) {
  const created: Array<(window: SessionWindow) => void> = [];
  const flush = vi.fn();
  const logger = createFakeLogger();
  flushWhenTheSessionEnds({
    windows: () => existing,
    onWindowCreated: (listener) => created.push(listener),
    flush,
    logger,
  });
  /** A window that is made after the program started. */
  const make = (): FakeWindow => {
    const window = new FakeWindow();
    for (const listener of created) listener(window);
    return window;
  };
  return { flush, logger, make, created };
}

describe('flushWhenTheSessionEnds', () => {
  it('writes the stores out when a window that is there already is told that the session ends, and not before', () => {
    const window = new FakeWindow();
    const { flush } = setup([window]);
    expect(flush).not.toHaveBeenCalled();
    window.endSession();
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it('does the same for a window that is made later (the windows of the bar and of Settings are made when they are first shown)', () => {
    const { flush, make } = setup();
    const later = make();
    expect(flush).not.toHaveBeenCalled();
    later.endSession();
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it('writes out at every window that is told, for the stores write only what is still held back: more than once does no harm', () => {
    const first = new FakeWindow();
    const { flush, make } = setup([first]);
    const second = make();
    first.endSession();
    second.endSession();
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it('listens for nothing else of a window: a window that is closed, hidden or moved writes nothing', () => {
    const window = new FakeWindow();
    const { flush } = setup([window]);
    expect(window.has('session-end')).toBe(true);
    expect(window.has('close')).toBe(false);
    expect(flush).not.toHaveBeenCalled();
  });

  it('says that the stores could not be written out, in words of its own and with no word of the failure, and does not throw into the event', () => {
    const window = new FakeWindow();
    const { flush, logger } = setup([window]);
    flush.mockImplementation(() => {
      throw new Error('disk full: C:\\Users\\Priya\\notes.json');
    });
    expect(() => window.endSession()).not.toThrow();
    expect(loggedText(logger)).toContain('could not be written out when the session ended');
    expect(loggedText(logger)).not.toContain('Priya');
  });

  describe('with the stores that the program has', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'beekeeper-session-'));
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('has on the disk what was changed a moment before, and had not been written: a change that the store holds back for its debounce is not lost', () => {
      const filePath = join(dir, 'notes.json');
      const store = new JsonStore<{ items: string[] }>({
        filePath,
        defaults: () => ({ items: [] }),
        debounceMs: 60_000,
      });
      store.update((doc) => {
        doc.items.push('buy milk');
      });
      const window = new FakeWindow();
      flushWhenTheSessionEnds({
        windows: () => [window],
        onWindowCreated: () => undefined,
        flush: () => store.flushSync(),
        logger: createFakeLogger(),
      });

      window.endSession();

      expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ items: ['buy milk'] });
    });
  });
});

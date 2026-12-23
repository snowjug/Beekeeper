/**
 * GU-02: the glow around the screen while the assistant listens, put aside for a picture of the screen and put back while it still listens.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Display } from 'electron';
import type { WindowManager } from '@main/windows/manager';

vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: false } }));

const { EdgeGlowController } = await import('@main/windows/edgeGlow');

const display = { id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 } } as Display;

function setup() {
  let visible = false;
  let at: unknown = null;
  const placed = vi.fn((bounds: unknown) => (at = bounds));
  const win = {
    setBounds: placed,
    setIgnoreMouseEvents: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    showInactive: () => (visible = true),
    hide: () => (visible = false),
    isVisible: () => visible,
    isFocusable: () => false,
  };
  const windows = { ensure: () => win, get: () => win, send: vi.fn() };
  const glow = new EdgeGlowController(windows as unknown as WindowManager);
  return { glow, visible: () => visible, bounds: () => at, placed };
}

describe('the glow put aside for a picture of the screen', () => {
  it('is gone for the picture, and back after it while the assistant still listens', () => {
    const { glow, visible } = setup();
    glow.show(display);

    expect(glow.suspend()).toBe(true);
    expect(visible()).toBe(false);
    glow.resume();

    expect(visible()).toBe(true);
    expect(glow.isActive()).toBe(true);
  });

  it('stays gone when the assistant stopped listening while it was put aside, or when it was off', () => {
    const { glow, visible } = setup();
    glow.show(display);
    glow.suspend();
    glow.hide();
    glow.resume();
    expect(visible()).toBe(false);

    expect(glow.suspend()).toBe(false);
    glow.resume();
    expect(visible()).toBe(false);
  });

  it('stays off until the last of two pictures that are taken at once is done', () => {
    const { glow, visible } = setup();
    glow.show(display);
    glow.suspend();
    glow.suspend();
    glow.resume();
    expect(visible()).toBe(false);

    glow.resume();
    expect(visible()).toBe(true);
  });

  it('follows the bar to another screen, also after a picture, only while it is on and not where it already is', () => {
    const { glow, visible, bounds, placed } = setup();
    const other = { id: 2, bounds: { x: 800, y: 0, width: 800, height: 600 } } as Display;
    glow.follow(other);
    expect(visible()).toBe(false);

    glow.show(display);
    placed.mockClear();
    glow.follow(display);
    expect(placed).not.toHaveBeenCalled();
    glow.follow(other);
    expect(bounds()).toEqual(other.bounds);

    glow.suspend();
    glow.follow(display);
    expect(visible()).toBe(false);
    glow.resume();
    expect(bounds()).toEqual(display.bounds);
  });

  it('does not come back after it was taken away for good, as when the microphone is switched off', () => {
    const { glow, visible } = setup();
    glow.show(display);
    glow.suspend();
    glow.hideImmediately();
    glow.resume();

    expect(visible()).toBe(false);
  });
});

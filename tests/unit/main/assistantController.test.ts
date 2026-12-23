import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '@shared/logger';
import { FakeBarWindow } from '../support/fakeBarWindow';

const display = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1280, height: 720 },
  workArea: { x: 0, y: 0, width: 1280, height: 680 },
  scaleFactor: 1.5,
};

const getDisplayMatching = vi.fn(() => display);

vi.mock('electron', () => ({
  screen: {
    getAllDisplays: () => [display],
    getCursorScreenPoint: () => ({ x: 10, y: 10 }),
    getPrimaryDisplay: () => display,
    getDisplayMatching,
  },
}));

const { AssistantController } = await import('@main/windows/assistantController');

const warn = vi.fn();
const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() };

function setup(options: { hideOnBlur?: boolean; beforeShow?: () => void } = {}) {
  const win = new FakeBarWindow();
  const send = vi.fn();
  const windows = { ensure: () => win, get: () => win, send };
  const controller = new AssistantController({
    windows: windows as never,
    logger,
    ...options,
  });
  const visibility: boolean[] = [];
  controller.onVisibility((visible) => visibility.push(visible));
  return { controller, win, send, visibility };
}

const sentChannels = (send: ReturnType<typeof vi.fn>): string[] =>
  send.mock.calls.map((call) => String(call[1]));

describe('AssistantController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the pre-created window on top and tells the renderer', () => {
    const { controller, win, send, visibility } = setup();
    controller.show({ listen: true, source: 'hotkey' });
    expect(win.show).toHaveBeenCalledOnce();
    expect(win.focus).toHaveBeenCalledOnce();
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, 'pop-up-menu');
    // Moving between monitors with different scaling needs two passes.
    expect(win.setBounds).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith('assistant', 'assistant:show', {
      listen: true,
      source: 'hotkey',
    });
    expect(controller.isVisible()).toBe(true);
    expect(visibility).toEqual([true]);
  });

  it('knows the screen that the bar is on while it is up, and says so when it is put there or moved', () => {
    const { controller, win } = setup();
    const placed = vi.fn();
    controller.onPlaced(placed);
    expect(controller.display()).toBeNull();
    controller.show({ listen: true, source: 'wake' });
    expect(controller.display()).toBe(display);
    expect(getDisplayMatching).toHaveBeenLastCalledWith(win.getBounds());
    expect(placed).toHaveBeenLastCalledWith(display);
    // Shown again (a timer rings), moved by the user, and put back after the screens changed: the glow follows each.
    placed.mockClear();
    controller.show({ listen: false, source: 'api' });
    win.emit('move');
    controller.reposition();
    expect(placed).toHaveBeenCalledTimes(3);
    controller.hide('api');
    placed.mockClear();
    win.emit('move');
    expect(controller.display()).toBeNull();
    expect(placed).not.toHaveBeenCalled();
  });

  it('hides in two steps: the renderer animates out, the window hides on acknowledgement', () => {
    const { controller, win, send, visibility } = setup();
    controller.show({ listen: false, source: 'api' });
    controller.hide('escape');
    expect(send).toHaveBeenLastCalledWith('assistant', 'assistant:hide', { reason: 'escape' });
    expect(win.hide).not.toHaveBeenCalled();
    controller.acknowledgeHidden();
    expect(win.hide).toHaveBeenCalledOnce();
    expect(visibility).toEqual([true, false]);
  });

  it('hides anyway when the renderer never acknowledges the exit animation', () => {
    const { controller, win } = setup();
    controller.show({ listen: false, source: 'api' });
    controller.hide('api');
    vi.advanceTimersByTime(800);
    expect(win.hide).toHaveBeenCalledOnce();
  });

  it('says once that the wake word opened the bar, for the request that follows it', () => {
    const { controller } = setup();
    controller.show({ listen: true, source: 'wake' });
    expect(controller.takeWake()).toBe(true);
    expect(controller.takeWake()).toBe(false);
    controller.hide('api');
    controller.show({ listen: true, source: 'hotkey' });
    expect(controller.takeWake()).toBe(false);
  });

  it('keeps the bar when it is shown again before the exit animation ends', () => {
    const { controller, win } = setup();
    controller.show({ listen: false, source: 'api' });
    controller.hide('hotkey');
    controller.show({ listen: true, source: 'hotkey' });
    controller.acknowledgeHidden();
    vi.advanceTimersByTime(1000);
    expect(win.hide).not.toHaveBeenCalled();
    expect(controller.isVisible()).toBe(true);
  });

  it('hides on blur, but not right after opening and not while pinned', () => {
    const { controller, win, send } = setup();
    controller.preload();
    controller.show({ listen: false, source: 'api' });
    win.emit('blur');
    expect(sentChannels(send)).not.toContain('assistant:hide');

    vi.advanceTimersByTime(400);
    controller.setPinned(true);
    win.emit('blur');
    expect(sentChannels(send)).not.toContain('assistant:hide');

    controller.setPinned(false);
    win.emit('blur');
    expect(send).toHaveBeenLastCalledWith('assistant', 'assistant:hide', { reason: 'blur' });
  });

  it('ignores blur when the option is off (automated tests)', () => {
    const { controller, win, send } = setup({ hideOnBlur: false });
    controller.preload();
    controller.show({ listen: false, source: 'api' });
    vi.advanceTimersByTime(1000);
    win.emit('blur');
    expect(sentChannels(send)).not.toContain('assistant:hide');
  });

  it('hideImmediately removes the bar at once, without waiting for an animation', () => {
    const { controller, win, visibility } = setup();
    expect(controller.hideImmediately()).toBe(false);
    controller.show({ listen: false, source: 'api' });
    expect(controller.hideImmediately()).toBe(true);
    expect(win.hide).toHaveBeenCalledOnce();
    expect(controller.isVisible()).toBe(false);
    expect(visibility).toEqual([true, false]);
  });

  describe('suspend / resume (screenshots)', () => {
    it('takes the bar off the screen and brings it back without ending the session', () => {
      const { controller, win, send, visibility } = setup();
      controller.show({ listen: false, source: 'api' });
      win.show.mockClear();

      expect(controller.suspend()).toBe(true);
      expect(win.visible).toBe(false);
      controller.resume();
      expect(win.visible).toBe(true);
      expect(win.show).toHaveBeenCalledOnce();
      expect(win.focus).toHaveBeenCalledTimes(2);
      // The renderer is never told to close, so its cards stay.
      expect(sentChannels(send)).toEqual(['assistant:show']);
      expect(controller.isVisible()).toBe(true);
      expect(visibility).toEqual([true]);
    });

    it('is not closed by the focus loss that hiding the window causes', () => {
      const { controller, win, send } = setup();
      controller.preload();
      controller.show({ listen: false, source: 'api' });
      vi.advanceTimersByTime(1000);
      controller.suspend();
      win.emit('blur');
      expect(sentChannels(send)).not.toContain('assistant:hide');
      controller.resume();
      win.emit('blur');
      expect(send).toHaveBeenLastCalledWith('assistant', 'assistant:hide', { reason: 'blur' });
    });

    it('does nothing when the bar is not showing', () => {
      const { controller, win } = setup();
      expect(controller.suspend()).toBe(false);
      controller.resume();
      expect(win.show).not.toHaveBeenCalled();
    });

    it('does not bring the bar back after it was closed meanwhile', () => {
      const { controller, win } = setup();
      controller.show({ listen: false, source: 'api' });
      controller.suspend();
      controller.hideImmediately();
      win.show.mockClear();
      controller.resume();
      expect(win.show).not.toHaveBeenCalled();
    });
  });

  describe('what is asked before the bar is shown', () => {
    it('is asked before the bar takes its place, once for each time that the bar comes up', () => {
      const order: string[] = [];
      const { controller, win } = setup({ beforeShow: () => order.push('asked') });
      win.show.mockImplementation(() => {
        order.push('shown');
        win.visible = true;
      });
      controller.show({ listen: true, source: 'hotkey' });
      // Shown again while it is up: the window in front is the bar itself, and nothing is asked.
      controller.show({ listen: true, source: 'wake' });
      controller.hide('api');
      vi.advanceTimersByTime(1000);
      controller.hideImmediately();
      controller.show({ listen: true, source: 'hotkey' });
      expect(order).toEqual(['asked', 'shown', 'shown', 'asked', 'shown']);
    });

    it('shows the bar all the same, and says so, when what is asked fails', () => {
      const { controller, win } = setup({
        beforeShow: () => {
          throw new Error('The window in front could not be told.');
        },
      });
      controller.show({ listen: false, source: 'api' });
      expect(win.show).toHaveBeenCalledTimes(1);
      expect(controller.isVisible()).toBe(true);
      expect(warn).toHaveBeenCalledWith(
        'Something that is asked before the bar is shown failed',
        expect.anything(),
      );
    });
  });

  describe('while it holds its blur for a window that it changes (maximizing or restoring one gives it the focus)', () => {
    function shownBar(options: Parameters<typeof setup>[0] = {}) {
      const made = setup(options);
      made.controller.preload();
      made.controller.show({ listen: false, source: 'api' });
      // Past the moment after it is shown in which a loss of focus is not taken for the user leaving it.
      vi.advanceTimersByTime(400);
      made.win.focus.mockClear();
      return made;
    }

    it('stays up when the focus is lost while it holds, and for a moment after the hold ends', () => {
      const { controller, win, send } = shownBar();
      const release = controller.holdBlur();
      win.loseFocus();
      expect(sentChannels(send)).not.toContain('assistant:hide');
      release();
      vi.advanceTimersByTime(399);
      win.loseFocus();
      expect(sentChannels(send)).not.toContain('assistant:hide');
      expect(controller.isVisible()).toBe(true);
    });

    it('hides on blur again once that moment is over, as it did', () => {
      const { controller, win, send } = shownBar();
      const release = controller.holdBlur();
      win.loseFocus();
      release();
      vi.advanceTimersByTime(400);
      win.loseFocus();
      expect(send).toHaveBeenLastCalledWith('assistant', 'assistant:hide', { reason: 'blur' });
      expect(controller.isVisible()).toBe(false);
    });

    it('hides on blur as before when nothing is held', () => {
      const { controller, win, send } = shownBar();
      win.loseFocus();
      expect(send).toHaveBeenLastCalledWith('assistant', 'assistant:hide', { reason: 'blur' });
      expect(controller.isVisible()).toBe(false);
    });

    it('takes the focus back, once, when it lost it during the hold, after that moment', () => {
      const { controller, win } = shownBar();
      const release = controller.holdBlur();
      win.loseFocus();
      release();
      vi.advanceTimersByTime(399);
      expect(win.focus).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(win.focus).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(5000);
      expect(win.focus).toHaveBeenCalledOnce();
      // A later hold in which it lost nothing does not take it back again, though it has no focus.
      win.focused = false;
      controller.holdBlur()();
      vi.advanceTimersByTime(1000);
      expect(win.focus).toHaveBeenCalledOnce();
    });

    it('takes the focus back only after the last of two holds, one after the other, and its moment', () => {
      const { controller, win } = shownBar();
      const first = controller.holdBlur();
      win.loseFocus();
      first();
      vi.advanceTimersByTime(100);
      const second = controller.holdBlur();
      // The moment of the first hold is over, and the second goes on.
      vi.advanceTimersByTime(300);
      expect(win.focus).not.toHaveBeenCalled();
      second();
      vi.advanceTimersByTime(399);
      expect(win.focus).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(win.focus).toHaveBeenCalledOnce();
    });

    it('takes the focus back a moment after a second hold that ended before the moment of the first was over, and not at the end of that moment', () => {
      const { controller, win } = shownBar();
      const first = controller.holdBlur();
      win.loseFocus();
      first();
      vi.advanceTimersByTime(100);
      const second = controller.holdBlur();
      vi.advanceTimersByTime(100);
      second();
      vi.advanceTimersByTime(399);
      expect(win.focus).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(win.focus).toHaveBeenCalledOnce();
    });

    it('leaves no timer waiting once a hold has ended and its moment is over', () => {
      const { controller } = shownBar();
      const before = vi.getTimerCount();
      controller.holdBlur()();
      vi.advanceTimersByTime(400);
      expect(vi.getTimerCount()).toBe(before);
    });

    it('does not touch the focus when it lost none during the hold, or has it already', () => {
      const { controller, win } = shownBar();
      controller.holdBlur()();
      vi.advanceTimersByTime(1000);
      expect(win.focus).not.toHaveBeenCalled();
      const release = controller.holdBlur();
      win.loseFocus();
      win.focused = true;
      release();
      vi.advanceTimersByTime(1000);
      expect(win.focus).not.toHaveBeenCalled();
    });

    // c-win F2 (044022), c-adv F7: a loss of focus in the moment after the bar is shown was let go before it was recorded, and the focus was never taken back.
    it('takes the focus back when it lost it during a hold in the moment after it was shown, and is hidden by a click elsewhere after that, as it is', () => {
      const { controller, win, send } = setup();
      controller.preload();
      controller.show({ listen: false, source: 'api' });
      vi.advanceTimersByTime(100);
      win.focus.mockClear();
      const release = controller.holdBlur();
      win.loseFocus();
      release();
      vi.advanceTimersByTime(400);
      expect(win.focus).toHaveBeenCalledOnce();
      expect(controller.isVisible()).toBe(true);
      win.loseFocus();
      expect(send).toHaveBeenLastCalledWith('assistant', 'assistant:hide', { reason: 'blur' });
    });

    it('takes the focus back while it is pinned too: it is not hidden by it, and what is typed must still reach it', () => {
      const { controller, win, send } = shownBar();
      controller.setPinned(true);
      const release = controller.holdBlur();
      win.loseFocus();
      release();
      vi.advanceTimersByTime(400);
      expect(win.focus).toHaveBeenCalledOnce();
      expect(sentChannels(send)).not.toContain('assistant:hide');
    });

    it('does not take the focus back when it was hidden meanwhile', () => {
      const { controller, win } = shownBar();
      const release = controller.holdBlur();
      win.loseFocus();
      controller.hideImmediately();
      release();
      vi.advanceTimersByTime(1000);
      expect(win.focus).not.toHaveBeenCalled();
    });

    it('does not take the focus back while it is taken off the screen for a screenshot', () => {
      const { controller, win } = shownBar();
      const release = controller.holdBlur();
      win.loseFocus();
      controller.suspend();
      release();
      vi.advanceTimersByTime(1000);
      expect(win.focus).not.toHaveBeenCalled();
    });

    it('is held until the last of two holds that overlap ends', () => {
      const { controller, win, send } = shownBar();
      const first = controller.holdBlur();
      const second = controller.holdBlur();
      first();
      vi.advanceTimersByTime(1000);
      win.loseFocus();
      expect(sentChannels(send)).not.toContain('assistant:hide');
      second();
      vi.advanceTimersByTime(399);
      win.loseFocus();
      expect(sentChannels(send)).not.toContain('assistant:hide');
      vi.advanceTimersByTime(1);
      win.loseFocus();
      expect(send).toHaveBeenLastCalledWith('assistant', 'assistant:hide', { reason: 'blur' });
    });

    it('counts a hold once, however many times it is ended', () => {
      const { controller, win, send } = shownBar();
      const first = controller.holdBlur();
      first();
      first();
      first();
      const second = controller.holdBlur();
      vi.advanceTimersByTime(1000);
      win.loseFocus();
      expect(sentChannels(send)).not.toContain('assistant:hide');
      second();
    });

    it('lets go of a hold that is never ended, so that it is not kept up for ever', () => {
      const { controller, win, send } = shownBar();
      controller.holdBlur();
      vi.advanceTimersByTime(9999);
      win.loseFocus();
      expect(sentChannels(send)).not.toContain('assistant:hide');
      vi.advanceTimersByTime(1);
      vi.advanceTimersByTime(400);
      win.loseFocus();
      expect(send).toHaveBeenLastCalledWith('assistant', 'assistant:hide', { reason: 'blur' });
    });

    it('is no concern of a bar that never hides on blur (automated tests)', () => {
      const { controller, win } = shownBar({ hideOnBlur: false });
      const release = controller.holdBlur();
      win.loseFocus();
      release();
      vi.advanceTimersByTime(1000);
      expect(controller.isVisible()).toBe(true);
    });
  });
});

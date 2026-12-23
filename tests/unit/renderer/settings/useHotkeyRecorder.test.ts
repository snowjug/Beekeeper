import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HotkeySetResult } from '@shared/ipc/types';
import { useHotkeyRecorder } from '@renderer/settings/hooks/useHotkeyRecorder';

/** How long the keys of a combination that was just taken are still kept from the page: the releases of the keys that were held. */
const GRACE_MS = 600;

interface Held {
  ctrl?: boolean;
  alt?: boolean;
}

/**
 * The recorder as the settings window has it, with a fake clock, and a listener on the page (the document) that is told of every key that gets that far: a key
 * that the page is told of is a key that the recorder did not swallow.
 */
function setup(result: HotkeySetResult = { ok: true, accelerator: 'Ctrl+Alt+K' }) {
  vi.useFakeTimers();
  const reached: string[] = [];
  const onPage = (event: Event): void => {
    reached.push(`${event.type}:${(event as KeyboardEvent).key}`);
  };
  document.addEventListener('keydown', onPage);
  document.addEventListener('keyup', onPage);
  const submit = vi.fn((_accelerator: string) => Promise.resolve(result));
  const hook = renderHook(() => useHotkeyRecorder(submit));
  /** A key on the page. Says whether the window kept it from the page's own handlers (it prevented the default of the key). */
  const press = (
    type: 'keydown' | 'keyup',
    key: string,
    code: string,
    held: Held = {},
  ): boolean => {
    const event = new KeyboardEvent(type, {
      key,
      code,
      ctrlKey: held.ctrl ?? false,
      altKey: held.alt ?? false,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      document.body.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  const stop = (): void => {
    hook.unmount();
    // The grace of a recording that was left is over, so that no listener is left on the window for the next test.
    vi.runOnlyPendingTimers();
    document.removeEventListener('keydown', onPage);
    document.removeEventListener('keyup', onPage);
  };
  const phase = (): string => hook.result.current.state.phase;
  const start = (): void => {
    act(() => hook.result.current.start());
  };
  /** The combination Ctrl+Alt+K is pressed, and the answer to its registration comes. The keys are still held. */
  const pressCombination = async (): Promise<void> => {
    press('keydown', 'Control', 'ControlLeft', { ctrl: true });
    press('keydown', 'Alt', 'AltLeft', { ctrl: true, alt: true });
    press('keydown', 'k', 'KeyK', { ctrl: true, alt: true });
    await act(async () => {
      await Promise.resolve();
    });
  };
  return { hook, submit, reached, press, stop, phase, start, pressCombination };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the shortcut recorder and the keys that go on after it', () => {
  it('keeps every key from the page while it is recording, and sends the combination once', async () => {
    const w = setup();
    w.start();
    expect(w.phase()).toBe('recording');
    expect(w.press('keydown', 'Control', 'ControlLeft', { ctrl: true })).toBe(true);
    expect(w.press('keydown', 'Alt', 'AltLeft', { ctrl: true, alt: true })).toBe(true);
    expect(w.press('keydown', 'k', 'KeyK', { ctrl: true, alt: true })).toBe(true);
    expect(w.phase()).toBe('saving');
    expect(w.press('keyup', 'k', 'KeyK', { ctrl: true, alt: true })).toBe(true);
    expect(w.reached).toEqual([]);
    expect(w.submit).toHaveBeenCalledOnce();
    expect(w.submit).toHaveBeenCalledWith('Ctrl+Alt+K');
    await act(async () => {
      await Promise.resolve();
    });
    w.stop();
  });

  it('keeps the releases of the combination from the page for as long as the grace lasts, and no longer', async () => {
    const w = setup();
    w.start();
    await w.pressCombination();
    expect(w.phase()).toBe('idle');
    vi.advanceTimersByTime(GRACE_MS - 1);
    expect(w.press('keyup', 'k', 'KeyK', { ctrl: true, alt: true })).toBe(true);
    expect(w.press('keyup', 'Alt', 'AltLeft', { ctrl: true })).toBe(true);
    expect(w.reached).toEqual([]);
    vi.advanceTimersByTime(2);
    expect(w.press('keyup', 'Control', 'ControlLeft')).toBe(false);
    expect(w.reached).toEqual(['keyup:Control']);
    // A key that is pressed after the grace is the page's, as any other is.
    expect(w.press('keydown', 'a', 'KeyA')).toBe(false);
    expect(w.reached).toEqual(['keyup:Control', 'keydown:a']);
    w.stop();
  });

  it('keeps the presses that go on while the combination is held (auto-repeat) from the page for the grace too', async () => {
    const w = setup();
    w.start();
    await w.pressCombination();
    vi.advanceTimersByTime(GRACE_MS - 1);
    expect(w.press('keydown', 'k', 'KeyK', { ctrl: true, alt: true })).toBe(true);
    expect(w.reached).toEqual([]);
    vi.advanceTimersByTime(2);
    expect(w.press('keydown', 'k', 'KeyK', { ctrl: true, alt: true })).toBe(false);
    expect(w.reached).toEqual(['keydown:k']);
    w.stop();
  });

  it('keeps the Esc that cancels it from the page, and the release of it for the grace', () => {
    const w = setup();
    w.start();
    expect(w.press('keydown', 'Escape', 'Escape')).toBe(true);
    expect(w.phase()).toBe('idle');
    vi.advanceTimersByTime(GRACE_MS - 1);
    expect(w.press('keyup', 'Escape', 'Escape')).toBe(true);
    expect(w.reached).toEqual([]);
    vi.advanceTimersByTime(2);
    expect(w.press('keyup', 'Escape', 'Escape')).toBe(false);
    expect(w.reached).toEqual(['keyup:Escape']);
    w.stop();
  });

  it('lets the keys through when nothing is being recorded', () => {
    const w = setup();
    expect(w.press('keydown', 'k', 'KeyK', { ctrl: true, alt: true })).toBe(false);
    expect(w.press('keyup', 'k', 'KeyK', { ctrl: true, alt: true })).toBe(false);
    expect(w.reached).toEqual(['keydown:k', 'keyup:k']);
    expect(w.submit).not.toHaveBeenCalled();
    w.stop();
  });
});

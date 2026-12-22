import { describe, expect, it, vi } from 'vitest';
import { pause, repeatable, RETRY_AFTER_MS } from '@main/hive/workflows/recovery';

describe('what of a step that did not work is tried again (LE-10)', () => {
  it.each([
    ['set_volume', { action: 'set', percent: 40 }],
    ['set_volume', { action: 'mute' }],
    ['set_volume', { action: 'unmute' }],
    ['set_volume', { action: 'get' }],
    ['set_brightness', { action: 'set', percent: 40 }],
    ['set_brightness', { action: 'get' }],
    ['set_dark_mode', { mode: 'dark' }],
    ['set_dark_mode', { mode: 'light' }],
    ['open_windows_settings', { page: 'sound' }],
    ['calculate', { expression: '2 + 2' }],
    ['convert_units', {}],
    ['get_time', {}],
  ])('%s %j is done once more, for doing it twice does nothing twice', (tool, args) => {
    expect(repeatable(tool, args)).toBe(true);
  });

  it.each([
    ['set_volume', { action: 'up' }],
    ['set_volume', { action: 'down', amount: 5 }],
    ['set_volume', {}],
    ['set_brightness', { action: 'up' }],
    ['set_brightness', { action: 'down' }],
    ['set_dark_mode', { mode: 'toggle' }],
    ['open_app', { name: 'notepad' }],
    ['open_website', { url: 'https://example.com' }],
    ['search_web', { query: 'bees' }],
    ['play_youtube', { query: 'bees' }],
    ['start_timer', { minutes: 5 }],
    ['set_alarm', {}],
    ['set_reminder', {}],
    ['add_note', { text: 'x' }],
    ['constructor', {}],
  ])('%s %j is not', (tool, args) => {
    expect(repeatable(tool, args)).toBe(false);
  });
});

describe('the wait before a step is tried again', () => {
  it('ends when its time is over, or at once when the signal ends, and leaves no timer behind', async () => {
    vi.useFakeTimers();
    try {
      let over = false;
      void pause(RETRY_AFTER_MS, new AbortController().signal).then(() => {
        over = true;
      });
      await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS - 1);
      expect(over).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(over).toBe(true);

      const stopped = new AbortController();
      const cut = pause(RETRY_AFTER_MS, stopped.signal);
      stopped.abort();
      await cut;
      expect(vi.getTimerCount()).toBe(0);
      await pause(RETRY_AFTER_MS, stopped.signal);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

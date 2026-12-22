import { describe, expect, it } from 'vitest';
import { createAppearance, wireAppearance } from '@main/appearance';
import { DEFAULT_SETTINGS, type Settings } from '@shared/settings';
import type { Appearance } from '@shared/ipc/types';

function world(initial: { dark?: boolean; accent?: string } = {}) {
  const state = { dark: initial.dark ?? true, accent: initial.accent ?? '#ffb300' };
  const published: Appearance[] = [];
  const appearance = createAppearance({
    accent: () => state.accent,
    dark: () => state.dark,
    publish: (look) => published.push(look),
  });
  return { state, published, appearance };
}

describe('how the interface looks, as the windows are told', () => {
  it('is the scheme that is in use and the colour that was chosen, with a number', () => {
    const { appearance } = world({ dark: false, accent: '#2ea96b' });
    expect(appearance.current()).toEqual({ theme: 'light', accent: '#2ea96b', seq: 1 });
  });

  it('is no news when the program starts: nothing is told until the look changes', () => {
    const { appearance, published } = world();
    appearance.refresh();
    appearance.refresh();
    expect(published).toEqual([]);
  });

  it('keeps its number while the look does not change, however often it is asked', () => {
    const { appearance, published } = world();
    const first = appearance.current();
    expect(appearance.current()).toEqual(first);
    appearance.refresh();
    expect(appearance.current()).toEqual(first);
    expect(published).toEqual([]);
  });

  it('goes up at every change of the scheme and of the accent, and tells the windows that are open once for each', () => {
    const { appearance, published, state } = world();
    state.dark = false;
    appearance.refresh();
    state.accent = '#ff5a5f';
    appearance.refresh();
    appearance.refresh();
    state.dark = true;
    appearance.refresh();
    expect(published).toEqual([
      { theme: 'light', accent: '#ffb300', seq: 2 },
      { theme: 'light', accent: '#ff5a5f', seq: 3 },
      { theme: 'dark', accent: '#ff5a5f', seq: 4 },
    ]);
  });

  it('counts a look that comes back again as a new one, so that a window never takes an older message for a newer one', () => {
    const { appearance, published, state } = world();
    state.dark = false;
    appearance.refresh();
    state.dark = true;
    appearance.refresh();
    expect(published.map((look) => look.seq)).toEqual([2, 3]);
    expect(published[1]).toEqual({ theme: 'dark', accent: '#ffb300', seq: 3 });
  });

  it('gives a window that starts the newest look with the number that the news of it has', () => {
    const { appearance, published, state } = world();
    state.accent = '#7c4dff';
    // A window that starts between the change and the news of it is given the new look with its number...
    const given = appearance.current();
    expect(given).toEqual({ theme: 'dark', accent: '#7c4dff', seq: 2 });
    // ...and the news that follows is the very same look, so that a window can tell that it has it.
    appearance.refresh();
    expect(published).toEqual([given]);
  });

  it.each([
    ['not a colour', 'red'],
    ['empty', ''],
    ['more than a colour', '#ffb300; background: url(x)'],
  ])('sends the honey of the brand, and never what is not a colour (%s)', (_what, accent) => {
    const { appearance } = world({ accent });
    expect(appearance.current().accent).toBe('#ffb300');
  });

  it('writes a colour that was typed in the form that is kept', () => {
    const { appearance } = world({ accent: '#ABC' });
    expect(appearance.current().accent).toBe('#aabbcc');
  });
});

/** The settings, the scheme of the PC and the windows as `app.ts` has them, with what they are told kept. */
function wired() {
  let settings: Settings = DEFAULT_SETTINGS;
  const listeners: Array<() => void> = [];
  const themeListeners: Array<() => void> = [];
  const theme = {
    shouldUseDarkColors: true,
    on: (event: 'updated', listener: () => void) => {
      expect(event).toBe('updated');
      themeListeners.push(listener);
    },
  };
  const sent: Array<{ channel: string; look: Appearance }> = [];
  const appearance = wireAppearance({
    settings: {
      get: () => settings,
      onChange: (listener) => listeners.push(listener),
    },
    theme,
    windows: { broadcast: (channel, look) => sent.push({ channel, look }) },
  });
  return {
    appearance,
    sent,
    change: (general: Partial<Settings['general']>): void => {
      settings = { ...settings, general: { ...settings.general, ...general } };
      for (const listener of listeners) listener();
    },
    /** The PC changes its scheme, or the setting of the theme did. */
    scheme: (dark: boolean): void => {
      theme.shouldUseDarkColors = dark;
      for (const listener of themeListeners) listener();
    },
  };
}

describe('the look as the app wires it', () => {
  it('is the honey of the brand for a fresh install, and tells nothing until something changes', () => {
    const { appearance, sent } = wired();
    expect(appearance.current()).toEqual({ theme: 'dark', accent: '#ffb300', seq: 1 });
    expect(sent).toEqual([]);
  });

  it('tells the windows of an accent that the user chooses, of the palette or typed, and of no other change of the settings', () => {
    const { sent, change } = wired();
    change({ accent: 'green' });
    change({ accent: 'custom', accentCustom: '#12ab34' });
    change({ accentCustom: '#aa0000' });
    change({ units: 'imperial' });
    change({ accent: 'honey' });
    expect(sent.map((event) => event.channel)).toEqual(Array(4).fill('theme:changed'));
    expect(sent.map((event) => event.look.accent)).toEqual([
      '#2ea96b',
      '#12ab34',
      '#aa0000',
      '#ffb300',
    ]);
    expect(sent.map((event) => event.look.seq)).toEqual([2, 3, 4, 5]);
  });

  it('keeps the accent of a colour of the palette when only the colour that was typed changes', () => {
    const { sent, change } = wired();
    change({ accentCustom: '#aa0000' });
    expect(sent).toEqual([]);
  });

  it('tells the windows of the scheme when the PC changes it, with the accent that was chosen', () => {
    const { sent, change, scheme } = wired();
    change({ accent: 'violet' });
    scheme(false);
    expect(sent.at(-1)?.look).toEqual({ theme: 'light', accent: '#7c4dff', seq: 3 });
    scheme(false);
    expect(sent).toHaveLength(2);
  });
});

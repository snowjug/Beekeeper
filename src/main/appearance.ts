/**
 * What the windows are told of how the interface looks (UX-17): the colour scheme that was resolved and the base colour of the accent, with a number that goes up at every change of either, so that a window that
 * is told of the look twice (by what it asks for when it starts, and by what is sent to it when it changes) can tell which is the newer, whichever comes first. The colours themselves are made by each window
 * from the base colour (`deriveAccent`): only a colour that was checked (`#rrggbb`) is ever sent.
 */
import { accentHex, DEFAULT_ACCENT_HEX, normalizeHex } from '@shared/appearance/accent';
import type { Appearance } from '@shared/ipc/types';
import type { Settings } from '@shared/settings';

export interface AppearanceDeps {
  /** The base colour of the accent that the user chose: from the settings, which hold only a colour of the palette or six hex digits. */
  accent: () => string;
  /** Whether the dark colour scheme is in use now: the setting of the theme, or the one of the PC. */
  dark: () => boolean;
  /** Tells every window that is open of a look that is new. */
  publish: (look: Appearance) => void;
}

export interface AppearanceState {
  /** The look now, as a window that starts is told it. A change that is seen here is given its number, and is told to the windows that are open by `refresh` all the same. */
  current(): Appearance;
  /** Looks again, and tells the windows that are open when the look is not the one that they were last told. To be called when the PC changes its scheme and when the settings change. */
  refresh(): void;
}

export function createAppearance(deps: AppearanceDeps): AppearanceState {
  const look = (): Omit<Appearance, 'seq'> => ({
    theme: deps.dark() ? 'dark' : 'light',
    // Whatever the setting holds, only a colour is sent: a window makes its own colours of it.
    accent: normalizeHex(deps.accent()) ?? DEFAULT_ACCENT_HEX,
  });

  // What the look is when the program starts is no news: a window that starts asks for it.
  let last = look();
  let seq = 1;
  let told = seq;

  const current = (): Appearance => {
    const now = look();
    if (now.theme !== last.theme || now.accent !== last.accent) {
      seq += 1;
      last = now;
    }
    return { ...now, seq };
  };

  return {
    current,
    refresh() {
      const now = current();
      if (now.seq === told) return;
      told = now.seq;
      deps.publish(now);
    },
  };
}

export interface AppearanceWiring {
  settings: {
    get(): Settings;
    onChange(listener: () => void): unknown;
  };
  /** Electron's `nativeTheme`: the scheme that is in use, and the news of its changes. */
  theme: {
    readonly shouldUseDarkColors: boolean;
    on(event: 'updated', listener: () => void): unknown;
  };
  /** The windows that are open, the ones of a role that exists many times among them. */
  windows: { broadcast(channel: 'theme:changed', look: Appearance): void };
}

/** The look as `app.ts` uses it: the accent of the settings and the scheme of the PC, and the windows told when either changes. */
export function wireAppearance({ settings, theme, windows }: AppearanceWiring): AppearanceState {
  const appearance = createAppearance({
    accent: () => {
      const { accent, accentCustom } = settings.get().general;
      return accentHex(accent, accentCustom);
    },
    dark: () => theme.shouldUseDarkColors,
    publish: (look) => windows.broadcast('theme:changed', look),
  });
  theme.on('updated', () => appearance.refresh());
  // Every change of the settings is looked at: nothing is told when the look is the same.
  settings.onChange(() => appearance.refresh());
  return appearance;
}

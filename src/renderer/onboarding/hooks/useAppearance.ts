import { useEffect, useMemo, useState } from 'react';
import { paintLook } from '@renderer/lib/appearance';
import { DEFAULT_ACCENT_HEX } from '@shared/appearance/accent';
import type { AppInfo } from '@shared/ipc/types';
import { logFailure, type OnboardingBridge } from '../bridge';
import { systemTheme, type Theme } from '../theme';

export interface Appearance {
  theme: Theme;
  /** 'none' = no system backdrop, the root paints a solid surface itself. */
  material: AppInfo['material'];
}

/** What is shown, with the accent and the number of the newest look that was told. */
interface Shown extends Appearance {
  accent: string;
  seq: number;
}

/** Resolved colour scheme and window material, and the accent on the page; follows `theme:changed` live. */
export function useAppearance(bridge: OnboardingBridge): Appearance {
  // Until app:info answers, assume the OS scheme and a transparent page (the window itself
  // already paints the solid fallback colour when there is no system backdrop).
  const [shown, setShown] = useState<Shown>(() => ({
    theme: systemTheme(),
    material: 'mica',
    accent: DEFAULT_ACCENT_HEX,
    seq: 0,
  }));

  useEffect(() => {
    let alive = true;
    const off = bridge.on('theme:changed', (look) => {
      if (!alive) return;
      setShown((current) =>
        look.seq < current.seq
          ? current
          : { ...current, theme: look.theme, accent: look.accent, seq: look.seq },
      );
    });
    bridge
      .invoke('app:info')
      .then((info) => {
        if (!alive) return;
        setShown((current) =>
          info.appearanceSeq < current.seq
            ? { ...current, material: info.material }
            : {
                theme: info.theme,
                accent: info.accent,
                seq: info.appearanceSeq,
                material: info.material,
              },
        );
      })
      .catch((error: unknown) => logFailure(bridge, 'app:info', error));
    return () => {
      alive = false;
      off();
    };
  }, [bridge]);

  useEffect(() => {
    paintLook(shown.theme, shown.accent);
  }, [shown.theme, shown.accent]);

  return useMemo(
    () => ({ theme: shown.theme, material: shown.material }),
    [shown.theme, shown.material],
  );
}

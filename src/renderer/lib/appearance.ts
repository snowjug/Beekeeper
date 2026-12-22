/**
 * The look of the interface on the page of a window (UX-17): the colour scheme on the root (what the tokens switch on) and, for an accent that is not the honey that the tokens are written with, its colours as
 * custom properties of the root, which are painted over those of the tokens. Only colours that `deriveAccent` makes are set, never the text of a setting or of a message.
 */
import {
  ACCENT_PROPERTIES,
  accentTokens,
  type AccentTokens,
  type Theme,
} from '@shared/appearance/accent';
import type { Appearance } from '@shared/ipc/types';

/**
 * The look of the page. The accent is whatever came in the message (the types of a message are no check of it): anything that is not a colour leaves the colours of the tokens.
 */
export function paintLook(
  theme: Theme,
  accent: unknown,
  root: HTMLElement = document.documentElement,
): void {
  root.dataset['theme'] = theme;
  const tokens = accentTokens(typeof accent === 'string' ? accent : '', theme);
  for (const part of Object.keys(ACCENT_PROPERTIES) as Array<keyof AccentTokens>) {
    const property = ACCENT_PROPERTIES[part];
    if (tokens === null) root.style.removeProperty(property);
    else root.style.setProperty(property, tokens[part]);
  }
}

/**
 * Keeps the newest of the looks that a window is told, by whichever way and in whichever order: `app:info`, the start of a session, `theme:changed`. Each carries the number of the look, and an older one (a smaller
 * number) is not painted over a newer one; one with no number is the oldest. True when the look was painted.
 */
export function createLookKeeper(
  paint: (theme: Theme, accent: string) => void = paintLook,
): (look: Appearance) => boolean {
  let newest = 0;
  return (look) => {
    const seq = Number.isFinite(look.seq) ? look.seq : 0;
    if (seq < newest) return false;
    newest = seq;
    paint(look.theme, look.accent);
    return true;
  };
}

/** The look that an `app:info` or a session tells, as the keeper takes it. */
export const lookOf = (info: {
  theme: Theme;
  accent: string;
  appearanceSeq: number;
}): Appearance => ({ theme: info.theme, accent: info.accent, seq: info.appearanceSeq });

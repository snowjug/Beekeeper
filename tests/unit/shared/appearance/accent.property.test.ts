import { property, type Random } from '../../support/property';
import { shortfalls } from './support';
import {
  accentTokens,
  contrastRatio,
  deriveAccent,
  HARDEST_BACKGROUNDS,
  inkOn,
  luminance,
  normalizeHex,
  paintedOver,
  STRONGEST_TINT,
  SURFACES,
  type Theme,
} from '@shared/appearance/accent';

const THEMES: readonly Theme[] = ['dark', 'light'];

const hexOf = (random: Random): string =>
  `#${[0, 1, 2].map(() => random.int(0, 255).toString(16).padStart(2, '0')).join('')}`;

/** A colour that is a shade of one hue (so that it has a hue to keep), as a person would pick it. */
function huedColour(random: Random): { hex: string; hue: number } {
  const hue = random.int(0, 359);
  const saturation = random.float(0.45, 1);
  const lightness = random.float(0.2, 0.8);
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const second = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const base = lightness - chroma / 2;
  const sectors = [
    [chroma, second, 0],
    [second, chroma, 0],
    [0, chroma, second],
    [0, second, chroma],
    [second, 0, chroma],
    [chroma, 0, second],
  ] as const;
  const [r, g, b] = sectors[Math.floor(hue / 60)] ?? [0, 0, 0];
  const channels = [r, g, b].map((channel) =>
    Math.round((channel + base) * 255)
      .toString(16)
      .padStart(2, '0'),
  );
  return { hex: `#${channels.join('')}`, hue };
}

/** The hue of a colour in degrees, from its channels. */
function hueOf(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map(
    (at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255,
  );
  const high = Math.max(r, g, b);
  const spread = high - Math.min(r, g, b);
  if (spread === 0) return 0;
  let sector: number;
  if (high === r) sector = ((g - b) / spread) % 6;
  else if (high === g) sector = (b - r) / spread + 2;
  else sector = (r - g) / spread + 4;
  return (sector * 60 + 360) % 360;
}

const apart = (one: number, other: number): number => {
  const gap = Math.abs(one - other) % 360;
  return Math.min(gap, 360 - gap);
};

property(
  'an accent of any colour holds every contrast that its uses need, in both themes',
  (random) => {
    const base = hexOf(random);
    for (const theme of THEMES) {
      const found = shortfalls(base, theme, deriveAccent(base, theme));
      if (found.length > 0) throw new Error(found.join('; '));
    }
  },
  { runs: 600 },
);

property(
  'a colour that is a shade of one hue keeps it, lighter or darker as the theme asks',
  (random) => {
    const { hex, hue } = huedColour(random);
    for (const theme of THEMES) {
      const tokens = deriveAccent(hex, theme);
      for (const colour of [tokens.accent, tokens.accentText]) {
        // Whole numbers of the channels cannot say the hue closer than a few degrees, least of all at the ends of the lightness.
        if (apart(hueOf(colour), hue) > 12) {
          throw new Error(
            `${hex} (hue ${String(hue)}) became ${colour} (hue ${hueOf(colour).toFixed(0)}) in the ${theme} theme`,
          );
        }
      }
    }
  },
);

property(
  'the colour that is derived is the same for the same base, and written the same way',
  (random) => {
    const base = hexOf(random);
    const typed = random.chance() ? base.toUpperCase() : base.slice(1);
    expectSame(deriveAccent(base, 'dark'), deriveAccent(normalizeHex(typed) ?? '', 'dark'));
    expectSame(deriveAccent(base, 'light'), deriveAccent(normalizeHex(typed) ?? '', 'light'));
    expectSame(accentTokens(typed, 'dark'), base === '#ffb300' ? null : deriveAccent(base, 'dark'));
  },
);

function expectSame(one: unknown, other: unknown): void {
  if (JSON.stringify(one) !== JSON.stringify(other)) {
    throw new Error(`${JSON.stringify(one)} is not ${JSON.stringify(other)}`);
  }
}

property(
  'a base that holds as a fill, or as text, is not moved there, and one that does not is',
  (random) => {
    const base = hexOf(random);
    for (const theme of THEMES) {
      const surface = SURFACES[theme];
      const hardest = paintedOver(
        HARDEST_BACKGROUNDS[theme].colour,
        HARDEST_BACKGROUNDS[theme].alpha,
        surface,
      );
      const tokens = deriveAccent(base, theme);
      const holdsAsFill =
        contrastRatio(base, surface) >= 3 && contrastRatio(inkOn(base), base) >= 5;
      if ((tokens.accent === base) !== holdsAsFill) {
        throw new Error(
          `${base} in the ${theme} theme ${holdsAsFill ? 'holds as a fill and was moved' : 'does not hold as a fill and was not moved'}: ${tokens.accent}`,
        );
      }
      const tinted = paintedOver(tokens.accent, STRONGEST_TINT, surface);
      const holdsAsText = [surface, hardest, tinted].every(
        (behind) => contrastRatio(base, behind) >= 4.5,
      );
      if ((tokens.accentText === base) !== holdsAsText) {
        throw new Error(
          `${base} in the ${theme} theme ${holdsAsText ? 'holds as text and was moved' : 'does not hold as text and was not moved'}: ${tokens.accentText}`,
        );
      }
    }
  },
);

property(
  'the full colour of the text holds on a mark of any accent, in both themes: it is the colour of a marked word of a search (`bg-accent/25`)',
  (random) => {
    const base = hexOf(random);
    const text = { dark: '#f5f5f7', light: '#1b1b1f' } as const;
    for (const theme of THEMES) {
      const mark = paintedOver(deriveAccent(base, theme).accent, 0.25, SURFACES[theme]);
      const ratio = contrastRatio(text[theme], mark);
      if (ratio < 4.5) throw new Error(`${base} in the ${theme} theme: ${ratio.toFixed(2)}:1`);
    }
  },
);

property(
  'a colour is never moved against the theme: up in the dark one and down in the light one',
  (random) => {
    const base = hexOf(random);
    const was = luminance(base);
    for (const colour of [
      deriveAccent(base, 'dark').accent,
      deriveAccent(base, 'dark').accentText,
    ]) {
      if (luminance(colour) < was - 1e-9)
        throw new Error(`${base} became ${colour}, which is darker, in the dark theme`);
    }
    for (const colour of [
      deriveAccent(base, 'light').accent,
      deriveAccent(base, 'light').accentText,
    ]) {
      if (luminance(colour) > was + 1e-9)
        throw new Error(`${base} became ${colour}, which is lighter, in the light theme`);
    }
  },
);

/**
 * The accent colour of the interface (UX-17): the colours that are offered, the one that a user types, and the four colours of the interface that are made of it for a theme (`deriveAccent`), each held to the contrast
 * that it is used at. Pure, so that the Settings page, the main process and every window speak of the same colour in the same way.
 */

export type Theme = 'light' | 'dark';

/** The colours that are offered, in the order in which they are shown. The first one is the honey of the brand, which the stylesheet holds already. */
export const ACCENT_PRESET_IDS = [
  'honey',
  'coral',
  'violet',
  'cyan',
  'blue',
  'green',
  'pink',
  'graphite',
] as const;

export type AccentPresetId = (typeof ACCENT_PRESET_IDS)[number];

/** What a setting holds: one of the colours offered, or the colour that the user typed. */
export const ACCENT_CHOICES = [...ACCENT_PRESET_IDS, 'custom'] as const;

export type AccentChoice = (typeof ACCENT_CHOICES)[number];

export const ACCENT_PRESETS: {
  readonly [Id in AccentPresetId]: { readonly label: string; readonly hex: string };
} = {
  honey: { label: 'Honey', hex: '#ffb300' },
  coral: { label: 'Coral', hex: '#ff5a5f' },
  violet: { label: 'Violet', hex: '#7c4dff' },
  cyan: { label: 'Cyan', hex: '#00bcd4' },
  blue: { label: 'Blue', hex: '#3b82f6' },
  green: { label: 'Green', hex: '#2ea96b' },
  pink: { label: 'Pink', hex: '#f0509c' },
  graphite: { label: 'Graphite', hex: '#8a94a6' },
};

export const DEFAULT_ACCENT: AccentPresetId = 'honey';
export const DEFAULT_ACCENT_HEX = ACCENT_PRESETS.honey.hex;
/** Where the colour that the user types begins. */
export const DEFAULT_CUSTOM_ACCENT = ACCENT_PRESETS.blue.hex;

/** The form in which a colour is kept: six lower-case hex digits after a number sign. */
export const HEX_COLOUR = /^#[0-9a-f]{6}$/;

/** A colour as it is kept, from what a person types (three or six hex digits, with or without the number sign, in any case); null for anything else. */
export function normalizeHex(text: string): string | null {
  const found = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(text.trim());
  const digits = found?.[1]?.toLowerCase();
  if (digits === undefined) return null;
  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits;
  return `#${full}`;
}

/** The base colour of a choice. A custom colour that is not a colour is the honey of the brand: nothing that is kept can be taken for another. */
export function accentHex(choice: AccentChoice, custom: string): string {
  if (choice !== 'custom') return ACCENT_PRESETS[choice].hex;
  return normalizeHex(custom) ?? DEFAULT_ACCENT_HEX;
}

type Rgb = readonly [number, number, number];

function toRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function toHex(rgb: Rgb): string {
  const digits = rgb.map((channel) =>
    Math.min(255, Math.max(0, Math.round(channel)))
      .toString(16)
      .padStart(2, '0'),
  );
  return `#${digits.join('')}`;
}

/** The relative luminance of WCAG 2: what the eye makes of the three channels. */
export function luminance(hex: string): number {
  const [red, green, blue] = toRgb(hex).map((channel) => {
    const unit = channel / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
}

/** The contrast ratio of WCAG 2 of two colours, from 1 to 21. */
export function contrastRatio(one: string, other: string): number {
  const [high, low] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

/** What a colour with `alpha` looks like painted over another: the channels are mixed as the screen mixes them (as they are written, not in linear light). */
export function paintedOver(colour: string, alpha: number, behind: string): string {
  const front = toRgb(colour);
  const back = toRgb(behind);
  return toHex([
    back[0] + (front[0] - back[0]) * alpha,
    back[1] + (front[1] - back[1]) * alpha,
    back[2] + (front[2] - back[2]) * alpha,
  ]);
}

interface Hsl {
  hue: number;
  saturation: number;
  lightness: number;
}

function toHsl([red, green, blue]: Rgb): Hsl {
  const [r, g, b] = [red / 255, green / 255, blue / 255];
  const high = Math.max(r, g, b);
  const low = Math.min(r, g, b);
  const lightness = (high + low) / 2;
  const spread = high - low;
  if (spread === 0) return { hue: 0, saturation: 0, lightness };
  const saturation = spread / (1 - Math.abs(2 * lightness - 1));
  let sector: number;
  if (high === r) sector = (g - b) / spread;
  else if (high === g) sector = (b - r) / spread + 2;
  else sector = (r - g) / spread + 4;
  return { hue: (sector * 60 + 360) % 360, saturation, lightness };
}

function fromHsl({ hue, saturation, lightness }: Hsl): Rgb {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const second = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const base = lightness - chroma / 2;
  const sectors: ReadonlyArray<Rgb> = [
    [chroma, second, 0],
    [second, chroma, 0],
    [0, chroma, second],
    [0, second, chroma],
    [second, 0, chroma],
    [chroma, 0, second],
  ];
  const [r, g, b] = sectors[Math.floor(hue / 60)] ?? [0, 0, 0];
  return [(r + base) * 255, (g + base) * 255, (b + base) * 255];
}

/** The solid surfaces that the interface draws text on (`--bk-surface-solid` of the tokens; a test keeps the two in step). */
export const SURFACES: Readonly<Record<Theme, string>> = { dark: '#1b1b21', light: '#fafafc' };

/**
 * The lightest (dark theme) and the darkest (light theme) background that text of the accent is drawn on besides the surface itself: the hover of a raised control (white at 10 percent) and a sunken
 * one (dark at 6 percent). They are what `--bk-surface-raised-hover` and `--bk-surface-sunken` of the tokens are, on the solid surface; a test keeps them in step.
 */
export const HARDEST_BACKGROUNDS: Readonly<Record<Theme, { colour: string; alpha: number }>> = {
  dark: { colour: '#ffffff', alpha: 0.1 },
  light: { colour: '#14141e', alpha: 0.06 },
};

/** The strongest tint of the accent that text of the accent is drawn on (`bg-accent/15`). */
export const STRONGEST_TINT = 0.15;

/** The text on a fill of the accent: white or this, whichever holds more. */
export const ACCENT_INK = '#111114';

/** The least contrast of the fill of the accent with the surface that it is drawn on: it is what shows a switch that is on or a bar that is full, which no word says. */
export const FILL_CONTRAST = 3;
/** The least contrast of the text on the fill when it is at rest: a hover makes the fill 5 percent brighter, which takes a tenth from it and must still hold 4.5. */
export const INK_CONTRAST = 5;
/** The least contrast of text of the accent with each background that it is drawn on. */
export const TEXT_CONTRAST = 4.5;

export interface AccentTokens {
  /** The fill of what is on or chosen (`--bk-accent`). */
  accent: string;
  /** The accent as the colour of text and of icons (`--bk-accent-text`). */
  accentText: string;
  /** The text on the fill (`--bk-accent-contrast`). */
  accentContrast: string;
  /** The ring of the focus (`--bk-focus`). */
  focus: string;
  /** The knob of a switch that is on, on the fill (`--bk-accent-knob`). */
  knob: string;
}

/** The custom properties of the tokens that the accent sets, by the part of the accent that each is. */
export const ACCENT_PROPERTIES: Readonly<Record<keyof AccentTokens, string>> = {
  accent: '--bk-accent',
  accentText: '--bk-accent-text',
  accentContrast: '--bk-accent-contrast',
  focus: '--bk-focus',
  knob: '--bk-accent-knob',
};

/** The least contrast of the white knob of a switch with the fill of a switch that is on: what white has on the honey of the brand, which is the least that a switch has had. */
export const KNOB_CONTRAST = 1.75;

const STEP = 0.0025;

/**
 * Moves the lightness of a colour, a step at a time, toward `direction` (up: 1, down: -1) until `holds` says that the colour will do: the colour as it is when it does. Hue and saturation stay, so that it is still the
 * colour that was chosen, lighter or darker. The end of the walk is white or black, which every use of this holds for.
 */
function walk(base: string, direction: 1 | -1, holds: (colour: string) => boolean): string {
  const start = toHsl(toRgb(base));
  let candidate = base;
  for (let steps = 1; steps <= Math.ceil(1 / STEP) && !holds(candidate); steps += 1) {
    const lightness = Math.min(1, Math.max(0, start.lightness + direction * steps * STEP));
    candidate = toHex(fromHsl({ ...start, lightness }));
  }
  return candidate;
}

/** The text that is put on a fill: white or the ink, whichever is read better. */
export function inkOn(fill: string): string {
  return contrastRatio('#ffffff', fill) >= contrastRatio(ACCENT_INK, fill) ? '#ffffff' : ACCENT_INK;
}

/**
 * The colours that an accent gives the interface in a theme, the base colour made lighter in the dark theme and darker in the light one, and only as far as each use needs: the fill holds 3:1 with the
 * surface (it shows a state that no word says) and 5:1 with the text on it; the colour of text and icons holds 4.5:1 on the surface, on the hardest background that it is drawn on and on the strongest tint of
 * the fill; the ring of the focus is that colour; the knob of a switch is white, or dark where white would not show on the fill. A base that holds is not moved. `base` is a colour as it is kept (`normalizeHex`).
 */
export function deriveAccent(base: string, theme: Theme): AccentTokens {
  const surface = SURFACES[theme];
  const direction = theme === 'dark' ? 1 : -1;
  const accent = walk(
    base,
    direction,
    (fill) =>
      contrastRatio(fill, surface) >= FILL_CONTRAST &&
      contrastRatio(inkOn(fill), fill) >= INK_CONTRAST,
  );
  const hardest = paintedOver(
    HARDEST_BACKGROUNDS[theme].colour,
    HARDEST_BACKGROUNDS[theme].alpha,
    surface,
  );
  const tinted = paintedOver(accent, STRONGEST_TINT, surface);
  // The hardest background is harder than the surface itself for text of this colour (lighter than it in the dark theme, darker in the light one): what holds on it holds on the surface.
  const accentText = walk(base, direction, (text) =>
    [hardest, tinted].every((behind) => contrastRatio(text, behind) >= TEXT_CONTRAST),
  );
  const knob = contrastRatio('#ffffff', accent) >= KNOB_CONTRAST ? '#ffffff' : ACCENT_INK;
  return { accent, accentText, accentContrast: inkOn(accent), focus: accentText, knob };
}

/**
 * The tokens to put on a window for a base colour and a theme, or null when the stylesheet already holds them: the honey of the brand is what the tokens are written with, and a window that has it is left as it is,
 * so that nobody who never chose a colour sees a change.
 */
export function accentTokens(hex: string, theme: Theme): AccentTokens | null {
  const base = normalizeHex(hex);
  if (base === null || base === DEFAULT_ACCENT_HEX) return null;
  return deriveAccent(base, theme);
}

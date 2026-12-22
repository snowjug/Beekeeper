import {
  contrastRatio,
  HARDEST_BACKGROUNDS,
  HEX_COLOUR,
  paintedOver,
  STRONGEST_TINT,
  SURFACES,
  type AccentTokens,
  type Theme,
} from '@shared/appearance/accent';

/** What `filter: brightness(1.05)` of a hover does to a fill. */
export const brightened = (hex: string): string => {
  const value = Number.parseInt(hex.slice(1), 16);
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) =>
    Math.min(255, Math.round(channel * 1.05)),
  );
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
};

/** Every contrast that a use of the accent is held to, for a base colour in a theme: what each use falls short of, named by the use; nothing when all hold. The least ratios are written out here, and not taken from the module, so that they are checked. */
export function shortfalls(base: string, theme: Theme, tokens: AccentTokens): string[] {
  const surface = SURFACES[theme];
  const hardest = paintedOver(
    HARDEST_BACKGROUNDS[theme].colour,
    HARDEST_BACKGROUNDS[theme].alpha,
    surface,
  );
  const tinted = paintedOver(tokens.accent, STRONGEST_TINT, surface);
  const checks: Array<[string, number, number]> = [
    ['the fill on the surface', contrastRatio(tokens.accent, surface), 3],
    ['the text on the fill', contrastRatio(tokens.accentContrast, tokens.accent), 5],
    [
      'the text on the fill when it is hovered',
      contrastRatio(tokens.accentContrast, brightened(tokens.accent)),
      4.5,
    ],
    ['the accent as text on the surface', contrastRatio(tokens.accentText, surface), 4.5],
    [
      'the accent as text on a raised or sunken background',
      contrastRatio(tokens.accentText, hardest),
      4.5,
    ],
    ['the accent as text on a tint of the fill', contrastRatio(tokens.accentText, tinted), 4.5],
    ['the ring of the focus on the surface', contrastRatio(tokens.focus, surface), 3],
    ['the knob of a switch on the fill', contrastRatio(tokens.knob, tokens.accent), 1.75],
  ];
  const found = checks
    .filter(([, ratio, least]) => ratio < least)
    .map(
      ([use, ratio, least]) =>
        `${base}, ${theme} theme: ${use} is ${ratio.toFixed(2)}:1, not ${String(least)}:1`,
    );
  for (const name of Object.keys(tokens) as Array<keyof AccentTokens>) {
    if (!HEX_COLOUR.test(tokens[name])) {
      found.push(`${base}: ${name} is not a colour: ${tokens[name]}`);
    }
  }
  return found;
}

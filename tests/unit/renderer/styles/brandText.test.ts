import { describe, expect, it } from 'vitest';
import { colourOf, DARK, INDEX, LIGHT, ROOT } from './tokens';

const channels = (hex: string): [number, number, number] => {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

const luminance = (rgb: readonly number[]): number => {
  const [r = 0, g = 0, b = 0] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (one: readonly number[], other: readonly number[]): number => {
  const [high, low] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
};

/** The least contrast, with a surface, of any colour along the gradient of the stops: it is drawn from one stop to the next. */
function leastContrast(stops: readonly string[], surface: string): number {
  let least = Infinity;
  for (let at = 0; at < stops.length - 1; at += 1) {
    const from = channels(stops[at] ?? '#000000');
    const to = channels(stops[at + 1] ?? '#000000');
    for (let step = 0; step <= 20; step += 1) {
      const mixed = from.map(
        (channel, index) => channel + ((to[index] ?? 0) - channel) * (step / 20),
      );
      least = Math.min(least, contrast(mixed.map(Math.round), channels(surface)));
    }
  }
  return least;
}

const STOPS = [1, 2, 3, 4].map((n) => `--bk-brand-text-${String(n)}`);

// c-ui 092516 F2 (P1): the gradient of the brand was the colour of text in both themes, and its bright stops hold 1.8:1 (honey) and 2.3:1 (cyan) on a light surface: the result of the calculator was 2.16:1 at its worst, below
// the 3:1 of large text, and the About title and the headings of the tour are written with it too.
describe('the gradient of the brand as the colour of text', () => {
  it('holds AA on the solid surface of the light theme along its whole run', () => {
    const stops = STOPS.map((name) => colourOf(LIGHT, name));
    const surface = colourOf(LIGHT, '--bk-surface-solid');
    expect(leastContrast(stops, surface)).toBeGreaterThanOrEqual(4.5);
  });

  it('holds the 3:1 of large text, which is all that it is written for, on the solid surface of the dark theme', () => {
    const stops = STOPS.map((name) => colourOf(DARK, name));
    const surface = colourOf(DARK, '--bk-surface-solid');
    expect(leastContrast(stops, surface)).toBeGreaterThanOrEqual(3);
  });

  it('is not the bright stops of the brand on a light surface: they are what the light theme leaves behind', () => {
    const bright = ['--bk-honey', '--bk-coral', '--bk-violet', '--bk-cyan'].map((name) =>
      colourOf(ROOT, name),
    );
    const surface = colourOf(LIGHT, '--bk-surface-solid');
    expect(leastContrast(bright, surface)).toBeLessThan(3);
    expect(STOPS.map((name) => colourOf(LIGHT, name))).not.toEqual(bright);
  });

  it('is what the text of the brand is painted with, and not the brand colours themselves', () => {
    const start = INDEX.indexOf('.bk-brand-text {');
    const painted = INDEX.slice(start, INDEX.indexOf('}', start));
    for (const name of STOPS) expect(painted).toContain(`var(${name})`);
    expect(painted).not.toMatch(/var\(--bk-(honey|coral|violet|cyan)\)/);
  });
});

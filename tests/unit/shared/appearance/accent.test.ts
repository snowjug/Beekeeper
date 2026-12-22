import { describe, expect, it } from 'vitest';
import { shortfalls } from './support';
import {
  ACCENT_CHOICES,
  ACCENT_INK,
  ACCENT_PRESET_IDS,
  ACCENT_PRESETS,
  ACCENT_PROPERTIES,
  accentHex,
  accentTokens,
  contrastRatio,
  DEFAULT_ACCENT_HEX,
  DEFAULT_CUSTOM_ACCENT,
  deriveAccent,
  HEX_COLOUR,
  inkOn,
  KNOB_CONTRAST,
  luminance,
  normalizeHex,
  paintedOver,
  type Theme,
} from '@shared/appearance/accent';

const THEMES: readonly Theme[] = ['dark', 'light'];

describe('the colours that are offered', () => {
  it('are the eight of the palette and the one that the user types, with the honey of the brand first', () => {
    expect(ACCENT_PRESET_IDS).toEqual([
      'honey',
      'coral',
      'violet',
      'cyan',
      'blue',
      'green',
      'pink',
      'graphite',
    ]);
    expect(ACCENT_CHOICES).toEqual([...ACCENT_PRESET_IDS, 'custom']);
    expect(ACCENT_PRESETS.honey.hex).toBe(DEFAULT_ACCENT_HEX);
    expect(DEFAULT_ACCENT_HEX).toBe('#ffb300');
  });

  it('each have a name that a person reads and a colour in the form that is kept, and no two are alike', () => {
    const labels = new Set<string>();
    const colours = new Set<string>();
    for (const id of ACCENT_PRESET_IDS) {
      const { label, hex } = ACCENT_PRESETS[id];
      expect(label.trim().length, id).toBeGreaterThan(0);
      expect(HEX_COLOUR.test(hex), id).toBe(true);
      labels.add(label);
      colours.add(hex);
    }
    expect(labels.size).toBe(ACCENT_PRESET_IDS.length);
    expect(colours.size).toBe(ACCENT_PRESET_IDS.length);
    expect(HEX_COLOUR.test(DEFAULT_CUSTOM_ACCENT)).toBe(true);
  });

  it('hold the contrast that each use of an accent needs, in both themes: the fill, the text on it, the accent as text and the ring of the focus', () => {
    const failures = THEMES.flatMap((theme) =>
      ACCENT_PRESET_IDS.flatMap((id) => {
        const { hex } = ACCENT_PRESETS[id];
        return shortfalls(hex, theme, deriveAccent(hex, theme));
      }),
    );
    expect(failures).toEqual([]);
  });
});

describe('a colour that a person types', () => {
  it.each([
    ['#FFB300', '#ffb300'],
    ['ffb300', '#ffb300'],
    ['#fb0', '#ffbb00'],
    ['FB0', '#ffbb00'],
    ['  #AbCdEf  ', '#abcdef'],
    ['#000000', '#000000'],
  ])('"%s" is kept as %s', (typed, kept) => {
    expect(normalizeHex(typed)).toBe(kept);
  });

  it.each([
    '',
    '#',
    '#12',
    '#1234',
    '#12345',
    '#1234567',
    '#ggg',
    '#ffb30g',
    'red',
    'rgb(255, 179, 0)',
    '#ffb300; color: red',
    'url(x)',
    '#ffb300\n#000000',
    '##ffb300',
    '#ffb 300',
  ])('"%s" is no colour', (typed) => {
    expect(normalizeHex(typed)).toBeNull();
  });

  it('is the base of a custom choice, and the honey of the brand when it is not a colour', () => {
    expect(accentHex('custom', '#1A2B3C')).toBe('#1a2b3c');
    expect(accentHex('custom', 'abc')).toBe('#aabbcc');
    expect(accentHex('custom', 'nonsense')).toBe(DEFAULT_ACCENT_HEX);
    expect(accentHex('custom', '')).toBe(DEFAULT_ACCENT_HEX);
    expect(accentHex('coral', '#000000')).toBe(ACCENT_PRESETS.coral.hex);
  });
});

describe('contrast', () => {
  it('is what WCAG 2 says: 21:1 for black and white, 1:1 for a colour with itself, and the same either way round', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#7c4dff', '#7c4dff')).toBe(1);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
    expect(contrastRatio('#ffffff', '#777777')).toBe(contrastRatio('#777777', '#ffffff'));
    expect(luminance('#ffffff')).toBeCloseTo(1, 5);
    expect(luminance('#000000')).toBe(0);
    // The darkest channels are scaled by a line and not by the power: 10 of 255 is 0.003035 of the light, and a channel of 11 is on the power.
    expect(luminance('#0a0a0a')).toBeCloseTo(0.003035, 6);
    expect(luminance('#0b0b0b')).toBeCloseTo(0.003347, 6);
  });

  it('is painted over a colour by mixing the channels as the screen does', () => {
    expect(paintedOver('#ffffff', 0, '#101010')).toBe('#101010');
    expect(paintedOver('#ffffff', 1, '#101010')).toBe('#ffffff');
    expect(paintedOver('#ffffff', 0.5, '#000000')).toBe('#808080');
    expect(paintedOver('#ff0000', 0.15, '#1b1b21')).toBe('#3d171c');
  });

  it('picks the text that is read better on a fill', () => {
    expect(inkOn('#ffffff')).toBe(ACCENT_INK);
    expect(inkOn('#ffb300')).toBe(ACCENT_INK);
    expect(inkOn('#000000')).toBe('#ffffff');
    expect(inkOn('#1a237e')).toBe('#ffffff');
  });
});

describe('the colours that an accent gives a theme', () => {
  it('are lighter than the base in the dark theme, and darker in the light one, and never the other way', () => {
    for (const id of ACCENT_PRESET_IDS) {
      const { hex } = ACCENT_PRESETS[id];
      expect(luminance(deriveAccent(hex, 'dark').accentText), id).toBeGreaterThanOrEqual(
        luminance(hex),
      );
      expect(luminance(deriveAccent(hex, 'dark').accent), id).toBeGreaterThanOrEqual(
        luminance(hex),
      );
      expect(luminance(deriveAccent(hex, 'light').accentText), id).toBeLessThanOrEqual(
        luminance(hex),
      );
      expect(luminance(deriveAccent(hex, 'light').accent), id).toBeLessThanOrEqual(luminance(hex));
    }
  });

  it('leave a base that holds as it is: the fill of a colour that is bright enough in the dark theme, and the text of one that is dark enough in the light one', () => {
    // 'blue' holds 3:1 and 5:1 as a fill in the dark theme, and nothing more is asked of it there.
    expect(deriveAccent('#7aa7ff', 'dark').accent).toBe('#7aa7ff');
    expect(deriveAccent('#0b3d91', 'light').accent).toBe('#0b3d91');
    expect(deriveAccent('#0b3d91', 'light').accentText).toBe('#0b3d91');
  });

  it('move a base that does not hold only as far as it takes, and keep its hue', () => {
    const light = deriveAccent('#00bcd4', 'light');
    expect(light.accent).not.toBe('#00bcd4');
    // The same colour, darker: the channels keep their order.
    const [red, green, blue] = [
      light.accent.slice(1, 3),
      light.accent.slice(3, 5),
      light.accent.slice(5, 7),
    ].map((pair) => Number.parseInt(pair, 16));
    expect(red).toBeLessThan(green ?? 0);
    expect(green ?? 0).toBeLessThanOrEqual(blue ?? 0);
    // A step less would not hold: the walk stops at the first colour that does.
    expect(shortfalls('#00bcd4', 'light', light)).toEqual([]);
  });

  it('hold for the extremes: black, white and greys, in both themes', () => {
    const colours = [
      '#000000',
      '#ffffff',
      '#808080',
      '#777777',
      '#1b1b21',
      '#fafafc',
      '#ff0000',
      '#00ff00',
      '#0000ff',
    ];
    const failures = THEMES.flatMap((theme) =>
      colours.flatMap((hex) => shortfalls(hex, theme, deriveAccent(hex, theme))),
    );
    expect(failures).toEqual([]);
  });

  it('set the five properties of the tokens, and no others', () => {
    expect(ACCENT_PROPERTIES).toEqual({
      accent: '--bk-accent',
      accentText: '--bk-accent-text',
      accentContrast: '--bk-accent-contrast',
      focus: '--bk-focus',
      knob: '--bk-accent-knob',
    });
    expect(Object.keys(deriveAccent('#ff5a5f', 'dark')).sort()).toEqual(
      Object.keys(ACCENT_PROPERTIES).sort(),
    );
  });

  it('keep the knob of a switch white where white shows on the fill as well as on the honey of the brand, and make it dark where it would not', () => {
    expect(contrastRatio('#ffffff', '#ffb300')).toBeGreaterThanOrEqual(KNOB_CONTRAST);
    for (const theme of THEMES) {
      for (const id of ACCENT_PRESET_IDS) {
        if (id === 'honey') continue;
        expect(deriveAccent(ACCENT_PRESETS[id].hex, theme).knob, `${id} ${theme}`).toBe('#ffffff');
      }
    }
    // A colour that is nearly white, or yellow, in the dark theme: a white knob would be lost in it.
    for (const hex of ['#ffffff', '#ffff00', '#f0f0ff']) {
      expect(deriveAccent(hex, 'dark').knob, hex).toBe(ACCENT_INK);
    }
    // In the light theme the fill is darkened until it stands on the white page, and a white knob shows on it.
    for (const hex of ['#ffffff', '#ffff00', '#f0f0ff']) {
      expect(deriveAccent(hex, 'light').knob, hex).toBe('#ffffff');
    }
  });

  it('give the ring of the focus the colour of the accent as text, which holds more than the 3:1 that a ring needs', () => {
    for (const theme of THEMES) {
      for (const hex of ['#ff5a5f', '#2ea96b', '#8a94a6', '#000000', '#ffffff']) {
        const tokens = deriveAccent(hex, theme);
        expect(tokens.focus, `${hex} in the ${theme} theme`).toBe(tokens.accentText);
      }
    }
  });

  it('keep a grey grey: no hue is made up for a colour that has none, in either theme', () => {
    for (const theme of THEMES) {
      for (const grey of ['#808080', '#777777', '#555555', '#bbbbbb']) {
        const tokens = deriveAccent(grey, theme);
        for (const colour of [tokens.accent, tokens.accentText]) {
          const [red, green, blue] = [1, 3, 5].map((at) => colour.slice(at, at + 2));
          expect([green, blue], `${grey} became ${colour} in the ${theme} theme`).toEqual([
            red,
            red,
          ]);
        }
      }
    }
  });
});

describe('what a window is given for a colour', () => {
  it('is nothing for the honey of the brand, which the stylesheet already holds, however it is written', () => {
    for (const theme of THEMES) {
      expect(accentTokens('#ffb300', theme)).toBeNull();
      expect(accentTokens('#FFB300', theme)).toBeNull();
      expect(accentTokens('ffb300', theme)).toBeNull();
    }
  });

  it('is nothing for what is not a colour: the window keeps what it has', () => {
    for (const bad of ['', 'nonsense', '#12', 'red; background: url(x)']) {
      expect(accentTokens(bad, 'dark'), bad).toBeNull();
    }
  });

  it('is the tokens of the theme for any other colour', () => {
    expect(accentTokens('#FF5A5F', 'dark')).toEqual(deriveAccent('#ff5a5f', 'dark'));
    expect(accentTokens('#ff5a5f', 'light')).toEqual(deriveAccent('#ff5a5f', 'light'));
    expect(accentTokens('#ff5a5f', 'light')).not.toEqual(accentTokens('#ff5a5f', 'dark'));
  });
});

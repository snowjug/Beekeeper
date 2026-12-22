import { describe, expect, it } from 'vitest';
import { colourOf, DARK, INDEX, interfaceFiles, LIGHT, overlayOf, ROOT, TOKENS } from './tokens';
import {
  ACCENT_PROPERTIES,
  DEFAULT_ACCENT_HEX,
  HARDEST_BACKGROUNDS,
  STRONGEST_TINT,
  SURFACES,
  type Theme,
} from '@shared/appearance/accent';

const BLOCKS: Record<Theme, Map<string, string>> = { dark: DARK, light: LIGHT };

describe('the accent and the stylesheet of the tokens', () => {
  it.each(['dark', 'light'] as const)(
    'are made for the same solid surface in the %s theme',
    (theme) => {
      expect(SURFACES[theme]).toBe(colourOf(BLOCKS[theme], '--bk-surface-solid'));
    },
  );

  it('are made for the same raised and sunken backgrounds: white at 10 percent in the dark theme, dark at 6 percent in the light one', () => {
    expect(HARDEST_BACKGROUNDS.dark).toEqual(overlayOf(DARK, '--bk-surface-raised-hover'));
    expect(HARDEST_BACKGROUNDS.light).toEqual(overlayOf(LIGHT, '--bk-surface-sunken'));
  });

  it('start from the honey of the brand: it is what the fill of the tokens is in both themes, and a window that has no other accent is left with it', () => {
    expect(colourOf(DARK, '--bk-accent')).toBe(DEFAULT_ACCENT_HEX);
    expect(colourOf(LIGHT, '--bk-accent')).toBe(DEFAULT_ACCENT_HEX);
    expect(colourOf(ROOT, '--bk-honey')).toBe(DEFAULT_ACCENT_HEX);
  });

  it('set, in both themes, each of the four properties that an accent replaces, and the interface is painted with them', () => {
    for (const name of Object.values(ACCENT_PROPERTIES)) {
      expect(DARK.has(name), `${name} in the dark theme`).toBe(true);
      expect(LIGHT.has(name), `${name} in the light theme`).toBe(true);
    }
    for (const name of ['accent', 'accent-text', 'accent-contrast', 'accent-knob']) {
      expect(INDEX).toContain(`--color-${name}: var(--bk-${name});`);
    }
    expect(INDEX).toContain('var(--bk-focus)');
  });

  it('are not painted over by a colour that the tokens write twice: nothing but the properties of the accent holds it', () => {
    const others = [...DARK.entries(), ...LIGHT.entries()].filter(
      ([name, value]) =>
        !Object.values(ACCENT_PROPERTIES).includes(name) && /var\(--bk-(accent|focus)/.test(value),
    );
    expect(others).toEqual([]);
    expect(TOKENS).not.toMatch(/--bk-accent-[a-z]*-[a-z]*/);
  });

  it('are made for the strongest tint of the accent that text of the accent is drawn on: no class of the interface has the accent as text with a stronger tint of it behind', () => {
    const strongest = Math.round(STRONGEST_TINT * 100);
    const found: string[] = [];
    for (const { path, text } of interfaceFiles()) {
      for (const literal of text.matchAll(/(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
        const classes = literal[2] ?? '';
        if (!/\btext-accent-text\b/.test(classes)) continue;
        for (const tint of classes.matchAll(/\bbg-accent\/(\d+)\b/g)) {
          if (Number(tint[1]) > strongest) found.push(`${path}: ${classes}`);
        }
      }
    }
    expect(found).toEqual([]);
    // The tint that the module is made for is one that is used: it is not a number that nothing has.
    const used = interfaceFiles().some(({ text }) =>
      text.includes(`bg-accent/${String(strongest)}`),
    );
    expect(used).toBe(true);
  });
});

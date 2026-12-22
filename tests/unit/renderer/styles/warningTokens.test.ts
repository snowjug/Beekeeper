import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { colourOf, DARK, INDEX, interfaceFiles, LIGHT } from './tokens';
import { contrastRatio, SURFACES } from '@shared/appearance/accent';

const SOURCES = join(process.cwd(), 'src/renderer');

describe('the colour of a warning, which an accent of the user never changes', () => {
  it('is amber in both themes, the very colours that the accent has until another is chosen, and is not made of the accent', () => {
    expect(colourOf(DARK, '--bk-warning')).toBe('#ffb300');
    expect(colourOf(DARK, '--bk-warning-text')).toBe('#ffc640');
    expect(colourOf(LIGHT, '--bk-warning')).toBe('#ffb300');
    expect(colourOf(LIGHT, '--bk-warning-text')).toBe('#8a5a00');
    for (const theme of [DARK, LIGHT]) {
      expect(theme.get('--bk-warning')).not.toMatch(/var\(/);
      expect(theme.get('--bk-warning-text')).not.toMatch(/var\(/);
    }
  });

  it('holds the contrast of text on the solid surface of each theme, and is a colour of the classes of the interface', () => {
    expect(
      contrastRatio(colourOf(DARK, '--bk-warning-text'), SURFACES.dark),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(colourOf(LIGHT, '--bk-warning-text'), SURFACES.light),
    ).toBeGreaterThanOrEqual(4.5);
    expect(INDEX).toContain('--color-warning: var(--bk-warning);');
    expect(INDEX).toContain('--color-warning-text: var(--bk-warning-text);');
  });

  it('is what every warning, refusal and alert of the interface is painted with: none of them takes the accent', () => {
    const tones = /^\s*(?:warning|warn|refused|denied)\s*:.*\baccent(?:-text|-contrast)?\b/;
    const found: string[] = [];
    for (const { path, text } of interfaceFiles()) {
      text.split('\n').forEach((line, index) => {
        if (tones.test(line)) found.push(`${path}:${String(index + 1)}: ${line.trim()}`);
      });
      for (const alert of text.matchAll(/role="alert"[^>]*>/g)) {
        if (/\baccent-/.test(alert[0])) found.push(`${path}: an alert painted with the accent`);
      }
    }
    expect(found).toEqual([]);
  });

  it('is what the notice that the screen is in use is painted with', () => {
    const text = readFileSync(join(SOURCES, 'assistant/cards/tasks.tsx'), 'utf8');
    const paint =
      /className="([^"]*)"\s*>\s*<Icon name="screenshot"[^>]*\/>\s*Using your screen/.exec(text);
    expect(paint?.[1]).toContain('text-warning-text');
    expect(paint?.[1]).not.toContain('accent');
  });
});

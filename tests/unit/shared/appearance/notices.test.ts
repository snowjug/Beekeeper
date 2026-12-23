import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrastRatio, paintedOver } from '@shared/appearance/accent';

// c-ui 021348 F1: a notice is written in the colour of its tone on a tint of the same colour, and its small text needs 4.5:1 there.

const css = readFileSync(resolve('src/renderer/styles/tokens.css'), 'utf8');
const light = css.slice(css.indexOf("[data-theme='light'] {"));
const token = (name: string): string =>
  new RegExp(`${name}: (#[0-9a-f]{6});`).exec(light)?.[1] ?? '';

describe('the notices of the light theme', () => {
  it.each([
    ['good', '--bk-success', '--bk-success', 0.12],
    // A pill is tinted a little more than a notice (c-ui 070531 F1).
    ['good pill', '--bk-success', '--bk-success', 0.15],
    ['warning', '--bk-warning-text', '--bk-warning', 0.15],
    ['bad', '--bk-danger', '--bk-danger', 0.12],
  ])('holds 4.5:1 for the %s text on its own tint over the page', (_tone, text, tint, alpha) => {
    const behind = paintedOver(token(tint), alpha, token('--bk-surface-solid'));
    expect(contrastRatio(token(text), behind)).toBeGreaterThanOrEqual(4.5);
  });
});

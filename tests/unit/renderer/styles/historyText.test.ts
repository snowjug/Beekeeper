import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from '@shared/appearance/accent';
import { DARK, LIGHT, overlayOf } from './tokens';

const source = (name: string): string =>
  readFileSync(join(process.cwd(), 'src/renderer/assistant', name), 'utf8');

/** What a see-through colour looks like over an opaque one. */
function over({ colour, alpha }: { colour: string; alpha: number }, below: string): string {
  const channel = (hex: string, at: number): number => parseInt(hex.slice(at, at + 2), 16);
  return `#${[1, 3, 5]
    .map((at) => Math.round(channel(colour, at) * alpha + channel(below, at) * (1 - alpha)))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')}`;
}

// The bar is see-through: whatever is behind it shows, so its small words are held over a black and a white desktop.
describe('the small words of the timeline of the history (c-ui 024444 F2)', () => {
  it.each([
    ['dark', DARK],
    ['light', LIGHT],
  ])('hold 4.5:1 in the %s theme over any desktop, muted', (_name, theme) => {
    for (const desktop of ['#000000', '#ffffff']) {
      const surface = over(overlayOf(theme, '--bk-surface'), desktop);
      const words = over(overlayOf(theme, '--bk-text-muted'), surface);
      expect(contrastRatio(words, surface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('are painted muted: the count of the requests, and the times of each conversation', () => {
    const count = /role="status" aria-live="polite" className="([^"]*)"/.exec(
      source('HistoryPanel.tsx'),
    );
    const meta = /className="(flex flex-wrap items-center gap-x-2 [^"]*)"/.exec(
      source('history/ConversationGroup.tsx'),
    );
    for (const classes of [count?.[1], meta?.[1]]) {
      expect(classes?.split(' ')).toContain('text-fg-muted');
    }
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BrandMark } from '@renderer/components/BrandMark';

const widthOf = (url: string): number =>
  readFileSync(join(process.cwd(), url.replace(/^\//, ''))).readUInt32BE(16);

describe('the logo in a title bar', () => {
  it.each([1, 1.25, 1.5, 2, 2.5, 3, 3.5])(
    'has as many pixels as a display at %sx shows (c-adv 145301 F3)',
    (scale) => {
      const { container } = render(<BrandMark size={18} />);
      const candidates = (container.querySelector('img')?.getAttribute('srcset') ?? '')
        .split(', ')
        .map((candidate) => candidate.split(' '))
        .map(([url = '', x = '']) => ({ url, density: Number.parseFloat(x) }));
      const chosen = candidates.find((candidate) => candidate.density >= scale);
      expect(widthOf(chosen?.url ?? '')).toBeGreaterThanOrEqual(18 * scale);
    },
  );
});

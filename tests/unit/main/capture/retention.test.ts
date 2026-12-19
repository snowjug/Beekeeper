/**
 * PRIVACY.md says how long a screenshot stays in memory. The three places that hold one (the Circle to Search overlay,
 * the Capture Studio window and a pin) free it when they close and by no clock, so the document promises exactly that:
 * a limit in minutes, hours or days would be a promise that nothing keeps. The lifecycle tests in
 * circle/service.test.ts, studio/controller.test.ts and studio/pins.test.ts hold the code to "until it closes".
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PRIVACY = readFileSync(resolve(__dirname, '..', '..', '..', '..', 'PRIVACY.md'), 'utf8');

function rowOf(feature: string): string {
  const row = PRIVACY.split('\n').find((line) => line.startsWith(`| ${feature} `));
  if (row === undefined) throw new Error(`PRIVACY.md has no row for "${feature}"`);
  return row;
}

describe.each(['Screenshots for Circle to Search', 'Capture Studio screenshots'])(
  'the PRIVACY.md row "%s"',
  (feature) => {
    const row = rowOf(feature);

    it('says that the picture is kept while its window is open and freed when it closes', () => {
      expect(row).toMatch(/for as long as/);
      expect(row).toMatch(/freed|frees/);
    });

    it('promises no limit in seconds, minutes, hours or days', () => {
      expect(row).not.toMatch(/\bat (?:the latest|most)\b/i);
      expect(row).not.toMatch(/\b\d+\s*(?:seconds?|minutes?|hours?|days?)\b/i);
    });
  },
);

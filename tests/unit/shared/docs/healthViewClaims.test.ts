import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (name: string): string =>
  readFileSync(join(process.cwd(), name), 'utf8').replace(/\r\n/g, '\n');

// c-docs 011016 F1: main keeps the last health check for half an hour, so no release note of the view may promise that nothing is kept.
describe('what the release notes say of the health view of the PC doctor', () => {
  it('do not say that nothing is kept', () => {
    const entries = read('CHANGELOG.md')
      .split(/\n(?=- |#)/)
      .filter((part) => part.includes('Health now'));
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.filter((part) => /nothing is kept/i.test(part))).toEqual([]);
  });
});

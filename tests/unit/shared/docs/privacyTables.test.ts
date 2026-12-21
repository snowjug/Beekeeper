import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The tables of PRIVACY.md: each as the first cell of every row that has one, with the heading that stands over it. */
function tablesOf(text: string): Array<{ heading: string; keys: string[] }> {
  const tables: Array<{ heading: string; keys: string[] }> = [];
  let heading = '';
  let current: { heading: string; keys: string[] } | null = null;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('#')) heading = line.replace(/^#+\s*/, '');
    if (!line.startsWith('|')) {
      current = null;
      continue;
    }
    if (current === null) {
      current = { heading, keys: [] };
      tables.push(current);
      // The header row and the rule under it are not rows of the table.
      continue;
    }
    const first = (line.split('|')[1] ?? '').trim();
    if (first !== '' && !/^:?-+:?$/.test(first)) current.keys.push(first);
  }
  return tables;
}

// c-docs F1: a row of the table that says what stays on this PC was kept twice, once with the network figures of the PC doctor and once without, so that a reader who stopped at the
// second was told less than is true. A row whose first cell is another row's is a row that was meant to replace it.
describe('the tables of PRIVACY.md', () => {
  const text = readFileSync(join(process.cwd(), 'PRIVACY.md'), 'utf8');

  it('have the same first cell only once each', () => {
    const tables = tablesOf(text);
    expect(tables.length).toBeGreaterThanOrEqual(2);
    for (const table of tables) {
      const seen = new Set<string>();
      const twice = table.keys.filter((key) => {
        const was = seen.has(key);
        seen.add(key);
        return was;
      });
      expect(twice, `under "${table.heading}"`).toEqual([]);
    }
  });

  it('tell what the PC doctor keeps in one row, with the network figures in it', () => {
    const tables = tablesOf(text);
    const rows = tables
      .flatMap((table) => table.keys)
      .filter((key) => key.startsWith('What the PC doctor read'));
    expect(rows).toEqual(['What the PC doctor read (optional)']);
    expect(text).toMatch(/for a check of the network, which kinds of adapter/);
  });
});

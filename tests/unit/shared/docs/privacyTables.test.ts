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

// c-docs 010204 F1 (P0): the workflows were said never to be sent to a language model, and "Work it out…" gives one to the models of a task, with the words of its notes and its addresses.
describe('what PRIVACY.md says of a workflow and the language models', () => {
  const text = readFileSync(join(process.cwd(), 'PRIVACY.md'), 'utf8').replace(/\r\n/g, '\n');
  const from = text.indexOf('Workflows are yours too');
  const section = text.slice(from, text.indexOf('\n#', from)).replace(/\s+/g, ' ');

  it('keeps the claim that no model is sent a workflow to Run', () => {
    expect(from).toBeGreaterThan(0);
    expect(section).toContain('**Run** asks no language model and sends a workflow to none');
    expect(section).not.toContain('none is sent one');
  });

  it('says what Work it out sends, where it goes and what keeps it on this PC', () => {
    const adaptation = section.slice(section.indexOf('**Work it out…**'));
    expect(section).toContain('**Work it out…**');
    expect(adaptation).toContain('what it is for');
    expect(adaptation).toContain('the text of a note, an address');
    expect(adaptation).toContain('With a model in the cloud they leave this PC');
    expect(adaptation).toContain('"Keep questions on this PC" keeps them here');
    expect(adaptation).toContain('audit log');
    expect(adaptation).toContain('only a label');
    expect(adaptation).not.toContain('first 200');
  });
});

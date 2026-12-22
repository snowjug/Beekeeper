import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchesName, parseFileQuery } from '@shared/hive/tools/fileQuery';
import { allCommands, createCommandEngine } from '@main/commands';
import { NOW, parseContext } from '../helpers';

/**
 * The checklist of docs/WINDOWS-VERIFICATION.md tells a person what to type in the bar. A phrase that the bar does not take for what the checklist says it is makes the checklist impossible to
 * follow, and what it expects can never be seen: so every phrase of the checklist for the file tools is tried here, through the engine of the commands, as the words that it says to type.
 */
const DOC = readFileSync(join(process.cwd(), 'docs', 'WINDOWS-VERIFICATION.md'), 'utf8');
const engine = createCommandEngine({ modules: allCommands });

/** The text of one `### ID: title` section of the checklist. */
function section(id: string): string {
  const start = DOC.indexOf(`### ${id}:`);
  if (start === -1) throw new Error(`no section ${id}`);
  const next = DOC.indexOf('\n### ', start + 5);
  const end = DOC.indexOf('\n## ', start + 5);
  return DOC.slice(start, Math.min(...[next, end].filter((at) => at !== -1), DOC.length));
}

/** The words in code spans that stand for something to type, as the first words of the span say. */
const TYPED =
  /^(?:find|where are|locate|organi[sz]e|sort|tidy|clean up|rename|remove all duplicate|undo|put my files back)\b/;

/** What the checklist itself says is not read as the command that it looks like, or is for the Queen and not for the bar, or is a bare word that only means something after an answer. */
const NOT_FOR_THIS_TEST = new Set([
  'sort my music',
  'rename this file to "x"',
  'undo',
  'undo that',
  'find the budget files and tell me how many there are',
]);

const EXPECTED: readonly [RegExp, string][] = [
  [/\bduplicates?\b/, 'find-duplicates'],
  [/^(?:find|where are|locate)\b/, 'search-files'],
  [/^(?:organi[sz]e|sort|tidy|clean up)\b/, 'organize-files'],
  [/^rename\b/, 'rename-files'],
  [/^(?:undo|put my files back)\b/, 'undo-file-changes'],
];

function spansOf(id: string): string[] {
  const found = [...section(id).matchAll(/`([^`\n]+)`/g)].map((match) => match[1] ?? '');
  return found.filter((span) => TYPED.test(span) && !NOT_FOR_THIS_TEST.has(span));
}

describe.each(['TO-02', 'TO-06', 'TO-07', 'TO-08', 'TO-09'])(
  'the words that the checklist of %s says to type',
  (id) => {
    const spans = spansOf(id);

    it('has some', () => {
      expect(spans.length).toBeGreaterThan(0);
    });

    it.each([...new Set(spans)])('"%s" is the command that the checklist means', (span) => {
      const expected = EXPECTED.find(([pattern]) => pattern.test(span))?.[1];
      expect(engine.parse(span, parseContext())?.command.id, span).toBe(expected);
    });
  },
);

describe('what the checklist says of a bare "undo"', () => {
  it('does not tell to say a bare "undo" where nothing was said before it: after a restart, or after a long time', () => {
    for (const id of ['TO-06', 'TO-07']) {
      for (const line of section(id).split('\n')) {
        if (/start (?:Beekeeper|it) again/.test(line)) {
          expect(line, `${id}: ${line.slice(0, 80)}`).not.toMatch(/say `undo`/);
        }
      }
    }
  });
});

describe('the files that the checklist says to make', () => {
  it('has a PDF that the search of step 2 finds by its name: a word of the request is a word of the name, as it is typed', () => {
    const name = /A PDF called `([^`]+)`/.exec(section('TO-02'))?.[1];
    expect(name).toBeDefined();
    const query = parseFileQuery('PDFs about taxes from last month in my documents', NOW);
    expect(matchesName(query, name ?? '')).toBe(true);
  });
});

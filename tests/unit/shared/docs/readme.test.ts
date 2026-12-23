import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (...parts: string[]): string =>
  readFileSync(join(process.cwd(), ...parts), 'utf8').replace(/\r\n/g, '\n');

const README = read('README.md');
const ROADMAP = read('docs', 'ROADMAP.md');

/** What the README says that the download of the released version has: everything above The Hive. */
const SHIPPED = README.slice(0, README.indexOf('## \u{1f41d} The Hive'));

/** The status mark of a row of the roadmap. */
function statusOf(id: string): string {
  const row = ROADMAP.split('\n').find((line) => line.startsWith(`| ${id} `));
  const mark =
    row === undefined
      ? undefined
      : /\|\s*(\u2705|\u{1f9ea}|\u{1f7e1}|\u{1f51c})\s*\|/u.exec(row)?.[1];
  if (mark === undefined) throw new Error(`The roadmap has no row ${id}`);
  return mark;
}

/**
 * Features of rows that are built and not shipped (the words that the docs use for each: a README that has them above The Hive
 * would tell the download that has none of them that it has). Once a row is shipped, the README may tell its feature.
 */
const FEATURES: ReadonlyArray<readonly [id: string, what: string, words: RegExp]> = [
  [
    'LV-01',
    'a wake phrase of your own',
    /your own (wake )?phrase|own wake phrase|custom (wake )?phrase/i,
  ],
  [
    'LV-02',
    'interrupting an answer by talking over it',
    /interrupt by talking|talk(ing)? over (an|the|its) answer|barge-in/i,
  ],
  [
    'LV-03',
    'a conversation that goes on by itself',
    /continuous listening|conversation mode|speaker button/i,
  ],
  [
    'LV-06',
    'asking what a task is doing, and answering a question of a task by voice',
    /what are you doing|how is it going|answer by voice/i,
  ],
];

describe('the README, which says that everything above The Hive ships in the download', () => {
  it('says so, and has the part that it says it of', () => {
    expect(README).toContain('everything above [The Hive](#the-hive) ships in the download');
    expect(SHIPPED.length).toBeGreaterThan(5_000);
    expect(SHIPPED).not.toContain('## \u{1f41d} The Hive');
  });

  it.each(FEATURES.filter(([id]) => statusOf(id) !== '\u2705'))(
    '%s is not shipped, so that the part that is shipped does not tell %s',
    (_id, _what, words) => {
      expect(SHIPPED).not.toMatch(words);
    },
  );

  it('knows the rows that it is told by: each is in the roadmap', () => {
    for (const [id] of FEATURES)
      expect(['\u{1f9ea}', '\u{1f7e1}', '\u2705', '\u{1f51c}']).toContain(statusOf(id));
  });
});

// c-docs 010204 F2: LE-03 said that nothing is learned by watching you, while the recorder of LE-01 and LE-02 makes a workflow of what you do.
describe('what the roadmap says of learning by watching (LE-03)', () => {
  it('does not deny it while the recorder is built, and says what the recorder keeps and what it does not', () => {
    const row = ROADMAP.split('\n').find((one) => one.startsWith('| LE-03 ')) ?? '';
    expect(statusOf('LE-02')).not.toBe('\u{1f51c}');
    expect(row).not.toMatch(/nothing is learned by watching/i);
    expect(row).toContain('**Record what you do…**');
    expect(row).toContain('no clicks or typing');
  });

  it('does not say on UX-13 that there is no editor while the editor of LE-11 is built', () => {
    const row = ROADMAP.split('\n').find((one) => one.startsWith('| UX-13 ')) ?? '';
    expect(statusOf('LE-11')).not.toBe('\u{1f51c}');
    expect(row).toContain('LE-11');
    expect(row).not.toMatch(/there is no editor/i);
  });
});

// c-docs 060822 F1 [P0]: the README and the roadmap promised that no secret could be in a log, and a password made of plain words, with nothing that names it, is kept as it is typed.
describe('what the notices say that a log can hold', () => {
  const PRIVACY = read('PRIVACY.md');

  /** The one line of a document that begins with `start`. */
  const line = (document: string, start: string): string => {
    const found = document.split('\n').filter((one) => one.startsWith(start));
    if (found.length !== 1) throw new Error(`${found.length} lines begin with ${start}`);
    return found[0] as string;
  };

  it.each([
    ['the README, of the audit trail', line(README, '- **An audit trail and a kill switch.**')],
    ['the README, of the logs', line(README, '- **Logs** - ')],
    ['the roadmap, in GU-07', line(ROADMAP, '| GU-07 ')],
    ['the privacy notice, of the logs', line(PRIVACY, '| Logs (')],
    ['the privacy notice, of the audit log', line(PRIVACY, '| Guardian audit log (')],
  ])('says in %s that a password of plain words with no word that names it is kept', (_, text) => {
    expect(text).toMatch(
      /plain words with no word that names it\b[^.;]*?\bis (plain too, and is )?kept/,
    );
  });

  it('promises nowhere a log that holds no secret', () => {
    for (const document of [README, PRIVACY, ROADMAP]) {
      expect(document).not.toMatch(
        /no secret can be|keys are never in it|nobody thought of is never in it/i,
      );
    }
  });
});

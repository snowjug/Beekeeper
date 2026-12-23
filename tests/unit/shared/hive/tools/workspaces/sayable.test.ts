/**
 * The names that a workspace may have (TO-11): a name is what the person says to start it ("start my writing workspace"), so every name that is kept must be one that the words of the bar read back as that very
 * name, and a name that they cannot read back is refused where it is given (Settings, the capture of the bar) with the words that say which names are allowed. A workspace that was kept before there was such a
 * rule is still read from the file and still listed and deleted: the rule is for what is given now.
 *
 * The property is tried on names that a small seeded generator makes (the seed is told with every failure, so that the names can be made again): whatever the schema takes, each of the words that start a
 * workspace reads back as it.
 */
import { describe, expect, it } from 'vitest';
import { normalizeInput } from '@shared/assistant/normalize';
import { parseWorkspace } from '@shared/hive/tools/workspaces/grammar';
import { WorkspaceSchema, workspaceKey } from '@shared/hive/tools/workspaces/model';
import { SAYABLE_NAME_RULE, isSayable } from '@shared/hive/tools/workspaces/sayable';

const name = WorkspaceSchema.shape.name;
const accepted = (text: string): boolean => name.safeParse(text).success;

/** The words that start a workspace, in every way that the grammar has for it. */
const VERBS = ['start', 'open', 'launch', 'load', 'set up', 'switch to'];

/** What the bar reads of these words, as the command engine hands it to the grammar. */
const read = (words: string) => parseWorkspace(normalizeInput(words).text);

/**
 * The first words that start the workspace of this name and do not read back as it, or null when every way of saying it does: with "my" or "the" before it the name must read back as it is; without either a
 * name that begins with one of them loses it to the words, and the bar puts it back when it looks for the workspace ("my reading list" is looked for as "reading list", "my reading list" and "the reading list").
 */
function notReadBack(text: string): string | null {
  for (const verb of VERBS) {
    for (const before of ['my', 'the']) {
      const words = `${verb} ${before} ${text} workspace`;
      const parsed = read(words);
      if (parsed?.action !== 'start' || workspaceKey(parsed.name) !== workspaceKey(text)) {
        return words;
      }
    }
    const bare = `${verb} ${text} workspace`;
    const parsed = read(bare);
    const looked =
      parsed?.action === 'start' ? [parsed.name, `my ${parsed.name}`, `the ${parsed.name}`] : [];
    if (!looked.some((one) => workspaceKey(one) === workspaceKey(text))) return bare;
  }
  return null;
}

/** A generator whose numbers follow from its seed (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const WORDS = [
  'writing',
  'study',
  'reading list',
  'work',
  'play',
  'budget',
  'taxes',
  '2026',
  'café',
  'naïve',
  '日本語',
  'हिंदी',
  'c++',
  'c#',
  'node.js',
  'rock & roll',
  "o'brien",
  'a-b',
  'x',
  'y2k',
  // The words that the grammar keeps for itself.
  'my',
  'the',
  'a',
  'an',
  'new',
  'current',
  'called',
  'named',
  'workspace',
  'workspaces',
  'window',
  'windows',
  'app',
  'apps',
  'all',
  'any',
  'one',
  'it',
  'this',
  'that',
  'everything',
  'program',
  'programs',
  // What the bar cuts off the end of what it reads.
  'please',
  'thanks',
  'for me',
  'right now',
];
const MARKS = ['.', '+', '#', "'", '&', '-'];
const ODD = [
  '(',
  ')',
  ':',
  '/',
  '\\',
  ',',
  '!',
  '?',
  '@',
  '_',
  '"',
  '\u2019',
  '\u2018',
  '\u2013',
  '\u2014',
  '*',
  '<',
  '>',
  '|',
  ';',
  '[',
  ']',
  '{',
  '}',
  '=',
  '%',
  '$',
  '^',
  '~',
  '`',
  '\u2026',
  '\u200b',
  '\u0007',
  '\u202e',
  '\u{1f600}',
  '\ufb01',
  '\u0130',
  '\u00df',
  '\u03a3',
  '\uff21\uff22',
  '\u338f',
  '\u2460',
  '\u00a0',
  '\u3000',
  '\t',
  'e\u0301',
];
const LETTERS = 'abcdefghijklmnopqrstuvwxyz0123456789';

function candidate(random: () => number): string {
  const pick = (list: readonly string[]): string => list[Math.floor(random() * list.length)] ?? '';
  const parts: string[] = [];
  const count = 1 + Math.floor(random() * 4);
  for (let part = 0; part < count; part += 1) {
    const roll = random();
    if (roll < 0.5) parts.push(pick(WORDS));
    else if (roll < 0.65) {
      parts.push(
        Array.from({ length: 1 + Math.floor(random() * 8) }, () =>
          LETTERS.charAt(Math.floor(random() * LETTERS.length)),
        ).join(''),
      );
    } else if (roll < 0.75) parts.push(pick(MARKS) + pick(WORDS));
    else if (roll < 0.85) parts.push(pick(WORDS) + pick(MARKS));
    else if (roll < 0.95) parts.push(pick(WORDS) + pick(ODD) + pick(WORDS));
    else parts.push(pick(ODD));
  }
  return parts.join(pick([' ', ' ', ' ', '  ', '']));
}

describe('the names that a workspace may have', () => {
  it.each([
    'Writing',
    'writing desk',
    'My Writing',
    'The Office',
    'work & play',
    'c++',
    'C#',
    'Café',
    '\u0939\u093f\u0902\u0926\u0940',
    '\u65e5\u672c\u8a9e',
    'Node.js',
    "Bob's notes",
    'Plan B',
    '2026 taxes',
    'a-b',
    'x',
    'Thank you',
    'Right now',
    'Work.',
    'Tom \uff06 Jerry',
    '\uff57\uff52\uff49\uff54\uff49\uff4e\uff47',
    'work  client',
    'Everything open',
    'é'.repeat(40),
  ])('takes %j, and every way of saying it reads back as it', (text) => {
    expect(accepted(text)).toBe(true);
    expect(notReadBack(text.trim())).toBeNull();
  });

  it.each([
    // Marks that the words do not read as part of a name.
    'Work (client A)',
    'Work: Acme',
    'Work/Study',
    'Work\\Study',
    'what?',
    'wow!',
    'a,b',
    'a_b',
    'a@b',
    '"quoted"',
    'a*b',
    'a<b',
    'a|b',
    'a;b',
    '100%',
    '$$$',
    'a=b',
    '[x]',
    '{x}',
    'a~b',
    '\u2026',
    '\u{1f600}',
    // Marks that the bar makes plain before it reads (a curly apostrophe, a long dash), which then name another workspace.
    'Bob\u2019s notes',
    'a\u2013b',
    // A name does not begin with a mark.
    '-draft',
    '.net',
    '#1',
    '+1',
    "'tis",
    '&co',
    // Words that are no name by themselves, and the words that tell a name from what comes after it.
    'New',
    'my',
    'The',
    'a',
    'workspace',
    'Workspaces',
    'all',
    'current',
    'everything',
    'windows',
    'my new',
    'the current workspace',
    'called it',
    'a named b',
    'named',
    // What the words read as the word "workspace" and a name after it.
    'workspace 2',
    'Workspace x',
    'my workspace x',
    'the  workspace  one.  program',
  ])('refuses %j, and says which names are allowed', (text) => {
    const result = name.safeParse(text);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toContain(SAYABLE_NAME_RULE);
    expect(isSayable(text)).toBe(false);
  });

  it('refuses what is no line of plain text, and what is empty or too long, as it did', () => {
    for (const text of ['', '   ', 'a\nb', 'wri\u200bting', 'Writing\u202e', 'a'.repeat(41)]) {
      expect(accepted(text), JSON.stringify(text)).toBe(false);
    }
  });

  it('says which names are allowed in one sentence: what they are made of, how long, and what they cannot be', () => {
    for (const part of [
      'letters and numbers',
      "the marks . + # ' & -",
      'up to 40 characters',
      'cannot begin with a mark or with "workspace" (or "my workspace" or "the workspace")',
      '"called" or "named"',
      'only words like "new", "my" or "the"',
    ]) {
      expect(SAYABLE_NAME_RULE).toContain(part);
    }
  });

  it.each([1, 2, 3, 20_261_222])(
    'is such that every name that is taken reads back from the words that start it (seed %i)',
    (seed) => {
      const random = seeded(seed);
      let taken = 0;
      let refused = 0;
      for (let tried = 0; tried < 1500; tried += 1) {
        const text = candidate(random);
        const result = name.safeParse(text);
        if (!result.success) {
          refused += 1;
          continue;
        }
        taken += 1;
        // The seed and the name are told, so that this one can be tried again.
        expect(
          notReadBack(result.data),
          `seed ${String(seed)}, name ${JSON.stringify(text)}`,
        ).toBeNull();
      }
      // The generator makes both kinds, so that the property is not about nothing.
      expect(taken).toBeGreaterThan(200);
      expect(refused).toBeGreaterThan(200);
    },
  );
});

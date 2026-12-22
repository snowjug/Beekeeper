import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const read = (...parts: string[]): string =>
  readFileSync(join(ROOT, ...parts), 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/\u2019/g, "'");

/** Everything that the application says on a screen or in a card: its source, with the typographic apostrophe written as the plain one. */
function sourceText(): string {
  const parts: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name)) parts.push(read(path));
    }
  };
  walk('src');
  return parts.join('\n');
}

const SOURCE = sourceText();

/** A label that the application builds from a number or a text of the user: the line that builds it must be there. */
const BUILT: Readonly<Record<string, RegExp>> = {
  'Forget 1': /`Forget \$\{[^}]+\}`/,
  'Forget 2': /`Forget \$\{[^}]+\}`/,
  'Forget: <text>': /`Forget: \$\{[^}]+\}`/,
  'Edit: <text>': /`Edit: \$\{[^}]+\}`/,
  'Delete: <name>': /`Delete: \$\{[^}]+\}`/,
  'Run: <name>': /`Run: \$\{[^}]+\}`/,
  'Export: <name>': /`Export: \$\{[^}]+\}`/,
  'Undo: <name>': /`Undo: \$\{[^}]+\}`/,
};

/** Whether a name that a step of the checks puts in bold is on a screen of the application. */
function isLabel(name: string, source = SOURCE): boolean {
  const built = BUILT[name];
  return built === undefined ? source.includes(name.replace(/\u2019/g, "'")) : built.test(source);
}

/** The controls that the steps of the checks of a feature name in bold: `**Forget all**`. */
function controlsOf(idPrefix: string): Map<string, string> {
  const named = new Map<string, string>();
  let section = '';
  for (const line of read('docs', 'WINDOWS-VERIFICATION.md').split('\n')) {
    if (line.startsWith('## ')) section = '';
    else if (line.startsWith('### '))
      section = line.startsWith(`### ${idPrefix}`) ? line.slice(4) : '';
    else if (section !== '') {
      for (const match of line.matchAll(/\*\*([^*\n]+)\*\*/g)) {
        if (match[1] !== undefined && !named.has(match[1])) named.set(match[1], section);
      }
    }
  }
  return named;
}

// c-wire 001307 F1 [P1]: the steps of ME-08 said Settings > AI > **Local models only**, a control that the application does not have (it is "Keep questions on this PC"), and an
// owner who follows a check looks for the name that it gives. Each name that these checks put in bold is a label that the application has. (The checks of other features
// come in as their names are held to this; a bold word that is no control, such as the verb of GU-06, is not one that this holds.)
describe.each([
  [
    'the memory',
    'ME-',
    ['Forget all', 'Start fresh', 'Plan tasks', 'Keep questions on this PC'],
    10,
  ],
  ['read-only mode', 'GU-10', ['Read-only mode', 'Cancelled'], 3],
  ['private sessions', 'GU-14', ['Private session', 'Plan tasks'], 2],
  [
    'the changes of the workflows',
    'UX-13',
    ['Delete: <name>', 'Delete all…', 'Repair…', 'Start again…'],
    8,
  ],
  [
    'rewriting what you copied',
    'TO-05',
    [
      'Rewrite and translate what I copied',
      'Let a cloud model read what you ask about',
      'Send and summarize',
    ],
    4,
  ],
  [
    'pasting into other apps',
    'TO-18',
    ['Paste into other apps', 'Paste', 'Remember what I copy'],
    3,
  ],
  [
    'focus mode',
    'TO-16',
    [
      'Focus mode',
      'Arrange my windows',
      'Add program',
      'End focus',
      'Choose from open programs',
      'Read-only mode',
    ],
    5,
  ],
  [
    'the dashboard',
    'UX-10',
    ['Dashboard', 'Full screen', 'Exit full screen', 'Open Hive', 'Open Memory'],
    8,
  ],
  [
    'a task in the History',
    'UX-15',
    ['Save conversation history', 'Plan tasks', 'Cancel', 'Tasks'],
    5,
  ],
  [
    'the history of the runs',
    'LE-14',
    [
      'Run: <name>',
      'Delete history…',
      'Start the history again…',
      'Start again…',
      'Steps that did not work',
      'History of the runs',
      'Keep a history of the runs',
    ],
    12,
  ],
  [
    'the undo of a run',
    'LE-15',
    [
      'Run: <name>',
      'Undo: <name>',
      'Undo…',
      'Put back',
      'Put back what this run changed?',
      'Export: <name>',
      'Delete: <name>',
      'Import a workflow…',
      'Read-only mode',
    ],
    12,
  ],
] as const)(
  'the checks of %s in docs/WINDOWS-VERIFICATION.md name the controls that the application has',
  (_what, prefix, expected, least) => {
    const controls = controlsOf(prefix);

    it('has the section, and names controls in it', () => {
      expect(controls.size).toBeGreaterThanOrEqual(least);
      for (const name of expected) expect([...controls.keys()], name).toContain(name);
    });

    it.each([...controls.entries()])('%s (%s) is a label of the application', (name) => {
      expect(isLabel(name), `the application has no control called "${name}"`).toBe(true);
    });
  },
);

// c-docs 103042 F2: UX-15 said to press **Stop** on the task card, whose button is Cancel. "Stop" is on other controls, so a look at the whole source would have called it right.
describe('the buttons that the checks name on the task card', () => {
  it('are buttons of the task card', () => {
    const card = read('src/renderer/assistant/cards/tasks.tsx');
    const pressed = [
      ...read('docs', 'WINDOWS-VERIFICATION.md').matchAll(/\*\*([^*\n]+)\*\*\s+on the task card/g),
    ].map((match) => match[1] ?? '');
    expect(pressed.length).toBeGreaterThanOrEqual(3);
    for (const name of pressed) expect(card, name).toMatch(new RegExp(`\\b${name}\\b`));
  });
});

describe('the check of the names of controls', () => {
  it('knows a name that the application does not have, and the apostrophe of a label that it does', () => {
    expect(isLabel('Local models only')).toBe(false);
    expect(isLabel('Keep questions on this PC')).toBe(true);
    expect(isLabel('Don\u2019t save what I ask')).toBe(true);
  });

  it('holds a label that is built to the line that builds it', () => {
    expect(isLabel('Forget 3')).toBe(false);
    expect(isLabel('Forget 1', 'const label = `Forget ${at + 1}`;')).toBe(true);
    expect(isLabel('Forget 1', 'const label = "Forget one";')).toBe(false);
  });
});

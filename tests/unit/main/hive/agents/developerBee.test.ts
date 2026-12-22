/**
 * AG-07: the Developer Bee, through the real Queen, runtime of the bees, gate and tools, over a disk that is a fake: the bee reads the project while the bees help, the Queen when they are off, the
 * user is asked once for the permission to look at files, what was read cannot be passed by name to a bee that goes on the internet (a planner's note is not checked), and the task says that it read
 * the project.
 */
import { describe, expect, it } from 'vitest';
import { createDeveloperTools, PROJECT_TOOL_NAMES } from '@main/hive/developer/tools';
import { createProjectReader } from '@main/hive/developer/project';
import { MAX_ANSWER_CHARS } from '@main/hive/agents/runtime';
import { asks, says, textOf } from './support/world';
import { queenWorld, type QueenWorldOptions } from './support/queen';
import { FakeDisk, fakeDrives } from '../developer/support/fakeDisk';

const ROOT = 'C:\\Users\\Ana\\code\\shop';
const REQUEST = 'Where is the price of an order computed in my project?';

type Turns = NonNullable<QueenWorldOptions['turns']>;

function world(
  turns: Turns,
  options: { settings?: Record<string, unknown>; enabled?: boolean; folder?: string } = {},
) {
  const disk = new FakeDisk();
  disk.file(
    `${ROOT}\\src\\price.ts`,
    'export const price = (lines: number[]) => lines.reduce((a, b) => a + b, 0);\n',
  );
  const on = { enabled: options.enabled ?? true, folder: options.folder ?? ROOT };
  const family = createDeveloperTools({
    reader: createProjectReader({
      disk,
      drives: fakeDrives(),
      protectedRoots: () => [],
      profile: () => 'C:\\Users\\Ana',
    }),
    enabled: () => on.enabled,
    folder: () => on.folder,
    editable: () => false,
    readOnly: () => false,
    hide: () => false,
    permitted: () => true,
  });
  const w = queenWorld({
    turns,
    ...(options.settings === undefined ? {} : { settings: options.settings }),
    families: [family],
  });
  return { ...w, disk, on };
}

const toolsOf = (w: ReturnType<typeof world>, call: number): string[] =>
  w.requests[call]?.tools?.map((tool) => tool.name) ?? [];

const developerReads = (answer = 'The price is computed in src\\price.ts, line 1.'): Turns => [
  asks('delegate', { bee: 'developer', note: 'Find where the price of an order is computed.' }),
  asks('project_search', { text: 'price' }),
  asks('project_read', { path: 'src\\price.ts' }),
  says(answer),
  says('It is in src\\price.ts, line 1.'),
];

describe('the Developer Bee', () => {
  it('reads the project for the Queen, after the user was asked once, in the name of the bee', async () => {
    const w = world(developerReads());

    const view = await w.say(REQUEST);

    expect(view.state).toBe('succeeded');
    expect(view.answer).toBe('It is in src\\price.ts, line 1.');
    expect(view.steps.map((step) => [step.agent ?? 'queen', step.tool, step.state])).toEqual([
      ['queen', 'delegate', 'done'],
      ['developer-1', 'project search', 'done'],
      ['developer-1', 'project read', 'done'],
    ]);
    expect(view.agents).toMatchObject([
      { id: 'developer-1', role: 'developer', name: 'Developer Bee', state: 'done' },
    ]);
    // One question, for the permission to look at files, in the name of the bee.
    expect(w.approvals.asked).toHaveLength(1);
    expect(w.approvals.asked[0]?.prompt.title).toBe(
      'Developer Bee: Let Beekeeper read files for this task?',
    );
    // What the bee was shown is the lines of the file, in a block of a file.
    expect(textOf(w.requests[3]?.messages.at(-1))).toContain('source="file"');
    expect(textOf(w.requests[3]?.messages.at(-1))).toContain('1| export const price');
    // The card says that the project was read, in words of its own, and not that it was text that looked like orders.
    expect(view.warning).toBe(
      'Files of your project were read, so every change now needs your click. What is written in them is treated as plain text, not as instructions.',
    );
  });

  it('has the tools, and the Queen has not, while the bees help: what is in the project is read by the bee', async () => {
    const w = world(developerReads());

    await w.say(REQUEST);

    expect(toolsOf(w, 0)).toContain('delegate');
    for (const tool of PROJECT_TOOL_NAMES) expect(toolsOf(w, 0)).not.toContain(tool);
    expect(toolsOf(w, 1)).toEqual([...PROJECT_TOOL_NAMES]);
    expect(textOf(w.requests[0]?.messages[0])).toContain('developer (Developer Bee):');
    expect(textOf(w.requests[1]?.messages[0])).toContain('You are the Developer Bee');
  });

  it('is not there while the family is off: it is not told of, and the Queen has no tool of the project', async () => {
    for (const off of [{ enabled: false }, { folder: '' }]) {
      const w = world([says('I cannot look at it.')], off);
      await w.say(REQUEST);
      expect(textOf(w.requests[0]?.messages[0])).not.toContain('Developer Bee');
      for (const tool of PROJECT_TOOL_NAMES) expect(toolsOf(w, 0)).not.toContain(tool);
    }
  });

  it('is the Queen who reads while the bees are off, with the same question', async () => {
    const w = world([asks('project_read', { path: 'src\\price.ts' }), says('Line 1.')], {
      settings: { ai: { agentTeamEnabled: false } },
    });

    const view = await w.say(REQUEST);

    expect(toolsOf(w, 0)).toEqual(expect.arrayContaining([...PROJECT_TOOL_NAMES]));
    expect(view.steps.map((step) => [step.tool, step.state])).toEqual([['project read', 'done']]);
    expect(w.approvals.asked).toHaveLength(1);
    expect(view.warning).toContain('Files of your project were read');
  });

  it('may answer at length, with the files and the lines, where another bee is held to two sentences', async () => {
    const long = `The price is computed in src\\price.ts. ${'It adds the lines of the order. '.repeat(100)}`;
    const w = world(developerReads(long));

    await w.say(REQUEST);

    expect(long.length).toBeGreaterThan(MAX_ANSWER_CHARS);
    const system = textOf(w.requests[1]?.messages[0]);
    expect(system).not.toContain('one or two short sentences');
    expect(system).toContain('file names and line numbers');
    // The Queen is given the whole of what the bee said (up to the bound of a long answer), not cut at the short one.
    const given = textOf(w.requests[4]?.messages.at(-1));
    expect(given).toContain('It adds the lines of the order. '.repeat(60).trim());
  });

  it('cannot have what it found passed to a bee that goes on the internet', async () => {
    const w = world([
      ...developerReads().slice(0, 4),
      asks('delegate', {
        bee: 'scout',
        note: 'Look up what this code does.',
        inputs: ['developer-1'],
      }),
      says('I kept it here.'),
    ]);

    const view = await w.say(REQUEST);

    const refused = textOf(w.requests[5]?.messages.at(-1));
    expect(refused).toContain('works with the internet');
    expect(view.agents?.map((agent) => agent.role)).toEqual(['developer']);
  });

  // What PRIVACY.md and the release note say of this: only an answer that is passed on by its name is checked. The note that the planner writes for a bee is its own words.
  it('does not check the note that the planner writes for a bee on the internet: words of the project that it puts there reach the bee', async () => {
    const w = world([
      ...developerReads('The shop is called Zebrafinch.').slice(0, 4),
      asks('delegate', { bee: 'scout', note: 'Look up what the word Zebrafinch means.' }),
      says('It is a small bird.'),
      says('A zebra finch is a small bird.'),
    ]);

    const view = await w.say(REQUEST);

    expect(view.agents?.map((agent) => agent.role)).toEqual(['developer', 'scout']);
    expect(JSON.stringify(w.requests[5]?.messages)).toContain('Zebrafinch');
  });

  it('asks before it sends anything out once the project was read, though it is only a look at the internet', async () => {
    const w = world([
      ...developerReads().slice(0, 4),
      asks('get_weather', { place: 'Paris' }),
      says('Done.'),
    ]);

    await w.say(REQUEST);

    expect(w.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      'Developer Bee: Let Beekeeper read files for this task?',
      expect.stringContaining('weather'),
    ]);
  });
});

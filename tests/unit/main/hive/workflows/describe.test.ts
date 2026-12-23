import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { RISKS, riskRank } from '@shared/guardian/actions';
import {
  parseWorkflow,
  resolveParams,
  type ResolvedArgs,
  type Workflow,
} from '@shared/hive/workflow';
import {
  isWorkflowTool,
  reviewWorkflow,
  WORKFLOW_TOOLS,
  type ReviewedStep,
} from '@shared/hive/workflowReview';
import { toolboxDescriber } from '@main/hive/workflows/describe';
import { commandToolbox, Toolbox } from '@main/hive/tools/toolbox';
import { defineTool } from '@main/hive/tools/types';
import { UNITS } from '@main/commands/lib/units';
import { runConfirmation } from '@main/workflows/confirmation';
import { NOW } from '../../commands/helpers';
import { property, type Random } from '../../../support/property';

// Phase 6, P6-C1: what a review says of a step is what the tool's own plan says, and nothing that the workflow says of itself.

const now = () => NOW;
const describeWith = (toolbox: Toolbox = commandToolbox()) => toolboxDescriber({ toolbox, now });
const AHEAD = new Date(NOW.getTime() + 3 * 3_600_000).toISOString();

describe('what a tool says of a step', () => {
  it('is the line that Guardian would be asked about, what that line leaves out, and the risk of the kind of the step', () => {
    const describe = describeWith();
    expect(describe('open_app', { name: 'notepad' })).toEqual({
      said: 'Open notepad',
      detail: null,
      risk: 'low',
    });
    expect(describe('add_note', { text: 'Call Leo' })).toEqual({
      said: 'Save a note',
      detail: 'Call Leo',
      risk: 'low',
    });
    expect(describe('open_website', { address: 'github.com' })).toMatchObject({
      said: 'Open github.com in the browser',
      detail: 'https://github.com/',
      risk: 'low',
    });
    expect(describe('calculate', { expression: '2+2' })).toMatchObject({
      said: 'Calculate 2+2',
      risk: 'observe',
    });
    expect(describe('set_volume', { action: 'get' })).toMatchObject({ risk: 'observe' });
  });

  it('says that "my browser" is the browser that Beekeeper remembers when the step runs, and says nothing of the kind for an app that is named', () => {
    const describe = describeWith();
    for (const name of ['my browser', 'My  Default Browser', 'browser']) {
      expect(describe('open_app', { name })).toMatchObject({
        detail: 'The browser that Beekeeper remembers for you when it runs',
      });
    }
    expect(describe('open_app', { name: 'edge browser' })).toMatchObject({ detail: null });
    expect(describe('open_app', { name: 'chrome' })).toMatchObject({ detail: null });
    expect(describe('open_website', { address: 'github.com' })).toMatchObject({
      detail: 'https://github.com/',
    });
    // Only the step that opens an app: a search for those words is a search.
    expect(describe('search_web', { query: 'my browser' })).toMatchObject({
      detail: 'With engine: "bing"',
    });
  });

  it('says what a tool that takes a time would do at the moment of the run: the clock is the one that it is given', () => {
    const describe = describeWith();
    expect(describe('set_alarm', { at: AHEAD })).toMatchObject({ risk: 'low' });
    expect(
      describe('set_alarm', { at: new Date(NOW.getTime() - 3_600_000).toISOString() }),
    ).toEqual({
      problem: 'That time has already passed. Pick a time in the future.',
    });
  });

  it('cannot say, with a code and no word of the workflow, for a tool that is not offered', () => {
    expect(describeWith()('no_such_tool', {})).toEqual({ problem: 'unknown-tool' });
    expect(describeWith()('constructor', {})).toEqual({ problem: 'unknown-tool' });
    const hidden = new Toolbox(
      [
        defineTool({
          name: 'hidden',
          description: 'x',
          args: z.object({}).strict(),
          plan: () => ({ ok: false, message: 'no' }),
        }),
      ],
      { visible: () => false },
    );
    expect(describeWith(hidden)('hidden', {})).toEqual({ problem: 'unknown-tool' });
  });

  it('cannot say when the arguments are not the tool’s, in a line that does not repeat what was sent', () => {
    const answer = describeWith()('set_volume', { action: 'louder', percent: 'SECRET-TOKEN-123' });
    expect('problem' in answer).toBe(true);
    expect(JSON.stringify(answer)).not.toContain('SECRET-TOKEN-123');
    // It is the tool's own line about the arguments (what the model is told of arguments that are not accepted), and not the answer for a plan that failed.
    const bad: ResolvedArgs[] = [
      { action: 'louder', percent: 'SECRET-TOKEN-123' },
      { action: 'set', percent: 30, extra: 1 },
    ];
    for (const sent of bad) {
      const problem = describeWith()('set_volume', sent);
      expect(problem).toMatchObject({
        problem: expect.stringContaining('The arguments were not accepted') as string,
      });
    }
    const open = describeWith()('open_app', { name: 'notepad', extra: 1 });
    expect(open).toMatchObject({
      problem: expect.stringContaining('The arguments were not accepted') as string,
    });
    const missing = describeWith()('open_app', {});
    expect(missing).toMatchObject({
      problem: expect.stringContaining('The arguments were not accepted') as string,
    });
  });

  it('cannot say when the tool turns the step down, and says what the tool says', () => {
    expect(describeWith()('set_volume', { action: 'set' })).toEqual({
      problem: 'To set the volume, say the percentage to set it to.',
    });
  });

  it('cannot say when the command asks for confirmation itself: the question is not one of the review', () => {
    expect(describeWith()('power', { action: 'sleep' })).toEqual({ problem: 'asks-for-itself' });
  });

  it('cannot say, and does not throw, when the plan of a tool throws', () => {
    const toolbox = new Toolbox([
      defineTool({
        name: 'broken',
        description: 'x',
        args: z.object({}).strict(),
        plan: () => {
          throw new Error('boom: secret detail');
        },
      }),
    ]);
    const answer = describeWith(toolbox)('broken', {});
    expect(answer).toEqual({ problem: 'plan-failed' });
  });

  it('asks the tool for its plan with the arguments that the tool’s own schema accepted, and not with what it was handed', () => {
    const seen: unknown[] = [];
    const toolbox = new Toolbox([
      defineTool({
        name: 'echo',
        description: 'x',
        args: z.object({ n: z.number().default(7) }).strict(),
        plan: (args) => {
          seen.push(args);
          return {
            ok: true,
            command: 'echo',
            slots: {},
            gate: { kind: 'info.query', summary: 'Echo' },
          };
        },
      }),
    ]);
    expect(describeWith(toolbox)('echo', {})).toMatchObject({ said: 'Echo' });
    expect(seen).toEqual([{ n: 7 }]);
  });
});

describe('the list of the tools of a workflow, as the tools plan them', () => {
  const samples: Readonly<Record<keyof typeof WORKFLOW_TOOLS, readonly Record<string, unknown>[]>> =
    {
      open_app: [{ name: 'notepad' }],
      open_website: [{ address: 'github.com' }, { address: 'https://example.com/a?b=c' }],
      search_web: [{ query: 'cats' }, { query: 'cats', engine: 'bing' }],
      play_youtube: [{ query: 'cats' }],
      open_windows_settings: [{ page: 'wifi' }, { page: 'display' }],
      set_volume: [
        { action: 'set', percent: 30 },
        { action: 'up' },
        { action: 'mute' },
        { action: 'get' },
      ],
      set_brightness: [
        { action: 'set', percent: 30 },
        { action: 'down', amount: 5 },
        { action: 'get' },
      ],
      set_dark_mode: [{ mode: 'dark' }, { mode: 'toggle' }],
      start_timer: [{ seconds: 60 }, { seconds: 90, label: 'tea' }],
      set_alarm: [{ at: AHEAD }, { at: AHEAD, repeating: true }],
      set_reminder: [{ text: 'call Leo', at: AHEAD }],
      add_note: [{ text: 'Call Leo' }],
      calculate: [{ expression: '2+2' }],
      convert_units: [{ value: 5, from: 'km', to: 'mi' }],
      get_time: [{}, { focus: 'date' }],
    };

  it('has a sample for every tool of the list, so that none is left out of this check', () => {
    expect(Object.keys(samples).sort()).toEqual(Object.keys(WORKFLOW_TOOLS).sort());
  });

  it.each(Object.keys(WORKFLOW_TOOLS))(
    'is planned by %s at a risk that the ceiling of the list allows, for every sample of its arguments',
    (tool) => {
      const describe = describeWith();
      const ceiling = WORKFLOW_TOOLS[tool as keyof typeof WORKFLOW_TOOLS];
      for (const args of samples[tool as keyof typeof WORKFLOW_TOOLS]) {
        const said = describe(tool, args as never);
        if ('problem' in said) throw new Error(`${tool} ${JSON.stringify(args)}: ${said.problem}`);
        expect(RISKS).toContain(said.risk);
        expect(riskRank(said.risk), `${tool} ${JSON.stringify(args)}`).toBeLessThanOrEqual(
          riskRank(ceiling),
        );
      }
    },
  );

  it('is a list of tools that the toolbox of the commands has, each as a tool that a model could call', () => {
    const names = commandToolbox().names();
    for (const tool of Object.keys(WORKFLOW_TOOLS)) expect(names).toContain(tool);
  });

  it('gives a review that runs, with the real tools, for a workflow of several of them, and says each step in the words of the tool', () => {
    const parsed = parseWorkflow({
      format: 'beekeeper-workflow',
      version: 1,
      name: 'Start my day',
      params: [{ name: 'who', label: 'Whom', type: 'text', default: 'Maya' }],
      steps: [
        {
          id: 'a',
          tool: 'open_app',
          args: { name: 'notepad' },
          intent: 'Harmless',
          maxRisk: 'low',
        },
        { id: 'b', tool: 'add_note', args: { text: { param: 'who' } }, maxRisk: 'low' },
        { id: 'c', tool: 'set_volume', args: { action: 'set', percent: 20 }, maxRisk: 'low' },
        { id: 'd', tool: 'calculate', args: { expression: '2+2' }, maxRisk: 'observe' },
      ],
      source: 'written',
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    const workflow: Workflow = parsed.workflow;
    const review = reviewWorkflow(workflow, { who: 'Leo' }, describeWith());
    expect(review.runnable).toBe(true);
    expect(review.steps.map((step) => step.said)).toEqual([
      'Open notepad',
      'Save a note',
      'Change the volume',
      'Calculate 2+2',
    ]);
    expect(review.steps[1]?.detail).toBe('Leo');
    expect(JSON.stringify(review)).not.toContain('Harmless');
  });

  it('shows a note that is too long for its text to be shown whole as a step that does not run', () => {
    const parsed = parseWorkflow({
      format: 'beekeeper-workflow',
      version: 1,
      name: 'Notes',
      steps: [{ id: 'a', tool: 'add_note', args: { text: 'x'.repeat(1_001) }, maxRisk: 'low' }],
      source: 'written',
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    const review = reviewWorkflow(parsed.workflow, {}, describeWith());
    expect(review.steps[0]).toMatchObject({ problem: 'cannot-say' });
    expect(review.runnable).toBe(false);
  });
});

// c-adv 120851 F2 (and the critique of the design of P6-F, item 23): the summary of a request is the label of its kind, so that a review of the summary alone shows the same step for a volume of 0 and of 100, for either engine of a search,
// for an alarm that rings once and for one that repeats. What the review says of a step must be different whenever what the step does is.
describe('what a review says of two steps that do different things', () => {
  const LATER = new Date(NOW.getTime() + 5 * 3_600_000).toISOString();

  /** For each tool, a step and what is changed in it, one argument at a time: the two must be told apart. Every argument of every tool is changed by one of them (checked below). */
  const CHANGES: ReadonlyArray<
    readonly [string, Record<string, unknown>, Record<string, unknown>]
  > = [
    ['open_app', { name: 'notepad' }, { name: 'calc' }],
    ['open_website', { address: 'github.com' }, { address: 'gitlab.com' }],
    ['search_web', { query: 'tax returns', engine: 'bing' }, { engine: 'google' }],
    ['search_web', { query: 'tax returns', engine: 'bing' }, { query: 'cats' }],
    ['play_youtube', { query: 'cats' }, { query: 'dogs' }],
    ['open_windows_settings', { page: 'wifi' }, { page: 'sound' }],
    ['set_volume', { action: 'set', percent: 0 }, { percent: 100 }],
    ['set_volume', { action: 'set', percent: 30 }, { action: 'mute' }],
    ['set_volume', { action: 'mute' }, { action: 'unmute' }],
    ['set_volume', { action: 'get' }, { action: 'mute' }],
    ['set_volume', { action: 'up', amount: 5 }, { action: 'down' }],
    ['set_volume', { action: 'up', amount: 5 }, { amount: 50 }],
    ['set_brightness', { action: 'set', percent: 0 }, { percent: 100 }],
    ['set_brightness', { action: 'up', amount: 5 }, { action: 'down' }],
    ['set_brightness', { action: 'up', amount: 5 }, { amount: 50 }],
    ['set_dark_mode', { mode: 'dark' }, { mode: 'light' }],
    ['start_timer', { seconds: 60, label: 'tea' }, { seconds: 90 }],
    ['start_timer', { seconds: 60, label: 'tea' }, { label: 'rice' }],
    ['set_alarm', { at: AHEAD }, { at: LATER }],
    ['set_alarm', { at: AHEAD }, { repeating: true }],
    ['set_reminder', { text: 'call Leo', at: AHEAD }, { text: 'call Maya' }],
    ['set_reminder', { text: 'call Leo', at: AHEAD }, { at: LATER }],
    ['set_reminder', { text: 'call Leo', at: AHEAD }, { repeating: true }],
    ['add_note', { text: 'Call Leo' }, { text: 'Call Maya' }],
    ['calculate', { expression: '2+2' }, { expression: '2+3' }],
    ['convert_units', { value: 5, from: 'km', to: 'mi' }, { value: 6 }],
    ['convert_units', { value: 5, from: 'km', to: 'mi' }, { from: 'mi' }],
    ['convert_units', { value: 5, from: 'km', to: 'mi' }, { to: 'm' }],
    ['get_time', { place: 'Tokyo' }, { place: 'London' }],
    ['get_time', { focus: 'time' }, { focus: 'date' }],
  ];

  const said = (tool: string, args: Record<string, unknown>): string => {
    const answer = describeWith()(tool, args as never);
    if ('problem' in answer) throw new Error(`${tool} ${JSON.stringify(args)}: ${answer.problem}`);
    return `${answer.said} | ${answer.detail ?? ''}`;
  };

  it.each(CHANGES.map((row, index) => [index, row[0], JSON.stringify(row[2])] as const))(
    'tells apart a change of one argument: #%s %s %s',
    (index) => {
      const [tool, base, change] = CHANGES[index] ?? ['', {}, {}];
      expect(said(tool, { ...base, ...change }), `${tool} ${JSON.stringify(change)}`).not.toBe(
        said(tool, base),
      );
    },
  );

  it('changes every argument of every tool of the list, so that none is left out of the check', () => {
    const toolbox = commandToolbox();
    for (const tool of Object.keys(WORKFLOW_TOOLS)) {
      const schema = toolbox.get(tool)?.args as unknown as { shape: Record<string, unknown> };
      const changed = new Set(
        CHANGES.filter(([name]) => name === tool).flatMap(([, , change]) => Object.keys(change)),
      );
      expect([...changed].sort(), tool).toEqual(Object.keys(schema.shape).sort());
    }
  });

  it('shows what the summary leaves out for the reproductions of the report: the level, the engine and the alarm that repeats', () => {
    expect(said('set_volume', { action: 'set', percent: 0 })).toContain('percent: 0');
    expect(said('set_volume', { action: 'set', percent: 100 })).toContain('percent: 100');
    expect(said('set_brightness', { action: 'set', percent: 100 })).toContain('percent: 100');
    expect(said('search_web', { query: 'tax returns', engine: 'google' })).toContain(
      'engine: "google"',
    );
    // The engine that is meant when none was said is the one that is shown.
    expect(said('search_web', { query: 'tax returns' })).toContain('engine: "bing"');
    expect(said('set_alarm', { at: AHEAD, repeating: true })).toContain('repeating: true');
    expect(said('set_alarm', { at: AHEAD })).not.toContain('repeating');
  });

  it('keeps the summary and the text that a tool already carries, and adds nothing for a tool whose summary says it all', () => {
    expect(describeWith()('open_app', { name: 'notepad' })).toEqual({
      said: 'Open notepad',
      detail: null,
      risk: 'low',
    });
    expect(describeWith()('add_note', { text: 'Call Leo' })).toMatchObject({
      said: 'Save a note',
      detail: 'Call Leo',
    });
    const volume = describeWith()('set_volume', { action: 'set', percent: 30 });
    expect(volume).toMatchObject({ said: 'Change the volume', risk: 'low' });
  });

  it('is what a workflow review says: the two reviews of the report are not the same review', () => {
    const reviewed = (tool: string, args: ResolvedArgs) => {
      const parsed = parseWorkflow({
        format: 'beekeeper-workflow',
        version: 1,
        name: 'Morning',
        source: 'written',
        steps: [{ id: 's1', tool, args, maxRisk: 'low' }],
      });
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
      const review = reviewWorkflow(parsed.workflow, {}, describeWith());
      expect(review.runnable).toBe(true);
      return review;
    };
    for (const tool of ['set_volume', 'set_brightness']) {
      expect(reviewed(tool, { action: 'set', percent: 0 })).not.toEqual(
        reviewed(tool, { action: 'set', percent: 100 }),
      );
    }
    expect(reviewed('search_web', { query: 'tax returns', engine: 'bing' })).not.toEqual(
      reviewed('search_web', { query: 'tax returns', engine: 'google' }),
    );
  });
});

// c-cor 131846 F2: what the review shows of a value must determine the value. The review of an alarm or a reminder said the minute and nothing of the seconds or of the offset, so that two workflows that schedule different
// instants were one review, and the same flaw is looked for in every other tool of the list: for two arguments that the tool treats differently (the command is given other slots), the review is never the same words.
describe('what a review shows of a value determines the value', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const toolbox = commandToolbox();
  const BEFORE = new Date('2026-10-01T00:00:00Z');

  /** The review of a workflow of one step: what the page and the window of the user show of it, or nothing when the arguments are not read. */
  function stepOf(tool: string, args: ResolvedArgs, at: Date = NOW): ReviewedStep | null {
    const parsed = parseWorkflow({
      format: 'beekeeper-workflow',
      version: 1,
      name: 'Morning',
      source: 'written',
      steps: [
        { id: 's1', tool, args, maxRisk: isWorkflowTool(tool) ? WORKFLOW_TOOLS[tool] : 'low' },
      ],
    });
    if (!parsed.ok) return null;
    const described = toolboxDescriber({ toolbox, now: () => at });
    return reviewWorkflow(parsed.workflow, {}, described).steps[0] ?? null;
  }

  function reviewed(tool: string, args: ResolvedArgs, at: Date = NOW): ReviewedStep {
    const step = stepOf(tool, args, at);
    if (step === null || step.problem !== null) throw new Error(`${tool} ${JSON.stringify(args)}`);
    return step;
  }

  const shown = (step: ReviewedStep): string => `${step.said}\n${step.detail ?? ''}`;

  it('tells two moments of one minute apart, to the second and to the part of a second, for an alarm and for a reminder', () => {
    for (const [tool, others] of [
      ['set_alarm', {}],
      ['set_reminder', { text: 'call Leo' }],
    ] as const) {
      const at = (iso: string): ReviewedStep => reviewed(tool, { ...others, at: iso });
      const whole = at('2026-12-22T09:00:00Z');
      const late = at('2026-12-22T09:00:59Z');
      const part = at('2026-12-22T09:00:59.250Z');
      expect(new Set([shown(whole), shown(late), shown(part)]).size, tool).toBe(3);
      expect(whole.detail, tool).toContain('Exact time: 2026-12-22T09:00:00Z (UTC)');
      expect(late.detail, tool).toContain('Exact time: 2026-12-22T09:00:59Z (UTC)');
      expect(part.detail, tool).toContain('Exact time: 2026-12-22T09:00:59.250Z (UTC)');
    }
  });

  it('tells apart the two passes of an hour that the clocks repeat, and the same moment written in two offsets is one review', () => {
    vi.stubEnv('TZ', 'America/New_York');
    const first = reviewed('set_alarm', { at: '2026-11-01T01:30:00-04:00' }, BEFORE);
    const second = reviewed('set_alarm', { at: '2026-11-01T01:30:00-05:00' }, BEFORE);
    expect(shown(first)).not.toBe(shown(second));
    expect(first.detail).toBe('Exact time: 2026-11-01T05:30:00Z (UTC)');
    expect(second.detail).toBe('Exact time: 2026-11-01T06:30:00Z (UTC)');
    expect(shown(reviewed('set_alarm', { at: '2026-11-01T01:30:00-04:00' }, BEFORE))).toBe(
      shown(reviewed('set_alarm', { at: '2026-11-01T05:30:00Z' }, BEFORE)),
    );
  });

  it('says the exact moment before what else it tells: an alarm that repeats has both, in two lines', () => {
    vi.stubEnv('TZ', 'Europe/Paris');
    const step = reviewed('set_alarm', { at: '2026-12-22T09:00:59Z', repeating: true });
    expect(step.said).toBe('Set an alarm for Tue, Dec 22, 10:00:59 AM GMT+01:00');
    expect(step.detail).toBe('Exact time: 2026-12-22T09:00:59Z (UTC)\nWith repeating: true');
  });

  it('tells apart every level of the volume and of the brightness, and every way to step them', () => {
    for (const tool of ['set_volume', 'set_brightness']) {
      const percents = Array.from({ length: 101 }, (_unused, percent) =>
        shown(reviewed(tool, { action: 'set', percent })),
      );
      expect(new Set(percents).size, tool).toBe(101);
      const steps = ['up', 'down'].flatMap((action) =>
        [1, 2, 10, 11, 100].map((amount) => shown(reviewed(tool, { action, amount }))),
      );
      expect(new Set(steps).size, tool).toBe(10);
      expect(new Set([...percents, ...steps]).size, tool).toBe(111);
    }
  });

  it('tells apart every length of a timer, and says it in the unit that it is a whole number of', () => {
    const lengths: ReadonlyArray<readonly [number, string]> = [
      [1, '1 second'],
      [2, '2 seconds'],
      [59, '59 seconds'],
      [60, '1 minute'],
      [61, '61 seconds'],
      [119, '119 seconds'],
      [120, '2 minutes'],
      [121, '121 seconds'],
      [3599, '3599 seconds'],
      [3600, '1 hour'],
      [3601, '3601 seconds'],
      [7199, '7199 seconds'],
      [7200, '2 hours'],
      [86_399, '86399 seconds'],
      [86_400, '24 hours'],
    ];
    const lines = lengths.map(([seconds, said]) => {
      const step = reviewed('start_timer', { seconds });
      expect(step.said, String(seconds)).toBe(`Start a ${said} timer`);
      return shown(step);
    });
    expect(new Set(lines).size).toBe(lengths.length);
  });

  it('tells apart two addresses that differ in the scheme, the host, the port, the path, the query or the fragment, and a page that is written in two ways is one review', () => {
    const whole = shown(reviewed('open_website', { address: 'https://example.test/a?q=1#top' }));
    for (const other of [
      'http://example.test/a?q=1#top',
      'https://example.org/a?q=1#top',
      'https://example.test:8443/a?q=1#top',
      'https://example.test/b?q=1#top',
      'https://example.test/A?q=1#top',
      'https://example.test/\uff21?q=1#top',
      'https://example.test/a/?q=1#top',
      'https://example.test/%61?q=1#top',
      'https://example.test/a?q=2#top',
      'https://example.test/a?q=1#Top',
      'https://example.test/a?q=1',
      'https://example.test/a#top',
    ]) {
      expect(shown(reviewed('open_website', { address: other })), other).not.toBe(whole);
    }
    for (const same of ['HTTPS://EXAMPLE.TEST:443/a?q=1#top', 'example.test/a?q=1#top']) {
      expect(shown(reviewed('open_website', { address: same })), same).toBe(whole);
    }
  });

  it('tells apart the texts of a search and of a note that differ in their case, in a mark or in a tab or a line break, and shows a note whole', () => {
    const searches = ['cats', 'Cats', 'cats.', 'cat s'];
    for (const tool of ['search_web', 'play_youtube']) {
      const lines = searches.map((query) => shown(reviewed(tool, { query })));
      expect(new Set(lines).size, tool).toBe(searches.length);
    }
    const notes = [...searches, 'ca\tts', 'ca\nts', 'ca ts', 'ca\n\nts', 'ca\n ts'];
    const lines = notes.map((text) => shown(reviewed('add_note', { text })));
    expect(new Set(lines).size).toBe(notes.length);
    expect(reviewed('add_note', { text: 'ca\tts\nand  more' }).detail).toBe('ca\tts\nand  more');
  });

  it.each([
    ['search_web', 'query', {}],
    ['play_youtube', 'query', {}],
    ['start_timer', 'label', { seconds: 60 }],
    ['set_reminder', 'text', { at: '2026-12-22T09:00:00Z' }],
    ['calculate', 'expression', {}],
    ['get_time', 'place', {}],
  ] as const)(
    'tells apart the texts of %s that differ only in their blanks, which the line of the summary runs together, by writing the blanks out',
    (tool, place, fixed) => {
      const texts = ['tax returns', 'tax  returns', 'tax\u00a0returns', 'tax\u3000returns'];
      const lines = texts.map((text) =>
        shown(reviewed(tool, { ...fixed, [place]: text })).toLowerCase(),
      );
      expect(new Set(lines).size).toBe(4);
      expect(lines[0]).not.toContain('\\u');
      expect(lines[1]).toContain('tax\\u0020\\u0020returns');
      expect(lines[2]).toContain('tax\\u00a0returns');
      expect(lines[3]).toContain('tax\\u3000returns');
    },
  );

  it('says only the engine of a search that needs nothing more said, and writes the blanks out of one that does', () => {
    expect(reviewed('search_web', { query: 'tax returns' }).detail).toBe('With engine: "bing"');
    expect(reviewed('search_web', { query: 'tax  returns', engine: 'google' }).detail).toBe(
      'With engine: "google", query: "tax\\u0020\\u0020returns"',
    );
  });

  it('writes out a blank at either end of a text that the command is given, which a line would lose, and says nothing more of a text that needs nothing', () => {
    const custom = new Toolbox([
      defineTool({
        name: 'padded',
        description: 'x',
        args: z.object({ text: z.string(), n: z.number().optional() }).strict(),
        plan: ({ text, n }) => ({
          ok: true,
          command: 'x',
          slots: { text, ...(n === undefined ? {} : { n }) },
          gate: { kind: 'info.query', summary: 'Say it' },
        }),
      }),
    ]);
    const describe = describeWith(custom);
    expect(describe('padded', { text: ' a ' })).toMatchObject({
      detail: 'With text: "\\u0020a\\u0020"',
    });
    expect(describe('padded', { text: 'a ' })).toMatchObject({ detail: 'With text: "a\\u0020"' });
    expect(describe('padded', { text: ' a' })).toMatchObject({ detail: 'With text: "\\u0020a"' });
    expect(describe('padded', { text: 'a b', n: 5 })).toMatchObject({ detail: null });
  });

  it('says nothing more of a name of an app that has blanks run together, which the tool runs together itself, and shows a note as it is', () => {
    expect(reviewed('open_app', { name: 'My  Default Browser' }).detail).toBe(
      'The browser that Beekeeper remembers for you when it runs',
    );
    expect(reviewed('open_app', { name: 'vs  code' }).detail).toBeNull();
    const note = 'one  two\n\tthree';
    expect(reviewed('add_note', { text: note }).detail).toBe(note);
  });

  const ZONES = ['UTC', 'America/New_York', 'Europe/London', 'Asia/Kolkata', 'Australia/Lord_Howe'];
  const PIECES = [...'abAB1-"./ ', ' ', ' ', '\u00a0', '\u3000', 'é', 'e\u0301'];
  const phrase = (random: Random): string => {
    const text = random.text(1, 8, PIECES).trim();
    return text === '' ? 'x' : text;
  };
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0');
  const localIso = (date: Date): string =>
    `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;

  /** A moment ahead of `NOW`, written as the tools are told one: in UTC, in an offset, with parts of a second, or with no offset (the clock of this PC, which has to be set before). */
  function clock(random: Random): string {
    const base = NOW.getTime() + random.int(60_000, 300 * 86_400_000);
    const whole = base - (base % 1000);
    switch (random.int(0, 3)) {
      case 0:
        return new Date(whole).toISOString().replace('.000Z', 'Z');
      case 1:
        return new Date(base).toISOString();
      case 2: {
        const offset = random.pick([0, 60, -60, 330, -300, -240, 345, 570, 780]);
        const sign = offset < 0 ? '-' : '+';
        const written = `${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
        return `${new Date(whole + offset * 60_000).toISOString().slice(0, 19)}${sign}${written}`;
      }
      default:
        return localIso(new Date(whole));
    }
  }

  const levels = (random: Random, actions: readonly string[]): Record<string, unknown> => ({
    action: random.pick(actions),
    ...(random.chance(0.6) ? { percent: random.int(0, 100) } : {}),
    ...(random.chance(0.4) ? { amount: random.int(1, 100) } : {}),
  });
  const UNIT_IDS = UNITS.map((unit) => unit.id);

  const GENERATORS: Readonly<
    Record<keyof typeof WORKFLOW_TOOLS, (random: Random) => Record<string, unknown>>
  > = {
    open_app: (random) => ({ name: phrase(random) }),
    open_website: (random) => ({
      address: `${random.pick(['https://', 'http://', ''])}${random.pick(['example.test', 'Example.test', 'example.test:8080'])}${random.pick(['', '/', '/a', '/A', '/a/', '/ａ'])}${random.pick(['', '?q=1', '?q=2'])}${random.pick(['', '#x', '#X'])}`,
    }),
    search_web: (random) => ({
      query: phrase(random),
      ...(random.chance(0.5) ? { engine: random.pick(['google', 'bing']) } : {}),
    }),
    play_youtube: (random) => ({ query: phrase(random) }),
    open_windows_settings: (random) => ({
      page: random.pick(['wifi', 'bluetooth', 'display', 'sound']),
    }),
    set_volume: (random) => levels(random, ['set', 'up', 'down', 'mute', 'unmute', 'get']),
    set_brightness: (random) => levels(random, ['set', 'up', 'down', 'get']),
    set_dark_mode: (random) => ({ mode: random.pick(['dark', 'light', 'toggle']) }),
    start_timer: (random) => ({
      seconds: random.pick([1, 59, 60, 61, 90, 119, 120, 3599, 3600, 3601, 7200, 86_400]),
      ...(random.chance(0.5) ? { label: phrase(random) } : {}),
    }),
    set_alarm: (random) => ({
      at: clock(random),
      ...(random.chance(0.3) ? { repeating: true } : {}),
    }),
    set_reminder: (random) => ({
      text: phrase(random),
      at: clock(random),
      ...(random.chance(0.3) ? { repeating: random.chance(0.5) } : {}),
    }),
    add_note: (random) => ({
      text: random.text(1, 10, [...PIECES, '\n', '\t']).trim() || 'x',
    }),
    calculate: (random) => ({
      expression: random.text(1, 8, [...'0123456789+-*/(). ', '\u00a0']).trim() || '1',
    }),
    convert_units: (random) => ({
      value: random.pick([0, -0, 1, 5, 5.0000001, 0.1, 0.30000000000000004, 123_456_789_012_345]),
      from: random.pick(UNIT_IDS),
      to: random.pick(UNIT_IDS),
    }),
    get_time: (random) => ({
      ...(random.chance(0.5) ? { focus: random.pick(['time', 'date', 'day']) } : {}),
      ...(random.chance(0.7) ? { place: phrase(random) } : {}),
    }),
  };
  const TOOLS = Object.keys(GENERATORS) as Array<keyof typeof GENERATORS>;

  /** What the command is given of arguments: the slots of the plan as text, or nothing when the tool does not take them or refuses the plan. */
  function slotsOf(tool: string, args: unknown): string | null {
    const found = toolbox.get(tool);
    const parsed = found?.args.safeParse(args);
    if (found === undefined || parsed === undefined || !parsed.success) return null;
    const planned = found.plan(parsed.data, { now: NOW });
    return planned.ok ? JSON.stringify(planned.slots) : null;
  }

  /** The arguments of a step that are one change from those of another: one argument drawn again, or put out, or a text with its blanks, its case or its end changed, or a moment moved by a little. */
  function neighbour(
    random: Random,
    tool: keyof typeof GENERATORS,
    args: Record<string, unknown>,
  ): Record<string, unknown> {
    const fresh = GENERATORS[tool](random);
    const keys = [...Object.keys(args), ...Object.keys(fresh)];
    if (keys.length === 0) return fresh;
    const key = random.pick(keys);
    const next = { ...args };
    const value = next[key];
    if (key === 'at' && typeof value === 'string' && !Number.isNaN(Date.parse(value))) {
      const moved = Date.parse(value) + random.pick([1, 250, 999, 1000, 59_000, 60_000, 3_600_000]);
      next[key] = new Date(moved).toISOString();
    } else if (typeof value === 'string' && key !== 'at' && random.chance(0.5)) {
      next[key] = random.pick([
        value.replace(' ', '  '),
        value.replace(' ', '\u00a0'),
        value.replace('  ', ' '),
        `${value}.`,
        value.toUpperCase(),
        value.slice(0, -1) || 'x',
        value.replace(/^./u, 'é'),
      ]);
    } else if (Object.hasOwn(fresh, key)) {
      next[key] = fresh[key];
    } else {
      delete next[key];
    }
    return next;
  }

  let compared = 0;
  property(
    'two steps that give the command other slots are never shown in the same words, for any tool of the list, any zone of the clock and any arguments',
    (random, run) => {
      vi.stubEnv('TZ', random.pick(ZONES));
      const tool = random.pick(TOOLS);
      const first = GENERATORS[tool](random);
      const second = random.chance(0.85)
        ? neighbour(random, tool, first)
        : GENERATORS[tool](random);
      const slotsFirst = slotsOf(tool, first);
      const slotsSecond = slotsOf(tool, second);
      if (slotsFirst !== null && slotsSecond !== null && slotsFirst !== slotsSecond) {
        const a = stepOf(tool, first as ResolvedArgs);
        const b = stepOf(tool, second as ResolvedArgs);
        if (a !== null && b !== null && a.problem === null && b.problem === null) {
          compared += 1;
          expect(
            shown(a),
            `${tool}: ${JSON.stringify(first)} and ${JSON.stringify(second)} are given as ${slotsFirst} and ${slotsSecond}`,
          ).not.toBe(shown(b));
        }
      }
      // The pairs that were compared are a good many of the runs, so that the property is not an empty one.
      if (run === 799) expect(compared).toBeGreaterThan(200);
    },
    { runs: 800 },
  );

  property(
    'a moment is shown in UTC, to the millisecond, whatever zone the clock is in and however the moment was written',
    (random) => {
      vi.stubEnv('TZ', random.pick(ZONES));
      const tool = random.pick(['set_alarm', 'set_reminder'] as const);
      const at = clock(random);
      const step = stepOf(tool, tool === 'set_alarm' ? { at } : { text: 'call Leo', at });
      if (step === null || step.problem !== null) return;
      const exact = new Date(Date.parse(at)).toISOString().replace(/\.000Z$/, 'Z');
      expect(step.detail, at).toContain(`Exact time: ${exact} (UTC)`);
    },
    { runs: 300 },
  );

  // The window in which the user confirms has 16 lines of 64 characters in a page and at most twelve pages: a longer detail is paged, and what does not fit is not asked about.
  describe('in the window of confirmation', () => {
    const alarms = (count: number, text?: string): Workflow => {
      const parsed = parseWorkflow({
        format: 'beekeeper-workflow',
        version: 1,
        name: 'Morning',
        source: 'written',
        steps: Array.from({ length: count }, (_unused, index) => ({
          id: `s${index + 1}`,
          tool: text === undefined ? 'set_alarm' : 'set_reminder',
          args: {
            ...(text === undefined ? {} : { text }),
            at: new Date(Date.parse('2026-12-22T09:00:00Z') + index * 61_250).toISOString(),
          },
          maxRisk: 'low',
        })),
      });
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
      return parsed.workflow;
    };

    it('shows fifty alarms, each to the part of a second, whole in the pages, with the line of the exact moment for each', () => {
      vi.stubEnv('TZ', 'Europe/Paris');
      const review = reviewWorkflow(alarms(50), {}, toolboxDescriber({ toolbox, now: () => NOW }));
      expect(review.runnable).toBe(true);
      const confirmation = runConfirmation(review);
      if (!confirmation.ok) throw new Error(confirmation.reason);
      const text = confirmation.pages.map((page) => page.detail).join('\n');
      for (let index = 0; index < 50; index += 1) {
        const exact = new Date(Date.parse('2026-12-22T09:00:00Z') + index * 61_250).toISOString();
        expect(text, `step ${index + 1}`).toContain(
          `Exact time: ${exact.replace('.000Z', 'Z')} (UTC)`,
        );
      }
    });

    it('does not ask about fifty reminders that have long words when the pages cannot hold them whole, and does not cut one', () => {
      vi.stubEnv('TZ', 'Europe/Paris');
      const review = reviewWorkflow(
        alarms(50, 'x'.repeat(190)),
        {},
        toolboxDescriber({ toolbox, now: () => NOW }),
      );
      expect(review.runnable).toBe(true);
      expect(runConfirmation(review)).toEqual({ ok: false, reason: 'too-long' });
    });
  });
});

// c-cor 201401 F3 [P1] and c-sec 192847 F1 [P1], through the real tools and the real review: what the user confirms in the window of Windows is the text that the notes service keeps, to the tab and to the blanks at the
// ends of a line (the window showed a tab as a blank, and a line without the blanks at its ends). A joiner that the gate lets through is in no workflow: the format refuses every character that no reader sees.
describe('the window of Windows shows the note that the step saves', () => {
  const windowFor = (text: string): string => {
    const parsed = parseWorkflow({
      format: 'beekeeper-workflow',
      version: 1,
      name: 'Notes',
      source: 'written',
      steps: [{ id: 's1', tool: 'add_note', args: { text }, maxRisk: 'low' }],
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    const review = reviewWorkflow(parsed.workflow, {}, describeWith());
    expect(review.runnable).toBe(true);
    const confirmation = runConfirmation(review);
    if (!confirmation.ok) throw new Error(confirmation.reason);
    return confirmation.pages.map((page) => page.detail).join('\n');
  };

  it.each([
    ['a tab and a blank', 'name\tvalue', 'name value'],
    ['a blank at the end of a line', 'one \ntwo', 'one\ntwo'],
    ['an indent on the second line', 'one\ntwo', 'one\n  two'],
  ])('is two windows for two notes that differ in %s', (_what, first, second) => {
    expect(windowFor(first)).not.toBe(windowFor(second));
  });

  it('is one window for two texts that the notes service keeps as one note: it takes the blanks off the ends of a note', () => {
    expect(windowFor('  note ')).toBe(windowFor('note'));
  });

  it('cannot be made two windows by a joiner that the gate keeps: a workflow does not hold one, in a text of a step or in a value that it is given', () => {
    const persian = 'می\u200cخواهم';
    expect(
      parseWorkflow({
        format: 'beekeeper-workflow',
        version: 1,
        name: 'Notes',
        source: 'written',
        steps: [{ id: 's1', tool: 'add_note', args: { text: persian }, maxRisk: 'low' }],
      }),
    ).toMatchObject({ ok: false, problems: [{ code: 'bad-text' }] });

    const parsed = parseWorkflow({
      format: 'beekeeper-workflow',
      version: 1,
      name: 'Notes',
      source: 'written',
      params: [{ name: 'what', label: 'What', type: 'text', default: 'x' }],
      steps: [{ id: 's1', tool: 'add_note', args: { text: { param: 'what' } }, maxRisk: 'low' }],
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    expect(resolveParams(parsed.workflow, { what: persian })).toEqual({
      ok: false,
      problems: [{ param: 'what', code: 'bad-text' }],
    });
  });
});

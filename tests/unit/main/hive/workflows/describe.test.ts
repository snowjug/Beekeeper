import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { RISKS, riskRank } from '@shared/guardian/actions';
import { parseWorkflow, type ResolvedArgs, type Workflow } from '@shared/hive/workflow';
import { reviewWorkflow, WORKFLOW_TOOLS } from '@shared/hive/workflowReview';
import { toolboxDescriber } from '@main/hive/workflows/describe';
import { commandToolbox, Toolbox } from '@main/hive/tools/toolbox';
import { defineTool } from '@main/hive/tools/types';
import { NOW } from '../../commands/helpers';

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

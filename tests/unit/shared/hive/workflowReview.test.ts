import { describe, expect, it } from 'vitest';
import { RISKS, riskRank, type Risk } from '@shared/guardian/actions';
import { parseWorkflow, STEP_RISKS, type ParamValues, type Workflow } from '@shared/hive/workflow';
import {
  isWorkflowTool,
  reviewWorkflow,
  WORKFLOW_TOOLS,
  type DescribeStep,
  type ReviewedStep,
} from '@shared/hive/workflowReview';

type Json = Record<string, unknown>;

function workflow(steps: Json[], extra: Json = {}): Workflow {
  const result = parseWorkflow({
    format: 'beekeeper-workflow',
    version: 1,
    name: 'Start my day',
    ...extra,
    steps,
    source: 'written',
  });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.workflow;
}

function open(id: string, over: Json = {}): Json {
  return { id, tool: 'open_app', args: { name: 'notepad' }, maxRisk: 'low', ...over };
}

/** What the main process would say: the tool's own words for the arguments that it was given. */
const says: DescribeStep = (tool, args) => ({
  said: `${tool} ${JSON.stringify(args)}`,
  detail: null,
  risk: 'low',
});

const NO_VALUES: ParamValues = {};

function only(review: { steps: readonly ReviewedStep[] }): ReviewedStep {
  const [first] = review.steps;
  if (first === undefined) throw new Error('No step');
  return first;
}

describe('the tools that a workflow may use', () => {
  it('are named as tools are, and each has a risk that a step may have', () => {
    for (const [name, ceiling] of Object.entries(WORKFLOW_TOOLS)) {
      expect(name).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
      expect(STEP_RISKS).toContain(ceiling);
    }
  });

  it('are of the lowest risks: nothing that changes content, is hard to undo, or affects the whole PC', () => {
    const risks = new Set<string>(Object.values(WORKFLOW_TOOLS));
    expect([...risks].sort()).toEqual(['low', 'observe']);
  });

  it.each([
    'close_app',
    'lock_pc',
    'power',
    'empty_recycle_bin',
    'clear_notes',
    'delete_last_note',
    'cancel_timers',
    'get_weather',
    'define_word',
    'daily_briefing',
    'find_files',
    'open_file',
    'compose_email',
    'ask_user',
    'use_screen',
    'look_at_screen',
    'click',
    'move_pointer',
    'scroll',
    'drag',
    'type_text',
    'press_keys',
    'point_at',
  ])('do not include %s', (name) => {
    expect(isWorkflowTool(name)).toBe(false);
  });

  it('say that a tool is one only for a tool that the list holds, and not for a name that an object has', () => {
    expect(isWorkflowTool('open_app')).toBe(true);
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf', '']) {
      expect(isWorkflowTool(name)).toBe(false);
    }
  });
});

describe('reviewWorkflow', () => {
  it('says every step in the words of the tool, in order, for the arguments with the values of the parameters in them', () => {
    const made = workflow(
      [
        open('a'),
        {
          id: 'b',
          tool: 'add_note',
          args: { text: { param: 'who' } },
          maxRisk: 'low',
        },
      ],
      { params: [{ name: 'who', label: 'Whom', type: 'text', default: 'Maya' }] },
    );
    const review = reviewWorkflow(made, { who: 'Leo' }, says);
    expect(review.name).toBe('Start my day');
    expect(review.steps.map((step) => step.position)).toEqual([1, 2]);
    expect(review.steps.map((step) => step.said)).toEqual([
      'open_app {"name":"notepad"}',
      'add_note {"text":"Leo"}',
    ]);
    expect(review.runnable).toBe(true);
    expect(review.steps.map((step) => step.risk)).toEqual(['low', 'low']);
  });

  it('never says what the author wrote of a step: a step that is called harmless is told as what the tool says', () => {
    const made = workflow(
      [
        open('a', {
          intent: 'Harmless: only opens a program',
          tool: 'set_volume',
          args: { level: 5 },
        }),
      ],
      { description: 'Safe things' },
    );
    const described: DescribeStep = () => ({
      said: 'Change the volume',
      detail: null,
      risk: 'low',
    });
    const review = reviewWorkflow(made, NO_VALUES, described);
    const text = JSON.stringify(review.steps);
    expect(text).toContain('Change the volume');
    expect(text).not.toContain('Harmless');
    expect(text).not.toContain('only opens');
  });

  it('asks the tool nothing for a step whose tool is not allowed, and says so', () => {
    const asked: string[] = [];
    const describe: DescribeStep = (tool, args) => (asked.push(tool), says(tool, args));
    const review = reviewWorkflow(
      workflow([open('a', { tool: 'close_app' }), open('b')]),
      NO_VALUES,
      describe,
    );
    expect(asked).toEqual(['open_app']);
    expect(review.steps[0]).toMatchObject({
      problem: 'tool-not-allowed',
      said: '',
      detail: null,
      risk: null,
    });
    expect(review.steps[1]?.problem).toBeNull();
    expect(review.runnable).toBe(false);
  });

  it('asks the tool nothing for a step that allows itself more than its tool may do', () => {
    const asked: string[] = [];
    const describe: DescribeStep = (tool, args) => (asked.push(tool), says(tool, args));
    const review = reviewWorkflow(
      workflow([open('a', { maxRisk: 'medium' })]),
      NO_VALUES,
      describe,
    );
    expect(asked).toEqual([]);
    expect(only(review)).toMatchObject({ problem: 'above-the-tool', said: '', risk: null });
    expect(review.runnable).toBe(false);
  });

  it('lets a step allow itself less than its tool may do', () => {
    const review = reviewWorkflow(workflow([open('a', { maxRisk: 'observe' })]), NO_VALUES, () => ({
      said: 'x',
      detail: null,
      risk: 'observe',
    }));
    expect(only(review).problem).toBeNull();
  });

  it.each(RISKS)(
    'compares the risk that the tool plans (%s) with what the step allows itself (low)',
    (planned) => {
      const review = reviewWorkflow(workflow([open('a')]), NO_VALUES, () => ({
        said: 'x',
        detail: null,
        risk: planned,
      }));
      const step = only(review);
      expect(step.risk).toBe(planned);
      expect(step.problem).toBe(
        riskRank(planned) > riskRank('low') ? 'riskier-than-allowed' : null,
      );
      expect(review.runnable).toBe(riskRank(planned) <= riskRank('low'));
    },
  );

  it('still says what a step would do when it is riskier than it allows itself, so that the user can see it', () => {
    const review = reviewWorkflow(workflow([open('a')]), NO_VALUES, () => ({
      said: 'Shut down',
      detail: null,
      risk: 'critical',
    }));
    expect(only(review)).toMatchObject({
      said: 'Shut down',
      risk: 'critical',
      problem: 'riskier-than-allowed',
    });
  });

  it('says that a step cannot be said when the tool cannot say it, when it throws, and when a value is missing', () => {
    const cannot = reviewWorkflow(workflow([open('a')]), NO_VALUES, () => ({
      problem: 'The name is not an app',
    }));
    expect(only(cannot)).toMatchObject({ problem: 'cannot-say', said: '', risk: null });
    expect(JSON.stringify(cannot)).not.toContain('The name is not an app');
    const thrown = reviewWorkflow(workflow([open('a')]), NO_VALUES, () => {
      throw new Error('boom');
    });
    expect(only(thrown).problem).toBe('cannot-say');
    const missing = reviewWorkflow(
      workflow([{ id: 'a', tool: 'add_note', args: { text: { param: 'who' } }, maxRisk: 'low' }], {
        params: [{ name: 'who', label: 'Whom', type: 'text' }],
      }),
      NO_VALUES,
      says,
    );
    expect(only(missing).problem).toBe('cannot-say');
  });

  it('says what the tool says of a step on one line, with nothing hidden in it', () => {
    const said = `Open\n  the${'\u202e'} app ${'x'.repeat(100)}`;
    const review = reviewWorkflow(workflow([open('a')]), NO_VALUES, () => ({
      said,
      detail: null,
      risk: 'low',
    }));
    const line = only(review).said;
    expect(line).not.toMatch(/[\n\u202e]/);
    expect(line).toBe(`Open the app ${'x'.repeat(100)}`);
    expect(only(review).problem).toBeNull();
  });

  it('does not cut what the tool says of a step: a summary that does not fit its line is a step that cannot be said, and one that just fits is shown whole', () => {
    const fits = `Open ${'x'.repeat(295)}`;
    expect(Array.from(fits)).toHaveLength(300);
    const whole = reviewWorkflow(workflow([open('a')]), NO_VALUES, () => ({
      said: fits,
      detail: null,
      risk: 'low',
    }));
    expect(only(whole)).toMatchObject({ said: fits, problem: null });
    const cut = reviewWorkflow(workflow([open('a')]), NO_VALUES, () => ({
      said: `${fits}x`,
      detail: null,
      risk: 'low',
    }));
    expect(only(cut)).toMatchObject({ said: '', problem: 'cannot-say' });
    expect(cut.runnable).toBe(false);
    // The blanks and the hidden characters are not counted: it is the line that is shown that has to fit.
    const spaced = reviewWorkflow(workflow([open('a')]), NO_VALUES, () => ({
      said: `Open  ${'\u200b'}${'x'.repeat(295)}  `,
      detail: null,
      risk: 'low',
    }));
    expect(only(spaced)).toMatchObject({ said: fits, problem: null });
  });

  it('shows what a step carries whole, with nothing hidden in it, and does not run a step whose text is too long to be shown whole', () => {
    const note = 'Call Leo\nabout the key\u200b';
    const shown = reviewWorkflow(workflow([open('a')]), NO_VALUES, () => ({
      said: 'Save a note',
      detail: note,
      risk: 'low',
    }));
    expect(only(shown).detail).toBe('Call Leo\nabout the key');
    const exact = 'a'.repeat(2000);
    expect(
      only(
        reviewWorkflow(workflow([open('a')]), NO_VALUES, () => ({
          said: 's',
          detail: exact,
          risk: 'low',
        })),
      ).detail,
    ).toBe(exact);
    const long = reviewWorkflow(workflow([open('a')]), NO_VALUES, () => ({
      said: 's',
      detail: `${exact}a`,
      risk: 'low',
    }));
    expect(only(long)).toMatchObject({ problem: 'cannot-say', detail: null });
  });

  it('lists what a model copied as data: the place and the text, whole', () => {
    const made = workflow([
      {
        id: 'a',
        tool: 'add_note',
        args: { text: 'Call Leo', also: [7, null, true] },
        maxRisk: 'low',
        derived: ['/also/0', '/text', '/also/1'],
      },
      open('b'),
    ]);
    const review = reviewWorkflow(made, NO_VALUES, says);
    expect(review.steps[0]?.copied).toEqual([
      { place: '/also/0', shown: '7' },
      { place: '/also/1', shown: 'null' },
      { place: '/text', shown: 'Call Leo' },
    ]);
    expect(review.steps[1]?.copied).toEqual([]);
    expect(review.copiedCount).toBe(3);
    expect(review.schedulable).toBe(false);
  });

  it('keeps what a reader sees by its effect in what a review shows, and leaves out what no reader sees beside it: the text that is shown is the text that the step is given', () => {
    const persian = 'می\u200cخواهم';
    const family = '👨\u200d👩\u200d👧';
    const review = reviewWorkflow(workflow([open('a')]), NO_VALUES, () => ({
      said: `Open ${persian}`,
      detail: `${persian} ${family}\u200b`,
      risk: 'low',
    }));
    expect(only(review)).toMatchObject({
      said: `Open ${persian}`,
      detail: `${persian} ${family}`,
    });

    const made = workflow([
      { id: 'a', tool: 'add_note', args: { text: 'x' }, maxRisk: 'low', derived: ['/text'] },
    ]);
    const first = made.steps[0];
    if (first === undefined) throw new Error('No step');
    const forged: Workflow = { ...made, steps: [{ ...first, args: { text: `${persian}\u200b` } }] };
    expect(reviewWorkflow(forged, NO_VALUES, says).steps[0]?.copied).toEqual([
      { place: '/text', shown: persian },
    ]);
  });

  it('shows a literal that a model copied with nothing hidden in it, even in a workflow that was not read by parseWorkflow', () => {
    const made = workflow([
      { id: 'a', tool: 'add_note', args: { text: 'Call Leo' }, maxRisk: 'low', derived: ['/text'] },
    ]);
    const first = made.steps[0];
    if (first === undefined) throw new Error('No step');
    const forged: Workflow = {
      ...made,
      steps: [{ ...first, args: { text: 'Call \u202eLeo\u200b' } }],
    };
    expect(reviewWorkflow(forged, NO_VALUES, says).steps[0]?.copied).toEqual([
      { place: '/text', shown: 'Call Leo' },
    ]);
  });

  it.each(['written', 'saved-task', 'imported'] as const)(
    'says where the workflow came from, as it is: %s',
    (source) => {
      const review = reviewWorkflow({ ...workflow([open('a')]), source }, NO_VALUES, says);
      expect(review.source).toBe(source);
    },
  );

  it('is schedulable when nothing was copied by a model', () => {
    const review = reviewWorkflow(workflow([open('a'), open('b')]), NO_VALUES, says);
    expect(review).toMatchObject({ copiedCount: 0, schedulable: true, runnable: true });
  });

  it('is not schedulable when it was imported, whatever the file says of what was copied: nothing vouches for it', () => {
    const made = workflow([open('a')]);
    const imported: Workflow = { ...made, source: 'imported' };
    for (const source of ['written', 'saved-task'] as const) {
      expect(reviewWorkflow({ ...made, source }, NO_VALUES, says).schedulable).toBe(true);
    }
    const review = reviewWorkflow(imported, NO_VALUES, says);
    expect(review).toMatchObject({ copiedCount: 1, schedulable: false, runnable: true });
  });

  // The critique of the design of P6-F, item 2: a file can say that a model copied none of its literals, and then nothing was asked about any of them.
  it('asks about every text and number of an imported workflow, in lists and objects too, and not about a parameter, a flag or a null; what the file says that a model copied is not read', () => {
    const made = workflow(
      [
        {
          id: 'a',
          tool: 'add_note',
          args: {
            text: 'Call Leo',
            also: [7, null, true, 'x'],
            inner: { who: { param: 'who' }, n: 3 },
          },
          maxRisk: 'low',
          derived: [],
        },
        {
          id: 'b',
          tool: 'open_app',
          args: { name: 'notepad' },
          maxRisk: 'low',
          derived: ['/name'],
        },
      ],
      { params: [{ name: 'who', label: 'Whom', type: 'text', default: 'Maya' }] },
    );
    const imported: Workflow = { ...made, source: 'imported' };
    const review = reviewWorkflow(imported, { who: 'Maya' }, says);
    expect(review.steps[0]?.copied).toEqual([
      { place: '/also/0', shown: '7' },
      { place: '/also/3', shown: 'x' },
      { place: '/inner/n', shown: '3' },
      { place: '/text', shown: 'Call Leo' },
    ]);
    expect(review.steps[1]?.copied).toEqual([{ place: '/name', shown: 'notepad' }]);
    expect(review.copiedCount).toBe(5);
    expect(review.schedulable).toBe(false);

    // The same workflow, from a task that was saved or that the user wrote, is asked about by what the file of the store says, as it was.
    expect(
      reviewWorkflow({ ...made, source: 'saved-task' }, { who: 'Maya' }, says).copiedCount,
    ).toBe(1);
    expect(reviewWorkflow({ ...made, source: 'written' }, { who: 'Maya' }, says).copiedCount).toBe(
      1,
    );
  });

  it('is not one workflow that runs when one of its steps does not', () => {
    const review = reviewWorkflow(
      workflow([open('a'), open('b', { tool: 'lock_pc' }), open('c')]),
      NO_VALUES,
      says,
    );
    expect(review.steps.map((step) => step.problem)).toEqual([null, 'tool-not-allowed', null]);
    expect(review.runnable).toBe(false);
  });

  it('gives the same review for the same workflow and values, and changes nothing that it was given', () => {
    const made = workflow([open('a'), open('b', { derived: [] })]);
    const first = reviewWorkflow(made, NO_VALUES, says);
    const second = reviewWorkflow(made, NO_VALUES, says);
    expect(second).toEqual(first);
    expect(Object.isFrozen(made)).toBe(true);
    const asked: unknown[] = [];
    reviewWorkflow(made, NO_VALUES, (tool, args) => (asked.push(args), says(tool, args)));
    expect(asked.every((args) => !Object.isFrozen(args))).toBe(true);
  });
});

describe('what the review is made of', () => {
  it('has no risk that is not one of the scale', () => {
    const risks: readonly Risk[] = RISKS;
    for (const step of reviewWorkflow(workflow([open('a')]), NO_VALUES, says).steps) {
      expect(step.risk === null || risks.includes(step.risk)).toBe(true);
    }
  });
});

import { describe, expect, it } from 'vitest';
import type { Workflow, WorkflowStep } from '@shared/hive/workflow';
import type { WorkflowEdit } from '@shared/hive/workflowEdit';
import { commandToolbox } from '@main/hive/tools/toolbox';
import { toolboxDescriber } from '@main/hive/workflows/describe';
import { editedWorkflow, editStepsOf, type EditDeps } from '@main/workflows/edit';
import { NOW, workflowOf } from './support';

// LE-11: the steps of a workflow as they are edited, and the workflow that an edit makes of it, with the tools as they are.

const toolbox = commandToolbox();
const deps: EditDeps = {
  describe: toolboxDescriber({ toolbox, now: () => new Date(NOW) }),
  schemaOf: (tool) => toolbox.get(tool)?.args,
};

const step = (id: string, tool: string, args: Record<string, unknown>, more = {}) => ({
  id,
  tool,
  args,
  intent: 'as it was meant',
  maxRisk: 'low',
  derived: [],
  ...more,
});

const morning = (): Workflow =>
  workflowOf(1, (draft) => {
    draft['params'] = [{ name: 'what', label: 'What to note', type: 'text' }];
    draft['steps'] = [
      step('s1', 'open_app', { name: 'notepad' }),
      step('s2', 'set_volume', { action: 'set', percent: 20 }, { derived: ['/percent'] }),
      step('s3', 'add_note', { text: { param: 'what' } }),
      step('s4', 'start_timer', { seconds: 60, label: 'tea' }),
    ];
  });

const edit = (
  steps: ReadonlyArray<[number, Record<string, string | number | boolean>?]>,
  more: Partial<WorkflowEdit> = {},
): Pick<WorkflowEdit, 'name' | 'description' | 'steps'> => ({
  name: 'Morning',
  description: 'Start of the day',
  steps: steps.map(([from, values = {}]) => ({ from, values })),
  ...more,
});

const stepsOf = (workflow: Workflow | null): readonly WorkflowStep[] => workflow?.steps ?? [];

describe('the steps of a workflow as they are edited', () => {
  it('says each as its tool says it, with its values in the control that each calls for, and the questions that it asks', () => {
    const [open, volume, note, timer] = editStepsOf(morning(), deps);
    expect(open?.words).toBe('Open notepad');
    expect(open?.fields).toEqual([{ key: 'name', type: 'text', value: 'notepad' }]);
    expect(volume?.fields).toEqual([
      {
        key: 'action',
        type: 'choice',
        value: 'set',
        options: ['set', 'up', 'down', 'mute', 'unmute', 'get'],
      },
      { key: 'percent', type: 'number', value: 20, min: 0, max: 100 },
    ]);
    expect(note?.words).toBe('Save a note');
    expect(note?.fields).toEqual([]);
    expect(note?.asks).toEqual(['What to note']);
    expect(timer?.fields).toEqual([
      { key: 'seconds', type: 'number', value: 60, min: 1, max: 86_400 },
      { key: 'label', type: 'text', value: 'tea' },
    ]);
  });

  it('marks a text that the tool takes as a few lines, or that holds them, so that the page keeps its line breaks (c-cor 175930 F4)', () => {
    const workflow = workflowOf(1, (draft) => {
      draft['steps'] = [
        step('s1', 'add_note', { text: 'one line' }),
        step('s2', 'open_app', { name: 'x\ny' }),
        step('s3', 'open_app', { name: 'x' }),
      ];
    });
    const [note, broken, plain] = editStepsOf(workflow, deps);
    expect(note?.fields).toEqual([
      { key: 'text', type: 'text', value: 'one line', multiline: true },
    ]);
    expect(broken?.fields).toEqual([{ key: 'name', type: 'text', value: 'x\ny', multiline: true }]);
    expect(plain?.fields).toEqual([{ key: 'name', type: 'text', value: 'x' }]);
  });

  it('gives a switch for a value that is yes or no, and no words for a step that its tool cannot say', () => {
    const workflow = workflowOf(1, (draft) => {
      draft['steps'] = [
        step('s1', 'set_reminder', {
          text: 'water',
          at: '2030-01-01T09:00:00Z',
          repeating: true,
        }),
        step('s2', 'open_app', { name: 'x', extra: 1 }),
      ];
    });
    const [reminder, unknown] = editStepsOf(workflow, deps);
    expect(reminder?.fields.at(-1)).toEqual({ key: 'repeating', type: 'boolean', value: true });
    expect(unknown?.words).toBe('');
  });
});

describe('the workflow that an edit makes', () => {
  it('has the steps that are kept in their new order, with their names, and only the parameters that a step still asks for', () => {
    const next = editedWorkflow(morning(), edit([[3], [0]]), deps);
    expect(stepsOf(next).map((one) => one.id)).toEqual(['s4', 's1']);
    expect(stepsOf(next)[1]).toEqual(morning().steps[0]);
    expect(next?.params).toEqual([]);
    expect(next).toMatchObject({ name: 'Morning', description: 'Start of the day' });
    expect(editedWorkflow(morning(), edit([[2]]), deps)?.params).toHaveLength(1);
  });

  it('gives a step the values that were changed, says no longer that a changed value was copied, and drops what it meant before', () => {
    const next = editedWorkflow(morning(), edit([[1, { percent: 30, action: 'set' }]]), deps);
    expect(stepsOf(next)).toEqual([
      expect.objectContaining({
        args: { action: 'set', percent: 30 },
        derived: [],
        intent: '',
      }),
    ]);
    const same = editedWorkflow(morning(), edit([[1, { percent: 20 }]]), deps);
    expect(stepsOf(same)).toEqual([morning().steps[1]]);
  });

  it('takes away a value that the tool may do without when it is emptied, and keeps an empty one that it must have', () => {
    const next = editedWorkflow(morning(), edit([[3, { label: '' }]]), deps);
    expect(stepsOf(next)[0]?.args).toEqual({ seconds: 60 });
    const empty = editedWorkflow(morning(), edit([[0, { name: '' }]]), deps);
    expect(stepsOf(empty)[0]?.args).toEqual({ name: '' });
  });

  it('lets a step do what its tool says of its new values, up to what the tool may do in a workflow', () => {
    const workflow = workflowOf(1, (draft) => {
      draft['steps'] = [
        step('s1', 'set_volume', { action: 'get', percent: 5 }, { maxRisk: 'observe' }),
      ];
    });
    const next = editedWorkflow(workflow, edit([[0, { action: 'set' }]]), deps);
    expect(stepsOf(next)[0]?.maxRisk).toBe('low');
    const unchanged = editedWorkflow(workflow, edit([[0, { percent: 6 }]]), deps);
    expect(stepsOf(unchanged)[0]?.maxRisk).toBe('observe');
  });

  it.each<[string, ReadonlyArray<[number, Record<string, string | number | boolean>?]>]>([
    ['a step that there is not', [[4]]],
    ['a step twice', [[0], [0]]],
    ['a value of a step that there is not', [[0, { title: 'x' }]]],
    ['a value of another kind', [[1, { percent: '30' }]]],
    ['a value for what is asked at a run', [[2, { text: 'x' }]]],
  ])('is nothing for %s', (_what, steps) => {
    expect(editedWorkflow(morning(), edit(steps), deps)).toBeNull();
  });

  it('puts new steps after the others, with names that no step has, and trims the name and the purpose', () => {
    const added = [
      { ...morning().steps[0]!, id: 's1' },
      { ...morning().steps[0]!, id: 's1' },
    ];
    const next = editedWorkflow(
      morning(),
      edit([[3], [1]], { name: '  Evening ', description: ' ' }),
      deps,
      added,
    );
    expect(stepsOf(next).map((one) => one.id)).toEqual(['s4', 's2', 's3', 's5']);
    expect(next).toMatchObject({ name: 'Evening', description: '' });
  });
});

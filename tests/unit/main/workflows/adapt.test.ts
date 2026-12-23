import { describe, expect, it } from 'vitest';
import { MAX_INSTRUCTION_CHARS } from '@shared/hive/task';
import { commandToolbox } from '@main/hive/tools/toolbox';
import { toolboxDescriber } from '@main/hive/workflows/describe';
import { forTheRecord } from '@main/guardian/record';
import { adaptInstruction } from '@main/workflows/adapt';
import { NOW, workflowOf } from './support';

// LE-04, LE-09: the words of the task that a workflow is handed to Beekeeper as.

const toolbox = commandToolbox();
const describeStep = toolboxDescriber({ toolbox, now: () => new Date(NOW) });

const step = (id: string, tool: string, args: Record<string, unknown>) => ({
  id,
  tool,
  args,
  intent: '',
  maxRisk: 'low',
  derived: [],
});

describe('the task that a workflow is handed over as', () => {
  it('says the name, what it is for, each step as its tool says it, and to adapt rather than to repeat blindly', () => {
    const workflow = workflowOf(1, (draft) => {
      draft['name'] = 'Morning';
      draft['description'] = 'Start the day';
      draft['steps'] = [
        step('s1', 'open_app', { name: 'notepad' }),
        step('s2', 'add_note', { text: 'water the plants' }),
      ];
    });
    const adapted = adaptInstruction(workflow, describeStep);
    expect(adapted.ok).toBe(true);
    const text = adapted.ok ? adapted.instruction : '';
    expect(text.split('\n')).toEqual([
      'Carry out my routine “Morning”.',
      'What it is for: Start the day',
      'Its steps were:',
      '1. Open notepad',
      expect.stringContaining('2. Save a note') as string,
      expect.stringContaining('find another way') as string,
    ]);
    expect(text).toContain('water the plants');
  });

  it('is kept by the audit log only as a label, for it has several lines (PRIVACY.md says so, c-cor 012134 F2)', () => {
    const workflow = workflowOf(1, (draft) => {
      draft['steps'] = [step('s1', 'add_note', { text: 'water the plants' })];
    });
    const adapted = adaptInstruction(workflow, describeStep);
    const text = adapted.ok ? adapted.instruction : '';
    expect(text).toContain('water the plants');
    expect(forTheRecord(text)).not.toContain('water the plants');
  });

  it('is not made of a step that cannot be described, or with a value that has no default', () => {
    const unknown = workflowOf(1, (draft) => {
      draft['steps'] = [step('s1', 'open_app', { name: 'x', extra: 1 })];
    });
    expect(adaptInstruction(unknown, describeStep)).toEqual({ ok: false, reason: 'not-eligible' });
    const asks = workflowOf(1, (draft) => {
      draft['params'] = [{ name: 'who', label: 'Whom', type: 'text' }];
      draft['steps'] = [step('s1', 'add_note', { text: { param: 'who' } })];
    });
    expect(adaptInstruction(asks, describeStep)).toEqual({ ok: false, reason: 'not-eligible' });
  });

  it('is not longer than the words of a task may be', () => {
    const long = workflowOf(1, (draft) => {
      // Each note is as long as a note may be: the two together are more than a task may say.
      draft['steps'] = [
        step('s1', 'add_note', { text: 'x'.repeat(MAX_INSTRUCTION_CHARS / 2) }),
        step('s2', 'add_note', { text: 'y'.repeat(MAX_INSTRUCTION_CHARS / 2) }),
      ];
    });
    expect(adaptInstruction(long, describeStep)).toEqual({ ok: false, reason: 'too-long' });
  });

  it('counts the words as the task that takes them does, so that none of an approved task is cut (c-cor 175930 F5)', () => {
    // Each of these letters is two units to the task: 500 are as long as a note may be.
    const wide = '𠮷'.repeat(MAX_INSTRUCTION_CHARS / 4);
    const long = workflowOf(1, (draft) => {
      draft['steps'] = [
        step('s1', 'add_note', { text: wide }),
        step('s2', 'add_note', { text: wide }),
      ];
    });
    expect(adaptInstruction(long, describeStep)).toEqual({ ok: false, reason: 'too-long' });
  });
});

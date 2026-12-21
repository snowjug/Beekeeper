import { describe, expect, it } from 'vitest';
import { isSimpleRequest, SHORT_REQUEST_CHARS, thinkingFor } from '@main/hive/queen/mode';
import { PLAN_OPTIONS } from '@main/hive/queen/planner';

describe('a request that is simple', () => {
  it.each([
    'open Notepad',
    'turn the volume down',
    'find my latest invoice',
    '  set a timer for ten minutes  ',
  ])('is short, in one line and one sentence, with one thing to do: %s', (request) => {
    expect(isSimpleRequest(request)).toBe(true);
  });

  it.each([
    ['nothing', '   '],
    ['a request for several steps', 'first open the report, then e-mail it to Priya'],
    ['a request with a "then" in it', 'open Notepad then Word'],
    ['a second thing to do after an "and"', 'find my latest invoice and open it'],
    ['one that is too long', `open ${'the report '.repeat(20)}`],
    ['two lines', 'open the report\nand read it to me'],
    ['two lines with no other sign of a second thing', 'open Notepad\nclose Word'],
    ['two sentences', 'Open the report. Check that the totals add up.'],
    ['a question with a second one', 'What is on my calendar? Move the meeting.'],
  ])('is not: %s', (_what, request) => {
    expect(isSimpleRequest(request)).toBe(false);
  });

  it('is short up to the bound and not beyond it', () => {
    expect(isSimpleRequest(`open ${'a'.repeat(SHORT_REQUEST_CHARS - 5)}`)).toBe(true);
    expect(isSimpleRequest(`open ${'a'.repeat(SHORT_REQUEST_CHARS - 4)}`)).toBe(false);
  });
});

describe('what a task is planned with', () => {
  it('is the careful models, as it always was, when the user did not choose', () => {
    expect(thinkingFor('deliberate', 'open Notepad')).toEqual({
      options: PLAN_OPTIONS,
      escalates: false,
    });
    expect(PLAN_OPTIONS.mode).toBe('deliberate');
  });

  it('is the quick models, and stays with them, when the user chose them', () => {
    expect(thinkingFor('fast', 'first open the report, then e-mail it to Priya')).toEqual({
      options: { ...PLAN_OPTIONS, mode: 'fast' },
      escalates: false,
    });
  });

  it('is automatic: the quick models for a simple request, which may turn to the careful ones, and the careful ones for the rest', () => {
    expect(thinkingFor('auto', 'open Notepad')).toEqual({
      options: { ...PLAN_OPTIONS, mode: 'fast' },
      escalates: true,
    });
    expect(thinkingFor('auto', 'first open the report, then e-mail it to Priya')).toEqual({
      options: PLAN_OPTIONS,
      escalates: false,
    });
  });

  it('asks for a model that can use tools in every mode', () => {
    for (const mode of ['deliberate', 'fast', 'auto'] as const) {
      expect(thinkingFor(mode, 'open Notepad').options.needs).toEqual(['tools']);
    }
  });
});

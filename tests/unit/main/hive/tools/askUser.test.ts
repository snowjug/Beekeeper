import { describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@main/ai/chat';
import { ASK_USER, askUserTool, createAskUser } from '@main/hive/tools/askUser';
import { toolDefinition } from '@main/hive/tools/types';

const call = (args: unknown, raw?: string): ToolCall => ({
  id: 'call-1',
  name: ASK_USER,
  arguments: raw ?? JSON.stringify(args),
});

function setup(answer: string | null = 'priya@example.com') {
  const ask = vi.fn((_question: string, _signal: AbortSignal) => Promise.resolve(answer));
  const handler = createAskUser({ ask });
  return { ask, handler };
}

describe('asking the user', () => {
  it('puts the question to the user and hands their answer back, in their words and in quotes', async () => {
    const { ask, handler } = setup();
    const controller = new AbortController();
    const outcome = await handler(
      call({ question: 'What is Priya’s e-mail address?' }),
      controller.signal,
    );
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]).toEqual(['What is Priya’s e-mail address?', controller.signal]);
    expect(outcome).toEqual({
      tool: 'ask_user',
      status: 'done',
      summary: 'Asked: What is Priya’s e-mail address?',
      observation: 'The user answered: "priya@example.com"',
      cards: [],
      // The answer is the user's own words: nothing that was read is in it.
      accounted: true,
    });
  });

  it('keeps an answer to one line of at most five hundred characters', async () => {
    const { handler } = setup(`  first\n\nsecond   third ${'x'.repeat(900)}  `);
    const outcome = await handler(call({ question: 'Which?' }), new AbortController().signal);
    expect(outcome.status).toBe('done');
    expect(outcome.observation.startsWith('The user answered: "first second third xxx')).toBe(true);
    expect(outcome.observation.length).toBeLessThan(540);
    expect(outcome.observation).not.toContain('\n');
  });

  it('says not to guess when the user did not answer, whether they closed the question or typed nothing', async () => {
    for (const answer of [null, '', '   ']) {
      const { handler } = setup(answer);
      const outcome = await handler(call({ question: 'Which?' }), new AbortController().signal);
      expect(outcome).toMatchObject({ status: 'declined', summary: 'Asked: Which?' });
      expect(outcome.observation).toBe(
        'The user did not answer, so do not guess it. Say what you could not do.',
      );
    }
  });

  it('ends the step as stopped when the task was stopped while the question was open', async () => {
    const controller = new AbortController();
    const ask = vi.fn(() => {
      controller.abort();
      return Promise.resolve('too late');
    });
    const outcome = await createAskUser({ ask })(call({ question: 'Which?' }), controller.signal);
    expect(outcome).toMatchObject({ status: 'stopped', observation: 'The user stopped the task.' });
  });

  it('refuses a question that is not one, without asking the user anything', async () => {
    const { ask, handler } = setup();
    const signal = new AbortController().signal;
    for (const bad of [
      {},
      { question: '' },
      { question: 'a\nb' },
      { question: 'x'.repeat(301) },
      { question: 'Which?', extra: 1 },
    ]) {
      const outcome = await handler(call(bad), signal);
      expect(outcome.status, JSON.stringify(bad)).toBe('refused');
      expect(outcome.observation).toMatch(/^The arguments were not accepted \(/);
    }
    const broken = await handler(call(null, '{"question": '), signal);
    expect(broken).toMatchObject({
      status: 'refused',
      observation: 'The arguments were not valid JSON.',
    });
    expect((await handler(call(null, ''), signal)).status).toBe('refused');
    expect(ask).not.toHaveBeenCalled();
  });

  it('is shown to a model as a tool with one required line of text', () => {
    expect(toolDefinition(askUserTool)).toMatchObject({
      name: 'ask_user',
      parameters: { type: 'object', required: ['question'], additionalProperties: false },
    });
    expect(askUserTool.plan({ question: 'x' }, { now: new Date() })).toMatchObject({ ok: false });
  });
});

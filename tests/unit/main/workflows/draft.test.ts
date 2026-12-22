import { describe, expect, it } from 'vitest';
import type { ChatRequest } from '@main/ai/chat';
import type { RunEvent } from '@main/ai/fallback';
import { MAX_RECORDED_ARGUMENT_CHARS, OVERSIZED_ARGUMENTS } from '@main/hive/workflows/collect';
import { DRAFT_SYSTEM, draftCalls, type DraftModel } from '@main/workflows/draft';

// LE-05: the one request that asks a model for the steps of what the user wrote.

const call = (name: string, args: string): RunEvent => ({
  type: 'tool-call',
  call: { id: name, name, arguments: args },
});

const answering = (events: readonly RunEvent[]) => {
  const asked: ChatRequest[] = [];
  const model: DraftModel = {
    isAvailable: () => true,
    async *run(request) {
      asked.push(request);
      await Promise.resolve();
      yield* events;
    },
  };
  return { model, asked };
};

const signal = new AbortController().signal;
const TOOLS = [{ name: 'open_app', description: 'Open an app.', parameters: { type: 'object' } }];

describe('the request for a draft', () => {
  it('gives the model the words and the tools and nothing else, and keeps the calls in order as calls that ran nothing', async () => {
    const { model, asked } = answering([
      { type: 'text', delta: 'Here are the steps.' },
      call('open_app', '{"name":"notepad"}'),
      call('set_volume', '{"action":"set","percent":20}'),
      { type: 'done', reason: 'tool-calls' },
    ]);
    await expect(draftCalls(model, TOOLS, 'open notepad', signal)).resolves.toEqual({
      calls: [
        { tool: 'open_app', arguments: '{"name":"notepad"}', status: 'done' },
        { tool: 'set_volume', arguments: '{"action":"set","percent":20}', status: 'done' },
      ],
      finish: 'tool-calls',
      over: 0,
    });
    expect(asked).toEqual([
      {
        messages: [
          { role: 'system', content: DRAFT_SYSTEM },
          { role: 'user', content: 'open notepad' },
        ],
        tools: TOOLS,
        toolChoice: 'auto',
      },
    ]);
  });

  it('keeps only the calls of the provider that answered, when one before it failed half way', async () => {
    const info = { id: 'a', label: 'A', model: 'a', local: true } as never;
    const { model } = answering([
      { type: 'provider', info },
      call('open_app', '{"name":"mail"}'),
      { type: 'provider', info },
      call('open_app', '{"name":"notepad"}'),
    ]);
    await expect(draftCalls(model, TOOLS, 'x', signal)).resolves.toMatchObject({
      calls: [{ arguments: '{"name":"notepad"}' }],
      finish: null,
    });
  });

  it('keeps arguments that no workflow could hold as ones that cannot be read, and at most a hundred calls', async () => {
    const huge = `{"text":"${'a'.repeat(MAX_RECORDED_ARGUMENT_CHARS)}"}`;
    const one = answering([call('add_note', huge)]);
    await expect(draftCalls(one.model, TOOLS, 'x', signal)).resolves.toMatchObject({
      calls: [{ arguments: OVERSIZED_ARGUMENTS }],
    });
    const many = answering(Array.from({ length: 101 }, () => call('get_time', '{}')));
    const answer = await draftCalls(many.model, TOOLS, 'x', signal);
    expect(answer.calls).toHaveLength(100);
    expect(answer.over).toBe(1);
  });

  it('counts past the most only the calls of the provider that answered', async () => {
    const info = { id: 'a', label: 'A', model: 'a', local: true } as never;
    const { model } = answering([
      ...Array.from({ length: 102 }, () => call('get_time', '{}')),
      { type: 'provider', info },
      call('open_app', '{"name":"notepad"}'),
    ]);
    await expect(draftCalls(model, TOOLS, 'x', signal)).resolves.toMatchObject({ over: 0 });
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import type { ChatEvent, ChatRequest } from '@main/ai/chat';
import { AiError } from '@main/ai/errors';
import { createWireProvider } from '@main/ai/openaiWire';

const INFO: ProviderInfo = {
  id: 'fake',
  label: 'Fake',
  kind: 'openai-compatible',
  model: 'fake-model',
  local: false,
  tier: 'fast',
  capabilities: ['tools'],
  price: { inputPerMillion: 1, outputPerMillion: 1 },
};

const REQUEST: ChatRequest = { messages: [{ role: 'user', content: 'Test' }] };
const encoder = new TextEncoder();

/** One server-sent event. */
const event = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`;
const DONE = 'data: [DONE]\n\n';

function sseResponse(chunks: readonly string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

/** What a provider hands over, and what it fails with, for a server that answers with these events. */
async function answerOf(
  chunks: readonly string[],
): Promise<{ events: ChatEvent[]; error: AiError | null }> {
  const provider = createWireProvider({
    info: INFO,
    url: 'https://fake.invalid/v1/chat/completions',
    headers: () => ({}),
    fetch: vi.fn(() => Promise.resolve(sseResponse(chunks))),
  });
  const events: ChatEvent[] = [];
  try {
    for await (const item of provider.stream(REQUEST, new AbortController().signal)) {
      events.push(item);
    }
    return { events, error: null };
  } catch (error) {
    if (!(error instanceof AiError)) throw error;
    return { events, error };
  }
}

describe('an answer that comes with more than one choice', () => {
  // A request asks for one answer, and the first choice (the one that is numbered 0) is it. What a server writes for another is
  // billed all the same, and is never handed over, never put together with what the answer calls, and never says when it ends.
  const call = (id: string, args: string) => ({
    index: 0,
    id,
    function: { name: 'open_app', arguments: args },
  });
  const choice = (
    index: number | undefined,
    delta: Record<string, unknown>,
    finish_reason: string | null = null,
  ) => ({ ...(index === undefined ? {} : { index }), delta, finish_reason });
  const frame = (...choices: unknown[]) => event({ choices });
  const handedOver = (events: readonly ChatEvent[]): ChatEvent[] =>
    events.filter(
      (item) => item.type === 'text' || item.type === 'tool-call' || item.type === 'done',
    );
  const texts = (events: readonly ChatEvent[]): string =>
    events.flatMap((item) => (item.type === 'text' ? [item.delta] : [])).join('');
  const calls = (events: readonly ChatEvent[]): ChatEvent[] =>
    events.filter((item) => item.type === 'tool-call');
  const kinds = (events: readonly ChatEvent[]): string[] => events.map((item) => item.type);

  it('does not join the calls of independent choices into a call that no choice made: the call of the first is handed over, and what the other wrote is counted', async () => {
    const { events, error } = await answerOf([
      frame(
        choice(0, { tool_calls: [call('c0', '{"app":"notepad"}')] }),
        choice(1, { tool_calls: [call('c1', '{"app":"calculator"}')] }),
      ),
      frame(choice(0, {}, 'tool_calls'), choice(1, {}, 'tool_calls')),
      DONE,
    ]);
    expect(error).toBeNull();
    expect(events).toEqual([
      {
        type: 'tool-call',
        call: { id: 'c0', name: 'open_app', arguments: '{"app":"notepad"}' },
      },
      { type: 'withheld', characters: 'open_app'.length + '{"app":"calculator"}'.length },
      { type: 'done', reason: 'tool-calls' },
    ]);
  });

  it('selects the first choice instead of joining independent texts, and counts the other as written', async () => {
    const { events, error } = await answerOf([
      frame(
        choice(0, { content: 'First alternative' }),
        choice(1, { content: 'Second alternative' }),
      ),
      frame(choice(0, {}, 'stop'), choice(1, {}, 'stop')),
      DONE,
    ]);
    expect(error).toBeNull();
    expect(texts(events)).toBe('First alternative');
    expect(events).toEqual([
      { type: 'text', delta: 'First alternative' },
      { type: 'withheld', characters: 'Second alternative'.length },
      { type: 'done', reason: 'stop' },
    ]);
  });

  it('takes the choice that is numbered 0, wherever it stands in the frame, and not the first or the last of them', async () => {
    const { events, error } = await answerOf([
      frame(
        choice(2, { content: 'Third' }),
        choice(0, { content: 'First' }),
        choice(1, { content: 'Second' }),
      ),
      frame(choice(1, {}, 'stop'), choice(2, {}, 'stop'), choice(0, {}, 'stop')),
      DONE,
    ]);
    expect(error).toBeNull();
    expect(texts(events)).toBe('First');
    expect(events).toContainEqual({
      type: 'withheld',
      characters: 'Third'.length + 'Second'.length,
    });
  });

  it('takes the words of the first choice from every frame, though the others speak in between', async () => {
    const { events, error } = await answerOf([
      frame(choice(0, { content: 'One ' })),
      frame(choice(1, { content: 'other ' })),
      frame(choice(0, { content: 'answer' }), choice(1, { content: 'words' })),
      frame(choice(0, {}, 'stop')),
      DONE,
    ]);
    expect(error).toBeNull();
    expect(texts(events)).toBe('One answer');
    expect(events).toContainEqual({
      type: 'withheld',
      characters: 'other '.length + 'words'.length,
    });
  });

  it('does not take the pieces of a call that has no index for the pieces of the call of another choice', async () => {
    const piece = (fields: Record<string, unknown>) => ({ type: 'function', ...fields });
    const { events, error } = await answerOf([
      frame(
        choice(0, {
          tool_calls: [piece({ id: 'c0', function: { name: 'open_app', arguments: '{"app":' } })],
        }),
      ),
      frame(choice(1, { tool_calls: [piece({ function: { arguments: '"other"}' } })] })),
      frame(choice(0, { tool_calls: [piece({ function: { arguments: '"notepad"}' } })] })),
      frame(choice(0, {}, 'tool_calls')),
      DONE,
    ]);
    expect(error).toBeNull();
    expect(calls(events)).toEqual([
      {
        type: 'tool-call',
        call: { id: 'c0', name: 'open_app', arguments: '{"app":"notepad"}' },
      },
    ]);
  });

  it('is not finished by a choice that finished, and says why it stopped as the first choice says, and not another', async () => {
    const cut = await answerOf([
      frame(choice(0, { content: 'Par' }), choice(1, { content: 'Alt' }, 'stop')),
      DONE,
    ]);
    expect(cut.error).toBeNull();
    expect(kinds(cut.events)).not.toContain('done');
    const whole = await answerOf([
      frame(choice(0, { content: 'Done' }), choice(1, { content: 'Alt' }, 'length')),
      frame(choice(0, {}, 'stop')),
      DONE,
    ]);
    expect(whole.events.at(-1)).toEqual({ type: 'done', reason: 'stop' });
  });

  it('does not take a call of another choice for a call of the answer when it says whether there were any', async () => {
    const { events, error } = await answerOf([
      frame(
        choice(0, { content: 'Hi' }),
        choice(1, { tool_calls: [call('c1', '{"app":"calculator"}')] }),
      ),
      frame(choice(0, {}, 'stop'), choice(1, {}, 'tool_calls')),
      DONE,
    ]);
    expect(error).toBeNull();
    expect(calls(events)).toEqual([]);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' });
  });

  it('takes a choice that has no index for the first, as a server that numbers nothing means it', async () => {
    const { events, error } = await answerOf([
      frame(choice(undefined, { content: 'Hello' }), choice(1, { content: 'other' })),
      frame(choice(undefined, {}, 'stop')),
      DONE,
    ]);
    expect(error).toBeNull();
    expect(texts(events)).toBe('Hello');
    expect(events).toContainEqual({ type: 'withheld', characters: 'other'.length });
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' });
  });

  it('is no answer when none of the choices is the first: it is a failure of the server, said after what the others wrote is counted', async () => {
    const { events, error } = await answerOf([
      frame(choice(1, { content: 'Only' })),
      frame(choice(1, {}, 'stop')),
      event({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } }),
      DONE,
    ]);
    expect(error).toMatchObject({ kind: 'server', billable: true });
    expect(handedOver(events)).toEqual([]);
    expect(events).toEqual([
      { type: 'usage', inputTokens: 10, outputTokens: 2 },
      { type: 'withheld', characters: 'Only'.length },
    ]);
  });

  it.each([[-1], [1.5], ['0'], [{}], [[0]]])(
    'cannot read a choice whose index is %j: the frame is lost, as one that cannot be read is, and what can be read in it is counted',
    async (index) => {
      const { events, error } = await answerOf([
        frame({ index, delta: { content: 'abc' } }),
        frame(choice(0, {}, 'stop')),
        DONE,
      ]);
      expect(error).toMatchObject({ kind: 'server' });
      expect(texts(events)).toBe('');
      expect(events).toEqual([{ type: 'withheld', characters: 'abc'.length }]);
    },
  );

  it('counts the calls of a frame that is lost for each choice, and not as one call with the name of the first and the arguments of both', async () => {
    const { events, error } = await answerOf([
      frame(
        choice(0, { tool_calls: [call('c0', '{"a":1}')] }),
        choice(1, { tool_calls: [call('c1', '{"b":22}')] }),
        7,
      ),
      DONE,
    ]);
    expect(error).toMatchObject({ kind: 'server' });
    expect(calls(events)).toEqual([]);
    expect(events).toEqual([
      {
        type: 'withheld',
        characters: 2 * 'open_app'.length + '{"a":1}'.length + '{"b":22}'.length,
      },
    ]);
  });

  it('goes on counting what the choices that are not the first write only as far as an answer may go', async () => {
    const big = 'x'.repeat(900_000);
    const { events, error } = await answerOf([
      frame(choice(1, { content: big })),
      frame(choice(1, { content: big })),
      frame(choice(1, { content: big })),
      frame(choice(1, { content: 'never counted' })),
    ]);
    expect(error).toMatchObject({ kind: 'server' });
    expect(events).toEqual([{ type: 'withheld', characters: 3 * big.length }]);
  });

  it('is still refused when a choice that is not the first holds a refusal: the filter said that the answer was declined, and none of its words are handed over', async () => {
    const { events, error } = await answerOf([
      frame(choice(0, { content: 'First' }), choice(1, { refusal: 'No' })),
      frame(choice(0, {}, 'stop')),
      DONE,
    ]);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(texts(events)).toBe('');
    expect(events).toEqual([{ type: 'withheld', characters: 'First'.length + 'No'.length }]);
  });
});

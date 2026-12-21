import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import type { ChatEvent, ChatRequest } from '@main/ai/chat';
import { AiError } from '@main/ai/errors';
import { createWireProvider } from '@main/ai/openaiWire';
import { propertyAsync } from '../../support/property';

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
    index: number | null | undefined,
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

  it.each([[-1], [1.5], ['0'], [{}], [[0]], [2 ** 53], [1e21]])(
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

  describe('a frame with two choices that are the same alternative', () => {
    // Two choices that are numbered alike, or that have no number (which makes both of them the first), do not say which of them goes
    // on from which. What one of them writes of a call is never put together with what the other writes: the two halves of the
    // arguments of two completions are no call that any completion made. Such a frame cannot be read, as a frame that is spoilt cannot.
    type Numbering = number | null | undefined;
    const FIRST_HALF = '{"name":';
    const SECOND_HALF = '"calculator"}';
    const halves = (first: Numbering, second: Numbering) => [
      frame(
        choice(first, { tool_calls: [call('call-1', FIRST_HALF)] }),
        choice(second, { tool_calls: [call('call-1', SECOND_HALF)] }),
      ),
      frame(choice(0, {}, 'tool_calls')),
      DONE,
    ];
    const ALIKE: ReadonlyArray<[string, Numbering, Numbering]> = [
      ['both without an index', undefined, undefined],
      ['both numbered 0', 0, 0],
      ['one without an index and one numbered 0', undefined, 0],
      ['one numbered 0 and one without an index', 0, undefined],
      ['one with a null index and one numbered 0', null, 0],
    ];

    it.each(ALIKE)(
      'does not put the halves of a call together when the two choices are %s: no call is handed over, and the server has failed',
      async (_which, first, second) => {
        const { events, error } = await answerOf(halves(first, second));
        expect(calls(events)).toEqual([]);
        expect(error).toMatchObject({ kind: 'server' });
      },
    );

    it.each(ALIKE)(
      'hands over no word of two choices that are %s, and counts the words of both',
      async (_which, first, second) => {
        const { events, error } = await answerOf([
          frame(choice(first, { content: 'Hel' }), choice(second, { content: 'lo' })),
          frame(choice(0, {}, 'stop')),
          DONE,
        ]);
        expect(error).toMatchObject({ kind: 'server' });
        expect(handedOver(events)).toEqual([]);
        expect(events).toEqual([{ type: 'withheld', characters: 'Hel'.length + 'lo'.length }]);
      },
    );

    it.each(ALIKE)(
      'counts what each of two choices that are %s wrote, the name of its call too, and not as one call with the name of the first and the arguments of both',
      async (_which, first, second) => {
        const { events } = await answerOf(halves(first, second));
        expect(events).toEqual([
          {
            type: 'withheld',
            characters: 2 * 'open_app'.length + FIRST_HALF.length + SECOND_HALF.length,
          },
        ]);
      },
    );

    it('says what the frame says it used before it is lost, so that the request is counted as the provider counted it', async () => {
      const { events, error } = await answerOf([
        event({
          choices: [choice(undefined, { content: 'ab' }), choice(0, { content: 'c' })],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
        DONE,
      ]);
      expect(error).toMatchObject({ kind: 'server' });
      expect(events).toEqual([
        { type: 'usage', inputTokens: 10, outputTokens: 3 },
        { type: 'withheld', characters: 'abc'.length },
      ]);
    });

    it('does not finish a call that an earlier frame began with the pieces of such a frame: none of it is handed over, and each piece is counted once', async () => {
      const piece = (args: string) => ({ index: 0, function: { arguments: args } });
      const { events, error } = await answerOf([
        frame(choice(0, { tool_calls: [call('c0', '{"app":')] })),
        frame(
          choice(undefined, { tool_calls: [piece('"notepad"')] }),
          choice(0, { tool_calls: [piece('}')] }),
        ),
        frame(choice(0, {}, 'tool_calls')),
        DONE,
      ]);
      expect(error).toMatchObject({ kind: 'server' });
      expect(calls(events)).toEqual([]);
      expect(events).toEqual([
        {
          type: 'withheld',
          characters: 'open_app'.length + '{"app":'.length + '"notepad"'.length + '}'.length,
        },
      ]);
    });

    it('cannot read a frame in which two choices that are not the first are alike either: it is lost with all that it holds, and none of it is handed over', async () => {
      const { events, error } = await answerOf([
        frame(
          choice(0, { content: 'First' }),
          choice(1, { content: 'Second' }),
          choice(1, { content: 'Third' }),
        ),
        frame(choice(0, {}, 'stop')),
        DONE,
      ]);
      expect(error).toMatchObject({ kind: 'server' });
      expect(handedOver(events)).toEqual([]);
      expect(events).toEqual([
        { type: 'withheld', characters: 'First'.length + 'Second'.length + 'Third'.length },
      ]);
    });

    it('is still the refusal when such a frame holds one: a refusal is the answer, and nothing else in its frame takes it back', async () => {
      const { events, error } = await answerOf([
        frame(choice(undefined, { content: 'abc' }), choice(undefined, { refusal: 'No' })),
        DONE,
      ]);
      expect(error).toMatchObject({ kind: 'content-filter' });
      expect(handedOver(events)).toEqual([]);
      expect(events).toEqual([{ type: 'withheld', characters: 'abc'.length + 'No'.length }]);
    });

    const APART: ReadonlyArray<[string, Numbering, Numbering, string, string]> = [
      ['0 and 1', 0, 1, FIRST_HALF, SECOND_HALF],
      ['1 and 0', 1, 0, SECOND_HALF, FIRST_HALF],
      ['none and 1', undefined, 1, FIRST_HALF, SECOND_HALF],
      ['1 and none', 1, undefined, SECOND_HALF, FIRST_HALF],
      ['0 and 2', 0, 2, FIRST_HALF, SECOND_HALF],
      [
        '0 and the largest index that can be read',
        0,
        Number.MAX_SAFE_INTEGER,
        FIRST_HALF,
        SECOND_HALF,
      ],
    ];

    it.each(APART)(
      'keeps the halves of two choices that are numbered %s apart: the call of the first alternative is handed over as it is, and what the other wrote is counted',
      async (_which, first, second, answer, other) => {
        const { events, error } = await answerOf(halves(first, second));
        expect(error).toBeNull();
        expect(events).toEqual([
          { type: 'tool-call', call: { id: 'call-1', name: 'open_app', arguments: answer } },
          { type: 'withheld', characters: 'open_app'.length + other.length },
          { type: 'done', reason: 'tool-calls' },
        ]);
      },
    );

    it('still puts a call together from the pieces of a server that numbers nothing, one choice in each frame', async () => {
      const { events, error } = await answerOf([
        frame(choice(undefined, { tool_calls: [call('call-1', FIRST_HALF)] })),
        frame(
          choice(undefined, { tool_calls: [{ index: 0, function: { arguments: SECOND_HALF } }] }),
        ),
        frame(choice(undefined, {}, 'tool_calls')),
        DONE,
      ]);
      expect(error).toBeNull();
      expect(events).toEqual([
        {
          type: 'tool-call',
          call: { id: 'call-1', name: 'open_app', arguments: FIRST_HALF + SECOND_HALF },
        },
        { type: 'done', reason: 'tool-calls' },
      ]);
    });

    const LETTERS = [...'abcdefgh'];
    const NUMBERINGS: readonly Numbering[] = [undefined, null, 0, 0, 1, 2];

    propertyAsync(
      'is one answer exactly when no two choices of the frame are the same alternative, and every word that is not handed over is counted',
      async (random) => {
        const made = random.list(1, 4, (position) => ({
          // `pick` takes `undefined` for nothing to pick, and a choice without an index is one of the cases.
          index: NUMBERINGS[random.int(0, NUMBERINGS.length - 1)],
          content: random.chance(0.6) ? random.text(1, 6, LETTERS) : '',
          args: random.chance(0.5) ? random.text(1, 6, LETTERS) : undefined,
          id: `call-${position}`,
        }));
        const written = (item: (typeof made)[number]): number =>
          item.content.length +
          (item.args === undefined ? 0 : 'open_app'.length + item.args.length);
        const { events, error } = await answerOf([
          frame(
            ...made.map((item) =>
              choice(item.index, {
                ...(item.content === '' ? {} : { content: item.content }),
                ...(item.args === undefined ? {} : { tool_calls: [call(item.id, item.args)] }),
              }),
            ),
          ),
          frame(choice(0, {}, 'tool_calls')),
          DONE,
        ]);
        const alternatives = made.map((item) => item.index ?? 0);
        if (new Set(alternatives).size < alternatives.length) {
          const all = made.reduce((sum, item) => sum + written(item), 0);
          expect(error).toMatchObject({ kind: 'server' });
          expect(events).toEqual(all > 0 ? [{ type: 'withheld', characters: all }] : []);
          return;
        }
        const answer = made.find((item) => (item.index ?? 0) === 0);
        const others = made
          .filter((item) => item !== answer)
          .reduce((sum, item) => sum + written(item), 0);
        const expected: ChatEvent[] = [];
        if (answer !== undefined && answer.content !== '') {
          expected.push({ type: 'text', delta: answer.content });
        }
        if (answer?.args !== undefined) {
          expected.push({
            type: 'tool-call',
            call: { id: answer.id, name: 'open_app', arguments: answer.args },
          });
        }
        if (others > 0) expected.push({ type: 'withheld', characters: others });
        expected.push({ type: 'done', reason: 'tool-calls' });
        expect(error).toBeNull();
        expect(events).toEqual(expected);
      },
    );
  });
});

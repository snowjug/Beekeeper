import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import type { ChatEvent, ChatRequest } from '@main/ai/chat';
import { AiError } from '@main/ai/errors';
import { streamWithFallback, type RunEvent } from '@main/ai/fallback';
import {
  createWireProvider,
  toWireBody,
  toWireMessages,
  type WireProviderConfig,
} from '@main/ai/openaiWire';
import { lazyBody } from './support';

const INFO: ProviderInfo = {
  id: 'ollama',
  label: 'Ollama llama3.2',
  kind: 'openai-compatible',
  model: 'llama3.2',
  local: true,
  tier: 'fast',
  capabilities: ['tools'],
  price: null,
};

const URL_ = 'http://localhost:11434/v1/chat/completions';
const SECRET = 'sk-very-secret-key-123';
const encoder = new TextEncoder();

const REQUEST: ChatRequest = { messages: [{ role: 'user', content: 'Hello there' }] };

/** One server-sent event. */
const event = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`;
const DONE = 'data: [DONE]\n\n';
const delta = (content: string, extra: Record<string, unknown> = {}) =>
  event({ choices: [{ index: 0, delta: { content }, finish_reason: null, ...extra }] });
const finish = (reason: string) =>
  event({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });
const usageChunk = (prompt: number, completion: number) =>
  event({ choices: [], usage: { prompt_tokens: prompt, completion_tokens: completion } });
const toolDelta = (index: number | undefined, fields: Record<string, unknown>) =>
  event({
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [{ ...(index === undefined ? {} : { index }), type: 'function', ...fields }],
        },
        finish_reason: null,
      },
    ],
  });

function bodyOf(chunks: readonly string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function sseResponse(chunks: readonly string[], init: ResponseInit = { status: 200 }): Response {
  return new Response(bodyOf(chunks), init);
}

interface Harness {
  provider: ReturnType<typeof createWireProvider>;
  fetchMock: ReturnType<typeof vi.fn>;
  logger: {
    debug: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };
  headers: ReturnType<typeof vi.fn>;
}

function setup(
  respond: (url: string, init: RequestInit) => Response | Promise<Response>,
  overrides: Partial<WireProviderConfig> = {},
): Harness {
  const fetchMock = vi.fn((url: string, init: RequestInit) => Promise.resolve(respond(url, init)));
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const headers = vi.fn(() => ({ Authorization: `Bearer ${SECRET}` }));
  const provider = createWireProvider({
    info: INFO,
    url: URL_,
    headers,
    body: { extra: { model: 'llama3.2' } },
    fetch: fetchMock as unknown as typeof fetch,
    logger,
    ...overrides,
  });
  return { provider, fetchMock, logger, headers };
}

async function collect(
  harness: Harness,
  request: ChatRequest = REQUEST,
  signal: AbortSignal = new AbortController().signal,
): Promise<{ events: ChatEvent[]; error: AiError | null }> {
  const events: ChatEvent[] = [];
  try {
    for await (const item of harness.provider.stream(request, signal)) events.push(item);
    return { events, error: null };
  } catch (error) {
    if (!(error instanceof AiError)) throw error;
    return { events, error };
  }
}

function requestBody(harness: Harness): Record<string, unknown> {
  const init = harness.fetchMock.mock.calls[0]?.[1] as RequestInit;
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('what is sent', () => {
  it('maps every kind of message to the wire format', () => {
    expect(
      toWireMessages([
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hi' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'What is this?' },
            { type: 'image', mimeType: 'image/png', data: 'AAAA' },
          ],
        },
        {
          role: 'assistant',
          content: 'Opening it.',
          toolCalls: [{ id: 'call_1', name: 'open_app', arguments: '{"name":"notepad"}' }],
        },
        { role: 'tool', toolCallId: 'call_1', content: 'opened' },
        { role: 'assistant', content: 'Done.' },
      ]),
    ).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is this?' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
        ],
      },
      {
        role: 'assistant',
        content: 'Opening it.',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'open_app', arguments: '{"name":"notepad"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'opened' },
      { role: 'assistant', content: 'Done.' },
    ]);
  });

  it('sends no text at all, rather than an empty one, with the tool calls of a silent turn', () => {
    const [message] = toWireMessages([
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c', name: 'x', arguments: '{}' }],
      },
    ]);
    expect(message).toMatchObject({ role: 'assistant', content: null });
  });

  it('asks for a stream with token counts, and carries the model of the endpoint', () => {
    expect(toWireBody(REQUEST, { extra: { model: 'llama3.2' } })).toEqual({
      model: 'llama3.2',
      messages: [{ role: 'user', content: 'Hello there' }],
      stream: true,
      stream_options: { include_usage: true },
    });
  });

  it('leaves the token counts out for a server that refuses the option', () => {
    expect(toWireBody(REQUEST, { includeUsage: false })).not.toHaveProperty('stream_options');
  });

  it('describes the tools and lets the model choose unless told otherwise', () => {
    const tools = [
      {
        name: 'open_app',
        description: 'Opens an app',
        parameters: { type: 'object', properties: {} },
      },
    ];
    const auto = toWireBody({ ...REQUEST, tools });
    expect(auto['tools']).toEqual([
      {
        type: 'function',
        function: {
          name: 'open_app',
          description: 'Opens an app',
          parameters: { type: 'object', properties: {} },
        },
      },
    ]);
    expect(auto['tool_choice']).toBe('auto');
    expect(toWireBody({ ...REQUEST, tools, toolChoice: 'required' })['tool_choice']).toBe(
      'required',
    );
    expect(toWireBody({ ...REQUEST, tools: [] })).not.toHaveProperty('tool_choice');
    expect(toWireBody(REQUEST)).not.toHaveProperty('tools');
  });

  it('passes the temperature and the length limit under the name the server knows', () => {
    const request = { ...REQUEST, temperature: 0.2, maxOutputTokens: 300 };
    expect(toWireBody(request)).toMatchObject({ temperature: 0.2, max_tokens: 300 });
    expect(toWireBody(request, { maxTokensField: 'max_completion_tokens' })).toMatchObject({
      max_completion_tokens: 300,
    });
    expect(toWireBody(request, { maxTokensField: 'max_completion_tokens' })).not.toHaveProperty(
      'max_tokens',
    );
    expect(toWireBody(REQUEST)).not.toHaveProperty('temperature');
  });

  it('never lets the fields of the configuration replace the request itself', () => {
    const body = toWireBody(REQUEST, {
      extra: { model: 'm', messages: 'hijacked', stream: false },
    });
    expect(body['messages']).toEqual([{ role: 'user', content: 'Hello there' }]);
    expect(body['stream']).toBe(true);
    expect(body['model']).toBe('m');
  });

  it('posts to the address with the credentials of that moment, and sends the body once', async () => {
    const harness = setup(() => sseResponse([delta('Hi'), finish('stop'), DONE]));
    await collect(harness);
    expect(harness.fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = harness.fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(URL_);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${SECRET}`,
    });
    expect(requestBody(harness)).toMatchObject({ model: 'llama3.2', stream: true });
    await collect(harness);
    expect(harness.headers).toHaveBeenCalledTimes(2);
  });
});

describe('what comes back', () => {
  it('streams the text, then the usage, then why it stopped', async () => {
    const harness = setup(() =>
      sseResponse([
        event({
          choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
        }),
        delta('Hel'),
        delta('lo'),
        finish('stop'),
        usageChunk(12, 2),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(error).toBeNull();
    expect(events).toEqual([
      { type: 'text', delta: 'Hel' },
      { type: 'text', delta: 'lo' },
      { type: 'usage', inputTokens: 12, outputTokens: 2 },
      { type: 'done', reason: 'stop' },
    ]);
  });

  it.each([
    ['stop', 'stop'],
    ['length', 'length'],
    ['tool_calls', 'tool-calls'],
    ['function_call', 'tool-calls'],
    ['something_new', 'stop'],
  ] as const)('reads the finish reason %s as %s', async (wire, expected) => {
    const harness = setup(() => sseResponse([delta('x'), finish(wire), DONE]));
    const { events } = await collect(harness);
    expect(events.at(-1)).toEqual({ type: 'done', reason: expected });
  });

  it('is a refusal, and not a finished answer, when the server says the content was filtered', async () => {
    const harness = setup(() => sseResponse([delta('x'), finish('content_filter'), DONE]));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(events.some((item) => item.type === 'done')).toBe(false);
  });

  it('does not say it is done when the server never said why it stopped', async () => {
    const harness = setup(() => sseResponse([delta('Par'), delta('tial')]));
    const { events, error } = await collect(harness);
    expect(error).toBeNull();
    expect(events.map((item) => item.type)).toEqual(['text', 'text']);
  });

  it('reads an answer that arrives in pieces cut anywhere, even in the middle of a line', async () => {
    const whole = `${delta('Hello')}${finish('stop')}${DONE}`;
    const pieces = whole.match(/[\s\S]{1,7}/g) ?? [];
    const harness = setup(() => sseResponse(pieces));
    const { events } = await collect(harness);
    expect(events).toEqual([
      { type: 'text', delta: 'Hello' },
      { type: 'done', reason: 'stop' },
    ]);
  });

  it('reads lines that end the Windows way, and skips comments and what is not JSON', async () => {
    const harness = setup(() =>
      sseResponse([
        ': keep-alive\r\n\r\n',
        'data: not json at all\r\n\r\n',
        `data: ${JSON.stringify({ unexpected: true })}\r\n\r\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: null }] })}\r\n\r\n`,
        finish('stop').replace(/\n/g, '\r\n'),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(error).toBeNull();
    expect(events).toEqual([
      { type: 'text', delta: 'ok' },
      { type: 'done', reason: 'stop' },
    ]);
  });

  it('ignores the reasoning a thinking model streams next to its answer', async () => {
    const harness = setup(() =>
      sseResponse([
        event({
          choices: [{ delta: { reasoning_content: 'Let me think...' }, finish_reason: null }],
        }),
        delta('42'),
        finish('stop'),
        DONE,
      ]),
    );
    const { events } = await collect(harness);
    expect(events.map((item) => (item.type === 'text' ? item.delta : item.type))).toEqual([
      '42',
      'done',
    ]);
  });

  it('does not report usage that carries no numbers', async () => {
    const harness = setup(() =>
      sseResponse([
        delta('x'),
        finish('stop'),
        event({ choices: [], usage: {} }),
        event({ choices: [], usage: null }),
        DONE,
      ]),
    );
    const { events } = await collect(harness);
    expect(events.some((item) => item.type === 'usage')).toBe(false);
  });

  it('reads whichever of the two counts the server gives, and leaves the other for the meter to estimate', async () => {
    const harness = setup(() =>
      sseResponse([
        delta('x'),
        finish('stop'),
        event({ choices: [], usage: { prompt_tokens: 7 } }),
        DONE,
      ]),
    );
    const { events } = await collect(harness);
    expect(events).toContainEqual({ type: 'usage', inputTokens: 7 });
    expect(events.some((item) => item.type === 'usage' && 'outputTokens' in item)).toBe(false);
  });
});

describe('what the model wrote and was not handed over', () => {
  const half = toolDelta(0, {
    id: 'c',
    function: { name: 'compose_email', arguments: '{"to":"pri' },
  });
  const written = 'compose_email'.length + '{"to":"pri'.length;

  it('is said in characters when an answer that was only a call hit the length limit', async () => {
    const harness = setup(() => sseResponse([half, finish('length'), DONE]));
    const { events } = await collect(harness);
    expect(events).toEqual([
      { type: 'withheld', characters: written },
      { type: 'done', reason: 'length' },
    ]);
  });

  it('is said before the refusal when a content filter declined an answer that was only a call', async () => {
    const harness = setup(() => sseResponse([half, finish('content_filter'), DONE]));
    const { events, error } = await collect(harness);
    expect(events).toEqual([{ type: 'withheld', characters: written }]);
    expect(error).toMatchObject({ kind: 'content-filter' });
  });

  it('is said, as nothing, when a content filter declined an answer with nothing in it', async () => {
    const harness = setup(() => sseResponse([finish('content_filter'), DONE]));
    const { events, error } = await collect(harness);
    expect(events).toEqual([{ type: 'withheld', characters: 0 }]);
    expect(error).toMatchObject({ kind: 'content-filter' });
  });

  it('is said when the connection broke in the middle of a call', async () => {
    let step = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        step += 1;
        if (step === 1) {
          controller.enqueue(
            encoder.encode(
              toolDelta(0, { id: 'c', function: { name: 'open_app', arguments: '{"na' } }),
            ),
          );
        } else controller.error(new TypeError('terminated'));
      },
    });
    const harness = setup(() => new Response(body, { status: 200 }));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'network' });
    expect(events).toEqual([{ type: 'withheld', characters: 'open_app'.length + '{"na'.length }]);
  });

  it('is not said for a call that was handed over', async () => {
    const harness = setup(() =>
      sseResponse([
        toolDelta(0, { id: 'c', function: { name: 'open_app', arguments: '{}' } }),
        finish('tool_calls'),
        DONE,
      ]),
    );
    const { events } = await collect(harness);
    expect(events.some((item) => item.type === 'withheld')).toBe(false);
  });
});

describe('what the server says it used, next to a refusal', () => {
  it('is handed over before the refusal when the same frame brings both', async () => {
    const harness = setup(() =>
      sseResponse([
        event({
          choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }],
          usage: { prompt_tokens: 100, completion_tokens: 200 },
        }),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(events).toContainEqual({ type: 'usage', inputTokens: 100, outputTokens: 200 });
    expect(error).toMatchObject({ kind: 'content-filter' });
  });

  it('is read after the refusal when it comes in a frame of its own', async () => {
    const harness = setup(() =>
      sseResponse([finish('content_filter'), usageChunk(100, 200), DONE]),
    );
    const { events, error } = await collect(harness);
    expect(events).toContainEqual({ type: 'usage', inputTokens: 100, outputTokens: 200 });
    expect(error).toMatchObject({ kind: 'content-filter' });
  });

  it('is all that is read after the refusal: nothing else the server goes on to say is handed over', async () => {
    const harness = setup(() =>
      sseResponse([
        finish('content_filter'),
        delta('more words'),
        toolDelta(0, { id: 'c', function: { name: 'open_app', arguments: '{}' } }),
        finish('tool_calls'),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(events.map((item) => item.type)).toEqual(['withheld']);
    expect(error).toMatchObject({ kind: 'content-filter' });
  });
});

describe('what an answer goes on to write after it was declined, and what a refusal is written in', () => {
  const words = 'x'.repeat(400);
  const refusalOf = (text: string) =>
    event({ choices: [{ index: 0, delta: { refusal: text }, finish_reason: null }] });
  const handedOver = (events: readonly ChatEvent[]): ChatEvent[] =>
    events.filter(
      (item) => item.type === 'text' || item.type === 'tool-call' || item.type === 'done',
    );

  it('counts the words of a refusal that comes in pieces, and hands over none of them', async () => {
    const harness = setup(() =>
      sseResponse([refusalOf('No'), refusalOf(words), finish('content_filter'), DONE]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(events).toEqual([{ type: 'withheld', characters: 'No'.length + words.length }]);
  });

  it('counts the words of a refusal that comes beside the words of the answer', async () => {
    const frame = event({ choices: [{ index: 0, delta: { content: words, refusal: 'No' } }] });
    const harness = setup(() => sseResponse([frame, finish('content_filter'), DONE]));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(events).toEqual([{ type: 'withheld', characters: words.length + 'No'.length }]);
  });

  it('counts the words that come in a frame after the refusal, and hands over none of them', async () => {
    const harness = setup(() =>
      sseResponse([refusalOf('No'), delta(words), finish('content_filter'), DONE]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(events).toEqual([{ type: 'withheld', characters: 'No'.length + words.length }]);
  });

  it('counts a call that comes after the refusal, in pieces, and hands over none of it', async () => {
    const harness = setup(() =>
      sseResponse([
        refusalOf('No'),
        toolDelta(0, { id: 'c', function: { name: 'open_app', arguments: '{"text":"' } }),
        toolDelta(0, { function: { arguments: words } }),
        finish('tool_calls'),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(handedOver(events)).toEqual([]);
    expect(events).toEqual([
      {
        type: 'withheld',
        characters: 'No'.length + 'open_app'.length + '{"text":"'.length + words.length,
      },
    ]);
  });

  it('goes on counting only as far as an answer may go, and is still the refusal', async () => {
    // Under the length that a line may have, and more than an answer may hold in all.
    const big = 'x'.repeat(900_000);
    const harness = setup(() =>
      sseResponse([refusalOf('No'), delta(big), delta(big), delta(big), delta('never counted')]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    // Up to the frame that went over the bound, and not a word after it.
    expect(events).toEqual([{ type: 'withheld', characters: 'No'.length + 3 * big.length }]);
  });

  it('still says what the server used, wherever it says so after the refusal', async () => {
    const harness = setup(() =>
      sseResponse([refusalOf('No'), delta(words), usageChunk(100, 3), DONE]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(events).toEqual([
      { type: 'usage', inputTokens: 100, outputTokens: 3 },
      { type: 'withheld', characters: 'No'.length + words.length },
    ]);
  });

  it('is no refusal, and no unreadable choice, when the refusal field holds something that is no words', async () => {
    const frame = event({ choices: [{ index: 0, delta: { content: 'Hello', refusal: 5 } }] });
    const harness = setup(() => sseResponse([frame, finish('stop'), DONE]));
    const { events, error } = await collect(harness);
    expect(error).toBeNull();
    expect(events).toContainEqual({ type: 'text', delta: 'Hello' });
  });

  // What a frame wrote is counted by what can be read in it, field by field: the words of a refusal are billed whether or not
  // the rest of the frame is well made, and a server that wants them left out of the count has only to break a field beside them.
  describe('with a field of the same choice that is broken beside the words', () => {
    const choice = (fields: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      event({ choices: [{ index: 0, delta: fields, finish_reason: null, ...extra }] });
    const SPOILT: ReadonlyArray<
      readonly [string, Record<string, unknown>, Record<string, unknown>]
    > = [
      ['calls that are no list', { tool_calls: {} }, {}],
      ['calls that are text', { tool_calls: 'invalid' }, {}],
      ['a call that is not an object', { tool_calls: [7] }, {}],
      ['a call whose index is not a number', { tool_calls: [{ index: 'a' }] }, {}],
      [
        'arguments that are not text',
        { tool_calls: [{ index: 0, function: { arguments: {} } }] },
        {},
      ],
      ['a finish reason that is not text', {}, { finish_reason: 5 }],
    ];
    const written = 'No'.length + words.length;

    it.each(SPOILT)(
      'counts the words that come after the refusal, with %s',
      async (_what, fields, extra) => {
        const harness = setup(() =>
          sseResponse([
            refusalOf('No'),
            choice({ content: words, ...fields }, extra),
            finish('content_filter'),
            DONE,
          ]),
        );
        const { events, error } = await collect(harness);
        expect(error).toMatchObject({ kind: 'content-filter' });
        expect(events).toEqual([{ type: 'withheld', characters: written }]);
      },
    );

    it.each(SPOILT)(
      'counts the words that come in the frame of the refusal, with %s',
      async (_what, fields, extra) => {
        const harness = setup(() =>
          sseResponse([
            choice({ refusal: 'No', content: words, ...fields }, extra),
            finish('content_filter'),
            DONE,
          ]),
        );
        const { events, error } = await collect(harness);
        expect(error).toMatchObject({ kind: 'content-filter' });
        expect(events).toEqual([{ type: 'withheld', characters: written }]);
      },
    );

    it.each(SPOILT)(
      'counts the pieces of a refusal that come after it, with %s',
      async (_what, fields, extra) => {
        const harness = setup(() =>
          sseResponse([
            refusalOf('No'),
            choice({ refusal: words, ...fields }, extra),
            finish('content_filter'),
            DONE,
          ]),
        );
        const { events, error } = await collect(harness);
        expect(error).toMatchObject({ kind: 'content-filter' });
        expect(events).toEqual([{ type: 'withheld', characters: written }]);
      },
    );

    it('counts a call that can be read beside a field that cannot, and hands over none of it', async () => {
      const piece = { index: 0, id: 'c', function: { name: 'open_app', arguments: words } };
      const harness = setup(() =>
        sseResponse([
          refusalOf('No'),
          choice({ content: 5, tool_calls: [piece] }),
          finish('tool_calls'),
          DONE,
        ]),
      );
      const { events, error } = await collect(harness);
      expect(error).toMatchObject({ kind: 'content-filter' });
      expect(handedOver(events)).toEqual([]);
      expect(events).toEqual([
        { type: 'withheld', characters: 'No'.length + 'open_app'.length + words.length },
      ]);
    });

    it('counts the words of every choice of the frame, whichever of them cannot be read otherwise', async () => {
      const frame = event({
        choices: [
          { index: 0, delta: { content: 'abc' } },
          { index: 1, delta: { content: words, tool_calls: 'invalid' } },
          7,
        ],
      });
      const harness = setup(() =>
        sseResponse([refusalOf('No'), frame, finish('content_filter'), DONE]),
      );
      const { events, error } = await collect(harness);
      expect(error).toMatchObject({ kind: 'content-filter' });
      expect(events).toEqual([
        { type: 'withheld', characters: 'No'.length + 'abc'.length + words.length },
      ]);
    });

    it('goes on counting only as far as an answer may go, and is still the refusal', async () => {
      const big = 'x'.repeat(900_000);
      const spoilt = (text: string) => choice({ content: text, tool_calls: {} });
      const harness = setup(() =>
        sseResponse([
          refusalOf('No'),
          spoilt(big),
          spoilt(big),
          spoilt(big),
          spoilt('never counted'),
        ]),
      );
      const { events, error } = await collect(harness);
      expect(error).toMatchObject({ kind: 'content-filter' });
      expect(events).toEqual([{ type: 'withheld', characters: 'No'.length + 3 * big.length }]);
    });
  });
});

describe('a frame that cannot be read as a whole', () => {
  const words = 'x'.repeat(400);

  it('is a failure of the server, and what can be read in it was written all the same: it is counted and handed over to no one', async () => {
    const frame = event({ choices: [{ index: 0, delta: { content: words, tool_calls: {} } }] });
    const harness = setup(() => sseResponse([delta('Par'), frame, finish('stop'), DONE]));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(events).toEqual([
      { type: 'text', delta: 'Par' },
      { type: 'withheld', characters: words.length },
    ]);
  });

  it('counts the choices of that frame that can be read as well: the frame is lost with them', async () => {
    const frame = event({
      choices: [
        { index: 0, delta: { content: 'abc' } },
        { index: 1, delta: { content: words, tool_calls: 'invalid' } },
      ],
    });
    const harness = setup(() => sseResponse([frame, finish('stop'), DONE]));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(events).toEqual([{ type: 'withheld', characters: 'abc'.length + words.length }]);
  });
});

describe('what the server wrote in the frame that tells of its failure', () => {
  const words = 'Written output that was billed';
  const failed = { code: 'server_error', type: 'server_error', message: 'generation failed' };
  const piece = {
    index: 0,
    id: 'c',
    function: { name: 'open_app', arguments: '{"app":"notepad"}' },
  };
  const handedOver = (events: readonly ChatEvent[]): ChatEvent[] =>
    events.filter(
      (item) => item.type === 'text' || item.type === 'tool-call' || item.type === 'done',
    );

  it('is counted by what it wrote, and handed over to no one, when the error is none of a filter: the request may be billed', async () => {
    const frame = event({ choices: [{ index: 0, delta: { content: words } }], error: failed });
    const harness = setup(() => sseResponse([frame, DONE]));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server', billable: true });
    expect(handedOver(events)).toEqual([]);
    expect(events).toEqual([{ type: 'withheld', characters: words.length }]);
  });

  it('counts a call that the frame started, and hands over none of it', async () => {
    const frame = event({ choices: [{ index: 0, delta: { tool_calls: [piece] } }], error: failed });
    const harness = setup(() => sseResponse([frame, finish('tool_calls'), DONE]));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server', billable: true });
    expect(handedOver(events)).toEqual([]);
    expect(events).toEqual([
      { type: 'withheld', characters: 'open_app'.length + '{"app":"notepad"}'.length },
    ]);
  });

  it('counts every choice of the frame, and the words of one that is broken beside them', async () => {
    const frame = event({
      choices: [
        { index: 0, delta: { content: 'abc' } },
        { index: 1, delta: { content: words, tool_calls: 'invalid' } },
        7,
      ],
      error: failed,
    });
    const harness = setup(() => sseResponse([frame, DONE]));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(events).toEqual([{ type: 'withheld', characters: 'abc'.length + words.length }]);
  });

  it('says what the frame says it used before it says what it wrote', async () => {
    const frame = event({
      choices: [{ index: 0, delta: { content: words } }],
      error: failed,
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    });
    const harness = setup(() => sseResponse([frame, DONE]));
    const { events } = await collect(harness);
    expect(events).toEqual([
      { type: 'usage', inputTokens: 100, outputTokens: 20 },
      { type: 'withheld', characters: words.length },
    ]);
  });

  it('counts only what the frame wrote, and not the words that were handed over before it', async () => {
    const frame = event({ choices: [{ index: 0, delta: { content: words } }], error: failed });
    const harness = setup(() => sseResponse([delta('Par'), frame, DONE]));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(events).toEqual([
      { type: 'text', delta: 'Par' },
      { type: 'withheld', characters: words.length },
    ]);
  });
});

describe('a refusal, and what goes wrong after it', () => {
  const blocked = { error: { code: 'content_filter', message: 'blocked' } };

  it('is a request that was answered when a filter says so as an error and nothing else: it is said as nothing, before the refusal', async () => {
    const harness = setup(() => sseResponse([event(blocked), DONE]));
    const { events, error } = await collect(harness);
    expect(events).toEqual([{ type: 'withheld', characters: 0 }]);
    expect(error).toMatchObject({ kind: 'content-filter' });
  });

  it('hands over what the same frame says it used, in front of the refusal that is an error', async () => {
    const harness = setup(() =>
      sseResponse([
        event({ ...blocked, usage: { prompt_tokens: 100, completion_tokens: 0 } }),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(events).toEqual([
      { type: 'usage', inputTokens: 100, outputTokens: 0 },
      { type: 'withheld', characters: 0 },
    ]);
    expect(error).toMatchObject({ kind: 'content-filter' });
  });

  it('reads what a frame after a refusal that is an error says it used, and hands over nothing else', async () => {
    const harness = setup(() =>
      sseResponse([event(blocked), usageChunk(100, 200), delta('more words'), DONE]),
    );
    const { events, error } = await collect(harness);
    // The words that came after the refusal are not handed over; they were written all the same, and are counted.
    expect(events).toEqual([
      { type: 'usage', inputTokens: 100, outputTokens: 200 },
      { type: 'withheld', characters: 'more words'.length },
    ]);
    expect(error).toMatchObject({ kind: 'content-filter' });
  });

  it('is a failure of the server when the error is any other, though what the same frame says it used is still read', async () => {
    const harness = setup(() =>
      sseResponse([
        event({
          error: { message: 'secret internal detail', code: 500 },
          usage: { prompt_tokens: 100, completion_tokens: 0 },
        }),
      ]),
    );
    const { events, error } = await collect(harness);
    expect(events).toEqual([{ type: 'usage', inputTokens: 100, outputTokens: 0 }]);
    expect(error).toMatchObject({ kind: 'server' });
  });

  it.each([[null], ['unavailable'], [-1], [true], [{}], [[]], [1.5]])(
    'is still a refusal when what the frame says it used is not a count to go by: %j',
    async (unusable) => {
      const frames = [
        { ...blocked, usage: { prompt_tokens: unusable, completion_tokens: 0 } },
        {
          choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }],
          usage: { prompt_tokens: unusable, completion_tokens: 0 },
        },
      ];
      for (const frame of frames) {
        const harness = setup(() => sseResponse([event(frame), DONE]));
        const { events, error } = await collect(harness);
        expect(error).toMatchObject({ kind: 'content-filter' });
        // The count that cannot be used is left out, and the one that can is kept.
        expect(events).toContainEqual({ type: 'usage', outputTokens: 0 });
        expect(events.some((item) => item.type === 'usage' && 'inputTokens' in item)).toBe(false);
      }
    },
  );

  it('is still a refusal when what the frame says it used is no object at all', async () => {
    for (const usage of ['unavailable', 12, [1, 2]]) {
      const harness = setup(() => sseResponse([event({ ...blocked, usage }), DONE]));
      const { error } = await collect(harness);
      expect(error).toMatchObject({ kind: 'content-filter' });
    }
  });

  it('is a failure of the server when the error is not told as an object, and not a frame that is passed over', async () => {
    for (const failure of ['boom', 500, [], { code: null }, { code: { nested: 1 } }]) {
      const harness = setup(() => sseResponse([event({ error: failure }), delta('ignored'), DONE]));
      const { events, error } = await collect(harness);
      expect(error, JSON.stringify(failure)).toMatchObject({ kind: 'server' });
      expect(events.some((item) => item.type === 'text')).toBe(false);
    }
  });

  it('is no failure when the frame says that there is no error', async () => {
    const frame = { error: null, choices: [{ index: 0, delta: { content: 'hello' } }] };
    const harness = setup(() => sseResponse([event(frame), finish('stop'), DONE]));
    const { events, error } = await collect(harness);
    expect(error).toBeNull();
    expect(events).toContainEqual({ type: 'text', delta: 'hello' });
  });

  it('stays a refusal when the server sends an error after it', async () => {
    const harness = setup(() =>
      sseResponse([finish('content_filter'), event({ error: { message: 'boom', code: 500 } })]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(events).toEqual([{ type: 'withheld', characters: 0 }]);
  });

  it('stays a refusal when the connection breaks after it, so that nobody else is asked', async () => {
    let step = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        step += 1;
        if (step === 1) controller.enqueue(encoder.encode(finish('content_filter')));
        else controller.error(new TypeError('terminated'));
      },
    });
    const harness = setup(() => new Response(body, { status: 200 }));
    const { error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
  });

  it('stays a refusal when the server then goes silent and the wait for what it used runs out', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const feed = manual(() => signal);
    const harness = setup(
      (_url, init) => {
        signal = init.signal as AbortSignal;
        feed.watch();
        return feed.response;
      },
      { idleTimeoutMs: 10_000 },
    );
    const result = collect(harness);
    await vi.advanceTimersByTimeAsync(0);
    feed.push(finish('content_filter'));
    await vi.advanceTimersByTimeAsync(10_000);
    const { error } = await result;
    expect(error).toMatchObject({ kind: 'content-filter' });
  });

  it('is still a cancel when the user cancels after it', async () => {
    const controller = new AbortController();
    let signal: AbortSignal | undefined;
    const feed = manual(() => signal);
    const harness = setup((_url, init) => {
      signal = init.signal as AbortSignal;
      feed.watch();
      return feed.response;
    });
    const result = collect(harness, REQUEST, controller.signal);
    feed.push(finish('content_filter'));
    await Promise.resolve();
    controller.abort();
    const { error } = await result;
    expect(error).toMatchObject({ kind: 'aborted' });
  });

  it('is not an error of the stream before it: a failure with no refusal is still a failure', async () => {
    const harness = setup(() =>
      sseResponse([delta('Par'), event({ error: { message: 'boom', code: 500 } })]),
    );
    expect((await collect(harness)).error).toMatchObject({ kind: 'server' });
  });
});

describe('a frame that says that the answer was declined', () => {
  const words = 'words that were declined';
  const wordsDeclined = event({
    choices: [{ index: 0, delta: { content: words }, finish_reason: 'content_filter' }],
  });
  const texts = (events: readonly ChatEvent[]): ChatEvent[] =>
    events.filter((item) => item.type === 'text');

  it('hands over none of its words, though the reason that they were declined is in the same choice', async () => {
    const harness = setup(() => sseResponse([wordsDeclined, DONE]));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(texts(events)).toEqual([]);
    // They were written, and billed, all the same.
    expect(events).toEqual([{ type: 'withheld', characters: words.length }]);
  });

  it('hands over none of its words when the reason is in another choice of the frame', async () => {
    const frame = event({
      choices: [
        { index: 0, delta: { content: 'first' } },
        { index: 1, delta: {}, finish_reason: 'content_filter' },
      ],
    });
    const harness = setup(() => sseResponse([frame, DONE]));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(texts(events)).toEqual([]);
    expect(events).toEqual([{ type: 'withheld', characters: 'first'.length }]);
  });

  it('hands over no call that it started, and still counts what the same frame says it used', async () => {
    const call = { index: 0, id: 'c', function: { name: 'open_app', arguments: '{}' } };
    const frame = event({
      choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: 'content_filter' }],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    });
    const harness = setup(() => sseResponse([frame, DONE]));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(events).toEqual([
      { type: 'usage', inputTokens: 100, outputTokens: 20 },
      { type: 'withheld', characters: 'open_app'.length + '{}'.length },
    ]);
  });

  describe('with an error of the server that is none of a filter', () => {
    const boom = { message: 'boom', code: 500 };
    const frame = event({
      error: boom,
      choices: [{ index: 0, delta: { content: words }, finish_reason: 'content_filter' }],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    });

    it('is the refusal, and no failure of the server: nothing is handed over, and what it used is counted', async () => {
      const harness = setup(() => sseResponse([frame, DONE]));
      const { events, error } = await collect(harness);
      expect(error).toMatchObject({ kind: 'content-filter' });
      expect(texts(events)).toEqual([]);
      expect(events).toEqual([
        { type: 'usage', inputTokens: 100, outputTokens: 20 },
        { type: 'withheld', characters: words.length },
      ]);
    });

    it('is not asked again of another provider: what was refused stays refused', async () => {
      const refusing = setup(() => sseResponse([frame, DONE]));
      const other = setup(() => sseResponse([delta('Another answer'), finish('stop'), DONE]), {
        info: { ...INFO, id: 'other', label: 'Other', model: 'other-model' },
      });
      const events: RunEvent[] = [];
      let failure: unknown;
      try {
        const run = streamWithFallback(
          [refusing.provider.info, other.provider.info],
          REQUEST,
          new AbortController().signal,
          { open: (info) => (info.id === INFO.id ? refusing.provider : other.provider) },
        );
        for await (const item of run) events.push(item);
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({ kind: 'content-filter' });
      expect(other.fetchMock).not.toHaveBeenCalled();
      expect(events.some((item) => item.type === 'text' || item.type === 'fallback')).toBe(false);
    });
  });

  it.each([
    ['in a choice that says nothing else', { delta: { refusal: 'I cannot help with that.' } }],
    ['beside words', { delta: { content: 'Sure', refusal: 'No.' } }],
    ['in a choice that cannot be read otherwise', { delta: { content: 5, refusal: 'No.' } }],
  ])('is a refusal when the model declined in the answer itself: %s', async (_what, choice) => {
    const frame = event({ choices: [{ index: 0, ...choice }] });
    const harness = setup(() => sseResponse([frame, finish('stop'), DONE]));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(events.some((item) => item.type === 'text' || item.type === 'done')).toBe(false);
  });

  it.each([[null], ['']])(
    'is no refusal when the refusal of the choice is nothing (%j): an ordinary answer says so in every piece',
    async (nothing) => {
      const frame = event({
        choices: [{ index: 0, delta: { content: 'Hello', refusal: nothing } }],
      });
      const harness = setup(() => sseResponse([frame, finish('stop'), DONE]));
      const { events, error } = await collect(harness);
      expect(error).toBeNull();
      expect(events).toContainEqual({ type: 'text', delta: 'Hello' });
      expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' });
    },
  );
});

describe('a frame with something wrong in it', () => {
  const call = toolDelta(0, { id: 'c', function: { name: 'open_app', arguments: '{}' } });
  const half = toolDelta(0, {
    id: 'c',
    function: { name: 'compose_email', arguments: '{"to":"pri' },
  });
  const handedOver = (events: readonly ChatEvent[]): boolean =>
    events.some((item) => item.type === 'tool-call');

  // What a server says it refused is the answer, and nothing else in the same frame can take it back: not a list of
  // choices that is no list, not a delta that is not one, not a field of any other kind.
  it.each([
    ['choices that are null', null],
    ['choices that are no list', 'none'],
    ['choices that are an object', {}],
    ['a choice that is not an object', [null]],
    ['a delta that is not an object', [{ delta: 'text' }]],
    ['content that is not text', [{ delta: { content: 5 } }]],
  ])(
    'is still a refusal when a filter says so as an error and the frame has %s',
    async (_what, choices) => {
      const blocked = { code: 'content_filter', message: 'blocked' };
      const harness = setup(() =>
        sseResponse([call, event({ error: blocked, choices }), finish('tool_calls'), DONE]),
      );
      const { events, error } = await collect(harness);
      expect(error).toMatchObject({ kind: 'content-filter' });
      expect(handedOver(events)).toBe(false);
    },
  );

  it.each([
    ['a delta that is null', { delta: null, finish_reason: 'content_filter' }],
    ['a delta that is not an object', { delta: 'oops', finish_reason: 'content_filter' }],
    ['calls that are no list', { delta: { tool_calls: 'x' }, finish_reason: 'content_filter' }],
  ])(
    'is still a refusal when the finish reason says so and the choice has %s',
    async (_what, choice) => {
      const harness = setup(() =>
        sseResponse([call, event({ choices: [choice] }), finish('tool_calls'), DONE]),
      );
      const { events, error } = await collect(harness);
      expect(error).toMatchObject({ kind: 'content-filter' });
      expect(handedOver(events)).toBe(false);
    },
  );

  it('stays a refusal when another choice of the same frame cannot be read', async () => {
    const harness = setup(() =>
      sseResponse([
        call,
        event({ choices: [{ delta: {}, finish_reason: 'content_filter' }, 5] }),
        finish('tool_calls'),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(handedOver(events)).toBe(false);
  });

  it('is still a failure of the server when the error is any other and the frame has choices that are null', async () => {
    const harness = setup(() =>
      sseResponse([
        delta('Par'),
        event({ error: { message: 'boom', code: 500 }, choices: null }),
        finish('stop'),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(events.some((item) => item.type === 'done')).toBe(false);
  });

  it('reads what the frame says it used, whatever its choices are', async () => {
    const harness = setup(() =>
      sseResponse([
        event({ choices: null, usage: { prompt_tokens: 12, completion_tokens: 3 } }),
        delta('x'),
        finish('stop'),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(error).toBeNull();
    expect(events).toContainEqual({ type: 'usage', inputTokens: 12, outputTokens: 3 });
  });

  it('is an answer that was cut off, and not a connection that dropped, when the last delta is null', async () => {
    const harness = setup(() =>
      sseResponse([
        half,
        event({ choices: [{ index: 0, delta: null, finish_reason: 'length' }] }),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(error).toBeNull();
    expect(events).toEqual([
      { type: 'withheld', characters: 'compose_email'.length + '{"to":"pri'.length },
      { type: 'done', reason: 'length' },
    ]);
  });

  it('reads a call piece whose index or function is null as one that has none', async () => {
    const harness = setup(() =>
      sseResponse([
        toolDelta(0, { index: null, id: 'c', function: { name: 'open_app', arguments: '{' } }),
        toolDelta(0, { index: 0, function: null }),
        toolDelta(0, { index: null, function: { arguments: '}' } }),
        finish('tool_calls'),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(error).toBeNull();
    expect(events).toEqual([
      { type: 'tool-call', call: { id: 'c', name: 'open_app', arguments: '{}' } },
      { type: 'done', reason: 'tool-calls' },
    ]);
  });

  it('is a finished answer when the last delta is null: the text, the calls and the reason are all read', async () => {
    const harness = setup(() =>
      sseResponse([
        delta('Opening it.'),
        call,
        event({ choices: [{ index: 0, delta: null, finish_reason: 'tool_calls' }] }),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(error).toBeNull();
    expect(events).toEqual([
      { type: 'text', delta: 'Opening it.' },
      { type: 'tool-call', call: { id: 'c', name: 'open_app', arguments: '{}' } },
      { type: 'done', reason: 'tool-calls' },
    ]);
  });

  // A frame that has an answer in it and cannot be read is not passed over: a piece that is lost may be a piece of a
  // call, or the reason why the answer stopped.
  it.each([
    ['choices that are no list', { choices: 'text' }],
    ['choices that are an object', { choices: { delta: { content: 'x' } } }],
    ['a choice that is not an object', { choices: [null] }],
    ['a delta that is not an object', { choices: [{ delta: 'text' }] }],
    ['content that is not text', { choices: [{ delta: { content: 5 } }] }],
    ['calls that are no list', { choices: [{ delta: { tool_calls: {} } }] }],
    [
      'a call whose index is not a number',
      { choices: [{ delta: { tool_calls: [{ index: 'a' }] } }] },
    ],
    [
      'arguments that are not text',
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: {} } }] } }] },
    ],
    ['a finish reason that is not text', { choices: [{ delta: {}, finish_reason: 5 }] }],
  ])(
    'is a failure of the server, and not a frame that is passed over, when it has %s',
    async (_what, frame) => {
      const harness = setup(() =>
        sseResponse([delta('Par'), half, event(frame), finish('tool_calls'), DONE]),
      );
      const { events, error } = await collect(harness);
      expect(error).toMatchObject({ kind: 'server' });
      expect(error?.message).toContain('Ollama llama3.2');
      expect(handedOver(events)).toBe(false);
      expect(events.some((item) => item.type === 'done')).toBe(false);
      expect(events).toContainEqual({ type: 'text', delta: 'Par' });
    },
  );

  it.each([
    [{ choices: null }],
    [{ choices: [] }],
    [{ id: 'chunk', object: 'chat.completion.chunk' }],
    [42],
    ['text'],
    [[1, 2]],
    [null],
  ])('passes over a frame that has no answer in it: %j', async (frame) => {
    const harness = setup(() =>
      sseResponse([delta('a'), event(frame), delta('b'), finish('stop'), DONE]),
    );
    const { events, error } = await collect(harness);
    expect(error).toBeNull();
    expect(events).toEqual([
      { type: 'text', delta: 'a' },
      { type: 'text', delta: 'b' },
      { type: 'done', reason: 'stop' },
    ]);
  });

  it('stays a refusal when a frame after it cannot be read', async () => {
    const harness = setup(() =>
      sseResponse([finish('content_filter'), event({ choices: 'broken' }), DONE]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(events).toEqual([{ type: 'withheld', characters: 0 }]);
  });
});

describe('a line of data that is damaged', () => {
  // A frame that was cut or spoilt is lost, and what was in it may be a piece of a call, the reason why the answer stopped,
  // a refusal or the count: the answer is not read on as if it had not been there.
  const begin = (args: string) =>
    toolDelta(0, { id: 'c', function: { name: 'type_text', arguments: args } });
  const goOn = (args: string) => toolDelta(0, { function: { arguments: args } });
  const damaged = 'data: {"choices":[{"delta":{"tool_calls":[INVALID]}}]}\n\n';
  const calls = (events: readonly ChatEvent[]) =>
    events.filter((item) => item.type === 'tool-call');

  it('does not splice a call across it: the answer is unreadable, no call is handed over, and what was written of it is counted', async () => {
    const harness = setup(() =>
      sseResponse([begin('{"text":"a'), damaged, goOn('b"}'), finish('tool_calls'), DONE]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(calls(events)).toEqual([]);
    expect(events).toEqual([
      { type: 'withheld', characters: 'type_text'.length + '{"text":"a'.length },
    ]);
  });

  it.each([
    ['the words of the answer', 'data: {"choices":[{"delta":{"content":"hel\n\n'],
    ['the reason why it stopped', 'data: {"choices":[{"delta":{},"finish_reason":"sto\n\n'],
    ['a refusal', 'data: {"choices":[{"delta":{},"finish_reason":"content_filter"\n\n'],
    ['the count', 'data: {"choices":[],"usage":{"prompt_tokens":12,\n\n'],
    ['an error of the server', 'data: {"error":{"code":"rate_limit",\n\n'],
  ])('is an unreadable answer when it was %s, though no call is under way', async (_what, line) => {
    const harness = setup(() =>
      sseResponse([delta('Par'), line, delta('tial'), finish('stop'), DONE]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(events).toEqual([{ type: 'text', delta: 'Par' }]);
  });

  it('is an unreadable answer when it is the last line and was cut off: the connection ended in the middle of a frame', async () => {
    const harness = setup(() =>
      sseResponse([delta('Par'), 'data: {"choices":[{"delta":{"content":"tial']),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(events).toEqual([{ type: 'text', delta: 'Par' }]);
  });

  it('is an unreadable answer too when the frame is spread over lines and what they make is not JSON', async () => {
    const harness = setup(() =>
      sseResponse([
        delta('Par'),
        'data: {"choices":[\ndata: {"delta":{"content":"hel\n\n',
        delta('tial'),
        finish('stop'),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(events).toEqual([{ type: 'text', delta: 'Par' }]);
  });

  it('does not splice a call across it either when it is spread over lines', async () => {
    const harness = setup(() =>
      sseResponse([
        begin('{"text":"a'),
        'data: {"choices":[{"delta":{"tool_calls":[\ndata: INVALID]}}]}\n\n',
        goOn('b"}'),
        finish('tool_calls'),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(calls(events)).toEqual([]);
    expect(events).toEqual([
      { type: 'withheld', characters: 'type_text'.length + '{"text":"a'.length },
    ]);
  });

  it('is told apart from a line that does not claim to be JSON, which is a keep-alive and is not for us: a call is put together across that', async () => {
    const harness = setup(() =>
      sseResponse([
        begin('{"text":"a'),
        'data: ping\n\n',
        'data: [KEEPALIVE]\n\n',
        ': a comment\n\n',
        'data:\n\n',
        goOn('b"}'),
        finish('tool_calls'),
        DONE,
      ]),
    );
    const { events, error } = await collect(harness);
    expect(error).toBeNull();
    expect(calls(events)).toEqual([
      { type: 'tool-call', call: { id: 'c', name: 'type_text', arguments: '{"text":"ab"}' } },
    ]);
  });
});

describe('tool calls', () => {
  it('are put together from the pieces, and arrive whole once the model has finished', async () => {
    const harness = setup(() =>
      sseResponse([
        toolDelta(0, { id: 'call_a', function: { name: 'open_app', arguments: '' } }),
        toolDelta(0, { function: { arguments: '{"na' } }),
        toolDelta(0, { function: { arguments: 'me":"notepad"}' } }),
        finish('tool_calls'),
        usageChunk(30, 8),
        DONE,
      ]),
    );
    const { events } = await collect(harness);
    expect(events).toEqual([
      {
        type: 'tool-call',
        call: { id: 'call_a', name: 'open_app', arguments: '{"name":"notepad"}' },
      },
      { type: 'usage', inputTokens: 30, outputTokens: 8 },
      { type: 'done', reason: 'tool-calls' },
    ]);
  });

  it('keeps several calls apart by their index, in order', async () => {
    const harness = setup(() =>
      sseResponse([
        toolDelta(1, { id: 'call_b', function: { name: 'set_volume', arguments: '{"level"' } }),
        toolDelta(0, { id: 'call_a', function: { name: 'open_app', arguments: '{"name":"x"}' } }),
        toolDelta(1, { function: { arguments: ':40}' } }),
        finish('tool_calls'),
        DONE,
      ]),
    );
    const { events } = await collect(harness);
    expect(events.filter((item) => item.type === 'tool-call')).toEqual([
      { type: 'tool-call', call: { id: 'call_a', name: 'open_app', arguments: '{"name":"x"}' } },
      { type: 'tool-call', call: { id: 'call_b', name: 'set_volume', arguments: '{"level":40}' } },
    ]);
  });

  it('say "tool calls" even when the server says "stop", and speak before they are made', async () => {
    const harness = setup(() =>
      sseResponse([
        delta('Opening it. '),
        toolDelta(0, { id: 'c1', function: { name: 'open_app', arguments: '{}' } }),
        finish('stop'),
        DONE,
      ]),
    );
    const { events } = await collect(harness);
    expect(events.map((item) => item.type)).toEqual(['text', 'tool-call', 'done']);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'tool-calls' });
  });

  it('get an empty argument list when the model gave none, and an id when the server gave none', async () => {
    const harness = setup(() =>
      sseResponse([
        toolDelta(2, { function: { name: 'stop_music', arguments: '' } }),
        finish('tool_calls'),
        DONE,
      ]),
    );
    const { events } = await collect(harness);
    expect(events[0]).toEqual({
      type: 'tool-call',
      call: { id: 'call_2', name: 'stop_music', arguments: '{}' },
    });
  });

  it('keep the name when a server repeats it in every piece', async () => {
    const harness = setup(() =>
      sseResponse([
        toolDelta(0, { id: 'c', function: { name: 'open_app', arguments: '{"a":' } }),
        toolDelta(0, { function: { name: 'open_app', arguments: '1}' } }),
        finish('tool_calls'),
        DONE,
      ]),
    );
    const { events } = await collect(harness);
    expect(events[0]).toEqual({
      type: 'tool-call',
      call: { id: 'c', name: 'open_app', arguments: '{"a":1}' },
    });
  });

  it('continue the last call when a server sends no index', async () => {
    const harness = setup(() =>
      sseResponse([
        toolDelta(undefined, { id: 'c', function: { name: 'open_app', arguments: '{"a":' } }),
        toolDelta(undefined, { function: { arguments: '1}' } }),
        finish('tool_calls'),
        DONE,
      ]),
    );
    const { events } = await collect(harness);
    expect(events.filter((item) => item.type === 'tool-call')).toEqual([
      { type: 'tool-call', call: { id: 'c', name: 'open_app', arguments: '{"a":1}' } },
    ]);
  });

  it('are dropped, and the answer counts as cut off, when the stream ends in the middle of one', async () => {
    const harness = setup(() =>
      sseResponse([toolDelta(0, { id: 'c', function: { name: 'open_app', arguments: '{"na' } })]),
    );
    const { events } = await collect(harness);
    expect(events.some((item) => item.type === 'tool-call' || item.type === 'done')).toBe(false);
  });

  it('are not made up for a piece that has no name', async () => {
    const harness = setup(() =>
      sseResponse([
        toolDelta(0, { id: 'c', function: { arguments: '{}' } }),
        finish('tool_calls'),
        DONE,
      ]),
    );
    const { events } = await collect(harness);
    expect(events.some((item) => item.type === 'tool-call')).toBe(false);
  });

  it.each(['content_filter', 'length'])(
    'are not handed over from an answer that was %s: a call with no arguments is not an empty call',
    async (reason) => {
      const harness = setup(() =>
        sseResponse([
          toolDelta(0, { id: 'c', function: { name: 'delete_last_note', arguments: '' } }),
          finish(reason),
          DONE,
        ]),
      );
      const { events } = await collect(harness);
      expect(events.filter((item) => item.type === 'tool-call')).toEqual([]);
    },
  );

  it('are not handed over when the answer was cut off in the middle of their arguments', async () => {
    const harness = setup(() =>
      sseResponse([
        toolDelta(0, { id: 'c', function: { name: 'compose_email', arguments: '{"to":"pri' } }),
        finish('length'),
        DONE,
      ]),
    );
    const { events } = await collect(harness);
    expect(events.filter((item) => item.type === 'tool-call')).toEqual([]);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'length' });
  });
});

describe('a failure in the answer', () => {
  it('is a content filter when the server says so in the stream, and it is a request that was answered', async () => {
    const harness = setup(() =>
      sseResponse([delta('Par'), event({ error: { code: 'content_filter', message: 'blocked' } })]),
    );
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'content-filter' });
    expect(error?.message).toContain('Ollama llama3.2');
    expect(events).toEqual([
      { type: 'text', delta: 'Par' },
      { type: 'withheld', characters: 0 },
    ]);
  });

  it('is a server failure for any other error in the stream, without the words the server used', async () => {
    const harness = setup(() =>
      sseResponse([event({ error: { message: 'secret internal detail', code: 500 } })]),
    );
    const { error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(error?.message).not.toContain('secret internal detail');
  });

  it('ends a server that never stops talking', async () => {
    const big = 'x'.repeat(1_000_001);
    const harness = setup(() => sseResponse([delta(big), delta(big), delta('too much')]));
    const { error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
  });

  it('ends an answer at the bound of what an answer may hold, and hands over none of the words that cross it', async () => {
    // Each frame is under the length that a line may have, and three of them are more than an answer may hold in all.
    const big = 'x'.repeat(900_000);
    const { body, state } = lazyBody(10, (index) => delta(index < 3 ? big : 'never read'));
    const harness = setup(() => new Response(body, { status: 200 }));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(error?.message).toContain('Ollama llama3.2');
    // The two frames that fit were handed over; the third went over the bound and is not, and nothing comes after it. It was written all
    // the same, and is said as withheld, after the words that fit.
    expect(events.map((item) => (item.type === 'text' ? item.delta.length : item.type))).toEqual([
      big.length,
      big.length,
      'withheld',
    ]);
    expect(events.at(-1)).toEqual({ type: 'withheld', characters: big.length });
    expect(state.cancelled).toBe(true);
    expect(state.made).toBeLessThan(10);
  });

  it('ends a server that never ends a line, and stops reading it: what it sends is not kept for ever', async () => {
    const { body, state } = lazyBody(
      64,
      (index) => (index === 0 ? 'data: ' : '') + 'x'.repeat(65_536),
    );
    const harness = setup(() => new Response(body, { status: 200 }));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'server' });
    expect(error?.message).toContain('Ollama llama3.2');
    expect(events).toEqual([]);
    expect(state.cancelled).toBe(true);
    expect(state.made).toBeLessThan(20);
  });
});

describe('what an answer makes the program keep', () => {
  // A call that is still being put together is kept until the answer ends: everything of it counts against the room that
  // an answer has, the arguments and also the names and ids, and also that there are calls at all.
  it.each([
    ['an id', (): Record<string, unknown> => ({ id: 'i'.repeat(100_000) })],
    ['a name', (): Record<string, unknown> => ({ function: { name: 'n'.repeat(100_000) } })],
  ])(
    'ends a server that starts calls with %s of 100,000 characters, again and again',
    async (_what, fields) => {
      const { body, state } = lazyBody(40, (index) => toolDelta(index, fields()));
      const harness = setup(() => new Response(body, { status: 200 }));
      const { events, error } = await collect(harness);
      expect(error).toMatchObject({ kind: 'server' });
      expect(events.some((item) => item.type === 'tool-call')).toBe(false);
      expect(state.made).toBeLessThan(40);
    },
  );

  it('ends a server that starts calls by the thousand and says nothing in them', async () => {
    const empty = event({
      choices: [
        { delta: { tool_calls: Array.from({ length: 40_000 }, (_unused, index) => ({ index })) } },
      ],
    });
    const harness = setup(() => sseResponse([empty, finish('tool_calls'), DONE]));
    expect((await collect(harness)).error).toMatchObject({ kind: 'server' });
  });

  it('counts an id once, though a server repeats it with every piece of the call', async () => {
    const piece = toolDelta(0, {
      id: 'c'.repeat(1_000),
      function: { name: 'open_app', arguments: ' ' },
    });
    const harness = setup(() =>
      sseResponse([...Array.from({ length: 2_100 }, () => piece), finish('tool_calls'), DONE]),
    );
    const { events, error } = await collect(harness);
    expect(error).toBeNull();
    expect(events.filter((item) => item.type === 'tool-call')).toHaveLength(1);
  });
});

describe('an answer that is an error status', () => {
  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [404, 'not-found'],
    [408, 'timeout'],
    [429, 'rate-limit'],
    [504, 'timeout'],
    [400, 'bad-request'],
    [422, 'bad-request'],
    [500, 'server'],
    [502, 'server'],
    [503, 'server'],
  ] as const)('%i is %s', async (status, kind) => {
    const harness = setup(() => new Response('{"error":"nope"}', { status }));
    const { error, events } = await collect(harness);
    expect(error).toMatchObject({ kind, status });
    expect(error?.message).toContain('Ollama llama3.2');
    expect(events).toEqual([]);
  });

  it('tells a content filter apart from a bad request by the body', async () => {
    const harness = setup(
      () => new Response('{"error":{"code":"content_filter"}}', { status: 400 }),
    );
    expect((await collect(harness)).error).toMatchObject({ kind: 'content-filter' });
  });

  it('keeps the key, the prompt and the words of the server out of the message and the log', async () => {
    const harness = setup(
      () => new Response(`{"error":"bad key ${SECRET} for prompt Hello there"}`, { status: 401 }),
    );
    const { error } = await collect(harness);
    const everything = JSON.stringify([
      error?.message,
      harness.logger.warn.mock.calls,
      harness.logger.error.mock.calls,
    ]);
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain('Hello there');
    expect(harness.logger.warn).toHaveBeenCalledWith('Language model "ollama" answered HTTP 401');
  });

  it('is a server failure when a good answer has no body', async () => {
    const harness = setup(() => new Response(null, { status: 200 }));
    expect((await collect(harness)).error).toMatchObject({ kind: 'server' });
  });

  describe('that says a lot', () => {
    const PIECE = 4_096;

    it('is read for its first words only, and the server is not waited on for the rest', async () => {
      const { body, state } = lazyBody(1_024, () => 'x'.repeat(PIECE));
      const harness = setup(() => new Response(body, { status: 500 }));
      const { error, events } = await collect(harness);
      expect(error).toMatchObject({ kind: 'server', status: 500 });
      expect(events).toEqual([]);
      expect(state.cancelled).toBe(true);
      expect(state.made * PIECE).toBeLessThanOrEqual(8 * 1_024 + 2 * PIECE);
    });

    it('still tells a content filter by the words at its start', async () => {
      const filtered = lazyBody(1_024, (index) =>
        index === 0 ? '{"error":{"code":"content_filter"}}' : ' '.repeat(PIECE),
      );
      const harness = setup(() => new Response(filtered.body, { status: 400 }));
      expect((await collect(harness)).error).toMatchObject({ kind: 'content-filter' });
    });
  });
});

describe('a connection that fails', () => {
  it('is a network failure, in words that name the provider and never the address', async () => {
    const harness = setup(() => {
      throw new TypeError('fetch failed: ECONNREFUSED 127.0.0.1:11434');
    });
    const { error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'network' });
    expect(error?.message).toContain('Ollama llama3.2');
    expect(error?.message).not.toContain('ECONNREFUSED');
  });

  it('asks for a model on this PC to be started, and for the internet only when the model is in the cloud', async () => {
    const refused = (): Response => {
      throw new TypeError('fetch failed');
    };
    const local = await collect(setup(refused));
    expect(local.error?.message).toMatch(/running on this PC/);
    expect(local.error?.message).not.toMatch(/internet/i);

    const cloud = await collect(
      setup(refused, { info: { ...INFO, label: 'OpenAI gpt-4o-mini', local: false } }),
    );
    expect(cloud.error?.message).toMatch(/internet connection/);
    expect(cloud.error?.message).not.toMatch(/on this PC/);
  });

  it('is a network failure when the body breaks off in the middle', async () => {
    let step = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        step += 1;
        if (step === 1) controller.enqueue(encoder.encode(delta('Par')));
        else controller.error(new TypeError('terminated'));
      },
    });
    const harness = setup(() => new Response(body, { status: 200 }));
    const { events, error } = await collect(harness);
    expect(error).toMatchObject({ kind: 'network' });
    expect(events).toEqual([{ type: 'text', delta: 'Par' }]);
  });

  it('is a failure to set up when the credentials cannot be had', async () => {
    const harness = setup(() => sseResponse([]), {
      headers: () => {
        throw new AiError('unconfigured', 'no key');
      },
    });
    expect((await collect(harness)).error).toMatchObject({ kind: 'unconfigured' });
    expect(harness.fetchMock).not.toHaveBeenCalled();
  });
});

/** A response whose body the test feeds by hand, and that breaks when the request is aborted. */
function manual(signalOf: () => AbortSignal | undefined) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const watch = (): void => {
    signalOf()?.addEventListener('abort', () => {
      try {
        controller.error(new DOMException('aborted', 'AbortError'));
      } catch {
        // already closed
      }
    });
  };
  return {
    response: new Response(body, { status: 200 }),
    push: (text: string) => controller.enqueue(encoder.encode(text)),
    close: () => controller.close(),
    watch,
  };
}

describe('a cancel', () => {
  it('ends the run before anything is sent when it was cancelled already', async () => {
    const controller = new AbortController();
    controller.abort();
    const harness = setup(() => sseResponse([]));
    const { error } = await collect(harness, REQUEST, controller.signal);
    expect(error).toMatchObject({ kind: 'aborted' });
    expect(harness.fetchMock).not.toHaveBeenCalled();
  });

  it('ends the run in the middle of an answer, as a cancel and not as a failure', async () => {
    const controller = new AbortController();
    let signal: AbortSignal | undefined;
    const feed = manual(() => signal);
    const harness = setup((_url, init) => {
      signal = init.signal as AbortSignal;
      feed.watch();
      return feed.response;
    });
    const seen: ChatEvent[] = [];
    const run = (async () => {
      try {
        for await (const item of harness.provider.stream(REQUEST, controller.signal)) {
          seen.push(item);
          controller.abort();
        }
      } catch (error) {
        return error;
      }
      return null;
    })();
    feed.push(delta('Par'));
    const error = await run;
    expect(error).toBeInstanceOf(AiError);
    expect((error as AiError).kind).toBe('aborted');
    expect(seen).toEqual([{ type: 'text', delta: 'Par' }]);
  });

  it('stops the request when the caller stops reading, so nothing goes on in the background', async () => {
    let signal: AbortSignal | undefined;
    const harness = setup((_url, init) => {
      signal = init.signal as AbortSignal;
      return sseResponse([delta('One'), delta('Two'), delta('Three'), finish('stop'), DONE]);
    });
    for await (const item of harness.provider.stream(REQUEST, new AbortController().signal)) {
      if (item.type === 'text') break;
    }
    expect(signal?.aborted).toBe(true);
  });

  describe('when the rest of the answer was already waiting', () => {
    // The server's answer is read in pieces, and one piece can hold the rest of it: it is all there already when the
    // caller cancels. Cancelling is a decision of the caller, and what comes after it is not handed over.
    const call = toolDelta(0, { id: 'c', function: { name: 'open_app', arguments: '{}' } });

    async function readUntilCancelled(whole: string, cancelOn: (item: ChatEvent) => boolean) {
      const controller = new AbortController();
      const harness = setup(() => sseResponse([whole]));
      const seen: ChatEvent[] = [];
      let failure: unknown = null;
      try {
        for await (const item of harness.provider.stream(REQUEST, controller.signal)) {
          seen.push(item);
          if (cancelOn(item)) controller.abort();
        }
      } catch (error) {
        failure = error;
      }
      return { seen, failure };
    }

    it('hands over no more text, no call and no end of the answer, and says that it was cancelled', async () => {
      const { seen, failure } = await readUntilCancelled(
        delta('First') + delta('After the cancel') + call + finish('tool_calls') + DONE,
        (item) => item.type === 'text',
      );
      expect(seen).toEqual([{ type: 'text', delta: 'First' }]);
      expect(failure).toMatchObject({ kind: 'aborted' });
    });

    it('hands over no call that came in the same piece as what was cancelled on', async () => {
      const oneFrame = event({
        choices: [
          {
            delta: {
              content: 'First',
              tool_calls: [{ index: 0, id: 'c', function: { name: 'open_app', arguments: '{}' } }],
            },
            finish_reason: 'tool_calls',
          },
        ],
      });
      const { seen, failure } = await readUntilCancelled(
        oneFrame + DONE,
        (item) => item.type === 'text',
      );
      expect(seen).toEqual([{ type: 'text', delta: 'First' }]);
      expect(failure).toMatchObject({ kind: 'aborted' });
    });

    it('does not say that the answer is done to a caller that cancelled on the way to its end', async () => {
      const half = toolDelta(0, {
        id: 'c',
        function: { name: 'compose_email', arguments: '{"to' },
      });
      const { seen, failure } = await readUntilCancelled(
        half + finish('length') + DONE,
        (item) => item.type === 'withheld',
      );
      expect(seen.map((item) => item.type)).toEqual(['withheld']);
      expect(failure).toMatchObject({ kind: 'aborted' });
    });

    it('is a cancel, and not a failure of the server, whatever else was waiting', async () => {
      const { seen, failure } = await readUntilCancelled(
        delta('First') + event({ error: { message: 'boom', code: 500 } }) + DONE,
        (item) => item.type === 'text',
      );
      expect(seen).toEqual([{ type: 'text', delta: 'First' }]);
      expect(failure).toMatchObject({ kind: 'aborted' });
    });

    it('is a cancel when nothing was left to hand over: the stream does not just end as if all was well', async () => {
      const { seen, failure } = await readUntilCancelled(
        delta('Hi') + DONE,
        (item) => item.type === 'text',
      );
      expect(seen).toEqual([{ type: 'text', delta: 'Hi' }]);
      expect(failure).toMatchObject({ kind: 'aborted' });
    });
  });
});

describe('a deadline that the caller set', () => {
  // `AbortSignal.timeout()` aborts with a TimeoutError: the clock of the caller ran out, nobody cancelled.
  const outOfTime = (): DOMException =>
    new DOMException('The operation was aborted due to timeout', 'TimeoutError');

  it('is a timeout, in the words that fit a model on this PC, when it ran out before anything was sent', async () => {
    const harness = setup(() => sseResponse([]));
    const { error } = await collect(harness, REQUEST, AbortSignal.abort(outOfTime()));
    expect(error).toMatchObject({ kind: 'timeout' });
    expect(error?.message).toMatch(/still be loading/);
    expect(harness.fetchMock).not.toHaveBeenCalled();
  });

  it('is a timeout when it ran out while the server had not started to answer', async () => {
    const controller = new AbortController();
    const harness = setup(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const result = collect(harness, REQUEST, controller.signal);
    controller.abort(outOfTime());
    expect((await result).error).toMatchObject({ kind: 'timeout' });
  });

  it('is a timeout when it ran out in the middle of an answer', async () => {
    const controller = new AbortController();
    let signal: AbortSignal | undefined;
    const feed = manual(() => signal);
    const harness = setup((_url, init) => {
      signal = init.signal as AbortSignal;
      feed.watch();
      return feed.response;
    });
    const seen: ChatEvent[] = [];
    const run = (async () => {
      try {
        for await (const item of harness.provider.stream(REQUEST, controller.signal)) {
          seen.push(item);
          controller.abort(outOfTime());
        }
      } catch (error) {
        return error;
      }
      return null;
    })();
    feed.push(delta('Par'));
    expect(await run).toMatchObject({ kind: 'timeout' });
    expect(seen).toEqual([{ type: 'text', delta: 'Par' }]);
  });

  it.each([
    ['none', undefined],
    ['a word', 'stop'],
    ['an error', new Error('stop')],
    ['an AbortError', new DOMException('stop', 'AbortError')],
  ])('is still a cancel when somebody stopped it, with %s as the reason', async (_what, reason) => {
    const controller = new AbortController();
    const harness = setup(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const result = collect(harness, REQUEST, controller.signal);
    controller.abort(reason);
    expect((await result).error).toMatchObject({ kind: 'aborted' });
  });
});

describe('time', () => {
  it('waits two minutes for a model on this PC to load, and half a minute for one in the cloud', async () => {
    vi.useFakeTimers();
    const neverAnswers = (_url: string, init: RequestInit): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    const cases = [
      { info: INFO, after: 120_000, says: /still be loading/ },
      {
        info: { ...INFO, label: 'OpenAI gpt-4o-mini', local: false },
        after: 30_000,
        says: /took too long to respond/,
      },
    ];
    for (const { info, after, says } of cases) {
      let settled = false;
      const result = collect(setup(neverAnswers, { info })).then((value) => {
        settled = true;
        return value;
      });
      await vi.advanceTimersByTimeAsync(after - 1);
      expect(settled, info.label).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const { error } = await result;
      expect(error, info.label).toMatchObject({ kind: 'timeout' });
      expect(error?.message, info.label).toMatch(says);
    }
  });

  it('gives up with a timeout when the server never starts to answer', async () => {
    vi.useFakeTimers();
    const harness = setup(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
      { headerTimeoutMs: 5_000 },
    );
    const result = collect(harness);
    await vi.advanceTimersByTimeAsync(5_000);
    const { error } = await result;
    expect(error).toMatchObject({ kind: 'timeout' });
  });

  it('gives up with a timeout when an answer stops coming', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const feed = manual(() => signal);
    const harness = setup(
      (_url, init) => {
        signal = init.signal as AbortSignal;
        feed.watch();
        return feed.response;
      },
      { idleTimeoutMs: 10_000 },
    );
    const result = collect(harness);
    await vi.advanceTimersByTimeAsync(0);
    feed.push(delta('Par'));
    await vi.advanceTimersByTimeAsync(10_000);
    const { events, error } = await result;
    expect(error).toMatchObject({ kind: 'timeout' });
    expect(events).toEqual([{ type: 'text', delta: 'Par' }]);
  });

  it('lets a long answer run for as long as it keeps arriving, far past the time to a first reply', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const feed = manual(() => signal);
    const harness = setup(
      (_url, init) => {
        signal = init.signal as AbortSignal;
        feed.watch();
        return feed.response;
      },
      { headerTimeoutMs: 30_000, idleTimeoutMs: 60_000 },
    );
    const result = collect(harness);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 12; i += 1) {
      feed.push(delta(`piece ${i} `));
      await vi.advanceTimersByTimeAsync(20_000);
    }
    feed.push(finish('stop'));
    feed.push(DONE);
    feed.close();
    const { events, error } = await result;
    expect(error).toBeNull();
    expect(events.filter((item) => item.type === 'text')).toHaveLength(12);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'stop' });
  });
});

describe('a failure, and whether the provider may bill for the request that it ended', () => {
  // A request that went out may be billed for its input whatever comes of it: a cancel or a cut connection after it was sent
  // does not undo that. The failure says so (`billable`) unless the provider refused the request (a status below 500), or it
  // never left (it was cancelled first, the credentials could not be had, or the connection failed before it could carry it).
  const hangs = (_url: string, init: RequestInit): Promise<Response> =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  const cause = (code: string, message: string): TypeError =>
    new TypeError('fetch failed', { cause: Object.assign(new Error(message), { code }) });

  describe('is not billed when it was refused, or never left', () => {
    it('as when it was cancelled before it was sent', async () => {
      const controller = new AbortController();
      controller.abort();
      const harness = setup(() => sseResponse([]));
      const { error } = await collect(harness, REQUEST, controller.signal);
      expect(error).toMatchObject({ kind: 'aborted', billable: false });
      expect(harness.fetchMock).not.toHaveBeenCalled();
    });

    it('as when the clock of the caller ran out before it was sent', async () => {
      const harness = setup(() => sseResponse([]));
      const late = AbortSignal.abort(new DOMException('ran out', 'TimeoutError'));
      const { error } = await collect(harness, REQUEST, late);
      expect(error).toMatchObject({ kind: 'timeout', billable: false });
    });

    it('as when the credentials cannot be had', async () => {
      const harness = setup(() => sseResponse([]), {
        headers: () => {
          throw new AiError('unconfigured', 'no key');
        },
      });
      const { error } = await collect(harness);
      expect(error).toMatchObject({ kind: 'unconfigured', billable: false });
      expect(harness.fetchMock).not.toHaveBeenCalled();
    });

    it.each([400, 401, 403, 404, 408, 422, 429, 499])(
      'as when the provider answered with the status %i: it did not take the request',
      async (status) => {
        const harness = setup(() => new Response('{"error":"no"}', { status }));
        const { error } = await collect(harness);
        expect(error).toMatchObject({ status, billable: false });
      },
    );

    it.each([
      [
        'an address with no host behind it',
        () => cause('ENOTFOUND', 'getaddrinfo ENOTFOUND api.example.com'),
      ],
      [
        'a lookup that failed for now',
        () => cause('EAI_AGAIN', 'getaddrinfo EAI_AGAIN api.example.com'),
      ],
      ['nobody listening', () => cause('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:11434')],
      ['no way to the host', () => cause('EHOSTUNREACH', 'connect EHOSTUNREACH 10.0.0.9:443')],
      ['no way to the network', () => cause('ENETUNREACH', 'connect ENETUNREACH 10.0.0.9:443')],
      [
        'a connection that was not made in time',
        () => cause('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error'),
      ],
      [
        'a certificate that cannot be checked',
        () => cause('UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'unable to verify the first certificate'),
      ],
      [
        'a certificate that has run out',
        () => cause('CERT_HAS_EXPIRED', 'certificate has expired'),
      ],
      [
        'a certificate for another host',
        () => cause('ERR_TLS_CERT_ALTNAME_INVALID', 'Hostname does not match'),
      ],
      [
        'no network, as the stack of the app says it',
        () => new TypeError('net::ERR_INTERNET_DISCONNECTED'),
      ],
      [
        'a name that does not resolve, as the app says it',
        () => new TypeError('net::ERR_NAME_NOT_RESOLVED'),
      ],
      ['nobody listening, as the app says it', () => new Error('net::ERR_CONNECTION_REFUSED')],
      [
        'an address that cannot be reached, as the app says it',
        () => new Error('net::ERR_ADDRESS_UNREACHABLE'),
      ],
      [
        'a certificate that is not accepted, as the app says it',
        () => new Error('net::ERR_CERT_AUTHORITY_INVALID'),
      ],
      ['an address that is no address', () => new TypeError('Invalid URL')],
      [
        'a redirect, which is refused and is no answer',
        () => new TypeError('fetch failed', { cause: new Error('unexpected redirect') }),
      ],
    ])(
      'as when the provider did not take it, for no connection could be made or the answer was a redirect: %s',
      async (_what, make) => {
        const harness = setup(() => {
          throw make();
        });
        const { error } = await collect(harness);
        expect(error).toMatchObject({ kind: 'network', billable: false });
      },
    );
  });

  describe('may be billed when it went out', () => {
    // A status of 500 or more does not say that the provider did not take the request: a gateway can answer 502, 503 or 504 after
    // what is behind it took the request and went on with it.
    it.each([500, 502, 503, 504, 529])(
      'as when the provider answered with the status %i, which does not say that it did not take the request',
      async (status) => {
        const harness = setup(() => new Response('{"error":"no"}', { status }));
        const { error } = await collect(harness);
        expect(error).toMatchObject({ status, billable: true });
      },
    );

    it.each([
      ['a connection that was cut', () => new TypeError('terminated')],
      ['a connection that was reset', () => cause('ECONNRESET', 'read ECONNRESET')],
      ['a socket that the other side closed', () => cause('UND_ERR_SOCKET', 'other side closed')],
      [
        'a connection that was reset, as the app says it',
        () => new Error('net::ERR_CONNECTION_RESET'),
      ],
      ['a failure that says nothing', () => new TypeError('fetch failed')],
    ])('as when the connection broke while the answer was awaited: %s', async (_what, make) => {
      const harness = setup(() => {
        throw make();
      });
      const { error } = await collect(harness);
      expect(error).toMatchObject({ kind: 'network', billable: true });
    });

    it('as when it was cancelled while the answer was awaited', async () => {
      const controller = new AbortController();
      const harness = setup(hangs);
      const result = collect(harness, REQUEST, controller.signal);
      controller.abort();
      expect((await result).error).toMatchObject({ kind: 'aborted', billable: true });
    });

    it('as when the clock of the caller ran out while the answer was awaited', async () => {
      const controller = new AbortController();
      const harness = setup(hangs);
      const result = collect(harness, REQUEST, controller.signal);
      controller.abort(new DOMException('ran out', 'TimeoutError'));
      expect((await result).error).toMatchObject({ kind: 'timeout', billable: true });
    });

    it('as when the server did not start to answer in time', async () => {
      vi.useFakeTimers();
      const harness = setup(hangs, { headerTimeoutMs: 5_000 });
      const result = collect(harness);
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await result).error).toMatchObject({ kind: 'timeout', billable: true });
    });

    it('as when the answer broke off before its first word', async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new TypeError('terminated'));
        },
      });
      const harness = setup(() => new Response(body, { status: 200 }));
      expect((await collect(harness)).error).toMatchObject({ kind: 'network', billable: true });
    });

    it('as when the first frame of the answer says that the server failed', async () => {
      const harness = setup(() =>
        sseResponse([event({ error: { message: 'overloaded', code: 500 } })]),
      );
      expect((await collect(harness)).error).toMatchObject({ kind: 'server', billable: true });
    });

    it('as when a frame of the answer cannot be read', async () => {
      const harness = setup(() => sseResponse(['data: {"choices":[{"delta":{"content":"hel\n\n']));
      expect((await collect(harness)).error).toMatchObject({ kind: 'server', billable: true });
    });

    it('as when a good answer has no body', async () => {
      const harness = setup(() => new Response(null, { status: 200 }));
      expect((await collect(harness)).error).toMatchObject({ kind: 'server', billable: true });
    });

    it('as when the answer stopped coming', async () => {
      vi.useFakeTimers();
      let signal: AbortSignal | undefined;
      const feed = manual(() => signal);
      const harness = setup(
        (_url, init) => {
          signal = init.signal as AbortSignal;
          feed.watch();
          return feed.response;
        },
        { idleTimeoutMs: 10_000 },
      );
      const result = collect(harness);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await result).error).toMatchObject({ kind: 'timeout', billable: true });
    });

    it('as when it was cancelled in the middle of an answer', async () => {
      const controller = new AbortController();
      let signal: AbortSignal | undefined;
      const feed = manual(() => signal);
      const harness = setup((_url, init) => {
        signal = init.signal as AbortSignal;
        feed.watch();
        return feed.response;
      });
      let failure: unknown = null;
      const seen: ChatEvent[] = [];
      const run = (async () => {
        try {
          for await (const item of harness.provider.stream(REQUEST, controller.signal)) {
            seen.push(item);
            controller.abort();
          }
        } catch (error) {
          failure = error;
        }
      })();
      feed.push(delta('Par'));
      await run;
      expect(seen).toEqual([{ type: 'text', delta: 'Par' }]);
      expect(failure).toMatchObject({ kind: 'aborted', billable: true });
    });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import type { ChatEvent } from '@main/ai/chat';
import { createWireProvider } from '@main/ai/openaiWire';
import { MAX_SSE_EVENT_CHARS, MAX_SSE_LINE_CHARS, readSse, readSseEvents } from '@main/ai/sse';
import { lazyBody } from './support';

const encoder = new TextEncoder();

function bodyOf(...pieces: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(encoder.encode(piece));
      controller.close();
    },
  });
}

async function payloadsOf(body: ReadableStream<Uint8Array>): Promise<string[]> {
  const payloads: string[] = [];
  for await (const payload of readSse(body)) payloads.push(payload);
  return payloads;
}

async function eventsOf(body: ReadableStream<Uint8Array>): Promise<string[]> {
  const events: string[] = [];
  for await (const event of readSseEvents(body)) events.push(event);
  return events;
}

// The standard lets a line end with a line feed, a carriage return and a line feed, or a carriage return alone, and a
// server may use any of them: a record that ends the third way must not run into the one after it.
describe('lines that end in any of the three ways', () => {
  const MIXED =
    'data: a\n\ndata: b\r\rdata: c\r\n\r\ndata: d\r\ndata: e\rdata: f\ndata: [DONE]\r\r';
  const MIXED_PAYLOADS = ['a', 'b', 'c', 'd', 'e', 'f'];
  const PIECE = 65_536;

  it('reads records that end with a carriage return alone', async () => {
    const body = bodyOf('data: first\r\rdata: second\r\rdata: [DONE]\r\rdata: after\r\r');
    expect(await payloadsOf(body)).toEqual(['first', 'second']);
  });

  it('reads a stream that ends its lines in all three ways', async () => {
    expect(await payloadsOf(bodyOf(MIXED))).toEqual(MIXED_PAYLOADS);
  });

  it('reads the same wherever the stream is cut, between the two characters of a line ending too', async () => {
    for (let cut = 1; cut < MIXED.length; cut += 1) {
      const body = bodyOf(MIXED.slice(0, cut), MIXED.slice(cut));
      expect(await payloadsOf(body), `cut after ${cut} characters`).toEqual(MIXED_PAYLOADS);
    }
    expect(await payloadsOf(bodyOf(...MIXED.split('')))).toEqual(MIXED_PAYLOADS);
  });

  it('reads a last line that ends with a carriage return and nothing after it', async () => {
    expect(await payloadsOf(bodyOf('data: last\r'))).toEqual(['last']);
  });

  it('holds a line that ends with a carriage return to the same limit as any other', async () => {
    const line = (length: number): ReadableStream<Uint8Array> =>
      bodyOf(`data: ${'x'.repeat(length - 'data: '.length)}\r\r`);
    expect(await payloadsOf(line(MAX_SSE_LINE_CHARS))).toEqual([
      'x'.repeat(MAX_SSE_LINE_CHARS - 'data: '.length),
    ]);
    await expect(payloadsOf(line(MAX_SSE_LINE_CHARS + 1))).rejects.toMatchObject({
      kind: 'server',
    });
  });

  it('does not let a carriage return hide a line that never ends', async () => {
    const { body, state } = lazyBody(
      64,
      (index) => (index === 0 ? 'data: ok\rdata: ' : '') + 'x'.repeat(PIECE),
    );
    await expect(payloadsOf(body)).rejects.toMatchObject({ kind: 'server' });
    expect(state.cancelled).toBe(true);
    expect(state.made * PIECE).toBeLessThanOrEqual(MAX_SSE_LINE_CHARS + 3 * PIECE);
  });

  it('is read the same by the provider of the language model, whatever way the stream is cut', async () => {
    const info: ProviderInfo = {
      id: 'ollama',
      label: 'Ollama llama3.2',
      kind: 'openai-compatible',
      model: 'llama3.2',
      local: true,
      tier: 'fast',
      capabilities: ['tools'],
      price: null,
    };
    const frame = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`;
    const whole = [
      frame({ choices: [{ delta: { content: 'Hello' }, finish_reason: null }] }),
      frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      'data: [DONE]\n\n',
    ]
      .join('')
      .replace(/\n/g, '\r');
    for (const size of [1, 2, 3, 5, 8, whole.length]) {
      const pieces = whole.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? [];
      const provider = createWireProvider({
        info,
        url: 'http://localhost:11434/v1/chat/completions',
        headers: () => ({}),
        fetch: () => Promise.resolve(new Response(bodyOf(...pieces))),
      });
      const events: ChatEvent[] = [];
      for await (const item of provider.stream(
        { messages: [{ role: 'user', content: 'Hello there' }] },
        new AbortController().signal,
      )) {
        events.push(item);
      }
      expect(events, `pieces of ${size}`).toEqual([
        { type: 'text', delta: 'Hello' },
        { type: 'done', reason: 'stop' },
      ]);
    }
  });
});

// The standard: the data of an event is the value of each of its data lines joined with a line feed, and the event is
// given at its blank line. A line that is not data (a comment, `event`, `id`, `retry`) is not in it.
describe('the events of a stream', () => {
  const TWO_LINES_EACH =
    'data: a\r\ndata: b\r\r' +
    'data: c\rdata: d\n\n' +
    'data: e\ndata: f\r\n\r\n' +
    'data: [DONE]\r\r';
  const EVENTS = ['a\nb', 'c\nd', 'e\nf'];

  it('are the data lines of each, joined with a line feed, given at the blank line that ends them', async () => {
    const body = bodyOf('data: first\ndata: second\n\ndata: third\n\n');
    expect(await eventsOf(body)).toEqual(['first\nsecond', 'third']);
  });

  it('are read the same when their lines end in all three ways, wherever the stream is cut', async () => {
    expect(await eventsOf(bodyOf(TWO_LINES_EACH))).toEqual(EVENTS);
    for (let cut = 1; cut < TWO_LINES_EACH.length; cut += 1) {
      const body = bodyOf(TWO_LINES_EACH.slice(0, cut), TWO_LINES_EACH.slice(cut));
      expect(await eventsOf(body), `cut after ${cut} characters`).toEqual(EVENTS);
    }
    expect(await eventsOf(bodyOf(...TWO_LINES_EACH.split('')))).toEqual(EVENTS);
  });

  it('take a carriage return and a line feed for one line end, also when the two come apart', async () => {
    // The line feed after the carriage return ends nothing more: it is not the blank line that gives the event.
    expect(await eventsOf(bodyOf('data: a\r', '\ndata: b\r\n\r\n'))).toEqual(['a\nb']);
    expect(await eventsOf(bodyOf('data: a\r', '', '\ndata: b\r\n\r\n'))).toEqual(['a\nb']);
    expect(await eventsOf(bodyOf('data: a\r', 'data: b\r\r'))).toEqual(['a\nb']);
  });

  it('are not given before the blank line that ends them has come', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(opened) {
        controller = opened;
      },
    });
    const events = readSseEvents(body);
    const first = events.next();
    let given = false;
    void first.then(() => {
      given = true;
    });
    controller.enqueue(encoder.encode('data: a\n'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(given).toBe(false);
    controller.enqueue(encoder.encode('data: b\n\n'));
    expect((await first).value).toBe('a\nb');
    await events.return(undefined);
  });

  it('hold nothing of a line that is not data: a comment, event, id, retry, or any other field', async () => {
    const lines = [
      ': a comment',
      'event: message',
      'id: 7',
      'retry: 3000',
      'data: first',
      ': a comment in the middle of the event',
      'data: second',
      'dataX: not data',
      'DATA: not data',
    ];
    expect(await eventsOf(bodyOf(`${lines.join('\n')}\n\n`))).toEqual(['first\nsecond']);
  });

  it('give nothing for an event that has no data, or none that says anything', async () => {
    const body = bodyOf(
      'event: ping\nid: 1\n\n: comment\n\ndata:\n\ndata\n\ndata:\ndata:\n\n\n\ndata: x\n\n',
    );
    expect(await eventsOf(body)).toEqual(['x']);
  });

  it('read the value of a data line trimmed, and a data line with no colon as an empty one', async () => {
    const body = bodyOf(
      'data:a\ndata:   b  \n\ndata: c\ndata\ndata: d\n\ndata:\ndata: e\ndata:\n\n',
    );
    expect(await eventsOf(body)).toEqual(['a\nb', 'c\n\nd', 'e']);
  });

  it('are given as the lines of each, a record of its own, by the reader that takes the lines so', async () => {
    const body = bodyOf('data: a\ndata:\ndata: b\n\ndata: c\n\n');
    expect(await payloadsOf(body)).toEqual(['a', 'b', 'c']);
  });

  it.each([
    ['in an event of its own', 'data: a\n\ndata: [DONE]\n\ndata: after\n\n'],
    ['at the end of an event that has not ended', 'data: a\ndata: [DONE]\n\ndata: after\n\n'],
    ['with no line end after it', 'data: a\ndata: [DONE]'],
  ])('end at [DONE], %s, once what its event had before it is given', async (_where, text) => {
    expect(await eventsOf(bodyOf(text))).toEqual(['a']);
  });

  it('are not read on past [DONE]', async () => {
    const { body, state } = lazyBody(64, (index) =>
      index === 0 ? 'data: a\n\ndata: [DONE]\n\n' : 'data: more\n\n',
    );
    expect(await eventsOf(body)).toEqual(['a']);
    expect(state.cancelled).toBe(true);
    expect(state.made).toBeLessThanOrEqual(2);
  });

  // A stream that stops after the last data line, with no blank line after it, is read as it was when each line was a record
  // of its own: the event that was under way is the last one, and it is given whole.
  it.each([
    ['with no line end at all', 'data: last', ['last']],
    ['with a line feed', 'data: last\n', ['last']],
    ['with a carriage return', 'data: last\r', ['last']],
    ['after the other lines of its event', 'data: first\ndata: last', ['first\nlast']],
    ['of lines that each end', 'data: first\r\ndata: second\r\n', ['first\nsecond']],
    ['before a line that is not data', 'data: first\nevent: x', ['first']],
    ['after an event that ended', 'data: a\n\ndata: b\ndata: c', ['a', 'b\nc']],
    ['of a comment, which is nothing', ': just a comment', []],
  ])(
    'give the last event when the stream ends before its blank line: %s',
    async (_how, text, expected) => {
      expect(await eventsOf(bodyOf(text))).toEqual(expected);
    },
  );

  describe('held to the limit of a line, together', () => {
    const HALF = MAX_SSE_EVENT_CHARS / 2;
    const twoLines = (second: number): ReadableStream<Uint8Array> =>
      bodyOf(`data: ${'x'.repeat(HALF - 1)}\ndata: ${'y'.repeat(second)}\n\n`);

    it('are read when their data, joined, is as long as a line may be, and are not when it is one character longer', async () => {
      expect(await eventsOf(twoLines(HALF))).toEqual([
        `${'x'.repeat(HALF - 1)}\n${'y'.repeat(HALF)}`,
      ]);
      await expect(eventsOf(twoLines(HALF + 1))).rejects.toMatchObject({ kind: 'server' });
    });

    it('cannot be made longer than that by many short lines: the line feeds count, and the stream is not read on', async () => {
      const LINES = 20_000;
      const PIECE = LINES * 2;
      const { body, state } = lazyBody(64, () => 'data: x\n'.repeat(LINES));
      await expect(eventsOf(body)).rejects.toMatchObject({ kind: 'server' });
      expect(state.cancelled).toBe(true);
      expect(state.made * PIECE).toBeLessThanOrEqual(MAX_SSE_EVENT_CHARS + 3 * PIECE);
    });

    it('do not hold the lines of an event that has ended to the limit of the one that follows', async () => {
      const fits = `${`data: ${'x'.repeat(HALF - 1)}\n`.repeat(2)}\n`;
      expect(await eventsOf(bodyOf(fits.repeat(3)))).toHaveLength(3);
    });
  });
});

// A server that leaves out the blank line between its records is read as they come, and not when its stream ends: a data line
// that is a whole JSON object by itself, with nothing held before it, is given at once, since nothing can go on after it. A line
// that is not one waits for the blank line, as it may be the first of a frame that is spread over several lines.
describe('records with no blank line between them', () => {
  /** A body that the test feeds by hand, and what the reader has given of it so far. */
  function fed() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(opened) {
        controller = opened;
      },
    });
    const given: string[] = [];
    let state: 'reading' | 'ended' | 'failed' = 'reading';
    void (async () => {
      try {
        for await (const event of readSseEvents(body)) given.push(event);
        state = 'ended';
      } catch {
        state = 'failed';
      }
    })();
    return {
      given,
      state: () => state,
      feed: async (text: string): Promise<void> => {
        controller.enqueue(encoder.encode(text));
        // What the reader makes of it takes turns of promises, which all come before a timer does.
        await new Promise((resolve) => setTimeout(resolve, 5));
      },
      close: () => controller.close(),
    };
  }

  it('are given as they come, each when its line ends', async () => {
    const stream = fed();
    await stream.feed('data: {"a":1}\n');
    expect(stream.given).toEqual(['{"a":1}']);
    await stream.feed('data: {"b":2}\n');
    expect(stream.given).toEqual(['{"a":1}', '{"b":2}']);
    await stream.feed('data: [DONE]\n');
    expect(stream.state()).toBe('ended');
  });

  it('are given once when a blank line comes after them, as the standard has it', async () => {
    const stream = fed();
    await stream.feed('data: {"a":1}\n\n');
    expect(stream.given).toEqual(['{"a":1}']);
    await stream.feed('data: {"b":2}\n\n');
    expect(stream.given).toEqual(['{"a":1}', '{"b":2}']);
    stream.close();
  });

  it('are given at once also when an empty data line came before them', async () => {
    const stream = fed();
    await stream.feed('data:\ndata\ndata: {"a":1}\n');
    expect(stream.given).toEqual(['{"a":1}']);
    stream.close();
  });

  it.each(['123', '"ping"', '[1,2]', 'true'])(
    'wait for the blank line when a line is JSON and no object: %s',
    async (line) => {
      const stream = fed();
      await stream.feed(`data: ${line}\n`);
      expect(stream.given).toEqual([]);
      await stream.feed('\n');
      expect(stream.given).toEqual([line]);
      stream.close();
    },
  );

  it('wait for the blank line when a line begins as an object and is not whole, with the lines that go on from it', async () => {
    const stream = fed();
    await stream.feed('data: {"a":{}\n');
    expect(stream.given).toEqual([]);
    // Only the first line of an event is looked at: these are whole objects, and they are held with it.
    await stream.feed('data: {}\ndata: {}\n');
    expect(stream.given).toEqual([]);
    await stream.feed('data: }\n\n');
    expect(stream.given).toEqual(['{"a":{}\n{}\n{}\n}']);
    stream.close();
  });

  it('are given in their order with a frame that is spread over lines', async () => {
    const stream = fed();
    await stream.feed('data: {"a":1}\ndata: {"b":[\n');
    expect(stream.given).toEqual(['{"a":1}']);
    await stream.feed('data: 2]}\n\n');
    expect(stream.given).toEqual(['{"a":1}', '{"b":[\n2]}']);
    stream.close();
  });

  // A line that is no object cannot be the start of a frame, so the records that come after it do not wait for a blank line that a
  // server of this kind does not send: they are given as they come, and what was held before them (a keep-alive, a banner) is given first.
  it.each(['ping', '"ping"', '123', 'true', '[1,2]', '[PROCESSING]'])(
    'are given as they come after a keep-alive that is no object, which is given before them: %s',
    async (banner) => {
      const stream = fed();
      await stream.feed(`data: {"a":1}\ndata: ${banner}\n`);
      expect(stream.given).toEqual(['{"a":1}']);
      await stream.feed('data: {"b":2}\n');
      expect(stream.given).toEqual(['{"a":1}', banner, '{"b":2}']);
      await stream.feed('data: {"c":3}\n');
      expect(stream.given).toEqual(['{"a":1}', banner, '{"b":2}', '{"c":3}']);
      stream.close();
    },
  );

  it('give the lines that came before a record, and were no start of a frame, as one event before it', async () => {
    const stream = fed();
    await stream.feed('data: ping\ndata: ping\ndata: {"a":1}\ndata: ping\ndata: {"b":2}\n');
    expect(stream.given).toEqual(['ping\nping', '{"a":1}', 'ping', '{"b":2}']);
    stream.close();
  });

  it('still hold a keep-alive for the blank line when nothing follows it', async () => {
    const stream = fed();
    await stream.feed('data: ping\n');
    expect(stream.given).toEqual([]);
    await stream.feed('\n');
    expect(stream.given).toEqual(['ping']);
    stream.close();
  });

  it('read a frame that is spread over lines after a keep-alive, which is no part of it', async () => {
    const stream = fed();
    await stream.feed('data: ping\ndata: {"a":\n');
    expect(stream.given).toEqual(['ping']);
    await stream.feed('data: 1}\n');
    expect(stream.given).toEqual(['ping']);
    await stream.feed('\n');
    expect(stream.given).toEqual(['ping', '{"a":\n1}']);
    stream.close();
  });

  it('hold what follows the start of a frame as a part of it, a keep-alive and a whole object included', async () => {
    const stream = fed();
    await stream.feed('data: {"a":[\ndata: ping\ndata: {}\n');
    expect(stream.given).toEqual([]);
    await stream.feed('data: ]}\n\n');
    expect(stream.given).toEqual(['{"a":[\nping\n{}\n]}']);
    stream.close();
  });

  it('are given as they come again after a frame that was spread over lines has ended', async () => {
    const stream = fed();
    await stream.feed('data: {"a":[\ndata: 1]}\n\n');
    expect(stream.given).toEqual(['{"a":[\n1]}']);
    await stream.feed('data: {"b":2}\n');
    expect(stream.given).toEqual(['{"a":[\n1]}', '{"b":2}']);
    stream.close();
  });

  it('end at [DONE] with what was held before it given first', async () => {
    const stream = fed();
    await stream.feed('data: {"a":1}\ndata: ping\ndata: [DONE]\ndata: {"after":1}\n');
    expect(stream.given).toEqual(['{"a":1}', 'ping']);
    expect(stream.state()).toBe('ended');
  });

  it('are read to the end of a stream that is longer than an event may be: a record that is whole is not held', async () => {
    const { body } = lazyBody(64, () => `data: {"a":"${'y'.repeat(600_000)}"}\n`);
    expect(await eventsOf(body)).toHaveLength(64);
  });

  it('leave the lines that follow them held to the limit of an event', async () => {
    const LINES = 20_000;
    const PIECE = LINES * 2;
    const { body, state } = lazyBody(
      64,
      (index) => (index === 0 ? 'data: {}\n' : '') + 'data: x\n'.repeat(LINES),
    );
    await expect(eventsOf(body)).rejects.toMatchObject({ kind: 'server' });
    expect(state.cancelled).toBe(true);
    expect(state.made * PIECE).toBeLessThanOrEqual(MAX_SSE_EVENT_CHARS + 3 * PIECE);
  });
});

describe('an answer whose frames are spread over several lines', () => {
  const OLLAMA: ProviderInfo = {
    id: 'ollama',
    label: 'Ollama llama3.2',
    kind: 'openai-compatible',
    model: 'llama3.2',
    local: true,
    tier: 'fast',
    capabilities: ['tools'],
    price: null,
  };
  const SAYS_HELLO = '{"delta":{"content":"hello"},"finish_reason":"stop"}';
  const HELLO: ChatEvent[] = [
    { type: 'text', delta: 'hello' },
    { type: 'done', reason: 'stop' },
  ];
  const frame = (content: string, finish: string | null = null): string =>
    JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] });

  async function answerTo(...pieces: string[]): Promise<{ events: ChatEvent[]; failure: unknown }> {
    const provider = createWireProvider({
      info: OLLAMA,
      url: 'http://localhost:11434/v1/chat/completions',
      headers: () => ({}),
      fetch: () => Promise.resolve(new Response(bodyOf(...pieces))),
    });
    const events: ChatEvent[] = [];
    let failure: unknown = null;
    try {
      for await (const item of provider.stream(
        { messages: [{ role: 'user', content: 'Hello there' }] },
        new AbortController().signal,
      )) {
        events.push(item);
      }
    } catch (error) {
      failure = error;
    }
    return { events, failure };
  }

  it('is read: the standard lets JSON be spread over the data lines of one event', async () => {
    const { events, failure } = await answerTo(
      `data: {"choices":[\ndata: ${SAYS_HELLO}]}\n\ndata: [DONE]\n\n`,
    );
    expect(failure).toBeNull();
    expect(events).toEqual(HELLO);
  });

  it.each([
    ['a line feed', '\n'],
    ['a carriage return and a line feed', '\r\n'],
    ['a carriage return', '\r'],
  ])(
    'is read the same, whatever way the stream is cut, when its lines end with %s',
    async (_end, end) => {
      const whole = [
        `data: {"choices":[`,
        `data: ${SAYS_HELLO}]}`,
        '',
        'data: [DONE]',
        '',
        '',
      ].join(end);
      for (const size of [1, 2, 3, 7, whole.length]) {
        const pieces = whole.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? [];
        const { events, failure } = await answerTo(...pieces);
        expect(failure, `pieces of ${size}`).toBeNull();
        expect(events, `pieces of ${size}`).toEqual(HELLO);
      }
    },
  );

  it('puts together a call whose frame is spread over lines', async () => {
    const { events, failure } = await answerTo(
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function",\n' +
        'data: "function":{"name":"open_app","arguments":"{\\"name\\":\\"notepad\\"}"}}]},\n' +
        'data: "finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
    );
    expect(failure).toBeNull();
    expect(events).toEqual([
      {
        type: 'tool-call',
        call: { id: 'c1', name: 'open_app', arguments: '{"name":"notepad"}' },
      },
      { type: 'done', reason: 'tool-calls' },
    ]);
  });

  it('is read when it has no blank line after it, the last event of a stream that ends there', async () => {
    const { events, failure } = await answerTo(`data: {"choices":[\ndata: ${SAYS_HELLO}]}\n`);
    expect(failure).toBeNull();
    expect(events).toEqual(HELLO);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // A server that leaves out the blank line between its frames: the frames that are whole are given as they come (see the
  // records above); what is held for want of a blank line, and is not JSON together (a frame and a keep-alive, say), is read one
  // line at a time, as every line was before events were joined.
  describe('and a server that leaves out the blank line between frames', () => {
    it('gives each frame as it comes, and does not run out the idle timer while they go on coming', async () => {
      vi.useFakeTimers();
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(opened) {
          controller = opened;
        },
      });
      const provider = createWireProvider({
        info: OLLAMA,
        url: 'http://localhost:11434/v1/chat/completions',
        headers: () => ({}),
        fetch: () => Promise.resolve(new Response(body)),
        idleTimeoutMs: 1_000,
      });
      const events: ChatEvent[] = [];
      let failure: unknown = null;
      const run = (async () => {
        try {
          for await (const item of provider.stream(
            { messages: [{ role: 'user', content: 'Hello there' }] },
            new AbortController().signal,
          )) {
            events.push(item);
          }
        } catch (error) {
          failure = error;
        }
      })();
      await vi.advanceTimersByTimeAsync(0);
      const words = ['one ', 'two ', 'three ', 'four '];
      for (const [position, word] of words.entries()) {
        controller.enqueue(encoder.encode(`data: ${frame(word)}\n`));
        // The four are slower, in all, than the timer allows for the silence between two, and each is given as it comes.
        await vi.advanceTimersByTimeAsync(800);
        expect(events).toHaveLength(position + 1);
      }
      controller.enqueue(encoder.encode(`data: ${frame('', 'stop')}\ndata: [DONE]\n`));
      controller.close();
      await run;
      expect(failure).toBeNull();
      expect(events).toEqual([
        ...words.map((word) => ({ type: 'text', delta: word })),
        { type: 'done', reason: 'stop' },
      ]);
    });

    // A server that sends a keep-alive that is no JSON between its frames, and leaves out the blank lines: the frames that come after the
    // keep-alive are given as they come, and run out no timer, as the ones before it did not. The first frame is 55 ms behind at the end, so a
    // timer that only it had run on again would have run out at 50 ms; each frame after it runs it on again.
    it('does not run out the idle timer while whole frames go on coming after a keep-alive, and gives each as it comes', async () => {
      vi.useFakeTimers();
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(opened) {
          controller = opened;
        },
      });
      const provider = createWireProvider({
        info: OLLAMA,
        url: 'http://localhost:11434/v1/chat/completions',
        headers: () => ({}),
        idleTimeoutMs: 50,
        fetch: (_url, init) => {
          // The request that the timer gave up on is the one that fails: the body does not go on waiting for what will not come.
          init?.signal?.addEventListener(
            'abort',
            () => controller.error(new DOMException('aborted', 'AbortError')),
            { once: true },
          );
          return Promise.resolve(new Response(body));
        },
      });
      const events: ChatEvent[] = [];
      let failure: unknown = null;
      const run = (async () => {
        try {
          for await (const item of provider.stream(
            { messages: [{ role: 'user', content: 'Hello there' }] },
            new AbortController().signal,
          )) {
            events.push(item);
          }
        } catch (error) {
          failure = error;
        }
      })();
      try {
        controller.enqueue(encoder.encode(`data: ${frame('first')}\ndata: ping\n`));
        await vi.advanceTimersByTimeAsync(0);
        expect(events).toContainEqual({ type: 'text', delta: 'first' });
        for (const word of ['second', 'third']) {
          await vi.advanceTimersByTimeAsync(20);
          controller.enqueue(encoder.encode(`data: ${frame(word)}\n`));
          await vi.advanceTimersByTimeAsync(0);
          expect(events).toContainEqual({ type: 'text', delta: word });
        }
        await vi.advanceTimersByTimeAsync(15);
        expect(failure).toBeNull();
      } finally {
        if (failure === null) {
          controller.enqueue(encoder.encode('data: [DONE]\n'));
          controller.close();
        }
        await run;
      }
    });

    it('still runs the idle timer on again for a keep-alive that is an event of its own, and runs it out when nothing comes after it', async () => {
      vi.useFakeTimers();
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(opened) {
          controller = opened;
        },
      });
      const provider = createWireProvider({
        info: OLLAMA,
        url: 'http://localhost:11434/v1/chat/completions',
        headers: () => ({}),
        idleTimeoutMs: 50,
        fetch: (_url, init) => {
          init?.signal?.addEventListener(
            'abort',
            () => controller.error(new DOMException('aborted', 'AbortError')),
            { once: true },
          );
          return Promise.resolve(new Response(body));
        },
      });
      const events: ChatEvent[] = [];
      let failure: unknown = null;
      const run = (async () => {
        try {
          for await (const item of provider.stream(
            { messages: [{ role: 'user', content: 'Hello there' }] },
            new AbortController().signal,
          )) {
            events.push(item);
          }
        } catch (error) {
          failure = error;
        }
      })();
      controller.enqueue(encoder.encode(`data: ${frame('first')}\n\n`));
      for (let beat = 0; beat < 3; beat += 1) {
        await vi.advanceTimersByTimeAsync(30);
        controller.enqueue(encoder.encode('data: ping\n\n'));
        await vi.advanceTimersByTimeAsync(0);
        expect(failure).toBeNull();
      }
      // Three keep-alives, 30 ms apart: 90 ms since the first frame, and no timeout. Then nothing comes, and the 50 ms run out.
      await vi.advanceTimersByTimeAsync(60);
      await run;
      expect(failure).toMatchObject({ kind: 'timeout' });
      expect(events).toEqual([{ type: 'text', delta: 'first' }]);
    });

    it('still gives each frame', async () => {
      const { events, failure } = await answerTo(
        `data: ${frame('Hel')}\ndata: ${frame('lo', 'stop')}\n\ndata: [DONE]\n\n`,
      );
      expect(failure).toBeNull();
      expect(events).toEqual([
        { type: 'text', delta: 'Hel' },
        { type: 'text', delta: 'lo' },
        { type: 'done', reason: 'stop' },
      ]);
    });

    it('still gives the frames of a stream that never has a blank line, and ends at [DONE]', async () => {
      const { events, failure } = await answerTo(
        `data: ${frame('Hel')}\ndata: ${frame('lo', 'stop')}\ndata: [DONE]\ndata: ${frame('after')}\n`,
      );
      expect(failure).toBeNull();
      expect(events).toEqual([
        { type: 'text', delta: 'Hel' },
        { type: 'text', delta: 'lo' },
        { type: 'done', reason: 'stop' },
      ]);
    });

    it('still passes over a line that is not JSON in the same event', async () => {
      const { events, failure } = await answerTo(
        `data: ${frame('Hel')}\ndata: ping\ndata: ${frame('lo', 'stop')}\n\ndata: [DONE]\n\n`,
      );
      expect(failure).toBeNull();
      expect(events).toEqual([
        { type: 'text', delta: 'Hel' },
        { type: 'text', delta: 'lo' },
        { type: 'done', reason: 'stop' },
      ]);
    });

    it('still refuses a damaged line in the same event, after the frames that came before it', async () => {
      const { events, failure } = await answerTo(
        `data: ${frame('Hel')}\ndata: {"choices":[{"delta":{"content":"lo\n\n`,
        `data: ${frame('after', 'stop')}\n\ndata: [DONE]\n\n`,
      );
      expect(failure).toMatchObject({ kind: 'server' });
      expect(events).toEqual([{ type: 'text', delta: 'Hel' }]);
    });
  });

  it('is refused when an event is longer than a line may be, and is not read on', async () => {
    const { body, state } = lazyBody(64, () => 'data: x\n'.repeat(20_000));
    const provider = createWireProvider({
      info: OLLAMA,
      url: 'http://localhost:11434/v1/chat/completions',
      headers: () => ({}),
      fetch: () => Promise.resolve(new Response(body)),
    });
    const events: ChatEvent[] = [];
    let failure: unknown = null;
    try {
      for await (const item of provider.stream(
        { messages: [{ role: 'user', content: 'Hello there' }] },
        new AbortController().signal,
      )) {
        events.push(item);
      }
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ kind: 'server' });
    expect(events).toEqual([]);
    expect(state.cancelled).toBe(true);
    expect(state.made).toBeLessThan(64);
  });
});

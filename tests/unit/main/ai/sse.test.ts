import { describe, expect, it } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import type { ChatEvent } from '@main/ai/chat';
import { createWireProvider } from '@main/ai/openaiWire';
import { MAX_SSE_LINE_CHARS, readSse } from '@main/ai/sse';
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

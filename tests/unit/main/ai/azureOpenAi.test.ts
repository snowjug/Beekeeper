import { describe, expect, it, vi } from 'vitest';
import { silentLogger } from '@shared/logger';
import {
  AiError,
  AzureOpenAiClient,
  buildChatUrl,
  deltaOf,
  describeAiError,
  errorFromStatus,
  readSse,
  type AzureOpenAiConfig,
} from '@main/ai/azureOpenAi';
import { lazyBody } from './support';

const CONFIG: AzureOpenAiConfig = {
  endpoint: 'https://example.openai.azure.com/',
  deployment: 'gpt 4o',
  apiVersion: '2024-10-21',
  apiKey: 'secret-key-123',
};

function sse(...events: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(event));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

const chunk = (content: string): string =>
  `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const value of iterable) out.push(value);
  return out;
}

describe('buildChatUrl', () => {
  it('encodes the deployment and api-version and trims slashes', () => {
    expect(buildChatUrl(CONFIG)).toBe(
      'https://example.openai.azure.com/openai/deployments/gpt%204o/chat/completions?api-version=2024-10-21',
    );
  });
});

describe('readSse / deltaOf', () => {
  it('yields data payloads across chunk boundaries and stops at [DONE]', async () => {
    const response = sse(
      'data: {"a"',
      ':1}\n\ndata: second\r\n',
      '\n',
      'data: [DONE]\n\ndata: after\n\n',
    );
    expect(await collect(readSse(response.body as ReadableStream<Uint8Array>))).toEqual([
      '{"a":1}',
      'second',
    ]);
  });

  it('reads a final line without a trailing newline', async () => {
    const response = sse('data: last');
    expect(await collect(readSse(response.body as ReadableStream<Uint8Array>))).toEqual(['last']);
  });

  describe('a line that goes on and on', () => {
    // A line of an answer is a few hundred characters; a million is far more than any server has a reason to send.
    const LIMIT = 1_000_000;
    const PIECE = 65_536;

    it('fails, and is not read on, when it never ends: what a server sends without a newline is not kept for ever', async () => {
      const { body, state } = lazyBody(
        64,
        (index) => (index === 0 ? 'data: ' : '') + 'x'.repeat(PIECE),
      );
      await expect(collect(readSse(body))).rejects.toMatchObject({ kind: 'server' });
      expect(state.cancelled).toBe(true);
      expect(state.made * PIECE).toBeLessThanOrEqual(LIMIT + 3 * PIECE);
    });

    it('fails when it is long though it was ended: the line is the limit, not what is waiting for its end', async () => {
      const response = sse(`data: ${'x'.repeat(LIMIT)}\n\n`);
      await expect(
        collect(readSse(response.body as ReadableStream<Uint8Array>)),
      ).rejects.toMatchObject({
        kind: 'server',
      });
    });

    it('is read when it is as long as a line may be, and is not when it is one character longer', async () => {
      const line = (length: number): Response =>
        sse(`data: ${'x'.repeat(length - 'data: '.length)}\n\n`);
      const fits = await collect(readSse(line(LIMIT).body as ReadableStream<Uint8Array>));
      expect(fits).toEqual(['x'.repeat(LIMIT - 'data: '.length)]);
      await expect(
        collect(readSse(line(LIMIT + 1).body as ReadableStream<Uint8Array>)),
      ).rejects.toMatchObject({
        kind: 'server',
      });
    });

    it('is the only limit: an answer of many lines is read to its end however long it is', async () => {
      const { body, state } = lazyBody(8, () => `data: ${'y'.repeat(600_000)}\n\n`);
      const payloads = await collect(readSse(body));
      expect(payloads).toHaveLength(8);
      expect(state.made).toBe(8);
    });

    it('says which model was the one, and never what it sent', async () => {
      const { body } = lazyBody(64, () => 'secret words '.repeat(5_000));
      const failure = await collect(readSse(body, 'Ollama llama3.2')).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(AiError);
      expect((failure as AiError).message).toContain('Ollama llama3.2');
      expect((failure as AiError).message).not.toContain('secret');
    });
  });

  it('extracts content deltas and ignores filter / role chunks', () => {
    expect(deltaOf(JSON.stringify({ choices: [{ delta: { content: 'Hi' } }] }))).toBe('Hi');
    expect(deltaOf(JSON.stringify({ choices: [] }))).toBe('');
    expect(deltaOf(JSON.stringify({ choices: [{ delta: { role: 'assistant' } }] }))).toBe('');
    expect(deltaOf('not json')).toBe('');
  });

  it('turns an in-stream error into an AiError', () => {
    expect(() => deltaOf(JSON.stringify({ error: { code: 'content_filter' } }))).toThrow(AiError);
    expect(() => deltaOf(JSON.stringify({ error: { code: 'x' } }))).toThrow(AiError);
  });
});

describe('errorFromStatus', () => {
  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [404, 'not-found'],
    [429, 'rate-limit'],
    [400, 'bad-request'],
    [500, 'server'],
  ] as const)('maps HTTP %i to %s', (status, kind) => {
    expect(errorFromStatus(status, '').kind).toBe(kind);
  });

  it('recognises content-filter rejections and never leaks the body', () => {
    const error = errorFromStatus(400, '{"error":{"code":"content_filter","secret":"sk-1"}}');
    expect(error.kind).toBe('content-filter');
    expect(error.message).not.toContain('sk-1');
    expect(describeAiError(error)).toBe(error.message);
    expect(describeAiError(new Error('boom'))).toMatch(/problem answering/);
  });
});

describe('AzureOpenAiClient', () => {
  it('streams text deltas and sends the key in the api-key header only', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(sse(chunk('Hel'), chunk('lo'), 'data: [DONE]\n\n')),
    );
    const client = new AzureOpenAiClient({
      fetch: fetchMock,
      logger: silentLogger,
    });
    const out = await collect(client.stream(CONFIG, [{ role: 'user', content: 'hi' }]));
    expect(out).toEqual(['Hel', 'lo']);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/openai/deployments/gpt%204o/chat/completions');
    expect((init.headers as Record<string, string>)['api-key']).toBe('secret-key-123');
    expect(String(url)).not.toContain('secret-key');
    expect(JSON.parse(init.body as string)).toMatchObject({ stream: true });
  });

  it('maps HTTP failures and network failures to friendly errors', async () => {
    const unauthorized = new AzureOpenAiClient({
      fetch: () => Promise.resolve(new Response('nope', { status: 401 })),
      logger: silentLogger,
    });
    await expect(collect(unauthorized.stream(CONFIG, []))).rejects.toMatchObject({ kind: 'auth' });

    const offline = new AzureOpenAiClient({
      fetch: () => Promise.reject(new TypeError('fetch failed')),
      logger: silentLogger,
    });
    await expect(collect(offline.stream(CONFIG, []))).rejects.toMatchObject({ kind: 'network' });
  });

  it('reads the first words of what the server says about an error, and not the rest of it', async () => {
    const PIECE = 4_096;
    const { body, state } = lazyBody(1_024, () => 'x'.repeat(PIECE));
    const client = new AzureOpenAiClient({
      fetch: () => Promise.resolve(new Response(body, { status: 500 })),
      logger: silentLogger,
    });
    await expect(collect(client.stream(CONFIG, []))).rejects.toMatchObject({ kind: 'server' });
    expect(state.cancelled).toBe(true);
    expect(state.made * PIECE).toBeLessThanOrEqual(8 * 1_024 + 2 * PIECE);
  });

  it('reports an aborted request as aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const client = new AzureOpenAiClient({
      fetch: () => Promise.reject(new DOMException('x', 'AbortError')),
      logger: silentLogger,
    });
    await expect(collect(client.stream(CONFIG, [], controller.signal))).rejects.toMatchObject({
      kind: 'aborted',
    });
  });

  it('test() reports success with latency and failures without throwing', async () => {
    const ok = new AzureOpenAiClient({
      fetch: () => Promise.resolve(new Response('{}', { status: 200 })),
      logger: silentLogger,
    });
    const good = await ok.test(CONFIG);
    expect(good.ok).toBe(true);
    expect(good.message).toContain('gpt 4o');
    expect(good.latencyMs).toBeGreaterThanOrEqual(0);

    const missing = new AzureOpenAiClient({
      fetch: () => Promise.resolve(new Response('', { status: 404 })),
      logger: silentLogger,
    });
    expect(await missing.test(CONFIG)).toMatchObject({ ok: false });
  });

  it('test() reads the first part of a reply that does not end, and says that it is connected', async () => {
    const PIECE = 4_096;
    const { body, state } = lazyBody(4_096, () => 'x'.repeat(PIECE));
    const client = new AzureOpenAiClient({
      fetch: () => Promise.resolve(new Response(body, { status: 200 })),
      logger: silentLogger,
    });
    expect(await client.test(CONFIG)).toMatchObject({ ok: true });
    expect(state.cancelled).toBe(true);
    expect(state.made * PIECE).toBeLessThanOrEqual(64 * 1_024 + 2 * PIECE);
  });
});

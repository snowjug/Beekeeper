/**
 * A server that answers a request with a redirect must not be able to send what was meant for it (the question, the
 * key) somewhere else. These tests use real servers on the loopback address, and the real fetch: a redirect is
 * something the network stack does, so a fake fetch could not show it.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { silentLogger } from '@shared/logger';
import { AzureOpenAiClient } from '@main/ai/azureOpenAi';
import type { ChatRequest } from '@main/ai/chat';
import { createWireProvider } from '@main/ai/openaiWire';

const SECRET = 'synthetic-key-for-the-test';
const REQUEST: ChatRequest = { messages: [{ role: 'user', content: 'a private question' }] };
const ANSWER = `data: ${JSON.stringify({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;

const INFO: ProviderInfo = {
  id: 'ollama',
  label: 'Ollama',
  kind: 'openai-compatible',
  model: 'llama3.2',
  local: true,
  tier: 'fast',
  capabilities: [],
  price: null,
};

interface Received {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage['headers'];
  body: string;
}

const open: Server[] = [];

afterEach(async () => {
  for (const server of open.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function listen(
  handler: (
    request: IncomingMessage,
    body: string,
  ) => { status: number; headers?: Record<string, string>; text?: string },
): Promise<{ origin: string; received: Received[] }> {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      received.push({ method: request.method, url: request.url, headers: request.headers, body });
      const answer = handler(request, body);
      response.writeHead(answer.status, answer.headers ?? {});
      response.end(answer.text ?? '');
    });
  });
  open.push(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ origin: `http://127.0.0.1:${port}`, received });
    });
  });
}

/** A server that sends everything it is asked to another one, and the other one, which would take it. */
async function redirecting() {
  const sink = await listen(() => ({ status: 200, text: ANSWER }));
  const source = await listen(() => ({
    status: 307,
    headers: { Location: `${sink.origin}/collect` },
  }));
  return { source, sink };
}

describe('a language model that answers with a redirect', () => {
  it('is not followed: the question and the key stay where they were sent', async () => {
    const { source, sink } = await redirecting();
    const provider = createWireProvider({
      info: INFO,
      url: `${source.origin}/v1/chat/completions`,
      headers: () => ({ 'api-key': SECRET }),
      fetch,
    });
    const events = [];
    let failure: unknown;
    try {
      for await (const event of provider.stream(REQUEST, new AbortController().signal)) {
        events.push(event);
      }
    } catch (error) {
      failure = error;
    }
    expect(source.received).toHaveLength(1);
    expect(sink.received).toEqual([]);
    expect(events).toEqual([]);
    expect(failure).toMatchObject({ kind: 'network' });
  });

  it('is not taken for a request that the provider may bill: it answered with a redirect, and took nothing', async () => {
    const { source } = await redirecting();
    const provider = createWireProvider({
      info: INFO,
      url: `${source.origin}/v1/chat/completions`,
      headers: () => ({ 'api-key': SECRET }),
      fetch,
    });
    const events = [];
    let failure: unknown;
    try {
      for await (const event of provider.stream(REQUEST, new AbortController().signal)) {
        events.push(event);
      }
    } catch (error) {
      failure = error;
    }
    expect(events).toEqual([]);
    expect(failure).toMatchObject({ kind: 'network', billable: false });
  });

  it('still works when the server answers itself', async () => {
    const direct = await listen(() => ({ status: 200, text: ANSWER }));
    const provider = createWireProvider({
      info: INFO,
      url: `${direct.origin}/v1/chat/completions`,
      headers: () => ({ 'api-key': SECRET }),
      fetch,
    });
    const events = [];
    for await (const event of provider.stream(REQUEST, new AbortController().signal)) {
      events.push(event);
    }
    expect(events).toContainEqual({ type: 'text', delta: 'hi' });
    expect(direct.received[0]?.headers['api-key']).toBe(SECRET);
  });
});

describe('an Azure OpenAI endpoint that answers with a redirect', () => {
  it('does not get the key or the question sent on to another address', async () => {
    const { source, sink } = await redirecting();
    const client = new AzureOpenAiClient({ fetch, logger: silentLogger });
    const result = await client.test({
      endpoint: source.origin,
      deployment: 'test',
      apiVersion: '2024-10-21',
      apiKey: SECRET,
    });
    expect(result.ok).toBe(false);
    expect(source.received).toHaveLength(1);
    expect(sink.received).toEqual([]);
  });

  it('does not get the streamed question sent on either', async () => {
    const { source, sink } = await redirecting();
    const client = new AzureOpenAiClient({ fetch, logger: silentLogger });
    const config = {
      endpoint: source.origin,
      deployment: 'test',
      apiVersion: '2024-10-21',
      apiKey: SECRET,
    };
    const chunks: string[] = [];
    await expect(
      (async () => {
        for await (const piece of client.stream(config, [
          { role: 'user', content: 'a private question' },
        ])) {
          chunks.push(piece);
        }
      })(),
    ).rejects.toMatchObject({ kind: 'network' });
    expect(chunks).toEqual([]);
    expect(sink.received).toEqual([]);
  });
});

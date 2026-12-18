import { describe, expect, it, vi } from 'vitest';
import type { ModelPrice } from '@shared/ai/providers';
import type { ChatEvent, ChatRequest } from '@main/ai/chat';
import { AiError, errorFromHttpStatus } from '@main/ai/errors';
import {
  createAzureProvider,
  createOpenAiCompatibleProvider,
  safeBaseUrl,
  type AzureProviderConfig,
  type OpenAiCompatibleConfig,
} from '@main/ai/endpoints';

const encoder = new TextEncoder();
const REQUEST: ChatRequest = { messages: [{ role: 'user', content: 'Hi' }] };
const PRICE: ModelPrice = { inputPerMillion: 2.5, outputPerMillion: 10 };

const okResponse = (): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hi' }, finish_reason: null }] })}\n\n` +
              `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n` +
              'data: [DONE]\n\n',
          ),
        );
        controller.close();
      },
    }),
    { status: 200 },
  );

function fakeFetch() {
  return vi.fn((_url: string, _init: RequestInit) => Promise.resolve(okResponse()));
}

function compatible(overrides: Partial<OpenAiCompatibleConfig> = {}) {
  const fetchMock = fakeFetch();
  const config: OpenAiCompatibleConfig = {
    id: 'openai',
    label: 'OpenAI gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: () => 'sk-test-key',
    tier: 'fast',
    capabilities: ['tools', 'vision'],
    price: PRICE,
    fetch: fetchMock as unknown as typeof fetch,
    ...overrides,
  };
  return { config, fetchMock };
}

function azure(overrides: Partial<AzureProviderConfig> = {}) {
  const fetchMock = fakeFetch();
  const config: AzureProviderConfig = {
    id: 'azure',
    label: 'Azure gpt-4o',
    endpoint: 'https://contoso.openai.azure.com/',
    deployment: 'gpt-4o',
    apiVersion: '2024-10-21',
    apiKey: () => 'azure-test-key',
    tier: 'balanced',
    capabilities: ['tools', 'vision'],
    price: PRICE,
    fetch: fetchMock as unknown as typeof fetch,
    ...overrides,
  };
  return { config, fetchMock };
}

async function run(provider: {
  stream: (r: ChatRequest, s: AbortSignal) => AsyncIterable<ChatEvent>;
}) {
  const events: ChatEvent[] = [];
  for await (const event of provider.stream(REQUEST, new AbortController().signal))
    events.push(event);
  return events;
}

describe('the addresses a key may be sent to', () => {
  it.each([
    ['https://api.openai.com/v1', 'https://api.openai.com/v1'],
    ['https://api.openai.com/v1/', 'https://api.openai.com/v1'],
    ['  https://example.com/openai/v1///  ', 'https://example.com/openai/v1'],
    ['http://localhost:11434/v1', 'http://localhost:11434/v1'],
    ['http://127.0.0.1:1234/v1/', 'http://127.0.0.1:1234/v1'],
    ['http://[::1]:8080/v1', 'http://[::1]:8080/v1'],
  ])('accepts %s', (value, expected) => {
    expect(safeBaseUrl(value)).toBe(expected);
  });

  it.each([
    ['plain http to another machine', 'http://api.example.com/v1'],
    ['plain http on the home network', 'http://192.168.1.20:11434/v1'],
    ['a name that only starts like localhost', 'http://localhost.evil.com/v1'],
    ['a password inside the address', 'https://user:secret@api.example.com/v1'],
    ['a user name inside the address', 'https://user@api.example.com/v1'],
    ['a query string', 'https://api.example.com/v1?key=abc'],
    ['a fragment', 'https://api.example.com/v1#x'],
    ['another scheme', 'ftp://api.example.com/v1'],
    ['a file', 'file:///etc/passwd'],
    ['not an address', 'api.openai.com/v1'],
    ['nothing', ''],
  ])('refuses %s', (_name, value) => {
    expect(safeBaseUrl(value)).toBeNull();
  });
});

describe('an OpenAI-compatible provider', () => {
  it('sends the model and the key to the chat-completions address, and streams the answer', async () => {
    const { config, fetchMock } = compatible();
    const events = await run(createOpenAiCompatibleProvider(config));
    expect(events).toEqual([
      { type: 'text', delta: 'Hi' },
      { type: 'done', reason: 'stop' },
    ]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer sk-test-key',
    });
    expect(JSON.parse(init.body as string)).toMatchObject({ model: 'gpt-4o-mini', stream: true });
  });

  it('describes itself for the router: a cloud model, with its tier, capabilities and price', () => {
    expect(createOpenAiCompatibleProvider(compatible().config).info).toEqual({
      id: 'openai',
      label: 'OpenAI gpt-4o-mini',
      kind: 'openai-compatible',
      model: 'gpt-4o-mini',
      local: false,
      tier: 'fast',
      capabilities: ['tools', 'vision'],
      price: PRICE,
    });
  });

  it('counts a server on this PC as local, and needs no key from it', async () => {
    const { config, fetchMock } = compatible({
      id: 'ollama',
      label: 'Ollama llama3.2',
      baseUrl: 'http://localhost:11434/v1',
      model: 'llama3.2',
      apiKey: () => null,
      price: null,
    });
    const provider = createOpenAiCompatibleProvider(config);
    expect(provider.info.local).toBe(true);
    await run(provider);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('sends a key to a server on this PC when there is one', async () => {
    const { config, fetchMock } = compatible({
      baseUrl: 'http://127.0.0.1:8000/v1',
      apiKey: () => 'local-key',
    });
    await run(createOpenAiCompatibleProvider(config));
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.headers).toMatchObject({ Authorization: 'Bearer local-key' });
  });

  it('does not count a server on the home network as local, however it is named', () => {
    const provider = createOpenAiCompatibleProvider(
      compatible({ baseUrl: 'https://localhost.evil.com/v1' }).config,
    );
    expect(provider.info.local).toBe(false);
  });

  it('refuses to be built for an address a key must not go to, or without a model', () => {
    for (const overrides of [
      { baseUrl: 'http://api.example.com/v1' },
      { baseUrl: 'https://u:p@api.example.com/v1' },
      { baseUrl: '' },
      { model: '   ' },
    ]) {
      expect(
        () => createOpenAiCompatibleProvider(compatible(overrides).config),
        JSON.stringify(overrides),
      ).toThrow(AiError);
    }
  });

  it('fails to set up, before sending anything, when a cloud server has no key', async () => {
    const { config, fetchMock } = compatible({ apiKey: () => null });
    const provider = createOpenAiCompatibleProvider(config);
    await expect(run(provider)).rejects.toMatchObject({ kind: 'unconfigured' });
    expect(fetchMock).not.toHaveBeenCalled();
    const empty = compatible({ apiKey: () => '' });
    await expect(run(createOpenAiCompatibleProvider(empty.config))).rejects.toMatchObject({
      kind: 'unconfigured',
    });
  });

  it('reads the key at the moment of each request', async () => {
    let key = 'first';
    const { config, fetchMock } = compatible({ apiKey: () => key });
    const provider = createOpenAiCompatibleProvider(config);
    await run(provider);
    key = 'second';
    await run(provider);
    const auth = fetchMock.mock.calls.map(
      ([, init]) => (init.headers as Record<string, string>)['Authorization'],
    );
    expect(auth).toEqual(['Bearer first', 'Bearer second']);
  });

  it('can be told to use the newer name of the length limit', async () => {
    const { config, fetchMock } = compatible({ body: { maxTokensField: 'max_completion_tokens' } });
    const provider = createOpenAiCompatibleProvider(config);
    for await (const _ of provider.stream(
      { ...REQUEST, maxOutputTokens: 50 },
      new AbortController().signal,
    )) {
      // read to the end
    }
    const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string) as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({ max_completion_tokens: 50, model: 'gpt-4o-mini' });
  });
});

describe('an Azure OpenAI provider', () => {
  it('posts to the deployment with the key in the header Azure uses, and names no model in the body', async () => {
    const { config, fetchMock } = azure();
    await run(createAzureProvider(config));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://contoso.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21',
    );
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'api-key': 'azure-test-key',
    });
    expect(JSON.parse(init.body as string)).not.toHaveProperty('model');
  });

  it('is a cloud model, named after its deployment', () => {
    expect(createAzureProvider(azure().config).info).toEqual({
      id: 'azure',
      label: 'Azure gpt-4o',
      kind: 'azure-openai',
      model: 'gpt-4o',
      local: false,
      tier: 'balanced',
      capabilities: ['tools', 'vision'],
      price: PRICE,
    });
  });

  it('needs https, and a deployment', () => {
    for (const overrides of [
      { endpoint: 'http://contoso.openai.azure.com' },
      { endpoint: 'http://localhost:8080' },
      { endpoint: '' },
      { deployment: '' },
    ]) {
      expect(() => createAzureProvider(azure(overrides).config), JSON.stringify(overrides)).toThrow(
        AiError,
      );
    }
  });

  it('fails to set up, before sending anything, when there is no key', async () => {
    const { config, fetchMock } = azure({ apiKey: () => null });
    await expect(run(createAzureProvider(config))).rejects.toMatchObject({ kind: 'unconfigured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the key out of what it says when Azure refuses it', async () => {
    const { config } = azure({
      fetch: vi.fn(() =>
        Promise.resolve(new Response('{"error":"Access denied: azure-test-key"}', { status: 401 })),
      ) as unknown as typeof fetch,
    });
    const error = await run(createAzureProvider(config)).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'auth' });
    expect((error as AiError).message).not.toContain('azure-test-key');
    expect((error as AiError).message).toContain('Azure gpt-4o');
  });
});

describe('the error for an HTTP status', () => {
  it('carries the status, and a sentence that names the provider', () => {
    const error = errorFromHttpStatus(429, '', 'Ollama llama3.2');
    expect(error).toMatchObject({ kind: 'rate-limit', status: 429 });
    expect(error.message).toBe(
      'Ollama llama3.2 is rate limiting requests right now. Try again in a moment.',
    );
  });

  it('treats anything unexpected as a server problem', () => {
    for (const status of [418, 500, 502, 503, 599, 301]) {
      expect(errorFromHttpStatus(status, '', 'X').kind, String(status)).toBe('server');
    }
  });
});

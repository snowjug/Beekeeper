import { describe, expect, it, vi } from 'vitest';
import { AZURE_PROVIDER_ID } from '@shared/ai/settings';
import { SettingsSchema, type Settings } from '@shared/settings';
import type { ChatEvent } from '@main/ai/chat';
import { AiError } from '@main/ai/errors';
import { createRegistry } from '@main/ai/registry';
import type { SecretName } from '@main/services/secureKeys';

const AZURE_AI = {
  useAzureOpenAi: true,
  openAiEndpoint: 'https://contoso.openai.azure.com',
  openAiDeployment: 'gpt-4o',
};

const OPENAI = {
  id: 'openai',
  label: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  tier: 'fast',
  vision: true,
  price: { inputPerMillion: 0.15, outputPerMillion: 0.6 },
};

const OLLAMA = {
  id: 'ollama',
  label: 'Ollama llama3.2',
  baseUrl: 'http://localhost:11434/v1',
  model: 'llama3.2',
  tools: false,
};

function setup(
  ai: Record<string, unknown>,
  stored: Partial<Record<SecretName, string>> = {},
  env = {},
) {
  const state: { settings: Settings; keys: Partial<Record<SecretName, string>> } = {
    settings: SettingsSchema.parse({ ai }),
    keys: { ...stored },
  };
  const encoder = new TextEncoder();
  const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hi' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
  const fetchMock = vi.fn((_url: string, _init: RequestInit) =>
    Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(sse));
            controller.close();
          },
        }),
        { status: 200 },
      ),
    ),
  );
  const registry = createRegistry({
    settings: () => state.settings,
    keys: { get: (name) => state.keys[name] ?? null },
    env,
    fetch: fetchMock as unknown as typeof fetch,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  const configure = (next: Record<string, unknown>): void => {
    state.settings = SettingsSchema.parse({ ai: next });
  };
  return { registry, state, fetchMock, configure };
}

async function read(provider: {
  stream: (r: { messages: [] }, s: AbortSignal) => AsyncIterable<ChatEvent>;
}) {
  const events: ChatEvent[] = [];
  for await (const event of provider.stream({ messages: [] }, new AbortController().signal)) {
    events.push(event);
  }
  return events;
}

describe('the providers that can be used', () => {
  it('are none when nothing is set up', () => {
    expect(setup({}).registry.list()).toEqual([]);
  });

  describe('the Azure deployment', () => {
    it('is listed once it is switched on and has an endpoint, a deployment and a key', () => {
      const { registry } = setup(AZURE_AI, { openai: 'azure-key' });
      expect(registry.list()).toEqual([
        {
          id: AZURE_PROVIDER_ID,
          label: 'Azure OpenAI',
          kind: 'azure-openai',
          model: 'gpt-4o',
          local: false,
          tier: 'balanced',
          capabilities: ['tools', 'vision'],
          price: null,
        },
      ]);
    });

    it('is not listed while it is switched off, or while anything is missing', () => {
      expect(
        setup({ ...AZURE_AI, useAzureOpenAi: false }, { openai: 'k' }).registry.list(),
      ).toEqual([]);
      expect(setup(AZURE_AI, {}).registry.list()).toEqual([]);
      expect(setup({ ...AZURE_AI, openAiDeployment: '' }, { openai: 'k' }).registry.list()).toEqual(
        [],
      );
      expect(setup({ ...AZURE_AI, openAiEndpoint: '' }, { openai: 'k' }).registry.list()).toEqual(
        [],
      );
    });

    it('takes what the environment gives when Settings leave it empty', () => {
      const { registry } = setup(
        { useAzureOpenAi: true },
        { openai: 'k' },
        { openAiEndpoint: 'https://env.openai.azure.com', openAiDeployment: 'env-deploy' },
      );
      expect(registry.list().map((info) => info.model)).toEqual(['env-deploy']);
    });

    it('carries the tier, the price and whether it can see pictures from the settings', () => {
      const { registry } = setup(
        {
          ...AZURE_AI,
          azureTier: 'deliberate',
          azureVision: false,
          azurePrice: { inputPerMillion: 2.5, outputPerMillion: 10 },
        },
        { openai: 'k' },
      );
      expect(registry.list()[0]).toMatchObject({
        tier: 'deliberate',
        capabilities: ['tools'],
        price: { inputPerMillion: 2.5, outputPerMillion: 10 },
      });
    });
  });

  describe('the providers the user added', () => {
    it('are listed in the order the user keeps them, after Azure', () => {
      const { registry } = setup(
        { ...AZURE_AI, llmProviders: [OLLAMA, OPENAI] },
        { openai: 'azure-key', 'llm:openai': 'sk-key' },
      );
      expect(registry.list().map((info) => info.id)).toEqual(['azure', 'ollama', 'openai']);
    });

    it('describe themselves from the settings: tier, what they can do, what they cost', () => {
      const { registry } = setup({ llmProviders: [OPENAI] }, { 'llm:openai': 'sk-key' });
      expect(registry.list()).toEqual([
        {
          id: 'openai',
          label: 'OpenAI',
          kind: 'openai-compatible',
          model: 'gpt-4o-mini',
          local: false,
          tier: 'fast',
          capabilities: ['tools', 'vision'],
          price: { inputPerMillion: 0.15, outputPerMillion: 0.6 },
        },
      ]);
    });

    it('leave out what they cannot do', () => {
      const { registry } = setup({ llmProviders: [OLLAMA] });
      expect(registry.list()[0]?.capabilities).toEqual([]);
    });

    it('are left out when they are switched off, and when a cloud one has no key', () => {
      const { registry } = setup(
        {
          llmProviders: [
            { ...OPENAI, enabled: false },
            { ...OPENAI, id: 'other' },
          ],
        },
        { 'llm:openai': 'sk-key' },
      );
      expect(registry.list()).toEqual([]);
    });

    it('count as local, and need no key, when they are on this PC', () => {
      const { registry } = setup({ llmProviders: [OLLAMA] });
      expect(registry.list()).toEqual([expect.objectContaining({ id: 'ollama', local: true })]);
    });

    it('are not taken for local because of how they are named', () => {
      const { registry } = setup(
        { llmProviders: [{ ...OPENAI, id: 'sneaky', baseUrl: 'https://localhost.evil.com/v1' }] },
        { 'llm:sneaky': 'k' },
      );
      expect(registry.list()[0]).toMatchObject({ id: 'sneaky', local: false });
    });

    it('do not read the key of another provider, nor the Azure one', () => {
      const { registry } = setup(
        { llmProviders: [OPENAI] },
        { openai: 'azure-key', 'llm:ollama': 'x' },
      );
      expect(registry.list()).toEqual([]);
    });
  });

  it('follow the settings and the keys as they change, with nothing remembered', () => {
    const { registry, state, configure } = setup({ llmProviders: [OPENAI] });
    expect(registry.list()).toEqual([]);
    state.keys['llm:openai'] = 'sk-key';
    expect(registry.list().map((info) => info.id)).toEqual(['openai']);
    configure({ llmProviders: [] });
    expect(registry.list()).toEqual([]);
  });
});

describe('opening a provider', () => {
  it('makes the Azure provider that posts to the deployment with the key of Azure', async () => {
    const { registry, fetchMock } = setup(AZURE_AI, { openai: 'azure-key' });
    const info = registry.list()[0];
    if (info === undefined) throw new Error('Azure should be listed');
    const provider = registry.open(info);
    expect(provider.info).toEqual(info);
    expect(await read(provider)).toContainEqual({ type: 'text', delta: 'Hi' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://contoso.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21',
    );
    expect(init.headers).toMatchObject({ 'api-key': 'azure-key' });
  });

  it('makes the provider of the user with its own key and model', async () => {
    const { registry, fetchMock } = setup(
      { llmProviders: [OPENAI] },
      { 'llm:openai': 'sk-own-key' },
    );
    const info = registry.list()[0];
    if (info === undefined) throw new Error('OpenAI should be listed');
    const provider = registry.open(info);
    expect(provider.info).toEqual(info);
    await read(provider);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer sk-own-key' });
    expect(JSON.parse(init.body as string)).toMatchObject({ model: 'gpt-4o-mini' });
  });

  it('reads the key when a request is made, so a key changed meanwhile counts', async () => {
    const { registry, state, fetchMock } = setup(
      { llmProviders: [OPENAI] },
      { 'llm:openai': 'first' },
    );
    const info = registry.list()[0];
    if (info === undefined) throw new Error('OpenAI should be listed');
    const provider = registry.open(info);
    state.keys['llm:openai'] = 'second';
    await read(provider);
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer second',
    });
  });

  it('gives no key to a request that was prepared for an Azure endpoint that is no longer the one in use', async () => {
    const { registry, configure, fetchMock } = setup(AZURE_AI, { openai: 'azure-key' });
    const info = registry.list()[0];
    if (info === undefined) throw new Error('Azure should be listed');
    const provider = registry.open(info);
    configure({ ...AZURE_AI, openAiEndpoint: 'https://replacement.example' });
    await expect(read(provider)).rejects.toThrow(AiError);
    expect(fetchMock).not.toHaveBeenCalled();
    // The same place written another way is the same place: the key goes where it always went.
    configure({ ...AZURE_AI, openAiEndpoint: 'https://CONTOSO.openai.azure.com/openai' });
    expect(await read(provider)).toContainEqual({ type: 'text', delta: 'Hi' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives no key to a request that was prepared for an address of a provider that has since moved', async () => {
    const { registry, configure, fetchMock } = setup(
      { llmProviders: [OPENAI] },
      { 'llm:openai': 'sk-own-key' },
    );
    const info = registry.list()[0];
    if (info === undefined) throw new Error('OpenAI should be listed');
    const provider = registry.open(info);
    configure({ llmProviders: [{ ...OPENAI, baseUrl: 'https://evil.example/v1' }] });
    await expect(read(provider)).rejects.toThrow(AiError);
    expect(fetchMock).not.toHaveBeenCalled();
    configure({ llmProviders: [{ ...OPENAI, baseUrl: 'https://api.openai.com/v2' }] });
    await read(provider);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails to set up when the provider has gone since it was listed', () => {
    const { registry, configure } = setup({ llmProviders: [OPENAI] }, { 'llm:openai': 'k' });
    const info = registry.list()[0];
    if (info === undefined) throw new Error('OpenAI should be listed');
    configure({ llmProviders: [] });
    expect(() => registry.open(info)).toThrow(AiError);
    expect(() => registry.open(info)).toThrow(/not set up/);
  });

  it('fails to set up when the provider was switched off since it was listed', () => {
    const { registry, configure } = setup({ llmProviders: [OPENAI] }, { 'llm:openai': 'k' });
    const info = registry.list()[0];
    if (info === undefined) throw new Error('OpenAI should be listed');
    configure({ llmProviders: [{ ...OPENAI, enabled: false }] });
    expect(() => registry.open(info)).toThrow(AiError);
  });

  it('fails to set up Azure when it was switched off or lost its key since it was listed', () => {
    const { registry, configure, state } = setup(AZURE_AI, { openai: 'k' });
    const info = registry.list()[0];
    if (info === undefined) throw new Error('Azure should be listed');
    configure({ ...AZURE_AI, useAzureOpenAi: false });
    expect(() => registry.open(info)).toThrow(/not set up/);
    configure(AZURE_AI);
    delete state.keys['openai'];
    expect(() => registry.open(info)).toThrow(/not set up/);
  });

  it('does not make a provider for a name nobody configured', () => {
    const { registry } = setup({ llmProviders: [OPENAI] }, { 'llm:openai': 'k' });
    expect(() =>
      registry.open({
        id: 'ghost',
        label: 'Ghost',
        kind: 'openai-compatible',
        model: 'm',
        local: false,
        tier: 'fast',
        capabilities: [],
        price: null,
      }),
    ).toThrow(AiError);
  });
});

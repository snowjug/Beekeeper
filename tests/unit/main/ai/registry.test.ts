import { describe, expect, it, vi } from 'vitest';
import { AZURE_PROVIDER_ID } from '@shared/ai/settings';
import { emptyUsageFile, type UsageFile } from '@shared/ai/usage';
import { SettingsSchema, type Settings } from '@shared/settings';
import type { ChatEvent, ChatRequest } from '@main/ai/chat';
import { createChatRunner } from '@main/ai/chatRunner';
import { AiError } from '@main/ai/errors';
import type { RunEvent } from '@main/ai/fallback';
import { createRegistry } from '@main/ai/registry';
import { routeModels } from '@main/ai/router';
import { UsageMeter, type UsageStore } from '@main/ai/usageMeter';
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
          endpoint: 'https://contoso.openai.azure.com',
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
          endpoint: 'https://api.openai.com/v1',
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

describe('a model that a server on this PC only passes on to the cloud (Ollama cloud models)', () => {
  const CLOUD = {
    ...OLLAMA,
    id: 'ollama-cloud',
    label: 'Ollama cloud',
    model: 'gpt-oss:120b-cloud',
  };

  it.each(['gpt-oss:120b-cloud', 'glm-4.6:cloud', 'QWEN3-CODER:480B-CLOUD'])(
    'is in the cloud (%s), though its address is on this PC, and is asked without a key all the same',
    async (model) => {
      const { registry, fetchMock } = setup({ llmProviders: [{ ...CLOUD, model }] });
      const [info] = registry.list();
      expect(info).toMatchObject({ local: false, endpoint: 'http://localhost:11434/v1' });
      if (info === undefined) throw new Error('not listed');
      await read(registry.open(info));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('is not one that a question that stays on this PC may go to', () => {
    const { registry } = setup({ llmProviders: [CLOUD, OLLAMA] });
    expect(routeModels(registry.list(), { mode: 'fast', localOnly: true })).toMatchObject({
      ok: true,
      providers: [{ id: 'ollama' }],
    });
  });

  it('leaves a name that only has the word in it on this PC', () => {
    for (const model of ['llama3.2', 'cloudy:7b', 'my-cloud-model:latest']) {
      const { registry } = setup({ llmProviders: [{ ...OLLAMA, model }] });
      expect(registry.list()[0]?.local, model).toBe(true);
    }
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

  it('makes Azure with what it can do now, and not with what it could when it was listed', () => {
    const { registry, configure } = setup(AZURE_AI, { openai: 'azure-key' });
    const info = registry.list()[0];
    if (info === undefined) throw new Error('Azure should be listed');
    expect(info.capabilities).toEqual(['tools', 'vision']);
    configure({ ...AZURE_AI, azureVision: false });
    expect(registry.open(info).info.capabilities).toEqual(['tools']);
    configure({ ...AZURE_AI, azureVision: true });
    expect(registry.open(info).info.capabilities).toEqual(['tools', 'vision']);
  });

  it('makes a provider that says where it goes as the address is set now, so that an entry for another address can be told', () => {
    const { registry, configure } = setup(
      { llmProviders: [OPENAI, OLLAMA] },
      { 'llm:openai': 'sk-key' },
    );
    const [cloud, here] = registry.list();
    if (cloud === undefined || here === undefined) throw new Error('both should be listed');
    expect(cloud.endpoint).toBe('https://api.openai.com/v1');
    expect(here.endpoint).toBe('http://localhost:11434/v1');
    expect(registry.open(cloud).info.endpoint).toBe(cloud.endpoint);
    expect(registry.open(here).info.endpoint).toBe(here.endpoint);
    configure({
      llmProviders: [
        { ...OPENAI, baseUrl: 'https://elsewhere.example/v1' },
        { ...OLLAMA, baseUrl: 'http://localhost:9999/v1' },
      ],
    });
    expect(registry.open(cloud).info.endpoint).toBe('https://elsewhere.example/v1');
    expect(registry.open(here).info.endpoint).toBe('http://localhost:9999/v1');
    // The same place written another way is the same place.
    configure({ llmProviders: [{ ...OPENAI, baseUrl: 'HTTPS://API.OpenAI.com:443/v1//' }] });
    expect(registry.open(cloud).info.endpoint).toBe(cloud.endpoint);
  });

  it('makes Azure saying where it goes as the endpoint is set now', () => {
    const { registry, configure } = setup(AZURE_AI, { openai: 'azure-key' });
    const info = registry.list()[0];
    if (info === undefined) throw new Error('Azure should be listed');
    expect(registry.open(info).info.endpoint).toBe(info.endpoint);
    configure({ ...AZURE_AI, openAiEndpoint: 'https://replacement.example' });
    expect(registry.open(info).info.endpoint).toBe('https://replacement.example');
    configure({ ...AZURE_AI, openAiEndpoint: 'https://CONTOSO.openai.azure.com/' });
    expect(registry.open(info).info.endpoint).toBe(info.endpoint);
  });
});

describe('an Azure deployment that can no longer see pictures, while an earlier model is being asked', () => {
  class MemoryStore implements UsageStore {
    file: UsageFile = emptyUsageFile();
    get(): UsageFile {
      return this.file;
    }
    update(mutate: (current: UsageFile) => UsageFile | void): UsageFile {
      const result = mutate(this.file);
      if (result !== undefined) this.file = result;
      return this.file;
    }
  }

  const PICTURE: ChatRequest = {
    messages: [
      {
        role: 'user',
        content: [{ type: 'image', mimeType: 'image/png', data: 'test-only-image' }],
      },
    ],
  };

  async function askWithAPicture(switchVisionOff: boolean) {
    let current = SettingsSchema.parse({
      ai: { ...AZURE_AI, llmProviders: [{ ...OLLAMA, tools: true, vision: true }] },
    });
    const asked: string[] = [];
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const registry = createRegistry({
      settings: () => current,
      keys: { get: (name) => (name === 'openai' ? 'azure-key' : null) },
      env: {},
      logger,
      fetch: (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        asked.push(url);
        if (url.startsWith('http://localhost:11434/')) {
          // The user turns the picture ability of Azure off while the model on this PC is being asked, and it fails.
          if (switchVisionOff) {
            current = SettingsSchema.parse({
              ...current,
              ai: { ...current.ai, azureVision: false },
            });
          }
          return Promise.resolve(new Response('unavailable', { status: 503 }));
        }
        return Promise.resolve(
          new Response(
            `data: ${JSON.stringify({ choices: [{ delta: { content: 'Seen' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
          ),
        );
      },
    });
    const runner = createChatRunner({
      registry,
      meter: new UsageMeter({ store: new MemoryStore(), limitUsd: () => null }),
      settings: () => current,
      logger,
    });
    const events: RunEvent[] = [];
    let failure: unknown = null;
    try {
      for await (const event of runner.run(PICTURE, new AbortController().signal, {
        needs: ['vision'],
      })) {
        events.push(event);
      }
    } catch (error) {
      failure = error;
    }
    return { asked, events, failure };
  }

  it('is not sent the picture: nothing is sent to a deployment that was marked unable to receive it', async () => {
    const { asked, events, failure } = await askWithAPicture(true);
    expect(asked).toEqual(['http://localhost:11434/v1/chat/completions']);
    expect(events.some((event) => event.type === 'text')).toBe(false);
    expect(failure).toBeInstanceOf(AiError);
  });

  it('is only a matter of that setting: with it left on, the same failure does fall over to Azure', async () => {
    const { asked, events } = await askWithAPicture(false);
    expect(asked).toEqual([
      'http://localhost:11434/v1/chat/completions',
      'https://contoso.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21',
    ]);
    expect(events).toContainEqual({ type: 'text', delta: 'Seen' });
  });
});

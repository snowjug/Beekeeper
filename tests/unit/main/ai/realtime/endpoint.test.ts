/**
 * Where a live conversation goes (LV-02): the address, the headers and whether it stays on this PC, from the settings and
 * the keys. A key goes only to the address it was entered for, which the key store holds to (keyBinding.ts).
 */
import { describe, expect, it } from 'vitest';
import { liveDestination } from '@main/ai/realtime/endpoint';
import type { SecretName } from '@main/services/secureKeys';
import { LlmProviderSchema } from '@shared/ai/settings';

const openai = LlmProviderSchema.parse({
  id: 'openai',
  label: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-x',
});
const local = LlmProviderSchema.parse({
  id: 'local',
  label: 'This PC',
  baseUrl: 'http://localhost:8080/v1/',
  model: 'voice',
});

function deps(
  options: {
    keys?: Partial<Record<SecretName, string>>;
    providers?: (typeof openai)[];
    azure?: string;
    env?: string;
  } = {},
) {
  const keys = options.keys ?? {};
  return {
    ai: {
      llmProviders: options.providers ?? [openai, local],
      openAiEndpoint: options.azure ?? '',
    },
    keys: { get: (name: SecretName) => keys[name] ?? null },
    env: { openAiEndpoint: options.env },
  };
}

describe('where a live conversation goes', () => {
  it('goes to the realtime address of a provider of the user, with its key', () => {
    expect(
      liveDestination(
        { service: 'openai', model: ' gpt-realtime ' },
        deps({ keys: { 'llm:openai': 'sk-1' } }),
      ),
    ).toEqual({
      ok: true,
      url: 'wss://api.openai.com/v1/realtime?model=gpt-realtime',
      headers: { Authorization: 'Bearer sk-1' },
      local: false,
      host: 'api.openai.com',
      origin: 'https://api.openai.com',
    });
  });

  it('stays on this PC for a provider there, which needs no key', () => {
    expect(liveDestination({ service: 'local', model: 'voice' }, deps())).toEqual({
      ok: true,
      url: 'ws://localhost:8080/v1/realtime?model=voice',
      headers: {},
      local: true,
      host: 'localhost:8080',
      origin: 'http://localhost:8080',
    });
  });

  it('goes to the Azure resource of the chat, with the api-key header', () => {
    expect(
      liveDestination(
        { service: 'azure', model: 'my-realtime' },
        deps({ azure: 'https://my.openai.azure.com/', keys: { openai: 'az' } }),
      ),
    ).toEqual({
      ok: true,
      url: 'wss://my.openai.azure.com/openai/v1/realtime?model=my-realtime',
      headers: { 'api-key': 'az' },
      local: false,
      host: 'my.openai.azure.com',
      origin: 'https://my.openai.azure.com',
    });
  });

  it('takes the Azure address of the environment when none is typed', () => {
    const found = liveDestination(
      { service: 'azure', model: 'd' },
      deps({ env: 'https://env.openai.azure.com', keys: { openai: 'az' } }),
    );
    expect(found.ok && found.host).toBe('env.openai.azure.com');
  });

  it.each([
    ['no service chosen', { service: '', model: 'm' }, {}, 'no-service'],
    ['a provider that is not there', { service: 'gone', model: 'm' }, {}, 'no-service'],
    [
      'a provider that is switched off',
      { service: 'openai', model: 'm' },
      { providers: [{ ...openai, enabled: false }] },
      'no-service',
    ],
    ['no model', { service: 'local', model: '   ' }, {}, 'no-model'],
    ['a model with a space', { service: 'local', model: 'a b' }, {}, 'no-model'],
    [
      'a model of more than 128 letters',
      { service: 'local', model: 'a'.repeat(129) },
      {},
      'no-model',
    ],
    ['no key for a cloud provider', { service: 'openai', model: 'm' }, {}, 'no-key'],
    [
      'no key for Azure',
      { service: 'azure', model: 'm' },
      { azure: 'https://a.example' },
      'no-key',
    ],
    [
      'no Azure address',
      { service: 'azure', model: 'm' },
      { keys: { openai: 'k' } },
      'bad-address',
    ],
    [
      'an Azure address on plain http',
      { service: 'azure', model: 'm' },
      { azure: 'http://localhost:1', keys: { openai: 'k' } },
      'bad-address',
    ],
    [
      'a provider address that is not https and not this PC',
      { service: 'openai', model: 'm' },
      { providers: [{ ...openai, baseUrl: 'http://example.com/v1' }] },
      'bad-address',
    ],
  ])('refuses %s', (_name, choice, options, reason) => {
    expect(liveDestination(choice, deps(options))).toEqual({ ok: false, reason });
  });

  it('writes a model with a slash into the query and nowhere else', () => {
    const found = liveDestination({ service: 'local', model: 'org/voice&x=1' }, deps());
    expect(found.ok && found.url).toBe('ws://localhost:8080/v1/realtime?model=org%2Fvoice%26x%3D1');
  });
});

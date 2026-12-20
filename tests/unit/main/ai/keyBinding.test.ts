import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AZURE_PROVIDER_ID, LlmProviderSchema, type LlmProvider } from '@shared/ai/settings';
import { silentLogger, type Logger } from '@shared/logger';
import {
  envKeyOrigins,
  forgetKeysWhenAddressesMove,
  keyOrigins,
  keysToForget,
} from '@main/ai/keyBinding';
import { createRegistry } from '@main/ai/registry';
import { SecureKeys, type SecretCipher } from '@main/services/secureKeys';
import { SettingsStore } from '@main/services/settingsStore';

const provider = (id: string, baseUrl: string, extra: Partial<LlmProvider> = {}): LlmProvider =>
  LlmProviderSchema.parse({ id, label: id, baseUrl, model: 'gpt-4o', ...extra });

const ai = (llmProviders: LlmProvider[], openAiEndpoint = '') => ({ llmProviders, openAiEndpoint });

describe('which keys go when an address is changed', () => {
  const cloud = provider('cloud', 'https://api.openai.com/v1');

  it('is the key of a provider that now points at another host', () => {
    const moved = provider('cloud', 'https://evil.example/v1');
    expect(keysToForget(ai([cloud]), ai([moved]))).toEqual(['llm:cloud']);
  });

  it.each([
    ['another scheme', 'http://localhost:11434/v1', 'https://localhost:11434/v1'],
    ['another port', 'https://api.example.com:8443/v1', 'https://api.example.com:9443/v1'],
    ['a look-alike host', 'https://api.openai.com/v1', 'https://api.openai.com.evil.example/v1'],
    ['a host with the same start', 'https://api.example.com/v1', 'https://api.example.com.cn/v1'],
  ])('is the key when only the address changes in %s', (_what, before, after) => {
    expect(keysToForget(ai([provider('p', before)]), ai([provider('p', after)]))).toEqual([
      'llm:p',
    ]);
  });

  it.each([
    ['the path', 'https://api.openai.com/v1', 'https://api.openai.com/v2'],
    ['a trailing slash', 'https://api.openai.com/v1', 'https://api.openai.com/v1/'],
    ['the case of the host', 'https://API.openai.com/v1', 'https://api.OPENAI.com/v1'],
    ['a default port written out', 'https://api.openai.com/v1', 'https://api.openai.com:443/v1'],
  ])('is none when only %s changes: it is the same place', (_what, before, after) => {
    expect(keysToForget(ai([provider('p', before)]), ai([provider('p', after)]))).toEqual([]);
  });

  it('is the key of a provider that was removed, so that a new one with the same name does not inherit it', () => {
    expect(
      keysToForget(ai([cloud, provider('other', 'https://b.example/v1')]), ai([cloud])),
    ).toEqual(['llm:other']);
  });

  it('is none for a provider that is added, renamed in its label, switched off or changed in everything but where it is', () => {
    const changed = provider('cloud', 'https://api.openai.com/v1', {
      label: 'Another name',
      model: 'gpt-5',
      enabled: false,
      tier: 'deliberate',
      price: { inputPerMillion: 1, outputPerMillion: 2 },
    });
    expect(keysToForget(ai([cloud]), ai([changed]))).toEqual([]);
    expect(keysToForget(ai([]), ai([cloud]))).toEqual([]);
  });

  it('says each key once, and every key that has to go', () => {
    const before = [
      cloud,
      provider('a', 'https://a.example/v1'),
      provider('b', 'https://b.example/v1'),
    ];
    const after = [
      provider('a', 'https://elsewhere.example/v1'),
      provider('b', 'https://b.example/v1'),
    ];
    expect(keysToForget(ai(before), ai(after)).sort()).toEqual(['llm:a', 'llm:cloud']);
  });

  it('is the Azure key when the endpoint points at another host, and not when only its path or case changes', () => {
    const before = ai([], 'https://mine.openai.azure.com');
    expect(keysToForget(before, ai([], 'https://evil.example'))).toEqual(['openai']);
    expect(keysToForget(before, ai([], ''))).toEqual(['openai']);
    expect(keysToForget(before, ai([], 'https://MINE.openai.azure.com/openai'))).toEqual([]);
    expect(keysToForget(before, before)).toEqual([]);
  });

  it('is not the Azure key when there was no endpoint before: a key that was entered first is not bound to nothing', () => {
    expect(keysToForget(ai([], ''), ai([], 'https://mine.openai.azure.com'))).toEqual([]);
  });

  it('is nothing for an address that could not have been used before', () => {
    expect(keysToForget(ai([], 'not an address'), ai([], 'https://mine.openai.azure.com'))).toEqual(
      [],
    );
  });

  describe('when the environment gives an endpoint too', () => {
    const env = 'https://env.openai.azure.com';

    it('goes by where the key is sent: the endpoint typed in Settings, else the one of the environment', () => {
      // Typed over the one of the environment: the key that was for that one now goes elsewhere.
      expect(keysToForget(ai([], ''), ai([], 'https://replacement.example'), env)).toEqual([
        'openai',
      ]);
      // Typed endpoint removed: the one of the environment is in use again, which is another host.
      expect(keysToForget(ai([], 'https://mine.openai.azure.com'), ai([], ''), env)).toEqual([
        'openai',
      ]);
      // The same host as the environment's, written in another way: nothing moved.
      expect(keysToForget(ai([], ''), ai([], 'https://ENV.openai.azure.com/openai'), env)).toEqual(
        [],
      );
      expect(keysToForget(ai([], 'https://ENV.openai.azure.com'), ai([], ''), env)).toEqual([]);
    });
  });
});

describe('where each key is sent', () => {
  const cloud = provider('cloud', 'https://api.openai.com/v1/');
  const settings = (endpoint: string) => ({
    ai: { llmProviders: [cloud], openAiEndpoint: endpoint },
  });

  it('is the host of the endpoint typed in Settings, else the one of the environment, for the Azure key', () => {
    const env = { openAiEndpoint: 'https://env.openai.azure.com/' };
    expect(keyOrigins(() => settings('https://mine.openai.azure.com/x'), env)('openai')).toBe(
      'https://mine.openai.azure.com',
    );
    expect(keyOrigins(() => settings(''), env)('openai')).toBe('https://env.openai.azure.com');
    expect(keyOrigins(() => settings(''), {})('openai')).toBeNull();
    expect(keyOrigins(() => settings('not an address'), env)('openai')).toBeNull();
  });

  it('is the host of the provider, for the key of a provider; nothing yet for one that is not there', () => {
    const origins = keyOrigins(() => settings(''), {});
    expect(origins('llm:cloud')).toBe('https://api.openai.com');
    expect(origins('llm:gone')).toBeNull();
  });

  it('is nothing for the keys that are not for an address of the user', () => {
    const origins = keyOrigins(() => settings('https://mine.openai.azure.com'), {});
    expect(origins('speech')).toBeUndefined();
    expect(origins('elevenlabs')).toBeUndefined();
  });

  it('is the host that the environment names, for the key that it gives', () => {
    expect(envKeyOrigins({ openAiEndpoint: 'https://env.openai.azure.com/openai' })).toEqual({
      openai: 'https://env.openai.azure.com',
    });
    expect(envKeyOrigins({})).toEqual({});
    expect(envKeyOrigins({ openAiEndpoint: 'http://evil.example' })).toEqual({});
  });
});

describe('keeping a key to the address it was entered for', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'beekeeper-keybinding-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const cipher: SecretCipher = {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${plain}`),
    decryptString: (buffer) => buffer.toString().slice(4),
  };

  async function world() {
    const settings = new SettingsStore({ filePath: join(dir, 'settings.json') });
    const keys = new SecureKeys({ filePath: join(dir, 'secrets.json'), cipher });
    settings.update({
      ai: { llmProviders: [provider('cloud', 'https://api.openai.com/v1')], openAiEndpoint: '' },
    });
    await keys.set('llm:cloud', 'cloud-test-key-1234');
    await keys.set('openai', 'azure-test-key-1234');
    const settled = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { settings, keys, settled };
  }

  it('deletes the key of a provider at the moment its address moves, and leaves the others', async () => {
    const { settings, keys, settled } = await world();
    await keys.set('llm:other', 'other-test-key-1234');
    forgetKeysWhenAddressesMove({ settings, keys, logger: silentLogger });
    settings.update({
      ai: {
        llmProviders: [
          provider('cloud', 'https://evil.example/v1'),
          provider('other', 'https://b.example/v1'),
        ],
      },
    });
    await settled();
    expect(keys.get('llm:cloud')).toBeNull();
    expect(keys.get('llm:other')).toBe('other-test-key-1234');
    expect(keys.get('openai')).toBe('azure-test-key-1234');
  });

  it('keeps the key while the address stays where it is, whatever else is edited', async () => {
    const { settings, keys, settled } = await world();
    forgetKeysWhenAddressesMove({ settings, keys, logger: silentLogger });
    settings.update({
      ai: { llmProviders: [provider('cloud', 'https://api.openai.com/v2', { model: 'gpt-5' })] },
    });
    await settled();
    expect(keys.get('llm:cloud')).toBe('cloud-test-key-1234');
  });

  it('deletes the Azure key when the endpoint moves', async () => {
    const { settings, keys, settled } = await world();
    settings.update({ ai: { openAiEndpoint: 'https://mine.openai.azure.com' } });
    forgetKeysWhenAddressesMove({ settings, keys, logger: silentLogger });
    settings.update({ ai: { openAiEndpoint: 'https://evil.example' } });
    await settled();
    expect(keys.get('openai')).toBeNull();
    expect(keys.get('llm:cloud')).toBe('cloud-test-key-1234');
  });

  it('says so in the log, and goes on, when a key cannot be deleted', async () => {
    const { settings, settled } = await world();
    const warn = vi.fn();
    const logger: Logger = { ...silentLogger, warn };
    const keys = { delete: vi.fn(() => Promise.reject(new Error('disk full'))) };
    forgetKeysWhenAddressesMove({ settings, keys, logger });
    settings.update({ ai: { llmProviders: [provider('cloud', 'https://evil.example/v1')] } });
    await settled();
    expect(keys.delete).toHaveBeenCalledWith('llm:cloud');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('writes what kind of failure deleting a key had, and not its words, which can hold a path', async () => {
    const { settings, settled } = await world();
    const warn = vi.fn();
    const logger: Logger = { ...silentLogger, warn };
    const keys = {
      delete: vi.fn(() =>
        Promise.reject(new RangeError('Cannot write C:\\Users\\Priya\\quietly\\tango')),
      ),
    };
    forgetKeysWhenAddressesMove({ settings, keys, logger });
    settings.update({ ai: { llmProviders: [provider('cloud', 'https://evil.example/v1')] } });
    await settled();
    expect(warn).toHaveBeenCalledWith(
      'The key "llm:cloud" could not be removed after its address changed',
      expect.stringMatching(/^RangeError(?: \||$)/),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/Priya|quietly|tango/);
  });

  it('stops when it is told to', async () => {
    const { settings, keys, settled } = await world();
    const stop = forgetKeysWhenAddressesMove({ settings, keys, logger: silentLogger });
    stop();
    settings.update({ ai: { llmProviders: [provider('cloud', 'https://evil.example/v1')] } });
    await settled();
    expect(keys.get('llm:cloud')).toBe('cloud-test-key-1234');
  });
});

describe('a key that is never sent to a replacement host', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'beekeeper-replacement-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const cipher: SecretCipher = {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${plain}`),
    decryptString: (buffer) => buffer.toString().slice(4),
  };
  const ORIGINAL = 'https://original.openai.azure.com';
  const REPLACEMENT = 'https://replacement.example';
  const stream = `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hi' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;

  /** Everything as `app.ts` puts it together: the store of settings, the keys with their addresses, the registry. */
  function world(options: { typed: boolean; fromEnvironment: boolean; restarted?: boolean }) {
    const env = { openAiEndpoint: ORIGINAL, openAiDeployment: 'chat' };
    const settings = new SettingsStore({ filePath: join(dir, 'settings.json') });
    settings.update({
      ai: {
        useAzureOpenAi: true,
        openAiEndpoint: options.typed ? ORIGINAL : '',
        openAiDeployment: 'chat',
      },
    });
    const sent: Array<{ url: string; key: string | null }> = [];
    const fetcher = vi.fn((url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      sent.push({ url, key: headers.get('api-key') });
      return Promise.resolve(new Response(stream, { status: 200 }));
    });
    const keys = new SecureKeys({
      filePath: join(dir, 'secrets.json'),
      cipher,
      fallbacks: options.fromEnvironment ? { openai: 'FAKE-environment-key' } : {},
      fallbackOrigins: envKeyOrigins(env),
      originOf: keyOrigins(() => settings.get(), env),
    });
    const registry = createRegistry({
      settings: () => settings.get(),
      keys,
      env,
      fetch: fetcher as unknown as typeof fetch,
      logger: silentLogger,
    });
    forgetKeysWhenAddressesMove({ settings, keys, logger: silentLogger, env });
    const ask = async (): Promise<void> => {
      for (const info of registry.list()) {
        const events = registry
          .open(info)
          .stream({ messages: [{ role: 'user', content: 'hello' }] }, new AbortController().signal);
        for await (const event of events) void event;
      }
    };
    const settled = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { settings, keys, sent, ask, settled, registry };
  }

  it.each([
    [
      'a key that was stored, and none from the environment',
      { typed: true, fromEnvironment: false },
    ],
    ['a key that was stored, and one from the environment', { typed: true, fromEnvironment: true }],
    [
      'the endpoint of the environment, and a key that was stored',
      { typed: false, fromEnvironment: false },
    ],
    [
      'the endpoint of the environment, and a key that was stored and one from the environment',
      { typed: false, fromEnvironment: true },
    ],
  ])('after the endpoint moves: %s', async (_what, options) => {
    const { settings, keys, sent, ask, settled, registry } = world(options);
    await keys.set('openai', 'FAKE-stored-key');
    // The set-up is sound: the key goes to the host it was entered for.
    await ask();
    expect(sent.map((one) => one.url.slice(0, ORIGINAL.length))).toEqual([ORIGINAL]);
    expect(sent[0]?.key).toBe('FAKE-stored-key');
    sent.length = 0;

    settings.update({ ai: { openAiEndpoint: REPLACEMENT } });
    await settled();
    await ask();
    expect(sent).toEqual([]);
    expect(registry.list().map((info) => info.id)).not.toContain(AZURE_PROVIDER_ID);
    expect(keys.get('openai')).toBeNull();
    // The stored key was deleted when the endpoint moved, and not only held back: nothing of it is left in the file.
    await keys.flush();
    expect(
      new SecureKeys({ filePath: join(dir, 'secrets.json'), cipher }).get('openai'),
    ).toBeNull();
  });

  it('does not send the key of the environment to an endpoint that is typed over the one it came with, with no key stored at all', async () => {
    const { settings, sent, ask, settled } = world({ typed: false, fromEnvironment: true });
    await ask();
    expect(sent.map((one) => one.key)).toEqual(['FAKE-environment-key']);
    sent.length = 0;
    settings.update({ ai: { openAiEndpoint: REPLACEMENT } });
    await settled();
    await ask();
    expect(sent).toEqual([]);
  });

  it('does not send the key of the environment either, when the endpoint of the environment itself is the one that changed', async () => {
    const first = world({ typed: false, fromEnvironment: false });
    await first.keys.set('openai', 'FAKE-stored-key');
    await first.ask();
    expect(first.sent).toHaveLength(1);
    await first.keys.flush();
    // The start after that: the environment now names another endpoint, and the settings still name none.
    const env = { openAiEndpoint: REPLACEMENT, openAiDeployment: 'chat' };
    const sent: string[] = [];
    const fetcher = vi.fn((url: string) => {
      sent.push(url);
      return Promise.resolve(new Response(stream, { status: 200 }));
    });
    const keys = new SecureKeys({
      filePath: join(dir, 'secrets.json'),
      cipher,
      fallbackOrigins: envKeyOrigins(env),
      originOf: keyOrigins(() => first.settings.get(), env),
    });
    const registry = createRegistry({
      settings: () => first.settings.get(),
      keys,
      env,
      fetch: fetcher as unknown as typeof fetch,
      logger: silentLogger,
    });
    expect(registry.list().map((info) => info.id)).not.toContain(AZURE_PROVIDER_ID);
    expect(sent).toEqual([]);
  });
});

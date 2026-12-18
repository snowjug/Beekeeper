import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmProviderSchema, type LlmProvider } from '@shared/ai/settings';
import { silentLogger, type Logger } from '@shared/logger';
import { forgetKeysWhenAddressesMove, keysToForget } from '@main/ai/keyBinding';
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

  it('stops when it is told to', async () => {
    const { settings, keys, settled } = await world();
    const stop = forgetKeysWhenAddressesMove({ settings, keys, logger: silentLogger });
    stop();
    settings.update({ ai: { llmProviders: [provider('cloud', 'https://evil.example/v1')] } });
    await settled();
    expect(keys.get('llm:cloud')).toBe('cloud-test-key-1234');
  });
});

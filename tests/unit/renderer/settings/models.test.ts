import { describe, expect, it } from 'vitest';
import { AZURE_PROVIDER_ID, LlmProviderSchema, MAX_LLM_PROVIDERS } from '@shared/ai/settings';
import {
  canAddProvider,
  formatPrice,
  newProviderId,
  parsePrice,
  placeOf,
  PROVIDER_PRESETS,
  providerFromPreset,
  validateProviderField,
  whatIsMissing,
} from '@renderer/settings/lib/models';

const ID_SHAPE = /^[a-z0-9][a-z0-9-]{0,30}$/;

describe('the id of a new model', () => {
  it('is made of the name: lower case, letters and digits, dashes between words', () => {
    expect(newProviderId('Ollama', new Set())).toBe('ollama');
    expect(newProviderId('  My  Home Server! ', new Set())).toBe('my-home-server');
    expect(newProviderId('LM Studio (on this PC)', new Set())).toBe('lm-studio-on-this-pc');
  });

  it('is never one that is taken, nor the one of the Azure deployment', () => {
    expect(newProviderId('Ollama', new Set(['ollama']))).toBe('ollama-2');
    expect(newProviderId('Ollama', new Set(['ollama', 'ollama-2']))).toBe('ollama-3');
    expect(newProviderId('Azure', new Set())).toBe('azure-2');
    expect(newProviderId(AZURE_PROVIDER_ID, new Set())).not.toBe(AZURE_PROVIDER_ID);
  });

  it('is "model" when the name has nothing a name can be made of', () => {
    expect(newProviderId('', new Set())).toBe('model');
    expect(newProviderId('   ', new Set())).toBe('model');
    expect(newProviderId('!!!', new Set())).toBe('model');
    expect(newProviderId('日本語', new Set())).toBe('model');
    expect(newProviderId('!!!', new Set(['model']))).toBe('model-2');
  });

  it('always has the shape the settings accept, however long or odd the name is', () => {
    const taken = new Set<string>();
    for (const name of [
      'a'.repeat(200),
      `${'word '.repeat(30)}`,
      '-leading-dash',
      'trailing-dash---',
      'UPPER lower 123',
      'x',
    ]) {
      const id = newProviderId(name, taken);
      expect(id, name).toMatch(ID_SHAPE);
      expect(taken.has(id), name).toBe(false);
      taken.add(id);
    }
    // Many of the same name keep getting new ids of the right shape.
    const long = 'b'.repeat(40);
    const ids = new Set<string>();
    for (let i = 0; i < 12; i += 1) {
      const id = newProviderId(long, ids);
      expect(id).toMatch(ID_SHAPE);
      ids.add(id);
    }
    expect(ids.size).toBe(12);
  });
});

describe('a model made from a preset', () => {
  it('is a valid provider for every preset, switched off until it has been checked', () => {
    for (const preset of PROVIDER_PRESETS) {
      const provider = providerFromPreset(preset, '', []);
      expect(LlmProviderSchema.safeParse(provider).success, preset.key).toBe(true);
      expect(provider.enabled, preset.key).toBe(false);
      expect(provider.baseUrl).toBe(preset.baseUrl);
      expect(provider.model).toBe(preset.model);
      expect(provider.price).toBeNull();
    }
  });

  it('takes the name it was given, trimmed and cut to what is allowed, or the name of the preset', () => {
    const [ollama] = PROVIDER_PRESETS;
    if (ollama === undefined) throw new Error('presets expected');
    expect(providerFromPreset(ollama, '  My Ollama  ', []).label).toBe('My Ollama');
    expect(providerFromPreset(ollama, '', []).label).toBe('Ollama');
    expect(providerFromPreset(ollama, 'x'.repeat(100), []).label).toHaveLength(60);
  });

  it('gets an id of its own when the same kind is added again', () => {
    const [ollama] = PROVIDER_PRESETS;
    if (ollama === undefined) throw new Error('presets expected');
    const first = providerFromPreset(ollama, '', []);
    const second = providerFromPreset(ollama, '', [first]);
    expect([first.id, second.id]).toEqual(['ollama', 'ollama-2']);
  });

  it('puts the models on this PC at the front, and describes each by where its questions go', () => {
    expect(PROVIDER_PRESETS.map((preset) => preset.key)).toEqual([
      'ollama',
      'lmstudio',
      'openai',
      'other',
    ]);
    expect(placeOf({ baseUrl: PROVIDER_PRESETS[0]?.baseUrl ?? '', model: 'llama3.2' })).toBe(
      'this-pc',
    );
    expect(placeOf({ baseUrl: PROVIDER_PRESETS[1]?.baseUrl ?? '', model: '' })).toBe('this-pc');
    expect(placeOf({ baseUrl: PROVIDER_PRESETS[2]?.baseUrl ?? '', model: '' })).toBe('cloud');
    expect(placeOf({ baseUrl: PROVIDER_PRESETS[3]?.baseUrl ?? '', model: '' })).toBe('cloud');
  });

  it('describes as in the cloud a model that the Ollama of this PC only passes on there', () => {
    const baseUrl = PROVIDER_PRESETS[0]?.baseUrl ?? '';
    expect(placeOf({ baseUrl, model: 'deepseek-v3.1:671b-cloud' })).toBe('cloud');
    expect(whatIsMissing({ baseUrl, enabled: true }, null)).toBeNull();
  });
});

describe('how many models may be added', () => {
  it('stops at the number the settings allow', () => {
    expect(canAddProvider(0)).toBe(true);
    expect(canAddProvider(MAX_LLM_PROVIDERS - 1)).toBe(true);
    expect(canAddProvider(MAX_LLM_PROVIDERS)).toBe(false);
  });
});

describe('what a field may hold', () => {
  it.each([
    ['label', 'Ollama'],
    ['baseUrl', 'http://localhost:11434/v1'],
    ['baseUrl', 'https://api.openai.com/v1'],
    ['model', 'llama3.2:latest'],
    ['model', 'meta-llama/Llama-3.1-8B-Instruct'],
  ] as const)('accepts %s "%s"', (field, value) => {
    expect(validateProviderField(field, value)).toBeNull();
  });

  it.each([
    ['label', ''],
    ['label', 'x'.repeat(61)],
    ['baseUrl', 'http://api.example.com/v1'],
    ['baseUrl', 'https://user:pw@api.example.com/v1'],
    ['baseUrl', 'api.openai.com'],
    ['baseUrl', ''],
    ['model', ''],
    ['model', 'two words'],
    ['model', '-starts-with-dash'],
  ] as const)('refuses %s "%s", in words that say what to do', (field, value) => {
    const problem = validateProviderField(field, value);
    expect(problem).not.toBeNull();
    expect(problem).not.toBe('');
  });

  it('explains an address that is not allowed with an example that is', () => {
    expect(validateProviderField('baseUrl', 'http://example.com')).toMatch(
      /http:\/\/localhost:11434\/v1/,
    );
  });
});

describe('the price of a model', () => {
  it.each([
    ['0.15 / 0.60', { inputPerMillion: 0.15, outputPerMillion: 0.6 }],
    ['0.15, 0.6', { inputPerMillion: 0.15, outputPerMillion: 0.6 }],
    ['2.5/10', { inputPerMillion: 2.5, outputPerMillion: 10 }],
    ['  5 ; 15  ', { inputPerMillion: 5, outputPerMillion: 15 }],
    ['0 / 0', { inputPerMillion: 0, outputPerMillion: 0 }],
  ])('reads "%s"', (text, price) => {
    expect(parsePrice(text)).toEqual({ ok: true, price });
  });

  it('is not known when nothing is written', () => {
    expect(parsePrice('')).toEqual({ ok: true, price: null });
    expect(parsePrice('   ')).toEqual({ ok: true, price: null });
  });

  it.each([
    'abc',
    '1',
    '1 / 2 / 3',
    '-1 / 2',
    '1e3 / 2',
    '1 / ',
    ' / 2',
    '$1 / $2',
    '1,5 / 2',
    '10001 / 1',
  ])('refuses "%s" and says how to write it', (text) => {
    const result = parsePrice(text);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/for example 0\.15 \/ 0\.60/);
  });

  it('is written back the way it can be read again', () => {
    expect(formatPrice(null)).toBe('');
    for (const text of ['0.15 / 0.6', '2.5 / 10', '0 / 0']) {
      const parsed = parsePrice(text);
      if (!parsed.ok) throw new Error(text);
      expect(formatPrice(parsed.price)).toBe(text);
    }
  });
});

describe('what is missing before a model can be used', () => {
  const cloud = { baseUrl: 'https://api.openai.com/v1' };
  const local = { baseUrl: 'http://localhost:11434/v1' };

  it('is the key, first, for a model in the cloud, even while it is switched off', () => {
    expect(whatIsMissing({ ...cloud, enabled: true }, null)).toMatchObject({ tone: 'warning' });
    expect(whatIsMissing({ ...cloud, enabled: false }, null)).toMatchObject({ tone: 'warning' });
    expect(whatIsMissing({ ...cloud, enabled: true }, null)?.text).toMatch(/needs your key/);
  });

  it('is the switch, once there is a key, or when the model is on this PC', () => {
    expect(whatIsMissing({ ...cloud, enabled: false }, '••••1a2b')).toMatchObject({ tone: 'info' });
    expect(whatIsMissing({ ...local, enabled: false }, null)).toMatchObject({ tone: 'info' });
    expect(whatIsMissing({ ...local, enabled: false }, null)?.text).toMatch(/switched off/);
  });

  it('names the steps in the order that the card lets them be done: it is switched on before it is tested, as the test needs it on', () => {
    for (const [place, key] of [
      [local, null],
      [cloud, '••••1a2b'],
    ] as const) {
      expect(whatIsMissing({ ...place, enabled: false }, key)?.text).toBe(
        'It is switched off. Check the address and the model name, switch it on, then press Test connection.',
      );
    }
  });

  it('is nothing when it is on and has what it needs: a server on this PC needs no key', () => {
    expect(whatIsMissing({ ...cloud, enabled: true }, '••••1a2b')).toBeNull();
    expect(whatIsMissing({ ...local, enabled: true }, null)).toBeNull();
  });
});

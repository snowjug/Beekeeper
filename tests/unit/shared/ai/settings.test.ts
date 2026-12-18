import { describe, expect, it } from 'vitest';
import {
  AZURE_PROVIDER_ID,
  LLM_KEY_PATTERN,
  LlmProviderSchema,
  MAX_LLM_PROVIDERS,
  llmKeyName,
} from '@shared/ai/settings';
import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  parseStoredSettings,
  SettingsPatchSchema,
  SettingsSchema,
} from '@shared/settings';

const OLLAMA = {
  id: 'ollama',
  label: 'Ollama llama3.2',
  baseUrl: 'http://localhost:11434/v1',
  model: 'llama3.2',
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

describe('a language-model provider in the settings', () => {
  it('needs an id, a name, an address and a model, and fills in the rest', () => {
    expect(LlmProviderSchema.parse(OLLAMA)).toEqual({
      ...OLLAMA,
      tier: 'balanced',
      tools: true,
      vision: false,
      price: null,
      enabled: true,
    });
  });

  it.each([
    ['an address without https that is not on this PC', { baseUrl: 'http://api.example.com/v1' }],
    ['a password in the address', { baseUrl: 'https://user:pw@api.example.com/v1' }],
    ['no address', { baseUrl: '' }],
    ['the id of the Azure deployment', { id: AZURE_PROVIDER_ID }],
    ['an id with capital letters', { id: 'MyServer' }],
    ['an id with a space', { id: 'my server' }],
    ['an id that is too long', { id: 'a'.repeat(32) }],
    ['no name', { label: '   ' }],
    ['a name that is too long', { label: 'x'.repeat(61) }],
    ['a model name with spaces', { model: 'llama 3' }],
    ['no model', { model: '' }],
    ['a tier that does not exist', { tier: 'turbo' }],
    ['a negative price', { price: { inputPerMillion: -1, outputPerMillion: 1 } }],
    [
      'a price that is not a number',
      { price: { inputPerMillion: Number.NaN, outputPerMillion: 1 } },
    ],
    ['a price with a part missing', { price: { inputPerMillion: 1 } }],
  ])('refuses %s', (_name, change) => {
    expect(LlmProviderSchema.safeParse({ ...OLLAMA, ...change }).success).toBe(false);
  });

  it.each([
    'llama3.2:latest',
    'meta-llama/Llama-3.1-8B-Instruct',
    'gpt-4o-mini',
    'qwen2.5-coder:7b',
    'org/model@v2',
  ])('accepts the model name %s', (model) => {
    expect(LlmProviderSchema.safeParse({ ...OLLAMA, model }).success).toBe(true);
  });

  it('names the key of a provider so that only provider ids can reach it', () => {
    expect(llmKeyName('ollama')).toBe('llm:ollama');
    expect(LLM_KEY_PATTERN.test(llmKeyName('ollama'))).toBe(true);
    for (const bad of ['llm:', 'llm:A', 'llm:-x', 'llm:a b', 'llm:../x', 'llm:' + 'a'.repeat(32)]) {
      expect(LLM_KEY_PATTERN.test(bad), bad).toBe(false);
    }
  });
});

describe('the AI section with language models', () => {
  it('has nothing set up and nothing changed by default', () => {
    expect(DEFAULT_SETTINGS.ai).toMatchObject({
      useAzureOpenAi: false,
      llmProviders: [],
      answerMode: 'fast',
      preferredFast: '',
      preferredDeliberate: '',
      localOnly: false,
      monthlyLimitUsd: null,
      azureTier: 'balanced',
      azureVision: true,
      azurePrice: null,
    });
  });

  it('loads a settings file written before language models existed, keeping what it had', () => {
    const old = {
      ai: {
        useAzureSpeech: true,
        speechRegion: 'westeurope',
        useAzureOpenAi: true,
        openAiEndpoint: 'https://contoso.openai.azure.com',
        openAiDeployment: 'gpt-4o',
        openAiApiVersion: '2024-10-21',
      },
    };
    const settings = parseStoredSettings(old);
    expect(settings.ai).toMatchObject({ ...old.ai, llmProviders: [], answerMode: 'fast' });
  });

  it('keeps the rest of the AI section when a language-model setting is damaged, by resetting the section', () => {
    const settings = parseStoredSettings({
      ai: { llmProviders: 'nope' },
      voice: { ttsRate: 1.25 },
    });
    expect(settings.ai).toEqual(DEFAULT_SETTINGS.ai);
    expect(settings.voice.ttsRate).toBe(1.25);
  });

  it('takes a patch that adds providers, replacing the list as a whole', () => {
    const patch = SettingsPatchSchema.parse({ ai: { llmProviders: [OLLAMA, OPENAI] } });
    const added = applySettingsPatch(DEFAULT_SETTINGS, patch);
    expect(added.ai.llmProviders.map((provider) => provider.id)).toEqual(['ollama', 'openai']);
    expect(added.ai.llmProviders[1]).toMatchObject({ tier: 'fast', vision: true });

    const removed = applySettingsPatch(
      added,
      SettingsPatchSchema.parse({ ai: { llmProviders: [OPENAI] } }),
    );
    expect(removed.ai.llmProviders.map((provider) => provider.id)).toEqual(['openai']);
  });

  it('takes a patch for the way models are chosen, one setting at a time', () => {
    const patch = SettingsPatchSchema.parse({
      ai: {
        answerMode: 'deliberate',
        localOnly: true,
        monthlyLimitUsd: 25.5,
        preferredFast: 'ollama',
      },
    });
    expect(applySettingsPatch(DEFAULT_SETTINGS, patch).ai).toMatchObject({
      answerMode: 'deliberate',
      localOnly: true,
      monthlyLimitUsd: 25.5,
      preferredFast: 'ollama',
      llmProviders: [],
    });
    expect(
      applySettingsPatch(
        applySettingsPatch(DEFAULT_SETTINGS, patch),
        SettingsPatchSchema.parse({ ai: { monthlyLimitUsd: null } }),
      ).ai.monthlyLimitUsd,
    ).toBeNull();
  });

  it.each([
    ['two providers with the same id', { llmProviders: [OLLAMA, { ...OPENAI, id: 'ollama' }] }],
    ['a provider with a bad address', { llmProviders: [{ ...OLLAMA, baseUrl: 'ftp://x' }] }],
    [
      `more than ${MAX_LLM_PROVIDERS} providers`,
      {
        llmProviders: Array.from({ length: MAX_LLM_PROVIDERS + 1 }, (_, i) => ({
          ...OLLAMA,
          id: `p${i}`,
        })),
      },
    ],
    ['an answer mode that does not exist', { answerMode: 'slow' }],
    ['a negative spending limit', { monthlyLimitUsd: -1 }],
    ['a spending limit that is not a number', { monthlyLimitUsd: 'ten' }],
    ['an absurd spending limit', { monthlyLimitUsd: 1e9 }],
  ])('refuses a patch with %s', (_name, ai) => {
    expect(SettingsPatchSchema.safeParse({ ai }).success).toBe(false);
  });

  it('drops a field that does not exist, so a key typed into a patch never reaches the settings', () => {
    const parsed = SettingsPatchSchema.parse({ ai: { apiKey: 'sk-secret', localOnly: true } });
    expect(parsed.ai).toEqual({ localOnly: true });
    expect(JSON.stringify(applySettingsPatch(DEFAULT_SETTINGS, parsed))).not.toContain('sk-secret');
  });

  it('accepts as many providers as it allows', () => {
    const many = Array.from({ length: MAX_LLM_PROVIDERS }, (_, i) => ({ ...OLLAMA, id: `p${i}` }));
    expect(SettingsSchema.safeParse({ ai: { llmProviders: many } }).success).toBe(true);
  });

  it('never holds a key: nothing that looks like one is part of a provider', () => {
    const parsed = LlmProviderSchema.parse({ ...OLLAMA, apiKey: 'sk-secret' });
    expect(JSON.stringify(parsed)).not.toContain('sk-secret');
  });
});

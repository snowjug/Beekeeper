import { describe, expect, it } from 'vitest';
import { SettingsSchema } from '@shared/settings';
import { buildSettingsView } from '@main/settingsView';
import type { SecretName } from '@main/services/secureKeys';

const OLLAMA = {
  id: 'ollama',
  label: 'Ollama',
  baseUrl: 'http://localhost:11434/v1',
  model: 'llama3.2',
};
const OPENAI = {
  id: 'openai',
  label: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
};

const keysOf = (hints: Partial<Record<SecretName, string>>) => ({
  mask: (name: SecretName) => hints[name] ?? null,
});

describe('the settings as the windows see them', () => {
  it('carry a masked hint of the key of every provider that has one, by provider id', () => {
    const settings = SettingsSchema.parse({ ai: { llmProviders: [OLLAMA, OPENAI] } });
    const view = buildSettingsView(
      settings,
      keysOf({ 'llm:openai': '••••••••1111', speech: '••••9999' }),
    );
    expect(view.secrets).toEqual({
      speechKey: '••••9999',
      openAiKey: null,
      elevenLabsKey: null,
      llmKeys: { openai: '••••••••1111' },
    });
  });

  it('say nothing about the key of a provider that is not in the settings any more', () => {
    const settings = SettingsSchema.parse({ ai: { llmProviders: [OLLAMA] } });
    const view = buildSettingsView(settings, keysOf({ 'llm:openai': '••••1111' }));
    expect(view.secrets.llmKeys).toEqual({});
  });

  it('start with no hints at all', () => {
    const view = buildSettingsView(SettingsSchema.parse({}), keysOf({}));
    expect(view.secrets).toEqual({
      speechKey: null,
      openAiKey: null,
      elevenLabsKey: null,
      llmKeys: {},
    });
  });

  it('are a copy: changing one does not change the settings it was made from', () => {
    const settings = SettingsSchema.parse({ ai: { llmProviders: [OPENAI] } });
    const view = buildSettingsView(settings, keysOf({}));
    view.ai.llmProviders[0]!.label = 'changed';
    expect(settings.ai.llmProviders[0]?.label).toBe('OpenAI');
  });
});

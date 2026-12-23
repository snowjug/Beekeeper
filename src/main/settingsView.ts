import { llmKeyName } from '@shared/ai/settings';
import type { SecretsView, Settings, SettingsView } from '@shared/settings';
import type { SecretName } from './services/secureKeys';

export interface SecretsSource {
  mask: (name: SecretName) => string | null;
}

/** Settings plus masked key hints: raw secrets never leave the main process. */
export function buildSettingsView(settings: Settings, keys: SecretsSource): SettingsView {
  const llmKeys: Record<string, string> = {};
  for (const provider of settings.ai.llmProviders) {
    const hint = keys.mask(llmKeyName(provider.id));
    if (hint !== null) llmKeys[provider.id] = hint;
  }
  const secrets: SecretsView = {
    speechKey: keys.mask('speech'),
    openAiKey: keys.mask('openai'),
    elevenLabsKey: keys.mask('elevenlabs'),
    llmKeys,
  };
  return { ...structuredClone(settings), secrets };
}

import { SettingsSchema, type SettingsView } from '@shared/settings';

/**
 * The settings of somebody who has set everything up: every field that a window other than the settings window does not
 * read, and that is private or sensitive, holds the word "sentinel", so that a test can look for it in what a window got.
 */
export function loadedView(): SettingsView {
  const settings = SettingsSchema.parse({
    general: { weatherLocation: { mode: 'manual', city: 'Sentinelville' } },
    voice: { micDeviceId: 'usb-mic-9', ttsVoiceUri: 'voice-9', wakePhrase: 'hey sentinel phrase' },
    capture: { saveFolder: 'C:\\Users\\sentinel\\Pictures' },
    ai: {
      openAiEndpoint: 'https://sentinel-azure.example.com',
      openAiDeployment: 'sentinel-deployment',
      instructions: 'Sentinel: always answer in French',
      llmProviders: [
        {
          id: 'sentinel',
          label: 'Sentinel',
          baseUrl: 'https://sentinel-llm.example/v1',
          model: 'sentinel-model',
        },
      ],
    },
    guardian: { appRules: [{ app: 'sentinel-app', access: 'allow' }] },
  });
  return {
    ...settings,
    secrets: {
      speechKey: '\u2022\u2022\u2022\u2022sentinel-speech',
      openAiKey: '\u2022\u2022\u2022\u2022sentinel-openai',
      elevenLabsKey: '\u2022\u2022\u2022\u2022sentinel-eleven',
      llmKeys: { sentinel: '\u2022\u2022\u2022\u2022sentinel-llm' },
    },
  };
}

/** What a window other than the settings window must never be given, as words that would show in its JSON. */
export const NEVER_GIVEN: readonly string[] = [
  'sentinel',
  '\u2022',
  'secrets',
  'llmKeys',
  'instructions',
  'baseUrl',
  'appRules',
  'guardian',
];

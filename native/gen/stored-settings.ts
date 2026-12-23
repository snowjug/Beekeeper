/**
 * Settings files as they might be found on disk: the Rust app reads each as `parseStoredSettings` does (the cases are
 * written by generate.mjs from the TypeScript). Add a case when the recovery changes.
 */
export const STORED_SETTINGS: unknown[] = [
  null,
  'not settings',
  [],
  {},
  {
    general: {
      theme: 'dark',
      accent: 'custom',
      accentCustom: 'ABC',
      weatherLocation: { mode: 'manual', city: '  Pune  ' },
    },
    extra: 1,
  },
  { general: { theme: 'purple', accent: 'nope', accentCustom: 'red', units: 'imperial' } },
  { general: { weatherLocation: { city: 'x'.repeat(81) }, units: 'imperial' } },
  { hotkeys: { assistant: 'not a shortcut', capture: 'Alt+Shift+9' } },
  { hotkeys: { assistant: 'Ctrl+Alt+B', unknown: true } },
  { voice: { microphoneAllowed: false, ttsRate: 9 } },
  { voice: { microphoneAllowed: 'no', wakeWord: true } },
  { voice: { wakePhrase: `   okay hive${' '.repeat(90)}`, liveService: `${' '.repeat(50)}azure` } },
  { voice: { wakeWord: true, pushToTalk: true, elevenLabsVoiceId: 'a b' } },
  { dictation: { enabled: false, silenceSeconds: 100 } },
  { capture: { autoSave: false, dismissAfterSeconds: 1.5 } },
  { privacy: { saveHistory: false, keepConversation: 'yes' } },
  {
    ai: {
      llmProviders: [
        { id: 'local', label: 'Local', baseUrl: 'http://localhost:11434/v1', model: 'llama3' },
      ],
    },
  },
  {
    ai: {
      llmProviders: [{ id: 'azure', label: 'Taken', baseUrl: 'https://a.example/v1', model: 'm' }],
      localOnly: true,
    },
  },
  {
    ai: {
      llmProviders: [{ id: 'x', label: 'Plain', baseUrl: 'http://10.0.0.2/v1', model: 'm' }],
      monthlyLimitUsd: 5,
      guardianReviewRequired: true,
      agentMaxSteps: 3,
      agentMaxMinutes: 1000000,
    },
  },
  { ai: { monthlyLimitUsd: 'broken', localOnly: true, agentMaxSteps: 2, useAzureSpeech: 'x' } },
  { ai: { openAiEndpoint: 'http://evil.example.com', useAzureOpenAi: true } },
  { ai: { openAiEndpoint: ' https://me.openai.azure.com/ ', speechRegion: 'EastUS' } },
  { ai: { openAiEndpoint: 'https://user@me.openai.azure.com', azureTier: 'huge' } },
  { guardian: { appRules: [null], readOnly: true } },
  {
    guardian: {
      readOnly: true,
      hideSecrets: true,
      screenAccess: 'deny',
      fileAccess: 'sometimes',
      autonomy: 'suggest',
      appRules: [
        { app: ' keepass ', access: 'never' },
        { app: 'notepad', access: 'allow' },
        { app: 'bad<', access: 'never' },
      ],
    },
  },
  { memory: 7, workflows: { enabled: true }, updates: null, onboarding: { completed: true } },
  // a value that `.catch` replaces does not reset its section
  { ai: { developerTestCommand: 5, developerFolder: 7, agentDeveloper: true } },
  // project folders that may not be one are read as none; the other settings stay
  { ai: { developerFolder: 'relative', localOnly: true } },
  { ai: { developerFolder: 'C:\\Projects\\app', localOnly: true } },
  { ai: { developerFolder: 'C:\\' } },
  { ai: { developerFolder: 'C:\\Users\\me\\.SSH' } },
  { ai: { developerFolder: 'D:\\code\\NUL.txt' } },
  { ai: { developerFolder: 'D:\\PROGRA~1\\app' } },
  { ai: { developerFolder: 'D:\\code\\app.' } },
  { ai: { developerFolder: 'D:\\co\u200bde' } },
  { ai: { developerFolder: 'D:\\com\u00b9\\x' } },
  { ai: { developerFolder: '\\\\server\\share\\app' } },
];

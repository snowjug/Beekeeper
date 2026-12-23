import { describe, expect, it } from 'vitest';
import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  parseStoredSettings,
  SETTINGS_SECTIONS,
  SettingsPatchSchema,
  SettingsSchema,
} from '@shared/settings';

describe('defaults', () => {
  it('match the product spec', () => {
    expect(DEFAULT_SETTINGS.voice.wakeWord).toBe(false);
    expect(DEFAULT_SETTINGS.voice.ttsEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.voice.pushToTalk).toBe(false);
    expect(DEFAULT_SETTINGS.hotkeys).toEqual({
      assistant: 'Ctrl+Shift+Space',
      circle: 'Alt+Shift+C',
      capture: 'Alt+Shift+S',
      dictation: 'Alt+Shift+D',
    });
    expect(DEFAULT_SETTINGS.general.theme).toBe('system');
    expect(DEFAULT_SETTINGS.general.language).toBe('en-US');
    expect(DEFAULT_SETTINGS.onboarding.completed).toBe(false);
    expect(DEFAULT_SETTINGS.ai.useAzureOpenAi).toBe(false);
    expect(DEFAULT_SETTINGS.ai.useAzureSpeech).toBe(false);
    // What Beekeeper keeps of what you tell it to remember is opt-in, and so is its use by a cloud model.
    expect(DEFAULT_SETTINGS.memory).toEqual({
      enabled: false,
      useWithCloud: false,
      learn: false,
      suggestions: false,
    });
  });

  it('are a complete, valid settings object', () => {
    expect(SettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
  });

  it('are listed section by section, so that the checks that go over every section (what a window is given, what can be changed) leave none out', () => {
    expect([...SETTINGS_SECTIONS].sort()).toEqual(Object.keys(SettingsSchema.shape).sort());
  });
});

describe('the switch of the memory', () => {
  it('is off in a settings file that was written before there was one', () => {
    expect(parseStoredSettings({ general: { theme: 'dark' } }).memory).toEqual({
      enabled: false,
      useWithCloud: false,
      learn: false,
      suggestions: false,
    });
  });

  it('is kept as it was written, and is off when what was written is not a switch', () => {
    expect(parseStoredSettings({ memory: { enabled: true } }).memory.enabled).toBe(true);
    expect(parseStoredSettings({ memory: { enabled: 'yes' } }).memory.enabled).toBe(false);
  });

  it('is changed by a patch of the settings window', () => {
    const patch = SettingsPatchSchema.parse({ memory: { enabled: true } });
    expect(applySettingsPatch(DEFAULT_SETTINGS, patch).memory.enabled).toBe(true);
    expect(SettingsPatchSchema.safeParse({ memory: { enabled: 1 } }).success).toBe(false);
  });
});

describe('the switch that lets a cloud model use the memories', () => {
  const allowed = {
    ...DEFAULT_SETTINGS,
    memory: { enabled: false, useWithCloud: true, learn: false, suggestions: false },
  };

  it('is off in a settings file that has the memory switch but not this one, and off when what was written is not a switch', () => {
    expect(parseStoredSettings({ memory: { enabled: true } }).memory).toEqual({
      enabled: true,
      useWithCloud: false,
      learn: false,
      suggestions: false,
    });
    expect(parseStoredSettings({ memory: { useWithCloud: 'yes' } }).memory.useWithCloud).toBe(
      false,
    );
  });

  it('is kept as it was written, whatever the memory switch says', () => {
    expect(parseStoredSettings({ memory: { enabled: false, useWithCloud: true } }).memory).toEqual({
      enabled: false,
      useWithCloud: true,
      learn: false,
      suggestions: false,
    });
    expect(parseStoredSettings({ memory: { enabled: true, useWithCloud: false } }).memory).toEqual({
      enabled: true,
      useWithCloud: false,
      learn: false,
      suggestions: false,
    });
  });

  it('is set by a patch that names it, which leaves the memory switch as it is, and is refused when its value is no switch', () => {
    const patch = SettingsPatchSchema.parse({ memory: { useWithCloud: true } });
    expect(patch).toEqual({ memory: { useWithCloud: true } });
    expect(applySettingsPatch(DEFAULT_SETTINGS, patch).memory).toEqual({
      enabled: false,
      useWithCloud: true,
      learn: false,
      suggestions: false,
    });
    expect(SettingsPatchSchema.safeParse({ memory: { useWithCloud: 1 } }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ memory: { useWithCloud: 'yes' } }).success).toBe(false);
  });

  it('is turned off by a patch that says false', () => {
    const patch = SettingsPatchSchema.parse({ memory: { useWithCloud: false } });
    expect(applySettingsPatch(allowed, patch).memory.useWithCloud).toBe(false);
  });

  it('is left as it is by a patch that does not name it: one of the memory switch, and one of another section', () => {
    const memory = SettingsPatchSchema.parse({ memory: { enabled: true } });
    expect(applySettingsPatch(allowed, memory).memory).toEqual({
      enabled: true,
      useWithCloud: true,
      learn: false,
      suggestions: false,
    });
    const other = SettingsPatchSchema.parse({ general: { theme: 'dark' } });
    expect(applySettingsPatch(allowed, other).memory).toEqual({
      enabled: false,
      useWithCloud: true,
      learn: false,
      suggestions: false,
    });
  });
});

describe('the switches of the workflows', () => {
  const OFF = { enabled: false, history: false, offers: false };

  it('are all off by default, and in a settings file that was written before there were any', () => {
    expect(DEFAULT_SETTINGS.workflows).toEqual(OFF);
    expect(parseStoredSettings({ general: { theme: 'dark' } }).workflows).toEqual(OFF);
  });

  it('are kept as they were written, each on its own, and are off when what was written is not a switch', () => {
    expect(parseStoredSettings({ workflows: { enabled: true, history: true } }).workflows).toEqual({
      enabled: true,
      history: true,
      offers: false,
    });
    expect(parseStoredSettings({ workflows: { offers: true } }).workflows).toEqual({
      enabled: false,
      history: false,
      offers: true,
    });
    expect(
      parseStoredSettings({ workflows: { enabled: 'yes', history: 1, offers: null } }).workflows,
    ).toEqual(OFF);
  });

  it('are set by a patch that names one, which leaves the others as they are, and are refused a value that is no switch', () => {
    const on = { ...DEFAULT_SETTINGS, workflows: { enabled: true, history: true, offers: true } };
    const patch = SettingsPatchSchema.parse({ workflows: { history: false } });
    expect(patch).toEqual({ workflows: { history: false } });
    expect(applySettingsPatch(on, patch).workflows).toEqual({
      enabled: true,
      history: false,
      offers: true,
    });
    expect(applySettingsPatch(DEFAULT_SETTINGS, patch)).toEqual(DEFAULT_SETTINGS);
    for (const bad of [{ enabled: 1 }, { history: 'yes' }, { offers: null }]) {
      expect(SettingsPatchSchema.safeParse({ workflows: bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });
});

describe('SettingsPatchSchema', () => {
  it('accepts partial sections', () => {
    const patch = SettingsPatchSchema.parse({
      voice: { ttsRate: 1.5 },
      general: { theme: 'dark' },
    });
    expect(patch).toEqual({ voice: { ttsRate: 1.5 }, general: { theme: 'dark' } });
  });

  it.each([
    [{ voice: { ttsRate: 5 } }],
    [{ general: { theme: 'neon' } }],
    [{ hotkeys: { assistant: 'Ctrl+Shift+Space' } }],
    [{ unknown: {} }],
    [{ ai: { openAiEndpoint: 'http://insecure.example.com' } }],
    [{ ai: { openAiEndpoint: 'http://localhost:11434' } }],
    [{ ai: { openAiEndpoint: 'not a url' } }],
    // The host of an address with a user name is the part after the "@": the key would leave for that host.
    [{ ai: { openAiEndpoint: 'https://contoso.openai.azure.com@attacker.example' } }],
    [{ ai: { openAiEndpoint: 'https://user:secret@contoso.openai.azure.com' } }],
    [{ ai: { openAiEndpoint: 'https://contoso.openai.azure.com/?next=https://attacker.example' } }],
    [{ ai: { openAiEndpoint: 'https://contoso.openai.azure.com/#attacker' } }],
    [{ ai: { openAiDeployment: 'has spaces' } }],
    [{ general: { weatherLocation: { mode: 'manual', city: 'x'.repeat(200) } } }],
  ])('rejects %j', (patch) => {
    expect(SettingsPatchSchema.safeParse(patch).success).toBe(false);
  });

  it('accepts a valid Azure configuration', () => {
    const result = SettingsPatchSchema.safeParse({
      ai: {
        openAiEndpoint: 'https://my-resource.openai.azure.com/',
        openAiDeployment: 'gpt-4o-mini',
        speechRegion: 'westeurope',
        useAzureOpenAi: true,
      },
    });
    expect(result.success).toBe(true);
  });
});

describe('the wake phrase', () => {
  it('is empty by default, which is the built-in phrase, and choosing one never turns the wake word on', () => {
    expect(DEFAULT_SETTINGS.voice.wakePhrase).toBe('');
    const next = applySettingsPatch(DEFAULT_SETTINGS, { voice: { wakePhrase: 'okay hive' } });
    expect(next.voice.wakePhrase).toBe('okay hive');
    expect(next.voice.wakeWord).toBe(false);
  });

  it('is kept trimmed, and is at most 80 characters', () => {
    const trimmed = SettingsPatchSchema.safeParse({ voice: { wakePhrase: '  okay hive  ' } });
    expect(trimmed.success && trimmed.data.voice?.wakePhrase).toBe('okay hive');
    expect(SettingsPatchSchema.safeParse({ voice: { wakePhrase: 'a'.repeat(80) } }).success).toBe(
      true,
    );
    expect(SettingsPatchSchema.safeParse({ voice: { wakePhrase: 'a'.repeat(81) } }).success).toBe(
      false,
    );
    expect(SettingsPatchSchema.safeParse({ voice: { wakePhrase: 5 } }).success).toBe(false);
  });

  it('is filled in for settings that were saved before it existed', () => {
    const restored = parseStoredSettings({ voice: { wakeWord: true } });
    expect(restored.voice.wakePhrase).toBe('');
    expect(restored.voice.wakeWord).toBe(true);
  });
});

describe('applySettingsPatch', () => {
  it('merges section by section without touching the original', () => {
    const next = applySettingsPatch(DEFAULT_SETTINGS, {
      voice: { wakeWord: true },
      general: { weatherLocation: { mode: 'manual', city: 'Paris' } },
    });
    expect(next.voice.wakeWord).toBe(true);
    expect(next.voice.ttsEnabled).toBe(true);
    expect(next.general.weatherLocation).toEqual({ mode: 'manual', city: 'Paris' });
    expect(DEFAULT_SETTINGS.voice.wakeWord).toBe(false);
  });
});

describe('parseStoredSettings', () => {
  it('falls back to defaults for non-objects', () => {
    expect(parseStoredSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseStoredSettings('garbage')).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps good sections and resets only the corrupted one', () => {
    const restored = parseStoredSettings({
      voice: { ttsRate: 99 },
      general: { theme: 'dark', startWithWindows: true },
      hotkeys: { assistant: 'Ctrl+Alt+Space', circle: 'Alt+Shift+C' },
    });
    expect(restored.voice).toEqual(DEFAULT_SETTINGS.voice);
    expect(restored.general.theme).toBe('dark');
    expect(restored.general.startWithWindows).toBe(true);
    expect(restored.hotkeys.assistant).toBe('Ctrl+Alt+Space');
  });

  // One bad value resets its section, which must not open what the user had closed (GU-01, GU-06, GU-07 and the other restrictions).
  it('keeps what restricts in a section that it has to reset', () => {
    const restored = parseStoredSettings({
      voice: { microphoneAllowed: false, ttsRate: 99, wakeWord: true },
      privacy: { saveHistory: false, keepConversation: 'yes' },
      ai: { localOnly: true, monthlyLimitUsd: -1 },
      guardian: {
        readOnly: true,
        hideSecrets: true,
        coverInCaptures: true,
        autonomy: 'suggest',
        fileAccess: 'deny',
        screenAccess: 'allow',
        diagnosticsAccess: 'sometimes',
        appRules: [
          { app: 'mybank', access: 'never' },
          { app: 'notepad', access: 'allow' },
          { app: 'mail', title: 'Inbox', access: 'ask' },
          { app: '', access: 'never' },
        ],
      },
    });
    expect(restored.voice).toEqual({ ...DEFAULT_SETTINGS.voice, microphoneAllowed: false });
    expect(restored.privacy).toEqual({ ...DEFAULT_SETTINGS.privacy, saveHistory: false });
    expect(restored.ai).toEqual({ ...DEFAULT_SETTINGS.ai, localOnly: true });
    expect(restored.guardian).toEqual({
      ...DEFAULT_SETTINGS.guardian,
      readOnly: true,
      hideSecrets: true,
      coverInCaptures: true,
      autonomy: 'suggest',
      fileAccess: 'deny',
      appRules: [
        { app: 'mybank', access: 'never' },
        { app: 'mail', title: 'Inbox', access: 'ask' },
      ],
    });
  });

  // c-sec 022449 F2, F3: the limits and the other switches that hold the app back were dropped with a section all the same.
  it('keeps the limits and the switches that hold the app back in a section that it has to reset', () => {
    const restored = parseStoredSettings({
      ai: {
        monthlyLimitUsd: 5,
        guardianReview: 'every',
        guardianReviewRequired: true,
        agentMaxSteps: 999,
        agentMaxMinutes: 2,
      },
      dictation: { enabled: false, silenceSeconds: 0 },
      capture: { autoSave: false, dismissAfterSeconds: -1 },
    });
    expect(restored.ai).toEqual({
      ...DEFAULT_SETTINGS.ai,
      monthlyLimitUsd: 5,
      guardianReview: 'every',
      guardianReviewRequired: true,
      agentMaxMinutes: 2,
    });
    expect(restored.dictation).toEqual({ ...DEFAULT_SETTINGS.dictation, enabled: false });
    expect(restored.capture).toEqual({ ...DEFAULT_SETTINGS.capture, autoSave: false });
  });

  it('keeps nothing that opens more than the default in a section that it has to reset', () => {
    const restored = parseStoredSettings({
      voice: { microphoneAllowed: true, ttsRate: 99 },
      guardian: { readOnly: 'no', autonomy: 'allow-list', clipboardAccess: 'allow', appRules: 'x' },
      privacy: 'off',
    });
    expect(restored.voice).toEqual(DEFAULT_SETTINGS.voice);
    expect(restored.guardian).toEqual(DEFAULT_SETTINGS.guardian);
    expect(restored.privacy).toEqual(DEFAULT_SETTINGS.privacy);
  });

  it('fills missing sections and new fields with defaults', () => {
    const restored = parseStoredSettings({ general: { theme: 'light' } });
    expect(restored.general.theme).toBe('light');
    expect(restored.privacy).toEqual(DEFAULT_SETTINGS.privacy);
    expect(restored.updates.autoUpdate).toBe(true);
  });

  describe('an Azure endpoint that an earlier version took and that is not taken now', () => {
    // Any https address was taken: one with a query, a fragment or a user name loaded, and the rest of the AI section
    // with it. The address is all that is wrong, so it is all that is lost.
    const saved = (openAiEndpoint: string) => ({
      general: { theme: 'dark' },
      ai: {
        useAzureOpenAi: true,
        openAiEndpoint,
        openAiDeployment: 'gpt-4o',
        monthlyLimitUsd: 5,
        localOnly: true,
        agentEnabled: true,
        llmProviders: [
          {
            id: 'ollama',
            label: 'Ollama',
            baseUrl: 'http://localhost:11434/v1',
            model: 'llama3.2',
          },
        ],
      },
    });

    it.each([
      ['a query', 'https://my.openai.azure.com/?api-version=2024-10-21'],
      ['a fragment', 'https://my.openai.azure.com/#portal'],
      ['a user name', 'https://user:secret@my.openai.azure.com'],
      ['a host behind an "@"', 'https://my.openai.azure.com@attacker.example'],
    ])('with %s loses that address and nothing else of the AI section', (_what, endpoint) => {
      const restored = parseStoredSettings(saved(endpoint));
      expect(restored.ai.openAiEndpoint).toBe('');
      expect(restored.ai).toMatchObject({
        useAzureOpenAi: true,
        openAiDeployment: 'gpt-4o',
        monthlyLimitUsd: 5,
        localOnly: true,
        agentEnabled: true,
      });
      expect(restored.ai.llmProviders.map((provider) => provider.id)).toEqual(['ollama']);
      expect(restored.general.theme).toBe('dark');
    });

    it('keeps an address that is taken, as it was written', () => {
      expect(parseStoredSettings(saved('https://my.openai.azure.com/')).ai.openAiEndpoint).toBe(
        'https://my.openai.azure.com/',
      );
    });

    it('does not hide another fault of the section: that still resets the section, but for its spending limit', () => {
      const restored = parseStoredSettings({
        ai: {
          openAiEndpoint: 'https://my.openai.azure.com/?api-version=2024-10-21',
          openAiDeployment: 'has spaces',
          monthlyLimitUsd: 5,
        },
      });
      // c-sec 022449 F2: a limit that can be read is kept, so that the reset lets nothing spend more.
      expect(restored.ai).toEqual({ ...DEFAULT_SETTINGS.ai, monthlyLimitUsd: 5 });
    });
  });
});

describe('the accent colour (UX-17)', () => {
  it('is the honey of the brand until the user chooses another, and the colour that is typed begins as blue', () => {
    expect(DEFAULT_SETTINGS.general.accent).toBe('honey');
    expect(DEFAULT_SETTINGS.general.accentCustom).toBe('#3b82f6');
  });

  it('is filled in for a file of settings that an earlier version wrote, and the rest of the section stays', () => {
    const restored = parseStoredSettings({
      general: { theme: 'dark', startWithWindows: true, units: 'imperial' },
    });
    expect(restored.general).toMatchObject({
      theme: 'dark',
      startWithWindows: true,
      units: 'imperial',
      accent: 'honey',
      accentCustom: '#3b82f6',
    });
  });

  it('is kept as it was chosen', () => {
    const restored = parseStoredSettings({
      general: { theme: 'light', accent: 'custom', accentCustom: '#12ab34' },
    });
    expect(restored.general).toMatchObject({ accent: 'custom', accentCustom: '#12ab34' });
    expect(parseStoredSettings({ general: { accent: 'violet' } }).general.accent).toBe('violet');
  });

  it.each(['purple', '', 'CORAL', 42, null, ['coral'], { id: 'coral' }])(
    'is the honey of the brand when the file says %j (a colour of another version, or a file that was edited), and nothing else of the section is lost',
    (accent) => {
      const restored = parseStoredSettings({
        general: { theme: 'dark', startWithWindows: true, accent },
      });
      expect(restored.general.accent).toBe('honey');
      expect(restored.general.theme).toBe('dark');
      expect(restored.general.startWithWindows).toBe(true);
    },
  );

  it.each([
    ['red', '#3b82f6'],
    ['', '#3b82f6'],
    ['#12', '#3b82f6'],
    ['#ggg111', '#3b82f6'],
    ['#12ab34; background: url(x)', '#3b82f6'],
    [7, '#3b82f6'],
    // What a person wrote by hand is repaired when it can be.
    ['#ABCDEF', '#abcdef'],
    ['12AB34', '#12ab34'],
    ['#f0c', '#ff00cc'],
  ])(
    'is %j for the colour that was typed, and nothing else of the section is lost',
    (typed, kept) => {
      const restored = parseStoredSettings({
        general: { theme: 'light', accent: 'custom', accentCustom: typed },
      });
      expect(restored.general.accentCustom).toBe(kept);
      expect(restored.general.accent).toBe('custom');
      expect(restored.general.theme).toBe('light');
    },
  );

  it('is not repaired when a window asks for it: a change that is not a colour of the palette, or not six lower-case digits, is refused', () => {
    expect(SettingsPatchSchema.safeParse({ general: { accent: 'coral' } }).success).toBe(true);
    expect(SettingsPatchSchema.safeParse({ general: { accent: 'custom' } }).success).toBe(true);
    expect(SettingsPatchSchema.safeParse({ general: { accentCustom: '#12ab34' } }).success).toBe(
      true,
    );
    for (const patch of [
      { accent: 'purple' },
      { accent: '' },
      { accent: 'Coral' },
      { accentCustom: 'red' },
      { accentCustom: '#ABCDEF' },
      { accentCustom: '12ab34' },
      { accentCustom: '#12ab34;' },
      { accentCustom: '#12ab3' },
      { accentCustom: ' #12ab34' },
      { accentCustom: 'x#12ab34' },
    ]) {
      expect(SettingsPatchSchema.safeParse({ general: patch }).success, JSON.stringify(patch)).toBe(
        false,
      );
    }
  });

  it('is applied by a patch, and leaves the rest of the section as it was', () => {
    const next = applySettingsPatch(DEFAULT_SETTINGS, {
      general: { accent: 'custom', accentCustom: '#12ab34' },
    });
    expect(next.general).toEqual({
      ...DEFAULT_SETTINGS.general,
      accent: 'custom',
      accentCustom: '#12ab34',
    });
  });
});

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PERSONALITY,
  MAX_INSTRUCTIONS,
  PERSONALITIES,
  PERSONALITY_INFO,
} from '@shared/ai/style';
import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  parseStoredSettings,
  SettingsPatchSchema,
} from '@shared/settings';

describe('the personalities', () => {
  it('each have a name and a sentence for the settings page, and are all different', () => {
    expect(Object.keys(PERSONALITY_INFO).sort()).toEqual([...PERSONALITIES].sort());
    const labels = new Set<string>();
    for (const personality of PERSONALITIES) {
      const { label, description } = PERSONALITY_INFO[personality];
      expect(label, personality).not.toBe('');
      expect(description.length, personality).toBeGreaterThan(20);
      labels.add(label);
    }
    expect(labels.size).toBe(PERSONALITIES.length);
  });

  it('start from the way Beekeeper has always answered', () => {
    expect(DEFAULT_PERSONALITY).toBe('balanced');
    expect(PERSONALITIES[0]).toBe('balanced');
    expect(DEFAULT_SETTINGS.ai).toMatchObject({ personality: 'balanced', instructions: '' });
  });
});

describe('the style in the AI settings', () => {
  it('loads a settings file written before it existed, keeping what it had', () => {
    const settings = parseStoredSettings({
      ai: { useAzureOpenAi: true, openAiDeployment: 'gpt-4o', answerMode: 'deliberate' },
    });
    expect(settings.ai).toMatchObject({
      useAzureOpenAi: true,
      openAiDeployment: 'gpt-4o',
      answerMode: 'deliberate',
      personality: 'balanced',
      instructions: '',
    });
  });

  it('takes a patch for the personality and the instructions, trimmed, one at a time', () => {
    const personality = applySettingsPatch(
      DEFAULT_SETTINGS,
      SettingsPatchSchema.parse({ ai: { personality: 'teacher' } }),
    );
    expect(personality.ai).toMatchObject({ personality: 'teacher', instructions: '' });

    const both = applySettingsPatch(
      personality,
      SettingsPatchSchema.parse({ ai: { instructions: '  Answer in French.\nI live in Pune.  ' } }),
    );
    expect(both.ai).toMatchObject({
      personality: 'teacher',
      instructions: 'Answer in French.\nI live in Pune.',
    });

    expect(
      applySettingsPatch(both, SettingsPatchSchema.parse({ ai: { instructions: '' } })).ai
        .instructions,
    ).toBe('');
  });

  it('accepts instructions up to the limit and not a character more', () => {
    const longest = 'x'.repeat(MAX_INSTRUCTIONS);
    expect(SettingsPatchSchema.safeParse({ ai: { instructions: longest } }).success).toBe(true);
    expect(SettingsPatchSchema.safeParse({ ai: { instructions: `${longest}x` } }).success).toBe(
      false,
    );
  });

  it.each([
    ['a personality that does not exist', { personality: 'pirate' }],
    ['instructions that are not text', { instructions: 42 }],
  ])('refuses a patch with %s', (_name, ai) => {
    expect(SettingsPatchSchema.safeParse({ ai }).success).toBe(false);
  });

  it('resets the AI section, and only that, when the file holds a damaged personality', () => {
    const settings = parseStoredSettings({
      ai: { personality: 'pirate', instructions: 'Be brief.' },
      voice: { ttsRate: 1.25 },
    });
    expect(settings.ai).toEqual(DEFAULT_SETTINGS.ai);
    expect(settings.voice.ttsRate).toBe(1.25);
  });
});

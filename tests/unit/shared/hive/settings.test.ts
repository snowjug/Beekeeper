import { describe, expect, it } from 'vitest';
import { AGENT_MINUTES, AGENT_STEPS } from '@shared/hive/settings';
import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  parseStoredSettings,
  SettingsPatchSchema,
} from '@shared/settings';

describe('the settings of the Queen', () => {
  it('are off until the user turns them on', () => {
    expect(DEFAULT_SETTINGS.ai).toMatchObject({
      agentEnabled: false,
      driveEnabled: false,
      agentTeamEnabled: false,
      agentReadPages: false,
      guardianReview: 'off',
      guardianReviewRequired: false,
      agentMaxSteps: AGENT_STEPS.fallback,
      agentMaxMinutes: AGENT_MINUTES.fallback,
      // As it always was: the careful models first.
      agentMode: 'deliberate',
    });
  });

  it('load from a file written before they existed, keeping what it had', () => {
    const settings = parseStoredSettings({
      ai: { useAzureOpenAi: true, personality: 'brief', localOnly: true },
    });
    expect(settings.ai).toMatchObject({
      useAzureOpenAi: true,
      personality: 'brief',
      localOnly: true,
      agentEnabled: false,
      driveEnabled: false,
      agentTeamEnabled: false,
      agentReadPages: false,
      guardianReview: 'off',
      guardianReviewRequired: false,
      agentMaxSteps: 24,
      agentMaxMinutes: 10,
      agentMode: 'deliberate',
    });
  });

  it('take a patch for each one, and only whole numbers inside the limits', () => {
    const on = applySettingsPatch(
      DEFAULT_SETTINGS,
      SettingsPatchSchema.parse({
        ai: {
          agentEnabled: true,
          driveEnabled: true,
          agentTeamEnabled: true,
          agentReadPages: true,
          guardianReview: 'risky',
          guardianReviewRequired: true,
          agentMaxSteps: 8,
          agentMaxMinutes: 3,
          agentMode: 'auto',
        },
      }),
    );
    expect(on.ai).toMatchObject({
      agentEnabled: true,
      driveEnabled: true,
      agentTeamEnabled: true,
      agentReadPages: true,
      guardianReview: 'risky',
      guardianReviewRequired: true,
      agentMaxSteps: 8,
      agentMaxMinutes: 3,
      agentMode: 'auto',
    });
    expect(on.ai.personality).toBe(DEFAULT_SETTINGS.ai.personality);

    for (const bad of [
      { agentMaxSteps: AGENT_STEPS.min - 1 },
      { agentMaxSteps: AGENT_STEPS.max + 1 },
      { agentMaxSteps: 12.5 },
      { agentMaxMinutes: 0 },
      { agentMaxMinutes: AGENT_MINUTES.max + 1 },
      { agentEnabled: 'yes' },
      { driveEnabled: 'yes' },
      { agentTeamEnabled: 'yes' },
      { agentTeamEnabled: 1 },
      { agentReadPages: 'yes' },
      { agentReadPages: 1 },
      { agentMode: 'slow' },
      { agentMode: 'Fast' },
      { agentMode: true },
      { guardianReview: 'always' },
      { guardianReview: true },
      { guardianReview: 'Risky' },
      { guardianReviewRequired: 'yes' },
      { guardianReviewRequired: 1 },
    ]) {
      expect(SettingsPatchSchema.safeParse({ ai: bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

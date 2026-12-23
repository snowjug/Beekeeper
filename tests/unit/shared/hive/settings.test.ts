import { describe, expect, it } from 'vitest';
import type { CustomBee } from '@shared/hive/agents/custom';
import { AGENT_MINUTES, AGENT_STEPS } from '@shared/hive/settings';
import {
  applySettingsPatch,
  beesLeftOut,
  DEFAULT_SETTINGS,
  parseStoredSettings,
  SettingsPatchSchema,
} from '@shared/settings';

describe('the settings of the Queen', () => {
  it('are off until the user turns them on', () => {
    expect(DEFAULT_SETTINGS.ai).toMatchObject({
      agentEnabled: false,
      driveEnabled: false,
      // VI-12: nothing of the program in front is told until the user switches it on.
      agentActiveContext: false,
      agentTeamEnabled: false,
      agentReadPages: false,
      agentDeveloper: false,
      developerFolder: '',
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
      { agentActiveContext: 'yes' },
      { agentTeamEnabled: 'yes' },
      { agentTeamEnabled: 1 },
      { agentReadPages: 'yes' },
      { agentReadPages: 1 },
      { agentDeveloper: 'yes' },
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

// A folder that may not be the project of agents is read as none, and takes nothing else of the section with it (a section is reset as a whole for one bad value).
describe('the project folder of agents, in the settings', () => {
  it('is kept when it may be one, and is none when it may not', () => {
    const folderOf = (developerFolder: unknown): unknown =>
      parseStoredSettings({ ai: { developerFolder, personality: 'brief' } }).ai;

    expect(folderOf('C:\\code\\shop')).toMatchObject({ developerFolder: 'C:\\code\\shop' });
    for (const bad of ['C:\\', 'C:\\code\\.git', '\\\\server\\share\\app', 'code', 7]) {
      expect(folderOf(bad), String(bad)).toMatchObject({
        developerFolder: '',
        personality: 'brief',
      });
    }
  });

  // c-wire 195326 F2: a change of the test command that was too long was taken for none, which switched the tests off.
  it('keeps the saved test command against a change that is too long, which is refused', () => {
    const long = `npm test -- ${'x'.repeat(200)}`;
    expect(SettingsPatchSchema.safeParse({ ai: { developerTestCommand: long } }).success).toBe(
      false,
    );
    expect(SettingsPatchSchema.safeParse({ ai: { developerTestCommand: '' } }).success).toBe(true);
    expect(parseStoredSettings({ ai: { developerTestCommand: long } }).ai).toMatchObject({
      developerTestCommand: '',
    });
  });
});

// AG-14: the bees that the user made are in the AI section, and are read one by one: a bee that is not well formed is dropped, and what else the section holds stays.
describe('the bees that the user made, in the settings', () => {
  const bee = (extra: Partial<CustomBee> = {}): CustomBee => ({
    id: 'bk3j9x',
    name: 'Standup',
    purpose: 'Writes my standup.',
    prompt: '',
    kits: ['notes'],
    maxSteps: 4,
    enabled: true,
    ...extra,
  });

  it('are none until the user makes one, and a file written before they existed loads without them', () => {
    expect(DEFAULT_SETTINGS.ai.customBees).toEqual([]);
    expect(parseStoredSettings({ ai: { personality: 'brief' } }).ai.customBees).toEqual([]);
  });

  it('are read one by one from the file: one that is not well formed is dropped, and the providers, the limit and the rest of the section are kept', () => {
    const stored = {
      ai: {
        localOnly: true,
        personality: 'brief',
        agentEnabled: true,
        agentMaxSteps: 12,
        llmProviders: [
          {
            id: 'local1',
            label: 'My model',
            kind: 'openai-compatible',
            baseUrl: 'http://localhost:11434/v1',
            model: 'llama3.2',
            enabled: true,
            tier: 'deliberate',
            capabilities: ['tools'],
            price: null,
          },
        ],
        customBees: [
          bee(),
          { ...bee({ id: 'bk3j9y', name: 'Bad' }), kits: ['local-info', 'web'] },
          'garbage',
          bee({ id: 'bk3j9z', name: 'Other' }),
        ],
      },
      memory: { enabled: true },
    };

    const read = parseStoredSettings(stored);

    expect(read.ai.customBees.map((one) => one.id)).toEqual(['bk3j9x', 'bk3j9z']);
    expect(read.ai).toMatchObject({
      localOnly: true,
      personality: 'brief',
      agentEnabled: true,
      agentMaxSteps: 12,
    });
    expect(read.ai.llmProviders).toHaveLength(1);
    expect(read.memory.enabled).toBe(true);
  });

  it('are none, and nothing else is lost, for a value that is not a list', () => {
    const read = parseStoredSettings({ ai: { localOnly: true, customBees: 'many' } });
    expect(read.ai.customBees).toEqual([]);
    expect(read.ai.localOnly).toBe(true);
  });

  it('say how many were left out when the file was read, and none when all were kept', () => {
    expect(beesLeftOut({ ai: { customBees: [bee(), 'garbage', null] } })).toBe(2);
    expect(beesLeftOut({ ai: { customBees: [bee()] } })).toBe(0);
    expect(beesLeftOut({ ai: {} })).toBe(0);
    expect(beesLeftOut(undefined)).toBe(0);
    expect(beesLeftOut({ ai: 'x' })).toBe(0);
  });

  it('are taken from the window of Settings as a whole list that is well formed, and a change that is not is refused and not repaired', () => {
    const made = [bee(), bee({ id: 'bk3j9y', name: 'Second', kits: ['web'] })];
    const next = applySettingsPatch(
      DEFAULT_SETTINGS,
      SettingsPatchSchema.parse({ ai: { customBees: made } }),
    );
    expect(next.ai.customBees).toEqual(made);
    expect(
      applySettingsPatch(next, SettingsPatchSchema.parse({ ai: { customBees: [] } })).ai.customBees,
    ).toEqual([]);

    for (const bad of [
      [bee(), bee()],
      [{ ...bee(), kits: ['local-info', 'launch'] }],
      [{ ...bee(), kits: ['power'] }],
      [{ ...bee(), network: true }],
      Array.from({ length: 7 }, (_, at) => bee({ id: `bk3j9${at}`, name: `Bee ${at}` })),
      'bees',
    ]) {
      expect(SettingsPatchSchema.safeParse({ ai: { customBees: bad } }).success).toBe(false);
    }
  });

  it('are not part of what any other window is given of the settings', async () => {
    const { SETTINGS_FIELDS } = await import('@shared/settingsViews');
    for (const fields of Object.values(SETTINGS_FIELDS)) {
      const ai = (fields as { ai?: readonly string[] }).ai ?? [];
      expect(ai).not.toContain('customBees');
    }
  });
});

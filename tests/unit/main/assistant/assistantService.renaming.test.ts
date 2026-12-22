import { describe, expect, it, vi } from 'vitest';
import { SettingsSchema } from '@shared/settings';
import { allCommands, createCommandEngine } from '@main/commands';
import { AssistantService } from '@main/assistant/assistantService';
import { createFakeLogger, createFakeServices, NOW } from '../commands/helpers';
import { fakeChanges } from '../hive/tools/support/fakeChanges';

/** The words of the bar through the whole of what the application does with them (the rewriting of Hindi included), to the service that plans a renaming. */
function setup() {
  const fake = fakeChanges();
  const base = createFakeServices(allCommands, {
    tools: {
      files: {
        unavailable: () => null,
        roots: () => [],
        search: () => Promise.reject(new Error('not used')),
        open: () => Promise.reject(new Error('not used')),
        reveal: () => Promise.reject(new Error('not used')),
      },
      changes: fake.service,
    },
  });
  const startTimer = vi.fn((request: { durationMs: number; label?: string }) => ({
    id: 'timer-1',
    type: 'timer' as const,
    label: request.label ?? 'Timer',
    durationMs: request.durationMs,
    startedAt: NOW.getTime(),
    endsAt: NOW.getTime() + request.durationMs,
    state: 'running' as const,
  }));
  const services = { ...base, timers: { ...base.timers, startTimer } };
  const logger = createFakeLogger();
  let counter = 0;
  const service = new AssistantService({
    engine: createCommandEngine({ modules: allCommands, logger }),
    getServices: () => services,
    getSettings: () => SettingsSchema.parse({ ai: { useAzureOpenAi: false } }),
    logger,
    streamer: null,
    emitStream: vi.fn(),
    now: () => NOW,
    newId: () => `id-${(counter += 1)}`,
  });
  return { service, startTimer, planRename: fake.planRename };
}

describe('the text in quotes of a request to rename files, through the application', () => {
  it.each([
    ['straight quotes', 'rename my files in downloads: add "दिन" at the end'],
    ['curly quotes', 'rename my files in downloads: add \u201Cदिन\u201D at the end'],
  ])(
    'is used letter for letter when it is in Hindi (%s), and the request is not read as one that was not understood',
    async (_what, words) => {
      const { service, planRename } = setup();
      const result = await service.submit(words, 'text');
      expect(planRename).toHaveBeenCalledTimes(1);
      expect(planRename.mock.calls[0]?.[0]).toEqual({
        folder: 'downloads',
        selection: { kinds: [], extensions: [], words: [] },
        steps: [{ op: 'suffix', text: 'दिन' }],
      });
      expect(result.cards.length).toBeGreaterThan(0);
    },
  );

  it('is used as it is when it is in English, as before', async () => {
    const { service, planRename } = setup();
    await service.submit('rename my files in downloads: add "Trip" at the end', 'text');
    expect(planRename.mock.calls[0]?.[0]).toMatchObject({
      steps: [{ op: 'suffix', text: 'Trip' }],
    });
  });

  it('does not stop a Hindi request that has a word in quotes from being read as Hindi', async () => {
    const { service } = setup();
    const result = await service.submit('"5 मिनट" का टाइमर लगाओ', 'voice');
    expect(result.cards[0]?.kind).toBe('timer');
  });

  it('does not let a word in quotes keep a Hindi time from being read, in a request that is about something else', async () => {
    const { service, startTimer } = setup();
    await service.submit('set a "tea" timer for पाँच मिनट', 'text');
    expect(startTimer).toHaveBeenCalledWith(expect.objectContaining({ durationMs: 300_000 }));
  });

  it.each([
    ['a time in Hindi', 'set a "दो घंटे" timer for 5 minutes', '"दो घंटे"'],
    [
      'a time in Hindi written in Latin letters',
      'set a "do ghante" timer for 5 minutes',
      '"do ghante"',
    ],
    ['a word in Hindi', 'set a "आज" timer for 5 minutes', '"आज"'],
    [
      'a time, while the time of the timer is in Hindi',
      'set a "2 hours" timer for पाँच मिनट',
      '2 hours',
    ],
    ['a time in Hindi, in a request in Hindi', '"दो घंटे" का टाइमर 5 मिनट के लिए लगाओ', 'दो घंटे'],
  ])(
    'is the name of a timer and not how long it runs, when it is %s and the time is said outside it',
    async (_what, words, label) => {
      const { service, startTimer } = setup();
      await service.submit(words, 'text');
      expect(startTimer).toHaveBeenCalledWith({ durationMs: 300_000, label });
    },
  );
});

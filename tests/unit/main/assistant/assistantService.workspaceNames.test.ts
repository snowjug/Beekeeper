import { describe, expect, it, vi } from 'vitest';
import { SettingsSchema } from '@shared/settings';
import { WorkspaceSchema, type Workspace } from '@shared/hive/tools/workspaces/model';
import { allCommands, createCommandEngine } from '@main/commands';
import { AssistantService } from '@main/assistant/assistantService';
import { createFakeLogger, createFakeServices, NOW } from '../commands/helpers';
import type { Workspaces } from '@main/hive/tools/workspaces/service';

/** The words of the bar through the whole of what the application does with them (the rewriting of Hindi included), to the workspaces that are kept. */
function setup(names: readonly string[]) {
  const kept: Workspace[] = names.map((name, index) =>
    WorkspaceSchema.parse({
      id: `00000000-0000-4000-8000-00000000000${String(index)}`,
      name,
      items: [{ kind: 'app', app: 'notepad' }],
    }),
  );
  const workspaces = {
    unavailable: () => null,
    ready: () => true,
    list: () => kept,
    find: (name: string) => kept.find((one) => one.name === name) ?? null,
  } as unknown as Workspaces;
  const services = createFakeServices(allCommands, {
    tools: {
      files: {
        unavailable: () => null,
        roots: () => [],
        search: () => Promise.reject(new Error('not used')),
        open: () => Promise.reject(new Error('not used')),
        reveal: () => Promise.reject(new Error('not used')),
      },
      workspaces,
    },
  });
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
  return { service };
}

const shown = async (names: readonly string[], words: string): Promise<string> => {
  const { service } = setup(names);
  const result = await service.submit(words, 'text');
  return JSON.stringify(result.cards);
};

describe('a workspace with a name in Devanagari, through the application', () => {
  it.each([
    ['काम', 'down'],
    ['पाँच', '5'],
  ])(
    'is found by the words that start it, although the rewriting of Hindi would make %s into %s',
    async (name, rewritten) => {
      const cards = await shown([name, rewritten], `what is in my ${name} workspace`);
      expect(cards).toContain(name);
      expect(cards).not.toContain(`the ${rewritten} workspace`);
    },
  );

  it('is left to the rewriting when the name is not in Devanagari: a Hindi request is still understood', async () => {
    const cards = await shown(['writing'], 'writing workspace me kya hai');
    expect(cards).toContain('writing');
  });
});

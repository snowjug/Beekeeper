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
  const find = vi.fn((name: string) => kept.find((one) => one.name === name) ?? null);
  const workspaces = {
    unavailable: () => null,
    ready: () => true,
    list: () => kept,
    find,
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
  return { service, find };
}

/** What the workspace command looked for, and the cards that came of it: the words of a request are in the cards of a web search too, so they alone tell nothing. */
const asked = async (names: readonly string[], words: string) => {
  const { service, find } = setup(names);
  const result = await service.submit(words, 'text');
  return { looked: find.mock.calls.map(([name]) => name), cards: JSON.stringify(result.cards) };
};

describe('a workspace with a name in Devanagari, through the application', () => {
  it.each([
    ['काम', 'down'],
    ['पाँच', '5'],
  ])(
    'is found by the words that start it, although the rewriting of Hindi would make %s into %s',
    async (name, rewritten) => {
      const { looked, cards } = await asked([name, rewritten], `what is in my ${name} workspace`);
      expect(looked).toEqual([name]);
      expect(cards).not.toContain(`the ${rewritten} workspace`);
    },
  );

  it('is left to the rewriting when the name is not in Devanagari: a Hindi request still reaches the workspace (c-adv 080035 F7)', async () => {
    const { looked, cards } = await asked(['writing'], 'मेरा writing workspace खोलो');
    expect(looked).toEqual(['writing']);
    expect(cards).not.toContain('"kind":"search"');
  });
});

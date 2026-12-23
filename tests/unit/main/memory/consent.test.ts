import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { emptyUsageFile, type UsageFile } from '@shared/ai/usage';
import { SettingsSchema } from '@shared/settings';
import type { ChatProvider, ChatRequest } from '@main/ai/chat';
import { createChatRunner } from '@main/ai/chatRunner';
import { AiError } from '@main/ai/errors';
import type { RunEvent } from '@main/ai/fallback';
import { UsageMeter, type UsageStore } from '@main/ai/usageMeter';
import { memoriesMayGoTo, memoryFilter } from '@main/memory/consent';

// P5-C: what the user said about the cloud ("Use my memories when a task is planned in the cloud", off until they turn it on) is
// what decides, for every provider that the runner tries, whether the memories of a request are given to it.

const info = (id: string, local: boolean): ProviderInfo => ({
  id,
  label: id.toUpperCase(),
  kind: 'openai-compatible',
  model: `${id}-model`,
  local,
  tier: 'balanced',
  capabilities: ['tools'],
  price: local ? null : { inputPerMillion: 1, outputPerMillion: 1 },
});

describe('memoriesMayGoTo', () => {
  it.each([
    ['a model on this PC, with the switch off', true, false, true],
    ['a model on this PC, with the switch on', true, true, true],
    ['a model in the cloud, with the switch off', false, false, false],
    ['a model in the cloud, with the switch on', false, true, true],
  ] as const)('says, for %s: %s', (_what, local, on, expected) => {
    expect(memoriesMayGoTo({ local }, { useWithCloud: on })).toBe(expected);
  });
});

// p5-security-review #2 and p5-code-review P0 #2: what the runner asks for each provider that it tries. A block that the memory has moved on from
// (a forget, the switch) is sent to no provider, one on this PC included; what the user said about the cloud decides the rest.
describe('memoryFilter', () => {
  const BLOCK = '<memory-1>\n1. my sister is called Maya\n</memory-1>';
  function filter(useWithCloud: boolean, live: (block: string) => boolean = () => true) {
    const settings = { useWithCloud };
    const asked = vi.fn(live);
    const ask = memoryFilter({ memory: () => settings, isLive: asked });
    return { ask, asked, settings };
  }

  it.each([
    ['a model on this PC', true, false, true],
    ['a model in the cloud, with the switch off', false, false, false],
    ['a model in the cloud, with the switch on', false, true, true],
  ] as const)(
    'lets a block that is still good go as the switch says, to %s',
    (_what, local, on, expected) => {
      const { ask } = filter(on);
      expect(ask({ local }, BLOCK)).toBe(expected);
    },
  );

  it.each([
    ['a model on this PC', true],
    ['a model in the cloud, with the switch on', false],
  ] as const)('lets no block that the memory has moved on from go to %s', (_what, local) => {
    const { ask, asked } = filter(true, () => false);
    expect(ask({ local }, BLOCK)).toBe(false);
    expect(asked).toHaveBeenCalledWith(BLOCK);
  });

  it.each([
    ['a model on this PC', true, false, true],
    ['a model in the cloud, with the switch off', false, false, false],
    ['a model in the cloud, with the switch on', false, true, true],
  ] as const)(
    'lets a conversation that holds what the memories said go as the switch says, to %s, and asks nobody whether a block is good',
    (_what, local, on, expected) => {
      const { ask, asked } = filter(on, () => false);
      expect(ask({ local })).toBe(expected);
      expect(asked).not.toHaveBeenCalled();
    },
  );

  it('reads the switch for every question, so that turning it off holds for the very next one', () => {
    const { ask, settings } = filter(true);
    expect(ask({ local: false }, BLOCK)).toBe(true);
    settings.useWithCloud = false;
    expect(ask({ local: false }, BLOCK)).toBe(false);
    expect(ask({ local: false })).toBe(false);
  });
});

describe('the runner that is given it', () => {
  const MARK = 'zq7-remember-blue-heron';
  const BLOCK = `<memory-7f3a>\n1. likes ${MARK}\n</memory-7f3a>`;
  const REQUEST: ChatRequest = {
    messages: [{ role: 'user', content: 'x'.repeat(40) }],
    memory: BLOCK,
  };

  class Store implements UsageStore {
    file: UsageFile = emptyUsageFile();
    get(): UsageFile {
      return this.file;
    }
    update(mutate: (current: UsageFile) => UsageFile | void): UsageFile {
      const result = mutate(this.file);
      if (result !== undefined) this.file = result;
      return this.file;
    }
  }

  function world(providers: readonly ProviderInfo[]) {
    const consent = { useWithCloud: false };
    const settings = SettingsSchema.parse({});
    const received: Array<{ id: string; request: ChatRequest }> = [];
    const runner = createChatRunner({
      registry: {
        list: () => [...providers],
        open: (chosen): ChatProvider => ({
          info: chosen,
          // eslint-disable-next-line @typescript-eslint/require-await
          async *stream(request) {
            received.push({ id: chosen.id, request });
            yield { type: 'text', delta: 'ok' };
            yield { type: 'done', reason: 'stop' };
          },
        }),
      },
      meter: new UsageMeter({
        store: new Store(),
        now: () => new Date(2026, 11, 18, 12).getTime(),
        limitUsd: () => settings.ai.monthlyLimitUsd,
      }),
      settings: () => settings,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      memoryAllowed: (chosen) => memoriesMayGoTo(chosen, consent),
    });
    const ask = async (): Promise<RunEvent[]> => {
      const events: RunEvent[] = [];
      for await (const event of runner.run(REQUEST, new AbortController().signal))
        events.push(event);
      return events;
    };
    const sent = (index: number): string => JSON.stringify(received[index]?.request ?? null);
    return { consent, ask, sent };
  }

  it('gives the memories to a model in the cloud only while the switch is on, and reads the switch at each request', async () => {
    const { consent, ask, sent } = world([info('cloud', false)]);
    await ask();
    consent.useWithCloud = true;
    await ask();
    consent.useWithCloud = false;
    await ask();
    expect(sent(0)).not.toContain(MARK);
    expect(sent(1)).toContain(MARK);
    expect(sent(2)).not.toContain(MARK);
  });

  it('gives the memories to a model on this PC whether the switch is on or off, and says that they were given', async () => {
    const { consent, ask, sent } = world([info('here', true)]);
    const events = await ask();
    consent.useWithCloud = true;
    await ask();
    expect(sent(0)).toContain(MARK);
    expect(sent(1)).toContain(MARK);
    expect(events.filter((event) => event.type === 'memory')).toMatchObject([
      { included: true, info: { id: 'here' } },
    ]);
  });
});

// p5-security-review #2 and p5-code-review P0 #2: the block is made before the models are tried, and a model on this PC can take a long time to
// fail. What the user forgets, or switches off, while it works is not given to the model in the cloud that takes over from it.
describe('the runner with the filter of the application, and a memory that changes while a model works', () => {
  const MARK = 'zq7-remember-blue-heron';
  const BLOCK = `<memory-7f3a>\n1. likes ${MARK}\n</memory-7f3a>`;
  const REQUEST: ChatRequest = {
    messages: [{ role: 'user', content: 'x'.repeat(40) }],
    memory: BLOCK,
  };

  class Store implements UsageStore {
    file: UsageFile = emptyUsageFile();
    get(): UsageFile {
      return this.file;
    }
    update(mutate: (current: UsageFile) => UsageFile | void): UsageFile {
      const result = mutate(this.file);
      if (result !== undefined) this.file = result;
      return this.file;
    }
  }

  /** The model on this PC fails after the user did something meanwhile; the one in the cloud answers. */
  function world(
    whileItWorks: (state: {
      consent: { useWithCloud: boolean };
      memory: { live: boolean };
    }) => void,
  ) {
    const consent = { useWithCloud: true };
    const memory = { live: true };
    const settings = SettingsSchema.parse({});
    const received: Array<{ id: string; request: ChatRequest }> = [];
    const runner = createChatRunner({
      registry: {
        list: () => [info('here', true), info('cloud', false)],
        open: (chosen): ChatProvider => ({
          info: chosen,
          // eslint-disable-next-line @typescript-eslint/require-await
          async *stream(request) {
            received.push({ id: chosen.id, request });
            if (chosen.local) {
              whileItWorks({ consent, memory });
              throw new AiError('server', 'the model had a problem');
            }
            yield { type: 'text', delta: 'ok' };
            yield { type: 'done', reason: 'stop' };
          },
        }),
      },
      meter: new UsageMeter({
        store: new Store(),
        now: () => new Date(2026, 11, 18, 12).getTime(),
        limitUsd: () => settings.ai.monthlyLimitUsd,
      }),
      settings: () => settings,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      memoryAllowed: memoryFilter({
        memory: () => consent,
        isLive: (block) => memory.live && block === BLOCK,
      }),
    });
    const ask = async (): Promise<RunEvent[]> => {
      const events: RunEvent[] = [];
      for await (const event of runner.run(REQUEST, new AbortController().signal))
        events.push(event);
      return events;
    };
    const sentTo = (id: string): string =>
      JSON.stringify(received.find((entry) => entry.id === id)?.request ?? null);
    return { consent, memory, ask, sentTo };
  }

  it('gives the cloud model the block that the model on this PC had, when nothing changed meanwhile and the user allowed the cloud', async () => {
    const { ask, sentTo } = world(() => undefined);
    const events = await ask();
    expect(sentTo('here')).toContain(MARK);
    expect(sentTo('cloud')).toContain(MARK);
    expect(events.filter((event) => event.type === 'memory')).toMatchObject([
      { included: true, info: { id: 'here' } },
      { included: true, info: { id: 'cloud' } },
    ]);
  });

  it('does not give it the block that the user forgot while the model on this PC was working, though the user allowed the cloud: it answers without it', async () => {
    const { ask, sentTo } = world(({ memory }) => {
      memory.live = false;
    });
    const events = await ask();
    expect(sentTo('here')).toContain(MARK);
    expect(sentTo('cloud')).not.toContain(MARK);
    expect(sentTo('cloud')).not.toContain('memory');
    expect(events.filter((event) => event.type === 'memory')).toMatchObject([
      { included: true, info: { id: 'here' } },
      { included: false, info: { id: 'cloud' } },
    ]);
  });

  it('does not give it a block that is not good any more to a model on this PC either: the one that comes first is not given what was forgotten', async () => {
    const state = world(() => undefined);
    state.memory.live = false;
    await state.ask();
    expect(state.sentTo('here')).not.toContain(MARK);
  });

  it('does not give it the block either when the user turned the switch for the cloud off while the model on this PC was working', async () => {
    const { ask, sentTo } = world(({ consent }) => {
      consent.useWithCloud = false;
    });
    await ask();
    expect(sentTo('here')).toContain(MARK);
    expect(sentTo('cloud')).not.toContain(MARK);
  });
});

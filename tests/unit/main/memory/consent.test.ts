import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { emptyUsageFile, type UsageFile } from '@shared/ai/usage';
import { SettingsSchema } from '@shared/settings';
import type { ChatProvider, ChatRequest } from '@main/ai/chat';
import { createChatRunner } from '@main/ai/chatRunner';
import type { RunEvent } from '@main/ai/fallback';
import { UsageMeter, type UsageStore } from '@main/ai/usageMeter';
import { memoriesMayGoTo } from '@main/memory/consent';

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

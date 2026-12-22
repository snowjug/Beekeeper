import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ProviderInfo } from '@shared/ai/providers';
import { emptyUsageFile, type UsageFile } from '@shared/ai/usage';
import { SettingsSchema } from '@shared/settings';
import { addUsage, emptyUsage } from '@shared/hive/monitor';
import type { AgentUsage } from '@shared/hive/task';
import type { ChatEvent, ChatProvider, ChatRequest } from '@main/ai/chat';
import { createChatRunner } from '@main/ai/chatRunner';
import { AiError } from '@main/ai/errors';
import { UsageMeter, type UsageStore } from '@main/ai/usageMeter';
import type { GuardTask } from '@main/guardian/gate';
import { TaskTree } from '@main/guardian/tree';
import { runPlan, type PlanEvent } from '@main/hive/queen/planner';
import type { ToolRunner } from '@main/hive/tools/executor';
import { Toolbox } from '@main/hive/tools/toolbox';
import { defineTool } from '@main/hive/tools/types';
import { createFakeLogger } from '../../commands/helpers';

// AG-16: what a task used is the figure that the meter counted, as the page of spending shows it: the real runner and the real meter answer for a planner that asks them, and what the planner is told
// of each request, added up, is what the meter holds, whichever way the requests went (an answer, a tool call, a provider that failed after it was asked).

const cloud = (id: string, input: number, output: number): ProviderInfo => ({
  id,
  label: id.toUpperCase(),
  kind: 'openai-compatible',
  model: `${id}-model`,
  local: false,
  tier: 'deliberate',
  capabilities: ['tools'],
  price: { inputPerMillion: input, outputPerMillion: output },
});
const LOCAL: ProviderInfo = {
  id: 'local',
  label: 'LOCAL',
  kind: 'openai-compatible',
  model: 'local-model',
  local: true,
  tier: 'deliberate',
  capabilities: ['tools'],
  price: null,
};

class MemoryStore implements UsageStore {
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

type Behaviour = readonly (ChatEvent | Error)[];

function world(providers: readonly ProviderInfo[], behaviours: Record<string, Behaviour[]>) {
  const meter = new UsageMeter({
    store: new MemoryStore(),
    now: () => new Date(2026, 11, 18, 12).getTime(),
    limitUsd: () => null,
  });
  const next = new Map(Object.entries(behaviours).map(([id, list]) => [id, [...list]]));
  const runner = createChatRunner({
    registry: {
      list: () => [...providers],
      open: (info): ChatProvider => ({
        info,
        // eslint-disable-next-line @typescript-eslint/require-await
        async *stream(_request: ChatRequest) {
          const script = next.get(info.id)?.shift();
          if (script === undefined) throw new Error(`no answer is scripted for ${info.id}`);
          for (const step of script) {
            if (step instanceof Error) throw step;
            yield step;
          }
        },
      }),
    },
    meter,
    settings: () => SettingsSchema.parse({ ai: { answerMode: 'deliberate' } }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
  return { runner, meter };
}

class FakeTask {
  readonly controller = new AbortController();
  readonly taskId = 'task-1';
  readonly tree = new TaskTree('task-1');
  get signal(): AbortSignal {
    return this.controller.signal;
  }
}

async function plan(runner: ReturnType<typeof world>['runner']) {
  const toolbox = new Toolbox([
    defineTool({
      name: 'calculate',
      description: 'Calculates',
      args: z.object({ value: z.string().optional() }).strict(),
      plan: () => ({ ok: false, message: 'not run here' }),
    }),
  ]);
  const runTool: ToolRunner = () =>
    Promise.resolve({
      tool: 'calculate',
      status: 'done',
      summary: 'did it',
      observation: 'ok',
      cards: [],
    });
  const events: PlanEvent[] = [];
  let counter = 0;
  const result = await runPlan(
    {
      model: runner,
      toolbox,
      runTool,
      newId: () => `id-${(counter += 1)}`,
      logger: createFakeLogger(),
    },
    new FakeTask() as unknown as GuardTask,
    { system: 'SYSTEM', instruction: 'do it' },
    { proceed: () => Promise.resolve(true), amendments: () => [], elapsedMs: () => 0 },
    (event) => events.push(event),
  );
  const used = events.reduce<AgentUsage>(
    (sum, event) => (event.type === 'usage' ? addUsage(sum, event.usage) : sum),
    emptyUsage(),
  );
  return { result, events, used };
}

const toolCall: ChatEvent = {
  type: 'tool-call',
  call: { id: 'c1', name: 'calculate', arguments: '{"value":"1"}' },
};
const done = (reason: 'stop' | 'tool-calls'): ChatEvent => ({ type: 'done', reason });

describe('what a task used, and what the meter counted', () => {
  it('is the same figure: the requests of a task that took two turns, as the page of spending shows them', async () => {
    const { runner, meter } = world([cloud('one', 2, 8)], {
      one: [
        [toolCall, { type: 'usage', inputTokens: 1_000, outputTokens: 50 }, done('tool-calls')],
        [
          { type: 'text', delta: 'The answer.' },
          { type: 'usage', inputTokens: 1_200, outputTokens: 20 },
          done('stop'),
        ],
      ],
    });

    const { result, used } = await plan(runner);

    expect(result.state).toBe('succeeded');
    const total = meter.summary().total;
    expect(used).toEqual({
      requests: total.requests,
      inputTokens: total.inputTokens,
      outputTokens: total.outputTokens,
      costUsd: total.costUsd,
      unpricedRequests: total.unpricedRequests,
    });
    expect(used.requests).toBe(2);
    expect(used.inputTokens).toBe(2_200);
  });

  it('counts a provider that failed after its request was sent, and the one that answered after it, each at its own price', async () => {
    const billable = new AiError('network', 'cut off');
    billable.billable = true;
    // The router asks the cheaper first: the one that fails is the cheap one.
    const { runner, meter } = world([cloud('first', 1, 1), cloud('second', 10, 10)], {
      first: [[billable]],
      second: [
        [
          { type: 'text', delta: 'Done.' },
          { type: 'usage', inputTokens: 500, outputTokens: 5 },
          done('stop'),
        ],
      ],
    });

    const { result, used } = await plan(runner);

    expect(result.state).toBe('succeeded');
    const total = meter.summary().total;
    // The first provider may bill for the input that it was sent, and is counted for it, at its price and not at the price of the one that answered.
    expect(used.requests).toBe(2);
    expect(used).toEqual({
      requests: total.requests,
      inputTokens: total.inputTokens,
      outputTokens: total.outputTokens,
      costUsd: total.costUsd,
      unpricedRequests: total.unpricedRequests,
    });
    // Each is counted at its own price: the failed one for the input that it was sent, the one that answered for what it said it used.
    const byProvider = new Map(meter.summary().byProvider.map((entry) => [entry.id, entry.counts]));
    expect(byProvider.get('first')?.requests).toBe(1);
    expect(byProvider.get('second')).toMatchObject({
      requests: 1,
      inputTokens: 500,
      outputTokens: 5,
    });
    expect(used.costUsd).toBeCloseTo(
      (byProvider.get('first')?.costUsd ?? 0) + (byProvider.get('second')?.costUsd ?? 0),
      9,
    );
  });

  it('counts a model on this PC as free, and a model with no price apart', async () => {
    const free = world([LOCAL], {
      local: [[{ type: 'text', delta: 'Done.' }, done('stop')]],
    });
    const { used } = await plan(free.runner);
    expect(used).toMatchObject({ requests: 1, costUsd: 0, unpricedRequests: 0 });

    const unpriced = world([{ ...cloud('x', 1, 1), price: null }], {
      x: [[{ type: 'text', delta: 'Done.' }, done('stop')]],
    });
    const second = await plan(unpriced.runner);
    expect(second.used).toMatchObject({ requests: 1, costUsd: 0, unpricedRequests: 1 });
  });

  it('is told for a request that was cut off after it was counted, and the task fails as it did', async () => {
    const cut = new AiError('network', 'cut off');
    cut.billable = true;
    const { runner, meter } = world([cloud('only', 2, 8)], {
      only: [[{ type: 'text', delta: 'Partly' }, cut]],
    });

    const { result, used } = await plan(runner);

    expect(result.state).toBe('failed');
    expect(used.requests).toBe(meter.summary().total.requests);
    expect(used.requests).toBe(1);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ProviderInfo } from '@shared/ai/providers';
import { emptyUsageFile, type UsageFile } from '@shared/ai/usage';
import { SettingsSchema } from '@shared/settings';
import type { ChatEvent, ChatProvider, ChatRequest } from '@main/ai/chat';
import { createChatRunner } from '@main/ai/chatRunner';
import { AiError } from '@main/ai/errors';
import { UsageMeter, type UsageStore } from '@main/ai/usageMeter';
import type { GuardTask } from '@main/guardian/gate';
import { TaskTree } from '@main/guardian/tree';
import { runPlan, type PlanControl } from '@main/hive/queen/planner';
import type { StepOutcome } from '@main/hive/tools/executor';
import { Toolbox } from '@main/hive/tools/toolbox';
import { defineTool } from '@main/hive/tools/types';
import { memoryFilter } from '@main/memory/consent';
import { createFakeLogger } from '../commands/helpers';

// c-wire 222913 F1, p5-code-review P0 #1, p5-security-review #1: the planner and the real runner together, with the real answer of the user
// about the cloud. A model on this PC that was given the memories said something that carries them, and the next turn is asked of a model
// in the cloud because the one on this PC failed: it has to be asked only when the user allowed the memories to go to the cloud.

const MARK = 'zq7-remember-blue-heron';
const BLOCK = `<memory-7f3a>\n1. my sister lives at ${MARK}\n</memory-7f3a>`;

const model = (id: string, local: boolean): ProviderInfo => ({
  id,
  label: id.toUpperCase(),
  kind: 'openai-compatible',
  model: `${id}-model`,
  local,
  tier: 'deliberate',
  capabilities: ['tools'],
  price: local ? null : { inputPerMillion: 1, outputPerMillion: 1 },
});
const LOCAL = model('local', true);
const CLOUD = model('cloud', false);

type Script = readonly ChatEvent[] | Error;

const saysToCall = (text: string): Script => [
  {
    type: 'tool-call',
    call: { id: 'call-1', name: 'send_message', arguments: JSON.stringify({ value: text }) },
  },
  { type: 'done', reason: 'tool-calls' },
];
const saysDone: Script = [
  { type: 'text', delta: 'Done.' },
  { type: 'done', reason: 'stop' },
];
const failsToAnswer = new AiError('server', 'the model had a problem');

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

class FakeTask {
  readonly controller = new AbortController();
  readonly taskId = 'task-1';
  readonly tree = new TaskTree('task-1');
  get signal(): AbortSignal {
    return this.controller.signal;
  }
  taint(): void {
    // What a task is tainted by is asked about elsewhere: here only what goes to a model is looked at.
  }
}

const outcome = (): StepOutcome => ({
  tool: 'send_message',
  status: 'done',
  summary: 'sent it',
  observation: 'ok',
  cards: [],
});

const control: PlanControl = {
  proceed: () => Promise.resolve(true),
  amendments: () => [],
  elapsedMs: () => 0,
};

/** The planner over the runner of the application, with the models on this PC and in the cloud answering as scripted, in the order that they are asked. */
function world(
  scripts: { local: readonly Script[]; cloud: readonly Script[] },
  useWithCloud: boolean,
) {
  const consent = { useWithCloud };
  /** The memory as it is now: what the user forgot, or switched off, is gone, and the block that was made before is not good any more. */
  const memoryNow = { live: true };
  const settings = SettingsSchema.parse({});
  const queues = { local: [...scripts.local], cloud: [...scripts.cloud] };
  const received: Array<{ id: 'local' | 'cloud'; request: ChatRequest }> = [];
  const runner = createChatRunner({
    registry: {
      list: () => [LOCAL, CLOUD],
      open: (chosen): ChatProvider => ({
        info: chosen,
        // eslint-disable-next-line @typescript-eslint/require-await
        async *stream(request) {
          const id = chosen.id === 'local' ? 'local' : 'cloud';
          received.push({ id, request });
          const next = queues[id].shift();
          if (next === undefined) throw new Error(`${id} was asked more often than scripted`);
          if (next instanceof Error) throw next;
          yield* next;
        },
      }),
    },
    meter: new UsageMeter({
      store: new Store(),
      now: () => new Date(2026, 11, 18, 12).getTime(),
      limitUsd: () => settings.ai.monthlyLimitUsd,
    }),
    settings: () => settings,
    logger: createFakeLogger(),
    memoryAllowed: memoryFilter({
      memory: () => consent,
      isLive: (block) => memoryNow.live && block === BLOCK,
    }),
  });
  const tool = defineTool({
    name: 'send_message',
    description: 'Sends a message',
    args: z.object({ value: z.string().optional() }).strict(),
    plan: () => ({ ok: false, message: 'not run here' }),
  });
  const whenRun: { do: () => void } = { do: () => undefined };
  const start = () =>
    runPlan(
      {
        model: runner,
        toolbox: new Toolbox([tool]),
        runTool: vi.fn(() => {
          whenRun.do();
          return Promise.resolve(outcome());
        }),
        newId: (() => {
          let count = 0;
          return () => `id-${(count += 1)}`;
        })(),
        logger: createFakeLogger(),
      },
      new FakeTask() as unknown as GuardTask,
      {
        system: 'SYSTEM',
        instruction: 'text my sister',
        memory: () => (memoryNow.live ? BLOCK : undefined),
      },
      control,
      () => undefined,
    );
  const asked = (id: 'local' | 'cloud'): ChatRequest[] =>
    received.filter((entry) => entry.id === id).map((entry) => entry.request);
  return { consent, memoryNow, start, asked, whenRun };
}

describe('a task whose model on this PC was given the memories, and that goes on with a model in the cloud', () => {
  it('does not give the cloud model the conversation when the user did not allow it: the model on this PC said the memory, and then failed', async () => {
    const { start, asked } = world(
      { local: [saysToCall(`to ${MARK}`), failsToAnswer], cloud: [saysDone] },
      false,
    );
    const result = await start();
    expect(result.state).toBe('failed');
    expect(asked('local')).toHaveLength(2);
    expect(JSON.stringify(asked('local')[1]?.messages)).toContain(MARK);
    expect(asked('cloud')).toEqual([]);
    expect(result.answer).not.toContain(MARK);
  });

  it('holds the very next request to a switch that the user turned off meanwhile', async () => {
    const { start, asked, whenRun, consent } = world(
      { local: [saysToCall(`to ${MARK}`), failsToAnswer], cloud: [saysDone] },
      true,
    );
    whenRun.do = () => {
      consent.useWithCloud = false;
    };
    const result = await start();
    expect(result.state).toBe('failed');
    expect(asked('cloud')).toEqual([]);
  });

  it('gives it to the cloud model when the user allowed that, as the switch says: the conversation, and the memories with it', async () => {
    const { start, asked } = world(
      { local: [saysToCall(`to ${MARK}`), failsToAnswer], cloud: [saysDone] },
      true,
    );
    const result = await start();
    expect(result.state).toBe('succeeded');
    const [request] = asked('cloud');
    expect(JSON.stringify(request)).toContain(MARK);
    expect(request?.messages.filter((message) => message.content === BLOCK)).toHaveLength(1);
    expect(request).not.toHaveProperty('memoryDerived');
    expect(request).not.toHaveProperty('memory');
  });

  it('does not keep the cloud model out of a conversation that holds nothing that the memories said: the model on this PC failed before it said anything', async () => {
    const { start, asked } = world(
      {
        local: [failsToAnswer, failsToAnswer],
        cloud: [saysToCall('hello'), saysDone],
      },
      false,
    );
    const result = await start();
    expect(result.state).toBe('succeeded');
    expect(asked('cloud')).toHaveLength(2);
    expect(JSON.stringify(asked('cloud'))).not.toContain(MARK);
  });
});

// c-sec 233454 F2 (P1): the same planner and runner, with the user forgetting what the model on this PC said, or switching the memory off, while the task is
// under way (while a step runs, or the user answers a question that carries it). The conversation was made from the memories as they were: it is given to no
// model once they are not, the cloud model that the user allowed the memories to go to included.
describe('a task whose conversation holds a memory that the user forgot, or switched off, while it was under way', () => {
  it('is given to no model, the cloud one that the user allowed included, and ends: the model on this PC said the memory, the user forgot it, and the model failed', async () => {
    const { start, asked, whenRun, memoryNow } = world(
      { local: [saysToCall(`to ${MARK}`), failsToAnswer], cloud: [saysDone] },
      true,
    );
    whenRun.do = () => {
      memoryNow.live = false;
    };
    const result = await start();
    expect(result.state).toBe('failed');
    expect(asked('cloud')).toEqual([]);
    // Not given again to the model on this PC either: what was forgotten is not used after that.
    expect(asked('local')).toHaveLength(1);
    expect(result.answer).toMatch(/memories/);
    expect(result.answer).not.toContain(MARK);
  });

  it('goes on as before while nothing was forgotten, and the conversation goes to the cloud model that the user allowed', async () => {
    const { start, asked } = world(
      { local: [saysToCall(`to ${MARK}`), failsToAnswer], cloud: [saysDone] },
      true,
    );
    const result = await start();
    expect(result.state).toBe('succeeded');
    expect(asked('cloud')).toHaveLength(1);
  });

  it('is not stopped by what was forgotten when no model that was given the memories said anything: the conversation holds nothing of them, and no block is given', async () => {
    const { start, asked, whenRun, memoryNow } = world(
      { local: [failsToAnswer, failsToAnswer], cloud: [saysToCall('hello'), saysDone] },
      false,
    );
    whenRun.do = () => {
      memoryNow.live = false;
    };
    const result = await start();
    expect(result.state).toBe('succeeded');
    expect(asked('cloud').every((request) => !('memory' in request))).toBe(true);
    expect(JSON.stringify(asked('cloud'))).not.toContain(MARK);
  });
});

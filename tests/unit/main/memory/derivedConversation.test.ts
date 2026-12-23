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
import { createMemory } from '@main/memory/compose';
import { MEMORY_BLOCK_HEADER } from '@main/memory/block';
import { memoryFilter } from '@main/memory/consent';
import { parseMemoryRequest } from '@main/memory/grammar';
import type { MemoryFileName, MemoryFiles } from '@main/memory/ports';
import type { SecretCipher } from '@main/services/secureKeys';
import { createFakeLogger } from '../commands/helpers';

// c-cor 014445 F2, the code review and the security review of the phase 5 delta: the real memory, the planner and the runner of the application together. A task is
// given the memories of the user at every turn; what a model that was given them said is in the conversation from then on, and the conversation is held to the
// memory as it was when it was first given them. A fresh recall of the same words after something was forgotten must not make the old conversation good again.

const NOW = new Date(2026, 11, 21, 12);

class FakeFiles implements MemoryFiles {
  readonly bytes = new Map<string, Uint8Array>();
  read(name: MemoryFileName): Uint8Array | null {
    return this.bytes.get(name) ?? null;
  }
  write(name: MemoryFileName, data: Uint8Array): Promise<void> {
    this.bytes.set(name, new Uint8Array(data));
    return Promise.resolve();
  }
  moveAside(): void {
    this.bytes.clear();
  }
  removeStale(): void {
    // A write here is never cut off: there is nothing left behind.
  }
}

/** The cipher of the machine, which seals by reversing. */
const SECRET: SecretCipher = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from([...text].reverse().join(''), 'utf8'),
  decryptString: (sealed) => [...sealed.toString('utf8')].reverse().join(''),
};

/** The memory of the user as the application puts it together, over files that are kept in a list, with what the user says to it. */
function memoryOfTheUser() {
  const state = { enabled: true, isPrivate: false };
  let counter = 0;
  const memory = createMemory({
    dir: 'memory',
    secret: SECRET,
    enabled: () => state.enabled,
    readOnly: () => false,
    isPrivate: () => state.isPrivate,
    changed: () => undefined,
    newId: () => `id-${String((counter += 1)).padStart(5, '0')}`,
    now: () => NOW.getTime(),
    files: new FakeFiles(),
  });
  const say = async (text: string): Promise<void> => {
    const request = parseMemoryRequest(text);
    if (request === null) throw new Error(`not a request to the memory: ${text}`);
    const answer = await memory.assistant.answer(request, NOW);
    if (answer === null) throw new Error(`the memory did not answer: ${text}`);
  };
  return { memory, say, state };
}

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

/**
 * A task of the Queen over the real memory, with the runner of the application: the user allowed the memories to go to the cloud, so that what keeps a model in the
 * cloud from the conversation is the memory (what was forgotten since), and nothing else. The models answer as scripted, in the order that they are asked, and
 * `between` says what the user does to the memory after each step that a model asked for.
 */
async function task(
  scripts: { local: readonly Script[]; cloud: readonly Script[] },
  between: ReadonlyArray<(user: ReturnType<typeof memoryOfTheUser>) => Promise<void>>,
) {
  const user = memoryOfTheUser();
  await user.say('remember that my sister is called Maya');
  const instruction = 'text my sister and my brother';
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
      now: () => NOW.getTime(),
      limitUsd: () => settings.ai.monthlyLimitUsd,
    }),
    settings: () => settings,
    logger: createFakeLogger(),
    // As app.ts wires it: the user lets the memories go to the cloud, and a block is good while the memory is what it was made from.
    memoryAllowed: memoryFilter({
      memory: () => ({ useWithCloud: true }),
      isLive: (block) => user.memory.isLive(block),
    }),
  });
  const steps = [...between];
  const tool = defineTool({
    name: 'send_message',
    description: 'Sends a message',
    args: z.object({ value: z.string().optional() }).strict(),
    plan: () => ({ ok: false, message: 'not run here' }),
  });
  const result = await runPlan(
    {
      model: runner,
      toolbox: new Toolbox([tool]),
      runTool: vi.fn(async () => {
        await steps.shift()?.(user);
        return outcome();
      }),
      newId: (() => {
        let count = 0;
        return () => `id-${(count += 1)}`;
      })(),
      logger: createFakeLogger(),
    },
    new FakeTask() as unknown as GuardTask,
    { system: 'SYSTEM', instruction, memory: () => user.memory.forPlanner(instruction) },
    control,
    () => undefined,
  );
  const asked = (id: 'local' | 'cloud'): ChatRequest[] =>
    received.filter((entry) => entry.id === id).map((entry) => entry.request);
  return { result, asked, user };
}

const teachesLeo = async (user: ReturnType<typeof memoryOfTheUser>): Promise<void> =>
  user.say('remember that my brother is called Leo');
const forgetsLeo = async (user: ReturnType<typeof memoryOfTheUser>): Promise<void> =>
  user.say('forget that');
const nothing = (): Promise<void> => Promise.resolve();

/** The block of the memories that a model was given, which is one more system message of what it was sent. */
const blockOf = (request: ChatRequest | undefined): string => {
  const given = request?.messages.find(
    (message) =>
      message.role === 'system' &&
      typeof message.content === 'string' &&
      message.content.startsWith(MEMORY_BLOCK_HEADER),
  );
  return typeof given?.content === 'string' ? given.content : '';
};

describe('a task that is given the memories turn after turn, and whose conversation holds what was added to them while it was under way', () => {
  it('is given to no model once what was added was forgotten, though the same words are given again: Leo was taught and said, then forgotten, and the memories of the next turn are Maya alone', async () => {
    const { result, asked } = await task(
      {
        local: [saysToCall('to Maya'), saysToCall('Hello Leo'), failsToAnswer],
        cloud: [saysDone],
      },
      [teachesLeo, forgetsLeo],
    );
    expect(result.state).toBe('failed');
    // The model on this PC was asked twice, the cloud model never: the conversation holds "Hello Leo", which the user had forgotten by the third turn.
    expect(asked('local')).toHaveLength(2);
    expect(asked('cloud')).toEqual([]);
    expect(blockOf(asked('local')[0])).toContain('Maya');
    expect(blockOf(asked('local')[0])).not.toContain('Leo');
    expect(blockOf(asked('local')[1])).toContain('Leo');
    expect(result.answer).not.toContain('Leo');
  });

  it('goes on to the cloud model that the user allowed, with the conversation, while nothing was forgotten: the same three turns, and Leo is still there', async () => {
    const { result, asked } = await task(
      {
        local: [saysToCall('to Maya'), saysToCall('Hello Leo'), failsToAnswer],
        cloud: [saysDone],
      },
      [teachesLeo, nothing],
    );
    expect(result.state).toBe('succeeded');
    expect(asked('local')).toHaveLength(3);
    expect(asked('cloud')).toHaveLength(1);
    expect(JSON.stringify(asked('cloud')[0]?.messages)).toContain('Hello Leo');
  });
});

import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ProviderInfo } from '@shared/ai/providers';
import { createFakeLogger } from '../../commands/helpers';
import { AiError } from '@main/ai/errors';
import type { ChatRequest } from '@main/ai/chat';
import type { RunOptions } from '@main/ai/chatRunner';
import type { RunEvent } from '@main/ai/fallback';
import type { GuardTask } from '@main/guardian/gate';
import { TaskTree } from '@main/guardian/tree';
import type { StepOutcome } from '@main/hive/tools/executor';
import { Toolbox } from '@main/hive/tools/toolbox';
import { defineTool } from '@main/hive/tools/types';
import {
  runPlan,
  type PlanControl,
  type PlanEvent,
  type PlanInput,
  type PlannerDeps,
} from '@main/hive/queen/planner';

// P5-C, part 2b: what the planner does with the memories of the user. It asks for them before every turn, gives them to the model as
// the field `memory` of the request (the runner decides, for each provider that is tried, whether they may be sent, and says so in a
// `memory` event), and taints the task the moment that a provider is given them: what a model that has read them does is asked about.

const LOCAL: ProviderInfo = {
  id: 'ollama',
  label: 'Ollama',
  kind: 'openai-compatible',
  model: 'llama3.2',
  local: true,
  tier: 'deliberate',
  capabilities: ['tools'],
  price: null,
};
const CLOUD: ProviderInfo = { ...LOCAL, id: 'cloud', label: 'A cloud model', local: false };
const ANOTHER: ProviderInfo = { ...CLOUD, id: 'another', label: 'Another cloud model' };

const provider = (info: ProviderInfo): RunEvent => ({ type: 'provider', info });
const memory = (included: boolean, info: ProviderInfo): RunEvent => ({
  type: 'memory',
  included,
  info,
});
const text = (delta: string): RunEvent => ({ type: 'text', delta });
const call = (name: string, args: unknown, id = `call-${name}`): RunEvent => ({
  type: 'tool-call',
  call: { id, name, arguments: JSON.stringify(args) },
});
const done: RunEvent = { type: 'done', reason: 'stop' };

type Turn = readonly RunEvent[] | Error;

function scriptedModel(turns: readonly Turn[]) {
  const requests: ChatRequest[] = [];
  const model = {
    // eslint-disable-next-line @typescript-eslint/require-await
    async *run(
      request: ChatRequest,
      _signal: AbortSignal,
      _options?: RunOptions,
    ): AsyncGenerator<RunEvent> {
      requests.push(request);
      const turn = turns[requests.length - 1];
      if (turn === undefined)
        throw new Error('the model was asked more often than the script allows');
      if (turn instanceof Error) throw turn;
      yield* turn;
    },
  };
  return { model, requests };
}

const tool = (name: string) =>
  defineTool({
    name,
    description: `The ${name} tool`,
    args: z.object({ value: z.string().optional() }).strict(),
    plan: () => ({ ok: false, message: 'not run here' }),
  });

const outcome = (): StepOutcome => ({
  tool: 'x',
  status: 'done',
  summary: 'did it',
  observation: 'ok',
  cards: [],
});

class FakeTask {
  readonly controller = new AbortController();
  readonly taskId = 'task-1';
  readonly tree = new TaskTree('task-1');
  readonly taints: string[] = [];
  get signal(): AbortSignal {
    return this.controller.signal;
  }
  taint(note: string): void {
    this.taints.push(note);
  }
}

const control = (overrides: Partial<PlanControl> = {}): PlanControl => ({
  proceed: () => Promise.resolve(true),
  amendments: () => [],
  elapsedMs: () => 0,
  ...overrides,
});

const BLOCK = 'MEMORY-BLOCK: 1. my sister is called Maya';

function setup(
  turns: readonly Turn[],
  input: Partial<PlanInput> = {},
  plan: PlanControl = control(),
) {
  const { model, requests } = scriptedModel(turns);
  const logger = createFakeLogger();
  let counter = 0;
  const deps: PlannerDeps = {
    model,
    toolbox: new Toolbox([tool('calculate'), tool('open_app')]),
    runTool: vi.fn(() => Promise.resolve(outcome())),
    newId: () => `id-${(counter += 1)}`,
    logger,
  };
  const events: PlanEvent[] = [];
  const task = new FakeTask();
  const start = () =>
    runPlan(
      deps,
      task as unknown as GuardTask,
      { system: 'SYSTEM', instruction: 'text my sister', ...input },
      plan,
      (event) => events.push(event),
    );
  return { start, requests, events, task, logger };
}

describe('the memories that a planner gives to the model', () => {
  it('asks for them before every turn, and puts what it was given in the field `memory` of that request, and nowhere else', async () => {
    let asked = 0;
    const world = setup(
      [
        [provider(LOCAL), memory(true, LOCAL), call('calculate', {}), done],
        [text('Done.'), done],
      ],
      { memory: () => `${BLOCK} (asked ${(asked += 1)})` },
    );
    const result = await world.start();
    expect(result.state).toBe('succeeded');
    expect(asked).toBe(2);
    expect(world.requests.map((request) => request.memory)).toEqual([
      `${BLOCK} (asked 1)`,
      `${BLOCK} (asked 2)`,
    ]);
    // It is not a message of the conversation: the runner puts it where the provider may have it, and a provider that may not never sees it.
    for (const request of world.requests) {
      expect(JSON.stringify(request.messages)).not.toContain('MEMORY-BLOCK');
    }
  });

  it('uses what the memory is now, for each turn: a memory that was forgotten after the first turn is not in the second', async () => {
    const blocks = [BLOCK, undefined];
    const world = setup(
      [
        [provider(LOCAL), memory(true, LOCAL), call('calculate', {}), done],
        [text('Done.'), done],
      ],
      { memory: () => blocks.shift() },
    );
    await world.start();
    expect(world.requests[0]?.memory).toBe(BLOCK);
    expect('memory' in (world.requests[1] ?? {})).toBe(false);
  });

  it.each([
    ['gives no memory function', {}],
    ['has nothing to give (undefined)', { memory: () => undefined }],
    ['has nothing to give (an empty block)', { memory: () => '' }],
  ])('leaves the field out of the request when the task %s', async (_what, input) => {
    const world = setup([[text('Done.'), done]], input);
    await world.start();
    expect('memory' in (world.requests[0] ?? {})).toBe(false);
    expect(world.task.taints).toEqual([]);
  });

  it('goes on without the memories, and says so in the log, when they could not be asked for', async () => {
    const throwing = setup([[text('Done.'), done]], {
      memory: () => {
        throw new Error('C:\\Users\\sam\\AppData\\Roaming\\Beekeeper\\memory: cannot be read');
      },
    });
    expect((await throwing.start()).state).toBe('succeeded');
    expect('memory' in (throwing.requests[0] ?? {})).toBe(false);
    expect(throwing.logger.warn).toHaveBeenCalled();
    const rejecting = setup([[text('Done.'), done]], {
      memory: () => Promise.reject(new Error('no')),
    });
    expect((await rejecting.start()).state).toBe('succeeded');
    expect('memory' in (rejecting.requests[0] ?? {})).toBe(false);
  });

  it('does not ask for them for a task that was stopped before its turn', async () => {
    const memoryOf = vi.fn(() => BLOCK);
    const world = setup(
      [[text('Done.'), done]],
      { memory: memoryOf },
      control({ proceed: () => Promise.resolve(false) }),
    );
    const result = await world.start();
    expect(result.state).toBe('cancelled');
    expect(memoryOf).not.toHaveBeenCalled();
    expect(world.requests).toEqual([]);
  });
});

describe('a task whose model was given the memories', () => {
  it('is tainted, once, with a note that says what happened and holds no memory, and the task is told that it is', async () => {
    const world = setup(
      [
        [provider(LOCAL), memory(true, LOCAL), call('calculate', {}), done],
        [provider(LOCAL), memory(true, LOCAL), text('Done.'), done],
      ],
      { memory: () => BLOCK },
    );
    await world.start();
    expect(world.task.taints).toHaveLength(1);
    const note = world.task.taints[0] ?? '';
    expect(note).toContain('Ollama');
    expect(note).not.toContain('Maya');
    expect(note).not.toContain('MEMORY-BLOCK');
    expect(world.events.filter((event) => event.type === 'memories')).toHaveLength(1);
  });

  // What a provider is called is what the user typed in Settings: the note of the audit log names it as the audit log keeps any words of a person.
  it('names the model in the note only when what the user called it is plain, and a label of the name when it is not, and the card says the name that the user gave', async () => {
    const odd: ProviderInfo = { ...LOCAL, id: 'odd', label: 'p&#x61;ssword=hunter2 at home' };
    const world = setup([[provider(odd), memory(true, odd), text('Done.'), done]], {
      memory: () => BLOCK,
    });
    await world.start();
    expect(world.task.taints).toHaveLength(1);
    const note = world.task.taints[0] ?? '';
    expect(note).not.toContain('hunter2');
    expect(note).toMatch(
      new RegExp(
        `^The memories that the user asked Beekeeper to keep were given to \\[text with structure, ${String(odd.label.length)} characters, not shown, [0-9a-f]{8}\\]: a step of this task`,
      ),
    );
    expect(world.events.filter((event) => event.type === 'memories')).toEqual([
      { type: 'memories', label: odd.label, local: true },
    ]);
  });

  it('is not tainted when the provider was not given them (the runner left them out for a model in the cloud)', async () => {
    const world = setup([[provider(CLOUD), memory(false, CLOUD), text('Done.'), done]], {
      memory: () => BLOCK,
    });
    await world.start();
    expect(world.task.taints).toEqual([]);
    expect(world.events.some((event) => event.type === 'memories')).toBe(false);
  });

  it('is tainted by a provider that was given them and failed, when another one answers: what it was given it was given', async () => {
    const world = setup(
      [
        [
          provider(LOCAL),
          memory(true, LOCAL),
          { type: 'fallback', from: LOCAL, to: CLOUD, reason: 'server' },
          provider(CLOUD),
          memory(false, CLOUD),
          text('Done.'),
          done,
        ],
      ],
      { memory: () => BLOCK },
    );
    await world.start();
    expect(world.task.taints).toHaveLength(1);
  });

  // c-wire F1: what the request holds is the answer of the model that answered, but the refusal of a page is for every request of which any model was given the memories.
  it('marks the request as one that was given them when a provider was and failed, and a fallback that was not answered: the page is refused for the whole request', async () => {
    const world = setup(
      [
        [
          provider(LOCAL),
          memory(true, LOCAL),
          { type: 'fallback', from: LOCAL, to: CLOUD, reason: 'server' },
          provider(CLOUD),
          memory(false, CLOUD),
          call('calculate', {}),
          done,
        ],
        [provider(CLOUD), memory(false, CLOUD), text('Done.'), done],
      ],
      { memory: () => BLOCK },
    );

    await world.start();

    expect(world.task.tree.memoryGiven).toBe(true);
    // What the conversation was made from is the block of a turn that was given it and taken as an answer: this one was not.
    expect(world.task.tree.memoryBlock).toBeNull();
    expect(world.requests[1]?.memoryDerived).toBeUndefined();
  });

  it('marks the request the moment that a provider is given them, and not when the turn is over: a model that is still being answered counts', async () => {
    const released = (() => {
      let open: () => void = () => undefined;
      const wait = new Promise<void>((resolve) => {
        open = resolve;
      });
      return { wait, open };
    })();
    const seen: boolean[] = [];
    const world = setup([[text('never used')]], { memory: () => BLOCK });
    const model = {
      async *run(): AsyncGenerator<RunEvent> {
        yield provider(LOCAL);
        yield memory(true, LOCAL);
        seen.push(world.task.tree.memoryGiven);
        await released.wait;
        yield text('Done.');
        yield done;
      },
    };
    // The model of the planner is the one made here, which stops after the memories were given.
    const running = runPlan(
      {
        model,
        toolbox: new Toolbox([tool('calculate')]),
        runTool: vi.fn(() => Promise.resolve(outcome())),
        newId: () => 'id-1',
        logger: createFakeLogger(),
      },
      world.task as unknown as GuardTask,
      { system: 'SYSTEM', instruction: 'text my sister', memory: () => BLOCK },
      control(),
      () => undefined,
    );
    await vi.waitFor(() => expect(world.task.tree.memoryGiven).toBe(true));
    expect(seen).toEqual([true]);
    expect(world.task.tree.memoryBlock).toBeNull();
    released.open();
    await running;
  });

  it('says which provider was given them and whether it is on this PC, so that the card can say where they went', async () => {
    const world = setup([[provider(LOCAL), memory(true, LOCAL), text('Done.'), done]], {
      memory: () => BLOCK,
    });
    await world.start();
    expect(world.events.filter((event) => event.type === 'memories')).toEqual([
      { type: 'memories', label: 'Ollama', local: true },
    ]);
  });

  it('tells it again when a model in the cloud is given them after one on this PC, and once for each of the two kinds, whatever the number of turns', async () => {
    const world = setup(
      [
        [provider(LOCAL), memory(true, LOCAL), call('calculate', {}), done],
        [provider(CLOUD), memory(true, CLOUD), call('calculate', {}, 'call-2'), done],
        [provider(CLOUD), memory(true, CLOUD), call('calculate', {}, 'call-3'), done],
        [provider(LOCAL), memory(true, LOCAL), text('Done.'), done],
      ],
      { memory: () => BLOCK },
    );
    await world.start();
    expect(world.events.filter((event) => event.type === 'memories')).toEqual([
      { type: 'memories', label: 'Ollama', local: true },
      { type: 'memories', label: 'A cloud model', local: false },
    ]);
    expect(world.task.taints).toHaveLength(2);
    expect(world.task.taints[1]).toContain('A cloud model');
    expect(world.task.taints.join(' ')).not.toContain('Maya');
  });

  // p5-code-review P1 (task card): the card names where the memories went, so it is told of every provider that was given them and not of the first
  // one of each kind: a second model in the cloud is one more place that the user is not at.
  it('tells it for every provider that is given them, each once whatever the number of turns, so that the card can name every model in the cloud that had them', async () => {
    const world = setup(
      [
        [provider(CLOUD), memory(true, CLOUD), call('calculate', {}), done],
        [provider(ANOTHER), memory(true, ANOTHER), call('calculate', {}, 'call-2'), done],
        [provider(CLOUD), memory(true, CLOUD), call('calculate', {}, 'call-3'), done],
        [provider(ANOTHER), memory(true, ANOTHER), text('Done.'), done],
      ],
      { memory: () => BLOCK },
    );
    await world.start();
    expect(world.events.filter((event) => event.type === 'memories')).toEqual([
      { type: 'memories', label: 'A cloud model', local: false },
      { type: 'memories', label: 'Another cloud model', local: false },
    ]);
    expect(world.task.taints).toHaveLength(2);
    expect(world.task.taints[1]).toContain('Another cloud model');
  });

  it('tells it again for a provider that goes by the name of one that was given them before, for it is another model', async () => {
    const namesake: ProviderInfo = { ...CLOUD, id: 'namesake' };
    const world = setup(
      [
        [
          provider(CLOUD),
          memory(true, CLOUD),
          { type: 'fallback', from: CLOUD, to: namesake, reason: 'server' },
          provider(namesake),
          memory(true, namesake),
          text('Done.'),
          done,
        ],
      ],
      { memory: () => BLOCK },
    );
    await world.start();
    expect(world.events.filter((event) => event.type === 'memories')).toHaveLength(2);
    expect(world.task.taints).toHaveLength(2);
  });

  // c-adv 095539 F3 [P1]: a provider that the user edits in Settings keeps its id, and the registry reads the settings as they are at each turn. The disclosure was kept by id, so a server on this PC that was
  // changed to an address in the cloud between two turns was not told: the card never named the new place, and the task was not tainted again.
  interface Edited {
    what: string;
    first: ProviderInfo;
    edit: Partial<ProviderInfo>;
  }
  const HERE = 'http://localhost:11434/v1';
  const THERE = 'https://cloud.example/v1';
  const EDITED: readonly Edited[] = [
    {
      what: 'a server on this PC that is at an address in the cloud now',
      first: { ...LOCAL, endpoint: HERE },
      edit: { label: 'New cloud destination', local: false, endpoint: THERE },
    },
    {
      what: 'a model in the cloud that is at another address now',
      first: { ...CLOUD, endpoint: THERE },
      edit: { endpoint: 'https://other.example/v1' },
    },
    {
      what: 'a model in the cloud that is another model now',
      first: { ...CLOUD, endpoint: THERE },
      edit: { model: 'a-bigger-model' },
    },
    {
      what: 'a model in the cloud that goes by another name now',
      first: { ...CLOUD, endpoint: THERE },
      edit: { label: 'My renamed model' },
    },
    {
      what: 'a model in the cloud that is another kind of service now',
      first: { ...CLOUD, endpoint: THERE },
      edit: { kind: 'azure-openai' },
    },
    {
      what: 'a model that is no longer taken for one on this PC',
      first: { ...LOCAL, endpoint: HERE },
      edit: { local: false },
    },
  ];
  it.each(EDITED)(
    'tells it again for a provider with the id of one that was given them before when it was edited between two turns: $what',
    async ({ first, edit }) => {
      const after: ProviderInfo = { ...first, ...edit };
      const world = setup(
        [
          [provider(first), memory(true, first), call('calculate', {}), done],
          [provider(after), memory(true, after), call('calculate', {}, 'call-2'), done],
          [provider(after), memory(true, after), text('Done.'), done],
        ],
        { memory: () => BLOCK },
      );
      await world.start();
      expect(world.events.filter((event) => event.type === 'memories')).toEqual([
        { type: 'memories', label: first.label, local: first.local },
        { type: 'memories', label: after.label, local: after.local },
      ]);
      expect(world.task.taints).toHaveLength(2);
    },
  );

  it('is tainted the moment that it was told, and not when the turn is over: a turn that fails after it still counts', async () => {
    const failing = {
      // eslint-disable-next-line @typescript-eslint/require-await
      async *run(): AsyncGenerator<RunEvent> {
        yield provider(LOCAL);
        yield memory(true, LOCAL);
        throw new AiError('server', 'the model had a problem');
      },
    };
    const task = new FakeTask();
    const result = await runPlan(
      {
        model: failing,
        toolbox: new Toolbox([tool('calculate')]),
        runTool: () => Promise.resolve(outcome()),
        newId: () => 'id',
        logger: createFakeLogger(),
      },
      task as unknown as GuardTask,
      { system: 'SYSTEM', instruction: 'text my sister', memory: () => BLOCK },
      control(),
      () => undefined,
    );
    expect(result.state).toBe('failed');
    expect(task.taints).toHaveLength(1);
  });
});

// p5-code-review P0 #1 and p5-security-review #1: what a model that was given the memories said or asked is in the conversation, and the
// conversation goes on to the next turn, which may be answered by a model in the cloud that was not allowed them. The request says so.
describe('a conversation that holds what a model that was given the memories said', () => {
  const FALLBACK: RunEvent = { type: 'fallback', from: LOCAL, to: CLOUD, reason: 'server' };

  it('is marked from the turn after the one that such a model answered, and not before: the first request holds nothing that it said', async () => {
    const world = setup(
      [
        [provider(LOCAL), memory(true, LOCAL), call('calculate', {}), done],
        [provider(LOCAL), memory(true, LOCAL), call('calculate', {}, 'call-2'), done],
        [text('Done.'), done],
      ],
      { memory: () => BLOCK },
    );
    await world.start();
    expect(world.requests.map((request) => request.memoryDerived)).toEqual([
      undefined,
      BLOCK,
      BLOCK,
    ]);
    expect('memoryDerived' in (world.requests[0] ?? {})).toBe(false);
  });

  // c-sec 233454 F2 (P1): the conversation holds what the first block said as well as what the latest says, and the memory is under one epoch or another:
  // the request names the first block, which is good only while nothing was forgotten, switched off or made private since the first model read it.
  it('names the first block that a model was given, and keeps it when the turns that follow are given other blocks', async () => {
    const given = [BLOCK, `${BLOCK} and the second`, `${BLOCK} and the third`];
    const queue = [...given];
    const world = setup(
      [
        [provider(LOCAL), memory(true, LOCAL), call('calculate', {}), done],
        [provider(LOCAL), memory(true, LOCAL), call('calculate', {}, 'call-2'), done],
        [text('Done.'), done],
      ],
      { memory: () => queue.shift() },
    );
    await world.start();
    expect(world.requests.map((request) => request.memory)).toEqual(given);
    expect(world.requests.map((request) => request.memoryDerived)).toEqual([
      undefined,
      BLOCK,
      BLOCK,
    ]);
  });

  it('stays marked for a turn that has no block of its own: the memory was switched off, or holds nothing that matches now, but what the model said is still in the conversation', async () => {
    const blocks = [BLOCK, undefined];
    const world = setup(
      [
        [provider(LOCAL), memory(true, LOCAL), call('calculate', {}), done],
        [text('Done.'), done],
      ],
      { memory: () => blocks.shift() },
    );
    await world.start();
    expect('memory' in (world.requests[1] ?? {})).toBe(false);
    expect(world.requests[1]?.memoryDerived).toBe(BLOCK);
  });

  it('is not marked when the model that answered was not given them: the runner left them out for a model in the cloud, and nothing of them is in what it said', async () => {
    const world = setup(
      [
        [provider(CLOUD), memory(false, CLOUD), call('calculate', {}), done],
        [text('Done.'), done],
      ],
      { memory: () => BLOCK },
    );
    await world.start();
    expect(world.requests.map((request) => 'memoryDerived' in request)).toEqual([false, false]);
  });

  it('is not marked when the model that was given them failed before it said anything and another one answered: nothing that it said is in the conversation', async () => {
    const world = setup(
      [
        [
          provider(LOCAL),
          memory(true, LOCAL),
          FALLBACK,
          provider(CLOUD),
          memory(false, CLOUD),
          call('calculate', {}),
          done,
        ],
        [text('Done.'), done],
      ],
      { memory: () => BLOCK },
    );
    await world.start();
    expect('memoryDerived' in (world.requests[1] ?? {})).toBe(false);
  });

  it('is marked when the model that answered is the one that was given them, though another one failed first', async () => {
    const world = setup(
      [
        [
          provider(CLOUD),
          memory(false, CLOUD),
          { type: 'fallback', from: CLOUD, to: LOCAL, reason: 'server' },
          provider(LOCAL),
          memory(true, LOCAL),
          call('calculate', {}),
          done,
        ],
        [text('Done.'), done],
      ],
      { memory: () => BLOCK },
    );
    await world.start();
    expect(world.requests[1]?.memoryDerived).toBe(BLOCK);
  });

  it('is never marked for a task that asks for no memories', async () => {
    const world = setup(
      [
        [provider(LOCAL), call('calculate', {}), done],
        [text('Done.'), done],
      ],
      {},
    );
    await world.start();
    expect(world.requests.map((request) => 'memoryDerived' in request)).toEqual([false, false]);
  });
});

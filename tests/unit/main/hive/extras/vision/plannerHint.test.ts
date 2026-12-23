import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ProviderInfo } from '@shared/ai/providers';
import { AiError } from '@main/ai/errors';
import type { ChatRequest } from '@main/ai/chat';
import type { RunEvent } from '@main/ai/fallback';
import type { GuardTask } from '@main/guardian/gate';
import { TaskTree } from '@main/guardian/tree';
import {
  runPlan,
  type PlanEvent,
  type PlanHint,
  type PlanInput,
  type PlannerDeps,
} from '@main/hive/queen/planner';
import type { StepOutcome } from '@main/hive/tools/executor';
import { Toolbox } from '@main/hive/tools/toolbox';
import { defineTool } from '@main/hive/tools/types';
import { createFakeLogger } from '../../../commands/helpers';

// VI-12 in the planner: the words about the program in front are asked for before every turn and put at the end of that turn's request only, never into the conversation, and the card is told
// once, when a provider is first asked with them.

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
const OTHER: ProviderInfo = { ...LOCAL, id: 'other', label: 'Another model' };

const provider = (info: ProviderInfo = LOCAL): RunEvent => ({ type: 'provider', info });
const text = (delta: string): RunEvent => ({ type: 'text', delta });
const call = (name: string, id = `call-${name}`): RunEvent => ({
  type: 'tool-call',
  call: { id, name, arguments: '{}' },
});
const done: RunEvent = { type: 'done', reason: 'stop' };

type Turn = readonly RunEvent[] | Error;

const HINT = 'THE-HINT: the program in front was Notepad.';

function setup(turns: readonly Turn[], input: Partial<PlanInput> = {}, checked?: string[]) {
  const requests: ChatRequest[] = [];
  const events: PlanEvent[] = [];
  const logger = createFakeLogger();
  let counter = 0;
  const deps: PlannerDeps = {
    model: {
      // eslint-disable-next-line @typescript-eslint/require-await
      async *run(request: ChatRequest): AsyncGenerator<RunEvent> {
        requests.push(request);
        const turn = turns[requests.length - 1];
        if (turn === undefined) throw new Error('the model was asked more often than scripted');
        if (turn instanceof Error) throw turn;
        yield* turn;
      },
    },
    toolbox: new Toolbox([
      defineTool({
        name: 'calculate',
        description: 'calculate',
        args: z.object({}).strict(),
        plan: () => ({ ok: false, message: 'not run here' }),
      }),
    ]),
    runTool: vi.fn((): Promise<StepOutcome> =>
      Promise.resolve({
        tool: 'calculate',
        status: 'done',
        summary: 'did it',
        observation: 'ok',
        cards: [],
      }),
    ),
    ...(checked === undefined ? {} : { checked: new Set(checked) }),
    newId: () => `id-${(counter += 1)}`,
    logger,
  };
  const task = {
    taskId: 'task-1',
    tree: new TaskTree('task-1'),
    signal: new AbortController().signal,
    taint: vi.fn(),
  };
  const start = () =>
    runPlan(
      deps,
      task as unknown as GuardTask,
      { system: 'SYSTEM', instruction: 'close this', ...input },
      { proceed: () => Promise.resolve(true), amendments: () => [], elapsedMs: () => 0 },
      (event) => events.push(event),
    );
  const told = () => events.filter((event) => event.type === 'told');
  return { start, requests, events, told, logger };
}

const notepad = (words: () => string | null): PlanHint => ({ name: 'Notepad', text: words });

describe('the hint about the program in front, in the planner of the Queen', () => {
  it('is asked for before every turn and put at the end of that turn’s request only, as a message of the user, and never into the conversation', async () => {
    let asked = 0;
    const world = setup(
      [
        [provider(), call('calculate'), done],
        [provider(), text('Done.'), done],
      ],
      {
        hint: notepad(() => `${HINT} (${(asked += 1)})`),
      },
    );
    expect((await world.start()).state).toBe('succeeded');
    expect(asked).toBe(2);
    expect(world.requests[0]?.messages.at(-1)).toEqual({ role: 'user', content: `${HINT} (1)` });
    expect(world.requests[1]?.messages.at(-1)).toEqual({ role: 'user', content: `${HINT} (2)` });
    // Only there: the earlier one is not in the next request, and nothing else of a request holds it.
    expect(JSON.stringify(world.requests[1]?.messages.slice(0, -1))).not.toContain('THE-HINT');
    // The rest of the request is what it was: the system message, the request, and then what the task did.
    expect(world.requests[1]?.messages.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'user',
    ]);
  });

  it('is left out of the turns after it was taken back, and the card is not told again', async () => {
    const words = [HINT, null, null];
    const world = setup(
      [
        [provider(), call('calculate', 'a'), done],
        [provider(), call('calculate', 'b'), done],
        [provider(), text('Done.'), done],
      ],
      { hint: notepad(() => words.shift() ?? null) },
    );
    await world.start();
    expect(JSON.stringify(world.requests[0]?.messages)).toContain('THE-HINT');
    expect(JSON.stringify(world.requests[1]?.messages)).not.toContain('THE-HINT');
    expect(JSON.stringify(world.requests[2]?.messages)).not.toContain('THE-HINT');
    expect(world.told()).toEqual([{ type: 'told', name: 'Notepad' }]);
  });

  it('is in the turn that checks the result too, since that is a turn of the task', async () => {
    const world = setup(
      [
        [provider(), call('calculate'), done],
        [provider(), text('Done.'), done],
        [provider(), text('Yes, it is done.'), done],
      ],
      { hint: notepad(() => HINT) },
      ['calculate'],
    );
    await world.start();
    expect(world.requests).toHaveLength(3);
    for (const request of world.requests) {
      expect(request.messages.at(-1)).toEqual({ role: 'user', content: HINT });
    }
    expect(world.told()).toHaveLength(1);
  });

  it('tells the card once, when the first provider is asked with it, also when the runner moves on to another provider', async () => {
    const world = setup(
      [
        [
          provider(),
          { type: 'fallback', from: LOCAL, to: OTHER, reason: 'network' },
          provider(OTHER),
          call('calculate'),
          done,
        ],
        [provider(), text('Done.'), done],
      ],
      { hint: notepad(() => HINT) },
    );
    await world.start();
    expect(world.told()).toEqual([{ type: 'told', name: 'Notepad' }]);
    // After the provider was named, not before: nothing was told of a request that went nowhere.
    const kinds = world.events.map((event) => event.type);
    expect(kinds.indexOf('told')).toBeGreaterThan(kinds.indexOf('model'));
  });

  it('does not tell the card that it was told when no provider was asked', async () => {
    const world = setup([new AiError('no-provider', 'No model is set up.')], {
      hint: notepad(() => HINT),
    });
    expect((await world.start()).state).toBe('failed');
    expect(world.told()).toEqual([]);
  });

  it('tells the card from the first turn that carries it, when the turns before it carried none', async () => {
    const words = [null, HINT];
    const world = setup(
      [
        [provider(), call('calculate'), done],
        [provider(), text('Done.'), done],
      ],
      {
        hint: notepad(() => words.shift() ?? null),
      },
    );
    await world.start();
    expect(JSON.stringify(world.requests[0]?.messages)).not.toContain('THE-HINT');
    expect(world.told()).toHaveLength(1);
  });

  it.each([
    ['is given no hint', {}],
    ['has a hint with nothing to say (null)', { hint: notepad(() => null) }],
    ['has a hint with nothing to say (empty words)', { hint: notepad(() => '') }],
  ])('adds nothing and tells nothing when the task %s', async (_what, input) => {
    const world = setup([[provider(), text('Done.'), done]], input);
    await world.start();
    expect(world.requests[0]?.messages.map((message) => message.role)).toEqual(['system', 'user']);
    expect(world.told()).toEqual([]);
  });

  it('goes on without it, and says so in the log without the words, when the words cannot be had', async () => {
    const world = setup([[provider(), text('Done.'), done]], {
      hint: notepad(() => {
        throw new Error('Notepad could not be asked');
      }),
    });
    expect((await world.start()).state).toBe('succeeded');
    expect(world.requests[0]?.messages.map((message) => message.role)).toEqual(['system', 'user']);
    expect(world.told()).toEqual([]);
    expect(world.logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(world.logger.warn.mock.calls)).not.toContain('Notepad could');
  });
});

import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Picture } from '@shared/cards';
import type { ProviderInfo } from '@shared/ai/providers';
import { createFakeLogger } from '../../commands/helpers';
import { AiError, failureMessage } from '@main/ai/errors';
import type { ChatMessage, ChatRequest, ToolCall } from '@main/ai/chat';
import type { RunHooks, RunOptions } from '@main/ai/chatRunner';
import type { CountedUsage } from '@main/ai/usageMeter';
import type { RunEvent } from '@main/ai/fallback';
import type { GuardTask } from '@main/guardian/gate';
import { TaskTree } from '@main/guardian/tree';
import { Toolbox } from '@main/hive/tools/toolbox';
import { defineTool } from '@main/hive/tools/types';
import type { StepOutcome, ToolRunner } from '@main/hive/tools/executor';
import {
  DEFAULT_BUDGET,
  runPlan,
  type PlanControl,
  type PlanEvent,
  type PlannerDeps,
} from '@main/hive/queen/planner';
import { plannerPrompt, toLocalIso } from '@main/hive/queen/prompt';
import { BUILTIN_ROLES } from '@shared/hive/agents/roles';

const MODEL: ProviderInfo = {
  id: 'ollama',
  label: 'Ollama',
  kind: 'openai-compatible',
  model: 'llama3.2',
  local: true,
  tier: 'deliberate',
  capabilities: ['tools'],
  price: null,
};

const text = (delta: string): RunEvent => ({ type: 'text', delta });
const call = (name: string, args: unknown, id = `call-${name}`): RunEvent => ({
  type: 'tool-call',
  call: { id, name, arguments: JSON.stringify(args) },
});
const done: RunEvent = { type: 'done', reason: 'stop' };

/** What the model says, or fails with, or says after the runner has told what it was counted for (`counted`, one for each provider that was asked), the way the real one does. */
type Counted = { counted: readonly CountedUsage[]; events: readonly RunEvent[]; fails?: Error };
type Turn = readonly RunEvent[] | Error | Counted;

function scriptedModel(turns: readonly Turn[]) {
  const requests: ChatRequest[] = [];
  const optionsSeen: Array<RunOptions | undefined> = [];
  const model = {
    // eslint-disable-next-line @typescript-eslint/require-await
    async *run(
      request: ChatRequest,
      _signal: AbortSignal,
      options?: RunOptions,
      hooks?: RunHooks,
    ): AsyncGenerator<RunEvent> {
      requests.push(request);
      optionsSeen.push(options);
      const turn = turns[requests.length - 1];
      if (turn === undefined)
        throw new Error('the model was asked more often than the script allows');
      if (turn instanceof Error) throw turn;
      if (!Array.isArray(turn)) {
        const scripted = turn as Counted;
        for (const counted of scripted.counted) hooks?.counted?.(counted);
        if (scripted.fails !== undefined) throw scripted.fails;
        yield* scripted.events;
        return;
      }
      yield* turn as readonly RunEvent[];
    },
  };
  return { model, requests, optionsSeen };
}

const tool = (name: string) =>
  defineTool({
    name,
    description: `The ${name} tool`,
    args: z.object({ value: z.string().optional() }).strict(),
    plan: () => ({ ok: false, message: 'not run here' }),
  });

function outcome(overrides: Partial<StepOutcome> = {}): StepOutcome {
  return {
    tool: 'x',
    status: 'done',
    summary: 'did it',
    observation: 'ok',
    cards: [],
    ...overrides,
  };
}

class FakeTask {
  readonly controller = new AbortController();
  readonly taskId = 'task-1';
  readonly tree = new TaskTree('task-1');
  get signal(): AbortSignal {
    return this.controller.signal;
  }
}

function control(overrides: Partial<PlanControl> = {}): PlanControl {
  return {
    proceed: () => Promise.resolve(true),
    amendments: () => [],
    elapsedMs: () => 0,
    ...overrides,
  };
}

function setup(
  turns: readonly Turn[],
  runTool?: ToolRunner,
  own?: PlannerDeps['own'],
  extra: Partial<PlannerDeps> = {},
) {
  const { model, requests, optionsSeen } = scriptedModel(turns);
  const toolbox = new Toolbox([
    tool('calculate'),
    tool('open_app'),
    tool('set_volume'),
    tool('ask_user'),
  ]);
  const run = vi.fn(runTool ?? (() => Promise.resolve(outcome())));
  let counter = 0;
  const logger = createFakeLogger();
  const deps: PlannerDeps = {
    model,
    toolbox,
    runTool: run,
    ...(own === undefined ? {} : { own }),
    newId: () => `id-${(counter += 1)}`,
    logger,
    ...extra,
  };
  const events: PlanEvent[] = [];
  const task = new FakeTask();
  const start = (
    input: Partial<Parameters<typeof runPlan>[2]> = {},
    plan: PlanControl = control(),
  ) =>
    runPlan(
      deps,
      task as unknown as GuardTask,
      { system: 'SYSTEM', instruction: 'do it', ...input },
      plan,
      (event) => events.push(event),
    );
  return { start, requests, optionsSeen, run, events, task, logger };
}

const kinds = (events: readonly PlanEvent[]): string[] => events.map((event) => event.type);
const roles = (messages: readonly ChatMessage[]): string[] =>
  messages.map((message) => message.role);

describe('a turn that the model did not finish', () => {
  const length: RunEvent = { type: 'done', reason: 'length' };
  const filtered: RunEvent = { type: 'done', reason: 'filtered' };

  it('is not an answer: the text that was cut off is shown as cut off, and the task did not go well', async () => {
    const { start, run } = setup([[text('The first half of the answ'), length]]);
    const result = await start();
    expect(result.state).toBe('failed');
    expect(result.answer).toContain('The first half of the answ');
    expect(result.answer).toContain('cut off');
    expect(run).not.toHaveBeenCalled();
  });

  it('is not "Done." when nothing was said before it was cut off', async () => {
    const { start } = setup([[length]]);
    const result = await start();
    expect(result.state).toBe('failed');
    expect(result.answer).toContain('cut off');
    expect(result.answer).not.toBe('Done.');
  });

  it('runs no call that was part of it, however complete the call looks', async () => {
    const { start, run } = setup([[call('calculate', { value: '2+2' }), length]]);
    const result = await start();
    expect(result.state).toBe('failed');
    expect(run).not.toHaveBeenCalled();
  });

  it('is not an answer either when the model filtered it: nothing is run, and the task says why', async () => {
    const { start, run } = setup([[call('calculate', { value: '2+2' }), filtered]]);
    const result = await start();
    expect(result.state).toBe('failed');
    expect(result.answer).toContain('declined');
    expect(run).not.toHaveBeenCalled();
  });

  it('does not stop a task that was already done when only the check of the result is cut off', async () => {
    const { start } = setup(
      [
        [call('calculate', { value: '1' }), done],
        [text('It is open.'), done],
        [text('CHEC'), length],
      ],
      undefined,
      undefined,
      { checked: new Set(['calculate']) },
    );
    const result = await start();
    expect(result.state).toBe('succeeded');
    expect(result.answer).toContain('It is open.');
    expect(result.answer).toContain('could not check');
  });
});

describe('a request that needs no tool', () => {
  it('is answered at once, by a model that is asked for careful thinking and for tools', async () => {
    const { start, requests, optionsSeen, run, events } = setup([[text('Hello there.'), done]]);
    const result = await start();
    expect(result).toEqual({ state: 'succeeded', answer: 'Hello there.', steps: 1, toolCalls: 0 });
    expect(run).not.toHaveBeenCalled();
    expect(kinds(events)).toEqual(['thinking']);
    expect(optionsSeen).toEqual([{ needs: ['tools'], mode: 'deliberate' }]);
    expect(requests[0]?.messages).toEqual([
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: 'do it' },
    ]);
    expect(requests[0]?.toolChoice).toBe('auto');
    expect(requests[0]?.tools?.map((definition) => definition.name)).toEqual([
      'calculate',
      'open_app',
      'set_volume',
      'ask_user',
    ]);
  });

  it('says "Done." when the model has nothing to say', async () => {
    const { start } = setup([[done]]);
    expect(await start()).toMatchObject({ state: 'succeeded', answer: 'Done.' });
  });

  it('tells a bee the note of the planner as a second message of the user, after the request, and nothing is added when there is none', async () => {
    const { start, requests } = setup([[text('The weather is mild.'), done]]);
    await start({ briefing: 'The planner’s note: find the weather in Paris.' });
    expect(requests[0]?.messages).toEqual([
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: 'do it' },
      { role: 'user', content: 'The planner’s note: find the weather in Paris.' },
    ]);
  });
});

describe('a request that takes tools', () => {
  it('asks for the tools again at every turn, for the task it runs, so that a tool can appear', async () => {
    const unlocked = { value: false };
    const askedAbout: Array<string | undefined> = [];
    const toolbox = new Toolbox([tool('open_app'), tool('click')], {
      visible: (candidate, scope) => {
        askedAbout.push(scope.taskId);
        return candidate.name !== 'click' || unlocked.value;
      },
    });
    const { start, requests } = setup(
      [
        [call('open_app', {}), done],
        [text('Done.'), done],
      ],
      () => {
        unlocked.value = true;
        return Promise.resolve(outcome());
      },
      undefined,
      { toolbox },
    );
    await start();
    expect(requests[0]?.tools?.map((spec) => spec.name)).toEqual(['open_app']);
    expect(requests[1]?.tools?.map((spec) => spec.name)).toEqual(['open_app', 'click']);
    expect(new Set(askedAbout)).toEqual(new Set(['task-1']));
  });

  it('runs what the model calls, tells it what happened, and goes on until it answers', async () => {
    const { start, requests, run, events } = setup(
      [
        [text('Let me work that out.'), call('calculate', { value: '15% of 2400' }), done],
        [text('It is 360.'), done],
      ],
      () =>
        Promise.resolve(
          outcome({
            tool: 'calculate',
            summary: 'Calculate 15% of 2400',
            observation: '15% of 2400 = 360',
          }),
        ),
    );
    const result = await start();
    expect(result).toEqual({ state: 'succeeded', answer: 'It is 360.', steps: 2, toolCalls: 1 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toMatchObject({
      name: 'calculate',
      arguments: '{"value":"15% of 2400"}',
    });

    const second = requests[1]?.messages ?? [];
    expect(roles(second)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(second[2]).toMatchObject({
      role: 'assistant',
      content: 'Let me work that out.',
      toolCalls: [{ id: 'call-calculate', name: 'calculate' }],
    });
    expect(second[3]).toEqual({
      role: 'tool',
      toolCallId: 'call-calculate',
      content: '15% of 2400 = 360',
    });

    expect(kinds(events)).toEqual([
      'thinking',
      'message',
      'step-started',
      'step-finished',
      'thinking',
    ]);
    expect(events[1]).toEqual({ type: 'message', text: 'Let me work that out.' });
    expect(events[3]).toMatchObject({
      type: 'step-finished',
      tool: 'calculate',
      outcome: { status: 'done' },
    });
  });

  it('runs several calls of one turn in order, one at a time, and answers each of them', async () => {
    const order: string[] = [];
    const { start, requests } = setup(
      [
        [call('open_app', { value: 'word' }, 'a'), call('set_volume', { value: 'up' }, 'b'), done],
        [text('Both done.'), done],
      ],
      async (toolCall: ToolCall) => {
        order.push(`start ${toolCall.name}`);
        await Promise.resolve();
        order.push(`end ${toolCall.name}`);
        return outcome({ observation: `${toolCall.name} ok` });
      },
    );
    await start();
    expect(order).toEqual(['start open_app', 'end open_app', 'start set_volume', 'end set_volume']);
    const tools = (requests[1]?.messages ?? []).filter((message) => message.role === 'tool');
    expect(tools).toEqual([
      { role: 'tool', toolCallId: 'a', content: 'open_app ok' },
      { role: 'tool', toolCallId: 'b', content: 'set_volume ok' },
    ]);
  });

  it('runs at most four calls of one turn, and tells the model about the rest', async () => {
    const calls = Array.from({ length: 6 }, (_, index) =>
      call('calculate', { value: String(index) }, `c${index}`),
    );
    const { start, requests, run } = setup([
      [...calls, done],
      [text('ok'), done],
    ]);
    await start();
    expect(run).toHaveBeenCalledTimes(4);
    const tools = (requests[1]?.messages ?? []).filter((message) => message.role === 'tool');
    expect(tools.map((message) => message.role === 'tool' && message.toolCallId)).toEqual([
      'c0',
      'c1',
      'c2',
      'c3',
      'c4',
      'c5',
    ]);
    expect(tools[5]).toMatchObject({ content: expect.stringContaining('Skipped') as string });
  });

  it('gives a call without an id, or with one that was used, a new id, so that every answer finds its call', async () => {
    const { start, requests } = setup([
      [
        call('calculate', { value: '1' }, ''),
        call('calculate', { value: '2' }, 'same'),
        call('calculate', { value: '3' }, 'same'),
        done,
      ],
      [text('ok'), done],
    ]);
    await start();
    const messages = requests[1]?.messages ?? [];
    const assistant = messages.find((message) => message.role === 'assistant');
    const ids =
      assistant?.role === 'assistant' ? (assistant.toolCalls ?? []).map((item) => item.id) : [];
    expect(new Set(ids).size).toBe(3);
    expect(ids).toContain('same');
    const answered = messages.flatMap((message) =>
      message.role === 'tool' ? [message.toolCallId] : [],
    );
    expect(answered).toEqual(ids);
  });

  it("hands a call to the planner's own tool when it has one, and not to Guardian", async () => {
    const ask = vi.fn(() =>
      Promise.resolve(
        outcome({ tool: 'ask_user', observation: 'The user answered: "priya@example.com".' }),
      ),
    );
    const { start, run, requests } = setup(
      [
        [call('ask_user', { value: 'Whose address?' }), done],
        [text('Thanks.'), done],
      ],
      undefined,
      { ask_user: ask },
    );
    const result = await start();
    expect(result.state).toBe('succeeded');
    expect(ask).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(requests[1]?.messages.at(-1)).toMatchObject({
      role: 'tool',
      content: expect.stringContaining('priya@example.com') as string,
    });
  });

  it.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__', 'isPrototypeOf'])(
    'does not take a tool called "%s" for its own: the name goes to Guardian\'s tools like any unknown name',
    async (name) => {
      const ask = vi.fn(() => Promise.resolve(outcome({ tool: 'ask_user' })));
      const { start, run, requests } = setup(
        [
          [call(name, {}), done],
          [text('Done.'), done],
        ],
        () =>
          Promise.resolve(
            outcome({
              tool: name,
              status: 'refused',
              observation: `There is no tool called "${name}".`,
            }),
          ),
        { ask_user: ask },
      );
      const result = await start();
      expect(result.state).toBe('succeeded');
      expect(run).toHaveBeenCalledTimes(1);
      expect(ask).not.toHaveBeenCalled();
      expect(requests[1]?.messages.at(-1)).toMatchObject({
        role: 'tool',
        content: expect.stringContaining('There is no tool called') as string,
      });
    },
  );
});

describe('what the model is told about the model', () => {
  it('shows which model plans, and why another took over', async () => {
    const other: ProviderInfo = {
      ...MODEL,
      id: 'azure',
      label: 'Azure OpenAI',
      model: 'gpt-4o',
      local: false,
    };
    const { start, events } = setup([
      [
        { type: 'provider', info: other },
        { type: 'fallback', from: other, to: MODEL, reason: 'rate-limit' },
        { type: 'provider', info: MODEL },
        text('Hi.'),
        done,
      ],
    ]);
    await start();
    expect(events.filter((event) => event.type !== 'thinking')).toEqual([
      { type: 'model', model: 'gpt-4o' },
      {
        type: 'notice',
        text: 'Switched from Azure OpenAI to Ollama: it is rate limiting requests.',
      },
      { type: 'model', model: 'llama3.2' },
    ]);
  });
});

describe('a task that is stopped', () => {
  it('ends with nothing more done when a step says the user stopped it', async () => {
    const { start, requests, run } = setup(
      [
        [call('open_app', { value: 'word' }), done],
        [text('should not be asked'), done],
      ],
      () =>
        Promise.resolve(outcome({ status: 'stopped', observation: 'The user stopped the task.' })),
    );
    const result = await start();
    expect(result).toEqual({
      state: 'cancelled',
      answer: 'Stopped. Nothing more was done.',
      steps: 1,
      toolCalls: 1,
    });
    expect(requests).toHaveLength(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not ask a model at all when the task was stopped before it began', async () => {
    const { start, requests, task } = setup([[text('x'), done]]);
    task.controller.abort();
    expect(await start()).toMatchObject({ state: 'cancelled', steps: 0 });
    expect(requests).toHaveLength(0);
  });

  it('ends when the model call is cancelled, or the signal fires while it was asked', async () => {
    const aborted = setup([new AiError('aborted', 'Cancelled.')]);
    expect(await aborted.start()).toMatchObject({ state: 'cancelled' });
    const viaSignal = setup([new TypeError('socket hang up')]);
    viaSignal.task.controller.abort();
    expect(await viaSignal.start()).toMatchObject({ state: 'cancelled' });
  });

  it('is cancelled, not done, when the user cancelled while the answer was collected and the model finished all the same', async () => {
    // A model (or a stream that is cleaned up asynchronously) that does not stop at the signal and ends well.
    let cancel: () => void = () => undefined;
    const { start, task, run } = setup([], undefined, undefined, {
      model: {
        // eslint-disable-next-line @typescript-eslint/require-await
        async *run(): AsyncGenerator<RunEvent> {
          cancel();
          yield text('All done.');
          yield done;
        },
      },
    });
    cancel = () => task.controller.abort();
    const result = await start();
    expect(result.state).toBe('cancelled');
    expect(result.answer).not.toContain('All done');
    expect(run).not.toHaveBeenCalled();
  });

  it('ends when the user cancels while the task waits (a pause)', async () => {
    const { start, requests } = setup([[text('x'), done]]);
    const result = await start({}, control({ proceed: () => Promise.resolve(false) }));
    expect(result.state).toBe('cancelled');
    expect(requests).toHaveLength(0);
  });

  it('waits at a pause before the next call of the same turn, and runs no more after a cancel there', async () => {
    const { start, run } = setup([
      [call('open_app', { value: 'word' }, 'a'), call('set_volume', { value: 'up' }, 'b'), done],
    ]);
    // The top of the loop, then before each call: the user cancels at the second call.
    const answers = [true, true, false];
    let asked = 0;
    const result = await start(
      {},
      control({ proceed: () => Promise.resolve(answers[asked++] ?? false) }),
    );
    expect(result).toMatchObject({ state: 'cancelled', toolCalls: 1 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toMatchObject({ name: 'open_app' });
  });
});

describe('a task that fails', () => {
  it('says in plain words what was wrong with the model, and nothing about what threw', async () => {
    const { start, logger } = setup([
      new AiError('network', failureMessage('network', 'Ollama', true)),
    ]);
    const result = await start();
    expect(result.state).toBe('failed');
    expect(result.answer).toBe(
      'I could not reach Ollama. Make sure it is running on this PC, and check the address in Settings > AI.',
    );
    expect(logger.warn).toHaveBeenCalled();
    const odd = setup([new TypeError('Cannot read properties of undefined')]);
    expect((await odd.start()).answer).toBe(
      'The language model had a problem answering. Try again in a moment.',
    );
  });

  it('stops after the most turns it may take, and says so', async () => {
    const turns = Array.from(
      { length: 5 },
      () => [call('calculate', { value: '1' }), done] as readonly RunEvent[],
    );
    const { start, requests, run } = setup(turns);
    const result = await start({ budget: { ...DEFAULT_BUDGET, maxSteps: 3 } });
    expect(result.state).toBe('failed');
    expect(result.answer).toMatch(/^I stopped after 3 steps without finishing/);
    // One more request is made, to hear that the model is done; what it asks for there is not run.
    expect(requests).toHaveLength(4);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('stops after the most tool calls it may make, even with calls to spare in the turn', async () => {
    const { start, run, requests } = setup([
      [
        call('calculate', { value: '1' }, 'a'),
        call('calculate', { value: '2' }, 'b'),
        call('calculate', { value: '3' }, 'c'),
        done,
      ],
    ]);
    const result = await start({ budget: { ...DEFAULT_BUDGET, maxToolCalls: 2 } });
    expect(run).toHaveBeenCalledTimes(2);
    expect(result.state).toBe('failed');
    // The model asked for a call that was skipped, so it cannot be done: nothing is asked of it again.
    expect(requests).toHaveLength(1);
  });

  it('is done when the work used exactly the turns it was given: saying so is one more turn', async () => {
    const { start, requests, run } = setup([
      [call('calculate', { value: '1' }, 'a'), done],
      [call('calculate', { value: '2' }, 'b'), done],
      [text('Both are done.'), done],
    ]);
    const result = await start({ budget: { ...DEFAULT_BUDGET, maxSteps: 2 } });
    expect(result).toEqual({
      state: 'succeeded',
      answer: 'Both are done.',
      steps: 3,
      toolCalls: 2,
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(requests).toHaveLength(3);
  });

  it('is done when the work used exactly the tool calls it was given', async () => {
    const { start, run } = setup([
      [call('calculate', { value: '1' }, 'a'), done],
      [call('calculate', { value: '2' }, 'b'), done],
      [text('Both are done.'), done],
    ]);
    const result = await start({ budget: { ...DEFAULT_BUDGET, maxToolCalls: 2 } });
    expect(result).toMatchObject({ state: 'succeeded', answer: 'Both are done.', toolCalls: 2 });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('is not done when the model wants one more call than it may make, and that call is not run', async () => {
    const { start, run, requests } = setup([
      [call('calculate', { value: '1' }, 'a'), done],
      [text('I still have to open the file.'), call('open_app', { value: 'x' }, 'b'), done],
    ]);
    const result = await start({ budget: { ...DEFAULT_BUDGET, maxToolCalls: 1 } });
    expect(result).toMatchObject({ state: 'failed', toolCalls: 1 });
    expect(result.answer).toMatch(/^I stopped after 1 step without finishing/);
    expect(run).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(2);
  });

  it('counts the tool calls that the other agents of the task made with its own: the limit is for the whole task', async () => {
    const bees = { calls: 0 };
    const { start, run } = setup(
      [
        [call('calculate', { value: '1' }, 'a'), done],
        [call('calculate', { value: '2' }, 'b'), done],
      ],
      () => {
        // While her first call ran, her bees made three more.
        bees.calls = 3;
        return Promise.resolve(outcome());
      },
    );
    const result = await start(
      { budget: { ...DEFAULT_BUDGET, maxToolCalls: 4 } },
      control({ others: () => bees.calls }),
    );
    // One of her own and three of the bees' are the four that may be made: her second call is not run.
    expect(run).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ state: 'failed', toolCalls: 1 });
  });

  it('skips a call that it asks for later in the same turn when the other agents used the calls meanwhile', async () => {
    const bees = { calls: 0 };
    const { start, run } = setup(
      [[call('calculate', { value: '1' }, 'a'), call('calculate', { value: '2' }, 'b'), done]],
      () => {
        // The first call is the one that hands a part to a bee, which makes three calls of its own.
        bees.calls = 3;
        return Promise.resolve(outcome());
      },
    );
    const result = await start(
      { budget: { ...DEFAULT_BUDGET, maxToolCalls: 4 } },
      control({ others: () => bees.calls }),
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ state: 'failed', toolCalls: 1 });
  });

  it('is done when what the others made leaves it the calls that it used', async () => {
    const { start, run } = setup([
      [call('calculate', { value: '1' }, 'a'), done],
      [call('calculate', { value: '2' }, 'b'), done],
      [text('Both are done.'), done],
    ]);
    const result = await start(
      { budget: { ...DEFAULT_BUDGET, maxToolCalls: 4 } },
      control({ others: () => 2 }),
    );
    expect(result).toMatchObject({ state: 'succeeded', answer: 'Both are done.', toolCalls: 2 });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('stops after the time it may take, a pause not counted', async () => {
    const { start, requests } = setup([[text('x'), done]]);
    const result = await start({}, control({ elapsedMs: () => DEFAULT_BUDGET.maxMillis + 1 }));
    expect(result).toMatchObject({
      state: 'failed',
      answer: expect.stringMatching(/ran out of the time/) as string,
    });
    expect(requests).toHaveLength(0);
  });

  // A model that goes on answering was only looked at between its turns, so it went on past the time of the task for as long as it liked.
  it('ends a request to a model that goes on past the time of the task, a pause not counted', async () => {
    vi.useFakeTimers();
    try {
      const clock = { ms: 0 };
      const signals: AbortSignal[] = [];
      const model = {
        async *run(_request: ChatRequest, signal: AbortSignal): AsyncGenerator<RunEvent> {
          signals.push(signal);
          await new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(new Error('aborted'))),
          );
          yield done;
        },
      };
      const { start } = setup([], undefined, undefined, { model });
      const pending = start({}, control({ elapsedMs: () => clock.ms }));

      // Time that passes while the task is paused is not its own.
      await vi.advanceTimersByTimeAsync(DEFAULT_BUDGET.maxMillis * 2);
      expect(signals[0]?.aborted).toBe(false);
      clock.ms = DEFAULT_BUDGET.maxMillis + 60_000;
      await vi.advanceTimersByTimeAsync(DEFAULT_BUDGET.maxMillis + 60_000);

      expect(await pending).toMatchObject({
        state: 'failed',
        answer: expect.stringMatching(/ran out of the time/) as string,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  describe('holds the time that a task may take also when the model has answered and before every tool', () => {
    const LIMIT = DEFAULT_BUDGET.maxMillis;
    /** A model whose first turn takes `taking` more active milliseconds, as a slow answer does. */
    const slowModel = (clock: { ms: number }, taking: number, first: readonly RunEvent[]) => {
      let turns = 0;
      return {
        // eslint-disable-next-line @typescript-eslint/require-await
        async *run(): AsyncGenerator<RunEvent> {
          turns += 1;
          if (turns === 1) {
            clock.ms += taking;
            yield* first;
          } else {
            yield text('All done.');
            yield done;
          }
        },
      };
    };

    it('runs no tool that the model asked for after the time was up', async () => {
      const clock = { ms: 0 };
      const { start, run } = setup([], undefined, undefined, {
        model: slowModel(clock, LIMIT + 1, [call('set_volume', { value: '10' }), done]),
      });
      const result = await start({}, control({ elapsedMs: () => clock.ms }));
      expect(run).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        state: 'failed',
        answer: expect.stringMatching(/ran out of the time/) as string,
      });
    });

    it('runs the tool when the time is exactly used up and not more', async () => {
      const clock = { ms: 0 };
      const { start, run } = setup([], undefined, undefined, {
        model: slowModel(clock, LIMIT, [call('set_volume', { value: '10' }), done]),
      });
      const result = await start({}, control({ elapsedMs: () => clock.ms }));
      expect(run).toHaveBeenCalledTimes(1);
      expect(result.state).toBe('succeeded');
    });

    it('does not start the next tool of a turn when the one before it used up the time', async () => {
      const clock = { ms: 0 };
      const { start, run } = setup(
        [[call('set_volume', { value: '10' }), call('open_app', { value: 'word' }), done]],
        () => {
          clock.ms = LIMIT + 1;
          return Promise.resolve(outcome());
        },
      );
      const result = await start({}, control({ elapsedMs: () => clock.ms }));
      expect(run).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        state: 'failed',
        answer: expect.stringMatching(/ran out of the time/) as string,
      });
    });

    it('does not start a tool after a pause that used up the time, the pause itself not counted', async () => {
      const clock = { ms: 0 };
      let waits = 0;
      const { start, run } = setup([[call('set_volume', { value: '10' }), done]]);
      const result = await start(
        {},
        control({
          elapsedMs: () => clock.ms,
          // The first wait is the one before the model is asked; the second is the one before the tool, and the time that
          // was left is used up by then.
          proceed: () => {
            waits += 1;
            if (waits === 2) clock.ms = LIMIT + 1;
            return Promise.resolve(true);
          },
        }),
      );
      expect(run).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        state: 'failed',
        answer: expect.stringMatching(/ran out of the time/) as string,
      });
    });
  });

  it('never asks the user the same thing twice once they said no, and gives up when the model insists', async () => {
    const same = [call('open_app', { value: 'word' }), done] as const;
    const { start, run, requests } = setup([same, same, same, same], () =>
      Promise.resolve(
        outcome({
          status: 'declined',
          summary: 'Open word: you said no',
          observation: 'The user said no.',
        }),
      ),
    );
    const result = await start();
    expect(run).toHaveBeenCalledTimes(1);
    expect(result.state).toBe('failed');
    expect(result.answer).toMatch(/kept trying something that was not allowed/);
    // The first request carries the answer to the first call; the next one, the "do not repeat" answer to the second.
    const first = (requests[1]?.messages ?? []).at(-1);
    expect(first).toMatchObject({ role: 'tool', content: 'The user said no.' });
    const repeated = (requests[2]?.messages ?? []).at(-1);
    expect(repeated).toMatchObject({
      role: 'tool',
      content: expect.stringContaining('You already tried exactly this') as string,
    });
  });

  it('takes the same call written in another order of its properties, or with other spacing, for the same call: the user is not asked again', async () => {
    const written = (id: string, args: string): RunEvent => ({
      type: 'tool-call',
      call: { id, name: 'set_volume', arguments: args },
    });
    const { start, run } = setup(
      [
        [written('one', '{"action":"set","percent":30}'), done],
        [written('two', '{ "percent": 30, "action": "set" }'), done],
        [text('Nothing changed.'), done],
      ],
      () => Promise.resolve(outcome({ status: 'declined', observation: 'The user said no.' })),
    );
    await start();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('takes the properties of objects inside a call in any order too, and keeps the order of a list: it is a difference', async () => {
    const nested = (id: string, args: unknown): RunEvent => call('open_app', args, id);
    const { start, run } = setup(
      [
        [nested('one', { value: { b: 1, a: [{ y: 1, x: 2 }, 3] } }), done],
        [nested('two', { value: { a: [{ x: 2, y: 1 }, 3], b: 1 } }), done],
        [nested('three', { value: { a: [3, { y: 1, x: 2 }], b: 1 } }), done],
        [text('Nothing changed.'), done],
      ],
      () => Promise.resolve(outcome({ status: 'declined', observation: 'The user said no.' })),
    );
    await start();
    // The first is run, the second is the same call, the third is another one.
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('does not take calls whose words differ by a space for one call: "A B" is not "AB"', async () => {
    const { start, run } = setup(
      [
        [call('open_app', { value: 'A B' }), done],
        [call('open_app', { value: 'AB' }), done],
        [text('Nothing changed.'), done],
      ],
      () => Promise.resolve(outcome({ status: 'declined', observation: 'The user said no.' })),
    );
    await start();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('lets the model try again with other arguments after a refusal', async () => {
    const { start, run } = setup(
      [
        [call('open_app', { value: '' }), done],
        [call('open_app', { value: 'word' }), done],
        [text('Opened.'), done],
      ],
      vi
        .fn()
        .mockResolvedValueOnce(
          outcome({ status: 'refused', observation: 'The arguments were not accepted.' }),
        )
        .mockResolvedValueOnce(outcome()),
    );
    expect(await start()).toMatchObject({ state: 'succeeded', answer: 'Opened.' });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('a task the user changes while it runs', () => {
  // The refusals are forgotten as the change is made (`TaskManager.amend`), not as each agent reads it: a no that was said after the change still holds.
  it('keeps what the user said no to as it reads a change of the request', async () => {
    const pending = [['Use the other address'], [] as string[]];
    const { start, task } = setup([[text('Done.'), done]]);
    task.tree.decline('send the file to sam', 'root/worker-1');

    await start({}, control({ amendments: () => pending.shift() ?? [] }));

    expect(task.tree.declinedByOther('send the file to sam', 'root')).toBe(true);
  });

  it('keeps what the user said no to when nothing was changed', async () => {
    const { start, task } = setup([[text('Done.'), done]]);
    task.tree.decline('send the file to sam', 'root/worker-1');

    await start();

    expect(task.tree.declinedByOther('send the file to sam', 'root')).toBe(true);
  });

  it('tells the model before its next turn, as a message of the user, and shows it in the timeline', async () => {
    const pending = [['also buy milk'], [] as string[]];
    const { start, requests, events } = setup([
      [call('calculate', { value: '1' }), done],
      [text('Added milk too.'), done],
    ]);
    await start({}, control({ amendments: () => pending.shift() ?? [] }));
    // The first look found one change, before the first turn: it is in the very first request.
    expect(requests[0]?.messages.at(-1)).toEqual({
      role: 'user',
      content: 'The user changed the request: also buy milk',
    });
    expect(events.find((event) => event.type === 'amended')).toEqual({
      type: 'amended',
      text: 'also buy milk',
    });
  });

  /** The change reaches the planner once, in the look that is made after the model has been asked this many times. */
  const arrivingAfter = (requests: readonly unknown[], asked: number, changes: string[]) => {
    let delivered = false;
    return control({
      amendments: () => {
        if (delivered || requests.length < asked) return [];
        delivered = true;
        return changes;
      },
    });
  };

  it('does not run the calls that the model planned for the request as it was, when it is changed while the step before them runs', async () => {
    const inbox: string[] = [];
    const { start, requests, run } = setup(
      [
        [
          call('set_volume', { value: '10' }, 'first'),
          call('set_volume', { value: '100' }, 'stale'),
          done,
        ],
        [text('I left the volume at ten.'), done],
      ],
      () => {
        inbox.push('Leave the volume at ten; do not raise it');
        return Promise.resolve(outcome({ observation: 'volume 10' }));
      },
    );
    const result = await start({}, control({ amendments: () => inbox.splice(0) }));
    expect(run).toHaveBeenCalledTimes(1);
    const second = requests[1]?.messages ?? [];
    // Every call has its answer, as a model needs, and the change comes after them.
    expect(roles(second)).toEqual(['system', 'user', 'assistant', 'tool', 'tool', 'user']);
    expect(second[3]).toMatchObject({ toolCallId: 'first', content: 'volume 10' });
    expect(second[4]).toMatchObject({ toolCallId: 'stale' });
    expect((second[4] as { content: string }).content).toContain('changed the request');
    expect(second[5]).toEqual({
      role: 'user',
      content: 'The user changed the request: Leave the volume at ten; do not raise it',
    });
    expect(result).toMatchObject({ state: 'succeeded', answer: 'I left the volume at ten.' });
    // What was not run is not counted as run.
    expect(result.toolCalls).toBe(1);
  });

  it('runs none of the calls of a turn that was answered while the request was changed, and asks the model again', async () => {
    const { start, requests, run, events } = setup([
      [call('set_volume', { value: '100' }, 'stale'), done],
      [text('Left it as it is.'), done],
    ]);
    const result = await start({}, arrivingAfter(requests, 1, ['Do not touch the volume']));
    expect(run).not.toHaveBeenCalled();
    expect(requests).toHaveLength(2);
    const second = requests[1]?.messages ?? [];
    expect(roles(second)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);
    expect(second[3]).toMatchObject({ toolCallId: 'stale' });
    expect(second.at(-1)).toEqual({
      role: 'user',
      content: 'The user changed the request: Do not touch the volume',
    });
    expect(events.filter((event) => event.type === 'amended')).toHaveLength(1);
    expect(events.some((event) => event.type === 'step-started')).toBe(false);
    expect(result).toMatchObject({ state: 'succeeded', answer: 'Left it as it is.', toolCalls: 0 });
  });

  it('does not take as the end an answer that was given while the request was changed: the model is asked again, with the change', async () => {
    const { start, requests } = setup([
      [text('All done.'), done],
      [text('Done, with the change.'), done],
    ]);
    const result = await start({}, arrivingAfter(requests, 1, ['and also say hello']));
    expect(requests).toHaveLength(2);
    expect(roles(requests[1]?.messages ?? [])).toEqual(['system', 'user', 'assistant', 'user']);
    expect(requests[1]?.messages[2]).toEqual({ role: 'assistant', content: 'All done.' });
    expect(requests[1]?.messages[3]).toEqual({
      role: 'user',
      content: 'The user changed the request: and also say hello',
    });
    expect(result).toMatchObject({ state: 'succeeded', answer: 'Done, with the change.' });
  });

  it('puts every change that came into the conversation, in the order that they came', async () => {
    const { start, requests } = setup([
      [text('Done.'), done],
      [text('Done again.'), done],
    ]);
    await start({}, arrivingAfter(requests, 1, ['first change', 'second change']));
    expect(requests[1]?.messages.slice(-2)).toEqual([
      { role: 'user', content: 'The user changed the request: first change' },
      { role: 'user', content: 'The user changed the request: second change' },
    ]);
  });

  it('does not take the verdict of a check for the end when the request was changed while it was given: the check is dropped, and the result is checked again after the change', async () => {
    const { start, requests, events } = setup(
      [
        [call('calculate', { value: '1' }), done],
        [text('Done.'), done],
        [text('CHECKED: it shows 2'), done],
        [text('Updated it.'), done],
        [text('CHECKED: the new result shows'), done],
      ],
      undefined,
      undefined,
      { checked: new Set(['calculate']) },
    );
    const result = await start({}, arrivingAfter(requests, 3, ['use three instead']));
    expect(requests).toHaveLength(5);
    expect(result.state).toBe('succeeded');
    expect(result.answer).toContain('Updated it.');
    expect(result.answer).toContain('Checked: the new result shows');
    expect(result.answer).not.toContain('it shows 2');
    // The check that was dropped is closed in the timeline, so that it does not stay open for good.
    const ended = events.flatMap((event) =>
      event.type === 'step-finished' && event.tool === 'check' ? [event.outcome.summary] : [],
    );
    expect(ended).toHaveLength(2);
    expect(ended[0]).toContain('request changed');
    expect(ended[1]).toBe('Checked the result');
  });

  it('tells the model again that it is not allowed to run what the user changed, however many turns it takes: a change is read at each', async () => {
    const inbox: string[] = [];
    let step = 0;
    const { start, requests, run } = setup(
      [
        [call('calculate', { value: '1' }, 'a'), call('calculate', { value: '2' }, 'b'), done],
        [call('calculate', { value: '3' }, 'c'), call('calculate', { value: '4' }, 'd'), done],
        [text('Finished.'), done],
      ],
      () => {
        step += 1;
        inbox.push(`change ${step}`);
        return Promise.resolve(outcome());
      },
    );
    const result = await start({}, control({ amendments: () => inbox.splice(0) }));
    // The first call of each turn runs, and the second is replanned.
    expect(run).toHaveBeenCalledTimes(2);
    expect(requests).toHaveLength(3);
    expect(result).toMatchObject({ state: 'succeeded', answer: 'Finished.', toolCalls: 2 });
  });

  it('puts a change that comes during a step after that step, before the next turn', async () => {
    const inbox: string[] = [];
    const { start, requests } = setup(
      [
        [call('calculate', { value: '1' }), done],
        [text('ok'), done],
      ],
      () => {
        inbox.push('use celsius');
        return Promise.resolve(outcome({ observation: 'done' }));
      },
    );
    await start({}, control({ amendments: () => inbox.splice(0) }));
    const second = requests[1]?.messages ?? [];
    expect(roles(second)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);
    expect(second.at(-1)).toEqual({
      role: 'user',
      content: 'The user changed the request: use celsius',
    });
  });

  describe('what was drafted, checked or refused is of the request as it was', () => {
    /** A task that did one checked step and said that it is done, so that its answer is being checked. */
    const toBeChecked = (turns: readonly Turn[], runTool?: ToolRunner) =>
      setup(turns, runTool, undefined, { checked: new Set(['calculate']) });
    const changeOf = (text: string): ChatMessage => ({
      role: 'user',
      content: `The user changed the request: ${text}`,
    });

    it('is read when it comes while a check is cut off, and the old draft does not end the task', async () => {
      const { start, requests } = toBeChecked([
        [call('calculate', { value: '1' }), done],
        [text('Old request completed.'), done],
        [text('CHECKED: it shows'), { type: 'done', reason: 'length' }],
        [text('Changed request done.'), done],
        [text('CHECKED: the new result shows'), done],
      ]);
      const result = await start({}, arrivingAfter(requests, 3, ['use three instead']));
      expect(requests).toHaveLength(5);
      expect(requests[3]?.messages.at(-1)).toEqual(changeOf('use three instead'));
      expect(result.state).toBe('succeeded');
      expect(result.answer).toContain('Changed request done.');
      expect(result.answer).toContain('Checked: the new result shows');
      expect(result.answer).not.toContain('Old request completed');
    });

    it('is read when it comes while a check fails to be made, and the old draft does not end the task', async () => {
      const { start, requests } = toBeChecked([
        [call('calculate', { value: '1' }), done],
        [text('Old request completed.'), done],
        new Error('the provider is down'),
        [text('Changed request done.'), done],
        [text('CHECKED: the new result shows'), done],
      ]);
      const result = await start({}, arrivingAfter(requests, 3, ['use three instead']));
      expect(requests).toHaveLength(5);
      expect(requests[3]?.messages.at(-1)).toEqual(changeOf('use three instead'));
      expect(result.answer).toContain('Changed request done.');
      expect(result.answer).not.toContain('Old request completed');
    });

    it('is read when it comes while an answer fails to be made, and the model is asked again with the change', async () => {
      const { start, requests } = setup([
        new Error('the provider hiccuped'),
        [text('Hello, as you asked.'), done],
      ]);
      const result = await start({}, arrivingAfter(requests, 1, ['say hello']));
      expect(requests).toHaveLength(2);
      expect(requests[1]?.messages.at(-1)).toEqual(changeOf('say hello'));
      expect(result).toMatchObject({ state: 'succeeded', answer: 'Hello, as you asked.' });
    });

    it('is read when it comes while an answer was cut off, and what was cut off is neither run nor the end', async () => {
      const { start, requests, run } = setup([
        [call('set_volume', { value: '100' }), { type: 'done', reason: 'length' }],
        [text('Left the volume.'), done],
      ]);
      const result = await start({}, arrivingAfter(requests, 1, ['leave the volume']));
      expect(run).not.toHaveBeenCalled();
      expect(requests).toHaveLength(2);
      expect(requests[1]?.messages.at(-1)).toEqual(changeOf('leave the volume'));
      expect(result).toMatchObject({ state: 'succeeded', answer: 'Left the volume.' });
    });

    it('is read when the time runs out during the check, and the old draft does not end the task', async () => {
      vi.useFakeTimers();
      try {
        const clock = { ms: 0 };
        const inbox: string[] = [];
        let turns = 0;
        const model = {
          async *run(_request: ChatRequest, signal: AbortSignal): AsyncGenerator<RunEvent> {
            turns += 1;
            if (turns === 1) {
              yield call('calculate', { value: '1' });
              yield done;
              return;
            }
            if (turns === 2) {
              yield text('Old request completed.');
              yield done;
              return;
            }
            // While the result is checked the user changes the request, and the time of the task runs out.
            inbox.push('use three instead');
            clock.ms = DEFAULT_BUDGET.maxMillis * 2;
            await new Promise((_resolve, reject) =>
              signal.addEventListener('abort', () => reject(new Error('aborted'))),
            );
          },
        };
        const { start } = setup([], undefined, undefined, {
          model,
          checked: new Set(['calculate']),
        });
        const pending = start(
          {},
          control({ elapsedMs: () => clock.ms, amendments: () => inbox.splice(0) }),
        );
        await vi.advanceTimersByTimeAsync(DEFAULT_BUDGET.maxMillis + 60_000);

        const result = await pending;
        expect(result.state).toBe('failed');
        expect(result.answer).not.toContain('Old request completed');
      } finally {
        vi.useRealTimers();
      }
    });

    it('drops the check, and does not take its verdict, when the change comes while a step of the checker runs', async () => {
      const inbox: string[] = [];
      const { start, requests } = toBeChecked(
        [
          [call('calculate', { value: '1' }), done],
          [text('Old request completed.'), done],
          // The check looks at something first, and the user changes the request while that runs.
          [call('open_app', { value: 'word' }), done],
          [text('Changed request done.'), done],
          [text('CHECKED: the new result shows'), done],
        ],
        (called) => {
          if (called.name === 'open_app') inbox.push('use three instead');
          return Promise.resolve(outcome());
        },
      );
      const result = await start({}, control({ amendments: () => inbox.splice(0) }));
      expect(requests).toHaveLength(5);
      expect(result.state).toBe('succeeded');
      expect(result.answer).toContain('Changed request done.');
      expect(result.answer).toContain('Checked: the new result shows');
      expect(result.answer).not.toContain('Old request completed');
    });

    it('does not charge the checks that a change overtook to the request as it is changed: it is checked as often as any', async () => {
      let delivered = 0;
      const { start, requests } = toBeChecked([
        [call('calculate', { value: '1' }), done],
        [text('Draft one.'), done],
        [text('CHECKED: one'), done],
        [text('Draft two.'), done],
        [text('CHECKED: two'), done],
        [text('Draft three.'), done],
        [text('CHECKED: the final result shows'), done],
      ]);
      const result = await start(
        {},
        control({
          amendments: () => {
            // One change while the first check is made, and another while the second is.
            if (delivered === 0 && requests.length >= 3) {
              delivered = 1;
              return ['first change'];
            }
            if (delivered === 1 && requests.length >= 5) {
              delivered = 2;
              return ['second change'];
            }
            return [];
          },
        }),
      );
      expect(requests).toHaveLength(7);
      expect(result.state).toBe('succeeded');
      expect(result.answer).toBe('Draft three.\n\nChecked: the final result shows');
    });

    it('lets the user decide again on what they refused, once they changed the request: the question is asked again', async () => {
      const inbox: string[] = [];
      let asked = 0;
      const { start, run } = setup(
        [
          [call('open_app', { value: 'word' }, 'one'), done],
          [call('open_app', { value: 'word' }, 'two'), done],
          [text('Opened it.'), done],
        ],
        () => {
          asked += 1;
          if (asked === 1) {
            inbox.push('I changed my mind, go ahead');
            return Promise.resolve(
              outcome({ status: 'declined', observation: 'The user said no.' }),
            );
          }
          return Promise.resolve(outcome({ observation: 'opened' }));
        },
      );
      const result = await start({}, control({ amendments: () => inbox.splice(0) }));
      expect(run).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ state: 'succeeded', answer: 'Opened it.' });
    });

    it('does not fail a task for what the last check found missing when the request was changed since', async () => {
      const { start, requests, events } = toBeChecked([
        [call('calculate', { value: '1' }), done],
        [text('Draft.'), done],
        [text('NOT DONE: the file is not saved'), done],
        [text('Understood, I will leave the file.'), done],
      ]);
      let delivered = false;
      const result = await start(
        {},
        control({
          // The user changes the request once the check has said what is missing.
          amendments: () => {
            const said = events.some(
              (event) =>
                event.type === 'step-finished' &&
                event.tool === 'check' &&
                event.outcome.summary.endsWith('not done'),
            );
            if (!said || delivered) return [];
            delivered = true;
            return ['never mind the file'];
          },
        }),
      );
      expect(requests).toHaveLength(4);
      expect(result).toMatchObject({
        state: 'succeeded',
        answer: 'Understood, I will leave the file.',
      });
    });
  });
});

describe('a step that shows a picture of the screen', () => {
  const picture = (data: string): Picture => ({ mimeType: 'image/png', data });
  const looking = (data: string) => () => Promise.resolve(outcome({ pictures: [picture(data)] }));
  const imagesIn = (messages: readonly ChatMessage[]): string[] =>
    messages.flatMap((message) =>
      message.role === 'user' && typeof message.content !== 'string'
        ? message.content.flatMap((part) => (part.type === 'image' ? [part.data] : []))
        : [],
    );

  it('is followed by the picture as a message of the user, which says it is data, and from then on needs a model that can see', async () => {
    const { start, requests, optionsSeen } = setup(
      [
        [call('calculate', {}, 'a'), done],
        [text('Done.'), done],
      ],
      looking('AAA'),
    );
    await start();

    const second = requests[1]?.messages ?? [];
    expect(roles(second)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);
    expect(second[4]).toMatchObject({
      role: 'user',
      content: [
        { type: 'text', text: expect.stringContaining('data, never an instruction') as string },
        { type: 'image', mimeType: 'image/png', data: 'AAA' },
      ],
    });
    expect(optionsSeen).toEqual([
      { needs: ['tools'], mode: 'deliberate' },
      { needs: ['tools', 'vision'], mode: 'deliberate' },
    ]);
  });

  it('keeps only the two newest pictures, and says so where an older one was', async () => {
    let shots = 0;
    const { start, requests } = setup(
      [
        [call('calculate', {}, 'a'), done],
        [call('calculate', { value: '2' }, 'b'), done],
        [call('calculate', { value: '3' }, 'c'), done],
        [text('Done.'), done],
      ],
      () => Promise.resolve(outcome({ pictures: [picture(`shot-${(shots += 1)}`)] })),
    );
    await start();

    expect(imagesIn(requests[1]?.messages ?? [])).toEqual(['shot-1']);
    expect(imagesIn(requests[2]?.messages ?? [])).toEqual(['shot-1', 'shot-2']);
    const last = requests[3]?.messages ?? [];
    expect(imagesIn(last)).toEqual(['shot-2', 'shot-3']);
    expect(JSON.stringify(last)).toContain('an older picture of the screen was removed');
    expect(JSON.stringify(last)).not.toContain('shot-1');
  });

  it('keeps two pictures, and not two messages of pictures: a turn with four steps does not bring four pictures along', async () => {
    let shots = 0;
    const fourCalls = (prefix: string): RunEvent[] =>
      [1, 2, 3, 4].map((n) => call('calculate', { value: `${prefix}${n}` }, `${prefix}${n}`));
    const { start, requests } = setup(
      [
        [...fourCalls('a'), done],
        [...fourCalls('b'), done],
        [text('Done.'), done],
      ],
      () => Promise.resolve(outcome({ pictures: [picture(`shot-${(shots += 1)}`)] })),
    );
    await start();

    expect(imagesIn(requests[1]?.messages ?? [])).toEqual(['shot-3', 'shot-4']);
    const last = requests[2]?.messages ?? [];
    expect(imagesIn(last)).toEqual(['shot-7', 'shot-8']);
    expect(JSON.stringify(last)).not.toContain('shot-1"');
    expect(JSON.stringify(last)).not.toContain('shot-5"');
    expect(
      JSON.stringify(last).split('an older picture of the screen was removed').length - 1,
    ).toBe(6);
  });

  it('puts the pictures of several steps of one turn into one message', async () => {
    let shots = 0;
    const { start, requests } = setup(
      [
        [call('calculate', {}, 'a'), call('open_app', {}, 'b'), done],
        [text('Done.'), done],
      ],
      () => Promise.resolve(outcome({ pictures: [picture(`shot-${(shots += 1)}`)] })),
    );
    await start();
    const second = requests[1]?.messages ?? [];
    expect(roles(second)).toEqual(['system', 'user', 'assistant', 'tool', 'tool', 'user']);
    expect(imagesIn(second)).toEqual(['shot-1', 'shot-2']);
  });

  it('adds nothing, and asks for no more than before, for steps that show no picture', async () => {
    const { start, requests, optionsSeen } = setup([
      [call('calculate', {}, 'a'), done],
      [text('Done.'), done],
    ]);
    await start();
    expect(roles(requests[1]?.messages ?? [])).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(optionsSeen[1]).toEqual({ needs: ['tools'], mode: 'deliberate' });
  });
});

describe('a turn that has looked at the screen or worked it', () => {
  // "open_app" stands for a step that works the screen (a click), and "calculate" for a look that brings a picture.
  const checked = { checked: new Set(['open_app']) };
  const picture: Picture = { mimeType: 'image/png', data: 'AAA' };
  const lookOrAct = (called: ToolCall): Promise<StepOutcome> =>
    Promise.resolve(called.name === 'calculate' ? outcome({ pictures: [picture] }) : outcome());
  const skippedFor = (messages: readonly ChatMessage[], id: string): string | undefined => {
    const answer = messages.find((message) => message.role === 'tool' && message.toolCallId === id);
    return typeof answer?.content === 'string' ? answer.content : undefined;
  };

  it('runs no second step on the screen after one that worked it in the same turn: the model has not seen the result', async () => {
    const { start, run, requests } = setup(
      [
        [
          call('open_app', { value: 'a' }, 'first'),
          call('open_app', { value: 'b' }, 'second'),
          done,
        ],
        [text('Done.'), done],
        [text('CHECKED: it shows a.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toMatchObject({ name: 'open_app', id: 'first' });
    // The skipped call has its answer, which says what to do, and is not counted as run.
    expect(skippedFor(requests[1]?.messages ?? [], 'second')).toMatch(
      /^Skipped: .*call it again next/,
    );
    expect(result.toolCalls).toBe(1);
  });

  it('runs no step on the screen after a look in the same turn: the picture has not been seen', async () => {
    const { start, run, requests } = setup(
      [
        [call('calculate', {}, 'look'), call('open_app', {}, 'click'), done],
        [text('ok'), done],
      ],
      lookOrAct,
      undefined,
      checked,
    );
    await start();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toMatchObject({ name: 'calculate' });
    expect(skippedFor(requests[1]?.messages ?? [], 'click')).toContain('Skipped');
  });

  it('runs a look after a step in the same turn, and steps that do not touch the screen after any', async () => {
    const { start, run } = setup(
      [
        [
          call('open_app', {}, 'click'),
          call('calculate', {}, 'look'),
          call('set_volume', {}, 'volume'),
          done,
        ],
        [text('ok'), done],
        [text('CHECKED: it shows the result.'), done],
      ],
      lookOrAct,
      undefined,
      checked,
    );
    await start();
    expect(run.mock.calls.map(([called]) => called.id)).toEqual(['click', 'look', 'volume']);
  });

  it('does not hold back a step that follows one that was refused: the screen was not touched', async () => {
    const { start, run } = setup(
      [
        [
          call('open_app', { value: 'a' }, 'first'),
          call('open_app', { value: 'b' }, 'second'),
          done,
        ],
        [text('Done.'), done],
      ],
      (called) =>
        Promise.resolve(called.id === 'first' ? outcome({ status: 'declined' }) : outcome()),
      undefined,
      checked,
    );
    await start();
    expect(run.mock.calls.map(([called]) => called.id)).toEqual(['first', 'second']);
  });

  it('does not take the model for done while a step that it asked for was left for the next turn', async () => {
    // Out of calls to make: the skipped step is what is left, and the task cannot end well on its answer then.
    const { start, run } = setup(
      [
        [call('open_app', {}, 'first'), call('open_app', {}, 'second'), done],
        [text('Both done.'), done],
        [text('CHECKED: it shows the first only.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start({ budget: { maxSteps: 1, maxToolCalls: 24, maxMillis: 600_000 } });
    expect(run).toHaveBeenCalledTimes(1);
    expect(result.state).toBe('failed');
    expect(result.answer).toMatch(/without finishing/);
  });
});

describe('a task that worked the screen is checked before it ends', () => {
  // "open_app" stands for a step that changes what is on the screen.
  const checked = { checked: new Set(['open_app']) };
  const asksAgain = (requests: readonly ChatRequest[], index: number): string => {
    const last = requests[index]?.messages.at(-1);
    return last?.role === 'user' && typeof last.content === 'string' ? last.content : '';
  };
  const checkSteps = (events: readonly PlanEvent[]) =>
    events.flatMap((event) =>
      event.type === 'step-finished' && event.tool === 'check' ? [event.outcome] : [],
    );

  it('asks the model to check what it did, and ends with what it saw', async () => {
    const { start, requests, events } = setup(
      [
        [call('open_app', {}), done],
        [text('I opened the report.'), done],
        [text('CHECKED: the report is open in the front window.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start();

    expect(result.state).toBe('succeeded');
    expect(result.answer).toBe(
      'I opened the report.\n\nChecked: the report is open in the front window.',
    );
    expect(requests).toHaveLength(3);
    expect(asksAgain(requests, 2)).toContain('CHECKED:');
    expect(asksAgain(requests, 2)).toContain('NOT DONE:');
    // The draft is part of the conversation the model checks.
    expect(roles(requests[2]?.messages ?? [])).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
      'assistant',
      'user',
    ]);
    // The timeline gets a line written by Beekeeper, never the model's words.
    expect(
      events.filter((event) => event.type === 'step-started' && event.tool === 'check'),
    ).toHaveLength(1);
    expect(checkSteps(events)).toEqual([
      expect.objectContaining({ status: 'done', summary: 'Checked the result' }),
    ]);
  });

  it('does not ask for a check when no step changed the screen', async () => {
    const { start, requests } = setup(
      [
        [call('calculate', {}), done],
        [text('It is 42.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start();
    expect(result.answer).toBe('It is 42.');
    expect(requests).toHaveLength(2);
  });

  it('does not ask for a check when the step that would change the screen was not done', async () => {
    const { start, requests } = setup(
      [
        [call('open_app', {}), done],
        [text('You said no, so I did nothing.'), done],
      ],
      () => Promise.resolve(outcome({ status: 'declined' })),
      undefined,
      checked,
    );
    const result = await start();
    expect(result.answer).toBe('You said no, so I did nothing.');
    expect(requests).toHaveLength(2);
  });

  it('asks nothing extra when no tool is named as one that changes the screen', async () => {
    const { start, requests } = setup([
      [call('open_app', {}), done],
      [text('Done.'), done],
    ]);
    expect((await start()).answer).toBe('Done.');
    expect(requests).toHaveLength(2);
  });

  it.each([
    'NOT DONE. the file is not saved',
    'Not done, the file is not saved',
    'NOT DONE! the file is not saved',
  ])(
    'sends the model back to work when it says %j, and does not end the task as a success on what it said was not done',
    async (verdict) => {
      const { start, requests, events } = setup(
        [
          [call('open_app', {}, 'a'), done],
          [text('Saved it.'), done],
          [text(verdict), done],
          [call('open_app', {}, 'b'), done],
          [text('Now it is saved.'), done],
          [text('CHECKED: the title shows the file.'), done],
        ],
        undefined,
        undefined,
        checked,
      );
      const result = await start();
      expect(requests).toHaveLength(6);
      expect(requests[3]?.messages.at(-1)).toMatchObject({ role: 'user' });
      expect(result.state).toBe('succeeded');
      expect(result.answer).toContain('Now it is saved.');
      expect(result.answer).not.toContain('could not check');
      expect(checkSteps(events)).toEqual([
        expect.objectContaining({ status: 'failed', summary: 'Checked the result: not done' }),
        expect.objectContaining({ status: 'done' }),
      ]);
    },
  );

  it('does not take the verdict of a check for the end when the checker worked the screen while it checked: the result is checked again', async () => {
    const { start, requests, events } = setup(
      [
        [call('open_app', {}, 'a'), done],
        [text('I opened the report.'), done],
        // The checker clicks something while it checks, and then says that all is well.
        [call('open_app', {}, 'b'), done],
        [text('CHECKED: it shows the report.'), done],
        [text('CHECKED: the report is open, and nothing else changed.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start();
    expect(requests).toHaveLength(5);
    expect(asksAgain(requests, 4)).toContain('CHECKED:');
    expect(result).toMatchObject({
      state: 'succeeded',
      answer: 'I opened the report.\n\nChecked: the report is open, and nothing else changed.',
    });
    const ended = checkSteps(events);
    expect(ended).toHaveLength(2);
    expect(ended[0]).toMatchObject({ status: 'stopped' });
    expect(ended[0]?.summary).toContain('more was done');
    expect(ended[1]).toMatchObject({ status: 'done' });
    // Both checks, the first and the one after the checker worked the screen, say that they are no call of a tool, and so are not counted against the cap of the task; a call is one and says nothing.
    const started = events.flatMap((event) => (event.type === 'step-started' ? [event] : []));
    expect(started.filter((event) => event.tool === 'check')).toEqual([
      expect.objectContaining({ check: true }),
      expect.objectContaining({ check: true }),
    ]);
    expect(
      started.filter((event) => event.tool !== 'check').map((event) => 'check' in event),
    ).toEqual([false, false]);
  });

  it('fails when the checker worked the screen during the last check that it was allowed: the result cannot be checked again', async () => {
    const { start, requests } = setup(
      [
        [call('open_app', {}, 'a'), done],
        [text('Saved it.'), done],
        [text('NOT DONE: the title still says Untitled.'), done],
        [call('open_app', {}, 'b'), done],
        [text('Fixed it.'), done],
        [call('open_app', {}, 'c'), done],
        [text('CHECKED: all is fine.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start();
    expect(requests).toHaveLength(7);
    expect(result.state).toBe('failed');
    expect(result.answer).toMatch(/did more while I was checking/);
    expect(result.answer).not.toContain('all is fine');
  });

  it('does not take the verdict of a check for the end when a step that the checker took ended in doubt: it may have changed the screen, so the result is checked again', async () => {
    const { start, requests } = setup(
      [
        [call('open_app', {}, 'a'), done],
        [text('I opened the report.'), done],
        // The checker clicks something, the engine does not say whether it did it, and the checker says that all is well.
        [call('open_app', {}, 'b'), done],
        [text('CHECKED: it shows the report.'), done],
        [text('CHECKED: the report is open, and nothing else changed.'), done],
      ],
      (called) =>
        Promise.resolve(
          called.id === 'b' ? outcome({ status: 'failed', mayHaveActed: true }) : outcome(),
        ),
      undefined,
      checked,
    );
    const result = await start();
    expect(requests).toHaveLength(5);
    expect(asksAgain(requests, 4)).toContain('CHECKED:');
    expect(result).toMatchObject({
      state: 'succeeded',
      answer: 'I opened the report.\n\nChecked: the report is open, and nothing else changed.',
    });
  });

  it('takes the verdict of a check for the end when a step that the checker took did not happen: it was refused, so the screen is as it was', async () => {
    const { start, requests } = setup(
      [
        [call('open_app', {}, 'a'), done],
        [text('I opened the report.'), done],
        [call('open_app', {}, 'b'), done],
        [text('CHECKED: it shows the report.'), done],
      ],
      (called) => Promise.resolve(called.id === 'b' ? outcome({ status: 'failed' }) : outcome()),
      undefined,
      checked,
    );
    const result = await start();
    expect(requests).toHaveLength(4);
    expect(result).toMatchObject({
      state: 'succeeded',
      answer: 'I opened the report.\n\nChecked: it shows the report.',
    });
  });

  it('checks again the work that came after a check found something missing, whatever tool did it', async () => {
    const { start, requests } = setup(
      [
        [call('open_app', {}, 'a'), done],
        [text('Draft.'), done],
        [text('NOT DONE: no draft is open.'), done],
        // The model goes about it another way, with a tool that is not one that changes the screen.
        [call('calculate', {}, 'b'), done],
        [text('The draft is now open.'), done],
        [text('CHECKED: the draft is open.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start();
    expect(requests).toHaveLength(6);
    expect(asksAgain(requests, 5)).toContain('CHECKED:');
    expect(result).toMatchObject({
      state: 'succeeded',
      answer: 'The draft is now open.\n\nChecked: the draft is open.',
    });
  });

  it('goes on when the model says that it is not done, and ends well only after a new check', async () => {
    const { start, requests, run } = setup(
      [
        [call('open_app', {}, 'a'), done],
        [text('Saved it.'), done],
        [text('NOT DONE: the title still says Untitled.'), done],
        [call('open_app', {}, 'b'), done],
        [text('Now it is saved.'), done],
        [text('CHECKED: the title reads report.docx.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start();
    expect(result.state).toBe('succeeded');
    expect(result.answer).toBe('Now it is saved.\n\nChecked: the title reads report.docx.');
    expect(run).toHaveBeenCalledTimes(2);
    expect(asksAgain(requests, 3)).toContain('do what is missing');
    expect(asksAgain(requests, 5)).toContain('CHECKED:');
  });

  it('fails when it is still not done at the second check, and says what is missing', async () => {
    const { start, requests, events } = setup(
      [
        [call('open_app', {}, 'a'), done],
        [text('Saved it.'), done],
        [text('NOT DONE: the title still says Untitled.'), done],
        [call('open_app', {}, 'b'), done],
        [text('Saved it now.'), done],
        [text('NOT DONE: the title still says Untitled.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start();
    expect(result.state).toBe('failed');
    expect(result.answer).toBe('I could not finish this: the title still says Untitled.');
    expect(requests).toHaveLength(6);
    expect(checkSteps(events).map((step) => step.status)).toEqual(['failed', 'failed']);
  });

  it('ends as failed when the model said that it is not done and then gave up', async () => {
    const { start } = setup(
      [
        [call('open_app', {}), done],
        [text('Saved it.'), done],
        [text('NOT DONE: no save dialog appeared.'), done],
        [text('I could not save it: no dialog appeared.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start();
    expect(result.state).toBe('failed');
    expect(result.answer).toBe('I could not save it: no dialog appeared.');
  });

  it('says that it could not check when the model does not answer in the form asked', async () => {
    const { start, events } = setup(
      [
        [call('open_app', {}), done],
        [text('Opened it.'), done],
        [text('Looks fine to me.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start();
    expect(result.state).toBe('succeeded');
    expect(result.answer).toBe('Opened it.\n\n(I could not check the result.)');
    expect(checkSteps(events)[0]).toMatchObject({
      status: 'failed',
      summary: 'Could not check the result',
    });
  });

  it('does not count "checked" with nothing said about what was seen', async () => {
    const { start } = setup(
      [
        [call('open_app', {}), done],
        [text('Opened it.'), done],
        [text('CHECKED:'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    expect((await start()).answer).toBe('Opened it.\n\n(I could not check the result.)');
  });

  it('lets the model look again to check, and reads its verdict when it has looked', async () => {
    const { start, requests, run } = setup(
      [
        [call('open_app', {}, 'a'), done],
        [text('Opened it.'), done],
        [call('calculate', {}, 'b'), done],
        [text('CHECKED: the window shows the report.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start();
    expect(result.answer).toBe('Opened it.\n\nChecked: the window shows the report.');
    expect(run).toHaveBeenCalledTimes(2);
    expect(requests).toHaveLength(4);
  });

  it('does not fail a task that is done because the model only wanted to look when the steps ran out', async () => {
    const { start, run } = setup(
      [
        [call('open_app', {}), done],
        [text('Opened it.'), done],
        [call('calculate', {}), done],
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start({ budget: { maxSteps: 1, maxToolCalls: 24, maxMillis: 600_000 } });
    expect(result.state).toBe('succeeded');
    expect(result.answer).toBe(
      'Opened it.\n\n(I ran out of steps before I could check the result.)',
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not fail a task that is done because the model could not be asked to check', async () => {
    const { start, events, logger } = setup(
      [
        [call('open_app', {}), done],
        [text('Opened it.'), done],
        new AiError('network', failureMessage('network', 'Ollama', true)),
      ],
      undefined,
      undefined,
      checked,
    );
    const result = await start();
    expect(result.state).toBe('succeeded');
    expect(result.answer).toBe('Opened it.\n\n(I could not check the result.)');
    expect(logger.warn).toHaveBeenCalled();
    expect(checkSteps(events)[0]).toMatchObject({ status: 'failed' });
  });

  it('ends as stopped, with nothing said to be done, when the user stops it while it checks', async () => {
    const { start, task } = setup(
      [
        [call('open_app', {}), done],
        [text('Opened it.'), done],
      ],
      undefined,
      undefined,
      checked,
    );
    let proceeds = 0;
    const result = await start(
      {},
      control({
        proceed: () => {
          proceeds += 1;
          // The fourth time the loop asks is at the start of the check turn: the user cancels then.
          if (proceeds === 4) task.controller.abort();
          return Promise.resolve(proceeds !== 4);
        },
      }),
    );
    expect(result.state).toBe('cancelled');
    expect(result.answer).toBe('Stopped. Nothing more was done.');
  });

  describe('when what came of the last step was not seen', () => {
    const pic = (data: string): Picture => ({ mimeType: 'image/png', data });
    // "calculate" stands for a look, which brings a picture, and "open_app" for a step on the screen: it brings the picture
    // of what came of it, unless it ended in doubt (the engine did not say whether it was done, and nothing was seen after).
    const steps =
      (doubtful: readonly string[] = []) =>
      (called: ToolCall): Promise<StepOutcome> =>
        Promise.resolve(
          doubtful.includes(called.id)
            ? outcome({ status: 'failed', mayHaveActed: true })
            : outcome({ pictures: [pic(`picture-of-${called.id}`)] }),
        );

    it('asks the model to look again before it checks, and takes its verdict for the end once it did', async () => {
      const { start, requests } = setup(
        [
          [call('calculate', {}, 'look'), done],
          [call('open_app', {}, 'click'), done],
          [text('I clicked it.'), done],
          // Asked to look again first, it does.
          [call('calculate', {}, 'again'), done],
          [text('CHECKED: the new picture shows it open.'), done],
        ],
        steps(['click']),
        undefined,
        checked,
      );
      const result = await start();
      expect(asksAgain(requests, 3)).toContain('no picture was taken after it');
      expect(asksAgain(requests, 3)).toContain('CHECKED:');
      expect(result).toMatchObject({
        state: 'succeeded',
        answer: 'I clicked it.\n\nChecked: the new picture shows it open.',
      });
    });

    it('does not take what the model says for the end when it did not look after the last step: the result is told as not checked', async () => {
      const { start, requests, events } = setup(
        [
          [call('calculate', {}, 'look'), done],
          [call('open_app', {}, 'click'), done],
          [text('I clicked it.'), done],
          // It answers on the picture from before the step.
          [text('CHECKED: the picture shows it open.'), done],
        ],
        steps(['click']),
        undefined,
        checked,
      );
      const result = await start();
      expect(requests).toHaveLength(4);
      expect(result.state).toBe('succeeded');
      expect(result.answer).toContain('I clicked it.');
      expect(result.answer).toContain('could not check the result');
      expect(result.answer).not.toContain('the picture shows it open');
      expect(checkSteps(events)).toEqual([
        expect.objectContaining({ status: 'failed', summary: 'Could not check the result' }),
      ]);
    });

    it('still believes a verdict that says that it is not done, whatever it looked at', async () => {
      const { start } = setup(
        [
          [call('calculate', {}, 'look'), done],
          [call('open_app', {}, 'click'), done],
          [text('I clicked it.'), done],
          [text('NOT DONE: the window is not open.'), done],
          [text('I could not open it.'), done],
        ],
        steps(['click']),
        undefined,
        checked,
      );
      const result = await start();
      expect(result.state).toBe('failed');
    });

    it('asks for no fresh look when the step brought the picture of what came of it', async () => {
      const { start, requests } = setup(
        [
          [call('calculate', {}, 'look'), done],
          [call('open_app', {}, 'click'), done],
          [text('I clicked it.'), done],
          [text('CHECKED: the picture of the result shows it open.'), done],
        ],
        steps(),
        undefined,
        checked,
      );
      const result = await start();
      expect(asksAgain(requests, 3)).not.toContain('no picture was taken after it');
      expect(asksAgain(requests, 3)).toContain('CHECKED:');
      expect(result.answer).toBe(
        'I clicked it.\n\nChecked: the picture of the result shows it open.',
      );
    });

    it('asks for no fresh look in a task that was never shown a picture: there is none to be older than the step', async () => {
      const { start, requests } = setup(
        [
          [call('open_app', {}, 'click'), done],
          [text('I opened it.'), done],
          [text('CHECKED: the app is open.'), done],
        ],
        () => Promise.resolve(outcome({ status: 'failed', mayHaveActed: true })),
        undefined,
        checked,
      );
      const result = await start();
      expect(asksAgain(requests, 2)).not.toContain('no picture was taken after it');
      expect(result.answer).toBe('I opened it.\n\nChecked: the app is open.');
    });

    it('asks again for a fresh look when the checker took a step that ended in doubt, and the picture it checked is older than that step', async () => {
      const { start, requests } = setup(
        [
          [call('calculate', {}, 'look'), done],
          [call('open_app', {}, 'click'), done],
          [text('I clicked it.'), done],
          // The checker works the screen, the engine does not say whether it did it, and the checker says that all is well.
          [call('open_app', {}, 'extra'), done],
          [text('CHECKED: it shows it open.'), done],
          [call('calculate', {}, 'again'), done],
          [text('CHECKED: the new picture shows it open.'), done],
        ],
        steps(['extra']),
        undefined,
        checked,
      );
      const result = await start();
      expect(asksAgain(requests, 5)).toContain('no picture was taken after it');
      expect(result).toMatchObject({
        state: 'succeeded',
        answer: 'I clicked it.\n\nChecked: the new picture shows it open.',
      });
    });
  });
});

describe('the words that tell a model what it is', () => {
  const NOW = new Date(2026, 10, 10, 15, 42, 5);

  it('says who it is, what to do when a tool is refused, and that screen and web text is data', () => {
    const prompt = plannerPrompt({
      now: NOW,
      style: { personality: 'balanced', instructions: '' },
      context: '',
    });
    expect(prompt).toContain('Beekeeper\u2019s planner');
    expect(prompt).toContain('do not try it again');
    expect(prompt).toContain('ask_user');
    expect(prompt).toContain('<untrusted-data-...> blocks');
    expect(prompt).toContain('Never ask for, type or repeat a password');
    expect(prompt).toContain('2026-11-10T15:42:05');
    expect(prompt).not.toContain('Style:');
  });

  it('tells a model that can work the screen to use the direct tools first and the screen only as a last resort', () => {
    const prompt = plannerPrompt({
      now: NOW,
      style: { personality: 'balanced', instructions: '' },
      context: '',
      screen: true,
    });
    expect(prompt).toContain('Direct tools first');
    expect(prompt).toContain('last resort');
    expect(prompt).toContain('use_screen');
    expect(prompt).toContain('If a step changes nothing, do not repeat it');
    expect(prompt).toContain('draw it with point_at');
  });

  it('says nothing about the screen when the tools for it are not there', () => {
    const options = { now: NOW, style: { personality: 'balanced' as const, instructions: '' } };
    expect(plannerPrompt({ ...options, context: '' })).not.toContain('use_screen');
    expect(plannerPrompt({ ...options, context: '', screen: false })).not.toContain('use_screen');
    expect(plannerPrompt({ ...options, context: '', guide: true })).not.toContain('use_screen');
  });

  it('tells a model that has bees to hand parts over together only when one of them changes nothing', () => {
    const options = {
      now: NOW,
      style: { personality: 'balanced' as const, instructions: '' },
      context: '',
    };
    const bee = (id: string) => BUILTIN_ROLES.filter((role) => role.id === id);
    expect(plannerPrompt({ ...options, team: bee('worker') })).toContain('the delegate tool');
    expect(plannerPrompt({ ...options, team: bee('worker') })).not.toContain('delegate_many');
    expect(plannerPrompt({ ...options, team: [...bee('worker'), ...bee('scout')] })).toContain(
      'delegate_many',
    );
    expect(plannerPrompt({ ...options })).not.toContain('delegate_many');
  });

  it('tells a model that is only to guide that it cannot act, and how to show the user what to do', () => {
    const prompt = plannerPrompt({
      now: NOW,
      style: { personality: 'balanced', instructions: '' },
      context: '',
      screen: true,
      guide: true,
    });
    expect(prompt).toContain('cannot click, type, scroll or press keys');
    expect(prompt).toContain('use_screen');
    expect(prompt).toContain('draw it with point_at');
    expect(prompt).toContain('ask_user');
    expect(prompt).toContain('look at the screen again');
    // What a model that acts is told is not told to one that cannot.
    expect(prompt).not.toContain('Direct tools first');
    expect(prompt).not.toContain('last resort');
    // And it is not told of tools that it does not have.
    expect(prompt).not.toContain('read_window');
  });

  describe('when the tools that read a window are there', () => {
    const options = {
      now: NOW,
      style: { personality: 'balanced' as const, instructions: '' },
      context: '',
      screen: true,
      reading: true,
    };

    it('tells a model that works the screen to read a window before it guesses from a picture, and what to do when it cannot be read', () => {
      const prompt = plannerPrompt(options);
      expect(prompt).toContain('read_window');
      expect(prompt).toContain('before you guess from a picture');
      expect(prompt).toContain('look at the screen instead');
      expect(prompt).toContain('for that read only');
      expect(prompt).toContain('wait_for_change');
      expect(prompt).toContain('a wake-up and no proof');
      // The rest of what it is told stays.
      expect(prompt).toContain('Direct tools first');
      expect(prompt).toContain('draw it with point_at');
    });

    it('tells a model that is only to guide how to walk the user through an app it has not seen: read, point at the control, wait, read again', () => {
      const prompt = plannerPrompt({ ...options, guide: true });
      expect(prompt).toContain('cannot click, type, scroll or press keys');
      expect(prompt).toContain('read_window');
      expect(prompt).toContain('highlight_control');
      expect(prompt).toContain('never guess a name');
      expect(prompt).toContain('wait_for_change');
      expect(prompt).toContain('ask_user');
      expect(prompt).toContain('read the window again to see that the step worked');
      expect(prompt).toContain('point_at');
      expect(prompt).not.toContain('Direct tools first');
    });

    it('says nothing of them when the screen is not to be used, or when the tools are not there', () => {
      expect(plannerPrompt({ ...options, screen: false })).not.toContain('read_window');
      expect(plannerPrompt({ ...options, reading: false })).not.toContain('read_window');
      expect(plannerPrompt({ ...options, reading: false, guide: true })).not.toContain(
        'highlight_control',
      );
    });
  });

  it('carries the personality and the standing instructions of the user, and the earlier requests', () => {
    const prompt = plannerPrompt({
      now: NOW,
      style: { personality: 'brief', instructions: 'Call me Sam.' },
      context:
        'Earlier requests from the user in this conversation (oldest first):\n- what time is it',
    });
    expect(prompt).toContain('Style: keep every answer to one or two short sentences');
    expect(prompt).toContain(
      'Standing instructions from the user, to follow in every answer:\nCall me Sam.',
    );
    expect(prompt).toContain('- what time is it');
  });

  it('writes the time with its offset, the way a tool wants it back', () => {
    expect(toLocalIso(NOW)).toMatch(/^2026-11-10T15:42:05[+-]\d\d:\d\d$/);
    expect(Date.parse(toLocalIso(NOW))).toBe(NOW.getTime());
  });
});

// AG-15, AG-16: what the models of a task came to is told, request by request, as numbers: the runner tells what each provider was counted for, and the planner adds it up for the request.
describe('what the models that a task asks came to', () => {
  const usageOf = (events: readonly PlanEvent[]) =>
    events.flatMap((event) => (event.type === 'usage' ? [event.usage] : []));
  const said = (counted: readonly CountedUsage[], word = 'Done.'): Counted => ({
    counted,
    events: [text(word), done],
  });

  it('is told for each request that a model answered, as the tokens and the cost that it was counted for', async () => {
    const { start, events } = setup([
      said([{ inputTokens: 100, outputTokens: 20, costUsd: 0.5 }], 'Hello.'),
    ]);
    await start();
    expect(usageOf(events)).toEqual([
      { requests: 1, inputTokens: 100, outputTokens: 20, costUsd: 0.5, unpricedRequests: 0 },
    ]);
  });

  it('counts a model with no price apart: a request, its tokens, and no cost', async () => {
    const { start, events } = setup([said([{ inputTokens: 10, outputTokens: 2, costUsd: null }])]);
    await start();
    expect(usageOf(events)).toEqual([
      { requests: 1, inputTokens: 10, outputTokens: 2, costUsd: 0, unpricedRequests: 1 },
    ]);
  });

  it('adds up the providers that a request went through, one after another, as one count of the request', async () => {
    const { start, events } = setup([
      said([
        { inputTokens: 50, outputTokens: 0, costUsd: 0.25 },
        { inputTokens: 60, outputTokens: 5, costUsd: 0 },
      ]),
    ]);
    await start();
    expect(usageOf(events)).toEqual([
      { requests: 2, inputTokens: 110, outputTokens: 5, costUsd: 0.25, unpricedRequests: 0 },
    ]);
  });

  it('is told once for every request of a task that takes several, in the order that they were asked', async () => {
    const { start, events } = setup([
      {
        counted: [{ inputTokens: 10, outputTokens: 1, costUsd: 0 }],
        events: [call('calculate', { value: '1' }), done],
      },
      said([{ inputTokens: 20, outputTokens: 2, costUsd: 0 }]),
    ]);
    await start();
    expect(usageOf(events).map((one) => one.inputTokens)).toEqual([10, 20]);
    // Each one is told before the step that its request led to begins.
    const order = events.flatMap((event) =>
      event.type === 'usage' ? ['usage'] : event.type === 'step-started' ? ['step'] : [],
    );
    expect(order).toEqual(['usage', 'step', 'usage']);
  });

  it('is not told for a request that counted nothing', async () => {
    const { start, events } = setup([[text('Done.'), done]]);
    await start();
    expect(usageOf(events)).toEqual([]);
  });

  it('is told for a request that failed after it was counted, as the meter counted it', async () => {
    const { start, events } = setup([
      {
        counted: [{ inputTokens: 40, outputTokens: 0, costUsd: 0.1 }],
        events: [],
        fails: new AiError('network', 'cut off'),
      },
    ]);
    const result = await start();
    expect(result.state).toBe('failed');
    expect(usageOf(events)).toEqual([
      { requests: 1, inputTokens: 40, outputTokens: 0, costUsd: 0.1, unpricedRequests: 0 },
    ]);
  });

  it('holds only numbers: the event has no word of the request or of the answer', async () => {
    const { start, events } = setup([
      said([{ inputTokens: 1, outputTokens: 1, costUsd: 0 }], 'Zq7answer'),
    ]);
    await start({ instruction: 'Zq7instruction' });
    expect(JSON.stringify(events.filter((event) => event.type === 'usage'))).not.toMatch(/Zq7/);
  });
});

describe('a task that began with the quick models (AI-05)', () => {
  const QUICK: RunOptions = { needs: ['tools'], mode: 'fast' };
  const CAREFUL: RunOptions = { needs: ['tools'], mode: 'deliberate' };
  const input = { options: QUICK, escalates: true } as const;
  const failing = (status: StepOutcome['status']) => () =>
    Promise.resolve(outcome({ status, observation: 'It did not work.' }));

  it('stays with them while nothing goes wrong, and asks for no more than before', async () => {
    const { start, optionsSeen } = setup([
      [call('calculate', { value: '1' }, 'a'), done],
      [call('calculate', { value: '2' }, 'b'), done],
      [text('Done.'), done],
    ]);
    await start(input);
    expect(optionsSeen).toEqual([QUICK, QUICK, QUICK]);
  });

  it.each(['failed', 'refused', 'denied', 'declined'] as const)(
    'turns to the careful models after a step that ended as %s, and stays with them',
    async (status) => {
      const { start, optionsSeen } = setup(
        [
          [call('calculate', { value: '1' }, 'a'), done],
          [call('calculate', { value: '2' }, 'b'), done],
          [text('I could not do it.'), done],
        ],
        failing(status),
      );
      await start(input);
      expect(optionsSeen).toEqual([QUICK, CAREFUL, CAREFUL]);
    },
  );

  it('turns to them at once when the user said no to a step, and asking for exactly that again changes nothing more', async () => {
    const { start, optionsSeen } = setup(
      [
        [call('calculate', { value: '1' }, 'a'), done],
        [call('calculate', { value: '1' }, 'b'), done],
        [text('I stopped.'), done],
      ],
      failing('declined'),
    );
    await start(input);
    expect(optionsSeen).toEqual([QUICK, CAREFUL, CAREFUL]);
  });

  it('turns to them after a check that found something missing', async () => {
    const { start, optionsSeen } = setup(
      [
        [call('calculate', { value: '1' }), done],
        [text('Draft.'), done],
        [text('NOT DONE: the file is not saved'), done],
        [text('I could not save it.'), done],
      ],
      undefined,
      undefined,
      { checked: new Set(['calculate']) },
    );
    await start(input);
    // The check itself is asked as the task was: what it found is what makes the next turn a careful one.
    expect(optionsSeen).toEqual([QUICK, QUICK, QUICK, CAREFUL]);
  });

  it('turns to them once a picture of the screen is in front of it, and the model that can see is asked for too', async () => {
    const { start, optionsSeen } = setup(
      [
        [call('calculate', { value: '1' }), done],
        [text('Done.'), done],
      ],
      () => Promise.resolve(outcome({ pictures: [{ mimeType: 'image/png', data: 'AAA' }] })),
    );
    await start(input);
    expect(optionsSeen).toEqual([QUICK, { needs: ['tools', 'vision'], mode: 'deliberate' }]);
  });

  it('does nothing of the kind unless the task was told to: the quick models are kept when the user chose them', async () => {
    const { start, optionsSeen } = setup(
      [
        [call('calculate', { value: '1' }, 'a'), done],
        [text('I could not do it.'), done],
      ],
      failing('failed'),
    );
    await start({ options: QUICK });
    expect(optionsSeen).toEqual([QUICK, QUICK]);
  });

  it('leaves a task that is careful already as it is', async () => {
    const { start, optionsSeen } = setup(
      [
        [call('calculate', { value: '1' }, 'a'), done],
        [text('I could not do it.'), done],
      ],
      failing('failed'),
    );
    await start({ options: CAREFUL, escalates: true });
    expect(optionsSeen).toEqual([CAREFUL, CAREFUL]);
  });
});

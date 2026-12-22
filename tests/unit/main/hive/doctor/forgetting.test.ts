/**
 * What the doctor found is not given to a model again once the doctor has forgotten it (c-sec 211358 F1): when it was switched off since, and half an hour after the check. A task that goes on
 * after that (it was waiting for an answer, or paused) has its conversation cleared of it, and of what the model said or asked after it; what the user said, and how each step ended, stay.
 */
import { describe, expect, it } from 'vitest';
import { AiError } from '@main/ai/errors';
import type { ChatMessage, ChatRequest } from '@main/ai/chat';
import { streamWithFallback, type RunEvent } from '@main/ai/fallback';
import type { GuardTask } from '@main/guardian/gate';
import { TaskTree } from '@main/guardian/tree';
import { createDoctorTools } from '@main/hive/doctor/tools';
import {
  Forgettable,
  FORGOTTEN_RESULT,
  FORGOTTEN_SAID,
  forgottenWords,
} from '@main/hive/queen/forgetting';
import { runPlan } from '@main/hive/queen/planner';
import { Toolbox } from '@main/hive/tools/toolbox';
import { describeDiagnosis } from '@shared/hive/doctor/describe';
import { createFakeLogger } from '../../commands/helpers';
import { agentWorld, asks, MODEL, says, textOf } from '../agents/support/world';
import { queenWorld } from '../agents/support/queen';
import { call, done, text } from '../tools/support/queenHarness';
import { setup, type Setup } from './support';
import { queenFor, run, toldAfter, toolNames } from './queenSupport';

const MINUTE = 60_000;

/** The whole conversation that a request was given, as one text. */
const conversation = (messages: readonly ChatMessage[] | undefined): string =>
  (messages ?? [])
    .map(
      (message) =>
        textOf(message) + (message.role === 'assistant' ? JSON.stringify(message.toolCalls) : ''),
    )
    .join('\n');

/** The system message is the planner's own words: what was found is looked for in what followed it. */
const after = (messages: readonly ChatMessage[] | undefined): string =>
  conversation(messages?.slice(1));

describe('what the doctor found, in a task that goes on', () => {
  /** The check of the PC, then an offer is put to the user: what happens while they decide is what the test does; they decline; the model answers. */
  function scenario(meanwhile: (s: Setup, built: ReturnType<typeof queenFor>) => void) {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [text('Chrome uses the most memory.'), call('apply_fix', { fix: 'f1' }, 'b'), done],
      [text('I left it alone.'), done],
    ]);
    built.approvals.autoAnswer = null;
    built.approvals.onAsk = (asked) => {
      if (asked.prompt.title === 'Close chrome') {
        meanwhile(s, built);
        asked.answer('declined');
      } else {
        asked.answer('approved');
      }
    };
    return { s, built };
  }

  it('is given to the model while it is kept', async () => {
    const { s, built } = scenario((world) => world.clock.advance(29 * MINUTE));
    await run(built);
    const last = after(built.requests[2]?.messages);
    expect(last).toContain('mem.used');
    expect(last).toContain('Chrome uses the most memory.');
    expect(last).toContain('Close chrome');
    expect(s.world.closes).toEqual([]);
  });

  it.each([
    ['half an hour after the check', (world: Setup) => world.clock.advance(30 * MINUTE)],
    [
      'when the doctor was switched off',
      (world: Setup, built: ReturnType<typeof queenFor>) => {
        world.state.enabled = false;
        built.settings.doctor.enabled = false;
        world.service.disable();
      },
    ],
    [
      'when the doctor was switched off and on again',
      (world: Setup) => {
        world.service.disable();
      },
    ],
  ] as const)(
    'is taken out of the conversation %s, with what the model said after it, and the rest stays',
    async (_name, meanwhile) => {
      const { built } = scenario(meanwhile);
      await run(built);
      const messages = built.requests[2]?.messages;
      const last = after(messages);
      expect(last).not.toMatch(/chrome|mem\.used|prog\.|GB|\bf1\b/i);
      expect(last).toContain('my computer is slow');
      const tools = messages?.filter((message) => message.role === 'tool');
      expect(tools?.[0]?.content).toBe(FORGOTTEN_RESULT);
      // The step that the user said no to came after what was forgotten, and keeps its own words, which are fixed: the model still knows that the user said no.
      expect(tools?.[1]?.content).toContain('The user said no');
      const said = messages?.filter((message) => message.role === 'assistant');
      expect(said?.map((message) => message.content)).toEqual(['', FORGOTTEN_SAID]);
      // The call that came after what was forgotten keeps its name, and is given an id of ours, which its answer has too.
      expect(said?.[1]?.role === 'assistant' ? said[1].toolCalls : undefined).toEqual([
        { id: 'removed_id_4_0', name: 'apply_fix', arguments: '{}' },
      ]);
      expect(tools?.[1]?.toolCallId).toBe('removed_id_4_0');
    },
  );

  it('keeps what the model says after it was cleared, and clears each check by its own time', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [text('Chrome is using a lot.'), call('ask_user', { question: 'Go on?' }, 'b'), done],
      [call('check_events', {}, 'c'), done],
      [text('Now the events.'), call('ask_user', { question: 'And now?' }, 'd'), done],
      [text('Without the first check.'), call('ask_user', { question: 'Last?' }, 'e'), done],
      [text('Done.'), done],
    ]);
    let asked = 0;
    built.queen.manager.onChange((view) => {
      if (view.question === undefined) return;
      asked += 1;
      // Twenty minutes pass at the first question and twenty more at the second: by then the check of the PC is forty minutes old, and the check of the log twenty.
      if (asked < 3) s.clock.advance(20 * MINUTE);
      built.queen.manager.answer(view.id, view.questionId ?? 0, `yes ${asked.toString()}`);
    });
    await run(built);
    expect(after(built.requests[3]?.messages)).toContain('mem.used');
    const fifth = after(built.requests[4]?.messages);
    expect(fifth).not.toMatch(/mem\.used|Chrome/);
    expect(fifth).toContain('ev.shutdown');
    expect(fifth).toContain('yes 2');
    const sixth = after(built.requests[5]?.messages);
    expect(sixth).toContain('Without the first check.');
    expect(sixth).toContain('yes 3');
  });

  it('is not made again by the executor for a tool that reads nothing of the PC', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('explain_error', { code: '0x80070005' }, 'a'), done],
      [text('Access is denied.'), call('ask_user', { question: 'More?' }, 'b'), done],
      [text('Done.'), done],
    ]);
    built.queen.manager.onChange((view) => {
      if (view.question === undefined) return;
      s.clock.advance(120 * MINUTE);
      built.queen.manager.answer(view.id, view.questionId ?? 0, 'no');
    });
    await run(built, 'what does error 0x80070005 mean');
    expect(after(built.requests[2]?.messages)).toContain('ERROR_ACCESS_DENIED');
    expect(toolNames(built, 2)).toContain('explain_error');
    expect(toldAfter(built, 1)).toContain('ERROR_ACCESS_DENIED');
  });
});

// c-adv 044324 F1: the next provider of a fallback was sent the request as it was made, with what the doctor found, though the doctor was switched off while the first one was asked.
describe('a request that is tried on another provider', () => {
  it('does not give the next one what was forgotten while the first was asked', async () => {
    const pc = setup();
    const w = agentWorld();
    const one = { ...MODEL, id: 'one' };
    const two = { ...MODEL, id: 'two' };
    const sent: ChatRequest[] = [];
    let turns = 0;
    await runPlan(
      {
        model: {
          async *run(request, signal) {
            if (turns++ === 0) {
              yield* asks('check_pc', {});
              return;
            }
            yield* streamWithFallback([one, two], request, signal, {
              open: (info) => ({
                info,
                async *stream(attempt) {
                  await Promise.resolve();
                  sent.push(attempt);
                  if (info.id === 'one') {
                    pc.state.enabled = false;
                    pc.service.disable();
                    throw new AiError('timeout', 'the first provider failed');
                  }
                  yield { type: 'text', delta: 'Done.' };
                  yield { type: 'done', reason: 'stop' };
                },
              }),
            });
          },
        },
        toolbox: new Toolbox([]),
        runTool: async () => {
          const result = await pc.service.diagnose('task:root', w.root.signal);
          if (!result.ok) throw new Error(result.reason);
          return {
            tool: 'check_pc',
            status: 'done',
            summary: 'Checked',
            observation: describeDiagnosis(result.diagnosis).text,
            cards: [],
            forget: pc.service.forgetting(),
          };
        },
        newId: () => 'id',
        logger: createFakeLogger(),
      },
      w.root,
      { system: 'SYSTEM', instruction: 'Check my slow computer' },
      { proceed: () => Promise.resolve(true), amendments: () => [], elapsedMs: () => 0 },
      () => undefined,
    );
    expect(sent).toHaveLength(2);
    expect(conversation(sent[0]?.messages)).toContain('mem.used');
    expect(conversation(sent[1]?.messages)).not.toContain('mem.used');
    expect(conversation(sent[1]?.messages)).toContain(FORGOTTEN_RESULT);
    // The request that providers are given says nothing of how it is made.
    expect(sent[1]).not.toHaveProperty('refresh');
  });
});

// c-adv 044324 F2: a note that the planner wrote from its own check was handed to a bee with no limit on how long it is kept.
describe('a note that was written from what the doctor found', () => {
  it('is cleared from the bee when what it was written from is forgotten', async () => {
    const pc = setup();
    const w = queenWorld({
      families: [createDoctorTools({ service: pc.service, enabled: () => pc.state.enabled })],
      turns: [
        asks('check_pc', {}),
        asks('delegate', { bee: 'worker', note: 'Chrome uses 9.8 GB (mem.used). Compare it.' }),
        () => {
          pc.state.enabled = false;
          pc.service.disable();
          return asks('calculate', { expression: '1 + 1' });
        },
        says('Done comparing.'),
        says('Done.'),
      ],
    });
    await w.say('My computer is slow, investigate and compare the memory use.');
    expect(after(w.requests[2]?.messages)).toContain('Chrome uses 9.8 GB');
    expect(after(w.requests[3]?.messages)).not.toContain('Chrome uses 9.8 GB');
    expect(after(w.requests[4]?.messages)).not.toContain('Chrome uses 9.8 GB');
  });
});

// c-wire 052855 F1 and c-sec 050453 F1: a later step that repeats what a check found (a sum of its figures, a tool that the model made up) is forgotten with it.
describe('what a later step made of what the doctor found', () => {
  it('is forgotten with it, and the user’s answer is not', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('calculate', { expression: '9842 + 0' }, 'b'), call('chrome_9842', {}, 'c'), done],
      [call('ask_user', { question: 'Go on?' }, 'd'), done],
      [text('Done.'), done],
    ]);
    built.queen.manager.onChange((view) => {
      if (view.question === undefined) return;
      s.clock.advance(31 * MINUTE);
      built.queen.manager.answer(view.id, view.questionId ?? 0, 'yes please');
    });
    await run(built);
    expect(after(built.requests[2]?.messages)).toContain('9842');
    const last = after(built.requests[3]?.messages);
    expect(last).not.toContain('9842');
    expect(last).toContain('yes please');
  });
});

// c-wire 052855 F2: what was taken out is in nothing that is made after it, so a part handed to a bee after it is not cleared.
describe('a part handed to a bee after what was found was forgotten', () => {
  it('keeps its note and the answer of the bee', async () => {
    const pc = setup();
    const w = queenWorld({
      families: [createDoctorTools({ service: pc.service, enabled: () => true })],
      autoAnswer: null,
      turns: [
        asks('check_pc', {}),
        asks('apply_fix', { fix: 'f1' }),
        asks('delegate', { bee: 'worker', note: 'Say hello to the user.' }),
        says('Hello from the worker.'),
        says('Done.'),
      ],
    });
    w.approvals.onAsk = (asked) => {
      if (asked.prompt.title === 'Close chrome') {
        pc.clock.advance(31 * MINUTE);
        asked.answer('declined');
      } else {
        asked.answer('approved');
      }
    };
    await w.say('My computer is slow, find out why and fix it.');
    expect(after(w.requests[3]?.messages)).toContain('Say hello to the user.');
    expect(after(w.requests[4]?.messages)).toContain('Hello from the worker.');
  });
});

describe('what a bee found with the doctor', () => {
  const REQUEST = 'My computer is slow, find out why and fix it.';
  const FOUND = 'Memory is almost full. Chrome uses the most of it (mem.used).';

  function bees(turns: NonNullable<Parameters<typeof queenWorld>[0]>['turns']) {
    const pc = setup();
    const w = queenWorld({
      turns: turns ?? [],
      autoAnswer: null,
      families: [createDoctorTools({ service: pc.service, enabled: () => true })],
    });
    w.approvals.onAsk = (asked) => {
      if (asked.prompt.title === 'Close chrome') {
        pc.clock.advance(31 * MINUTE);
        asked.answer('declined');
      } else {
        asked.answer('approved');
      }
    };
    return { ...w, pc };
  }

  it('is taken out of the answer of the bee that the Queen was given, when it is over', async () => {
    const w = bees([
      asks('delegate', { bee: 'doctor', note: 'Find out why the PC is slow.' }),
      asks('check_pc', {}),
      says(FOUND),
      asks('apply_fix', { fix: 'f1' }),
      says('I left it alone.'),
    ]);
    await w.say(REQUEST);
    expect(after(w.requests[3]?.messages)).toContain('Chrome uses the most of it');
    expect(after(w.requests[4]?.messages)).not.toMatch(/chrome|mem\.used/i);
    expect(after(w.requests[4]?.messages)).toContain(REQUEST);
  });

  it('is not handed to a bee that is asked for after it was over', async () => {
    const w = bees([
      asks('delegate', { bee: 'doctor', note: 'Find out why the PC is slow.' }),
      asks('check_pc', {}),
      says(FOUND),
      asks('apply_fix', { fix: 'f1' }),
      asks('delegate', { bee: 'scout', note: 'Say what was found.', inputs: ['doctor-1'] }),
      says('I could not pass it on.'),
    ]);
    await w.say(REQUEST);
    const last = after(w.requests[5]?.messages);
    expect(last).toContain('What doctor-1 found is forgotten now');
    expect(last).not.toContain('Chrome uses the most');
  });
});

describe('a part of the task handed to a bee with what another bee found', () => {
  it('has that replaced in the bee conversation when it is due, and keeps what the bee says of it from then on', async () => {
    const requests: ChatRequest[] = [];
    let due = false;
    const model = {
      async *run(request: ChatRequest): AsyncGenerator<RunEvent> {
        requests.push(request);
        await Promise.resolve();
        // The report is over while the bee works: at its second turn.
        due = true;
        yield* requests.length === 1
          ? [text('It said Chrome.'), call('nothing', {}, 'a'), done]
          : [text('Done.'), done];
      },
    };
    const task = {
      taskId: 't',
      tree: new TaskTree('t'),
      signal: new AbortController().signal,
      tainted: false,
    } as unknown as GuardTask;
    await runPlan(
      {
        model,
        toolbox: new Toolbox([]),
        runTool: () =>
          Promise.resolve({
            tool: 'x',
            status: 'done',
            summary: 'x',
            observation: 'ok',
            cards: [],
          }),
        newId: () => 'x',
        logger: createFakeLogger(),
      },
      task,
      {
        system: 'SYSTEM',
        instruction: 'find out',
        briefing: 'Your part. The doctor bee said: Chrome is big.',
        handedOn: { forget: () => due, instead: 'Your part.' },
      },
      { proceed: () => Promise.resolve(true), amendments: () => [], elapsedMs: () => 0 },
      () => undefined,
    );
    expect(requests[0]?.messages[2]?.content).toBe(
      'Your part. The doctor bee said: Chrome is big.',
    );
    expect(requests[1]?.messages[2]?.content).toBe('Your part.');
    expect(after(requests[1]?.messages)).not.toContain('Chrome');
  });
});

// c-adv 062706 F1 F2: what the model chose (the names of the fields that it sent, the id of a call) is forgotten with what was found, and what the user answered is not.
describe('what the model wrote of a call after what was found', () => {
  it.each([
    ['half an hour after the check', (world: Setup) => world.clock.advance(31 * MINUTE)],
    [
      'when the doctor was switched off',
      (world: Setup, built: ReturnType<typeof queenFor>) => {
        world.state.enabled = false;
        built.settings.doctor.enabled = false;
      },
    ],
  ])('is not sent again %s: the refusal of bad fields and the id of a call', async (_, happens) => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('ask_user', { question: 'Continue?', chrome_9842: true }, 'b'), done],
      [call('calculate', { expression: '1 + 1' }, 'chrome_7721'), done],
      [call('ask_user', { question: 'Continue?' }, 'c'), done],
      [text('Done.'), done],
    ]);
    built.queen.manager.onChange((view) => {
      if (view.question === undefined) return;
      happens(s, built);
      built.queen.manager.answer(view.id, view.questionId ?? 0, 'yes please');
    });
    await run(built);
    const last = JSON.stringify(built.requests[4]?.messages);
    expect(last).not.toContain('chrome_9842');
    expect(last).not.toContain('chrome_7721');
    expect(last).toContain('yes please');
  });
});

// c-adv 062706 F3 and c-cor 060012 F2: what a bee did after its note was cleared is its own, and reaches the Queen.
describe('a bee whose note was cleared while it worked', () => {
  it('gives the Queen what it did after, which is not forgotten with the note', async () => {
    const pc = setup();
    const w = queenWorld({
      families: [createDoctorTools({ service: pc.service, enabled: () => true })],
      turns: [
        asks('check_pc', {}),
        asks('delegate', { bee: 'worker', note: 'Chrome uses 9.8 GB. Also do the sum.' }),
        () => {
          pc.clock.advance(31 * MINUTE);
          return asks('calculate', { expression: '1 + 1' });
        },
        asks('calculate', { expression: '2 + 2' }),
        says('The fresh calculation result is 4.'),
        says('Done.'),
      ],
    });
    await w.say('My computer is slow. Check it, and calculate 2 + 2.');
    expect(after(w.requests[4]?.messages)).not.toContain('Chrome uses 9.8 GB');
    expect(after(w.requests[5]?.messages)).toContain('The fresh calculation result is 4.');
  });
});

describe('what is forgotten', () => {
  const tool = (content: string): ChatMessage => ({ role: 'tool', toolCallId: 'a', content });
  const said = (content: string): ChatMessage => ({
    role: 'assistant',
    content,
    toolCalls: [{ id: 'b', name: 'ask_user', arguments: '{"question":"Chrome?"}' }],
  });

  it('is the message that is due and what the model said after it, once: the calls after it keep their names and lose their ids, and what was said before stays', () => {
    let due = false;
    const forgettable = new Forgettable();
    const messages: ChatMessage[] = [
      said('Chrome?'),
      { role: 'user', content: 'yes' },
      tool('mem.used'),
      said(''),
      said('Chrome is big.'),
    ];
    forgettable.add(2, () => due);
    forgettable.apply(messages);
    expect(messages[2]).toEqual(tool('mem.used'));
    due = true;
    forgettable.apply(messages);
    expect(messages[0]).toEqual(said('Chrome?'));
    expect(messages[1]).toEqual({ role: 'user', content: 'yes' });
    expect(messages[2]).toEqual(tool(FORGOTTEN_RESULT));
    expect(messages[3]).toEqual({
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'removed_id_3_0', name: 'ask_user', arguments: '{}' }],
    });
    expect(messages[4]).toEqual({
      role: 'assistant',
      content: FORGOTTEN_SAID,
      toolCalls: [{ id: 'removed_id_4_0', name: 'ask_user', arguments: '{}' }],
    });
    // What the model says after it was cleared is its own again.
    messages.push(said('Fine.'));
    forgettable.apply(messages);
    expect(messages.at(-1)).toEqual(said('Fine.'));
  });

  // c-cor 060012 F1: what is carried on from step to step asks each thing once, however many steps there were.
  it('asks each of the things that expire once, however often what was carried on was put together', () => {
    let asked = 0;
    const forgettable = new Forgettable();
    const messages: ChatMessage[] = [tool('found')];
    forgettable.add(0, () => {
      asked += 1;
      return false;
    });
    for (let step = 1; step <= 30; step += 1) {
      const carried = forgettable.carried();
      messages.push(tool(`step ${step.toString()}`));
      if (carried !== undefined) forgettable.add(step, carried);
    }
    asked = 0;
    forgettable.apply(messages);
    expect(asked).toBeLessThanOrEqual(31);
  });

  it('keeps how the step ended in the words that stand in its place, and nothing that it said', () => {
    for (const status of ['done', 'declined', 'denied', 'refused', 'stopped', 'failed'] as const) {
      expect(forgottenWords(status), status).toMatch(/forgotten now/);
      expect(forgottenWords(status), status).not.toMatch(/chrome|mem\.used/i);
    }
    expect(forgottenWords('declined')).toContain('The user said no to this step');
    expect(forgottenWords('denied')).toContain('not allowed');
    expect(forgottenWords('failed')).toContain('did not work');
  });

  it('can be the words that hand a part to a bee, replaced by words that hold nothing of it', () => {
    const forgettable = new Forgettable();
    const messages: ChatMessage[] = [{ role: 'user', content: 'note and what was found' }];
    forgettable.add(0, () => true, 'note');
    forgettable.apply(messages);
    expect(messages).toEqual([{ role: 'user', content: 'note' }]);
  });
});

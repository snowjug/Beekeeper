import { describe, expect, it } from 'vitest';
import type { TaskView } from '@shared/hive/task';
import { asks, perBee, says, textOf } from './support/world';
import { queenWorld } from './support/queen';

// The done-when of the phase: a task is split between at least three bees, and the card shows each step of each of them as it happens. The Queen, the planner, the manager, the runtime of the
// bees, the gate and the commands are the real ones; the model is a script, the PC a fake and the user a function.

const BLOCK =
  '<untrusted-data-0123456789 source="tool" label="memories">\n1. likes tea for breakfast\n</untrusted-data-0123456789>';
const REQUEST =
  'Plan my morning: check the weather in Paris, find out what I like for breakfast, and set an alarm for 7:30.';

/** The steps of the card that a bee took, in order, as the card shows them. */
const stepsOf = (view: TaskView, agent: string) =>
  view.steps.filter((step) => step.agent === agent);

describe('a task split between three bees', () => {
  function threeBees() {
    // The memory has something to give for the Memory Bee only: it is switched on when the Queen asks for that bee, and off again when the bee has been given it, so that what the Queen
    // knows afterwards comes from the bee and not from the memory.
    const memory = { on: false };
    const w = queenWorld({
      memory: () => (memory.on ? BLOCK : undefined),
      turns: [
        // The Queen hands the weather to the Scout Bee.
        asks('delegate', { bee: 'scout', note: 'Find the weather in Paris for today.' }),
        asks('get_weather', { place: 'Paris' }),
        says('Paris is 18 degrees and partly cloudy.'),
        // Then what the user likes to the Memory Bee.
        () => {
          memory.on = true;
          return asks('delegate', {
            bee: 'memory',
            note: 'What does the user like for breakfast?',
          });
        },
        () => {
          memory.on = false;
          return says('The user likes tea for breakfast.');
        },
        // Then the alarm to the Worker Bee.
        asks('delegate', { bee: 'worker', note: 'Set an alarm for 07:30 tomorrow.' }),
        asks('set_alarm', { at: '2026-11-11T07:30:00' }),
        says('The alarm is set for 07:30.'),
        // And she answers.
        says('Paris is 18 degrees and cloudy, you like tea, and the alarm is set for 07:30.'),
      ],
    });
    return w;
  }

  it('is done by the Queen and three bees, and ends well with the Queen’s own answer', async () => {
    const w = threeBees();

    const view = await w.say(REQUEST);

    expect(view.state).toBe('succeeded');
    expect(view.answer).toBe(
      'Paris is 18 degrees and cloudy, you like tea, and the alarm is set for 07:30.',
    );
    expect(view.agents).toMatchObject([
      { id: 'scout-1', role: 'scout', name: 'Scout Bee', state: 'done', steps: 1 },
      { id: 'memory-1', role: 'memory', name: 'Memory Bee', state: 'done', steps: 0 },
      { id: 'worker-1', role: 'worker', name: 'Worker Bee', state: 'done', steps: 1 },
    ]);
    expect(w.requests).toHaveLength(9);
  });

  it('shows each step on the card, in order, tagged with the bee that took it, and the Queen’s own lines for handing the parts over, in words of ours', async () => {
    const w = threeBees();

    const view = await w.say(REQUEST);

    expect(view.steps.map((step) => [step.agent ?? 'queen', step.tool, step.state])).toEqual([
      ['queen', 'delegate', 'done'],
      ['scout-1', 'get weather', 'done'],
      ['queen', 'delegate', 'done'],
      ['queen', 'delegate', 'done'],
      ['worker-1', 'set alarm', 'done'],
    ]);
    expect(
      view.steps.filter((step) => step.agent === undefined).map((step) => step.summary),
    ).toEqual(['Scout Bee finished', 'Memory Bee finished', 'Worker Bee finished']);
    expect(stepsOf(view, 'worker-1')[0]?.summary).toContain('alarm');
  });

  it('shows the steps while they happen: a step of a bee is on the card as running, and the bee as at work, before it is done', async () => {
    const w = threeBees();

    await w.say(REQUEST);

    const live = w.views.find((view) =>
      view.steps.some((step) => step.agent === 'scout-1' && step.state === 'running'),
    );
    expect(live?.agents).toMatchObject([{ id: 'scout-1', state: 'working', steps: 1 }]);
    expect(live?.steps.at(-2)).toMatchObject({ tool: 'delegate', state: 'running' });
    expect(live?.steps.at(-2)?.summary).toBe('Handing a part to a bee\u2026');
    // And the card is never told a word of what a bee was asked or said.
    const everything = JSON.stringify(w.views);
    expect(everything).not.toContain('Find the weather in Paris for today.');
    expect(everything).not.toContain('Paris is 18 degrees and partly cloudy.');
    expect(everything).not.toContain('What does the user like for breakfast?');
  });

  it('is one request to Guardian: each bee has a task of its own with the id of its role, under the Queen’s, and its steps are written down', async () => {
    const w = threeBees();

    const view = await w.say(REQUEST);

    const tasks = new Map<string, string[]>();
    for (const entry of w.audit.recent(200).reverse()) {
      if (entry.taskId === undefined) continue;
      tasks.set(entry.taskId, [
        ...(tasks.get(entry.taskId) ?? []),
        `${entry.actor}:${entry.kind ?? entry.type}`,
      ]);
    }
    expect([...tasks.keys()].sort()).toEqual([
      view.id,
      `${view.id}/memory-1`,
      `${view.id}/scout-1`,
      `${view.id}/worker-1`,
    ]);
    expect(tasks.get(`${view.id}/scout-1`)).toContain('scout:info.lookup');
    expect(tasks.get(`${view.id}/worker-1`)).toContain('worker:timer.set');
    expect(JSON.stringify(w.audit.recent(200))).not.toContain('Find the weather in Paris');
  });

  it('is tainted as a whole by what the Memory Bee was given: the Worker Bee’s step is asked about, with its name, and what the Queen and the bees that come after know is made from the memories', async () => {
    const w = threeBees();

    const view = await w.say(REQUEST);

    expect(view.warning).toBeDefined();
    expect(w.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      expect.stringMatching(/^Worker Bee: Set an alarm/),
    ]);
    // Requests 0..4 are the Queen’s first turn, the Scout Bee’s two and the Queen’s second, then the Memory Bee’s; 5 is the Queen after it, 6 and 7 the Worker Bee’s, 8 the Queen’s last.
    expect(w.requests.map((request) => request.memoryDerived)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      BLOCK,
      BLOCK,
      BLOCK,
      BLOCK,
    ]);
    expect(w.requests[4]?.memory).toBe(BLOCK);
    expect(w.requests[5]?.memory).toBeUndefined();
  });

  it('tells the Queen about the bees and gives her the tool to hand a part over, and gives each bee the tools of its role and no more', async () => {
    const w = threeBees();

    await w.say(REQUEST);

    const queen = w.requests[0];
    expect(queen?.tools?.map((tool) => tool.name)).toContain('delegate');
    expect(textOf(queen?.messages[0])).toContain('The bees: worker (Worker Bee)');
    expect(textOf(queen?.messages[0])).toContain('scout (Scout Bee)');
    const scout = w.requests[1];
    expect(scout?.tools?.map((tool) => tool.name).sort()).toEqual([
      'calculate',
      'convert_units',
      'define_word',
      'get_time',
      'get_weather',
    ]);
    expect(w.requests[4]?.tools).toEqual([]);
    const worker = w.requests[6]?.tools?.map((tool) => tool.name) ?? [];
    expect(worker).toContain('set_alarm');
    expect(worker).not.toContain('delegate');
    expect(worker).not.toContain('ask_user');
    expect(worker).not.toContain('close_app');
    expect(worker).not.toContain('get_weather');
  });
});

describe('a task that is not split', () => {
  it('is carried out by the Queen herself, with no bee on the card, whatever the switch says', async () => {
    const w = queenWorld({
      turns: [asks('calculate', { expression: '2+2' }), says('It is 4.')],
    });

    const view = await w.say('What is 2+2?');

    expect(view.state).toBe('succeeded');
    expect(view.agents).toBeUndefined();
    expect(view.steps.map((step) => step.agent)).toEqual([undefined]);
  });
});

describe('a part that depends on an earlier part', () => {
  it('is handed the answer of the earlier bee by its name, exactly as it was said, and the Queen is told the name', async () => {
    const w = queenWorld({
      turns: [
        asks('delegate', { bee: 'scout', note: 'Find the weather in Paris for today.' }),
        asks('get_weather', { place: 'Paris' }),
        says('Paris is 18 degrees and partly cloudy.'),
        asks(
          'delegate',
          {
            bee: 'worker',
            note: 'Set a reminder at 8:00 that says what the weather is.',
            inputs: ['scout-1'],
          },
          'call-2',
        ),
        asks('set_reminder', { text: 'Weather: 18 degrees', at: '2026-11-11T08:00:00' }),
        says('The reminder is set.'),
        says('The weather is 18 degrees and the reminder is set for 8:00.'),
      ],
    });

    const view = await w.say('Check the weather in Paris and remind me about it at 8:00.');

    expect(view.state).toBe('succeeded');
    expect(view.agents?.map((agent) => [agent.id, agent.state])).toEqual([
      ['scout-1', 'done'],
      ['worker-1', 'done'],
    ]);
    // The Queen was told the name of the first answer, and the Worker Bee is given what the Scout Bee said, in a block of its own.
    expect(textOf(w.requests[3]?.messages.at(-1))).toContain('Its answer is called scout-1.');
    const briefing = textOf(w.requests[4]?.messages[2]);
    expect(briefing).toContain('Paris is 18 degrees and partly cloudy.');
    expect(briefing).toContain('label="the answer of the Scout Bee"');
    expect(textOf(w.requests[0]?.messages[0])).toContain('name that answer in "inputs"');
  });

  it('is refused for a bee that goes on the internet when the answer is what another bee found on this PC, and the Queen is told so', async () => {
    const w = queenWorld({
      turns: [
        asks('delegate', { bee: 'worker', note: 'List my timers.' }),
        says('You have no timers.'),
        asks(
          'delegate',
          { bee: 'scout', note: 'Look up the weather where the user is.', inputs: ['worker-1'] },
          'call-2',
        ),
        says('I will look it up myself.'),
      ],
    });

    const view = await w.say('What is the weather where I am?');

    expect(view.steps.map((step) => [step.agent ?? 'queen', step.state])).toEqual([
      ['queen', 'done'],
      ['queen', 'refused'],
    ]);
    expect(textOf(w.requests[3]?.messages.at(-1))).toContain('works with the internet');
    expect(view.agents?.map((agent) => agent.id)).toEqual(['worker-1']);
  });
});

describe('parts that work at the same time', () => {
  it('are handed over together by the Queen, and the card shows both bees at work, each step tagged with its bee, and her one step with the answer of each', async () => {
    const w = queenWorld({
      turns: [
        asks('delegate_many', {
          jobs: [
            { bee: 'scout', note: 'Find the weather in Paris.' },
            { bee: 'scout', note: 'Find the weather in Rome.' },
          ],
        }),
        ...perBee(
          {
            'scout:Paris': [asks('get_weather', { place: 'Paris' }), says('Paris is 18 degrees.')],
            'scout:Rome': [asks('get_weather', { place: 'Rome' }), says('Rome is 24 degrees.')],
          },
          4,
        ),
        says('Paris is 18 degrees and Rome is 24.'),
      ],
    });

    const view = await w.say('Compare the weather in Paris and in Rome.');

    expect(view.state).toBe('succeeded');
    expect(view.answer).toBe('Paris is 18 degrees and Rome is 24.');
    expect(view.agents?.map((agent) => [agent.id, agent.state, agent.steps])).toEqual([
      ['scout-1', 'done', 1],
      ['scout-2', 'done', 1],
    ]);
    expect(
      view.steps
        .filter((step) => step.agent === undefined)
        .map((step) => [step.tool, step.summary]),
    ).toEqual([['delegate many', '2 bees finished']]);
    expect(
      view.steps
        .filter((step) => step.agent !== undefined)
        .map((step) => step.agent)
        .sort(),
    ).toEqual(['scout-1', 'scout-2']);
    // While they worked, the card said what the Queen was doing, in words of ours, and showed both bees at work.
    const live = w.views.find(
      (one) => one.agents?.filter((bee) => bee.state === 'working').length === 2,
    );
    expect(live?.steps.find((step) => step.agent === undefined)?.summary).toBe(
      'Handing parts to bees\u2026',
    );
    // What she was told is each answer under its name.
    const told = textOf(w.requests.at(-1)?.messages.at(-1));
    expect(told).toContain('Its answer is called scout-1.');
    expect(told).toContain('Its answer is called scout-2.');
    expect(JSON.stringify(w.views)).not.toContain('Find the weather in Paris.');
  });

  it('are told to the Queen with the tool for them, and only while the bees help, and the prompt says which bees may work together', async () => {
    const on = queenWorld({ turns: [says('Done.')] });
    await on.say('Hello');
    expect(on.requests[0]?.tools?.map((tool) => tool.name)).toContain('delegate_many');
    expect(textOf(on.requests[0]?.messages[0])).toContain('delegate_many');
    expect(textOf(on.requests[0]?.messages[0])).toContain('always works alone');
    // The bees that she may name for the parts that run together are those that change nothing: the Worker Bee is for her to hand over alone.
    const beesOf = (tool: string): string =>
      JSON.stringify(on.requests[0]?.tools?.find((one) => one.name === tool)?.parameters);
    expect(beesOf('delegate_many')).toContain('"scout"');
    expect(beesOf('delegate_many')).not.toContain('"worker"');
    expect(beesOf('delegate')).toContain('"worker"');

    const off = queenWorld({
      settings: { ai: { agentTeamEnabled: false } },
      turns: [says('Done.')],
    });
    await off.say('Hello');
    expect(off.requests[0]?.tools?.map((tool) => tool.name)).not.toContain('delegate_many');
    expect(textOf(off.requests[0]?.messages[0])).not.toContain('delegate_many');
  });

  it('are refused for a bee that changes things on this PC, and the Queen hands it over alone instead', async () => {
    const w = queenWorld({
      turns: [
        asks('delegate_many', {
          jobs: [
            { bee: 'scout', note: 'Find the weather in Paris.' },
            { bee: 'worker', note: 'Set an alarm for 7:30.' },
          ],
        }),
        asks('delegate', { bee: 'worker', note: 'Set an alarm for 7:30.' }, 'call-2'),
        asks('set_alarm', { at: '2026-11-11T07:30:00' }),
        says('The alarm is set.'),
        says('The alarm is set for 7:30.'),
      ],
    });

    const view = await w.say('Check the weather in Paris and set an alarm for 7:30.');

    expect(view.state).toBe('succeeded');
    expect(view.steps.filter((step) => step.agent === undefined).map((step) => step.state)).toEqual(
      ['refused', 'done'],
    );
    expect(textOf(w.requests[1]?.messages.at(-1))).toContain('The Worker Bee works alone');
    expect(view.agents?.map((agent) => agent.id)).toEqual(['worker-1']);
  });

  it('count what the bees did against the cap of the whole task: the Queen cannot go on with the calls that they used', async () => {
    // The cap is four tool calls: the Queen hands a part over (one), the Scout Bee takes the other three, and her own next call is not run.
    const w = queenWorld({
      settings: { ai: { agentMaxSteps: 4 } },
      turns: [
        asks('delegate', { bee: 'scout', note: 'Calculate three values.' }),
        asks('calculate', { expression: '1+1' }, 'bee-1'),
        asks('calculate', { expression: '2+2' }, 'bee-2'),
        asks('calculate', { expression: '3+3' }, 'bee-3'),
        says('The three values are 2, 4 and 6.'),
        asks('calculate', { expression: '4+4' }, 'queen-2'),
        says('The values are 2, 4 and 6, and I could not do a fourth.'),
      ],
    });

    const view = await w.say('Calculate four values, using a bee for the first three.');

    const calls = view.steps.filter((step) => step.tool !== 'check');
    expect(calls.map((step) => [step.agent ?? 'queen', step.tool])).toEqual([
      ['queen', 'delegate'],
      ['scout-1', 'calculate'],
      ['scout-1', 'calculate'],
      ['scout-1', 'calculate'],
    ]);
    // She asked for one more call than was left, which was not run, so the task does not end as done.
    expect(view.state).toBe('failed');
    expect(view.answer).toMatch(/^I stopped after/);
    expect(JSON.stringify(view)).not.toContain('4+4');
  });

  it('count every call that the Queen makes against the cap, whatever name the model gives it: a call named check is a call, and the check of the result is not', async () => {
    const w = queenWorld({
      settings: { ai: { agentMaxSteps: 4 } },
      turns: [
        asks('check', {}, 'bad-1'),
        asks('check', {}, 'bad-2'),
        asks('check', {}, 'bad-3'),
        asks('delegate', { bee: 'scout', note: 'Calculate a value.' }, 'handoff'),
        asks('calculate', { expression: '1+1' }, 'bee-1'),
        says('The value is 2.'),
        says('Done.'),
      ],
    });

    const view = await w.say('First check the task, then use a bee to calculate a value.');

    // Three calls of a tool that there is not and the one that hands the part over are the four that the cap allows: the bee has none left.
    expect(view.steps.filter((step) => step.agent !== undefined)).toHaveLength(0);
    expect(JSON.stringify(view)).not.toContain('1+1');
    expect(w.requests.length).toBeGreaterThan(3);
  });

  it('give a bee only the calls that the Queen has left of the cap, her own call that handed the part over included', async () => {
    const w = queenWorld({
      settings: { ai: { agentMaxSteps: 4 } },
      turns: [
        asks('delegate', { bee: 'scout', note: 'Calculate four values.' }),
        asks('calculate', { expression: '1+1' }, 'bee-1'),
        asks('calculate', { expression: '2+2' }, 'bee-2'),
        asks('calculate', { expression: '3+3' }, 'bee-3'),
        asks('calculate', { expression: '4+4' }, 'bee-4'),
        says('I could not do all four.'),
      ],
    });

    const view = await w.say('Calculate four values, using a bee.');

    // Four calls may be made in all, and one of them was the Queen's, so the bee may make three.
    const scout = view.steps.filter((step) => step.agent === 'scout-1' && step.tool !== 'check');
    expect(scout).toHaveLength(3);
    expect(JSON.stringify(view)).not.toContain('4+4');
  });

  it('are told all that the user said since the request, the last change too, when the request has grown long', async () => {
    const latest = 'Do not write any notes.';
    const held: { w?: ReturnType<typeof queenWorld> } = {};
    const w = queenWorld({
      turns: [
        // While the Queen thinks, the user changes the request ten times (the first nine are long).
        () => {
          const manager = held.w?.manager;
          const id = manager?.current()?.id ?? '';
          for (let index = 0; index < 9; index += 1) {
            expect(manager?.amend(id, `Detail ${index}: ${'detail '.repeat(70)}`)).toBe(true);
          }
          expect(manager?.amend(id, latest)).toBe(true);
          return says('Replanning.');
        },
        asks('delegate', { bee: 'worker', note: 'Read my notes.' }),
        says('I read the notes.'),
        says('Done.'),
      ],
    });
    held.w = w;

    await w.say('Help with my notes.');

    const worker = w.requests.find((request) =>
      textOf(request.messages[0]).includes('You are the Worker Bee.'),
    );
    expect(worker).toBeDefined();
    // The request is longer than what a bee used to be told, and the change that came last is in it.
    expect(textOf(worker?.messages[1]).length).toBeGreaterThan(4000);
    expect(textOf(worker?.messages[1])).toContain(`The user then said: ${latest}`);
  });
});

describe('the bees, until the user lets them help', () => {
  it('are not there by default: no tool to hand a part over, no word about bees to the model, and a call for it is refused', async () => {
    const w = queenWorld({
      settings: { ai: { agentTeamEnabled: false } },
      turns: [
        asks('delegate', { bee: 'scout', note: 'Find the weather in Paris.' }),
        says('I did it myself.'),
      ],
    });

    const view = await w.say(REQUEST);

    expect(w.requests[0]?.tools?.map((tool) => tool.name)).not.toContain('delegate');
    expect(textOf(w.requests[0]?.messages[0])).not.toContain('The bees:');
    expect(view.agents).toBeUndefined();
    expect(view.steps).toMatchObject([{ tool: 'delegate', state: 'refused' }]);
    expect(w.requests).toHaveLength(2);
  });

  it('are not there when the Queen does not plan tasks, whatever the switch of the bees says', () => {
    const planning = queenWorld({
      settings: { ai: { agentEnabled: true, agentTeamEnabled: true } },
    });
    expect(planning.queen.toolbox.names()).toContain('delegate');

    const idle = queenWorld({ settings: { ai: { agentEnabled: false, agentTeamEnabled: true } } });
    expect(idle.queen.toolbox.names()).not.toContain('delegate');
    expect(idle.queen.port.takes(REQUEST)).toBe(false);

    // Nor are they there for settings that were written before they existed.
    const older = queenWorld({
      settings: { ai: { agentEnabled: true, agentTeamEnabled: undefined } },
    });
    expect(older.queen.toolbox.names()).not.toContain('delegate');
  });
});

describe('a bee in a task that is stopped, paused or changed', () => {
  it('stops with the task: the card says that the task and the bee were stopped, and nothing more is asked of anyone', async () => {
    const w = queenWorld({
      turns: [asks('delegate', { bee: 'scout', note: 'Find the weather in Paris.' }), 'hang'],
    });

    const started = w.manager.start(REQUEST);
    if (!started.ok) throw new Error('did not start');
    await until(() => w.requests.length === 2);
    expect(w.manager.control(started.view.id, 'cancel')).toBe(true);
    await w.manager.idle();

    const view = w.views.filter((candidate) => candidate.id === started.view.id).at(-1);
    expect(view?.state).toBe('cancelled');
    expect(view?.agents).toMatchObject([{ id: 'scout-1', state: 'stopped' }]);
    expect(view?.steps.every((step) => step.state !== 'running')).toBe(true);
    expect(w.requests).toHaveLength(2);
  });

  it('is told of a change of the request that the user makes while it works, and the Queen is too, afterwards', async () => {
    const w = queenWorld({
      turns: [
        asks('delegate', { bee: 'scout', note: 'Find the weather in Paris.' }),
        () => {
          const id = w.views[0]?.id ?? '';
          w.manager.amend(id, 'Make it Lyon, not Paris');
          return asks('get_weather', { place: 'Paris' });
        },
        says('Lyon is 15 degrees.'),
        says('Lyon is 15 degrees.'),
      ],
    });

    const view = await w.say(REQUEST);

    expect(view.state).toBe('succeeded');
    // The Scout Bee’s second request has the change in it (its first answer was for the request as it was); so has the Queen’s next one.
    expect(w.requests[2]?.messages.map((message) => textOf(message)).join('\n')).toContain(
      'The user changed the request: Make it Lyon, not Paris',
    );
    expect(w.requests[3]?.messages.map((message) => textOf(message)).join('\n')).toContain(
      'The user changed the request: Make it Lyon, not Paris',
    );
  });

  it('is not part of a draft of a workflow: a task that handed a part over cannot be saved as one, which would leave the part out, and one that did not can', async () => {
    const delegating = queenWorld({
      workflows: true,
      turns: [
        asks('delegate', { bee: 'scout', note: 'Find the weather.' }),
        says('Sunny.'),
        says('Sunny.'),
      ],
    });
    const handed = await delegating.say(REQUEST);
    expect(delegating.manager.recordOf(handed.id)).toBeNull();

    const alone = queenWorld({
      workflows: true,
      turns: [asks('calculate', { expression: '2+2' }), says('It is 4.')],
    });
    const done = await alone.say('What is 2+2?');
    expect(alone.manager.recordOf(done.id)).not.toBeNull();
  });

  it('is told what the user said before it began as part of the request, and not again as a change', async () => {
    const w = queenWorld({
      turns: [
        () => {
          w.manager.amend(w.views[0]?.id ?? '', 'Before the bee');
          return asks('delegate', { bee: 'scout', note: 'Find the weather in Paris.' });
        },
        // The change came while the Queen was answering: that answer is thrown away, and she is asked again with the change in front of her.
        asks('delegate', { bee: 'scout', note: 'Find the weather in Paris.' }),
        says('Sunny.'),
        says('Sunny.'),
      ],
    });

    await w.say(REQUEST);

    const bee = w.requests[2]?.messages.map((message) => textOf(message)) ?? [];
    expect(bee.join('\n')).toContain(`${REQUEST}\nThe user then said: Before the bee`);
    expect(bee.join('\n')).not.toContain('The user changed the request: Before the bee');
  });

  it('is said to wait for an approval while a bee waits for the user to answer one, and the time of it is not the task’s', async () => {
    const w = queenWorld({
      autoAnswer: null,
      turns: [
        asks('delegate', { bee: 'worker', note: 'Write a draft to mum.' }),
        asks('compose_email', { to: 'mum@example.com', subject: 'Hi', body: 'Hello mum' }),
        says('The draft is written.'),
        says('Done.'),
      ],
    });

    const started = w.manager.start(REQUEST);
    if (!started.ok) throw new Error('did not start');
    await until(() => w.approvals.asked.length === 1);
    expect(w.manager.status()).toMatchObject({ state: 'waiting-for-approval' });
    expect(w.approvals.asked[0]?.prompt.title).toMatch(/^Worker Bee: Write an e-mail to mum/);

    w.approvals.asked[0]?.answer('approved');
    await w.manager.idle();
    expect(w.views.at(-1)?.state).toBe('succeeded');
  });

  it('offers only the bees that have something to work with: the Memory Bee only where there is a memory', () => {
    const none = queenWorld();
    const roles = (world: ReturnType<typeof queenWorld>): string =>
      JSON.stringify(world.queen.toolbox.definitions().find((tool) => tool.name === 'delegate'));
    expect(roles(none)).toContain('"worker"');
    expect(roles(none)).toContain('"scout"');
    expect(roles(none)).not.toContain('"memory"');

    const remembering = queenWorld({ memory: () => undefined });
    expect(roles(remembering)).toContain('"memory"');
  });
});

async function until(condition: () => boolean): Promise<void> {
  for (let at = 0; at < 400; at += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('what the test waited for did not happen');
}

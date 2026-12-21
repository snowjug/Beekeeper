import { describe, expect, it } from 'vitest';
import { MAX_DELEGATIONS } from '@main/hive/agents/runtime';
import { agentWorld, asks, perBee, says, textOf } from './support/world';

// Bees that work at the same time (AG-11): two or three that only look things up and change nothing, handed over in one call. Limited by one desktop and one mouse: a bee that changes
// things on the PC works alone. The runtime, the gate and the commands are the real ones; the model is a script that answers each bee from a queue of its own.

const PARIS = 'Find the weather in Paris';
const ROME = 'Find the weather in Rome';
const TWO = [
  { bee: 'scout', note: PARIS },
  { bee: 'scout', note: ROME },
] as const;

/** Something that a test holds, to let a bee go on when it says so. */
function held() {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

/** Waits for what a test is waiting for to be true. */
async function until(condition: () => boolean): Promise<void> {
  for (let at = 0; at < 400; at += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('what the test waited for did not happen');
}

describe('bees that work at the same time', () => {
  it('are asked together: the second bee is asked, and answers, before the first has finished', async () => {
    const hold = held();
    const w = agentWorld({
      turns: perBee({
        'scout:Paris': [{ after: hold.gate, events: says('Paris is 18 degrees.') }],
        'scout:Rome': [says('Rome is 24 degrees.')],
      }),
    });

    const running = w.many(w.askMany(TWO), w.root.signal);
    await until(() => w.events.some((event) => event.type === 'agent-finished'));

    const started = w.events.filter((event) => event.type === 'agent-started');
    const finished = w.events.filter((event) => event.type === 'agent-finished');
    expect(started.map((event) => event.id)).toEqual(['scout-1', 'scout-2']);
    expect(finished.map((event) => event.id)).toEqual(['scout-2']);
    expect(w.requests).toHaveLength(2);

    hold.release();
    const outcome = await running;
    expect(outcome.status).toBe('done');
    expect(
      w.events.filter((event) => event.type === 'agent-finished').map((event) => event.id),
    ).toEqual(['scout-2', 'scout-1']);
  });

  it('give the Queen each answer under its own name, in the order that the parts were asked for and not the order that they finished in, as one step of hers', async () => {
    const hold = held();
    const w = agentWorld({
      turns: perBee({
        'scout:Paris': [{ after: hold.gate, events: says('Paris is 18 degrees.') }],
        'scout:Rome': [says('Rome is 24 degrees.')],
      }),
    });

    const running = w.many(w.askMany(TWO), w.root.signal);
    await until(() => w.events.some((event) => event.type === 'agent-finished'));
    hold.release();
    const outcome = await running;

    expect(outcome).toMatchObject({
      tool: 'delegate_many',
      status: 'done',
      summary: '2 bees finished',
      cards: [],
    });
    const told = outcome.observation;
    expect(told.indexOf('Its answer is called scout-1.')).toBeGreaterThan(-1);
    expect(told.indexOf('Its answer is called scout-1.')).toBeLessThan(
      told.indexOf('Its answer is called scout-2.'),
    );
    expect(told).toContain('Paris is 18 degrees.');
    expect(told).toContain('Rome is 24 degrees.');
    // Each answer is the data of its own block, scanned as any answer is.
    expect(told.match(/<untrusted-data-abcdef123456 source="tool" label="scout">/g)).toHaveLength(
      2,
    );
    expect(w.begun.map((info) => info.taskId)).toEqual(['root/scout-1', 'root/scout-2']);
    expect(w.flags.delegated).toBe(2);
  });

  it('are three at most, and each is a task of its own for Guardian under the limits of its role', async () => {
    const w = agentWorld({
      turns: perBee({
        'scout:Paris': [says('Paris is 18 degrees.')],
        'scout:Rome': [says('Rome is 24 degrees.')],
        'doctor:slow': [says('Nothing looks wrong.')],
      }),
    });

    const outcome = await w.many(
      w.askMany([...TWO, { bee: 'doctor', note: 'The PC feels slow' }]),
      w.root.signal,
    );

    expect(outcome.status).toBe('done');
    expect(w.begun.map((info) => [info.taskId, info.actor])).toEqual([
      ['root/scout-1', 'scout'],
      ['root/scout-2', 'scout'],
      ['root/doctor-1', 'doctor'],
    ]);
    expect(w.begun.every((info) => info.tree === w.root.tree)).toBe(true);
  });

  it('are asked for with the answers of earlier bees to pass on, each part with its own', async () => {
    const w = agentWorld({
      turns: perBee({
        'scout:Alpha lookup': [says('The first answer.')],
        'scout:Paris': [says('Paris is 18 degrees.')],
        'scout:Rome': [says('Rome is 24 degrees.')],
      }),
    });
    await w.delegate(w.ask('scout', 'Alpha lookup'), w.root.signal);

    const outcome = await w.many(
      w.askMany([
        { bee: 'scout', note: PARIS, inputs: ['scout-1'] },
        { bee: 'scout', note: ROME },
      ]),
      w.root.signal,
    );

    expect(outcome.status).toBe('done');
    const given = (needle: string) =>
      w.requests
        .map((request) => textOf(request.messages[2]))
        .filter((text) => text.includes(needle));
    expect(given(PARIS)[0]).toContain('The first answer.');
    expect(given(ROME)[0]).not.toContain('The first answer.');
  });
});

describe('what may not work beside another bee', () => {
  it('is a bee that changes things on this PC: the whole call is refused, in words of ours, and nothing begins', async () => {
    const w = agentWorld({ turns: perBee({ scout: [says('Never.')] }) });

    const outcome = await w.many(
      w.askMany([
        { bee: 'scout', note: PARIS },
        { bee: 'worker', note: 'Set an alarm for 7:30' },
      ]),
      w.root.signal,
    );

    expect(outcome.status).toBe('refused');
    expect(outcome.observation).toContain('The Worker Bee works alone');
    expect(outcome.observation).toContain('hand its part over by itself with delegate');
    expect(w.begun).toEqual([]);
    expect(w.requests).toEqual([]);
    expect(w.flags.delegated).toBe(0);
  });

  it.each([
    ['one part', [{ bee: 'scout', note: PARIS }]],
    ['no part', []],
    [
      'four parts',
      [
        { bee: 'scout', note: PARIS },
        { bee: 'scout', note: ROME },
        { bee: 'scout', note: 'Find the weather in Oslo' },
        { bee: 'scout', note: 'Find the weather in Lima' },
      ],
    ],
    ['a part that is not one', [{ bee: 'scout', note: PARIS }, 'Rome']],
    [
      'a part with a note that is too long',
      [
        { bee: 'scout', note: PARIS },
        { bee: 'scout', note: 'x'.repeat(700) },
      ],
    ],
  ])('is not what a call is made of: %s is refused, and nothing begins', async (_what, jobs) => {
    const w = agentWorld({ turns: perBee({ scout: [says('Never.')] }) });

    const outcome = await w.many(
      { id: 'many', name: 'delegate_many', arguments: JSON.stringify({ jobs }) },
      w.root.signal,
    );

    expect(outcome.status).toBe('refused');
    expect(w.begun).toEqual([]);
    expect(w.flags.delegated).toBe(0);
  });

  it('is refused whole when one of the parts is refused for what it is given: an answer that is not there, and nothing begins, not even the part that was fine', async () => {
    const w = agentWorld({ turns: perBee({ scout: [says('Never.')] }) });

    const outcome = await w.many(
      w.askMany([
        { bee: 'scout', note: PARIS },
        { bee: 'scout', note: ROME, inputs: ['scout-9'] },
      ]),
      w.root.signal,
    );

    expect(outcome.status).toBe('refused');
    expect(outcome.observation).toContain('There is no answer called scout-9');
    expect(w.begun).toEqual([]);
    expect(w.requests).toEqual([]);
  });

  it('is refused whole when the task has fewer parts left than the call asks for, and the number that were handed over stays', async () => {
    const w = agentWorld({
      turns: perBee({ scout: Array.from({ length: MAX_DELEGATIONS - 1 }, () => says('Done.')) }),
    });
    for (let n = 1; n < MAX_DELEGATIONS; n += 1) {
      await w.delegate(w.ask('scout', `Part ${n}`), w.root.signal);
    }
    const before = w.begun.length;

    const outcome = await w.many(w.askMany(TWO), w.root.signal);

    expect(outcome.status).toBe('refused');
    expect(outcome.observation).toContain(`${MAX_DELEGATIONS} parts`);
    expect(w.begun).toHaveLength(before);
  });

  it('is a bee that is not offered, or a switch that is off: refused as a part by itself would be', async () => {
    const off = agentWorld({ turns: perBee({ scout: [says('Never.')] }) });
    off.state.enabled = false;
    const refusedOff = await off.many(off.askMany(TWO), off.root.signal);
    expect(refusedOff.status).toBe('refused');
    expect(off.begun).toEqual([]);

    const gone = agentWorld({
      turns: perBee({ scout: [says('Never.')] }),
      unavailable: ['doctor'],
    });
    const refusedGone = await gone.many(
      gone.askMany([
        { bee: 'scout', note: PARIS },
        { bee: 'doctor', note: 'The PC is slow' },
      ]),
      gone.root.signal,
    );
    expect(refusedGone.status).toBe('refused');
    expect(refusedGone.observation).toContain('The Doctor Bee cannot be asked for now');
    expect(gone.begun).toEqual([]);
  });
});

describe('what bees that work together spend', () => {
  it('is the tool calls of the task shared between them, so that together they never take more than the Queen has left', async () => {
    const four = [
      asks('get_weather', { place: 'Paris' }, 'a'),
      asks('get_weather', { place: 'Paris' }, 'b'),
      asks('get_weather', { place: 'Paris' }, 'c'),
      asks('get_weather', { place: 'Paris' }, 'd'),
      says('Done.'),
    ];
    const w = agentWorld({
      budget: { maxSteps: 12, maxToolCalls: 6, maxMillis: 10 * 60_000 },
      turns: perBee({
        'scout:Paris': four,
        'scout:Rome': four.map((turn) => turn),
      }),
    });

    await w.many(w.askMany(TWO), w.root.signal);

    const calls = (id: string) =>
      w.events.filter((event) => event.type === 'step-started' && event.agent === id).length;
    // Six calls for two bees: three for each, so that neither is starved by the other and together they never take more than the Queen has left.
    expect(calls('scout-1')).toBe(3);
    expect(calls('scout-2')).toBe(3);
  });

  it('is counted from the same pool afterwards: what the bees spent is not there for the next bee', async () => {
    const w = agentWorld({
      budget: { maxSteps: 12, maxToolCalls: 4, maxMillis: 10 * 60_000 },
      turns: perBee({
        'scout:Paris': [asks('get_weather', { place: 'Paris' }), says('Paris is 18 degrees.')],
        'scout:Rome': [asks('get_weather', { place: 'Rome' }), says('Rome is 24 degrees.')],
        'scout:Oslo': [
          asks('get_weather', { place: 'Oslo' }, 'a'),
          asks('get_weather', { place: 'Oslo' }, 'b'),
          asks('get_weather', { place: 'Oslo' }, 'c'),
          says('Oslo is 3 degrees.'),
        ],
      }),
    });
    const calls = (id: string) =>
      w.events.filter((event) => event.type === 'step-started' && event.agent === id).length;
    await w.many(w.askMany(TWO), w.root.signal);
    expect(calls('scout-1') + calls('scout-2')).toBe(2);

    await w.delegate(w.ask('scout', 'Find the weather in Oslo'), w.root.signal);

    // Two of the four calls were spent: the next bee has two, and not the four that the Queen began with.
    expect(calls('scout-3')).toBeLessThanOrEqual(2);
  });
});

describe('bees that work together, and what goes wrong with one', () => {
  it('is told as it is: the one that could not finish and the one that did, each under its name, and the step is one that failed', async () => {
    const w = agentWorld({
      turns: perBee({
        'scout:Paris': [new Error('the model went away')],
        'scout:Rome': [says('Rome is 24 degrees.')],
      }),
    });

    const outcome = await w.many(w.askMany(TWO), w.root.signal);

    expect(outcome.status).toBe('failed');
    expect(outcome.summary).toBe('1 of 2 bees finished');
    expect(outcome.observation).toContain('The Scout Bee could not finish its part');
    expect(outcome.observation).toContain('Rome is 24 degrees.');
    expect(outcome.observation).toContain('Its answer is called scout-1.');
    expect(outcome.observation).toContain('Its answer is called scout-2.');
  });

  it('is stopped as a whole when the task is stopped: every bee is, nothing more is asked of any model, and the Queen is told that the user stopped the task', async () => {
    const hold = held();
    const w = agentWorld({
      turns: perBee({
        'scout:Paris': [{ after: hold.gate, events: says('Never.') }],
        'scout:Rome': [{ after: hold.gate, events: says('Never.') }],
      }),
    });

    const running = w.many(w.askMany(TWO), w.root.signal);
    await until(() => w.requests.length === 2);
    w.root.cancel('ui');
    hold.release();
    const outcome = await running;

    expect(outcome.status).toBe('stopped');
    expect(outcome.observation).toBe('The user stopped the task.');
    expect(
      w.events.filter((event) => event.type === 'agent-finished').map((event) => event.state),
    ).toEqual(['stopped', 'stopped']);
    expect(w.tasks.every((task) => task.signal.aborted)).toBe(true);
    expect(w.tasks).toHaveLength(2);
  });

  it('is one call at a time: while it works, another part cannot be handed over, and the other way about', async () => {
    const hold = held();
    const w = agentWorld({
      turns: perBee({
        'scout:Paris': [{ after: hold.gate, events: says('Paris is 18 degrees.') }],
        'scout:Rome': [says('Rome is 24 degrees.')],
      }),
    });

    const running = w.many(w.askMany(TWO), w.root.signal);
    await until(() => w.requests.length === 2);
    const alongside = await w.delegate(w.ask('scout', 'Find the weather in Oslo'), w.root.signal);
    const alsoMany = await w.many(w.askMany(TWO), w.root.signal);
    hold.release();
    await running;

    expect(alongside.status).toBe('refused');
    expect(alongside.observation).toContain('A bee is working on a part already');
    expect(alsoMany.status).toBe('refused');
  });
});

describe('the time that bees wait for the user', () => {
  it('is not the task’s while another bee still works: nothing is reported until every bee that works waits', async () => {
    const hold = held();
    const w = agentWorld({
      turns: perBee({
        'scout:Paris': [asks('get_weather', { place: 'Paris' }), says('Paris is 18 degrees.')],
        'scout:Rome': [{ after: hold.gate, events: says('Rome is 24 degrees.') }],
      }),
    });
    w.approvals.autoAnswer = null;
    w.root.taint('Text that was read gave orders');

    const running = w.many(w.askMany(TWO), w.root.signal);
    await until(() => w.approvals.asked.length === 1);
    // One bee waits for the user and the other is still at work: the task goes on, and nobody is told that it waits.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(w.flags.waiting).toEqual([]);

    hold.release();
    await until(() => w.flags.waiting.length > 0);
    expect(w.flags.waiting).toEqual([true]);

    w.approvals.asked[0]?.answer('approved');
    const outcome = await running;
    expect(outcome.status).toBe('done');
    expect(w.flags.waiting.at(-1)).toBe(false);
  });

  it('is the task’s only while every bee that works is waiting: reported once when they all wait, and once when one of them goes on', async () => {
    const w = agentWorld({
      turns: perBee({
        'scout:Paris': [asks('get_weather', { place: 'Paris' }), says('Paris is 18 degrees.')],
        'scout:Rome': [asks('get_weather', { place: 'Rome' }), says('Rome is 24 degrees.')],
      }),
    });
    w.approvals.autoAnswer = null;
    w.root.taint('Text that was read gave orders');

    const running = w.many(w.askMany(TWO), w.root.signal);
    // One bee has put its question, the other is in the line behind it: they are all waiting for the user, and that is said once.
    await until(() => w.flags.waiting.length > 0);
    expect(w.approvals.asked).toHaveLength(1);
    expect(w.flags.waiting).toEqual([true]);

    w.approvals.asked[0]?.answer('approved');
    await until(() => w.approvals.asked.length === 2);
    w.approvals.asked[1]?.answer('approved');
    const outcome = await running;

    expect(outcome.status).toBe('done');
    // Never twice the same, and it ends with the task not waiting.
    const said = w.flags.waiting;
    expect(said.at(-1)).toBe(false);
    for (let at = 1; at < said.length; at += 1) expect(said[at]).not.toBe(said[at - 1]);
  });
});

describe('a bee that has nothing to say, beside one that has', () => {
  it('is no bee at all: the Memory Bee that is given nothing answers at once, in words of ours, and the other bee works', async () => {
    const w = agentWorld({ turns: perBee({ 'scout:Paris': [says('Paris is 18 degrees.')] }) });

    const outcome = await w.many(
      w.askMany([
        { bee: 'scout', note: PARIS },
        { bee: 'memory', note: 'What does the user drink?' },
      ]),
      w.root.signal,
    );

    expect(outcome.status).toBe('done');
    expect(outcome.observation).toContain('Paris is 18 degrees.');
    expect(outcome.observation).toContain('had nothing to say');
    expect(w.begun.map((info) => info.taskId)).toEqual(['root/scout-1']);
    expect(w.requests).toHaveLength(1);
  });

  describe('with one tool call left', () => {
    const BLOCK =
      '<untrusted-data-0123456789 source="tool" label="memories">\n1. likes tea\n</untrusted-data-0123456789>';
    const jobOf = (bee: 'scout' | 'memory') =>
      bee === 'scout' ? { bee, note: PARIS } : { bee, note: 'What does the user drink?' };

    it.each([
      ['the Scout Bee first', ['scout', 'memory'] as const],
      ['the Memory Bee first', ['memory', 'scout'] as const],
    ])(
      'gives it to the bee that can use it, whatever the order of the parts: a bee with no tool does not share it (%s)',
      async (_order, order) => {
        for (const memory of [undefined, BLOCK]) {
          const w = agentWorld({
            budget: { maxSteps: 12, maxToolCalls: 1, maxMillis: 10 * 60_000 },
            ...(memory === undefined ? {} : { memory }),
            turns: perBee({
              scout: [asks('get_weather', { place: 'Paris' }, 'a'), says('Paris is 18 degrees.')],
              memory: [says('The user likes tea.')],
            }),
          });

          const outcome = await w.many(w.askMany(order.map(jobOf)), w.root.signal);

          expect(outcome.status, `${String(memory)}`).toBe('done');
          expect(outcome.observation).toContain('Paris is 18 degrees.');
        }
      },
    );

    it('still shares the call between bees that can use it: two scouts and one call refuse the call, and nothing begins', async () => {
      const w = agentWorld({
        budget: { maxSteps: 12, maxToolCalls: 1, maxMillis: 10 * 60_000 },
        turns: perBee({ scout: [says('Ok.')] }),
      });

      const outcome = await w.many(w.askMany(TWO), w.root.signal);

      expect(outcome).toMatchObject({ status: 'refused' });
      expect(outcome.observation).toContain('tool calls of this task are spent');
      expect(w.requests).toHaveLength(0);
    });
  });
});

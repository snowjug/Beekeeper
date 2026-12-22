/**
 * The doctor's check of the network as the Queen has it: a complaint about the internet or the Wi-Fi is taken as a task, the model asks for the check, Guardian asks the
 * user once to let the PC be looked at, and what is found (with the ids that it stands on and what the user can do) is told to the model. The check changes nothing,
 * so there is nothing to approve, and it leaves a fix that a check of the PC offered as it was. The check of the internet itself, which asks a Microsoft address, is a tool
 * of its own that is there only while the user has the internet checks switched on, and is a look on the internet for Guardian.
 */
import { describe, expect, it } from 'vitest';
import { createDoctorTools } from '@main/hive/doctor/tools';
import { call, done, text } from '../tools/support/queenHarness';
import { adapter, networkOf, probesOf, setup, START, type Setup } from './support';
import { ALLOW_LOOK, queenFor, run, steps, toldAfter, toolNames } from './queenSupport';

const NO_INTERNET = networkOf({ connectivity: 'local' });

function withNetwork(s: Setup, network = NO_INTERNET): Setup {
  s.world.override = { network: { status: 'ok', data: network } };
  return s;
}

describe('a complaint about the internet', () => {
  it('is taken as a task while the doctor is on, and not while it is off, or for things that are only near the words', () => {
    const on = queenFor(setup(), []);
    for (const request of [
      'my internet is slow',
      "my wifi isn't working",
      'no internet',
      "i can't connect to the internet",
      'is my internet working',
    ]) {
      expect(on.queen.port.takes(request), request).toBe(true);
    }
    expect(on.queen.port.takes('internet explorer is slow')).toBe(false);
    expect(on.queen.port.takes('do a speed test')).toBe(false);

    const off = queenFor(setup(), [], { settings: { doctor: { enabled: false } } });
    expect(off.queen.port.takes('my internet is slow')).toBe(false);
  });

  it('is checked on request: asked once, read once, told with the evidence and what to do, and nothing to approve', async () => {
    const s = withNetwork(setup());
    const built = queenFor(s, [
      [call('check_network', {}, 'a'), done],
      [
        text(
          'Windows says that you are on the network but not on the internet: restart the router.',
        ),
        done,
      ],
    ]);
    await run(built, 'my internet is not working');
    expect(toolNames(built, 0)).toContain('check_network');

    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([ALLOW_LOOK]);
    expect(s.world.reads).toEqual(['network']);

    const told = toldAfter(built, 1);
    expect(told).toContain('Network check: 1 problem.');
    expect(told).toContain('Connected to the network, but not to the internet');
    expect(told).toContain('Restarting the router and waiting a minute is the first thing to try.');
    expect(told).toContain('Evidence: net.adapters, net.verdict.');
    expect(told).toContain(
      '- net.verdict: What Windows says of the connection: it reaches the local network but not the internet',
    );
    expect(told).not.toContain('Fixes that may be applied');

    expect(steps(built).map((step) => [step.state, step.summary])).toEqual([
      [
        'done',
        "Check this PC's network connection: 1 problem: connected to the network, but not to the internet",
      ],
    ]);
    expect(built.queen.manager.list()[0]).toMatchObject({
      instruction: 'my internet is not working',
      state: 'succeeded',
    });
    const decisions = built.audit.recent().filter((entry) => entry.type === 'decision');
    expect(decisions.map((entry) => entry.kind)).toEqual(['system.inspect']);
  });

  it('is told as fine when it is, with what was looked at', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_network', {}, 'a'), done],
      [text('The network looks fine from here.'), done],
    ]);
    await run(built, 'is my internet working');
    const told = toldAfter(built, 1);
    expect(told).toContain('Network check: nothing looks wrong.');
    expect(told).toContain('Network adapters: Wi-Fi connected, 866 Mbps.');
    expect(steps(built)[0]?.summary).toBe(
      "Check this PC's network connection: nothing looks wrong",
    );
  });

  it('says what it could not read, and does not call the network fine', async () => {
    const s = setup();
    s.world.override = { network: { status: 'gap', gap: { part: 'network', code: 'timeout' } } };
    const built = queenFor(s, [
      [call('check_network', {}, 'a'), done],
      [text('I could not read the network.'), done],
    ]);
    await run(built, 'no internet');
    expect(toldAfter(built, 1)).toContain('Network check: I could not read everything.');
    expect(toldAfter(built, 1)).toContain('Could not read: the network (it took too long).');
    expect(toldAfter(built, 1)).not.toContain('nothing looks wrong');
  });

  it('is told nothing of the PC that names it: no adapter, no network, no address', async () => {
    const s = withNetwork(
      setup(),
      networkOf({
        adapters: [adapter({ speedMbps: 24 }), adapter({ kind: 'ethernet', up: false })],
        connectivity: 'local',
        proxy: 'script',
      }),
    );
    const built = queenFor(s, [
      [call('check_network', {}, 'a'), done],
      [text('Done.'), done],
    ]);
    await run(built, 'my wifi is slow');
    const told = toldAfter(built, 1);
    expect(told).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    expect(told).toContain('The Wi-Fi link runs at only 24 Mbps');
    expect(told).toContain('A proxy is set by a script in Windows');
    // The record holds the words of the user's request and fixed words about the step, and nothing that was found.
    const recorded = built.audit.recent().filter((entry) => entry.type !== 'task');
    expect(recorded.length).toBeGreaterThan(0);
    expect(JSON.stringify(recorded)).not.toMatch(/wi-?fi|proxy|router|Mbps|adapter/i);
  });
});

describe('what a model may not do with the check of the network', () => {
  it('cannot give it anything to look at: it takes no arguments', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_network', { host: 'example.com' }, 'a'), done],
      [call('check_network', { adapter: 'Wi-Fi' }, 'b'), done],
      [text('I could not.'), done],
    ]);
    await run(built, 'no internet');
    expect(toldAfter(built, 1)).toMatch(/bad arguments|not accepted/);
    expect(toldAfter(built, 2)).toMatch(/bad arguments|not accepted/);
    expect(s.world.reads).toEqual([]);
    expect(built.approvals.asked).toEqual([]);
  });

  it('is not there while the doctor is switched off, and is gone on the very next call when it is turned off', async () => {
    const off = queenFor(setup(), [[text('Done.'), done]], {
      settings: { doctor: { enabled: false } },
    });
    await run(off, 'tidy up');
    expect(toolNames(off, 0)).not.toContain('check_network');

    const s = setup();
    const built = queenFor(s, [
      [call('check_network', {}, 'a'), done],
      [call('check_network', {}, 'b'), done],
      [text('I could not do that.'), done],
    ]);
    built.approvals.onAsk = (asked) => {
      asked.answer('approved');
      s.state.enabled = false;
      built.settings.doctor.enabled = false;
      s.service.disable();
    };
    await run(built, 'no internet');
    expect(toolNames(built, 1)).not.toContain('check_network');
    expect(toldAfter(built, 2)).toContain('There is no tool called "check_network"');
    expect(s.world.reads).toEqual([]);
  });

  it('does not look at the network when the user does not allow it, or Guardian says never, and nothing is read', async () => {
    const asked = setup();
    const declined = queenFor(asked, [
      [call('check_network', {}, 'a'), done],
      [text('I could not look.'), done],
    ]);
    declined.approvals.autoAnswer = 'declined';
    await run(declined, 'no internet');
    expect(toldAfter(declined, 1)).toContain('The user said no');
    expect(asked.world.reads).toEqual([]);

    const never = setup();
    const refused = queenFor(
      never,
      [
        [call('check_network', {}, 'a'), done],
        [text('I could not look.'), done],
      ],
      { settings: { guardian: { diagnosticsAccess: 'deny' } } },
    );
    await run(refused, 'no internet');
    expect(toldAfter(refused, 1)).toMatch(/Not allowed/);
    expect(refused.approvals.asked).toEqual([]);
    expect(never.world.reads).toEqual([]);
  });
});

describe('the check of the internet', () => {
  /** A PC whose router answers, whose name lookup fails: the internet is the trouble. */
  const lookupFails = (s: Setup): Setup => {
    s.state.internetChecks = true;
    s.world.override = {
      network: {
        status: 'ok',
        data: networkOf({
          probes: probesOf({ lookup: { result: 'failed', ms: null }, fetch: null }),
        }),
      },
    };
    return s;
  };
  const on = { settings: { doctor: { internetChecks: true } } } as const;

  it('is not among the tools while the user has the internet checks off, and is there once they are on', async () => {
    const off = queenFor(setup(), [[text('Done.'), done]]);
    await run(off, 'tidy up');
    expect(toolNames(off, 0)).toContain('check_network');
    expect(toolNames(off, 0)).not.toContain('test_internet');

    const s = setup();
    s.state.internetChecks = true;
    const enabled = queenFor(s, [[text('Done.'), done]], on);
    await run(enabled, 'no internet');
    expect(toolNames(enabled, 0)).toContain('test_internet');
  });

  // c-sec 170311 F1: the switch is for when the user says that the internet does not work, so no other request has the tool, however the diagnostics were allowed.
  it('is not among the tools of a request that is not about the connection, and nothing is asked of the internet, though the switch is on', async () => {
    for (const request of [
      'why is the fan loud',
      'tidy up',
      'my pc is slow',
      'i got a blue screen',
      'my bluetooth connection is dead',
    ]) {
      const s = setup();
      s.state.internetChecks = true;
      const built = queenFor(
        s,
        [
          [call('check_network', {}, 'a'), done],
          [call('test_internet', {}, 'b'), done],
          [text('Done.'), done],
        ],
        on,
      );
      await run(built, request);
      expect(toolNames(built, 0), request).toContain('check_network');
      expect(toolNames(built, 0), request).not.toContain('test_internet');
      expect(toldAfter(built, 2), request).toContain('There is no tool called "test_internet"');
      expect(s.world.networkCalls, request).toEqual([{ probes: false }]);
    }
  });

  // c-cor 041003 F2: a detailed complaint is longer than the router takes, and still asks for the check.
  it('is among the tools of a detailed request that asks to check the connection', async () => {
    const s = setup();
    s.state.internetChecks = true;
    const built = queenFor(s, [[text('Done.'), done]], on);
    await run(
      built,
      'check my internet connection because it has been dropping repeatedly since this morning and I have already restarted the router twice without seeing any improvement at all',
    );
    expect(toolNames(built, 0)).toContain('test_internet');
  });

  it('is there once the user says, while the request runs, that the internet does not work', async () => {
    const s = setup();
    s.state.internetChecks = true;
    const built = queenFor(
      s,
      [
        [call('check_network', {}, 'a'), done],
        [call('test_internet', {}, 'b'), done],
        [text('Done.'), done],
      ],
      on,
    );
    built.approvals.onAsk = (asked) => {
      built.queen.manager.amend(
        built.queen.manager.list()[0]?.id ?? '',
        'my internet is not working',
      );
      asked.answer('approved');
    };
    await run(built, 'why is the fan loud');
    expect(toolNames(built, 0)).not.toContain('test_internet');
    expect(toolNames(built, 1)).toContain('test_internet');
    expect(s.world.networkCalls).toEqual([{ probes: false }, { probes: true }]);
  });

  it('is not among the tools when the doctor is off, whatever the switch of the internet checks says', async () => {
    const built = queenFor(setup(), [[text('Done.'), done]], {
      settings: { doctor: { enabled: false, internetChecks: true } },
    });
    await run(built, 'tidy up');
    expect(toolNames(built, 0)).not.toContain('test_internet');
    expect(toolNames(built, 0)).not.toContain('check_network');
  });

  it('runs after the check of the network: what is found there is the same as what Windows says, and then the internet is asked, and the user is asked nothing more', async () => {
    const s = lookupFails(setup());
    const built = queenFor(
      s,
      [
        [call('check_network', {}, 'a'), done],
        [call('test_internet', {}, 'b'), done],
        [text('Names cannot be looked up: restart the router.'), done],
      ],
      on,
    );
    await run(built, 'my internet is not working');

    // The check of the network reads what Windows knows and asks nobody on the internet; the other is told of what the internet checks found.
    expect(s.world.networkCalls).toEqual([{ probes: false }, { probes: true }]);
    expect(s.world.reads).toEqual(['network', 'internet']);
    const first = toldAfter(built, 1);
    expect(first).toContain('Network check: nothing looks wrong.');
    expect(first).toContain(
      'Not tested by this check: the internet itself. The tool test_internet tests it, when what the user says is about the connection.',
    );
    expect(first).not.toContain('net.lookup');
    const second = toldAfter(built, 2);
    expect(second).toContain('Internet check: 1 problem.');
    expect(second).toContain('Names cannot be looked up');
    expect(second).toContain('Evidence: net.lookup, net.router.');
    expect(second).toContain('- net.lookup: Looking up a Microsoft test name: not found');

    // Guardian asked once, for the permission to look at this PC: what the test of the internet tells includes what the check of the network does, so it is held to the same permission
    // (c-adv F1), and nothing of the task goes to the internet (the words that it asks are fixed), so no second question is asked.
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([ALLOW_LOOK]);
    const decisions = built.audit.recent().filter((entry) => entry.type === 'decision');
    expect(decisions.map((entry) => entry.kind).reverse()).toEqual([
      'system.inspect',
      'system.inspect',
    ]);
    expect(steps(built).map((step) => [step.state, step.summary])).toEqual([
      ['done', "Check this PC's network connection: nothing looks wrong"],
      ['done', 'Test whether this PC reaches the internet: 1 problem: names cannot be looked up'],
    ]);
  });

  it('is a look at this PC for Guardian, like the check of the network, with fixed words for the record and the address that is asked in the question', () => {
    const s = lookupFails(setup());
    const family = createDoctorTools({
      service: s.service,
      enabled: () => true,
      internetChecks: () => s.state.internetChecks,
    });
    const tool = family.tools.find((candidate) => candidate.name === 'test_internet');
    if (tool === undefined) throw new Error('no tool test_internet');
    const planned = tool.plan(tool.args.parse({}), { now: new Date(START), taskId: 'task-1' });
    expect(planned).toMatchObject({
      ok: true,
      command: 'doctor-internet',
      slots: {},
      gate: {
        kind: 'system.inspect',
        summary: 'Test whether this PC reaches the internet',
        audit: 'Test the internet connection of this PC',
      },
    });
    expect(JSON.stringify(planned)).toContain('www.msftconnecttest.com');
    // The detail says what is asked, and that nothing of the user is sent.
    expect(JSON.stringify(planned)).toMatch(/Nothing of yours is sent/);
  });

  // c-adv F1 (P0): the test of the internet told the model what the check of the network tells (the adapters, what Windows says of the connection, the proxy) under a gate that had no
  // permission to look at the PC, so that "Never" did not hold for it and "Ask" was never asked.
  it('reads nothing of the PC when the user said never to let it be looked at, and is refused without asking anybody', async () => {
    const s = lookupFails(setup());
    const built = queenFor(
      s,
      [
        [call('test_internet', {}, 'a'), done],
        [text('I could not test it.'), done],
      ],
      { settings: { doctor: { internetChecks: true }, guardian: { diagnosticsAccess: 'deny' } } },
    );
    await run(built, 'is my internet working');
    expect(toldAfter(built, 1)).toMatch(/Not allowed/);
    expect(s.world.reads).toEqual([]);
    expect(s.world.networkCalls).toEqual([]);
    expect(built.approvals.asked).toEqual([]);
  });

  it('asks to let the PC be looked at before the internet is tested, and reads nothing when the user says no', async () => {
    const s = lookupFails(setup());
    const built = queenFor(
      s,
      [
        [call('test_internet', {}, 'a'), done],
        [text('I could not test it.'), done],
      ],
      on,
    );
    built.approvals.autoAnswer = 'declined';
    await run(built, 'is my internet working');
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([ALLOW_LOOK]);
    expect(toldAfter(built, 1)).toContain('The user said no');
    expect(s.world.reads).toEqual([]);
    expect(s.world.networkCalls).toEqual([]);
  });

  it('tests the internet when the user allowed the PC to be looked at without asking, and asks nobody', async () => {
    const s = lookupFails(setup());
    const built = queenFor(
      s,
      [
        [call('test_internet', {}, 'a'), done],
        [text('Names cannot be looked up.'), done],
      ],
      { settings: { doctor: { internetChecks: true }, guardian: { diagnosticsAccess: 'allow' } } },
    );
    await run(built, 'is my internet working');
    expect(built.approvals.asked).toEqual([]);
    expect(s.world.reads).toEqual(['internet']);
    expect(toldAfter(built, 1)).toContain('Internet check: 1 problem.');
  });

  it('is not planned when the switch is off, or outside a task, and says so, and nothing is asked', () => {
    const s = setup();
    const family = createDoctorTools({
      service: s.service,
      enabled: () => s.state.enabled,
      internetChecks: () => s.state.internetChecks,
    });
    const tool = family.tools.find((candidate) => candidate.name === 'test_internet');
    if (tool === undefined) throw new Error('no tool test_internet');
    const ctx = { now: new Date(START), taskId: 'task-1' };
    expect(tool.plan({}, ctx)).toMatchObject({
      ok: false,
      message: expect.stringContaining('internet checks are switched off') as string,
    });
    s.state.internetChecks = true;
    expect(tool.plan({}, { now: ctx.now })).toMatchObject({
      ok: false,
      message: 'The PC doctor can only be used inside a task.',
    });
    s.state.enabled = false;
    expect(tool.plan({}, ctx)).toMatchObject({
      ok: false,
      message: expect.stringContaining('switched off') as string,
    });
    expect(s.world.reads).toEqual([]);
  });

  it('is gone on the very next call when the user switches the internet checks off, and nothing is asked of the internet', async () => {
    const s = lookupFails(setup());
    const built = queenFor(
      s,
      [
        [call('check_network', {}, 'a'), done],
        [call('test_internet', {}, 'b'), done],
        [text('I could not test the internet.'), done],
      ],
      on,
    );
    built.approvals.onAsk = (asked) => {
      asked.answer('approved');
      // The switch is turned off while the user is being asked about the first check.
      s.state.internetChecks = false;
      built.settings.doctor.internetChecks = false;
      s.service.stopInternet();
    };
    await run(built, 'no internet');
    expect(toolNames(built, 1)).not.toContain('test_internet');
    expect(toldAfter(built, 2)).toContain('There is no tool called "test_internet"');
    expect(s.world.reads).toEqual(['network']);
  });

  it('takes no arguments: it cannot be given an address to ask', async () => {
    const s = lookupFails(setup());
    const built = queenFor(
      s,
      [
        [call('test_internet', { host: 'example.com' }, 'a'), done],
        [call('test_internet', { url: 'http://192.168.1.1/' }, 'b'), done],
        [text('I could not.'), done],
      ],
      on,
    );
    await run(built, 'no internet');
    expect(toldAfter(built, 1)).toMatch(/bad arguments|not accepted/);
    expect(toldAfter(built, 2)).toMatch(/bad arguments|not accepted/);
    expect(s.world.reads).toEqual([]);
  });

  it('is told as a check that was not made when it was stopped or the switch went off while it read: nothing that it found is told', async () => {
    const s = lookupFails(setup());
    const built = queenFor(
      s,
      [
        [call('test_internet', {}, 'a'), done],
        [text('It was stopped.'), done],
      ],
      on,
    );
    s.world.collectors.network = () => {
      // The user switches the internet checks off while the helper is asking.
      s.state.internetChecks = false;
      built.settings.doctor.internetChecks = false;
      return Promise.resolve({
        status: 'ok',
        data: networkOf({
          probes: probesOf({ lookup: { result: 'failed', ms: null }, fetch: null }),
        }),
      });
    };
    await run(built, 'no internet');
    expect(toldAfter(built, 1)).toContain('The internet checks are switched off');
    expect(toldAfter(built, 1)).not.toContain('net.lookup');
    expect(steps(built)[0]).toMatchObject({ state: 'failed' });
  });
});

describe('the network and the PC in one task', () => {
  it('lets a fix that the check of the PC offered be taken up after a check of the network, and asks the user to let the PC be looked at once', async () => {
    const s = withNetwork(setup());
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('check_network', {}, 'b'), done],
      [call('apply_fix', { fix: 'f1' }, 'c'), done],
      [
        text('Done: closed the program, and nothing is wrong with the network but the internet.'),
        done,
      ],
    ]);
    await run(built, 'my computer is slow and the internet too');
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([
      ALLOW_LOOK,
      'Close chrome',
    ]);
    expect(toolNames(built, 2)).toContain('apply_fix');
    expect(toldAfter(built, 3)).toContain('Memory in use went from 93% to 32%.');
    expect(s.world.reads).toEqual(['health', 'programs', 'activity', 'network', 'health']);
    expect(s.world.closes).toHaveLength(1);
  });
});

/**
 * The doctor's check of the network as the Queen has it: a complaint about the internet or the Wi-Fi is taken as a task, the model asks for the check, Guardian asks the
 * user once to let the PC be looked at, and what is found (with the ids that it stands on and what the user can do) is told to the model. The check changes nothing,
 * so there is nothing to approve, and it leaves a fix that a check of the PC offered as it was.
 */
import { describe, expect, it } from 'vitest';
import { call, done, text } from '../tools/support/queenHarness';
import { adapter, networkOf, setup, type Setup } from './support';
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
    expect(s.world.reads).toEqual(['health', 'programs', 'network', 'health']);
    expect(s.world.closes).toHaveLength(1);
  });
});

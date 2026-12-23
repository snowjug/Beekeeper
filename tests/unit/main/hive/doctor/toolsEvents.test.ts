/**
 * The doctor's check of the system log as the Queen has it: a PC that restarted by itself, a blue screen or the event log asked about is taken as a task, the model asks for the
 * check, Guardian asks the user once to let the PC be looked at, and what is found (with the ids that it stands on and what the user can do about it) is told to the model, with
 * what was not read. The check changes nothing, so there is nothing to approve, and it leaves a fix that a check of the PC offered as it was.
 */
import { describe, expect, it } from 'vitest';
import { kitOfTool, QUEEN_ONLY_TOOLS } from '@shared/hive/agents/kits';
import { call, done, text } from '../tools/support/queenHarness';
import { eventGroup, eventsOf, gap, setup, type Setup } from './support';
import { ALLOW_LOOK, queenFor, run, steps, toldAfter, toolNames } from './queenSupport';

const POWER = 'Microsoft-Windows-Kernel-Power';
const BUGCHECK = 'Microsoft-Windows-WER-SystemErrorReporting';

function withLog(s: Setup, groups = [eventGroup(POWER, 41, 'critical', 3)]): Setup {
  s.world.override = { events: { status: 'ok', data: eventsOf(groups) } };
  return s;
}

describe('a complaint about a restart that nobody asked for', () => {
  it('is taken as a task while the doctor is on, and not while it is off, or for what only has a word of it', () => {
    const on = queenFor(setup(), []);
    for (const request of [
      'why did my pc restart by itself',
      'my computer keeps crashing',
      'i got a blue screen',
      'check the event log',
      'what errors does my pc have',
      // c-adv F2 (P1): what the PC does is a complaint whatever it was doing at the time.
      'my pc crashes when I play a game',
      'my computer blue screens during a video call',
      'my pc restarts while playing music',
    ]) {
      expect(on.queen.port.takes(request), request).toBe(true);
    }
    expect(on.queen.port.takes('my phone restarted by itself')).toBe(false);
    expect(on.queen.port.takes('my tv keeps restarting')).toBe(false);

    const off = queenFor(setup(), [], { settings: { doctor: { enabled: false } } });
    expect(off.queen.port.takes('why did my pc restart by itself')).toBe(false);
  });

  it('is checked on request: asked once, read once, told with the evidence, what to do and what was not read, and nothing to approve', async () => {
    const s = withLog(setup());
    const built = queenFor(s, [
      [call('check_events', {}, 'a'), done],
      [text('Windows recorded three unexpected shutdowns this week.'), done],
    ]);
    await run(built, 'why did my pc restart by itself');
    expect(toolNames(built, 0)).toContain('check_events');

    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([ALLOW_LOOK]);
    expect(s.world.reads).toEqual(['events']);

    const told = toldAfter(built, 1);
    expect(told).toContain('System log check: 1 problem.');
    expect(told).toContain('The PC shut down without warning several times');
    expect(told).toContain('Evidence: ev.shutdown.');
    expect(told).toContain(
      '- ev.shutdown: Unexpected shutdowns: 3 in the last 7 days, the last 5 hours ago (Kernel-Power 41: 3)',
    );
    expect(told).toContain('Not read by this check: the Application log');
    expect(told).toContain('evidence of what happened in the past, not proof');
    expect(told).not.toContain('Fixes that may be applied');

    expect(steps(built).map((step) => [step.state, step.summary])).toEqual([
      [
        'done',
        'Check the system log of this PC: 1 problem: the PC shut down without warning several times',
      ],
    ]);
    expect(built.queen.manager.list()[0]).toMatchObject({
      instruction: 'why did my pc restart by itself',
      state: 'succeeded',
    });
    const decisions = built.audit.recent().filter((entry) => entry.type === 'decision');
    expect(decisions.map((entry) => entry.kind)).toEqual(['system.inspect']);
  });

  it('says what a blue screen was, in the words of the doctor and not of the log', async () => {
    const s = withLog(setup(), [eventGroup(BUGCHECK, 1001, 'error', 1, { code: '0x00000133' })]);
    const built = queenFor(s, [
      [call('check_events', {}, 'a'), done],
      [text('It was a DPC watchdog violation.'), done],
    ]);
    await run(built, 'i got a blue screen');
    const told = toldAfter(built, 1);
    expect(told).toContain('System log check: 1 problem.');
    expect(told).toContain('DPC_WATCHDOG_VIOLATION');
    expect(told).toContain('A driver took too long');
  });

  it('is told as quiet only in the words of what it looked for, in the past, and never as a PC that is fine', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_events', {}, 'a'), done],
      [text('Nothing that I recognise.'), done],
    ]);
    await run(built, 'my computer keeps crashing');
    const told = toldAfter(built, 1);
    expect(told).toContain(
      'System log check: nothing that I recognise in the system log of the last 7 days.',
    );
    expect(told).toContain('Blue screens: none in the last 7 days.');
    expect(told).not.toContain('nothing looks wrong');
    expect(told).toContain('Not read by this check');
    expect(steps(built)[0]?.summary).toBe(
      'Check the system log of this PC: nothing that I recognise in the system log of the last 7 days',
    );
  });

  it('says what it could not read, and does not call the log quiet', async () => {
    const s = setup();
    s.world.override = { events: gap('system-log', 'denied') };
    const built = queenFor(s, [
      [call('check_events', {}, 'a'), done],
      [text('I could not read the log.'), done],
    ]);
    await run(built, 'check the event log');
    const told = toldAfter(built, 1);
    expect(told).toContain('System log check: I could not read everything.');
    expect(told).toContain('Could not read: the system log (Windows did not allow it).');
    expect(told).not.toContain('nothing that I recognise');
  });

  it('is told nothing that a record of the log wrote, nor a path, a name or a message, and the record keeps nothing that was found', async () => {
    const s = withLog(setup(), [
      eventGroup('disk', 7, 'error', 2),
      eventGroup(BUGCHECK, 1001, 'error', 1, { code: '0x0000000a' }),
    ]);
    const built = queenFor(s, [
      [call('check_events', {}, 'a'), done],
      [text('Done.'), done],
    ]);
    await run(built, 'what errors does my pc have');
    const told = toldAfter(built, 1);
    expect(told).not.toMatch(/\\Device|Harddisk|C:\\|MEMORY\.DMP/);
    const recorded = built.audit.recent().filter((entry) => entry.type !== 'task');
    expect(recorded.length).toBeGreaterThan(0);
    expect(JSON.stringify(recorded)).not.toMatch(/blue screen|stop code|bad block|disk|shutdown/i);
  });
});

describe('what a model may not do with the check of the system log', () => {
  it('cannot give it anything to look at: it takes no arguments', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_events', { log: 'Security' }, 'a'), done],
      [call('check_events', { days: 365 }, 'b'), done],
      [text('I could not.'), done],
    ]);
    await run(built, 'check the event log');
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
    expect(toolNames(off, 0)).not.toContain('check_events');

    const s = setup();
    const built = queenFor(s, [
      [call('check_events', {}, 'a'), done],
      [call('check_events', {}, 'b'), done],
      [text('I could not do that.'), done],
    ]);
    built.approvals.onAsk = (asked) => {
      asked.answer('approved');
      s.state.enabled = false;
      built.settings.doctor.enabled = false;
      s.service.disable();
    };
    await run(built, 'check the event log');
    expect(toolNames(built, 1)).not.toContain('check_events');
    expect(toldAfter(built, 2)).toContain('There is no tool called "check_events"');
    expect(s.world.reads).toEqual([]);
  });

  it('does not look at the log when the user does not allow it, or Guardian says never, and nothing is read', async () => {
    const asked = setup();
    const declined = queenFor(asked, [
      [call('check_events', {}, 'a'), done],
      [text('I could not look.'), done],
    ]);
    declined.approvals.autoAnswer = 'declined';
    await run(declined, 'check the event log');
    expect(toldAfter(declined, 1)).toContain('The user said no');
    expect(asked.world.reads).toEqual([]);

    const never = setup();
    const refused = queenFor(
      never,
      [
        [call('check_events', {}, 'a'), done],
        [text('I could not look.'), done],
      ],
      { settings: { guardian: { diagnosticsAccess: 'deny' } } },
    );
    await run(refused, 'check the event log');
    expect(toldAfter(refused, 1)).toMatch(/Not allowed/);
    expect(refused.approvals.asked).toEqual([]);
    expect(never.world.reads).toEqual([]);
  });

  it('asks nobody again when the permission to look at this PC was given already in the task, and is held to the same permission as the other looks', async () => {
    const s = withLog(setup());
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('check_events', {}, 'b'), done],
      [text('Done.'), done],
    ]);
    await run(built, 'my pc keeps restarting');
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([ALLOW_LOOK]);
    expect(s.world.reads).toEqual(['health', 'programs', 'activity', 'events']);
    const decisions = built.audit.recent().filter((entry) => entry.type === 'decision');
    expect(decisions.map((entry) => entry.kind)).toEqual(['system.inspect', 'system.inspect']);
  });

  it('is the Queen`s alone: a bee is not given it, and the list of what a bee may use does not hold it', () => {
    expect(QUEEN_ONLY_TOOLS).toContain('check_events');
    expect(kitOfTool('check_events')).toBeNull();
  });
});

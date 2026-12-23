/**
 * The doctor's check of the services of Windows as the Queen has it: a printer that does not print, Windows Update that is stuck or a question of which services failed is taken as a task, the model
 * asks for the check with the part of Windows that it is about, Guardian asks the user once to let the PC be looked at, and what is found (with the ids that it stands on, and what the user can do
 * about it) is told to the model, with what was not read. The check changes nothing, so there is nothing to approve, and it leaves a fix that a check of the PC offered as it was.
 */
import { describe, expect, it } from 'vitest';
import { kitOfTool, QUEEN_ONLY_TOOLS } from '@shared/hive/agents/kits';
import { describeNotReadServices } from '@shared/hive/doctor/describe';
import { SERVICES, SERVICE_FAILURES, SERVICE_TOPICS } from '@shared/hive/doctor/services';
import { createDoctorTools } from '@main/hive/doctor/tools';
import { call, done, text } from '../tools/support/queenHarness';
import { runContext } from '../../commands/helpers';
import { gap, servicesReading, setup, START, type Setup } from './support';
import { ALLOW_LOOK, queenFor, run, steps, toldAfter, toolNames } from './queenSupport';

function withServices(s: Setup, patches: Parameters<typeof servicesReading>[0]): Setup {
  s.world.override = { services: { status: 'ok', data: servicesReading(patches) } };
  return s;
}

const SPOOLER_OFF = { Spooler: { start: 'disabled', state: 'stopped' } } as const;

describe('a complaint about something that runs in the background', () => {
  it('is taken as a task while the doctor is on, and not while it is off, or for another device', () => {
    const on = queenFor(setup(), []);
    for (const request of [
      'which services failed',
      "why won't my printer print",
      'windows update is stuck',
      'why is there no sound',
      'bluetooth is not working',
    ]) {
      expect(on.queen.port.takes(request), request).toBe(true);
    }
    expect(on.queen.port.takes('my phone bluetooth is not working')).toBe(false);
    expect(on.queen.port.takes('what is the print spooler')).toBe(false);

    const off = queenFor(setup(), [], { settings: { doctor: { enabled: false } } });
    expect(off.queen.port.takes('windows update is stuck')).toBe(false);
  });

  it('is checked on request for the part of Windows that it is about: asked once, read once, told with the evidence, what to do and what was not read, and nothing to approve', async () => {
    const s = withServices(setup(), SPOOLER_OFF);
    const built = queenFor(s, [
      [call('check_services', { topic: 'printing' }, 'a'), done],
      [text('The print spooler is set to Disabled.'), done],
    ]);
    await run(built, "why won't my printer print");
    expect(toolNames(built, 0)).toContain('check_services');

    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([ALLOW_LOOK]);
    expect(s.world.reads).toEqual(['services']);

    const told = toldAfter(built, 1);
    expect(told).toContain('Services check: 1 warning or note.');
    expect(told).toContain('Note: A service of Windows is set to Disabled.');
    expect(told).toContain('Print Spooler holds documents until the printer takes them.');
    expect(told).toContain('It is stopped and set to Disabled.');
    expect(told).toContain('Evidence: sv.spooler.');
    // The state of every service of the part that was asked about is in it, and the log that is about all of them.
    expect(told).toContain('- sv.spooler: Print Spooler: stopped; set to Disabled');
    expect(told).toContain(
      '- sv.log: What Windows recorded of trouble with services: none in the last 7 days',
    );
    expect(told).not.toContain('sv.audiosrv');
    expect(told).toContain('Not read by this check');
    expect(told).toContain(describeNotReadServices('printing'));
    expect(told).toContain('Only the services of one part of Windows (printing)');
    // The check advises: no fix is offered, no id of one is given, and nothing waits for the user to approve.
    expect(told).not.toContain('Fixes that may be applied');
    expect(told).not.toMatch(/\bf\d+\b/);

    expect(steps(built).map((step) => step.state)).toEqual(['done']);
    expect(steps(built)[0]?.summary).toMatch(
      /^Check the services of Windows on this PC: 1 warning or note/,
    );
  });

  it('looks at every part of Windows when the model leaves the part out, and says so', async () => {
    const s = withServices(setup(), { Winmgmt: { state: 'stopped' } });
    const built = queenFor(s, [
      [call('check_services', {}, 'a'), done],
      [text('Windows Management is stopped.'), done],
    ]);
    await run(built, 'which services are not running');
    const told = toldAfter(built, 1);
    expect(told).toContain('Services check: 1 warning or note.');
    expect(told).toContain('Warning: A part of Windows that should always be running is not');
    expect(told).toContain(
      '- sv.winmgmt: Windows Management Instrumentation: stopped; starts by itself',
    );
    expect(told).toContain('- sv.wuauserv: Windows Update: running; starts when it is needed');
    expect(told).not.toContain('Only the services of one part of Windows');
  });

  it('is told as quiet only in the words of what it looked at, and never as a PC that is fine', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_services', { topic: 'sound' }, 'a'), done],
      [text('Nothing wrong with the sound services.'), done],
    ]);
    await run(built, 'why is there no sound');
    const told = toldAfter(built, 1);
    expect(told).toContain('Services check: nothing wrong with the services that I look at.');
    expect(told).toContain('- sv.audiosrv: Windows Audio: running; starts when it is needed');
    expect(told).not.toContain('nothing looks wrong');
    expect(told).toContain('Not read by this check');
    expect(steps(built)[0]?.summary).toBe(
      'Check the services of Windows on this PC: nothing wrong with the services that I look at',
    );
  });

  it('says what it could not read first, and does not call the services fine', async () => {
    const s = setup();
    s.world.override = { services: gap('services', 'denied') };
    const built = queenFor(s, [
      [call('check_services', { topic: 'all' }, 'a'), done],
      [text('I could not read the services.'), done],
    ]);
    await run(built, 'which services failed');
    const told = toldAfter(built, 1);
    expect(told).toContain('Services check: I could not read everything.');
    expect(told).toContain('Could not read: the services of Windows (Windows did not allow it).');
    expect(told).not.toContain('nothing wrong with the services');
  });

  it('puts what was not read before what was found, because the findings stand on the part that was read', async () => {
    const s = setup();
    const full = servicesReading({ Winmgmt: { state: 'stopped' } });
    s.world.override = {
      services: {
        status: 'ok',
        data: {
          ...full,
          unread: ['failures'],
          ids: [],
          gaps: [{ part: 'services', code: 'timeout' }],
        },
      },
    };
    const built = queenFor(s, [
      [call('check_services', {}, 'a'), done],
      [text('Some of it was read.'), done],
    ]);
    await run(built, 'which services failed');
    const told = toldAfter(built, 1);
    expect(told.indexOf('Could not read:')).toBeGreaterThan(-1);
    expect(told.indexOf('Could not read:')).toBeLessThan(told.indexOf('1. Warning:'));
    // It is said once, first, and not again after the findings.
    expect(told.match(/Could not read:/g)).toHaveLength(1);
    expect(told).not.toContain('sv.log');
  });

  it('is told nothing that a service or a record of the log wrote, and no name of a service that is not in the table, and the record keeps nothing that was found', async () => {
    const s = setup();
    const full = servicesReading({ Spooler: { start: 'disabled', state: 'stopped' } });
    s.world.override = {
      services: {
        status: 'ok',
        data: {
          ...full,
          failures: [
            { service: 'BITS', id: 7000, count: 2, days: [20_261_220], lastAt: START - 3_600_000 },
            { service: null, id: 7034, count: 1, days: [20_261_220], lastAt: START - 3_600_000 },
          ],
          ids: SERVICE_FAILURES.map((one) => ({
            id: one.id,
            returned: one.id === 7000 ? 2 : one.id === 7034 ? 1 : 0,
            cut: false,
          })),
        },
      },
    };
    const built = queenFor(s, [
      [call('check_services', {}, 'a'), done],
      [text('Done.'), done],
    ]);
    await run(built, 'which services failed');
    const told = toldAfter(built, 1);
    expect(told).toContain('Windows recorded trouble with Background Intelligent Transfer Service');
    expect(told).toContain('Windows recorded trouble with services that are not in my list');
    expect(told).not.toMatch(/C:\\|ImagePath|LocalSystem|svchost/i);
    const recorded = built.audit.recent().filter((entry) => entry.type !== 'task');
    expect(recorded.length).toBeGreaterThan(0);
    expect(JSON.stringify(recorded)).not.toMatch(/spooler|bits|disabled|stopped/i);
  });
});

describe('what the model is shown of the check of the services', () => {
  it('is all of it at its longest: every service in trouble, every kind of finding and what was not read, which comes last', async () => {
    const s = setup();
    const patches: NonNullable<Parameters<typeof servicesReading>[0]> = {};
    for (const known of SERVICES) {
      patches[known.name] = known.always
        ? { state: 'stopped' }
        : { start: 'disabled', state: 'stopped', needsOthers: true };
    }
    // Three that start by themselves, are not running and need one that is set to Disabled.
    for (const name of ['Dnscache', 'NlaSvc', 'LanmanWorkstation']) {
      patches[name] = { start: 'auto', state: 'stopped', needs: ['Dhcp'], needsOthers: true };
    }
    const full = servicesReading(patches);
    s.world.override = {
      services: {
        status: 'ok',
        data: {
          ...full,
          failures: [
            ...SERVICES.flatMap((known) =>
              SERVICE_FAILURES.map((one) => ({
                service: known.name,
                id: one.id,
                count: 900,
                days: [20_261_215, 20_261_216, 20_261_217, 20_261_218],
                lastAt: START - 3_600_000,
              })),
            ),
            { service: null, id: 7034, count: 900, days: [20_261_219], lastAt: START - 3_600_000 },
          ],
          ids: SERVICE_FAILURES.map((one) => ({ id: one.id, returned: 1000, cut: true })),
          gaps: [{ part: 'services', code: 'partial' }],
        },
      },
    };
    const family = createDoctorTools({ service: s.service, enabled: () => true });
    const tool = family.tools.find((candidate) => candidate.name === 'check_services');
    const module = family.modules.find((candidate) => candidate.id === 'doctor-services');
    if (tool === undefined || module === undefined) throw new Error('no tool or module');
    const planned = tool.plan({ topic: 'all' }, { now: new Date(START), taskId: 'task-1' });
    if (!planned.ok) throw new Error('not planned');
    const result = await module.run({ topic: 'all' }, runContext());
    const card = result.cards[0];
    const markdown = card?.kind === 'text' ? card.markdown : '';
    // All the kinds of finding are there, and what was not read is at the end.
    for (const title of [
      'Parts of Windows that should always be running are not',
      'Services of Windows are set to Disabled',
      'Services need others that are set to Disabled',
      'Services that start by themselves are not running',
      `Windows recorded trouble with ${SERVICES.length.toString()} services`,
      'Windows recorded trouble with services that are not in my list',
    ]) {
      expect(markdown, title).toContain(title);
    }
    expect(markdown.endsWith(describeNotReadServices('all'))).toBe(true);
    expect(planned.observationChars ?? 0).toBeGreaterThanOrEqual(markdown.length);
    expect(planned.observationChars ?? 0).toBeLessThanOrEqual(12_000);
  });
});

describe('what a model may not do with the check of the services', () => {
  it('cannot name a service, or anything else than a part of Windows from the list: nothing is read, and nobody is asked', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_services', { topic: 'Spooler' }, 'a'), done],
      [call('check_services', { service: 'wuauserv' }, 'b'), done],
      [call('check_services', { topic: 'all', name: 'x' }, 'c'), done],
      [text('I could not.'), done],
    ]);
    await run(built, 'which services failed');
    expect(toldAfter(built, 1)).toMatch(/bad arguments|not accepted/);
    expect(toldAfter(built, 2)).toMatch(/bad arguments|not accepted/);
    expect(toldAfter(built, 3)).toMatch(/bad arguments|not accepted/);
    expect(s.world.reads).toEqual([]);
    expect(built.approvals.asked).toEqual([]);
  });

  it('may ask for every part of Windows that the list has, and a call is read once whatever the part', async () => {
    for (const topic of [...SERVICE_TOPICS, 'all'] as const) {
      const s = setup();
      const built = queenFor(s, [
        [call('check_services', { topic }, 'a'), done],
        [text('Done.'), done],
      ]);
      await run(built, 'which services failed');
      expect(s.world.reads, topic).toEqual(['services']);
      expect(toldAfter(built, 1), topic).toContain('Services check:');
    }
  });

  it('is not there while the doctor is switched off, and is gone on the very next call when it is turned off', async () => {
    const off = queenFor(setup(), [[text('Done.'), done]], {
      settings: { doctor: { enabled: false } },
    });
    await run(off, 'tidy up');
    expect(toolNames(off, 0)).not.toContain('check_services');

    const s = setup();
    const built = queenFor(s, [
      [call('check_services', {}, 'a'), done],
      [call('check_services', {}, 'b'), done],
      [text('I could not do that.'), done],
    ]);
    built.approvals.onAsk = (asked) => {
      asked.answer('approved');
      s.state.enabled = false;
      built.settings.doctor.enabled = false;
      s.service.disable();
    };
    await run(built, 'which services failed');
    expect(toolNames(built, 1)).not.toContain('check_services');
    expect(toldAfter(built, 2)).toContain('There is no tool called "check_services"');
    expect(s.world.reads).toEqual([]);
  });

  it('does not look at the services when the user does not allow it, or Guardian says never, and nothing is read', async () => {
    const asked = setup();
    const declined = queenFor(asked, [
      [call('check_services', {}, 'a'), done],
      [text('I could not look.'), done],
    ]);
    declined.approvals.autoAnswer = 'declined';
    await run(declined, 'which services failed');
    expect(toldAfter(declined, 1)).toContain('The user said no');
    expect(asked.world.reads).toEqual([]);

    const never = setup();
    const refused = queenFor(
      never,
      [
        [call('check_services', {}, 'a'), done],
        [text('I could not look.'), done],
      ],
      { settings: { guardian: { diagnosticsAccess: 'deny' } } },
    );
    await run(refused, 'which services failed');
    expect(toldAfter(refused, 1)).toMatch(/Not allowed/);
    expect(refused.approvals.asked).toEqual([]);
    expect(never.world.reads).toEqual([]);
  });

  it('asks nobody again when the permission to look at this PC was given already in the task, and is held to the same permission as the other looks', async () => {
    const s = setup();
    const built = queenFor(s, [
      [call('check_pc', {}, 'a'), done],
      [call('check_services', {}, 'b'), done],
      [text('Done.'), done],
    ]);
    await run(built, 'my pc is slow and the printer does not print');
    expect(built.approvals.asked.map((asked) => asked.prompt.title)).toEqual([ALLOW_LOOK]);
    expect(s.world.reads).toEqual(['health', 'programs', 'activity', 'services']);
    const decisions = built.audit.recent().filter((entry) => entry.type === 'decision');
    expect(decisions.map((entry) => entry.kind)).toEqual(['system.inspect', 'system.inspect']);
  });

  it('is the Queen`s alone: a bee is not given it, and the list of what a bee may use does not hold it', () => {
    expect(QUEEN_ONLY_TOOLS).toContain('check_services');
    expect(kitOfTool('check_services')).toBeNull();
  });
});

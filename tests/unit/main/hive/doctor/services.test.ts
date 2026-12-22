import { describe, expect, it } from 'vitest';
import { EvidenceBook, MAX_VALUE_CHARS } from '@shared/hive/doctor/evidence';
import { RULES, type Finding } from '@shared/hive/doctor/findings';
import type { ServiceFailure, ServiceItem, ServicesReading } from '@shared/hive/doctor/readings';
import {
  ALWAYS_SERVICES,
  SERVICES,
  SERVICE_FAILURES,
  SERVICE_TOPICS,
  servicesOf,
  type ServiceTopic,
} from '@shared/hive/doctor/services';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { analyzeServices } from '@main/hive/doctor/services';
import { START, servicesReading as reading } from './support';

type Found = Omit<Finding, 'fixes'>;

const DAY = 86_400_000;

function run(services: ServicesReading | null, topic: ServiceTopic | 'all' = 'all') {
  const book = new EvidenceBook();
  const outputs = analyzeServices({ services, topic, book });
  return { book, outputs, findings: outputs.map((output) => output.finding) };
}

const rule = (findings: Found[], name: string): Found | undefined =>
  findings.find((finding) => finding.rule === name);

const failure = (
  service: string | null,
  id: number,
  count: number,
  days: number[],
  hoursAgo = 3,
): ServiceFailure => ({ service, id, count, days, lastAt: START - hoursAgo * 3_600_000 });

/** The day numbers of the days before START (the same moment that the tests of the rules use), as the script writes them. */
function dayNumber(daysAgo: number): number {
  const when = new Date(START - daysAgo * DAY);
  return when.getFullYear() * 10_000 + (when.getMonth() + 1) * 100 + when.getDate();
}

describe('a PC whose services are as Windows usually has them', () => {
  it('has no finding, and records the state of every service of the table that it was asked about, and what the log held, in words that fit', () => {
    const { findings, book, outputs } = run(reading());
    expect(findings).toEqual([]);
    expect(outputs).toEqual([]);
    const records = book.records();
    expect(records.map((one) => one.id)).toEqual([
      ...SERVICES.map((one) => `sv.${one.name.toLowerCase()}`),
      'sv.log',
    ]);
    for (const record of records) {
      expect(record.kind).toBe('service');
      expect(record.at).toBe(START);
      expect(record.value.length).toBeLessThanOrEqual(MAX_VALUE_CHARS);
      expect(record.value, record.id).not.toMatch(/undefined|null|NaN/);
    }
    expect(records.find((one) => one.id === 'sv.wuauserv')).toMatchObject({
      label: 'Windows Update',
      value: 'running; starts when it is needed',
    });
    expect(records.find((one) => one.id === 'sv.rpcss')?.value).toBe('running; starts by itself');
    expect(book.get('sv.log')?.value).toBe('none in the last 7 days');
  });

  it('has nothing at all for a reading that could not be made: no finding and no record', () => {
    const { findings, book } = run(null);
    expect(findings).toEqual([]);
    expect(book.records()).toEqual([]);
  });

  it('says that Windows Update is stopped and that this is normal, when that is what was asked, and does not call it a finding', () => {
    const { findings, book } = run(
      reading({ wuauserv: { state: 'stopped', start: 'manual' } }),
      'updates',
    );
    expect(findings).toEqual([]);
    expect(book.get('sv.wuauserv')?.value).toBe('stopped; starts when it is needed');
    // Only the services of the topic are recorded, and the log that is about all of them.
    expect(book.records().map((one) => one.id)).toEqual([
      ...servicesOf('updates').map((one) => `sv.${one.name.toLowerCase()}`),
      'sv.log',
    ]);
  });

  it.each([
    ['running', 'running'],
    ['stopped', 'stopped'],
    ['pending', 'starting or stopping'],
    ['paused', 'paused'],
    ['unknown', 'state not known'],
  ] as const)(
    'tells a service that is %s as "%s", apart from how it is set to start',
    (state, words) => {
      const { book } = run(reading({ Dnscache: { state } }), 'network');
      expect(book.get('sv.dnscache')?.value).toBe(`${words}; starts when it is needed`);
    },
  );

  it.each([
    ['auto', 'starts by itself'],
    ['delayed', 'starts a little after startup'],
    ['manual', 'starts when it is needed'],
    ['disabled', 'set to Disabled'],
    ['unknown', 'start type not known'],
  ] as const)(
    'tells a service that is set to start as %s as "%s", apart from what it is doing',
    (start, words) => {
      const { book } = run(reading({ Dnscache: { start, state: 'running' } }), 'network');
      expect(book.get('sv.dnscache')?.value).toBe(`running; ${words}`);
    },
  );

  it('tells a service that this PC does not have as one that it does not have, and a service that was not read as nothing at all', () => {
    const base = reading();
    const without = {
      ...base,
      services: base.services.filter((one) => one.name !== 'WlanSvc' && one.name !== 'Dhcp'),
      absent: ['WlanSvc'],
      unread: ['services' as const],
    };
    const { findings, book } = run(without, 'network');
    expect(findings).toEqual([]);
    expect(book.get('sv.wlansvc')?.value).toBe('not on this PC');
    expect(book.has('sv.dhcp')).toBe(false);
  });
});

describe('a part of Windows that should always run', () => {
  it('is a warning when it is not running, with what it is for and that a PC that has just started may not have started it yet', () => {
    const { findings, book } = run(reading({ Winmgmt: { state: 'stopped' } }));
    const found = rule(findings, 'sv-core');
    expect(found?.severity).toBe('warning');
    expect(found?.title).toMatch(/always be running/);
    expect(found?.summary).toContain('Windows Management Instrumentation');
    expect(found?.summary).toMatch(/is stopped/);
    expect(found?.summary).toMatch(/wait a few minutes/);
    expect(found?.evidence).toEqual(['sv.winmgmt']);
    for (const id of found?.evidence ?? []) expect(book.has(id)).toBe(true);
    expect(findings).toHaveLength(1);
  });

  it('is told whatever the topic is: a part that does not run spoils what the others do, and its record is made when it is cited', () => {
    const { findings, book } = run(reading({ Winmgmt: { state: 'stopped' } }), 'sound');
    expect(rule(findings, 'sv-core')?.evidence).toEqual(['sv.winmgmt']);
    expect(book.get('sv.winmgmt')?.value).toBe('stopped; starts by itself');
  });

  it('is told apart when it is set to Disabled, and a disabled service that is still running is said to be running now: the state and the start are two things', () => {
    const { findings } = run(reading({ Schedule: { start: 'disabled', state: 'running' } }));
    const found = rule(findings, 'sv-core');
    expect(found?.summary).toContain('Task Scheduler');
    expect(found?.summary).toMatch(/set to Disabled/);
    expect(found?.summary).toMatch(/still running now/);
    expect(found?.summary).not.toMatch(/is stopped/);
    // c-cor 041003 F3: nothing that is running is said not to be running, in the title, the summary or the words for a voice.
    expect(found?.title).toBe('A part of Windows that should always be running is set to Disabled');
    expect(
      found?.summary.startsWith(
        'A part of Windows that should always be running is set to Disabled: Task Scheduler.',
      ),
    ).toBe(true);
    expect(found?.spoken).toMatch(/is set to Disabled: Task Scheduler/);
    for (const words of [found?.title, found?.summary, found?.spoken]) {
      expect(words).not.toMatch(/should always be running (?:is|are) not/);
    }
    // A service that is set to Disabled does not start a little after the rest: nothing is said of waiting, and what is said is how to change the start.
    expect(found?.summary).not.toMatch(/wait a few minutes/);
    expect(found?.summary).toMatch(/you need an administrator/);
    expect(found?.spoken).not.toMatch(/wait a few minutes/);
    expect(found?.spoken).toMatch(/administrator/);
  });

  it('says both of parts that are down and of parts that are set to Disabled and still running', () => {
    const { findings } = run(
      reading({ Winmgmt: { state: 'stopped' }, Schedule: { start: 'disabled' } }),
    );
    const found = rule(findings, 'sv-core');
    expect(found?.title).toBe(
      'Parts of Windows that should always be running are not running or are set to Disabled',
    );
    expect(found?.spoken).toContain('are not running or are set to Disabled');
    // And a part that is set to Disabled and stopped is one that is not running.
    const both = rule(
      run(reading({ Schedule: { start: 'disabled', state: 'stopped' } })).findings,
      'sv-core',
    );
    expect(both?.title).toBe('A part of Windows that should always be running is not');
  });

  it('is told for a voice without the short name or the abbreviation in brackets of what it is called', () => {
    const { findings } = run(reading({ RpcSs: { state: 'stopped' } }));
    const found = rule(findings, 'sv-core');
    expect(found?.summary).toContain('Remote Procedure Call (RPC)');
    expect(found?.spoken).toContain('Remote Procedure Call');
    expect(found?.spoken).not.toContain('(RPC)');
    expect(found?.spoken).toMatch(/wait a few minutes/);
  });

  it('is not a finding while it is starting, stopping or when its state is not known', () => {
    for (const state of ['pending', 'unknown'] as const) {
      expect(run(reading({ EventLog: { state } })).findings, state).toEqual([]);
    }
  });

  it('is a finding when it is set to Disabled whatever its state, and not when it is starting or stopping and set to start', () => {
    const disabled = run(reading({ EventLog: { start: 'disabled', state: 'pending' } })).findings;
    expect(rule(disabled, 'sv-core')?.summary).toMatch(/Windows Event Log/);
    expect(rule(disabled, 'sv-core')?.summary).toMatch(/set to Disabled/);
    expect(run(reading({ EventLog: { start: 'delayed', state: 'pending' } })).findings).toEqual([]);
  });

  it('names up to three, and says how many more', () => {
    const names = ['RpcSs', 'EventLog', 'Schedule', 'ProfSvc', 'Power'];
    const { findings } = run(
      reading(Object.fromEntries(names.map((name) => [name, { state: 'stopped' as const }]))),
    );
    const found = rule(findings, 'sv-core');
    expect(found?.summary).toMatch(/and 2 more/);
    expect(found?.evidence).toHaveLength(5);
  });

  it('is judged for the services that are there: one that this PC does not have is no fault', () => {
    const base = reading();
    const without = {
      ...base,
      services: base.services.filter((one) => one.name !== 'Winmgmt'),
      absent: ['Winmgmt'],
    };
    expect(run(without).findings).toEqual([]);
  });
});

describe('a service that is set to start by itself and is not running', () => {
  it('is a warning, delayed starts too, but not a service that starts when it is needed, or one that is stopped on purpose or that another antivirus may have turned off', () => {
    const { findings } = run(
      reading({
        Dnscache: { start: 'auto', state: 'stopped' },
        wuauserv: { start: 'manual', state: 'stopped' },
        WSearch: { start: 'delayed', state: 'stopped' },
        wscsvc: { start: 'delayed', state: 'stopped' },
        WinDefend: { start: 'auto', state: 'stopped' },
        SysMain: { start: 'auto', state: 'stopped' },
        DiagTrack: { start: 'auto', state: 'stopped' },
        bthserv: { start: 'unknown', state: 'stopped' },
      }),
    );
    const found = rule(findings, 'sv-stopped');
    expect(found?.severity).toBe('warning');
    expect(found?.summary).toContain('DNS Client');
    // c-win 042453 F2: a delayed start that has stopped has failed or was stopped, as an automatic one.
    expect(found?.summary).toContain('Security Center');
    expect(found?.summary).not.toMatch(
      /Windows Update|Windows Search|Microsoft Defender Antivirus Service|SysMain|Telemetry|Bluetooth/,
    );
    expect([...(found?.evidence ?? [])].sort()).toEqual(['sv.dnscache', 'sv.wscsvc']);
    // A service that is set to start by itself and is still starting is not stopped.
    expect(run(reading({ Dnscache: { start: 'auto', state: 'pending' } })).findings).toEqual([]);
  });

  // c-win 042453 F1: a paused service does no work, whatever its start, and says how to resume it.
  it('is a warning when a service is paused, and says how to resume it', () => {
    const { findings } = run(reading({ Spooler: { start: 'manual', state: 'paused' } }));
    const found = rule(findings, 'sv-stopped');
    expect(found?.title).toBe('A service is paused');
    expect(found?.summary).toContain('Print Spooler');
    expect(found?.summary).toContain('choose Resume');
    expect(found?.spoken).toContain('paused');
    expect(found?.summary).not.toContain('It is stopped.');
    const core = rule(run(reading({ EventLog: { state: 'paused' } })).findings, 'sv-core');
    expect(core?.summary).toContain('choose Resume');
    expect(core?.summary).not.toContain('It is stopped.');
  });
});

describe('a service that is set to Disabled', () => {
  it('is a warning for the ones that updates, the network, the sound and the firewall need, and says what it matters for and not that it was turned off', () => {
    const { findings } = run(
      reading({
        wuauserv: { start: 'disabled', state: 'stopped' },
        Audiosrv: { start: 'disabled' },
      }),
    );
    const found = rule(findings, 'sv-disabled');
    expect(found?.severity).toBe('warning');
    expect(found?.summary).toContain('Windows Update');
    expect(found?.summary).toContain('Windows Audio');
    expect(found?.summary).toMatch(/set to Disabled/);
    expect(found?.summary).not.toMatch(/turned off/);
    expect(found?.summary).toMatch(/you need an administrator/);
    expect(found?.summary).not.toMatch(/on purpose/);
    expect(found?.evidence.sort()).toEqual(['sv.audiosrv', 'sv.wuauserv']);
  });

  it('tells the ones that matter first and the ones that people turn off on purpose after, and says in its own words that those may be no fault', () => {
    const { findings } = run(
      reading({
        W32Time: { start: 'disabled', state: 'stopped' },
        wuauserv: { start: 'disabled', state: 'stopped' },
      }),
    );
    const found = rule(findings, 'sv-disabled');
    expect(found?.severity).toBe('warning');
    const summary = found?.summary ?? '';
    expect(summary.indexOf('Windows Update downloads')).toBeLessThan(
      summary.indexOf('Windows Time keeps'),
    );
    expect(summary).toContain(
      'Some people set Windows Time to Disabled on purpose, so that may be no fault.',
    );
    expect(summary).toContain('you need an administrator');
    expect(found?.evidence).toEqual(['sv.wuauserv', 'sv.w32time']);
    // A voice is told that it is often done on purpose only when that is all there is.
    expect(found?.spoken).not.toMatch(/on purpose/);
    const noted = rule(
      run(reading({ W32Time: { start: 'disabled', state: 'stopped' } })).findings,
      'sv-disabled',
    );
    expect(noted?.summary).toContain(
      'Some people set Windows Time to Disabled on purpose, so that may be no fault.',
    );
    expect(noted?.summary).not.toMatch(/you need an administrator/);
    expect(noted?.spoken).toContain('That is often done on purpose.');
  });

  it('is only a note for the ones that people turn off on purpose (printing, another antivirus, the clock, Bluetooth), and nothing for the ones that are turned off to save the disk', () => {
    const noted = run(
      reading({
        Spooler: { start: 'disabled', state: 'stopped' },
        WinDefend: { start: 'disabled', state: 'stopped' },
        W32Time: { start: 'disabled', state: 'stopped' },
        bthserv: { start: 'disabled', state: 'stopped' },
      }),
    ).findings;
    expect(rule(noted, 'sv-disabled')?.severity).toBe('info');
    expect(rule(noted, 'sv-disabled')?.summary).toMatch(/on purpose/);
    const quiet = run(
      reading({
        SysMain: { start: 'disabled', state: 'stopped' },
        WSearch: { start: 'disabled', state: 'stopped' },
        DiagTrack: { start: 'disabled', state: 'stopped' },
      }),
    ).findings;
    expect(quiet).toEqual([]);
  });

  it('is judged for the topic that was asked about only', () => {
    const patches = { Spooler: { start: 'disabled' as const, state: 'stopped' as const } };
    expect(rule(run(reading(patches), 'printing').findings, 'sv-disabled')).toBeDefined();
    expect(rule(run(reading(patches), 'sound').findings, 'sv-disabled')).toBeUndefined();
    expect(rule(run(reading(patches), 'all').findings, 'sv-disabled')).toBeDefined();
  });

  it.each([
    ['wuauserv', 'warning'],
    ['BITS', 'warning'],
    ['TrustedInstaller', 'warning'],
    ['msiserver', 'warning'],
    ['Dhcp', 'warning'],
    ['WlanSvc', 'warning'],
    ['Audiosrv', 'warning'],
    ['AudioEndpointBuilder', 'warning'],
    ['mpssvc', 'warning'],
    ['Dnscache', 'info'],
    ['NlaSvc', 'info'],
    ['netprofm', 'info'],
    ['LanmanWorkstation', 'info'],
    ['Spooler', 'info'],
    ['WinDefend', 'info'],
    ['wscsvc', 'info'],
    ['W32Time', 'info'],
    ['bthserv', 'info'],
    ['SysMain', null],
    ['WSearch', null],
    ['DiagTrack', null],
  ] as const)('%s that is set to Disabled is told as %s', (name, severity) => {
    const { findings } = run(reading({ [name]: { start: 'disabled', state: 'stopped' } }));
    expect(rule(findings, 'sv-disabled')?.severity ?? null).toBe(severity);
  });
});

describe('a service that needs another that is set to Disabled', () => {
  it('is a warning that names both, for the services that are not set to Disabled themselves, and says that what is not in the list was not looked at', () => {
    const { findings } = run(
      reading({
        Audiosrv: { needs: ['AudioEndpointBuilder'], needsOthers: true },
        AudioEndpointBuilder: { start: 'disabled', state: 'stopped' },
      }),
    );
    const found = rule(findings, 'sv-dependency');
    expect(found?.severity).toBe('warning');
    expect(found?.summary).toContain('Windows Audio needs Windows Audio Endpoint Builder');
    expect(found?.summary).toMatch(/set to Disabled/);
    expect(found?.summary).toMatch(/not in my list/);
    expect(found?.evidence.sort()).toEqual(['sv.audioendpointbuilder', 'sv.audiosrv']);
  });

  it('is nothing when the one that needs it is set to Disabled itself, or when what it needs is running or only stopped', () => {
    const disabledBoth = run(
      reading({
        Audiosrv: { start: 'disabled', needs: ['AudioEndpointBuilder'] },
        AudioEndpointBuilder: { start: 'disabled', state: 'stopped' },
      }),
    ).findings;
    expect(rule(disabledBoth, 'sv-dependency')).toBeUndefined();
    const running = run(reading({ Audiosrv: { needs: ['AudioEndpointBuilder'] } })).findings;
    expect(running).toEqual([]);
    // What is only stopped starts when it is needed: it is no reason that the service cannot start.
    const stopped = run(
      reading({
        Audiosrv: { needs: ['AudioEndpointBuilder'] },
        AudioEndpointBuilder: { start: 'manual', state: 'stopped' },
      }),
    ).findings;
    expect(rule(stopped, 'sv-dependency')).toBeUndefined();
    // What is set to Disabled is one that cannot be started, whether or not it runs now.
    const disabledAndRunning = run(
      reading({
        Audiosrv: { needs: ['AudioEndpointBuilder'] },
        AudioEndpointBuilder: { start: 'disabled', state: 'running' },
      }),
    ).findings;
    expect(rule(disabledAndRunning, 'sv-dependency')?.summary).toContain(
      'Windows Audio needs Windows Audio Endpoint Builder, which is set to Disabled',
    );
  });

  it('names up to three pairs and counts the rest, for a voice with no short name', () => {
    const patches: Record<string, Partial<ServiceItem>> = { Dhcp: { start: 'disabled' } };
    for (const name of ['Dnscache', 'NlaSvc', 'LanmanWorkstation', 'WlanSvc']) {
      patches[name] = { needs: ['Dhcp'] };
    }
    const found = rule(run(reading(patches)).findings, 'sv-dependency');
    expect(found?.title).toBe('Services need others that are set to Disabled');
    expect(found?.summary).toContain(
      'DNS Client needs DHCP Client, which is set to Disabled; Network Location Awareness needs DHCP Client, which is set to Disabled; Workstation needs DHCP Client, which is set to Disabled; and 1 more.',
    );
    expect(found?.spoken).toContain('DNS Client needs DHCP Client, which is set to Disabled');
    expect(found?.spoken).toContain('3 more are the same.');
    expect(found?.spoken).not.toMatch(/Dnscache|Dhcp/);
  });
});

describe('what the Service Control Manager wrote of a service', () => {
  it('is a warning on one day, with how it happened in words, and when it was last; and it never says that the service failed, only that Windows recorded it', () => {
    const { findings, book } = run(
      reading(
        {},
        {
          failures: [
            failure('wuauserv', 7000, 2, [dayNumber(1)], 5),
            failure('wuauserv', 7009, 1, [dayNumber(1)], 6),
          ],
          ids: SERVICE_FAILURES.map((one) => ({
            id: one.id,
            returned: one.id === 7000 ? 2 : one.id === 7009 ? 1 : 0,
            cut: false,
          })),
        },
      ),
    );
    const found = rule(findings, 'sv-failures');
    expect(found?.severity).toBe('warning');
    expect(found?.title).toMatch(/Windows Update/);
    expect(found?.summary).toMatch(/Windows recorded/);
    expect(found?.summary).toMatch(/did not start/);
    expect(found?.summary).toMatch(/did not answer in time when it was started/);
    expect(found?.summary).toMatch(/last 5 hours ago|the last was 5 hours ago/);
    expect(found?.summary).toMatch(/in the last 7 days/);
    expect(found?.summary).not.toMatch(/has failed|failed to/);
    expect(found?.evidence).toEqual(expect.arrayContaining(['sv.wuauserv']));
    for (const id of found?.evidence ?? []) expect(book.has(id)).toBe(true);
  });

  it('is a problem when the same service has records on three days or more, counting the days of every id once: two records of one failed start are one day', () => {
    const days = [dayNumber(1), dayNumber(2), dayNumber(3)];
    const threeDays = run(
      reading(
        {},
        {
          failures: [
            failure('BITS', 7000, 2, [days[2] ?? 0, days[1] ?? 0]),
            failure('BITS', 7009, 1, [days[0] ?? 0]),
          ].map((one) => ({ ...one })),
          ids: SERVICE_FAILURES.map((one) => ({ id: one.id, returned: 3, cut: false })),
        },
      ),
    ).findings;
    expect(rule(threeDays, 'sv-failures')?.severity).toBe('problem');
    // The same two ids on the same day: 7000 and 7009 for one start.
    const oneDay = run(
      reading(
        {},
        {
          failures: [
            failure('BITS', 7000, 2, [days[0] ?? 0]),
            failure('BITS', 7009, 2, [days[0] ?? 0]),
          ],
          ids: SERVICE_FAILURES.map((one) => ({ id: one.id, returned: 3, cut: false })),
        },
      ),
    ).findings;
    expect(rule(oneDay, 'sv-failures')?.severity).toBe('warning');
    // Three kinds of report on one day are still one day, and so are the same kinds on that day again.
    const threeKindsOneDay = run(
      reading(
        {},
        {
          failures: [
            failure('BITS', 7000, 2, [days[0] ?? 0]),
            failure('BITS', 7009, 2, [days[0] ?? 0]),
            failure('BITS', 7031, 2, [days[0] ?? 0]),
          ],
          ids: SERVICE_FAILURES.map((one) => ({ id: one.id, returned: 3, cut: false })),
        },
      ),
    ).findings;
    expect(rule(threeKindsOneDay, 'sv-failures')?.severity).toBe('warning');
    expect(rule(threeKindsOneDay, 'sv-failures')?.summary).toMatch(/on 1 day;/);
    expect(rule(threeDays, 'sv-failures')?.summary).toMatch(/on 3 days;/);
    expect(THRESHOLDS.services.problemDays).toBe(3);
  });

  it('says in the record of the log how many reports were of services of the list and how many were of names that matched none, and that it was not read in full when it was not', () => {
    const failures = [
      failure('Spooler', 7031, 3, [dayNumber(1)]),
      failure('BITS', 7000, 1, [dayNumber(2)]),
      failure(null, 7034, 2, [dayNumber(1)]),
    ];
    const gave: Record<number, number> = { 7031: 3, 7000: 1, 7034: 2 };
    const whole = run(
      reading(
        {},
        {
          failures,
          ids: SERVICE_FAILURES.map((one) => ({
            id: one.id,
            returned: gave[one.id] ?? 0,
            cut: false,
          })),
        },
      ),
    );
    expect(whole.book.get('sv.log')?.value).toBe(
      '4 reports about services of my list and 2 reports that I could not match to one, in the last 7 days',
    );
    const partly = run(
      reading(
        {},
        {
          failures,
          ids: SERVICE_FAILURES.slice(0, 3).map((one) => ({ id: one.id, returned: 1, cut: false })),
          unread: ['failures'],
        },
      ),
    );
    expect(partly.book.get('sv.log')?.value).toBe(
      'at least 4 reports about services of my list and 2 reports that I could not match to one, in the last 7 days; not read in full',
    );
    // What was cited of the log is told with the finding that stands on it.
    expect(rule(partly.findings, 'sv-failures')?.evidence).toContain('sv.log');
    const none = run(reading({}, { unread: ['failures'], ids: [] }));
    expect(none.book.has('sv.log')).toBe(false);
    const quiet = run(
      reading(
        {},
        {
          unread: ['failures'],
          ids: SERVICE_FAILURES.slice(0, 2).map((one) => ({ id: one.id, returned: 0, cut: false })),
        },
      ),
    );
    expect(quiet.book.get('sv.log')?.value).toBe(
      'none found in what was read in the last 7 days; not read in full, so there may be more',
    );
  });

  it('tells records that name no service of the table as a count of reports, a note, and never names or blames another service', () => {
    const { findings } = run(
      reading(
        {},
        {
          failures: [failure(null, 7031, 4, [dayNumber(1), dayNumber(2)])],
          ids: SERVICE_FAILURES.map((one) => ({
            id: one.id,
            returned: one.id === 7031 ? 4 : 0,
            cut: false,
          })),
        },
      ),
    );
    const found = rule(findings, 'sv-failures-other');
    expect(found?.severity).toBe('info');
    expect(found?.summary).toMatch(/4 reports/);
    expect(found?.summary).toMatch(/not in my list|could not be matched/);
    expect(rule(findings, 'sv-failures')).toBeUndefined();
  });

  it('is told as at least when an id was cut or the log was not read in full, in the counts and in the days, and says so', () => {
    const failures = [failure('Spooler', 7031, 3, [dayNumber(1)])];
    const whole = SERVICE_FAILURES.map((one) => ({ id: one.id, returned: 0, cut: false }));
    const cut = run(
      reading(
        {},
        {
          failures,
          ids: SERVICE_FAILURES.map((one) => ({
            id: one.id,
            returned: one.id === 7031 ? 1000 : 0,
            cut: one.id === 7031,
          })),
        },
      ),
    ).findings;
    expect(rule(cut, 'sv-failures')?.summary).toContain(
      'at least 3 reports that it ended unexpectedly, on at least 1 day;',
    );
    expect(rule(cut, 'sv-failures')?.summary).toContain(
      'The log was not read in full, so there may be more.',
    );
    // Some ids were not reached, and the reading says so.
    const unread = run(
      reading({}, { failures, ids: whole.slice(0, 3), unread: ['failures'] }),
    ).findings;
    expect(rule(unread, 'sv-failures')?.summary).toContain(
      'at least 3 reports that it ended unexpectedly, on at least 1 day;',
    );
    // The reading says that it was not read in full, though every id is there; and every id was not there, though nothing says so: either is a log that may hold more.
    const said = run(reading({}, { failures, ids: whole, unread: ['failures'] })).findings;
    expect(rule(said, 'sv-failures')?.summary).toContain('at least 3 reports');
    const missing = run(reading({}, { failures, ids: whole.slice(0, 7) })).findings;
    expect(rule(missing, 'sv-failures')?.summary).toContain('at least 3 reports');
    // A log that was read in full is told as it is.
    const complete = run(reading({}, { failures, ids: whole })).findings;
    expect(rule(complete, 'sv-failures')?.summary).toContain(
      '3 reports that it ended unexpectedly, on 1 day;',
    );
    expect(rule(complete, 'sv-failures')?.summary).not.toMatch(/at least|not read in full/);
  });

  it('puts the kinds of report of a service together by what they say, the most first, and keeps the rest to a count', () => {
    const failures = [
      failure('Spooler', 7000, 1, [dayNumber(1)]),
      failure('Spooler', 7031, 2, [dayNumber(1)]),
      failure('Spooler', 7034, 3, [dayNumber(2)]),
    ];
    const kinds = run(reading({}, { failures })).findings;
    // 7031 and 7034 say the same, and are one kind; the kind that came most is first.
    expect(rule(kinds, 'sv-failures')?.summary).toContain(
      'Print Spooler: 5 reports that it ended unexpectedly and 1 that it did not start, on 2 days;',
    );
    const many = run(
      reading(
        {},
        {
          failures: [
            failure('Spooler', 7000, 1, [dayNumber(1)]),
            failure('Spooler', 7001, 2, [dayNumber(1)]),
            failure('Spooler', 7009, 3, [dayNumber(1)]),
            failure('Spooler', 7031, 4, [dayNumber(1)]),
          ],
        },
      ),
    ).findings;
    expect(rule(many, 'sv-failures')?.summary).toContain(
      '4 reports that it ended unexpectedly, 3 that it did not answer in time when it was started, 2 that it did not start because a service that it needs did not and 1 of another kind, on 1 day;',
    );
  });

  it('puts the services that had the most days first, then the most reports, and is a problem when any of them is', () => {
    const failures = [
      failure('BITS', 7000, 1, [dayNumber(1)]),
      failure('Spooler', 7031, 9, [dayNumber(1)]),
      failure('wuauserv', 7000, 1, [dayNumber(1), dayNumber(2), dayNumber(3)]),
    ];
    const found = rule(run(reading({}, { failures })).findings, 'sv-failures');
    expect(found?.severity).toBe('problem');
    const summary = found?.summary ?? '';
    // Windows Update had three days; Print Spooler had one day and more reports than Background Intelligent Transfer Service, which comes before it in the table.
    expect(summary.indexOf('Windows Update:')).toBeGreaterThan(-1);
    expect(summary.indexOf('Windows Update:')).toBeLessThan(summary.indexOf('Print Spooler:'));
    expect(summary.indexOf('Print Spooler:')).toBeLessThan(summary.indexOf('Background'));
    expect(found?.title).toBe('Windows recorded trouble with 3 services');
    // Services that none of the rest outdo come after the ones that did, and more than are told are counted.
    const more = run(
      reading(
        {},
        {
          failures: ['wuauserv', 'BITS', 'TrustedInstaller', 'msiserver'].map((name) =>
            failure(name, 7000, 1, [dayNumber(1)]),
          ),
        },
      ),
    ).findings;
    expect(rule(more, 'sv-failures')?.summary).toContain(
      '1 more service has reports as well: it is in the evidence.',
    );
    // The fourth has a record of its own reports, besides the four states and the count of the log (c-adv 044324 F5).
    expect(rule(more, 'sv-failures')?.evidence).toHaveLength(6);
    const most = run(
      reading(
        {},
        {
          failures: ['wuauserv', 'BITS', 'TrustedInstaller', 'msiserver', 'Dhcp'].map((name) =>
            failure(name, 7000, 1, [dayNumber(1)]),
          ),
        },
      ),
    ).findings;
    expect(rule(most, 'sv-failures')?.summary).toContain(
      '2 more services have reports as well: they are in the evidence.',
    );
  });

  // c-adv 044324 F5: what is said to be in the evidence is there, with its counts and its time.
  it('records what Windows logged for each service that the summary only counts, and cites it', () => {
    const { book, findings } = run(
      reading(
        {},
        {
          failures: ['wuauserv', 'BITS', 'Spooler', 'Audiosrv'].map((name, index) =>
            failure(name, 7000, 40 - index, [dayNumber(1)]),
          ),
        },
      ),
    );
    const found = rule(findings, 'sv-failures');
    expect(found?.evidence).toContain('sv.log.audiosrv');
    expect(book.get('sv.log.audiosrv')?.value).toContain('37');
    expect(book.get('sv.log.audiosrv')?.label).toContain('Windows Audio');
    expect(book.get('sv.log.wuauserv')).toBeUndefined();
  });

  it('counts a report that has no day as one on a day, and never as none', () => {
    const found = rule(
      run(reading({}, { failures: [failure('Spooler', 7031, 1, [])] })).findings,
      'sv-failures',
    );
    expect(found?.summary).toContain('on 1 day;');
  });

  it('is judged for the services of the topic, and the records that name none only when every topic is asked about', () => {
    const base = reading(
      {},
      {
        failures: [
          failure('Spooler', 7031, 1, [dayNumber(1)]),
          failure(null, 7000, 1, [dayNumber(1)]),
        ],
        ids: SERVICE_FAILURES.map((one) => ({
          id: one.id,
          returned: one.id === 7031 || one.id === 7000 ? 1 : 0,
          cut: false,
        })),
      },
    );
    expect(rule(run(base, 'sound').findings, 'sv-failures')).toBeUndefined();
    expect(rule(run(base, 'sound').findings, 'sv-failures-other')).toBeUndefined();
    expect(rule(run(base, 'printing').findings, 'sv-failures')).toBeDefined();
    expect(rule(run(base, 'all').findings, 'sv-failures-other')).toBeDefined();
  });
});

describe('the rules of the services, whatever they are given', () => {
  it('cite only what was recorded, in words that fit, and are in the closed list of the rules', () => {
    for (const topic of [...SERVICE_TOPICS, 'all'] as const) {
      const { findings, book } = run(
        reading(
          {
            RpcSs: { state: 'stopped' },
            Dnscache: { start: 'auto', state: 'stopped' },
            wuauserv: { start: 'disabled', state: 'stopped' },
            Spooler: { start: 'disabled' },
            Audiosrv: { needs: ['AudioEndpointBuilder'], needsOthers: true },
            AudioEndpointBuilder: { start: 'disabled', state: 'stopped' },
          },
          {
            failures: [
              failure('BITS', 7000, 1, [dayNumber(1)]),
              failure(null, 7031, 2, [dayNumber(1)]),
            ],
            ids: SERVICE_FAILURES.map((one) => ({
              id: one.id,
              returned: one.id === 7000 ? 1 : one.id === 7031 ? 2 : 0,
              cut: false,
            })),
          },
        ),
        topic,
      );
      for (const found of findings) {
        expect(RULES, found.rule).toContain(found.rule);
        expect(found.evidence.length, found.rule).toBeGreaterThan(0);
        for (const id of found.evidence)
          expect(book.has(id), `${topic} ${found.rule} ${id}`).toBe(true);
        for (const words of [found.title, found.summary, found.spoken]) {
          expect(words, found.rule).not.toMatch(/undefined|null|NaN|\[object/);
          expect(words.length, found.rule).toBeGreaterThan(5);
        }
        // What a voice is told has no id and no short name of a service.
        expect(found.spoken, found.rule).not.toMatch(/\bsv\.|wuauserv|RpcSs|Dnscache|Audiosrv/);
      }
    }
    expect(ALWAYS_SERVICES.length).toBe(11);
  });
});

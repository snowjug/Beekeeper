import { describe, expect, it } from 'vitest';
import {
  describeApplied,
  describeDiagnosis,
  describeGap,
  describeNoCheck,
  describeNotRead,
  describeNotReadStartup,
  describeNotTested,
  describeRefusal,
  headlineOf,
} from '@shared/hive/doctor/describe';
import { GAP_CODES, GAP_PARTS } from '@shared/hive/doctor/readings';
import { APPLY_REFUSALS, PROPOSAL_STATUSES, type ProposalView } from '@shared/hive/doctor/fixes';
import type { Diagnosis, Finding } from '@shared/hive/doctor/findings';
import type { AppliedFix } from '@shared/hive/doctor/verify';
import { property } from '../../../support/property';

const memoryFinding: Finding = {
  id: 'memory-full',
  rule: 'memory-full',
  severity: 'problem',
  title: 'Memory is almost full',
  summary:
    '93% of the memory is in use (14.9 GB of 16 GB). chrome uses the most: 9.8 GB in 3 processes.',
  spoken: 'Memory is almost full: 93 percent is in use. chrome uses the most, about 9.8 gigabytes.',
  evidence: ['mem.used', 'prog.chrome'],
  fixes: ['f1'],
};

const closeChrome: ProposalView = {
  id: 'f1',
  kind: 'close-app',
  title: 'Close chrome',
  preview: [
    'Asks chrome to close, the way the X button of its window does.',
    'Memory in use would come down by about 9.8 GB.',
    'Anything in it that is not saved may be lost.',
  ],
  evidence: ['mem.used', 'prog.chrome'],
  status: 'offered',
};

const diagnosis = (patch: Partial<Diagnosis> = {}): Diagnosis => ({
  id: 'd1',
  takenAt: 1_000,
  findings: [memoryFinding],
  evidence: [
    {
      id: 'mem.used',
      kind: 'metric',
      label: 'Memory in use',
      value: '93% (14.9 GB of 16 GB)',
      at: 1,
    },
    { id: 'cpu.busy', kind: 'metric', label: 'Processor busy', value: '7% on 8 processors', at: 1 },
    {
      id: 'prog.chrome',
      kind: 'program',
      label: 'chrome',
      value: '9.8 GB in 3 processes, 4% of the processors',
      at: 1,
    },
  ],
  proposals: [closeChrome],
  gaps: [],
  ...patch,
});

describe('the words of a check', () => {
  it('says what was found, what it stands on and which fix may be applied, with the evidence in full', () => {
    expect(describeDiagnosis(diagnosis()).text).toBe(
      [
        'PC check: 1 problem.',
        '',
        '1. Problem: Memory is almost full. 93% of the memory is in use (14.9 GB of 16 GB). chrome uses the most: 9.8 GB in 3 processes.',
        '   Evidence: mem.used, prog.chrome. Fix f1: Close chrome.',
        '',
        'Fixes that may be applied (the user is asked first):',
        '- f1: Close chrome. Asks chrome to close, the way the X button of its window does. Memory in use would come down by about 9.8 GB. Anything in it that is not saved may be lost.',
        '',
        'Evidence:',
        '- mem.used: Memory in use: 93% (14.9 GB of 16 GB)',
        '- cpu.busy: Processor busy: 7% on 8 processors',
        '- prog.chrome: chrome: 9.8 GB in 3 processes, 4% of the processors',
      ].join('\n'),
    );
  });

  it('gives one line for the timeline of a task, and the worst thing first for the voice, with no figure written as a symbol', () => {
    const said = describeDiagnosis(diagnosis());
    expect(said.note).toBe('1 problem: memory is almost full');
    expect(said.speech).toBe(
      'Memory is almost full: 93 percent is in use. chrome uses the most, about 9.8 gigabytes.',
    );
    const several = describeDiagnosis(
      diagnosis({
        findings: [
          memoryFinding,
          { ...memoryFinding, id: 'cpu-busy', rule: 'cpu-busy', severity: 'warning', fixes: [] },
        ],
      }),
    );
    expect(several.speech).toMatch(/There is one more thing to look at\.$/);
    expect(several.note).toBe('1 problem and 1 warning or note: memory is almost full');
  });

  it('says that nothing looks wrong, with the figures that were looked at', () => {
    const said = describeDiagnosis(diagnosis({ findings: [], proposals: [] }));
    expect(said.text.split('\n').slice(0, 4)).toEqual([
      'PC check: nothing looks wrong.',
      '',
      'Memory in use: 93% (14.9 GB of 16 GB).',
      'Processor busy: 7% on 8 processors.',
    ]);
    expect(said.note).toBe('nothing looks wrong');
    expect(said.speech).toBe('Nothing looks wrong with this PC right now.');
    // c-wire F3: the programs that use the most are among the figures of a check at an ordinary load, so that "what is using my memory?" is answered.
    const figures = said.text.split('\n\nEvidence:')[0] ?? '';
    expect(figures).toContain('chrome: 9.8 GB in 3 processes, 4% of the processors.');
  });

  it('does not call a PC fine that it could not read', () => {
    const said = describeDiagnosis(
      diagnosis({
        findings: [],
        proposals: [],
        evidence: [],
        gaps: [
          { part: 'health', code: 'denied' },
          { part: 'programs', code: 'timeout' },
        ],
      }),
    );
    expect(said.text).toBe(
      [
        'PC check: I could not read everything.',
        '',
        'Could not read: how busy the PC is (Windows did not allow it); the programs that use the PC (it took too long).',
      ].join('\n'),
    );
    expect(said.speech).toBe('I could not read everything about this PC.');
    expect(said.note).toBe('could not read everything');
  });

  it('says what could not be read next to what was', () => {
    const said = describeDiagnosis(
      diagnosis({ gaps: [{ part: 'programs', code: 'unavailable' }] }),
    );
    expect(said.text).toContain(
      'Could not read: the programs that use the PC (it is not available on this PC).',
    );
  });

  it('counts findings in words', () => {
    expect(headlineOf(diagnosis())).toBe('1 problem');
    expect(
      headlineOf(
        diagnosis({
          findings: [
            memoryFinding,
            { ...memoryFinding, severity: 'problem' },
            { ...memoryFinding, severity: 'warning' },
          ],
        }),
      ),
    ).toBe('2 problems and 1 warning or note');
  });

  it('has words for every part and every reason that a reading can fail for', () => {
    for (const part of GAP_PARTS) {
      for (const code of GAP_CODES) {
        const words = describeGap({ part, code });
        expect(words).toMatch(/^[a-z][^()]* \([A-Za-z][^()]*\)$/);
        expect(words).not.toMatch(/undefined/);
      }
    }
  });

  it('says of a folder that was left alone for where it is kept that it was not looked at, and not that Windows refused it', () => {
    expect(describeGap({ part: 'startup', code: 'declined' })).toBe(
      'the programs that start with Windows (it is kept on another computer or drive, or reached through a link, so it was not looked at)',
    );
  });

  it('says why no check was made', () => {
    expect(describeNoCheck('off')).toMatch(/switched off.*Settings > Doctor/);
    expect(describeNoCheck('stopped')).toMatch(/stopped/);
    // The internet checks ask a Microsoft address, and are made only when the user switched them on: when they are not, it is said that nothing was sent.
    expect(describeNoCheck('internet-off')).toBe(
      'The internet checks are switched off, so nothing was sent and nothing was read. They can be switched on in Settings > Doctor.',
    );
  });

  property('is plain, whatever the findings, and never says what is not there', (random) => {
    const findings = random.list(0, 3, () => ({
      ...memoryFinding,
      severity: random.pick(['info', 'warning', 'problem'] as const),
      fixes: random.chance(0.5) ? ['f1'] : [],
    }));
    const said = describeDiagnosis(
      diagnosis({
        findings,
        proposals: random.chance(0.7) ? [closeChrome] : [],
        gaps: random.list(0, 2, () => ({
          part: random.pick(GAP_PARTS),
          code: random.pick(GAP_CODES),
        })),
      }),
    );
    for (const words of [said.text, said.note, said.speech]) {
      expect(words).not.toMatch(/undefined|NaN|null|\[object/);
      expect(words).not.toMatch(/[\p{Cc}\p{Cf}](?<!\n)/u);
    }
    expect(said.speech).not.toMatch(/%|\b(?:mem|cpu|prog)\./);
  });
});

describe('the words of a check of the network', () => {
  const offline: Finding = {
    id: 'net-offline',
    rule: 'net-offline',
    severity: 'problem',
    title: 'This PC is not connected to a network',
    summary:
      'No network adapter is connected. Wi-Fi is off or not joined to a network: turn it on, check that airplane mode is off, and pick your network in the Wi-Fi menu of the taskbar.',
    spoken: 'This PC is not connected to a network. Turn Wi-Fi on and pick your network.',
    evidence: ['net.adapters', 'net.verdict'],
    fixes: [],
  };
  const records = [
    {
      id: 'net.adapters',
      kind: 'network',
      label: 'Network adapters',
      value: 'Wi-Fi not connected',
      at: 1,
    },
    {
      id: 'net.verdict',
      kind: 'network',
      label: 'What Windows says of the connection',
      value: 'there is no connection',
      at: 1,
    },
    { id: 'net.proxy', kind: 'network', label: 'Proxy', value: 'none', at: 1 },
  ] as const;
  const network = (patch: Partial<Diagnosis> = {}): Diagnosis =>
    diagnosis({ findings: [offline], evidence: [...records], proposals: [], ...patch });

  it('is headed as a check of the network, and offers no fix', () => {
    expect(describeDiagnosis(network(), 'network').text).toBe(
      [
        'Network check: 1 problem.',
        '',
        '1. Problem: This PC is not connected to a network. No network adapter is connected. Wi-Fi is off or not joined to a network: turn it on, check that airplane mode is off, and pick your network in the Wi-Fi menu of the taskbar.',
        '   Evidence: net.adapters, net.verdict.',
        '',
        'Evidence:',
        '- net.adapters: Network adapters: Wi-Fi not connected',
        '- net.verdict: What Windows says of the connection: there is no connection',
        '- net.proxy: Proxy: none',
      ].join('\n'),
    );
  });

  it('says that nothing looks wrong, with what was looked at and not the figures of the PC', () => {
    const said = describeDiagnosis(
      network({
        findings: [],
        evidence: [
          ...records,
          { id: 'mem.used', kind: 'metric', label: 'Memory in use', value: '93%', at: 1 },
        ],
      }),
      'network',
    );
    expect(said.text.split('\n').slice(0, 6)).toEqual([
      'Network check: nothing looks wrong.',
      '',
      'Network adapters: Wi-Fi not connected.',
      'What Windows says of the connection: there is no connection.',
      'Proxy: none.',
      '',
    ]);
    expect(said.note).toBe('nothing looks wrong');
    expect(said.speech).toBe('Nothing looks wrong with the network right now.');
  });

  it('does not call a network fine that it could not read, and says about the network in speech', () => {
    const said = describeDiagnosis(
      network({
        findings: [],
        evidence: [],
        gaps: [{ part: 'network', code: 'timeout' }],
      }),
      'network',
    );
    expect(said.text).toBe(
      [
        'Network check: I could not read everything.',
        '',
        'Could not read: the network (it took too long).',
      ].join('\n'),
    );
    expect(said.speech).toBe('I could not read everything about the network.');
  });

  it('is said the same for a voice as the finding says it', () => {
    expect(describeDiagnosis(network(), 'network').speech).toBe(offline.spoken);
  });

  it('keeps the words of a check of the PC when no subject is given', () => {
    expect(describeDiagnosis(diagnosis()).text).toBe(describeDiagnosis(diagnosis(), 'pc').text);
    expect(describeDiagnosis(diagnosis()).text.startsWith('PC check: ')).toBe(true);
  });

  it('is headed as a check of the internet when it is one, with the records of the checks as the figures, and speaks of the connection', () => {
    const probe = {
      id: 'net.lookup',
      kind: 'probe',
      label: 'Looking up a Microsoft test name',
      value: 'found in 24 ms',
      at: 1,
    } as const;
    const said = describeDiagnosis(
      network({ findings: [], evidence: [...records, probe] }),
      'internet',
    );
    expect(said.text.split('\n').slice(0, 7)).toEqual([
      'Internet check: nothing looks wrong.',
      '',
      'Network adapters: Wi-Fi not connected.',
      'What Windows says of the connection: there is no connection.',
      'Proxy: none.',
      'Looking up a Microsoft test name: found in 24 ms.',
      '',
    ]);
    expect(said.speech).toBe('Nothing looks wrong with the internet connection right now.');
  });

  it('says what a check of the network did not look at: the internet itself, and how to have it looked at', () => {
    expect(describeNotTested(true)).toBe(
      'Not tested by this check: the internet itself. The tool test_internet tests it, when what the user says is about the connection.',
    );
    expect(describeNotTested(false)).toMatch(
      /^Not tested: the internet itself\. The internet checks are switched off; the user can switch them on in Settings > Doctor/,
    );
    expect(describeNotTested(false)).toContain('Nothing of the user is sent.');
  });
});

// DO-05: the log is the past, and evidence and no proof; an empty check says what it looked for and does not say that the PC is fine.
describe('the words of a check of the system log', () => {
  const shutdown: Finding = {
    id: 'ev-unexpected-shutdown',
    rule: 'ev-unexpected-shutdown',
    severity: 'warning',
    title: 'The PC shut down without warning',
    summary:
      'Windows recorded 1 time in the last 7 days that the PC did not shut down properly (the last 5 hours ago).',
    spoken: 'The PC shut down without warning once this week.',
    evidence: ['ev.shutdown'],
    fixes: [],
  };
  const records = [
    {
      id: 'ev.shutdown',
      kind: 'event',
      label: 'Unexpected shutdowns',
      value: '1 in the last 7 days, the last 5 hours ago (Kernel-Power 41: 1)',
      at: 1,
    },
    {
      id: 'ev.bugcheck',
      kind: 'event',
      label: 'Blue screens',
      value: 'none in the last 7 days',
      at: 1,
    },
  ] as const;
  const log = (patch: Partial<Diagnosis> = {}): Diagnosis =>
    diagnosis({ findings: [shutdown], evidence: [...records], proposals: [], ...patch });

  it('is headed as a check of the system log, and offers no fix', () => {
    expect(describeDiagnosis(log(), 'log').text).toBe(
      [
        'System log check: 1 warning or note.',
        '',
        '1. Warning: The PC shut down without warning. Windows recorded 1 time in the last 7 days that the PC did not shut down properly (the last 5 hours ago).',
        '   Evidence: ev.shutdown.',
        '',
        'Evidence:',
        '- ev.shutdown: Unexpected shutdowns: 1 in the last 7 days, the last 5 hours ago (Kernel-Power 41: 1)',
        '- ev.bugcheck: Blue screens: none in the last 7 days',
      ].join('\n'),
    );
    expect(describeDiagnosis(log(), 'log').speech).toBe(shutdown.spoken);
  });

  it('says that it found nothing that it recognises, in the past, and never that nothing looks wrong: a quiet log is not a PC that is fine', () => {
    const said = describeDiagnosis(log({ findings: [] }), 'log');
    expect(said.text.split('\n').slice(0, 5)).toEqual([
      'System log check: nothing that I recognise in the system log of the last 7 days.',
      '',
      'Unexpected shutdowns: 1 in the last 7 days, the last 5 hours ago (Kernel-Power 41: 1).',
      'Blue screens: none in the last 7 days.',
      '',
    ]);
    expect(said.note).toBe('nothing that I recognise in the system log of the last 7 days');
    expect(said.speech).toBe(
      'I found nothing that I recognise in the system log of the last 7 days. That is about the past, and I did not read the Application log.',
    );
    expect(said.text).not.toContain('nothing looks wrong');
    expect(said.speech).not.toContain('right now');
    expect(headlineOf(log({ findings: [] }), 'log')).toBe(
      'nothing that I recognise in the system log of the last 7 days',
    );
  });

  it('does not call a log quiet that it could not read, and says about the log in speech', () => {
    const said = describeDiagnosis(
      log({ findings: [], evidence: [], gaps: [{ part: 'system-log', code: 'denied' }] }),
      'log',
    );
    expect(said.text).toBe(
      [
        'System log check: I could not read everything.',
        '',
        'Could not read: the system log (Windows did not allow it).',
      ].join('\n'),
    );
    expect(said.speech).toBe('I could not read everything about the system log.');
    expect(said.note).toBe('could not read everything');
  });

  it('keeps the headline of the other checks when no subject is given', () => {
    expect(headlineOf(log({ findings: [] }))).toBe('nothing looks wrong');
    expect(headlineOf(log({ findings: [shutdown] }), 'log')).toBe('1 warning or note');
  });

  it('says what a check of the log did not read: the Application log, the Security log and the text of the records, and that a log is evidence and no proof', () => {
    const words = describeNotRead();
    expect(words).toMatch(/^Not read by this check: /);
    for (const part of ['Application log', 'Security log', 'text of the records', 'evidence']) {
      expect(words, part).toContain(part);
    }
    expect(words).toContain('not proof');
  });
});

// DO-08: what starts with Windows is advised on and never changed here; a list that was not read in full is never told as one that is clear.
describe('the words of a check of what starts with Windows', () => {
  const optional: Finding = {
    id: 'startup-optional',
    rule: 'startup-optional',
    severity: 'info',
    title: 'Spotify starts with Windows and does not need to',
    summary: 'You can stop this program from starting with Windows, and open it when you want it.',
    spoken:
      'Spotify starts with Windows and does not need to. You can turn that off in Task Manager.',
    evidence: ['su.optional', 'su.count'],
    fixes: [],
  };
  const records = [
    {
      id: 'su.count',
      kind: 'startup',
      label: 'Programs that start with Windows',
      value: '3 entries: 3 on, 0 off',
      at: 1,
    },
    {
      id: 'su.on',
      kind: 'startup',
      label: 'What starts with Windows now',
      value: 'Spotify, OneDrive, SecurityHealthSystray',
      at: 1,
    },
  ] as const;
  const startup = (patch: Partial<Diagnosis> = {}): Diagnosis =>
    diagnosis({ findings: [optional], evidence: [...records], proposals: [], ...patch });

  it('is headed as a check of what starts with Windows, and offers no fix', () => {
    expect(describeDiagnosis(startup(), 'startup').text).toBe(
      [
        'Startup check: 1 warning or note.',
        '',
        '1. Note: Spotify starts with Windows and does not need to. You can stop this program from starting with Windows, and open it when you want it.',
        '   Evidence: su.optional, su.count.',
        '',
        'Evidence:',
        '- su.count: Programs that start with Windows: 3 entries: 3 on, 0 off',
        '- su.on: What starts with Windows now: Spotify, OneDrive, SecurityHealthSystray',
      ].join('\n'),
    );
    expect(describeDiagnosis(startup(), 'startup').speech).toBe(optional.spoken);
  });

  it('says that it found nothing to suggest turning off, with what it looked at, and never that nothing looks wrong', () => {
    const said = describeDiagnosis(startup({ findings: [] }), 'startup');
    expect(said.text.split('\n').slice(0, 5)).toEqual([
      'Startup check: nothing that I would suggest turning off.',
      '',
      'Programs that start with Windows: 3 entries: 3 on, 0 off.',
      'What starts with Windows now: Spotify, OneDrive, SecurityHealthSystray.',
      '',
    ]);
    expect(said.note).toBe('nothing that I would suggest turning off');
    expect(said.speech).toBe(
      'I found nothing among what starts with Windows that I would suggest turning off. I read only the startup lists and the Startup folders.',
    );
    expect(said.text).not.toContain('nothing looks wrong');
    expect(headlineOf(startup({ findings: [] }), 'startup')).toBe(
      'nothing that I would suggest turning off',
    );
  });

  it('does not call a list clear that it could not read in full, and says about what starts with Windows in speech', () => {
    const said = describeDiagnosis(
      startup({
        findings: [],
        evidence: [],
        gaps: [
          { part: 'startup', code: 'denied' },
          { part: 'startup', code: 'partial' },
        ],
      }),
      'startup',
    );
    expect(said.text).toBe(
      [
        'Startup check: I could not read everything.',
        '',
        'Could not read: the programs that start with Windows (Windows did not allow it); the programs that start with Windows (only part of it could be read).',
      ].join('\n'),
    );
    expect(said.speech).toBe('I could not read everything about what starts with Windows.');
    expect(said.note).toBe('could not read everything');
  });

  it('keeps the headline of the other checks when no subject is given', () => {
    expect(headlineOf(startup({ findings: [] }))).toBe('nothing looks wrong');
    expect(headlineOf(startup(), 'startup')).toBe('1 warning or note');
  });

  it('says what a check of what starts with Windows did not read: scheduled tasks, services, Store apps, policies and other accounts, and that what is not listed may still start', () => {
    const words = describeNotReadStartup();
    expect(words).toMatch(/^Not read by this check: /);
    for (const part of [
      'scheduled tasks',
      'services',
      'Microsoft Store',
      'policy',
      'other accounts',
      'may still start',
    ]) {
      expect(words, part).toContain(part);
    }
    expect(words).not.toContain('nothing starts');
  });
});

describe('the words of a fix that was refused', () => {
  it.each(APPLY_REFUSALS)('says for %s that nothing is changed, or what to do', (refusal) => {
    const words = describeRefusal(refusal);
    expect(words).toMatch(/^[A-Z].*\.$/);
    expect(words).not.toMatch(/undefined/);
    if (refusal !== 'unknown' && refusal !== 'expired' && refusal !== 'not-offered') {
      expect(words).toMatch(/nothing was changed/i);
    } else {
      expect(words).toMatch(/Check (?:the PC|it) again/);
    }
  });

  it('says whether an offer was tried or was voided, and in no other way for another one', () => {
    for (const status of PROPOSAL_STATUSES) {
      const words = describeRefusal('not-offered', status);
      if (status === 'applied' || status === 'failed' || status === 'unknown') {
        expect(words, status).toMatch(/already tried/);
      } else {
        expect(words, status).toMatch(/not offered any more/);
      }
    }
  });
});

describe('the words of a fix that was applied', () => {
  const view = (status: ProposalView['status']): ProposalView => ({ ...closeChrome, status });
  const fix = (patch: Partial<AppliedFix>): AppliedFix => ({
    proposal: view('applied'),
    completion: 'confirmed',
    verify: {
      completion: 'confirmed',
      outcome: 'improved',
      metric: 'memory-used-percent',
      before: 93,
      after: 32,
      guard: null,
    },
    partly: false,
    followUp: null,
    ...patch,
  });

  it('says that it was done and what the figures did, in the figures that were measured', () => {
    const said = describeApplied(fix({}));
    expect(said.text).toBe('Close chrome: done.\nMemory in use went from 93% to 32%.');
    expect(said.note).toBe('done. Memory in use went from 93% to 32%.');
  });

  it('says that more of a program may still be running when it has more processes than were asked to close', () => {
    expect(describeApplied(fix({ uncovered: true })).text).toBe(
      'Close chrome: done.\nIt has more processes than Beekeeper closes at once, so some of them may still be running.\nMemory in use went from 93% to 32%.',
    );
  });

  it('says that it had already ended, and that no figure is credited to it', () => {
    const said = describeApplied(
      fix({
        completion: 'already',
        verify: {
          completion: 'already',
          outcome: 'inconclusive',
          metric: 'memory-used-percent',
          before: 93,
          after: null,
          guard: null,
        },
      }),
    );
    expect(said.text).toBe(
      'Close chrome: it had already ended, so there was nothing to do.\nIt had already ended before I tried, so I cannot say that closing it helped.',
    );
    expect(said.note).toBe('it had already ended');
  });

  it('says that it did not work, and offers what follows from it as a thing for the user to decide', () => {
    const forced: ProposalView = {
      ...closeChrome,
      id: 'f2',
      kind: 'force-close-app',
      title: 'Force chrome to close',
      preview: [
        'Asking chrome to close did not work.',
        'Anything in it that is not saved is lost.',
      ],
    };
    const said = describeApplied(
      fix({
        completion: 'not-confirmed',
        proposal: view('failed'),
        followUp: forced,
        verify: {
          completion: 'not-confirmed',
          outcome: 'inconclusive',
          metric: 'memory-used-percent',
          before: 93,
          after: null,
          guard: null,
        },
      }),
    );
    expect(said.text).toBe(
      [
        'Close chrome: it did not work. The program is still running.',
        'It did not end, so there is nothing to compare.',
        'A fix is offered for it now: f2: Force chrome to close. Asking chrome to close did not work. Anything in it that is not saved is lost. It is for the user to decide.',
      ].join('\n'),
    );
    expect(said.note).toBe('it did not work');
  });

  it('says that a fix that was cut off may be done in part, and that it is not tried again', () => {
    const said = describeApplied(fix({ partly: true, completion: 'unknown', verify: null }));
    expect(said.text).toMatch(/may have been done in part\. It was not tried again\./);
    expect(said.note).toBe('cut off: it may be done in part');
  });

  // c-win F2, c-cor F1 (P1): some of the processes of the program ended and some did not: that is known, and it is no "it did not work" and no "nothing was changed".
  it('says that part of a program closed and the rest is still running, and not that it did not work', () => {
    const said = describeApplied(
      fix({
        completion: 'not-confirmed',
        someEnded: true,
        proposal: view('failed'),
        verify: null,
      }),
    );
    expect(said.text).toBe('Close chrome: part of it closed, but it is still running.');
    expect(said.note).toBe('part of it closed, but it is still running');
    expect(said.text).not.toMatch(/did not work|nothing was changed/);
  });
});

// DO-08: what is said of an entry that was turned off promises only what was verified. Not "it no longer starts" (another entry or another way of starting may start the same program),
// not "it keeps running" (nothing measured it), and nothing about the speed of the next sign-in.
describe('the words of a startup entry that was turned off', () => {
  const turnOff: ProposalView = {
    id: 'f1',
    kind: 'disable-startup',
    title: 'Turn off Spotify when Windows starts',
    preview: ['Turns off the entry of Spotify in your startup list.'],
    evidence: ['su.optional'],
    status: 'applied',
  };
  const startupFix = (patch: Partial<AppliedFix>): AppliedFix => ({
    proposal: turnOff,
    completion: 'confirmed',
    verify: null,
    partly: false,
    followUp: null,
    ...patch,
  });
  const BACK = 'To turn it back on: Task Manager > Startup apps, or Settings > Apps > Startup.';

  it('says that the entry is turned off, what that is not, and how to turn it back on, without a word of what was measured', () => {
    const said = describeApplied(startupFix({}));
    expect(said.text).toBe(
      `Turn off Spotify when Windows starts: done. That entry of your startup list is turned off, so Windows will not start it from there when you sign in. It does not close the program if it is open now, and nothing was deleted. Another entry or another way of starting may still start it, and I cannot measure what this does to the next sign-in. ${BACK}`,
    );
    expect(said.note).toBe('the entry is turned off');
    expect(said.text).not.toMatch(/no longer starts|will not start\.|keeps running|faster/i);
  });

  it('says that it was off already and that nothing was done', () => {
    const said = describeApplied(startupFix({ completion: 'already' }));
    expect(said.text).toBe(
      'Turn off Spotify when Windows starts: that entry was already turned off, so there was nothing to do.',
    );
    expect(said.note).toBe('it was already turned off');
  });

  it('says that it did not work when the entry does not read as off, and where to turn it off by hand', () => {
    const said = describeApplied(
      startupFix({ completion: 'not-confirmed', proposal: { ...turnOff, status: 'failed' } }),
    );
    expect(said.text).toBe(
      'Turn off Spotify when Windows starts: it did not work. I tried, but the entry still reads as on. Nothing was deleted. You can turn it off yourself: Task Manager > Startup apps, or Settings > Apps > Startup.',
    );
    expect(said.note).toBe('it did not work, the entry still reads as on');
  });

  it('says that it does not know whether the entry was turned off when it was cut off, and where to look', () => {
    const said = describeApplied(
      startupFix({
        partly: true,
        completion: 'unknown',
        proposal: { ...turnOff, status: 'unknown' },
      }),
    );
    expect(said.text).toBe(
      'Turn off Spotify when Windows starts: it was cut off, or its end could not be read, so I do not know whether the entry was turned off. It was not tried again. Look in Task Manager > Startup apps, or in Settings > Apps > Startup, to see how it stands.',
    );
    expect(said.note).toBe('cut off, not known whether it was turned off');
  });

  it('never says what a program that was closed would say', () => {
    for (const patch of [
      {},
      { completion: 'already' as const },
      { completion: 'not-confirmed' as const },
      { partly: true, completion: 'unknown' as const },
    ]) {
      expect(describeApplied(startupFix(patch)).text, JSON.stringify(patch)).not.toMatch(
        /still running|is still running|closed|ended/,
      );
    }
  });
});

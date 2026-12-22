import { describe, expect, it } from 'vitest';
import { EvidenceBook } from '@shared/hive/doctor/evidence';
import { WATCHED_PROVIDERS, watchedEvent, type EventLevel } from '@shared/hive/doctor/events';
import { RULES, type Finding } from '@shared/hive/doctor/findings';
import type { EventGroup, EventsReading } from '@shared/hive/doctor/readings';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { analyzeEvents } from '@main/hive/doctor/eventlog';
import { property, type Random } from '../../../support/property';
import { eventGroup as group, eventsOf as reading, START } from './support';

const HOUR = 3_600_000;
const POWER = 'Microsoft-Windows-Kernel-Power';
const WHEA = 'Microsoft-Windows-WHEA-Logger';
const BUGCHECK = 'Microsoft-Windows-WER-SystemErrorReporting';

/** What a rule gives: a finding that has no fixes yet (the service adds the ones that were offered, and the log has none). */
type Found = Omit<Finding, 'fixes'>;

function run(events: EventsReading | null) {
  const book = new EvidenceBook();
  const outputs = analyzeEvents({ events, book });
  return { book, outputs, findings: outputs.map((output) => output.finding) };
}

const only = (findings: Found[], rule: string): Found => {
  const found = findings.find((finding) => finding.rule === rule);
  if (found === undefined) throw new Error(`no finding for ${rule}`);
  return found;
};

const rulesOf = (findings: Found[]): string[] => findings.map((finding) => finding.rule).sort();

const AREA_RECORDS = [
  'ev.bugcheck',
  'ev.corrected',
  'ev.disk',
  'ev.display',
  'ev.hardware',
  'ev.memory',
  'ev.retries',
  'ev.shutdown',
  'ev.throttle',
  'ev.update',
];

describe('a system log with nothing that the table names', () => {
  it('has no finding and says, for every area that it looked at, that there was none: a quiet log is a thing that was seen', () => {
    const { findings, book, outputs } = run(reading([]));
    expect(findings).toEqual([]);
    expect(outputs.every((output) => output.drafts.length === 0)).toBe(true);
    expect(
      book
        .records()
        .map((record) => record.id)
        .sort(),
    ).toEqual(AREA_RECORDS);
    for (const record of book.records()) {
      expect(record.kind).toBe('event');
      expect(record.value).toBe('none in the last 7 days');
      expect(record.at).toBe(START);
    }
  });

  it('says nothing, and records nothing, when the log could not be read at all', () => {
    const none = run(null);
    expect(none.outputs).toEqual([]);
    expect(none.book.size).toBe(0);
  });

  it('is not told by what the table does not name: another provider, another id, or a level that the pair does not take', () => {
    const { findings, book } = run(
      reading([
        group('DistributedCOM', 10016, 'error', 500),
        group('Some Vendor Driver', 41, 'critical', 50),
        group(POWER, 6008, 'critical', 50),
        // The id is the right one, the level is not: not an unexpected shutdown.
        group(POWER, 41, 'warning', 50),
        group('EventLog', 6008, 'critical', 50),
      ]),
    );
    expect(findings).toEqual([]);
    expect(book.get('ev.shutdown')?.value).toBe('none in the last 7 days');
  });
});

describe('an unexpected shutdown', () => {
  it('counts incidents and not records: the two kinds of record of one shutdown are one, and the bigger of the two series is the count', () => {
    const three = run(
      reading([group(POWER, 41, 'critical', 3), group('EventLog', 6008, 'error', 2)]),
    );
    expect(only(three.findings, 'ev-unexpected-shutdown')).toMatchObject({
      severity: 'problem',
      evidence: ['ev.shutdown'],
    });
    // Two and two are two incidents, and not four: a warning, and no problem.
    const two = run(
      reading([group(POWER, 41, 'critical', 2), group('EventLog', 6008, 'error', 2)]),
    );
    expect(only(two.findings, 'ev-unexpected-shutdown').severity).toBe('warning');
    expect(only(two.findings, 'ev-unexpected-shutdown').summary).toContain('2 times');
  });

  it('is a warning at one and a problem at three, whichever of the two series says it', () => {
    const at = (power: number, log: number) =>
      run(
        reading([
          ...(power === 0 ? [] : [group(POWER, 41, 'critical', power)]),
          ...(log === 0 ? [] : [group('EventLog', 6008, 'error', log)]),
        ]),
      ).findings;
    expect(at(0, 0)).toEqual([]);
    expect(only(at(1, 0), 'ev-unexpected-shutdown').severity).toBe('warning');
    expect(only(at(0, 1), 'ev-unexpected-shutdown').severity).toBe('warning');
    expect(only(at(0, 2), 'ev-unexpected-shutdown').severity).toBe('warning');
    expect(only(at(0, 3), 'ev-unexpected-shutdown').severity).toBe('problem');
    expect(only(at(3, 1), 'ev-unexpected-shutdown').severity).toBe('problem');
    expect(THRESHOLDS.events.shutdown).toEqual({ warn: 1, problem: 3 });
  });

  it('says how many, when the last was, that it does not say why, and what to look at, in words that are the doctor`s own', () => {
    const { findings, book } = run(reading([group(POWER, 41, 'critical', 1)]));
    const finding = only(findings, 'ev-unexpected-shutdown');
    expect(finding.title).toBe('The PC shut down without warning');
    expect(finding.summary).toContain('1 time in the last 7 days');
    expect(finding.summary).toContain('5 hours ago');
    expect(finding.summary).toMatch(/power cut|power button/);
    expect(finding.summary).toMatch(/does not say which|not say why/);
    expect(finding.spoken).toBe('The PC shut down without warning once this week.');
    expect(book.get('ev.shutdown')?.value).toBe(
      '1 in the last 7 days, the last 5 hours ago (Kernel-Power 41: 1)',
    );
  });

  it('says "at least" when a query reached its limit, in the finding and in the record', () => {
    const { findings, book } = run(
      reading([
        group(POWER, 41, 'critical', 1000, { cut: true }),
        group('EventLog', 6008, 'error', 4),
      ]),
    );
    expect(only(findings, 'ev-unexpected-shutdown').summary).toContain('at least 1000 times');
    expect(book.get('ev.shutdown')?.value).toMatch(/^at least 1000 in the last 7 days/);
  });
});

describe('a blue screen', () => {
  it('is a problem at the first, says the stop code and what it usually comes from, in our words and not those of the log', () => {
    const { findings, book } = run(
      reading([group(BUGCHECK, 1001, 'error', 1, { code: '0x00000133' })]),
    );
    const finding = only(findings, 'ev-bugcheck');
    expect(finding.severity).toBe('problem');
    expect(finding.title).toBe('Windows stopped with a blue screen');
    expect(finding.summary).toContain('0x00000133');
    expect(finding.summary).toContain('DPC_WATCHDOG_VIOLATION');
    expect(finding.summary).toContain('A driver took too long');
    expect(finding.summary).toContain('Update the drivers');
    expect(finding.evidence).toEqual(['ev.bugcheck']);
    expect(book.get('ev.bugcheck')?.value).toBe(
      '1 blue screen in the last 7 days, the last 5 hours ago (stop code 0x00000133)',
    );
  });

  it('tells every code that it knows, the one that came most often first, and says that it has no words for one that it does not know', () => {
    const { findings, book } = run(
      reading([
        group(BUGCHECK, 1001, 'error', 1, { code: '0x0000000a', lastAt: START - 3 * HOUR }),
        group(BUGCHECK, 1001, 'error', 4, { code: '0x00000124', lastAt: START - 48 * HOUR }),
        group(BUGCHECK, 1001, 'error', 1, { code: '0x00000999', lastAt: START - 1 * HOUR }),
      ]),
    );
    const finding = only(findings, 'ev-bugcheck');
    expect(finding.title).toBe('Windows stopped with a blue screen 6 times');
    const summary = finding.summary;
    expect(summary.indexOf('WHEA_UNCORRECTABLE_ERROR')).toBeGreaterThan(-1);
    expect(summary.indexOf('WHEA_UNCORRECTABLE_ERROR')).toBeLessThan(
      summary.indexOf('IRQL_NOT_LESS_OR_EQUAL'),
    );
    expect(summary).toContain('I have no words for the stop code 0x00000999');
    // The last one is the one of an hour ago, whatever the code.
    expect(summary).toContain('1 hour ago');
    expect(book.get('ev.bugcheck')?.value).toContain('0x00000124');
  });

  it('is told when no code was written: it is still a blue screen', () => {
    const { findings } = run(reading([group(BUGCHECK, 1001, 'error', 2, { code: null })]));
    const finding = only(findings, 'ev-bugcheck');
    expect(finding.summary).toContain('2 times');
    expect(finding.summary).toContain('No stop code was written');
  });

  it('says nothing that a record wrote when the code is no hex code, even from a reading that was not held to the shape: it is a blue screen with no code', () => {
    const { findings, book } = run(
      reading([group(BUGCHECK, 1001, 'error', 1, { code: 'C:\\Users\\ana\\secret.dmp' })]),
    );
    const finding = only(findings, 'ev-bugcheck');
    expect(finding.summary).toContain('No stop code was written');
    expect(JSON.stringify([findings, book.records()])).not.toContain('secret');
  });
});

describe('a drive that logged errors, and one that retried', () => {
  it('is a problem at the first sign that a drive is failing, and says which signs, so that the user backs up first', () => {
    const one = run(reading([group('disk', 7, 'error', 1)]));
    const finding = only(one.findings, 'ev-disk-failing');
    expect(finding).toMatchObject({ severity: 'problem', evidence: ['ev.disk'] });
    expect(finding.summary).toContain('a bad block');
    expect(finding.summary).toMatch(/Back up your files/);
    const all = run(
      reading([
        group('Ntfs', 55, 'error'),
        group('disk', 51, 'warning'),
        group('disk', 52, 'warning'),
        group('disk', 11, 'error'),
        group('disk', 7, 'error'),
      ]),
    );
    // Each sign once, in one order whatever the order of the groups, as a list that ends in "and".
    expect(only(all.findings, 'ev-disk-failing').summary).toContain(
      ' of a bad block, a controller error, a failure that the drive predicts, a read or write of the drive that failed and a damaged file system (the last',
    );
    expect(all.book.get('ev.disk')?.value).toContain('5 reports');
  });

  it('is a note at three retries, a warning on three days or at twenty, and nothing at two: a retry or two is a cable or a sleep', () => {
    const retries = (count: number, days = 1) =>
      run(reading([group('disk', 153, 'warning', count, { days })])).findings;
    expect(retries(2)).toEqual([]);
    expect(only(retries(3), 'ev-disk-retries').severity).toBe('info');
    expect(only(retries(19), 'ev-disk-retries').severity).toBe('info');
    expect(only(retries(20), 'ev-disk-retries').severity).toBe('warning');
    expect(only(retries(3, 2), 'ev-disk-retries').severity).toBe('info');
    expect(only(retries(3, 3), 'ev-disk-retries').severity).toBe('warning');
    expect(THRESHOLDS.events.retries).toEqual({ note: 3, warnDays: 3, warnCount: 20 });
  });

  it('adds up the retries of every kind (a repeated one, and a reset by the storage driver of either kind), and the days are the most that any of them has', () => {
    const { findings, book } = run(
      reading([
        group('disk', 153, 'warning', 2, { days: 2 }),
        group('storahci', 129, 'warning', 1, { days: 3 }),
        group('stornvme', 129, 'warning', 1, { days: 1 }),
      ]),
    );
    const finding = only(findings, 'ev-disk-retries');
    expect(finding.severity).toBe('warning');
    expect(finding.summary).toContain('4 times');
    expect(book.get('ev.retries')?.value).toContain('4 reports');
    expect(rulesOf(findings)).toEqual(['ev-disk-retries']);
  });

  it('goes by the days of the kind that has the most and not by all of them added: three kinds of retry on one day are one day of retries', () => {
    const { findings } = run(
      reading([
        group('disk', 153, 'warning', 1, { days: 1 }),
        group('storahci', 129, 'warning', 1, { days: 1 }),
        group('stornvme', 129, 'warning', 1, { days: 1 }),
      ]),
    );
    expect(only(findings, 'ev-disk-retries').severity).toBe('info');
  });

  // c-win F2 (P1): event 15 is "the device is not ready for access yet" (a boot, a card reader, an optical drive) and no retry, and event 51 is an error during a paging operation, which is
  // what a failing drive or a cable does: it belongs with the signs of a failing drive.
  it('counts an error during paging (disk 51) with the signs of a failing drive, and not among the retries; a drive that is not ready yet (disk 15) is nothing at all', () => {
    const paging = run(reading([group('disk', 51, 'warning', 1)]));
    const finding = only(paging.findings, 'ev-disk-failing');
    expect(finding.severity).toBe('problem');
    expect(finding.summary).toContain('a read or write of the drive that failed');
    // c-win 005623 F1: a paging operation is any read or write through memory, not proof of the paging file.
    expect(finding.summary).not.toContain('paging file');
    expect(finding.summary).toMatch(/Back up your files/);
    expect(rulesOf(paging.findings)).toEqual(['ev-disk-failing']);
    expect(paging.book.get('ev.retries')?.value).toBe('none in the last 7 days');

    const notReady = run(reading([group('disk', 15, 'warning', 400, { days: 7 })]));
    expect(notReady.findings).toEqual([]);
    expect(notReady.book.get('ev.retries')?.value).toBe('none in the last 7 days');
    expect(notReady.book.get('ev.disk')?.value).toBe('none in the last 7 days');
  });
});

describe('an error of the hardware', () => {
  it('is a problem at the first that was not corrected, whatever its id, and the level says it', () => {
    for (const level of ['critical', 'error'] as const) {
      const { findings } = run(reading([group(WHEA, 18, level, 1)]));
      expect(only(findings, 'ev-hardware-errors')).toMatchObject({
        severity: 'problem',
        evidence: ['ev.hardware'],
      });
      expect(rulesOf(findings)).toEqual(['ev-hardware-errors']);
    }
  });

  it('is a note, and only a note, for the errors that the hardware corrected, and only from five of them', () => {
    const corrected = (count: number) =>
      run(reading([group(WHEA, 17, 'warning', count), group(WHEA, 19, 'warning', 0)])).findings;
    expect(corrected(4)).toEqual([]);
    expect(only(corrected(5), 'ev-hardware-corrected')).toMatchObject({
      severity: 'info',
      evidence: ['ev.corrected'],
    });
    expect(only(corrected(5000), 'ev-hardware-corrected').severity).toBe('info');
    expect(THRESHOLDS.events.corrected.note).toBe(5);
  });

  it('keeps the two apart: one that was not corrected is no corrected one, and the other way round', () => {
    const { findings, book } = run(
      reading([group(WHEA, 18, 'error', 1), group(WHEA, 17, 'warning', 7)]),
    );
    expect(rulesOf(findings)).toEqual(['ev-hardware-corrected', 'ev-hardware-errors']);
    expect(book.get('ev.hardware')?.value).toContain('1 report');
    expect(book.get('ev.corrected')?.value).toContain('7 reports');
  });
});

describe('the other things that the system log says', () => {
  it('resets of the graphics driver: a warning at three', () => {
    const resets = (count: number) =>
      run(reading([group('Display', 4101, 'warning', count)])).findings;
    expect(resets(2)).toEqual([]);
    expect(only(resets(3), 'ev-display-reset')).toMatchObject({
      severity: 'warning',
      evidence: ['ev.display'],
    });
    expect(only(resets(3), 'ev-display-reset').summary).toContain('3 times');
  });

  it('a Windows that ran short of virtual memory: a warning at the first, and the words say that it is no RAM', () => {
    const { findings } = run(
      reading([group('Microsoft-Windows-Resource-Exhaustion-Detector', 2004, 'warning', 1)]),
    );
    const finding = only(findings, 'ev-low-memory');
    expect(finding).toMatchObject({ severity: 'warning', evidence: ['ev.memory'] });
    expect(finding.summary).toMatch(/memory and the paging file/);
  });

  it('a processor held back by its firmware: a note when it was on two days, and not for the many reports of one', () => {
    const throttled = (count: number, days: number) =>
      run(
        reading([
          group('Microsoft-Windows-Kernel-Processor-Power', 37, 'warning', count, { days }),
        ]),
      ).findings;
    expect(throttled(400, 1)).toEqual([]);
    expect(only(throttled(2, 2), 'ev-cpu-limited')).toMatchObject({
      severity: 'info',
      evidence: ['ev.throttle'],
    });
    expect(only(throttled(2, 2), 'ev-cpu-limited').summary).toMatch(/normal power management/);
    expect(THRESHOLDS.events.throttle.noteDays).toBe(2);
  });

  it('Windows updates that failed: a note at two', () => {
    const failed = (count: number) =>
      run(reading([group('Microsoft-Windows-WindowsUpdateClient', 20, 'error', count)])).findings;
    expect(failed(1)).toEqual([]);
    expect(only(failed(2), 'ev-update-failing')).toMatchObject({
      severity: 'info',
      evidence: ['ev.update'],
    });
  });

  it('says nothing of an area, and records nothing of it, when a provider that feeds it could not be read: what it would have said is not known', () => {
    const { findings, book } = run(
      reading([group('Display', 4101, 'warning', 9)], {
        unread: ['disk'],
        gaps: [{ part: 'system-log', code: 'denied' }],
      }),
    );
    // The drive areas have no record: they are not "none".
    expect(book.has('ev.disk')).toBe(false);
    expect(book.has('ev.retries')).toBe(false);
    // Everything that was read is told.
    expect(only(findings, 'ev-display-reset').severity).toBe('warning');
    expect(book.get('ev.display')?.value).toContain('9 resets');
    expect(book.get('ev.shutdown')?.value).toBe('none in the last 7 days');
  });
});

// c-cor F1 (P1) of 211456: a log that is slow (the helper gives up after its time and names the providers that it did not reach) dropped a counted bad block or a counted unexpected
// shutdown because a sibling provider of the area was not read. What was counted is true whatever the sibling says: it is told, as "at least", with the provider that was not read named. Only
// the words "none" need every provider.
describe('a provider that was not read', () => {
  const slow = { gaps: [{ part: 'system-log' as const, code: 'timeout' as const }] };

  it('does not hide what a sibling provider counted: a bad block that was read is told, as at least, with the provider that was not read named', () => {
    const { findings, book } = run(
      reading([group('disk', 7, 'error', 1)], { unread: ['Ntfs'], ...slow }),
    );
    const finding = only(findings, 'ev-disk-failing');
    expect(finding).toMatchObject({ severity: 'problem', evidence: ['ev.disk'] });
    expect(finding.summary).toContain('at least 1 report');
    expect(finding.summary).toContain('a bad block');
    expect(finding.summary).toMatch(/Back up your files/);
    expect(finding.summary).toContain('Ntfs');
    expect(finding.summary).toMatch(/could not be read, so there may be more/);
    expect(book.get('ev.disk')?.value).toMatch(/^at least 1 report in the last 7 days/);
    expect(book.get('ev.disk')?.value).toContain('Ntfs');
  });

  it('does the same for the two series of one shutdown: the one that was read is told, and the one that was not read is named', () => {
    const { findings, book } = run(
      reading([group(POWER, 41, 'critical', 2)], { unread: ['EventLog'], ...slow }),
    );
    const finding = only(findings, 'ev-unexpected-shutdown');
    expect(finding.severity).toBe('warning');
    expect(finding.summary).toContain('at least 2 times');
    expect(finding.summary).toContain('EventLog');
    expect(finding.spoken).toContain('at least twice');
    expect(book.get('ev.shutdown')?.value).toMatch(/^at least 2 in the last 7 days/);
    expect(book.get('ev.shutdown')?.value).toContain('EventLog');
  });

  it('still never says "none" for an area that a provider was not read for, and says it for the areas that were read in full', () => {
    const { findings, book } = run(
      reading([group(POWER, 41, 'critical', 1)], { unread: ['disk', 'Ntfs'], ...slow }),
    );
    expect(rulesOf(findings)).toEqual(['ev-unexpected-shutdown']);
    expect(book.has('ev.disk')).toBe(false);
    expect(book.has('ev.retries')).toBe(false);
    expect(book.get('ev.display')?.value).toBe('none in the last 7 days');
    // The shutdown that was read in full is not told as a part.
    expect(only(findings, 'ev-unexpected-shutdown').summary).not.toContain('could not be read');
  });

  it('applies the thresholds to what was read, as a lower bound: a count that is already enough is told, and one that is not enough is not made one', () => {
    const retries = (count: number) =>
      run(
        reading([group('disk', 153, 'warning', count, { days: 1 })], {
          unread: ['storahci'],
          ...slow,
        }),
      ).findings;
    expect(retries(2)).toEqual([]);
    expect(only(retries(3), 'ev-disk-retries').summary).toContain('at least 3 times');
  });

  it('names the provider that was not read as the table calls it, without the prefix that most of them have, and never says the full name', () => {
    const { findings, book } = run(
      reading([group('EventLog', 6008, 'error', 2)], { unread: [POWER], ...slow }),
    );
    const finding = only(findings, 'ev-unexpected-shutdown');
    expect(finding.summary).toContain('The records of Kernel-Power could not be read');
    expect(book.get('ev.shutdown')?.value).toContain('not read: Kernel-Power');
    expect(JSON.stringify([findings, book.records()])).not.toContain('Microsoft-Windows-');
  });

  it('names every provider of an area that was not read, in the finding and in the record of each area that it feeds', () => {
    const { findings, book } = run(
      reading([group('disk', 7, 'error', 1), group('stornvme', 129, 'warning', 5, { days: 2 })], {
        unread: ['Ntfs', 'storahci'],
        ...slow,
      }),
    );
    expect(only(findings, 'ev-disk-failing').summary).toContain(
      'The records of Ntfs could not be read',
    );
    const retries = only(findings, 'ev-disk-retries');
    expect(retries.summary).toContain('at least 5 times');
    expect(retries.summary).toContain('The records of storahci could not be read');
    expect(book.get('ev.retries')?.value).toContain('not read: storahci');
    const both = run(
      reading([group('disk', 153, 'warning', 3, { days: 1 })], {
        unread: ['storahci', 'stornvme'],
        ...slow,
      }),
    );
    expect(only(both.findings, 'ev-disk-retries').summary).toContain(
      'The records of storahci and stornvme could not be read',
    );
    expect(both.book.get('ev.retries')?.value).toContain('not read: storahci and stornvme');
  });
});

describe('a count that the query cut off', () => {
  // c-cor F2 (P2) of 211456: the summary and the spoken line said "at least" and the title (which the timeline note uses) said the number as if it were exact.
  it('says at least in the title of the blue screens, as the summary and the spoken line do', () => {
    const cut = run(
      reading([group(BUGCHECK, 1001, 'error', 1000, { cut: true, code: '0x00000133' })]),
    );
    expect(only(cut.findings, 'ev-bugcheck').title).toBe(
      'Windows stopped with a blue screen at least 1000 times',
    );
    const exact = run(reading([group(BUGCHECK, 1001, 'error', 4, { code: '0x00000133' })]));
    expect(only(exact.findings, 'ev-bugcheck').title).toBe(
      'Windows stopped with a blue screen 4 times',
    );
    const once = run(reading([group(BUGCHECK, 1001, 'error', 1)]));
    expect(only(once.findings, 'ev-bugcheck').title).toBe('Windows stopped with a blue screen');
    // A single record that the query says it was cut at is "at least" one, whatever the limit was.
    const onceCut = run(reading([group(BUGCHECK, 1001, 'error', 1, { cut: true })]));
    expect(only(onceCut.findings, 'ev-bugcheck').title).toBe(
      'Windows stopped with a blue screen at least 1 time',
    );
  });
});

describe('what the rules hold to, whatever the log says', () => {
  it('has a rule of the list for every finding, each citing records that are in the book, with a title and the words for a voice', () => {
    const every: EventGroup[] = WATCHED_PROVIDERS.flatMap((watched) =>
      watched.events.flatMap((event) =>
        event.levels.map((level) =>
          group(watched.provider, event.id, level, 50, {
            days: 5,
            code: event.stopCode === true ? '0x00000133' : null,
          }),
        ),
      ),
    );
    const { findings, book } = run(reading(every));
    expect(rulesOf(findings)).toEqual(
      [
        'ev-bugcheck',
        'ev-cpu-limited',
        'ev-disk-failing',
        'ev-disk-retries',
        'ev-display-reset',
        'ev-hardware-corrected',
        'ev-hardware-errors',
        'ev-low-memory',
        'ev-unexpected-shutdown',
        'ev-update-failing',
      ].sort(),
    );
    for (const rule of rulesOf(findings)) expect(RULES).toContain(rule);
    for (const finding of findings) {
      expect(finding.id).toBe(finding.rule);
      expect(finding.title.length).toBeGreaterThan(8);
      expect(finding.summary.length).toBeGreaterThan(40);
      expect(finding.spoken.length).toBeGreaterThan(10);
      expect(finding.evidence.length).toBeGreaterThan(0);
      for (const id of finding.evidence) expect(book.has(id), id).toBe(true);
    }
  });

  it('never says a word that the log wrote: the findings and the records are made of the table, numbers and the ages', () => {
    const { findings, book } = run(
      reading([
        group(POWER, 41, 'critical', 3),
        group(BUGCHECK, 1001, 'error', 1, { code: '0x00000133' }),
        group('disk', 7, 'error', 2),
      ]),
    );
    const said = JSON.stringify([findings, book.records()]);
    // The only names of providers in the words are the ones that the table has, in the records.
    expect(said).not.toMatch(/C:\\|\\Device|Harddisk|MEMORY\.DMP|Report Id/);
  });

  property(
    'never throws, whatever the groups are, and every finding cites what is in the book, once each',
    (random: Random) => {
      const providers = [...WATCHED_PROVIDERS.map((watched) => watched.provider), 'nobody', ''];
      const levels = ['critical', 'error', 'warning', 'information', ''] as const;
      const groups = random.list(0, 14, () => {
        const provider = random.pick(providers);
        const known = WATCHED_PROVIDERS.find((watched) => watched.provider === provider);
        const id = known === undefined ? random.int(0, 70_000) : random.pick(known.events).id;
        return group(provider, id, random.pick(levels) as EventLevel, random.int(0, 3000), {
          days: random.int(0, 9),
          lastAt: START - random.int(-5, 9 * 24) * HOUR,
          cut: random.chance(0.2),
          code: random.chance(0.5) ? '0x00000133' : null,
        });
      });
      const unread = random.list(0, 2, () => random.pick(providers));
      const { findings, book } = run(reading(groups, { unread }));
      const rules = findings.map((finding) => finding.rule);
      expect(new Set(rules).size).toBe(rules.length);
      for (const finding of findings) {
        for (const id of finding.evidence) expect(book.has(id)).toBe(true);
        expect(finding.title).not.toMatch(/undefined|NaN|\[object/);
        expect(finding.summary).not.toMatch(/undefined|NaN|\[object/);
      }
      for (const known of groups.filter(
        (candidate) =>
          watchedEvent(candidate.provider, candidate.id) === undefined && candidate.count > 0,
      )) {
        expect(JSON.stringify(book.records())).not.toContain(known.provider || '\u0000');
      }
    },
  );
});

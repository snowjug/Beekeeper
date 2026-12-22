/**
 * The diagnostic report (DO-15) and what the doctor keeps for it: the checks and the fixes of one request, forgotten when what the doctor found is forgotten.
 */
import { describe, expect, it } from 'vitest';
import type { Diagnosis } from '@shared/hive/doctor/findings';
import { buildReport, localStamp, reportName, type CheckRecord } from '@main/hive/doctor/report';
import { MAX_REPORT_SCOPES, ReportLog } from '@main/hive/doctor/reportLog';
import { taskScope } from '@main/hive/doctor/proposals';
import { START } from './support';

const diagnosis = (title: string): Diagnosis => ({
  id: 'd1',
  takenAt: START,
  findings: [
    {
      id: 'memory-full',
      rule: 'memory-full',
      severity: 'problem',
      title,
      summary: `${title}, say the figures.`,
      spoken: title,
      evidence: ['mem.used'],
      fixes: ['f1'],
    },
  ],
  evidence: [{ id: 'mem.used', kind: 'metric', label: 'Memory in use', value: '93%', at: START }],
  proposals: [
    {
      id: 'f1',
      kind: 'close-app',
      title: 'Close chrome',
      preview: ['Asks chrome to close.'],
      evidence: ['mem.used'],
      status: 'offered',
    },
  ],
  gaps: [{ part: 'disks', code: 'denied' }],
});

const check = (extra: Partial<CheckRecord> = {}): CheckRecord => ({
  subject: 'pc',
  topic: '',
  at: START,
  diagnosis: diagnosis('Memory is almost full'),
  ...extra,
});

describe('the report', () => {
  it('tells each check in the words that were told, with what could not be read and without the ids of the offers, and then the fixes', () => {
    const text = buildReport(
      {
        checks: [check({ at: START + 60_000, subject: 'services', topic: 'printing' }), check()],
        fixes: [
          { title: 'Close chrome', at: START + 120_000, text: 'Chrome closed. Memory went down.' },
        ],
      },
      START + 180_000,
    );
    expect(text.startsWith('# Beekeeper diagnostic report\n')).toBe(true);
    expect(text).toContain(`Made on ${localStamp(START + 180_000)}`);
    expect(text).toContain('not proof of what is wrong');
    expect(text).toContain('Problem: Memory is almost full.');
    expect(text).toContain('mem.used');
    expect(text).toContain('Could not read: the disks (Windows did not allow it).');
    expect(text).not.toMatch(/\bf1\b|Fixes that may be applied/);
    // The checks by the time that they were made, the fixes after them.
    expect(text.indexOf(`## Check, ${localStamp(START)}`)).toBeLessThan(
      text.indexOf(`## Check (printing), ${localStamp(START + 60_000)}`),
    );
    expect(text.indexOf('## Fixes that were carried out')).toBeGreaterThan(
      text.indexOf('## Check (printing)'),
    );
    expect(text).toContain('Close chrome\n\nChrome closed. Memory went down.');
  });

  it('keeps what was found inside its block, whatever it holds', () => {
    const text = buildReport(
      { checks: [], fixes: [{ title: 'a ``` b', at: START, text: '# not a heading' }] },
      START,
    );
    expect(text).toContain('````text\na ``` b\n\n# not a heading\n````');
  });

  it('has a name of the time, that no other second has', () => {
    expect(reportName(START)).toMatch(/^Beekeeper report \d{4}-\d{2}-\d{2} \d{6}\.md$/);
    expect(reportName(START)).not.toBe(reportName(START + 1000));
  });
});

describe('what is kept for a report', () => {
  const task = taskScope('t1');
  const LIFE = 1_800_000;

  function log() {
    let now = START;
    return {
      report: new ReportLog({ now: () => now, lifetimeMs: LIFE }),
      advance: (ms: number) => (now += ms),
    };
  }

  it('is the newest of each check and topic, and the fixes, of one request only', () => {
    const { report } = log();
    report.check(task, check({ at: START }));
    report.check(task, check({ at: START + 1 }));
    report.check(task, check({ subject: 'services', topic: 'sound' }));
    report.check(task, check({ subject: 'services', topic: 'printing' }));
    report.fix(task, { title: 'x', at: START, text: 'y' });
    expect(report.read(task).checks).toHaveLength(3);
    expect(report.read(task).fixes).toHaveLength(1);
    expect(report.read(taskScope('t2'))).toEqual({ checks: [], fixes: [] });
  });

  it('is forgotten after its time, when the request ends, and when the doctor is switched off', () => {
    const { report, advance } = log();
    report.check(task, check());
    expect(report.nextExpiry()).toBe(START + LIFE);
    advance(LIFE - 1);
    expect(report.read(task).checks).toHaveLength(1);
    advance(1);
    expect(report.read(task)).toEqual({ checks: [], fixes: [] });
    expect(report.nextExpiry()).toBeUndefined();
    report.check(task, check({ at: START + LIFE }));
    report.forget(task);
    expect(report.read(task).checks).toEqual([]);
    report.check(task, check({ at: START + LIFE }));
    report.clear();
    expect(report.read(task).checks).toEqual([]);
  });

  it('keeps a bounded number of requests, the newest ones', () => {
    const { report } = log();
    for (let n = 0; n <= MAX_REPORT_SCOPES; n += 1)
      report.check(taskScope(`t${n.toString()}`), check());
    expect(report.read(taskScope('t0')).checks).toEqual([]);
    expect(report.read(taskScope(`t${MAX_REPORT_SCOPES.toString()}`)).checks).toHaveLength(1);
  });
});

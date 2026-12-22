/**
 * The rules for the programs that crashed or stopped responding (DO-05): which programs are told, when a program is a warning or a problem, how the counts of one program under several codes
 * are put together, what a log read in part is said to be, and that nothing but a name, a number and a code is ever told.
 */
import { describe, expect, it } from 'vitest';
import { EvidenceBook, MAX_VALUE_CHARS } from '@shared/hive/doctor/evidence';
import { RULES, type Finding } from '@shared/hive/doctor/findings';
import type { CrashesReading } from '@shared/hive/doctor/readings';
import { analyzeCrashes, withCutCrashes } from '@main/hive/doctor/crashes';
import { crashesReading as reading, crashGroup as group } from './support';

type Found = Omit<Finding, 'fixes'>;

function run(crashes: CrashesReading | null) {
  const book = new EvidenceBook();
  const outputs = analyzeCrashes({ crashes, book });
  return { book, outputs, findings: outputs.map((output) => output.finding) };
}

const rule = (findings: Found[], name: string): Found | undefined =>
  findings.find((finding) => finding.rule === name);

const DAYS = [20261220, 20261221, 20261222];

describe('the programs that crashed or froze', () => {
  it('says nothing was recorded when nothing was, and has no finding', () => {
    const { findings, book } = run(reading());
    expect(findings).toEqual([]);
    expect(book.get('ap.log')?.value).toBe('none in the last 7 days');
  });

  it('keeps a few crashes as evidence only, and tells a program that did it three times', () => {
    expect(run(reading([group({ count: 2 })])).findings).toEqual([]);
    const { findings, book } = run(reading([group()]));
    const found = rule(findings, 'ap-crashes');
    expect(found).toMatchObject({ severity: 'warning', title: 'chrome keeps crashing' });
    expect(found?.summary).toContain('3 crashes on 1 day');
    expect(found?.summary).toContain('0xc0000005 (STATUS_ACCESS_VIOLATION)');
    expect(found?.spoken).toBe('chrome keeps crashing. Update it, and restart the PC.');
    expect(found?.evidence).toEqual(['ap.log', 'ap.crash.1']);
    expect(book.get('ap.crash.1')).toMatchObject({
      label: 'chrome crashing',
      value: '3 crashes on 1 day, the last 1 hour ago, code 0xc0000005',
    });
    // c-adv 062706 F9: the code of a program that crashed only once is kept too.
    expect(run(reading([group({ count: 1 })])).book.get('ap.crash.1')?.value).toContain(
      '0xc0000005',
    );
  });

  it('puts the counts and the days of one program under several codes and cases together, and is a problem on three days', () => {
    const { findings } = run(
      reading([
        group({ count: 1, days: [DAYS[0] ?? 0] }),
        group({
          program: 'Chrome',
          code: '0xc0000409',
          count: 2,
          days: [DAYS[1] ?? 0, DAYS[2] ?? 0],
        }),
      ]),
    );
    const found = rule(findings, 'ap-crashes');
    expect(found?.severity).toBe('problem');
    expect(found?.summary).toContain('3 crashes on 3 days');
    // The code that came most often is the one that is told.
    expect(found?.summary).toContain('0xc0000409');
    expect(found?.summary).not.toContain('0xc0000005 (');
  });

  it('tells the programs that froze apart from the programs that crashed', () => {
    const { findings } = run(
      reading([group(), group({ kind: 'hang', program: 'WINWORD', code: null, count: 4 })]),
    );
    expect(rule(findings, 'ap-hangs')?.title).toBe('WINWORD keeps freezing');
    expect(rule(findings, 'ap-hangs')?.summary).toContain('4 times it stopped responding');
    expect(rule(findings, 'ap-crashes')?.title).toBe('chrome keeps crashing');
  });

  it('tells three programs one by one and counts the rest, and says that many programs fail when there are many', () => {
    const names = ['a', 'b', 'c', 'd', 'e'];
    const { findings } = run(reading(names.map((program) => group({ program, count: 4 }))));
    const crashes = rule(findings, 'ap-crashes');
    expect(crashes?.title).toBe('5 programs keep crashing');
    expect(crashes?.summary).toContain('2 more are in the evidence.');
    expect(rule(findings, 'ap-many')?.summary).toContain('20 crashes and freezes');
    expect(
      rule(
        run(reading(names.slice(0, 2).map((program) => group({ program, count: 10 })))).findings,
        'ap-many',
      ),
    ).toBeUndefined();
  });

  // c-docs 070835 F2, c-cor 075205 F2: only programs that the evidence has are said to be in it.
  it('does not say that programs that the evidence does not have are in it', () => {
    const programs = Array.from({ length: 11 }, (_, n) => `p${(n + 10).toString()}`);
    const { findings, book } = run(reading(programs.map((program) => group({ program }))));
    const summary = rule(findings, 'ap-crashes')?.summary ?? '';
    expect(summary).toContain('7 more are in the evidence, and 1 others are not listed.');
    expect(book.records().filter((record) => record.id !== 'ap.log')).toHaveLength(10);
  });

  it('counts a program with no plain name, and never tells it as a program', () => {
    const { findings, book } = run(reading([group({ program: null, count: 30 })]));
    expect(findings).toEqual([]);
    expect(book.get('ap.log')?.value).toBe(
      '30 crashes and 0 times it stopped responding, some by programs that are not told apart, in the last 7 days',
    );
  });

  it('says at least when the log was not read in full, and is not quiet then', () => {
    const cut = withCutCrashes(reading([group()], { cut: true }));
    expect(cut.gaps).toEqual([{ part: 'application-log', code: 'partial' }]);
    const found = rule(run(cut).findings, 'ap-crashes');
    expect(found?.summary).toContain('at least 3 crashes');
    expect(withCutCrashes(reading())).toEqual(reading());
    // A log of which nothing could be read makes no record that says that there was nothing.
    const { findings, book } = run(reading([], { unread: true }));
    expect(findings).toEqual([]);
    expect(book.records()).toEqual([]);
    expect(run(null).findings).toEqual([]);
    // c-adv 062706 F7: a query that did not answer, with no gap said, is a part that was not read.
    expect(withCutCrashes(reading([], { unread: true })).gaps).toEqual([
      { part: 'application-log', code: 'failed' },
    ]);
  });

  it('has a rule of the list for every finding, and words that fit and hold no missing value', () => {
    const { findings, book } = run(
      reading(
        ['a', 'b', 'c'].flatMap((program) => [
          group({ program, count: 9, days: DAYS }),
          group({ program, kind: 'hang', code: null, count: 3 }),
        ]),
        { others: 12 },
      ),
    );
    expect(findings.map((finding) => finding.rule)).toEqual(['ap-crashes', 'ap-hangs', 'ap-many']);
    for (const finding of findings) {
      expect(RULES).toContain(finding.rule);
      expect(finding.summary).not.toMatch(/undefined|null|NaN/);
    }
    for (const record of book.records()) {
      expect(record.value.length).toBeLessThanOrEqual(MAX_VALUE_CHARS);
      expect(record.value).not.toMatch(/undefined|null|NaN/);
    }
  });
});

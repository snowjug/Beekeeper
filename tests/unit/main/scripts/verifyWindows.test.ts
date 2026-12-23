/**
 * `npm run verify:windows`: what its pure core does with the checklist, the titles of the checks and the results of a run, what
 * its command line does on this platform and (with a fake Windows project) on Windows, and the machinery of the Windows checks
 * (the throw-away window and the parse of the helper scripts) as far as it can be run here, by PowerShell 7 where there is one.
 * The checks themselves (`tests/windows`) run only on Windows, with BEEKEEPER_WINDOWS_VERIFY=1.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it, vi, type TestContext } from 'vitest';
import type { ProbedWindow, WindowProbe } from '@main/hive/drive/windows';
import {
  PSEUDO_ROWS,
  exitCodeOf,
  renderConsole,
  renderReport,
  resultsOfVitestReport,
  rowsInDoc,
  rowsOfTitle,
  summarise,
  taggedRowsInSource,
  testTitlesInSource,
  titleWithoutTags,
  type CheckResult,
  type CheckStatus,
} from '../../../../scripts/verifyWindowsCore.mjs';
import { pwsh7Path, unixPrivateEnv } from '../../support/uiTreeDriver';
import { HOLDER_SCRIPT, holdFile } from '../../../windows/support/fileHolder';
import { lazy } from '../../../windows/support/lazy';
import { markManual } from '../../../windows/support/manual';
import { observe } from '../../../windows/support/observe';
import { parseScripts, windowsPrivateEnv } from '../../../windows/support/powershell';
import { visibleWindows } from '../../../windows/support/probe';
import {
  WINDOW_TITLE_PREFIX,
  buildWindowScript,
  psString,
  startThrowawayWindow,
} from '../../../windows/support/throwawayWindow';

const ROOT = process.cwd();
const DOC = readFileSync(join(ROOT, 'docs', 'WINDOWS-VERIFICATION.md'), 'utf8');
const NOT_WINDOWS = process.platform !== 'win32';

const check = (
  title: string,
  status: CheckStatus,
  extra: Partial<CheckResult> = {},
): CheckResult => ({
  title,
  status,
  ...extra,
});

describe('rowsInDoc', () => {
  it('lists the rows of the real checklist in the order of its headings, with their titles', () => {
    const rows = rowsInDoc(DOC);
    const headings = DOC.split('\n').filter((line) => /^#{3,4} [A-Z]{2,3}-\d{2}: /.test(line));
    const wanted = headings.map((line) => /^#{3,4} ([A-Z]{2,3}-\d{2}):/.exec(line)?.[1]);
    expect(rows.map((row) => row.id)).toEqual([...new Set(wanted)]);
    const titles = new Map(rows.map((row) => [row.id, row.title]));
    expect(titles.get('VI-10')).toBe('Identify relevant application controls');
    expect(titles.get('DR-02')).toBe('Click, type, scroll, drag and navigate applications');
    expect(titles.get('GU-04')).toBe('Emergency stop independent of AI reasoning');
  });

  const SYNTHETIC = [
    '# Windows verification checklist',
    '## HiveVision',
    '### Screen engine: download, checks and safety',
    '### Reading a window (VI-09, VI-10, VI-11)',
    '### VI-03: Search selected images',
    '#### VI-09: Summarize active windows',
    '### VI-03: A second heading of the same row',
    '##### VI-11: five hashes are not a row heading',
    '## VI-12: two hashes are not a row heading',
    '### vi-13: lower case is not a row',
    '### V-14: one letter is not a row',
    '### ABCD-15: four letters are not a row',
    '### VI-1: one digit is not a row',
    '### VI-16 without a colon is not a row',
    '### ABC-17: three letters are a row',
    '```markdown',
    '### FE-01: inside a fence is not a row',
    '```',
    '### UX-07:   Spaces around a title are not part of it  ',
  ].join('\n');

  const WANTED = [
    { id: 'VI-03', title: 'Search selected images' },
    { id: 'VI-09', title: 'Summarize active windows' },
    { id: 'ABC-17', title: 'three letters are a row' },
    { id: 'UX-07', title: 'Spaces around a title are not part of it' },
  ];

  it.each([
    { name: 'with LF line ends', doc: SYNTHETIC },
    { name: 'with CRLF line ends', doc: SYNTHETIC.replace(/\n/g, '\r\n') },
  ])('takes row headings only, once each, first one wins, $name', ({ doc }) => {
    expect(rowsInDoc(doc)).toEqual(WANTED);
  });

  it('has no row in an empty document', () => {
    expect(rowsInDoc('')).toEqual([]);
  });
});

describe('rowsOfTitle', () => {
  it.each([
    { title: '[VI-10] reads a button', rows: ['VI-10'] },
    { title: '[VI-09, VI-10] reads the window', rows: ['VI-09', 'VI-10'] },
    { title: '[VI-09,VI-10] without a space', rows: ['VI-09', 'VI-10'] },
    { title: '[VI-09][VI-10] one tag after the other', rows: ['VI-09', 'VI-10'] },
    { title: '[VI-10, VI-10] the same row twice', rows: ['VI-10'] },
    { title: '[WIN-HELPERS] a script parses', rows: ['WIN-HELPERS'] },
    { title: '  [DR-02] after some blanks', rows: ['DR-02'] },
    { title: '[VI-10]', rows: ['VI-10'] },
    { title: 'reads a button', rows: [] },
    { title: 'reads a button [VI-10]', rows: [] },
    { title: 'reads [VI-10] a button', rows: [] },
    { title: '[VI-10 never closed', rows: [] },
    { title: '[not a row] x', rows: [] },
    { title: '[vi-10] lower case', rows: [] },
    { title: '[VI-10, oops] one part is not a row, so nothing of it is a tag', rows: [] },
    { title: '[] nothing', rows: [] },
    { title: '', rows: [] },
    { title: '[VI-1O] a typo is still a tag that no row has', rows: ['VI-1O'] },
  ])('$title -> $rows', ({ title, rows }) => {
    expect(rowsOfTitle(title)).toEqual(rows);
  });
});

describe('titleWithoutTags', () => {
  it.each([
    { title: '[VI-10] reads a button', rest: 'reads a button' },
    { title: '[VI-09, VI-10] reads the window', rest: 'reads the window' },
    { title: '[VI-09][VI-10]  one tag after the other ', rest: 'one tag after the other' },
    { title: 'reads a button', rest: 'reads a button' },
    { title: 'reads [VI-10] a button', rest: 'reads [VI-10] a button' },
    {
      title: '[VI-10, oops] one part is no row, so the tag stays',
      rest: '[VI-10, oops] one part is no row, so the tag stays',
    },
    { title: '[VI-10]', rest: '' },
  ])('$title -> $rest', ({ title, rest }) => {
    expect(titleWithoutTags(title)).toBe(rest);
  });
});

describe('testTitlesInSource and taggedRowsInSource', () => {
  const SOURCE = [
    "describe.skipIf(!enabled)('the real probe', () => {",
    "  it('[DR-02] lists the window', () => {});",
    "  it.each(CASES)('[VI-10] $key', () => {});",
    '  test("[VI-09, VI-10] reads", () => {});',
    '  it.skipIf(!(ok() && fine))(`[GU-05] a template`, () => {});',
    "  it('does not start with a tag', () => {});",
    "  it('says [GU-04] in the middle', () => {});",
    "  it('it\\'s [GU-02] after an escaped quote', () => {});",
    "  it('[GU-12] is found after the escaped quote', () => {});",
    "  // it('[GU-14] is commented out', () => {});",
    "  /* it('[GU-06] is in a block comment', () => {}); */",
    "  const url = 'https://example.com/x'; it('[AI-01] follows a string with two slashes', () => {});",
    "  expect(x).toBe('[VI-03] is not a title');",
    "  console.info('[VI-07] nor is this');",
    "  submit('[VI-08] nor this');",
    '});',
  ].join('\n');

  it('finds the titles of tests and groups, and leaves comments and other calls out', () => {
    expect(testTitlesInSource(SOURCE)).toEqual([
      { kind: 'describe', title: 'the real probe' },
      { kind: 'it', title: '[DR-02] lists the window' },
      { kind: 'it', title: '[VI-10] $key' },
      { kind: 'test', title: '[VI-09, VI-10] reads' },
      { kind: 'it', title: '[GU-05] a template' },
      { kind: 'it', title: 'does not start with a tag' },
      { kind: 'it', title: 'says [GU-04] in the middle' },
      { kind: 'it', title: "it\\'s [GU-02] after an escaped quote" },
      { kind: 'it', title: '[GU-12] is found after the escaped quote' },
      { kind: 'it', title: '[AI-01] follows a string with two slashes' },
    ]);
  });

  it('lists the rows that are tagged at the start of a title, once each, as they are first met', () => {
    expect(taggedRowsInSource(SOURCE)).toEqual([
      'DR-02',
      'VI-10',
      'VI-09',
      'GU-05',
      'GU-12',
      'AI-01',
    ]);
  });

  it('takes a tag of a group as well', () => {
    expect(
      taggedRowsInSource("describe('[VI-10] the cases', () => { it('a', () => {}); });"),
    ).toEqual(['VI-10']);
  });

  it('finds a check that only a person can make as a manual one, and does not count its row as having an automated check', () => {
    const source = [
      "describe.skipIf(!enabled)('the memory', () => {",
      "  it('[ME-01] writes', () => {});",
      "  manualCheck('[ME-01] the sealed key survives a restart', { steps: ['a'], expected: 'b' });",
      "  manualCheck('[ME-12] only a person', { steps: [], expected: '' });",
      "  // manualCheck('[ME-11] is commented out', { steps: [], expected: '' });",
      "  submitCheck('[ME-13] is not one', {});",
      '});',
    ].join('\n');
    expect(testTitlesInSource(source)).toEqual([
      { kind: 'describe', title: 'the memory' },
      { kind: 'it', title: '[ME-01] writes' },
      { kind: 'manual', title: '[ME-01] the sealed key survives a restart' },
      { kind: 'manual', title: '[ME-12] only a person' },
    ]);
    expect(taggedRowsInSource(source)).toEqual(['ME-01']);
  });

  it('finds nothing in a file without tests', () => {
    expect(taggedRowsInSource('export const x = 1;')).toEqual([]);
  });
});

const SMALL_DOC = [
  '### VI-09: Summarize windows',
  '### VI-10: Identify controls',
  '#### DR-02: Click and type',
  '### GU-04: Emergency stop',
].join('\n');

describe('summarise', () => {
  const rowOf = (results: readonly CheckResult[], id: string) =>
    summarise({ doc: SMALL_DOC, results }).find((row) => row.id === id);

  it.each<{ name: string; statuses: CheckStatus[]; status: string }>([
    {
      name: 'a failed check beats passed ones',
      statuses: ['passed', 'failed', 'passed'],
      status: 'FAIL',
    },
    { name: 'a failed check beats skipped ones', statuses: ['skipped', 'failed'], status: 'FAIL' },
    { name: 'all passed', statuses: ['passed', 'passed'], status: 'PASS' },
    { name: 'some passed and some skipped', statuses: ['passed', 'skipped'], status: 'PASS' },
    { name: 'all skipped: none ran', statuses: ['skipped', 'skipped'], status: 'SKIPPED' },
    { name: 'no check at all', statuses: [], status: 'MANUAL' },
  ])('$name -> $status', ({ statuses, status }) => {
    const results = statuses.map((state, index) => check(`[VI-10] check ${index}`, state));
    const row = rowOf(results, 'VI-10');
    expect(row?.status).toBe(status);
    expect(row?.checks).toBe(statuses.length);
    expect(row?.passed).toBe(statuses.filter((state) => state === 'passed').length);
    expect(row?.failed).toBe(statuses.filter((state) => state === 'failed').length);
    expect(row?.skipped).toBe(statuses.filter((state) => state === 'skipped').length);
  });

  it('has a row for every row of the checklist, in its order, and says MANUAL for those without a check', () => {
    const summary = summarise({ doc: SMALL_DOC, results: [check('[GU-04] a', 'passed')] });
    expect(summary.map((row) => [row.id, row.status])).toEqual([
      ['VI-09', 'MANUAL'],
      ['VI-10', 'MANUAL'],
      ['DR-02', 'MANUAL'],
      ['GU-04', 'PASS'],
    ]);
    expect(summary[0]).toMatchObject({ title: 'Summarize windows', checks: 0, failures: [] });
  });

  it('keeps the note that the rest of the checklist is manual on every row that passes', () => {
    const row = rowOf([check('[VI-10] a', 'passed'), check('[VI-10] b', 'skipped')], 'VI-10');
    expect(row?.note).toBe('the remaining steps of the checklist are manual');
  });

  describe('a check that only a person can make', () => {
    const MANUAL = { steps: ['Open the file', 'Close it'], expected: 'It says so' };
    const manual = (title: string, extra: Partial<typeof MANUAL> = {}): CheckResult =>
      check(title, 'skipped', { manual: { ...MANUAL, ...extra } });

    it('is not an automated check: a row that has only such checks is MANUAL, with none of the counts', () => {
      const row = rowOf([manual('[VI-10] by hand')], 'VI-10');
      expect(row).toMatchObject({ status: 'MANUAL', checks: 0, passed: 0, failed: 0, skipped: 0 });
      expect(row?.note).toMatch(/no automated check/);
      expect(row?.manual).toEqual([{ title: '[VI-10] by hand', ...MANUAL }]);
    });

    it('does not change what the automated checks of the row say: it passes, fails or is skipped as before, and lists the manual ones', () => {
      const withOthers = (...results: CheckResult[]) =>
        rowOf([manual('[VI-10] by hand'), ...results], 'VI-10');
      expect(withOthers(check('[VI-10] a', 'passed'))).toMatchObject({
        status: 'PASS',
        checks: 1,
        passed: 1,
        note: 'the remaining steps of the checklist are manual',
      });
      expect(withOthers(check('[VI-10] a', 'failed', { message: 'boom' }))).toMatchObject({
        status: 'FAIL',
        checks: 1,
        failed: 1,
      });
      expect(withOthers(check('[VI-10] a', 'skipped'))).toMatchObject({
        status: 'SKIPPED',
        checks: 1,
        skipped: 1,
      });
      for (const row of [
        withOthers(check('[VI-10] a', 'passed')),
        withOthers(check('[VI-10] a', 'failed', { message: 'boom' })),
        withOthers(check('[VI-10] a', 'skipped')),
      ]) {
        expect(row?.manual).toHaveLength(1);
      }
    });

    it('names every row that its title names, in the order that they come, and gives the rows that have none an empty list', () => {
      const summary = summarise({
        doc: SMALL_DOC,
        results: [
          manual('[VI-10, DR-02] by hand'),
          manual('[VI-10] by another hand', { steps: ['One'] }),
        ],
      });
      const titles = (id: string) =>
        summary.find((row) => row.id === id)?.manual?.map((one) => one.title);
      expect(titles('VI-10')).toEqual(['[VI-10, DR-02] by hand', '[VI-10] by another hand']);
      expect(titles('DR-02')).toEqual(['[VI-10, DR-02] by hand']);
      expect(titles('GU-04')).toEqual([]);
    });

    it('is kept for a row that is not in the checklist, which is marked as unknown as any other check is', () => {
      const row = summarise({ doc: SMALL_DOC, results: [manual('[ZZ-99] by hand')] }).find(
        (one) => one.id === 'ZZ-99',
      );
      expect(row).toMatchObject({ unknown: true, status: 'MANUAL' });
      expect(row?.manual).toHaveLength(1);
    });
  });

  it('gives the other rows a note of their own', () => {
    const results = [
      check('[VI-10] a', 'failed', { message: 'boom' }),
      check('[DR-02] b', 'skipped'),
    ];
    const summary = summarise({ doc: SMALL_DOC, results });
    const notes = new Map(summary.map((row) => [row.id, row.note]));
    expect(notes.get('VI-10')).toMatch(/failed/);
    expect(notes.get('DR-02')).toMatch(/did not run/);
    expect(notes.get('GU-04')).toMatch(/no automated check/);
    expect(notes.get('VI-09')).toMatch(/no automated check/);
  });

  it('says which checks failed and why, and what the checks saw', () => {
    const row = rowOf(
      [
        check('[VI-10] a', 'passed', { observed: ['the box gave only its value'] }),
        check('[VI-10] b', 'failed', { message: 'expected 1 to be 2' }),
        check('[VI-10] c', 'failed'),
      ],
      'VI-10',
    );
    expect(row?.failures).toEqual([
      { title: '[VI-10] b', message: 'expected 1 to be 2' },
      { title: '[VI-10] c', message: '' },
    ]);
    expect(row?.observations).toEqual([
      { title: '[VI-10] a', text: 'the box gave only its value' },
    ]);
  });

  it('counts a check that names two rows for both of them', () => {
    const results = [check('[VI-09, VI-10] reads', 'failed', { message: 'boom' })];
    const summary = summarise({ doc: SMALL_DOC, results });
    for (const id of ['VI-09', 'VI-10']) {
      const row = summary.find((candidate) => candidate.id === id);
      expect(row).toMatchObject({ status: 'FAIL', checks: 1, failed: 1 });
      expect(row?.failures).toEqual([{ title: '[VI-09, VI-10] reads', message: 'boom' }]);
    }
  });

  it('puts the rows of the harness after the rows of the checklist, and only when they have a check', () => {
    const without = summarise({ doc: SMALL_DOC, results: [check('[VI-10] a', 'passed')] });
    expect(without.some((row) => row.id === 'WIN-HELPERS')).toBe(false);
    const results = [
      check('[WIN-HELPERS] a script parses', 'passed'),
      check('[VI-09] a', 'passed'),
    ];
    const summary = summarise({ doc: SMALL_DOC, results });
    expect(summary.map((row) => row.id)).toEqual([
      'VI-09',
      'VI-10',
      'DR-02',
      'GU-04',
      'WIN-HELPERS',
    ]);
    const helpers = summary.at(-1);
    expect(helpers).toMatchObject({ status: 'PASS', checks: 1, pseudo: true });
    expect(helpers?.unknown).toBeUndefined();
    expect(PSEUDO_ROWS.map((row) => row.id)).toContain('WIN-HELPERS');
    expect(summary[0]?.pseudo).toBeUndefined();
  });

  it('reports a tag that is no row as a row of its own, flagged unknown, and so is a check without a tag', () => {
    const results = [
      check('[WIN-HELPERS] a', 'passed'),
      check('[VI-1O] a typo in a tag', 'passed'),
      check('no tag at all', 'passed'),
      check('[VI-1O] the same typo again', 'passed'),
      check('[VI-09] a', 'passed'),
    ];
    const summary = summarise({ doc: SMALL_DOC, results });
    expect(summary.map((row) => row.id)).toEqual([
      'VI-09',
      'VI-10',
      'DR-02',
      'GU-04',
      'WIN-HELPERS',
      'VI-1O',
      'UNTAGGED',
    ]);
    const typo = summary.find((row) => row.id === 'VI-1O');
    expect(typo).toMatchObject({ status: 'PASS', checks: 2, unknown: true });
    expect(typo?.pseudo).toBeUndefined();
    expect(typo?.note).toMatch(/not a row of docs\/WINDOWS-VERIFICATION\.md/);
    expect(summary.find((row) => row.id === 'UNTAGGED')).toMatchObject({
      checks: 1,
      unknown: true,
    });
    expect(summary.filter((row) => row.unknown === true)).toHaveLength(2);
  });

  it('does not let a failed check without a tag go unseen', () => {
    const summary = summarise({
      doc: SMALL_DOC,
      results: [check('no tag', 'failed', { message: 'x' })],
    });
    expect(summary.find((row) => row.id === 'UNTAGGED')).toMatchObject({ status: 'FAIL' });
    expect(exitCodeOf(summary)).toBe(1);
  });
});

describe('exitCodeOf', () => {
  const codeOf = (results: CheckResult[]) => exitCodeOf(summarise({ doc: SMALL_DOC, results }));

  it.each([
    { name: 'a failed check', results: [check('[VI-10] a', 'failed')], code: 1 },
    {
      name: 'a failed check among passed ones',
      results: [check('[VI-10] a', 'passed'), check('[GU-04] b', 'failed')],
      code: 1,
    },
    {
      name: 'a failed check and a passed one of the same row',
      results: [check('[VI-10] a', 'passed'), check('[VI-10] b', 'failed')],
      code: 1,
    },
    {
      name: 'a failed check of the harness',
      results: [check('[WIN-HELPERS] a', 'failed')],
      code: 1,
    },
    { name: 'passed checks only', results: [check('[VI-10] a', 'passed')], code: 0 },
    { name: 'skipped checks only', results: [check('[VI-10] a', 'skipped')], code: 0 },
    { name: 'no check at all: every row is manual', results: [], code: 0 },
  ])('$name -> $code', ({ results, code }) => {
    expect(codeOf(results)).toBe(code);
  });
});

describe('renderConsole', () => {
  const summary = summarise({
    doc: SMALL_DOC,
    results: [
      ...[1, 2, 3, 4].map((n) => check(`[VI-10] check ${n}`, 'passed')),
      check('[DR-02] one', 'passed'),
      check('[DR-02] two', 'failed', { message: 'boom' }),
      check('[GU-04] one', 'skipped'),
      check('[GU-04] two', 'skipped'),
    ],
  });

  it('prints a line for every row, in the order of the checklist, with what the row stands on', () => {
    expect(renderConsole(summary).split('\n')).toEqual([
      'MANUAL  VI-09  Summarize windows',
      'PASS  VI-10  Identify controls (4 checks)',
      'FAIL  DR-02  Click and type (2 checks, 1 failed)',
      'SKIPPED  GU-04  Emergency stop (2 checks, none ran)',
      'Total: 4 rows: 1 PASS, 1 FAIL, 1 SKIPPED, 1 MANUAL',
    ]);
  });

  it('says one check and counts what was skipped on a row that passed', () => {
    const lines = renderConsole(
      summarise({
        doc: SMALL_DOC,
        results: [
          check('[VI-09] a', 'passed'),
          check('[VI-10] a', 'passed'),
          check('[VI-10] b', 'skipped'),
        ],
      }),
    ).split('\n');
    expect(lines[0]).toBe('PASS  VI-09  Summarize windows (1 check)');
    expect(lines[1]).toBe('PASS  VI-10  Identify controls (2 checks, 1 skipped)');
  });

  it('prints a line for every check that only a person can make, under the line of its row, and counts the rows only', () => {
    const lines = renderConsole(
      summarise({
        doc: SMALL_DOC,
        results: [
          check('[VI-10] a', 'passed'),
          check('[VI-10] the key is sealed by Windows', 'skipped', {
            manual: { steps: ['One'], expected: 'Two' },
          }),
          check('[GU-04] stops', 'skipped', { manual: { steps: ['One'], expected: 'Two' } }),
        ],
      }),
    ).split('\n');
    expect(lines).toEqual([
      'MANUAL  VI-09  Summarize windows',
      'PASS  VI-10  Identify controls (1 check)',
      '  MANUAL  VI-10  the key is sealed by Windows',
      'MANUAL  DR-02  Click and type',
      'MANUAL  GU-04  Emergency stop',
      '  MANUAL  GU-04  stops',
      'Total: 4 rows: 1 PASS, 0 FAIL, 0 SKIPPED, 3 MANUAL',
    ]);
  });

  it('marks the rows that are not rows of the checklist', () => {
    const text = renderConsole(
      summarise({ doc: SMALL_DOC, results: [check('[ZZ-99] a', 'passed')] }),
    );
    expect(text).toMatch(/^PASS {2}ZZ-99 {2}.*unknown/m);
  });
});

describe('renderReport', () => {
  const failing = summarise({
    doc: SMALL_DOC,
    results: [
      check('[VI-10] reads a button', 'passed', { observed: ['the box gave only its value'] }),
      check('[VI-10] gives no password', 'failed', { message: 'expected 1 to be 2' }),
      check('[DR-02] lists the window', 'passed'),
      check('[GU-04] never runs here', 'skipped'),
    ],
  });
  const input = {
    platform: 'win32',
    windowsVersion: 'Windows 11 Pro (10.0.22631)',
    nodeVersion: 'v24.1.0',
    when: new Date('2026-12-19T19:41:24.000Z'),
  };
  const text = renderReport({ summary: failing, ...input });

  it('says when, on what, and with what it was run', () => {
    expect(text.startsWith('# Windows verification report\n')).toBe(true);
    expect(text).toContain('2026-12-19T19:41:24.000Z');
    expect(text).toContain('win32');
    expect(text).toContain('Windows 11 Pro (10.0.22631)');
    expect(text).toContain('v24.1.0');
  });

  it('has a table with a line for every row, whatever its status', () => {
    expect(text).toContain('| Row | Title | Status | Automated checks | Notes |');
    expect(text).toMatch(/^\| VI-09 \| Summarize windows \| MANUAL \| none \| /m);
    expect(text).toMatch(/^\| VI-10 \| Identify controls \| FAIL \| 1 passed, 1 failed \| /m);
    expect(text).toMatch(
      /^\| DR-02 \| Click and type \| PASS \| 1 passed \| the remaining steps of the checklist are manual \|$/m,
    );
    expect(text).toMatch(/^\| GU-04 \| Emergency stop \| SKIPPED \| 1 skipped \| /m);
  });

  it('gives the title and the message of every failed check in a fenced block', () => {
    expect(text).toContain('## Failures');
    expect(text).toContain('[VI-10] gives no password');
    expect(text).toContain('```\nexpected 1 to be 2\n```');
  });

  it('fences a message that has a fence in it with a longer one', () => {
    const summary = summarise({
      doc: SMALL_DOC,
      results: [check('[VI-10] a', 'failed', { message: 'saw ```js\nx\n``` there' })],
    });
    expect(renderReport({ summary, ...input })).toContain('````\nsaw ```js\nx\n``` there\n````');
  });

  it('gives a message that several checks failed with once, and points to it from the others', () => {
    const summary = summarise({
      doc: SMALL_DOC,
      results: [
        check('[VI-10] a', 'failed', { message: 'the shell could not be run' }),
        check('[VI-10] b', 'failed', { message: 'the shell could not be run' }),
        check('[DR-02] c', 'failed', { message: 'something else' }),
        check('[DR-02] d', 'failed'),
        check('[DR-02] e', 'failed'),
      ],
    });
    const written = renderReport({ summary, ...input });
    expect(written.match(/the shell could not be run/g)).toHaveLength(1);
    expect(written).toContain('The same message as for the check "[VI-10] a".');
    expect(written.match(/something else/g)).toHaveLength(1);
    expect(written.match(/\(no message\)/g)).toHaveLength(2);
    expect(written.match(/\(check: \[/g)).toHaveLength(5);
  });

  it('says that nothing failed when nothing did, and lists what the checks saw', () => {
    const clean = renderReport({
      summary: summarise({
        doc: SMALL_DOC,
        results: [check('[VI-10] a', 'passed', { observed: ['saw this'] })],
      }),
      ...input,
    });
    expect(clean).toContain('## Failures');
    expect(clean).toContain('No check failed.');
    expect(clean).toContain('## Observations');
    expect(clean).toContain('saw this');
    expect(text).toContain('the box gave only its value');
  });

  it('escapes a bar in a title so that the table keeps its columns', () => {
    const summary = summarise({ doc: '### VI-10: Reads a | b', results: [] });
    expect(renderReport({ summary, ...input })).toContain('| VI-10 | Reads a \\| b | MANUAL |');
  });

  it('says how to read it: what PASS and MANUAL mean and when a row moves from built to shipped', () => {
    expect(text).toContain('## How to read this');
    expect(text).toMatch(
      /PASS.*automated checks of the row passed on this PC.*(says nothing of|nothing of) the manual steps/s,
    );
    expect(text).toMatch(/MANUAL.*no automated check.*docs\/WINDOWS-VERIFICATION\.md/s);
    expect(text).toMatch(/\*\*Manual checks\*\*.*checks that no program can make.*steps/s);
    expect(text).toContain('built to shipped');
    expect(text).toContain('Rules for changing a status');
    expect(text).toContain('docs/ROADMAP.md');
  });

  describe('with checks that only a person can make', () => {
    const asked = (...steps: string[]) => ({
      steps,
      expected: 'The page lists tea.',
    });
    const withManual = (title: string, steps: string[]) =>
      renderReport({
        summary: summarise({
          doc: SMALL_DOC,
          results: [
            check('[VI-10] a', 'passed'),
            check(title, 'skipped', { manual: asked(...steps) }),
          ],
        }),
        ...input,
      });

    it('lists them with their steps and what they must find, under the row that they belong to, and without the tag of the title', () => {
      const written = withManual('[VI-10] the key is opened after a restart', [
        'Start the app.',
        'Say remember tea.',
      ]);
      expect(written).toContain('## Manual checks');
      expect(written).toContain('### VI-10: Identify controls');
      expect(written).toContain('**the key is opened after a restart**');
      expect(written).not.toContain('**[VI-10]');
      expect(written).toContain('1. Start the app.\n2. Say remember tea.');
      expect(written).toContain('Expected: The page lists tea.');
    });

    it('lists a check under every row that its title names', () => {
      const written = withManual('[VI-10, DR-02] the key is opened after a restart', ['One.']);
      expect(written).toContain('### VI-10: Identify controls');
      expect(written).toContain('### DR-02: Click and type');
      expect(written.match(/\*\*the key is opened after a restart\*\*/g)).toHaveLength(2);
    });

    it('keeps a step that was written over several lines in one line of its list', () => {
      const written = withManual('[VI-10] by hand', ['Do this\nand that.', 'Then this.']);
      expect(written).toContain('1. Do this and that.\n2. Then this.');
    });

    it('is after what the checks saw and before how to read the report, and is not there when there is no such check', () => {
      const written = withManual('[VI-10] by hand', ['One.']);
      expect(written.indexOf('## Failures')).toBeLessThan(written.indexOf('## Manual checks'));
      expect(written.indexOf('## Manual checks')).toBeLessThan(
        written.indexOf('## How to read this'),
      );
      expect(text).not.toContain('## Manual checks');
    });
  });

  it('takes a date as text or as a number', () => {
    expect(
      renderReport({ summary: failing, ...input, when: '2026-01-02T03:04:05.000Z' }),
    ).toContain('2026-01-02T03:04:05.000Z');
    expect(renderReport({ summary: failing, ...input, when: 'last Tuesday' })).toContain(
      'last Tuesday',
    );
  });
});

describe('resultsOfVitestReport', () => {
  const REPORT = {
    success: false,
    testResults: [
      {
        name: '/repo/tests/windows/uiTree.windows.test.ts',
        status: 'failed',
        message: '',
        assertionResults: [
          {
            ancestorTitles: ['the chain'],
            title: '[VI-10] lists buttons',
            status: 'passed',
            failureMessages: [],
            meta: {},
          },
          {
            ancestorTitles: ['the chain'],
            title: '[VI-10] gives no password',
            status: 'failed',
            failureMessages: ['AssertionError: boom', 'second'],
            meta: {},
          },
          {
            ancestorTitles: ['the chain'],
            title: '[VI-09] gives words',
            status: 'passed',
            failureMessages: [],
            meta: { observed: ['the box gave only its value'] },
          },
          { ancestorTitles: [], title: '[VI-10] skipped', status: 'skipped', failureMessages: [] },
          { ancestorTitles: [], title: '[VI-10] pending', status: 'pending', failureMessages: [] },
          { ancestorTitles: [], title: '[VI-10] todo', status: 'todo', failureMessages: [] },
          {
            ancestorTitles: [],
            title: '[VI-10] something new',
            status: 'disabled',
            failureMessages: [],
          },
        ],
      },
      {
        name: 'C:\\repo\\tests\\windows\\scripts.windows.test.ts',
        status: 'failed',
        message: 'Error: the folder could not be removed',
        assertionResults: [
          {
            ancestorTitles: [],
            title: '[WIN-HELPERS] a parses',
            status: 'passed',
            failureMessages: [],
          },
        ],
      },
      {
        name: '/repo/tests/windows/broken.windows.test.ts',
        status: 'failed',
        message: 'SyntaxError: nope',
        assertionResults: [],
      },
      {
        name: '/repo/tests/windows/quiet.windows.test.ts',
        status: 'failed',
        message: '',
        assertionResults: [],
      },
      {
        name: '/repo/tests/windows/tagged.windows.test.ts',
        status: 'passed',
        message: '',
        assertionResults: [
          {
            ancestorTitles: ['[DR-02] the group', 'inner'],
            title: 'a test',
            status: 'passed',
            failureMessages: [],
          },
          {
            ancestorTitles: ['[DR-02] the group'],
            title: '[GU-05] a tag of its own',
            status: 'passed',
            failureMessages: [],
          },
        ],
      },
    ],
  };

  it('maps every test of the report, in order, to a check', () => {
    expect(resultsOfVitestReport(REPORT)).toEqual([
      { title: '[VI-10] lists buttons', status: 'passed' },
      {
        title: '[VI-10] gives no password',
        status: 'failed',
        message: 'AssertionError: boom\n\nsecond',
      },
      { title: '[VI-09] gives words', status: 'passed', observed: ['the box gave only its value'] },
      { title: '[VI-10] skipped', status: 'skipped' },
      { title: '[VI-10] pending', status: 'skipped' },
      { title: '[VI-10] todo', status: 'skipped' },
      { title: '[VI-10] something new', status: 'skipped' },
      { title: '[WIN-HELPERS] a parses', status: 'passed' },
      {
        title: '[WIN-HELPERS] tests/windows/scripts.windows.test.ts did not end cleanly',
        status: 'failed',
        message: 'Error: the folder could not be removed',
      },
      {
        title: '[WIN-HELPERS] tests/windows/broken.windows.test.ts did not end cleanly',
        status: 'failed',
        message: 'SyntaxError: nope',
      },
      {
        title: '[WIN-HELPERS] tests/windows/quiet.windows.test.ts did not end cleanly',
        status: 'failed',
        message: 'Vitest did not say why.',
      },
      { title: '[DR-02] the group > inner > a test', status: 'passed' },
      { title: '[GU-05] a tag of its own', status: 'passed' },
    ]);
  });

  it('keeps the tag of a group for the tests in it, and says where they are', () => {
    const rows = summarise({ doc: SMALL_DOC, results: resultsOfVitestReport(REPORT) });
    expect(rows.find((row) => row.id === 'DR-02')).toMatchObject({ checks: 1, status: 'PASS' });
  });

  it('takes the steps and what they must find of a check that only a person can make from the result of the test', () => {
    const [result] = resultsOfVitestReport({
      testResults: [
        {
          name: 'a',
          status: 'passed',
          assertionResults: [
            {
              title: '[ME-01] by hand',
              status: 'skipped',
              failureMessages: [],
              meta: { manual: { steps: ['One', 'Two'], expected: 'Three' } },
            },
          ],
        },
      ],
    });
    expect(result).toEqual({
      title: '[ME-01] by hand',
      status: 'skipped',
      manual: { steps: ['One', 'Two'], expected: 'Three' },
    });
  });

  it.each([
    ['text', 'steps'],
    ['no steps', { expected: 'x' }],
    ['steps that are no list', { steps: 'no', expected: 'x' }],
    ['an empty list', { steps: [], expected: 'x' }],
    ['steps that are not text', { steps: ['One', 2], expected: 'x' }],
  ])('does not take %s for a check that only a person can make', (_what, manual) => {
    const [result] = resultsOfVitestReport({
      testResults: [
        {
          name: 'a',
          status: 'passed',
          assertionResults: [
            { title: '[ME-01] a', status: 'skipped', failureMessages: [], meta: { manual } },
          ],
        },
      ],
    });
    expect(result).toEqual({ title: '[ME-01] a', status: 'skipped' });
  });

  it('says nothing of what they must find when the check does not say', () => {
    const [result] = resultsOfVitestReport({
      testResults: [
        {
          name: 'a',
          status: 'passed',
          assertionResults: [
            {
              title: '[ME-01] a',
              status: 'skipped',
              failureMessages: [],
              meta: { manual: { steps: ['One'] } },
            },
          ],
        },
      ],
    });
    expect(result?.manual).toEqual({ steps: ['One'], expected: '' });
  });

  it('takes the colours and the cut of a long message out', () => {
    const long = `${String.fromCharCode(27)}[31mred${String.fromCharCode(27)}[39m ${'x'.repeat(9000)}`;
    const [result] = resultsOfVitestReport({
      testResults: [
        {
          name: 'a',
          status: 'failed',
          assertionResults: [{ title: '[VI-10] a', status: 'failed', failureMessages: [long] }],
        },
      ],
    });
    expect(result?.message?.startsWith('red xxx')).toBe(true);
    expect(result?.message?.length).toBeLessThan(6200);
    expect(result?.message).toMatch(/\(cut\)$/);
  });

  it.each([null, 'text', 3, {}, { testResults: 'no' }, { testResults: [null] }])(
    'refuses what is not a report of Vitest: %j',
    (report) => {
      expect(() => resultsOfVitestReport(report)).toThrow(/report/i);
    },
  );
});

type Cli = {
  main: (options?: {
    argv?: string[];
    platform?: NodeJS.Platform;
    root?: string;
    env?: NodeJS.ProcessEnv;
    report?: string;
    timeoutMs?: number;
    stdout?: (line: string) => void;
    stderr?: (line: string) => void;
  }) => Promise<number>;
};

const CLI_FILE = join(ROOT, 'scripts', 'verify-windows.mjs');

async function loadCli(): Promise<Cli> {
  return (await import(/* @vite-ignore */ pathToFileURL(CLI_FILE).href)) as Cli;
}

const runCli = (...args: string[]): string =>
  execFileSync(process.execPath, [CLI_FILE, ...args], { cwd: ROOT, encoding: 'utf8' });

describe('verify-windows.mjs on this platform', () => {
  it.skipIf(!NOT_WINDOWS)(
    'says in one sentence that the checks run only on Windows, writes no report and exits 0',
    () => {
      const file = join(ROOT, 'windows-verification-report.md');
      const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
      const output = runCli();
      expect(output.trim().split('\n')).toHaveLength(1);
      expect(output).toContain('only on Windows');
      expect(output).toContain(process.platform);
      expect(output).toContain('npm run verify:windows -- --coverage');
      expect(output).toContain('docs/WINDOWS-VERIFICATION.md');
      expect(existsSync(file) ? readFileSync(file, 'utf8') : null).toBe(before);
    },
  );

  it('lists with --coverage which rows have an automated check and which are manual, and runs nothing', () => {
    const output = runCli('--coverage');
    expect(output).toMatch(/^AUTOMATED {2}VI-10 {2}Identify relevant application controls/m);
    expect(output).toMatch(/^AUTOMATED {2}DR-02 {2}/m);
    expect(output).toMatch(/^MANUAL {5}GU-04 {2}Emergency stop independent of AI reasoning$/m);
    expect(output).toMatch(/^AUTOMATED {2}WIN-HELPERS {2}/m);
    const rows = rowsInDoc(DOC);
    const lines = output.split('\n').filter((line) => /^(AUTOMATED|MANUAL) /.test(line));
    expect(lines).toHaveLength(rows.length + 1);
  });

  it('lists with --coverage the checks that a person makes, apart from the rows: they are no automated check of their row', () => {
    const output = runCli('--coverage');
    expect(output).toContain('Checks that a person makes');
    expect(output).toMatch(
      /^ {2}MANUAL {2}ME-01 {2}.*\(tests\/windows\/memoryFiles\.windows\.test\.ts\)$/m,
    );
  });

  it('finds the checklist and the checks whatever the folder it is started in', () => {
    const output = execFileSync(process.execPath, [CLI_FILE, '--coverage'], {
      cwd: tmpdir(),
      encoding: 'utf8',
    });
    expect(output).toMatch(/^AUTOMATED {2}VI-10 /m);
  });

  it('refuses an option that it does not know, with the usage and the code 2', () => {
    const done = spawnSync(process.execPath, [CLI_FILE, '--nope'], { cwd: ROOT, encoding: 'utf8' });
    expect(done.status).toBe(2);
    expect(done.stderr).toContain('--nope');
    expect(done.stderr).toContain('--coverage');
  });
});

describe('verify-windows.mjs on Windows (with a fake Vitest)', () => {
  const made: string[] = [];

  function fakeRoot(vitest: string | null): string {
    const root = mkdtempSync(join(tmpdir(), 'beekeeper-verify-test-'));
    made.push(root);
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'WINDOWS-VERIFICATION.md'), SMALL_DOC);
    mkdirSync(join(root, 'tests', 'windows'), { recursive: true });
    if (vitest !== null) {
      mkdirSync(join(root, 'node_modules', 'vitest'), { recursive: true });
      writeFileSync(join(root, 'node_modules', 'vitest', 'vitest.mjs'), vitest);
    }
    return root;
  }

  /**
   * A program in the place of Vitest: it leaves a note of what it was asked, writes the text that it was given where
   * `--outputFile` says (when it was given one) and ends with the code that it was given.
   */
  const vitestThat = (written: unknown, code = 0): string => {
    const content =
      written === null ? null : typeof written === 'string' ? written : JSON.stringify(written);
    return [
      "import { writeFileSync } from 'node:fs';",
      'const args = process.argv.slice(2);',
      'const seen = { args, verify: process.env.BEEKEEPER_WINDOWS_VERIFY, cwd: process.cwd() };',
      'writeFileSync(process.env.FAKE_SEEN, JSON.stringify(seen));',
      `const content = ${JSON.stringify(content)};`,
      "if (content !== null) writeFileSync(args[args.indexOf('--outputFile') + 1], content);",
      `process.exit(${String(code)});`,
    ].join('\n');
  };

  async function run(vitest: string | null, timeoutMs?: number) {
    const root = fakeRoot(vitest);
    const seen = join(root, 'seen.json');
    const report = join(root, 'out', 'report.md');
    const out: string[] = [];
    const err: string[] = [];
    const cli = await loadCli();
    const code = await cli.main({
      argv: [],
      platform: 'win32',
      root,
      env: { ...process.env, FAKE_SEEN: seen },
      report,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    });
    return {
      code,
      out: out.join('\n'),
      err: err.join('\n'),
      report: existsSync(report) ? readFileSync(report, 'utf8') : null,
      seen: existsSync(seen)
        ? (JSON.parse(readFileSync(seen, 'utf8')) as {
            args: string[];
            verify: string;
            cwd: string;
          })
        : null,
      root,
    };
  }

  afterAll(() => {
    for (const folder of made) {
      // A link to the node_modules of the project is taken away first, so that nothing that follows it can reach the project.
      const link = join(folder, 'node_modules');
      if (existsSync(link) && lstatSync(link).isSymbolicLink()) {
        try {
          unlinkSync(link);
        } catch {
          rmdirSync(link);
        }
      }
      rmSync(folder, { recursive: true, force: true });
    }
  });

  const passing = {
    testResults: [
      {
        name: '/r/tests/windows/a.windows.test.ts',
        status: 'passed',
        message: '',
        assertionResults: [
          { ancestorTitles: [], title: '[VI-10] a', status: 'passed', failureMessages: [] },
        ],
      },
    ],
  };
  const failing = {
    testResults: [
      {
        name: '/r/tests/windows/a.windows.test.ts',
        status: 'failed',
        message: '',
        assertionResults: [
          {
            ancestorTitles: [],
            title: '[VI-10] a',
            status: 'failed',
            failureMessages: ['AssertionError: boom'],
          },
        ],
      },
    ],
  };

  it('runs Vitest with the Windows config and the variable that switches the checks on, in the root of the project', async () => {
    const done = await run(vitestThat(passing));
    expect(done.seen?.verify).toBe('1');
    expect(done.seen?.cwd).toBe(done.root);
    const args = done.seen?.args ?? [];
    expect(args.slice(0, 5)).toEqual([
      'run',
      '--config',
      'vitest.windows.config.mts',
      '--reporter=json',
      '--outputFile',
    ]);
    expect(args[5]).toMatch(/\.json$/);
    expect(args.slice(6)).toEqual(['--reporter=default', '--maxWorkers=1']);
  });

  it('puts what Vitest printed in the report when the JSON report gives no reason', async () => {
    const hook = {
      testResults: [
        {
          name: '/r/tests/windows/a.windows.test.ts',
          status: 'failed',
          message: '',
          assertionResults: passing.testResults[0]!.assertionResults,
        },
      ],
    };
    const printed = vitestThat(hook, 1).replace(
      'process.exit(',
      "console.log('Error: EBUSY: resource busy or locked');\nprocess.exit(",
    );
    const done = await run(printed);
    expect(done.code).toBe(1);
    expect(done.report).toContain('did not end cleanly');
    expect(done.report).toContain('EBUSY: resource busy or locked');
  });

  it('prints a line per row, writes the report and exits 0 when the checks pass', async () => {
    const done = await run(vitestThat(passing));
    expect(done.code).toBe(0);
    expect(done.out).toContain('PASS  VI-10  Identify controls (1 check)');
    expect(done.out).toContain('MANUAL  GU-04  Emergency stop');
    expect(done.report).toContain('| VI-10 | Identify controls | PASS | 1 passed |');
    expect(done.report).toContain('win32');
    expect(done.out).toContain('report.md');
  });

  it('exits 1 and puts the failure in the report when a check fails', async () => {
    const done = await run(vitestThat(failing, 1));
    expect(done.code).toBe(1);
    expect(done.out).toContain('FAIL  VI-10');
    expect(done.report).toContain('```\nAssertionError: boom\n```');
  });

  it('does not take a run for good when Vitest ended with an error that no check explains', async () => {
    const done = await run(vitestThat(passing, 1));
    expect(done.code).toBe(1);
    expect(done.out).toContain('FAIL  WIN-HELPERS');
    expect(done.report).toMatch(/Vitest ended with the code 1/);
  });

  it('exits 2, and writes no report, when Vitest leaves no report', async () => {
    const done = await run(vitestThat(null));
    expect(done.code).toBe(2);
    expect(done.err).toMatch(/no (JSON )?report/i);
    expect(done.report).toBeNull();
  });

  it('exits 2, and writes no report, when the report is not JSON or not a report of Vitest', async () => {
    for (const bad of ['not json at all', '{"nothing":1}']) {
      const done = await run(vitestThat(bad));
      expect(done.code).toBe(2);
      expect(done.err).toMatch(/report/i);
      expect(done.report).toBeNull();
    }
  });

  it('exits 2 and says what to do when Vitest is not installed', async () => {
    const done = await run(null);
    expect(done.code).toBe(2);
    expect(done.err).toContain('npm install');
    expect(done.report).toBeNull();
  });

  it('stops Vitest that does not end in time, and exits 2', async () => {
    const done = await run('setInterval(() => {}, 1000);', 400);
    expect(done.code).toBe(2);
    expect(done.err).toMatch(/did not finish/);
    expect(done.report).toBeNull();
  });

  // On Windows the real checks would open a window and ask Windows about it: that is what `npm run verify:windows` is for.
  it.skipIf(!NOT_WINDOWS)(
    'works with the real Vitest on this machine, where every check is skipped, and fails none',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'beekeeper-verify-real-'));
      made.push(dir);
      const report = join(dir, 'report.md');
      const out: string[] = [];
      const err: string[] = [];
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !name.startsWith('VITEST')),
      );
      const cli = await loadCli();
      const code = await cli.main({
        argv: [],
        platform: 'win32',
        root: ROOT,
        env,
        report,
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
      });
      expect({ code, err }).toEqual({ code: 0, err: [] });
      const text = out.join('\n');
      expect(text).toMatch(/^SKIPPED {2}VI-10 {2}/m);
      expect(text).toMatch(/^SKIPPED {2}WIN-HELPERS {2}/m);
      expect(text).toMatch(/^MANUAL {2}GU-04 {2}/m);
      expect(readFileSync(report, 'utf8')).toMatch(/^\| VI-10 \| .* \| SKIPPED \| \d+ skipped \|/m);
    },
    180_000,
  );

  /** A test file of the kind that tests/windows holds, with every way that a test ends and that the report must keep apart. */
  const SAMPLE = [
    "import { describe, expect, it } from 'vitest';",
    "describe('[DR-02] a group with a tag', () => {",
    "  it('passes and says what it saw', ({ task }) => {",
    "    task.meta['observed'] = ['the box gave only its value'];",
    '    expect(1).toBe(1);',
    '  });',
    '});',
    "it('[VI-10] fails with a message', () => {",
    "  expect(1, 'one is not two').toBe(2);",
    '});',
    "it('[VI-09] skips itself', ({ skip }) => {",
    "  skip(true, 'not on this screen');",
    '});',
    "it.skip('[GU-04] is skipped', () => {});",
    "it.todo('[GU-05] is still to do');",
    "it('[DR-02] is made by a person', ({ task, skip }) => {",
    "  task.meta['manual'] = { steps: ['Open the page', 'Look at the list'], expected: 'It lists tea' };",
    "  skip(true, 'a person makes this check');",
    '});',
    '',
  ].join('\n');

  it('reads what the real Vitest reports of a test that passed, failed, skipped itself, was skipped or is to do, and of a tagged group', async () => {
    const root = mkdtempSync(join(tmpdir(), 'beekeeper-verify-sample-'));
    made.push(root);
    mkdirSync(join(root, 'docs'), { recursive: true });
    mkdirSync(join(root, 'tests', 'windows'), { recursive: true });
    writeFileSync(join(root, 'docs', 'WINDOWS-VERIFICATION.md'), SMALL_DOC);
    copyFileSync(join(ROOT, 'vitest.windows.config.mts'), join(root, 'vitest.windows.config.mts'));
    symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'), 'junction');
    writeFileSync(join(root, 'tests', 'windows', 'sample.windows.test.ts'), SAMPLE);
    const report = join(root, 'report.md');
    const out: string[] = [];
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith('VITEST')),
    );
    const cli = await loadCli();
    const code = await cli.main({
      argv: [],
      platform: 'win32',
      root,
      env,
      report,
      stdout: (line) => out.push(line),
      stderr: (line) => out.push(line),
    });
    const text = out.join('\n');
    expect(text).toContain('SKIPPED  VI-09  Summarize windows (1 check, none ran)');
    expect(text).toContain('FAIL  VI-10  Identify controls (1 check, 1 failed)');
    expect(text).toContain('PASS  DR-02  Click and type (1 check)');
    expect(text).toContain('  MANUAL  DR-02  is made by a person');
    expect(text).toContain('SKIPPED  GU-04  Emergency stop (1 check, none ran)');
    expect(text).toMatch(/^SKIPPED {2}GU-05 {2}unknown row/m);
    expect(code).toBe(1);
    const written = readFileSync(report, 'utf8');
    expect(written).toMatch(/^```\r?\nAssertionError: one is not two: expected 1 to be 2/m);
    expect(written).toContain('## Observations');
    expect(written).toContain(
      '- DR-02, [DR-02] a group with a tag > passes and says what it saw: the box gave only its value',
    );
    expect(written).toContain('## Manual checks');
    expect(written).toContain('### DR-02: Click and type');
    expect(written).toContain('**is made by a person**');
    expect(written).toContain('1. Open the page\n2. Look at the list');
    expect(written).toContain('Expected: It lists tea');
  }, 180_000);
});

function listFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(folder, entry.name)) : [join(folder, entry.name)],
  );
}

describe('the Windows checks (tests/windows)', () => {
  const files = listFiles(join(ROOT, 'tests', 'windows'))
    .filter((file) => file.endsWith('.test.ts'))
    .map((file) => relative(ROOT, file).replace(/\\/g, '/'));
  // A row of the roadmap whose checks are in but whose steps are not in the checklist yet is told by the report as a row that is not in
  // the checklist: a tag that is no row at all is a typo, and that is what is looked for here.
  const roadmap = readFileSync(join(ROOT, 'docs', 'ROADMAP.md'), 'utf8');
  const rows = new Set([
    ...rowsInDoc(DOC).map((row) => row.id),
    ...PSEUDO_ROWS.map((row) => row.id),
    ...[...roadmap.matchAll(/^\|\s*([A-Z]{2,3}-\d{2})\s*\|/gm)].map((found) => found[1] ?? ''),
  ]);

  it('are there', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it('know the rows of the roadmap, so that a tag is held to them', () => {
    expect(rows.has('VI-10')).toBe(true);
    expect(rows.has('ME-12')).toBe(true);
    expect(rows.has('WIN-HELPERS')).toBe(true);
    expect(rows.has('ZZ-99')).toBe(false);
  });

  it.each(files)('%s is gated on Windows and on BEEKEEPER_WINDOWS_VERIFY=1', (file) => {
    const source = readFileSync(join(ROOT, file), 'utf8');
    expect(source).toMatch(
      /const enabled =\s+process\.platform === 'win32'\s+&&\s+process\.env\['BEEKEEPER_WINDOWS_VERIFY'\] === '1';/,
    );
    expect(source).toContain('describe.skipIf(!enabled)(');
    // Nothing that asks Windows for anything may run on the way in: the groups hold it all.
    const outside = source.split('describe.skipIf(!enabled)(')[0] ?? '';
    expect(outside).not.toMatch(/\b(beforeAll|afterAll)\(/);
  });

  it.each(files)('%s tags every check with rows of the roadmap, or with WIN-HELPERS', (file) => {
    const source = readFileSync(join(ROOT, file), 'utf8');
    const titles = testTitlesInSource(source);
    const checks = titles.filter((entry) => entry.kind !== 'describe');
    expect(checks.length).toBeGreaterThan(0);
    expect(
      checks.filter((entry) => rowsOfTitle(entry.title).length === 0).map((entry) => entry.title),
    ).toEqual([]);
    // The tags of the checks that a person makes are held to the rows too, though they are no automated check of a row.
    expect(
      titles.flatMap((entry) => rowsOfTitle(entry.title)).filter((row) => !rows.has(row)),
    ).toEqual([]);
  });
});

const PWSH = pwsh7Path();

describe.skipIf(!existsSync(PWSH))(
  'the machinery of the Windows checks, run by PowerShell 7',
  () => {
    const flags = ['-NoProfile', '-NonInteractive'] as const;
    const folders: string[] = [];

    function privateFolder(): string {
      const folder = mkdtempSync(join(tmpdir(), 'beekeeper-verify-ps-'));
      folders.push(folder);
      return folder;
    }

    it('parses every helper script of the app without an error, and does not skip one', () => {
      const scripts = join(ROOT, 'resources', 'scripts');
      const home = privateFolder();
      const parsed = parseScripts({
        executable: PWSH,
        flags,
        folder: scripts,
        env: unixPrivateEnv(home),
      });
      const wanted = readdirSync(scripts)
        .filter((name) => name.endsWith('.ps1'))
        .sort();
      expect(parsed.map((script) => script.file)).toEqual(wanted);
      expect(parsed.flatMap((script) => script.errors)).toEqual([]);
    });

    it('tells the line, the column and the words of a syntax error, and parses the script of the throw-away window', () => {
      const home = privateFolder();
      const scripts = join(home, 'scripts');
      mkdirSync(scripts);
      writeFileSync(join(scripts, 'fine.ps1'), 'Write-Output 1\n');
      writeFileSync(join(scripts, 'broken.ps1'), 'Write-Output 1\n$x = (1 +\n');
      writeFileSync(join(scripts, 'window.ps1'), buildWindowScript(`${WINDOW_TITLE_PREFIX}123456`));
      const parsed = parseScripts({
        executable: PWSH,
        flags,
        folder: scripts,
        env: unixPrivateEnv(home),
      });
      expect(parsed.map((script) => script.file)).toEqual(['broken.ps1', 'fine.ps1', 'window.ps1']);
      const byFile = new Map(parsed.map((script) => [script.file, script.errors]));
      expect(byFile.get('fine.ps1')).toEqual([]);
      expect(byFile.get('window.ps1')).toEqual([]);
      expect(byFile.get('broken.ps1')?.[0]).toMatch(/^\d+:\d+ .*\S/);
      expect(byFile.get('broken.ps1')?.length).toBeGreaterThan(0);
    });

    afterAll(() => {
      for (const folder of folders) rmSync(folder, { recursive: true, force: true });
    });
  },
);

describe.skipIf(!existsSync(PWSH))(
  'startThrowawayWindow, with PowerShell 7 and scripts that stand in for the form',
  () => {
    const folders: string[] = [];
    const folder = (): string => {
      const made = mkdtempSync(join(tmpdir(), 'beekeeper-verify-start-'));
      folders.push(made);
      return made;
    };
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
      }
    };
    const shell = { executable: PWSH, flags: ['-NoProfile', '-NonInteractive'] } as const;
    /** The line that the form prints once it is shown, as a script of PowerShell writes it. */
    const printing = (pid: string): string =>
      `[Console]::Out.WriteLine('{"pid":' + ${pid} + ',"handle":"123456","firstVisible":7}')`;
    const start = (script: string, startTimeoutMs?: number) => {
      const tempRoot = folder();
      const started = startThrowawayWindow({
        shell,
        script: () => script,
        tempRoot,
        env: unixPrivateEnv(folder()),
        ...(startTimeoutMs === undefined ? {} : { startTimeoutMs }),
      });
      return { tempRoot, started };
    };
    const pidIn = (file: string): number => Number(readFileSync(file, 'utf8').trim());

    afterAll(() => {
      for (const made of folders) rmSync(made, { recursive: true, force: true });
    });

    it('waits for the line that the form prints, tells its process, handle and title, and on stop ends that process only and removes its folder', async () => {
      const { tempRoot, started } = start(
        [
          "[Console]::Out.WriteLine('a notice that is not the line')",
          printing('$PID'),
          'Start-Sleep -Seconds 120',
        ].join('\n'),
      );
      const shown = await started;
      expect(shown.handle).toBe('123456');
      expect(shown.firstVisible).toBe(7);
      expect(shown.title).toMatch(/^Beekeeper verify window \d{6}$/);
      expect(alive(shown.pid)).toBe(true);
      expect(readdirSync(tempRoot)).toHaveLength(1);
      await shown.stop();
      expect(alive(shown.pid)).toBe(false);
      expect(readdirSync(tempRoot)).toEqual([]);
      expect(alive(process.pid)).toBe(true);
    }, 60_000);

    it('keeps the line that the shell printed just before it ended', async () => {
      const { started } = start(`${printing('$PID')}\nexit 0`);
      const shown = await started;
      expect(shown.handle).toBe('123456');
      await shown.stop();
    }, 60_000);

    it('says what the shell said when it ends before the window is shown, and removes its folder', async () => {
      const { tempRoot, started } = start(
        "[Console]::Error.WriteLine('the form could not be set up')\nexit 3",
      );
      await expect(started).rejects.toThrow(
        /ended with 3 before the window was shown.*the form could not be set up/s,
      );
      expect(readdirSync(tempRoot)).toEqual([]);
    }, 60_000);

    it('gives up on a window that is never shown, ends the shell and removes its folder', async () => {
      const pidFile = join(folder(), 'pid.txt');
      const { tempRoot, started } = start(
        `$PID | Set-Content -LiteralPath '${pidFile}'\nStart-Sleep -Seconds 120`,
        6000,
      );
      await expect(started).rejects.toThrow(/was not shown within 6 seconds/);
      expect(alive(pidIn(pidFile))).toBe(false);
      expect(readdirSync(tempRoot)).toEqual([]);
    }, 60_000);

    it('refuses a window that belongs to another process, ends the shell that was started, and leaves that other process alone', async () => {
      const pidFile = join(folder(), 'pid.txt');
      const { tempRoot, started } = start(
        `$PID | Set-Content -LiteralPath '${pidFile}'\n${printing(String(process.pid))}\nStart-Sleep -Seconds 120`,
      );
      await expect(started).rejects.toThrow(
        /belongs to the process \d+, not to the PowerShell that was started/,
      );
      expect(pidIn(pidFile)).not.toBe(process.pid);
      expect(alive(pidIn(pidFile))).toBe(false);
      expect(alive(process.pid)).toBe(true);
      expect(readdirSync(tempRoot)).toEqual([]);
    }, 60_000);
  },
);

describe.skipIf(!existsSync(PWSH))('holdFile, with PowerShell 7', () => {
  const folders: string[] = [];
  const folder = (): string => {
    const made = mkdtempSync(join(tmpdir(), 'beekeeper-verify-hold-test-'));
    folders.push(made);
    return made;
  };
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  };
  const shell = { executable: PWSH, flags: ['-NoProfile', '-NonInteractive'] } as const;
  const options = (tempRoot: string) => ({ shell, tempRoot, env: unixPrivateEnv(folder()) });
  /** Whether a program that opens the file as the holder does (nobody else may have it) is let in: what Windows says is `refused`. */
  const opening = (file: string): string =>
    spawnSync(
      PWSH,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `try { $s = [System.IO.File]::Open('${file}', 'Open', 'Read', 'None'); $s.Close(); 'opened' } catch { 'refused' }`,
      ],
      { encoding: 'utf8', env: { ...process.env, ...unixPrivateEnv(folder()) } },
    ).stdout.trim();

  afterAll(() => {
    for (const made of folders) rmSync(made, { recursive: true, force: true });
  });

  it('is written in ASCII only, and parses', () => {
    expect([...HOLDER_SCRIPT].filter((character) => character.charCodeAt(0) > 127)).toEqual([]);
    const scripts = folder();
    writeFileSync(join(scripts, 'hold.ps1'), HOLDER_SCRIPT);
    expect(
      parseScripts({
        executable: PWSH,
        flags: ['-NoProfile', '-NonInteractive'],
        folder: scripts,
        env: unixPrivateEnv(folder()),
      }),
    ).toEqual([{ file: 'hold.ps1', errors: [] }]);
  });

  it('holds the file in another process, so that no other program can open it, until that process lets go', async () => {
    const file = join(folder(), 'memory.bin');
    writeFileSync(file, 'old');
    const holder = await holdFile(file, 6000, options(folder()));
    try {
      expect(alive(holder.pid)).toBe(true);
      expect(holder.pid).not.toBe(process.pid);
      expect(opening(file)).toBe('refused');
      await holder.released;
      expect(opening(file)).toBe('opened');
    } finally {
      await holder.stop();
    }
  }, 60_000);

  it('ends the process that holds the file, and no other, when it is stopped: the file is let go, and its folder is removed', async () => {
    const file = join(folder(), 'memory.bin');
    writeFileSync(file, 'old');
    const tempRoot = folder();
    const holder = await holdFile(file, 120_000, options(tempRoot));
    expect(readdirSync(tempRoot)).toHaveLength(1);
    expect(opening(file)).toBe('refused');
    await holder.stop();
    await holder.released;
    expect(alive(holder.pid)).toBe(false);
    expect(alive(process.pid)).toBe(true);
    expect(opening(file)).toBe('opened');
    expect(readdirSync(tempRoot)).toEqual([]);
  }, 60_000);

  it('says what the shell said when the file cannot be held, and removes its folder', async () => {
    const tempRoot = folder();
    await expect(
      holdFile(join(folder(), 'there-is-no-such-file.bin'), 100, options(tempRoot)),
    ).rejects.toThrow(/ended with 3 before the file was held.*could not be held/s);
    expect(readdirSync(tempRoot)).toEqual([]);
  }, 60_000);

  it('takes the file that it holds for the path that it is given, whatever letters it has', async () => {
    const file = join(
      folder(),
      'Z\u00FCrich \u0141\u00F3d\u017A \u0416 \u65E5\u672C\u8A9E memory.bin',
    );
    writeFileSync(file, 'old');
    const holder = await holdFile(file, 6000, options(folder()));
    try {
      expect(opening(file)).toBe('refused');
    } finally {
      await holder.stop();
    }
  }, 60_000);
});

describe('the helpers of the Windows checks', () => {
  it('lazy makes a thing once however many checks ask for it, and gives each the same failure', async () => {
    let made = 0;
    const thing = lazy(() => {
      made += 1;
      return Promise.resolve('x');
    });
    expect(await thing.made()).toBeUndefined();
    expect(made).toBe(0);
    expect(await Promise.all([thing.get(), thing.get()])).toEqual(['x', 'x']);
    expect(made).toBe(1);
    expect(await thing.made()).toBe('x');
    const broken = lazy((): string => {
      throw new Error('it could not be made');
    });
    await expect(broken.get()).rejects.toThrow('it could not be made');
    await expect(broken.get()).rejects.toThrow('it could not be made');
    expect(await broken.made()).toBeUndefined();
  });

  it('observe says it in the output and keeps it in the result of the test, where the report takes it from', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const task = { meta: {} } as unknown as TestContext['task'];
    observe(task, 'one');
    observe(task, 'two');
    expect(task.meta.observed).toEqual(['one', 'two']);
    expect(info).toHaveBeenCalledWith('one');
    expect(info).toHaveBeenCalledWith('two');
    info.mockRestore();
  });

  it('markManual says on the task of a test that a person makes it, with a copy of the steps, where the report takes it from', () => {
    const task = { meta: {} } as unknown as TestContext['task'];
    const steps = ['One', 'Two'];
    markManual(task, { steps, expected: 'Three' });
    steps.push('added later');
    expect(task.meta.manual).toEqual({ steps: ['One', 'Two'], expected: 'Three' });
  });

  describe('visibleWindows', () => {
    const LISTED: ProbedWindow[] = [
      {
        id: '1',
        pid: 2,
        app: 'a.exe',
        title: 't',
        bounds: { x: 0, y: 0, width: 1, height: 1 },
        own: false,
      },
    ];
    const probeAnswering = (answer: () => ProbedWindow[] | null): WindowProbe => ({
      at: () => Promise.resolve(null),
      visible: () => Promise.resolve(answer()),
      foreground: () => Promise.resolve(null),
      activate: () => Promise.resolve(false),
    });

    it('asks again when the probe cannot tell for a moment', async () => {
      let asked = 0;
      const probe = probeAnswering(() => {
        asked += 1;
        return asked < 3 ? null : LISTED;
      });
      expect(await visibleWindows({ probe, loadFailure: () => null })).toBe(LISTED);
      expect(asked).toBe(3);
    });

    it('says that the probe could not tell when it never can, and why when its native module did not load', async () => {
      const never = probeAnswering(() => null);
      await expect(visibleWindows({ probe: never, loadFailure: () => null })).rejects.toThrow(
        /could not tell which windows.*3 times/,
      );
      await expect(
        visibleWindows({ probe: never, loadFailure: () => 'the file was not found' }),
      ).rejects.toThrow(/koffi.*could not be loaded: the file was not found/);
    });
  });

  it('windowsPrivateEnv gives the shell a temporary folder of its own', () => {
    const base = mkdtempSync(join(tmpdir(), 'beekeeper-verify-env-'));
    try {
      const env = windowsPrivateEnv(base);
      expect(env['TEMP']).toBe(join(base, 'temp'));
      expect(env['TMP']).toBe(join(base, 'temp'));
      expect(existsSync(join(base, 'temp'))).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('parseScripts says why when the shell cannot be started', () => {
    expect(() =>
      parseScripts({
        executable: join(tmpdir(), 'there-is-no-shell-called-this'),
        flags: [],
        folder: ROOT,
      }),
    ).toThrow(/PowerShell ended with null.*ENOENT/s);
  });
});

describe('the script of the throw-away window', () => {
  const script = buildWindowScript(`${WINDOW_TITLE_PREFIX}4821937`);

  it('is written in ASCII only, which is how Windows PowerShell 5.1 reads a file without a byte order mark', () => {
    expect([...script].filter((character) => character.charCodeAt(0) > 127)).toEqual([]);
  });

  it('builds the form that the checks rely on', () => {
    expect(script).toContain("'Beekeeper verify window 4821937'");
    expect(script).toContain('$form.TopMost = $false');
    expect(script).toContain('CenterScreen');
    expect(script).toContain('New-Object System.Drawing.Size(640, 420)');
    expect(script).toContain("AccessibleName = 'Press me'");
    expect(script).toContain("'Plain box'");
    expect(script).toContain("'Plain password'");
    expect(script).toContain('UseSystemPasswordChar = $true');
    expect(script).toContain("'P' + [char]0xFE0F + 'IN'");
    expect(script).toContain("'CONFIDENTIAL-PREFIX-' + ('x' * 400) + '-THE-END'");
    expect(script).toContain('ScrollToCaret()');
  });

  it.each([
    { text: 'plain', ps: "'plain'" },
    { text: '', ps: "''" },
    { text: "it's", ps: "'it''s'" },
    { text: 'P\ufe0fIN', ps: "'P' + [char]0xFE0F + 'IN'" },
    { text: '\u034f', ps: "'' + [char]0x034F" },
    { text: 'a\ud83d\ude00', ps: "'a' + [char]0xD83D + [char]0xDE00" },
  ])('writes the text $text as $ps', ({ text, ps }) => {
    expect(psString(text)).toBe(ps);
  });
});

/**
 * What `npm run verify:windows` does with data: no file, no process, no Windows call. The checklist of docs/WINDOWS-VERIFICATION.md
 * gives the rows; the titles of the automated checks (`tests/windows`) name the rows that they stand for, at their start (`[VI-10]
 * ...`, `[VI-09, VI-10] ...`); a run gives results; the summary says per row PASS, FAIL, SKIPPED or MANUAL, and is written for the
 * console and as the Markdown report. A row that has no automated check is MANUAL and never a guess. The types are in the `.d.mts`
 * next to this file.
 */

/** @typedef {import('./verifyWindowsCore.d.mts').DocRow} DocRow */
/** @typedef {import('./verifyWindowsCore.d.mts').CheckResult} CheckResult */
/** @typedef {import('./verifyWindowsCore.d.mts').CheckStatus} CheckStatus */
/** @typedef {import('./verifyWindowsCore.d.mts').RowSummary} RowSummary */
/** @typedef {import('./verifyWindowsCore.d.mts').Summary} Summary */

/** What a check says when its file failed and Vitest's JSON report names no reason: it leaves out a hook that failed in a `describe`. */
export const NO_REASON = 'Vitest did not say why.';

/** Rows of the harness itself, which are not rows of the roadmap: the helper scripts and the code that runs the checks. */
export const PSEUDO_ROWS = Object.freeze([
  Object.freeze({
    id: 'WIN-HELPERS',
    title: 'Helper scripts of the app and the code of the checks',
  }),
]);

const UNTAGGED_ID = 'UNTAGGED';
const PASS_NOTE = 'the remaining steps of the checklist are manual';
const MAX_MESSAGE_CHARS = 6000;

const ROW_HEADING = /^#{3,4} ([A-Z]{2,3}-\d{2}): (.+)$/;
const FENCE_OPENING = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSING = /^ {0,3}(`{3,}|~{3,})\s*$/;

/**
 * The rows of the manual checklist, in order, once each (the first heading of a row names it). A heading inside a code fence is
 * an example and not a row.
 * @param {string} markdown
 * @returns {DocRow[]}
 */
export function rowsInDoc(markdown) {
  /** @type {DocRow[]} */
  const rows = [];
  const seen = new Set();
  /** @type {string | null} */
  let fence = null;
  for (const line of markdown.split(/\r?\n/)) {
    if (fence === null) {
      const opening = FENCE_OPENING.exec(line);
      if (opening !== null) {
        fence = opening[1] ?? null;
        continue;
      }
    } else {
      const closing = FENCE_CLOSING.exec(line)?.[1];
      if (closing !== undefined && closing[0] === fence[0] && closing.length >= fence.length) {
        fence = null;
      }
      continue;
    }
    const found = ROW_HEADING.exec(line);
    const id = found?.[1];
    const title = found?.[2];
    if (id === undefined || title === undefined || seen.has(id)) continue;
    seen.add(id);
    rows.push({ id, title: title.trim() });
  }
  return rows;
}

/** An id as a tag names it: `VI-10`, `WIN-HELPERS`, and a typo such as `VI-1O`, which no row has and so is not silent. */
const ROW_ID = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const TAG_GROUP = /^\s*\[([^\]]*)\]/;

/**
 * The tags that start a title (`[VI-10] ...`, `[VI-09, VI-10] ...` or `[VI-09][VI-10] ...`) and what follows them. A tag in the
 * middle of a title, or one with a part that is no id, is none.
 * @param {string} title
 * @returns {{ ids: string[]; rest: string }}
 */
function tagsOfTitle(title) {
  /** @type {string[]} */
  const ids = [];
  let rest = title;
  for (;;) {
    const group = TAG_GROUP.exec(rest);
    if (group === null) break;
    const parts = (group[1] ?? '').split(',').map((part) => part.trim());
    if (!parts.every((part) => ROW_ID.test(part))) break;
    for (const part of parts) if (!ids.includes(part)) ids.push(part);
    rest = rest.slice(group[0].length);
  }
  return { ids, rest };
}

/**
 * The rows that a title names at its start: `[VI-10] ...`, `[VI-09, VI-10] ...` or `[VI-09][VI-10] ...`. A tag in the middle
 * of a title, or one with a part that is no id, names nothing.
 * @param {string} title
 * @returns {string[]}
 */
export function rowsOfTitle(title) {
  return tagsOfTitle(title).ids;
}

/**
 * A title without the tags that start it: `[VI-10, DR-02] the key is sealed` is `the key is sealed`.
 * @param {string} title
 * @returns {string}
 */
export function titleWithoutTags(title) {
  return tagsOfTitle(title).rest.trim();
}

/**
 * The source of a test file without its comments (strings are kept as they are), so that a test that is commented out does not
 * count as one.
 * @param {string} source
 */
function withoutComments(source) {
  let out = '';
  let at = 0;
  while (at < source.length) {
    const character = source[at];
    const next = source[at + 1];
    if (character === '/' && next === '/') {
      while (at < source.length && source[at] !== '\n') at += 1;
    } else if (character === '/' && next === '*') {
      const end = source.indexOf('*/', at + 2);
      at = end === -1 ? source.length : end + 2;
      out += ' ';
    } else if (character === "'" || character === '"' || character === '`') {
      let end = at + 1;
      while (end < source.length && source[end] !== character) end += source[end] === '\\' ? 2 : 1;
      out += source.slice(at, end + 1);
      at = end + 1;
    } else {
      out += character;
      at += 1;
    }
  }
  return out;
}

/** What can be inside a pair of parentheses with other pairs in it, to a depth: the condition of a `.skipIf(...)` may call things. */
const inside = (depth) =>
  depth === 0 ? String.raw`[^()]*` : String.raw`(?:[^()]|\(${inside(depth - 1)}\))*`;
const ARGUMENTS = String.raw`\(${inside(3)}\)`;

/**
 * `it(`, `test(` or `describe(`, with the modifiers that Vitest has (`.each(table)`, `.skipIf(condition)`, `.only`), and
 * `manualCheck(` (a check that a person makes: tests/windows/support/manual.ts), and the string that is the first argument of the
 * call that follows (`\x60` is the backtick).
 */
const TEST_CALL = new RegExp(
  String.raw`\b(it|test|describe|manualCheck)((?:\.[A-Za-z]+(?:${ARGUMENTS})?)*)\s*\(\s*(['"\x60])((?:\\[\s\S]|(?!\3)[^\\])*)\3`,
  'g',
);

/**
 * The titles of the tests and groups of a test file's text, as they are written, in order. A check that a person makes is of the
 * kind `manual`.
 * @param {string} source
 * @returns {{ kind: 'it' | 'test' | 'describe' | 'manual'; title: string }[]}
 */
export function testTitlesInSource(source) {
  /** @type {{ kind: 'it' | 'test' | 'describe' | 'manual'; title: string }[]} */
  const titles = [];
  for (const found of withoutComments(source).matchAll(TEST_CALL)) {
    const kind = found[1];
    const title = found[4] ?? '';
    if (kind === 'it' || kind === 'test' || kind === 'describe') titles.push({ kind, title });
    else if (kind === 'manualCheck') titles.push({ kind: 'manual', title });
  }
  return titles;
}

/**
 * The rows that the titles of a test file's text name, once each, in the order they are met. A check that a person makes is no
 * automated check of its row: the row is not counted as having one for it.
 * @param {string} source
 * @returns {string[]}
 */
export function taggedRowsInSource(source) {
  /** @type {string[]} */
  const rows = [];
  for (const { kind, title } of testTitlesInSource(source)) {
    if (kind === 'manual') continue;
    for (const id of rowsOfTitle(title)) if (!rows.includes(id)) rows.push(id);
  }
  return rows;
}

/**
 * @param {RowSummary['status']} status
 * @param {{ pseudo?: true; unknown?: true }} flags
 */
function noteOf(status, flags) {
  if (flags.unknown === true) {
    return 'not a row of docs/WINDOWS-VERIFICATION.md: a typo in a tag, or a check without one';
  }
  switch (status) {
    case 'PASS':
      return flags.pseudo === true
        ? 'checks of the helper scripts and of the code of the checks; not a row of the roadmap'
        : PASS_NOTE;
    case 'FAIL':
      return 'a check failed: see Failures';
    case 'SKIPPED':
      return 'the checks did not run (they run only on Windows, with BEEKEEPER_WINDOWS_VERIFY=1)';
    default:
      return 'no automated check: the steps in docs/WINDOWS-VERIFICATION.md are the only evidence';
  }
}

/**
 * @param {string} id
 * @param {string} title
 * @param {readonly CheckResult[]} checks the checks that name the row
 * @param {{ pseudo?: true; unknown?: true }} flags
 * @returns {RowSummary}
 */
function summariseRow(id, title, checks, flags) {
  // A check that a person makes is no automated check: it is listed with its steps and counts for nothing else.
  const automated = checks.filter((check) => check.manual === undefined);
  const failedChecks = automated.filter((check) => check.status === 'failed');
  const passed = automated.filter((check) => check.status === 'passed').length;
  const skipped = automated.filter((check) => check.status === 'skipped').length;
  /** @type {RowSummary['status']} */
  let status = 'MANUAL';
  if (failedChecks.length > 0) status = 'FAIL';
  else if (passed > 0) status = 'PASS';
  else if (skipped > 0) status = 'SKIPPED';
  return {
    id,
    title,
    status,
    checks: automated.length,
    passed,
    failed: failedChecks.length,
    skipped,
    failures: failedChecks.map((check) => ({ title: check.title, message: check.message ?? '' })),
    observations: automated.flatMap((check) =>
      (check.observed ?? []).map((text) => ({ title: check.title, text })),
    ),
    manual: checks.flatMap((check) =>
      check.manual === undefined
        ? []
        : [{ title: check.title, steps: [...check.manual.steps], expected: check.manual.expected }],
    ),
    note: noteOf(status, flags),
    ...flags,
  };
}

/**
 * Per row of the checklist what the automated checks found, in the order of the checklist; then the rows of the harness that
 * have a check; then the rows that no list has (a typo in a tag, a check without a tag), so that a check is never dropped.
 * @param {{ doc: string; results: readonly CheckResult[] }} input
 * @returns {Summary}
 */
export function summarise({ doc, results }) {
  const docRows = rowsInDoc(doc);
  const known = new Set([...docRows, ...PSEUDO_ROWS].map((row) => row.id));
  /** @type {Map<string, CheckResult[]>} */
  const byRow = new Map();
  /** @type {string[]} */
  const unknown = [];
  for (const result of results) {
    const tagged = rowsOfTitle(result.title);
    for (const id of tagged.length > 0 ? tagged : [UNTAGGED_ID]) {
      let checks = byRow.get(id);
      if (checks === undefined) {
        checks = [];
        byRow.set(id, checks);
        if (!known.has(id)) unknown.push(id);
      }
      checks.push(result);
    }
  }
  /** @type {Summary} */
  const summary = docRows.map((row) =>
    summariseRow(row.id, row.title, byRow.get(row.id) ?? [], {}),
  );
  for (const row of PSEUDO_ROWS) {
    const checks = byRow.get(row.id);
    if (checks !== undefined)
      summary.push(summariseRow(row.id, row.title, checks, { pseudo: true }));
  }
  for (const id of unknown) {
    const title =
      id === UNTAGGED_ID
        ? 'unknown row (checks without a row tag)'
        : 'unknown row (not in docs/WINDOWS-VERIFICATION.md): check the tag';
    summary.push(summariseRow(id, title, byRow.get(id) ?? [], { unknown: true }));
  }
  return summary;
}

/** @param {RowSummary} row */
function countsOf(row) {
  if (row.checks === 0) return '';
  const parts = [`${row.checks} check${row.checks === 1 ? '' : 's'}`];
  if (row.failed > 0) parts.push(`${row.failed} failed`);
  if (row.passed + row.failed === 0) parts.push('none ran');
  else if (row.skipped > 0) parts.push(`${row.skipped} skipped`);
  return ` (${parts.join(', ')})`;
}

/** @param {Summary} summary */
function totalsOf(summary) {
  const count = (/** @type {RowSummary['status']} */ status) =>
    summary.filter((row) => row.status === status).length;
  const rows = `${summary.length} row${summary.length === 1 ? '' : 's'}`;
  return `${rows}: ${count('PASS')} PASS, ${count('FAIL')} FAIL, ${count('SKIPPED')} SKIPPED, ${count('MANUAL')} MANUAL`;
}

/**
 * One line per row, `PASS  VI-10  Identify relevant application controls (4 checks)`, then one line under it for each check that a
 * person makes (`  MANUAL  VI-10  the key is sealed by Windows`), and a line of totals, which counts the rows.
 * @param {Summary} summary
 */
export function renderConsole(summary) {
  const lines = summary.flatMap((row) => [
    `${row.status}  ${row.id}  ${row.title}${countsOf(row)}`,
    ...(row.manual ?? []).map((one) => `  MANUAL  ${row.id}  ${titleWithoutTags(one.title)}`),
  ]);
  lines.push(`Total: ${totalsOf(summary)}`);
  return lines.join('\n');
}

/** @param {Summary} summary */
export function exitCodeOf(summary) {
  return summary.some((row) => row.status === 'FAIL') ? 1 : 0;
}

/** A cell of a Markdown table: a bar or a line end in it would break the table. */
const cell = (/** @type {string} */ text) =>
  text.replace(/\|/g, '\\|').replace(/\s*\r?\n\s*/g, ' ');

/** @param {RowSummary} row */
function checksOf(row) {
  if (row.checks === 0) return 'none';
  return [
    row.passed > 0 ? `${row.passed} passed` : '',
    row.failed > 0 ? `${row.failed} failed` : '',
    row.skipped > 0 ? `${row.skipped} skipped` : '',
  ]
    .filter((part) => part !== '')
    .join(', ');
}

/** A fence that a text cannot end early: longer than every run of backticks in it. */
function fenced(/** @type {string} */ text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${text === '' ? '(no message)' : text}\n${fence}`;
}

/**
 * The report that is written next to the project: what was run where, a line per row, the failures with their messages, what the
 * checks saw, and how to read all that.
 * @param {{ summary: Summary; platform: string; windowsVersion: string; nodeVersion: string; when: Date | string | number }} input
 */
export function renderReport({ summary, platform, windowsVersion, nodeVersion, when }) {
  const date = new Date(when);
  const lines = [
    '# Windows verification report',
    '',
    `- Date: ${Number.isNaN(date.getTime()) ? String(when) : date.toISOString()}`,
    `- Platform: ${platform}`,
    `- Windows version: ${windowsVersion}`,
    `- Node.js: ${nodeVersion}`,
    `- Summary: ${totalsOf(summary)}`,
    '',
    '| Row | Title | Status | Automated checks | Notes |',
    '| --- | --- | --- | --- | --- |',
    ...summary.map(
      (row) =>
        `| ${cell(row.id)} | ${cell(row.title)} | ${row.status} | ${checksOf(row)} | ${cell(row.note)} |`,
    ),
    '',
    '## Failures',
    '',
  ];
  const failing = summary.filter((row) => row.failures.length > 0);
  if (failing.length === 0) lines.push('No check failed.', '');
  // Checks that share a start (a shell that could not be run) all fail with one message: it is given once.
  /** @type {Map<string, string>} */
  const given = new Map();
  for (const row of failing) {
    for (const failure of row.failures) {
      const earlier = given.get(failure.message);
      if (earlier === undefined && failure.message !== '')
        given.set(failure.message, failure.title);
      lines.push(
        `**${row.id}: ${row.title}** (check: ${failure.title})`,
        '',
        fenced(
          earlier === undefined
            ? failure.message
            : `The same message as for the check "${earlier}".`,
        ),
        '',
      );
    }
  }
  const seen = summary.filter((row) => row.observations.length > 0);
  if (seen.length > 0) {
    lines.push(
      '## Observations',
      '',
      'What a check saw where Windows may differ. None of it is a failure.',
      '',
    );
    for (const row of seen) {
      for (const observation of row.observations) {
        lines.push(
          `- ${row.id}, ${observation.title}: ${observation.text.replace(/\s*\r?\n\s*/g, ' ')}`,
        );
      }
    }
    lines.push('');
  }
  const byHand = summary.filter((row) => (row.manual ?? []).length > 0);
  if (byHand.length > 0) {
    lines.push(
      '## Manual checks',
      '',
      'No program can make these checks: a person does, with the steps below, and what they find is the only evidence for what they cover. They were not run here.',
      '',
    );
    const oneLine = (/** @type {string} */ text) => text.replace(/\s*\r?\n\s*/g, ' ');
    for (const row of byHand) {
      lines.push(`### ${row.id}: ${oneLine(row.title)}`, '');
      for (const one of row.manual ?? []) {
        lines.push(
          `**${oneLine(titleWithoutTags(one.title))}**`,
          '',
          ...one.steps.map((step, at) => `${String(at + 1)}. ${oneLine(step)}`),
          '',
        );
        if (one.expected !== '') lines.push(`Expected: ${oneLine(one.expected)}`, '');
      }
    }
  }
  lines.push(
    '## How to read this',
    '',
    '- **PASS**: the automated checks of the row passed on this PC. That says nothing of the manual steps of the row in docs/WINDOWS-VERIFICATION.md, and every row has some.',
    '- **FAIL**: an automated check failed: its message is under Failures.',
    '- **SKIPPED**: the row has automated checks and none of them ran.',
    '- **MANUAL**: the row has no automated check: the steps in docs/WINDOWS-VERIFICATION.md are the only evidence.',
    '- **Manual checks**: checks that no program can make, listed with their steps when a row has any: a person makes them, and what they find is the only evidence for what they cover, whatever the status of the row.',
    '- A row moves from built to shipped only when its checklist steps were done too, and the other conditions were met: the rules are in docs/ROADMAP.md, "Rules for changing a status".',
    '',
  );
  return lines.join('\n');
}

/** An object with named parts, which is what a report of Vitest is made of: null for anything else. */
const recordOf = (/** @type {unknown} */ value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : null;

/** What a report of Vitest is not: said once, so that a run that wrote none is not mistaken for one that passed. */
const NOT_A_REPORT = 'This is not a report of Vitest (--reporter=json)';

/** Text of a message without the colour codes of a terminal, and cut to a length that a report can hold. */
function plain(/** @type {string} */ text) {
  const colours = new RegExp(String.fromCharCode(27) + '\\[[0-9;?]*[ -/]*[@-~]', 'g');
  const clean = text.replace(colours, '');
  return clean.length > MAX_MESSAGE_CHARS
    ? `${clean.slice(0, MAX_MESSAGE_CHARS)}\n... (cut)`
    : clean;
}

/** @param {unknown} status */
const statusOf = (status) => (status === 'passed' || status === 'failed' ? status : 'skipped');

/**
 * The title that names the rows of a test: its own when it starts with a tag, else the first group around it that does (the
 * title then says the way down to the test).
 * @param {Record<string, unknown>} test
 */
function titleOf(test) {
  const own = typeof test['title'] === 'string' ? test['title'] : String(test['fullName'] ?? '');
  if (rowsOfTitle(own).length > 0) return own;
  const groups = Array.isArray(test['ancestorTitles'])
    ? test['ancestorTitles'].filter((title) => typeof title === 'string')
    : [];
  const first = groups.findIndex((title) => rowsOfTitle(title).length > 0);
  return first < 0 ? own : [...groups.slice(first), own].join(' > ');
}

/** The file of a test as the project names it: from `tests/` on, with forward slashes. */
function fileLabel(/** @type {unknown} */ name) {
  const path = String(name ?? 'a test file').replace(/\\/g, '/');
  const at = path.lastIndexOf('/tests/');
  return at < 0 ? path : path.slice(at + 1);
}

/**
 * The steps of a check that a person makes, as its test left them in its meta (tests/windows/support/manual.ts): at least one step,
 * all of them text. Anything else is no such check.
 * @param {unknown} value
 * @returns {{ steps: string[]; expected: string } | null}
 */
function manualOf(value) {
  const steps = recordOf(value)?.['steps'];
  if (!Array.isArray(steps) || steps.length === 0) return null;
  if (!steps.every((step) => typeof step === 'string')) return null;
  const expected = recordOf(value)?.['expected'];
  return { steps: [...steps], expected: typeof expected === 'string' ? expected : '' };
}

/**
 * The checks in a JSON report of Vitest. A test that did not run (skipped, pending, to do) is skipped. A file that failed as a
 * whole while none of its tests did (an error on the way in, a hook that failed) is a failed check of WIN-HELPERS: such a file
 * must not read as a pass.
 * @param {unknown} report
 * @returns {CheckResult[]}
 */
export function resultsOfVitestReport(report) {
  const files = recordOf(report)?.['testResults'];
  if (!Array.isArray(files)) {
    throw new Error(`${NOT_A_REPORT}: it has no list of test results.`);
  }
  /** @type {CheckResult[]} */
  const results = [];
  for (const file of files) {
    const fileResult = recordOf(file);
    if (fileResult === null) throw new Error(`${NOT_A_REPORT}: a test file has no result.`);
    const tests = fileResult['assertionResults'];
    let failed = false;
    for (const test of Array.isArray(tests) ? tests : []) {
      const one = recordOf(test);
      if (one === null) throw new Error(`${NOT_A_REPORT}: a test has no result.`);
      /** @type {CheckResult} */
      const result = { title: titleOf(one), status: statusOf(one['status']) };
      if (result.status === 'failed') {
        failed = true;
        const messages = one['failureMessages'];
        result.message = plain((Array.isArray(messages) ? messages : []).map(String).join('\n\n'));
      }
      const observed = recordOf(one['meta'])?.['observed'];
      if (Array.isArray(observed) && observed.length > 0) result.observed = observed.map(String);
      const manual = manualOf(recordOf(one['meta'])?.['manual']);
      if (manual !== null) result.manual = manual;
      results.push(result);
    }
    if (fileResult['status'] === 'failed' && !failed) {
      const said =
        typeof fileResult['message'] === 'string' ? plain(fileResult['message']).trim() : '';
      results.push({
        title: `[WIN-HELPERS] ${fileLabel(fileResult['name'])} did not end cleanly`,
        status: 'failed',
        message: said === '' ? NO_REASON : said,
      });
    }
  }
  return results;
}

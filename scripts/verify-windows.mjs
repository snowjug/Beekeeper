#!/usr/bin/env node
// `npm run verify:windows`: runs the automated checks of tests/windows against the real Windows adapters (the window probe, the
// helper scripts under Windows PowerShell 5.1, the window reader), prints PASS, FAIL, SKIPPED or MANUAL for every row of
// docs/WINDOWS-VERIFICATION.md and writes windows-verification-report.md. A row that has no automated check is MANUAL, and a
// PASS says nothing of the manual steps of its row. A check that no program can make (`manualCheck`, tests/windows/support/manual.ts)
// runs nothing: it is listed under its row, in the console and in the report, with its steps. On another platform it says so and
// does nothing (exit 0).
//
//   node scripts/verify-windows.mjs              run the checks (Windows only)
//   node scripts/verify-windows.mjs --coverage   say which rows have an automated check and which are manual; runs nothing
//
// Exit codes: 0 nothing failed, 1 a check failed, 2 the checks could not be run (Vitest is missing, did not start, did not end,
// or left no readable report).
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { release, tmpdir, version } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NO_REASON,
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
} from './verifyWindowsCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOC = ['docs', 'WINDOWS-VERIFICATION.md'];
const REPORT_NAME = 'windows-verification-report.md';
/** The checks of a run take a minute or two: a run that takes this long is stuck. */
const DEFAULT_TIMEOUT_MS = 20 * 60_000;
const OUTPUT_TAIL_CHARS = 4000;

const USAGE = [
  'Usage: npm run verify:windows [-- --coverage]',
  '  (no option)  on Windows: runs the automated checks against the real Windows adapters, prints PASS, FAIL, SKIPPED or MANUAL',
  `               per row of docs/WINDOWS-VERIFICATION.md and writes ${REPORT_NAME}; on another platform it says so and does nothing`,
  '  --coverage   on every platform: lists which rows have an automated check and which are manual only; runs nothing',
].join('\n');

/** The files of the Windows checks, as paths from the root with forward slashes. */
function windowsTestFiles(root) {
  const walk = (folder) =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? walk(join(folder, entry.name)) : [join(folder, entry.name)],
    );
  const base = join(root, 'tests', 'windows');
  if (!existsSync(base)) return [];
  return walk(base)
    .filter((file) => file.endsWith('.test.ts'))
    .map((file) => relative(root, file).replace(/\\/g, '/'))
    .sort();
}

/** Says per row of the checklist whether a check of tests/windows names it, from the titles of the tests. Runs nothing. */
function coverage(root, out) {
  const rows = rowsInDoc(readFileSync(join(root, ...DOC), 'utf8'));
  const files = new Map();
  /** The checks that a person makes: no automated check of their rows, and listed apart. */
  const byHand = [];
  for (const file of windowsTestFiles(root)) {
    const source = readFileSync(join(root, file), 'utf8');
    for (const id of taggedRowsInSource(source)) {
      files.set(id, [...(files.get(id) ?? []), file]);
    }
    for (const entry of testTitlesInSource(source)) {
      if (entry.kind === 'manual') byHand.push({ file, title: entry.title });
    }
  }
  const line = (label, id, title, where) =>
    `${label.padEnd(9)}  ${id}  ${title}${where === undefined ? '' : `  (${where.join(', ')})`}`;
  const known = new Set([...rows, ...PSEUDO_ROWS].map((row) => row.id));
  out(
    `Rows of ${DOC.join('/')} and the automated checks of tests/windows that name them (nothing is run):`,
  );
  out('');
  for (const row of rows) {
    const where = files.get(row.id);
    out(line(where === undefined ? 'MANUAL' : 'AUTOMATED', row.id, row.title, where));
  }
  for (const row of PSEUDO_ROWS) {
    const where = files.get(row.id);
    if (where !== undefined) out(line('AUTOMATED', row.id, row.title, where));
  }
  for (const [id, where] of files) {
    if (!known.has(id)) out(line('UNKNOWN', id, 'a tag that is not a row of the checklist', where));
  }
  if (byHand.length > 0) {
    out('');
    out(
      'Checks that a person makes (the report lists their steps; they are no automated check of their rows):',
    );
    for (const { file, title } of byHand) {
      out(`  MANUAL  ${rowsOfTitle(title).join(', ')}  ${titleWithoutTags(title)}  (${file})`);
    }
  }
  const automated = rows.filter((row) => files.has(row.id)).length;
  out('');
  out(
    `${automated} of ${rows.length} rows have an automated check; the other ${rows.length - automated} are manual only. ` +
      `A check says nothing of the manual steps of its row: ${DOC.join('/')} has them for every row.`,
  );
  return 0;
}

/** Runs Vitest on the Windows config, with the checks switched on, and says how it ended; its report is a file. */
function runVitest({ entry, root, env, jsonFile, timeoutMs }) {
  return new Promise((done) => {
    const childEnv = { ...env, BEEKEEPER_WINDOWS_VERIFY: '1', NO_COLOR: '1' };
    // Both set, Node warns that the first is ignored; a message without colour codes is what goes in a report.
    delete childEnv.FORCE_COLOR;
    const child = spawn(
      process.execPath,
      [
        entry,
        'run',
        '--config',
        'vitest.windows.config.mts',
        '--reporter=json',
        '--outputFile',
        jsonFile,
        // What it prints is kept for the errors that the JSON report leaves out.
        '--reporter=default',
        '--maxWorkers=1',
      ],
      { cwd: root, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let tail = '';
    const keep = (chunk) => {
      tail = `${tail}${chunk}`.slice(-OUTPUT_TAIL_CHARS);
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let stuck = false;
    const timer = setTimeout(() => {
      stuck = true;
      child.kill();
    }, timeoutMs);
    const limit =
      timeoutMs >= 60_000
        ? `${Math.round(timeoutMs / 60_000)} minutes`
        : `${Math.max(1, Math.round(timeoutMs / 1000))} seconds`;
    child.once('error', (error) => {
      clearTimeout(timer);
      done({ problem: `Vitest could not be started: ${error.message}`, tail });
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      done(
        stuck
          ? { problem: `Vitest did not finish within ${limit} and was stopped.`, tail }
          : { code, tail },
      );
    });
  });
}

async function runChecks({ root, env, platform, report, timeoutMs, out, err }) {
  const entry = join(root, 'node_modules', 'vitest', 'vitest.mjs');
  if (!existsSync(entry)) {
    err(`Vitest is not installed (${entry} is missing): run "npm install" first.`);
    return 2;
  }
  const docFile = join(root, ...DOC);
  if (!existsSync(docFile)) {
    err(`The checklist ${docFile} is missing.`);
    return 2;
  }
  const doc = readFileSync(docFile, 'utf8');
  const work = mkdtempSync(join(tmpdir(), 'beekeeper-verify-report-'));
  try {
    const jsonFile = join(work, 'vitest-report.json');
    out(
      'Running the checks against the real Windows adapters. A small window opens and closes by itself: leave it alone. This takes a minute or two.',
    );
    const run = await runVitest({ entry, root, env, jsonFile, timeoutMs });
    if (run.problem !== undefined) {
      err(`${run.problem}\n${run.tail}`);
      return 2;
    }
    if (!existsSync(jsonFile)) {
      err(
        `Vitest ended with the code ${String(run.code)} and left no report (--reporter=json). What it printed last:\n${run.tail}`,
      );
      return 2;
    }
    let results;
    try {
      results = resultsOfVitestReport(JSON.parse(readFileSync(jsonFile, 'utf8')));
    } catch (error) {
      err(
        `The report of Vitest could not be read: ${error instanceof Error ? error.message : String(error)}\nWhat Vitest printed last:\n${run.tail}`,
      );
      return 2;
    }
    for (const result of results) {
      if (result.message === NO_REASON)
        result.message = `${NO_REASON} What it printed last:\n${run.tail}`;
    }
    // Vitest ends with an error that no test owns (an error that nothing caught, a worker that died): the run is not a pass.
    if (run.code !== 0 && results.every((result) => result.status !== 'failed')) {
      results.push({
        title: `[WIN-HELPERS] Vitest ended with the code ${String(run.code)} though no check failed`,
        status: 'failed',
        message: run.tail.trim() === '' ? 'Vitest printed nothing.' : run.tail,
      });
    }
    const summary = summarise({ doc, results });
    out(renderConsole(summary));
    mkdirSync(dirname(report), { recursive: true });
    writeFileSync(
      report,
      renderReport({
        summary,
        platform,
        windowsVersion: `${version()} (${release()})`,
        nodeVersion: process.version,
        when: new Date(),
      }),
      'utf8',
    );
    out(`The report is in ${report}`);
    out(
      `PASS says that the automated checks of a row passed on this PC, and nothing of its manual steps: ${DOC.join('/')} has them. MANUAL rows have no automated check.`,
    );
    return exitCodeOf(summary);
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/**
 * The command. Everything that it touches can be given (the platform, the root of the project, the environment, where the report
 * goes, how long Vitest may take, where it writes), which is how the tests run it here as if this were Windows. Resolves with the
 * exit code.
 */
export async function main(options = {}) {
  const argv = options.argv ?? process.argv.slice(2);
  const platform = options.platform ?? process.platform;
  const root = options.root ?? ROOT;
  const out = options.stdout ?? ((line) => process.stdout.write(`${line}\n`));
  const err = options.stderr ?? ((line) => process.stderr.write(`${line}\n`));
  const unknown = argv.filter((arg) => !['--coverage', '--help', '-h'].includes(arg));
  if (unknown.length > 0) {
    err(`Unknown option: ${unknown.join(' ')}`);
    err(USAGE);
    return 2;
  }
  if (argv.includes('--help') || argv.includes('-h')) {
    out(USAGE);
    return 0;
  }
  if (argv.includes('--coverage')) return coverage(root, out);
  if (platform !== 'win32') {
    out(
      `The checks of the real Windows adapters run only on Windows, and this is ${platform}: nothing was run and no report was written. "npm run verify:windows -- --coverage" lists which rows have an automated check, and ${DOC.join('/')} has the steps of every row.`,
    );
    return 0;
  }
  return runChecks({
    root,
    platform,
    env: options.env ?? process.env,
    report: options.report ?? join(root, REPORT_NAME),
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    out,
    err,
  });
}

function startedAsProgram() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync.native(entry) === realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsProgram()) {
  try {
    process.exitCode = await main();
  } catch (error) {
    process.stderr.write(
      `verify:windows failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}

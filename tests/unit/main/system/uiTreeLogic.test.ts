/**
 * The parts of `ui-tree.ps1` that decide what a model is told of a window, run by a real PowerShell: how a name is read as a
 * person reads it, the tell of a box that holds a secret, the words that a box gives, and the walk over the tree of the window
 * (what it lists, where it stops, what it says it did not read). Windows UI Automation is not on this machine, so a node is
 * stood in for by a small object that gives what the script reads of it, records what it is asked and fails where a case says
 * it does; the functions and the loop are the script's own text, cut out of it, and nothing of them is written again here (the
 * cases and the program that runs them are in `tests/unit/support/uiTreeDriver.ts`, and `tests/windows/uiTreeLogic.windows.test.ts`
 * runs the very same cases with Windows PowerShell 5.1, which is what the app uses). It is skipped wherever there is no
 * PowerShell 7 (the parts that are run only use what both have). Set BEEKEEPER_PWSH to the path of `pwsh` to use another place
 * than the default one. The program runs in a home directory of its own that is removed after.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SECRET_CASES,
  WALK_CASES,
  WORDS_CASES,
  pwsh7Path,
  runUiTreeCases,
  unixPrivateEnv,
  walkExpected,
  walkObserved,
  type UiTreeOutcome,
} from '../../support/uiTreeDriver';

const PWSH = pwsh7Path();
const available = existsSync(PWSH);

let outcome: UiTreeOutcome | null = null;

describe.skipIf(!available)('ui-tree.ps1, run by PowerShell', () => {
  beforeAll(() => {
    outcome = runUiTreeCases({
      executable: PWSH,
      flags: ['-NoProfile', '-NonInteractive'],
      env: unixPrivateEnv,
    });
  }, 180_000);

  // The walk itself needs Windows UI Automation, so a mistake of syntax in it (a brace that went missing in an edit) would
  // show only on Windows, as a helper that fails on its first line: the parser of PowerShell reads the whole script here.
  it('is a script that PowerShell reads without a single error of syntax', () => {
    const home = mkdtempSync(join(tmpdir(), 'beekeeper-uitree-parse-'));
    try {
      const script = join(process.cwd(), 'resources', 'scripts', 'ui-tree.ps1');
      const command = [
        '$errors = $null; $tokens = $null',
        `[void][System.Management.Automation.Language.Parser]::ParseFile('${script}', [ref]$tokens, [ref]$errors)`,
        '$errors | ForEach-Object { $_.Message + " (line " + $_.Extent.StartLineNumber + ")" }',
        'if ($errors.Count -gt 0) { exit 1 }',
      ].join('; ');
      const done = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-Command', command], {
        encoding: 'utf8',
        env: { ...process.env, ...unixPrivateEnv(home) },
      });
      expect({ status: done.status, errors: done.stdout.trim() }).toEqual({
        status: 0,
        errors: '',
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);

  describe('telling a box that holds a secret', () => {
    it.each(SECRET_CASES)('$key: secret is $secret', ({ key, secret }) => {
      expect(outcome?.secret[key]).toBe(secret);
    });
  });

  // On a PC of Turkish settings the capital of i is not I, and a pattern that is made there to match without regard to case does
  // not match PIN, API KEY or SECURITY CODE if it is made by the culture of the PC.
  describe('telling a box that holds a secret, on a PC of Turkish settings', () => {
    it.each(SECRET_CASES)('$key: secret is $secret', ({ key, secret }) => {
      expect(outcome?.secretTurkish[key]).toBe(secret);
    });
  });

  describe('the words that a box gives', () => {
    it.each(WORDS_CASES)('$key', ({ key, words, left, asked }) => {
      expect(outcome?.words[key]).toEqual({ words, left, asked });
    });

    it('never has a word of the value of a box that did not say which part of it was in view', () => {
      const answers = JSON.stringify(outcome?.words);
      expect(answers).not.toContain('CONFIDENTIAL-PREFIX');
      expect(answers).not.toContain('never seen');
    });
  });

  // The walk is the script's own text, from the lists that it starts with to the reply that it makes, run over a tree of
  // stand-ins for the nodes of UI Automation that give what the script reads and fail where a case says they do. What it
  // lists, what it says it did not read and what it says it could not read are held to what each case says.
  describe('walking the tree of a window', () => {
    it.each(WALK_CASES)('$key', ({ key, facts }) => {
      expect(walkObserved(facts, outcome?.walk[key])).toEqual(walkExpected(facts));
    });
  });
});

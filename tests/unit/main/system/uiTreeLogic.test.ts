/**
 * The parts of `ui-tree.ps1` that decide what a model is told of a window, run by a real PowerShell: how a name is read as a
 * person reads it, the tell of a box that holds a secret, and the words that a box gives. Windows UI Automation is not on
 * this machine, so a box is stood in for by a small object that records what it is asked; the functions are the script's own
 * text, cut out of it, and nothing of them is written again here (the cases and the program that runs them are in
 * `tests/unit/support/uiTreeDriver.ts`, and `tests/windows/uiTreeLogic.windows.test.ts` runs the very same cases with Windows
 * PowerShell 5.1, which is what the app uses). It is skipped wherever there is no PowerShell 7 (the parts that are run only use
 * what both have). Set BEEKEEPER_PWSH to the path of `pwsh` to use another place than the default one. The program runs in a
 * home directory of its own that is removed after.
 */
import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SECRET_CASES,
  WORDS_CASES,
  pwsh7Path,
  runUiTreeCases,
  unixPrivateEnv,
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
});

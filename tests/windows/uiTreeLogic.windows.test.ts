/**
 * The parts of `ui-tree.ps1` that decide what a model is told of a window (how a name is read as a person reads it, the tell of
 * a box that holds a secret, the words that a box gives), run by Windows PowerShell 5.1: the very cases that
 * `tests/unit/main/system/uiTreeLogic.test.ts` runs with PowerShell 7, here with the shell that the app uses, which has another
 * .NET (its text normalisation, its regular expressions, its JSON). A box is stood in for by a small object that records what
 * it is asked. Switched on by `npm run verify:windows`.
 */
import { describe, expect, it } from 'vitest';
import {
  SECRET_CASES,
  WORDS_CASES,
  runUiTreeCases,
  type UiTreeOutcome,
} from '../unit/support/uiTreeDriver';
import { lazy } from './support/lazy';
import {
  WINDOWS_POWERSHELL,
  WINDOWS_POWERSHELL_FLAGS,
  windowsPrivateEnv,
} from './support/powershell';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)('ui-tree.ps1, run by Windows PowerShell 5.1', () => {
  // One run of the shell for all the cases: starting it, and compiling the stand-ins, is the slow part.
  const outcome = lazy<UiTreeOutcome>(() =>
    runUiTreeCases({
      executable: WINDOWS_POWERSHELL,
      flags: WINDOWS_POWERSHELL_FLAGS,
      env: windowsPrivateEnv,
    }),
  );

  it.each(SECRET_CASES)('[VI-10] $key: secret is $secret', async ({ key, secret }) => {
    expect((await outcome.get()).secret[key]).toBe(secret);
  });

  // The Turkish settings of a PC change what the capital of i is: the pattern has to match without regard to them.
  it.each(SECRET_CASES)(
    '[VI-10] on a PC of Turkish settings, $key: secret is $secret',
    async ({ key, secret }) => {
      expect((await outcome.get()).secretTurkish[key]).toBe(secret);
    },
  );

  it.each(WORDS_CASES)('[VI-10] $key', async ({ key, words, left, asked }) => {
    expect((await outcome.get()).words[key]).toEqual({ words, left, asked });
  });

  it('[VI-10] never has a word of the value of a box that did not say which part of it was in view', async () => {
    const answers = JSON.stringify((await outcome.get()).words);
    expect(answers).not.toContain('CONFIDENTIAL-PREFIX');
    expect(answers).not.toContain('never seen');
  });
});

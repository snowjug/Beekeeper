/**
 * The helpers that the scripts of the doctor share (`resources/scripts/_doctor.ps1`), asked the same questions by a PowerShell that is given to the function and held to the same answers: the
 * unit tests run it with PowerShell 7 (the one on the machine of a builder), and `tests/windows/doctor.windows.test.ts` runs the very same cases with Windows PowerShell 5.1, which is what the app uses
 * (its way of rounding, of writing a number on a PC of another language, and of telling an exception are what these cases are about). The driver is ASCII, as every script is.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';

const SCRIPTS = join(process.cwd(), 'resources', 'scripts');
const quoted = (path: string): string => `'${path.replace(/'/g, "''")}'`;

const CASES = [
  '$out = [ordered]@{}',
  '$out.intNull = ConvertTo-JsonInt $null',
  '$out.int = ConvertTo-JsonInt 123456789012',
  '$out.intRounded = ConvertTo-JsonInt 1.6',
  '$out.dbl = ConvertTo-JsonDouble 1234.5678',
  '$out.dblWhole = ConvertTo-JsonDouble 12',
  '$out.dblSmall = ConvertTo-JsonDouble 0.004',
  '$out.dblNull = ConvertTo-JsonDouble $null',
  '$out.dblNaN = ConvertTo-JsonDouble ([double]::NaN)',
  '$out.dblInf = ConvertTo-JsonDouble ([double]::PositiveInfinity)',
  '$out.boolNull = ConvertTo-JsonNullableBool $null',
  '$out.boolTrue = ConvertTo-JsonNullableBool $true',
  '$out.boolFalse = ConvertTo-JsonNullableBool $false',
  // A PC whose language writes a decimal comma must still write JSON.
  "try { [System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::GetCultureInfo('de-DE') } catch { }",
  '$out.dblGerman = ConvertTo-JsonDouble 1234.5',
  '$out.intGerman = ConvertTo-JsonInt 1234567',
  '$out.gapDenied = Get-GapCode ([System.UnauthorizedAccessException]::new("x"))',
  '$out.gapWin32Denied = Get-GapCode ([System.ComponentModel.Win32Exception]::new(5))',
  '$out.gapWin32Other = Get-GapCode ([System.ComponentModel.Win32Exception]::new(2))',
  '$out.gapTimeout = Get-GapCode ([System.TimeoutException]::new("x"))',
  '$out.gapWrapped = Get-GapCode ([System.InvalidOperationException]::new("outer", [System.UnauthorizedAccessException]::new("inner")))',
  '$out.gapPlain = Get-GapCode ([System.Exception]::new("C:\\Users\\ana\\secret"))',
  '$out.gapNothing = Get-GapCode $null',
  "$out.gapWmiDenied = Get-WmiGapCode 'AccessDenied'",
  "$out.gapWmiMissing = Get-WmiGapCode 'InvalidClass'",
  "$out.gapWmiProvider = Get-WmiGapCode 'ProviderLoadFailure'",
  "$out.gapWmiOther = Get-WmiGapCode 'Failed'",
  "$out.gapWmiNothing = Get-WmiGapCode ''",
  '$gaps = New-Gaps',
  '$out.gapsType = $gaps.GetType().Name',
  '$out.gapsEmpty = ConvertTo-GapsJson $gaps',
  "Add-Gap $gaps 'cpu' 'denied'",
  "Add-Gap $gaps 'programs' 'timeout'",
  '$out.gaps = ConvertTo-GapsJson $gaps',
  "$out.hexChrome = ConvertFrom-HexText '6368726f6d65'",
  "$out.hexUnicode = @((ConvertFrom-HexText '4bc3a47365').ToCharArray() | ForEach-Object { [int]$_ })",
  "$out.hexEmpty = ConvertFrom-HexText ''",
  "$out.hexOdd = ConvertFrom-HexText 'abc'",
  "$out.hexNotHex = ConvertFrom-HexText 'zz'",
  "$out.hexUpper = ConvertFrom-HexText 'AB'",
  "$out.hexBadUtf8 = ConvertFrom-HexText 'ff'",
  "$out.hexDash = ConvertFrom-HexText (([System.Text.Encoding]::UTF8.GetBytes('-rf') | ForEach-Object { $_.ToString('x2') }) -join '')",
  '$out.nowMs = Get-NowMs',
  '$out.startMs = Get-StartMs ([System.Diagnostics.Process]::GetCurrentProcess())',
  '$out.startNone = Get-StartMs $null',
  '$out.sameExact = Test-SameMoment 1766318400000 1766318400000',
  '$out.sameOneAfter = Test-SameMoment 1766318400001 1766318400000',
  '$out.sameOneBefore = Test-SameMoment 1766318399999 1766318400000',
  '$out.sameTwoAfter = Test-SameMoment 1766318400002 1766318400000',
  '$out.sameTwoBefore = Test-SameMoment 1766318399998 1766318400000',
  '$out.sameNoStart = Test-SameMoment $null 1766318400000',
  '$out.sameNoMeasure = Test-SameMoment 1766318400000 $null',
  '[Console]::Out.Write(($out | ConvertTo-Json -Compress))',
];

export interface HelperRunOptions {
  /** `pwsh`, or `powershell.exe`. */
  executable: string;
  /** What goes before `-File`. */
  flags: readonly string[];
  /** The environment that keeps the shell inside a folder of its own. */
  env?: (folder: string) => NodeJS.ProcessEnv;
}

/** Runs every case in one PowerShell, and answers what it reported for each. Throws when it could not be run. */
export function runHelperCases(options: HelperRunOptions): Record<string, unknown> {
  const folder = mkdtempSync(join(tmpdir(), 'beekeeper-doctor-helpers-'));
  try {
    const driver = join(folder, 'driver.ps1');
    writeFileSync(
      driver,
      [
        `. ${quoted(join(SCRIPTS, '_common.ps1'))}`,
        `. ${quoted(join(SCRIPTS, '_doctor.ps1'))}`,
        ...CASES,
      ].join('\r\n'),
      'utf8',
    );
    const done = spawnSync(options.executable, [...options.flags, '-File', driver], {
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, ...options.env?.(folder) },
    });
    if (done.status !== 0) {
      const why = done.error === undefined ? '' : `${done.error.message} `;
      throw new Error(
        `PowerShell ended with ${String(done.status)}: ${why}${done.stderr}${done.stdout}`,
      );
    }
    const line =
      done.stdout
        .split(/\r?\n/)
        .filter((text) => text.startsWith('{'))
        .at(-1) ?? '';
    return JSON.parse(line) as Record<string, unknown>;
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** What the helpers must have said, one statement for each thing that matters about them. */
export const HELPER_EXPECTATIONS: ReadonlyArray<{
  name: string;
  check: (out: Record<string, unknown>, now: number) => void;
}> = [
  {
    name: 'write numbers as JSON does, whatever the language of the PC, and no number that JSON does not have',
    check: (out) => {
      expect(out['intNull']).toBe('null');
      expect(out['int']).toBe('123456789012');
      expect(out['intRounded']).toBe('2');
      expect(out['dbl']).toBe('1234.57');
      expect(out['dblWhole']).toBe('12');
      expect(out['dblSmall']).toBe('0');
      expect(out['dblNull']).toBe('null');
      expect(out['dblNaN']).toBe('null');
      expect(out['dblInf']).toBe('null');
      expect(out['dblGerman']).toBe('1234.5');
      expect(out['intGerman']).toBe('1234567');
    },
  },
  {
    name: 'say true, false or null, and a thing that could not be told is not false',
    check: (out) => {
      expect([out['boolNull'], out['boolTrue'], out['boolFalse']]).toEqual([
        'null',
        'true',
        'false',
      ]);
    },
  },
  {
    name: 'say why something could not be read in one word, however the exception is wrapped, and never in the text of it',
    check: (out) => {
      expect([
        out['gapDenied'],
        out['gapWin32Denied'],
        out['gapWin32Other'],
        out['gapTimeout'],
        out['gapWrapped'],
        out['gapPlain'],
        out['gapNothing'],
      ]).toEqual(['denied', 'denied', 'failed', 'timeout', 'denied', 'failed', 'failed']);
      expect([
        out['gapWmiDenied'],
        out['gapWmiMissing'],
        out['gapWmiProvider'],
        out['gapWmiOther'],
        out['gapWmiNothing'],
      ]).toEqual(['denied', 'unavailable', 'unavailable', 'failed', 'failed']);
    },
  },
  {
    name: 'keep the gaps as a list, and write them as the doctor reads them',
    check: (out) => {
      expect(out['gapsType']).toMatch(/^List/);
      expect(out['gapsEmpty']).toBe('[]');
      expect(JSON.parse(out['gaps'] as string)).toEqual([
        { part: 'cpu', code: 'denied' },
        { part: 'programs', code: 'timeout' },
      ]);
    },
  },
  {
    name: 'read a name that came as hexadecimal, as the UTF-8 that it was, and nothing that is not that',
    check: (out) => {
      expect(out['hexChrome']).toBe('chrome');
      expect(out['hexUnicode']).toEqual([75, 228, 115, 101]);
      expect(out['hexDash']).toBe('-rf');
      for (const key of ['hexEmpty', 'hexOdd', 'hexNotHex', 'hexUpper', 'hexBadUtf8']) {
        expect(out[key], key).toBeNull();
      }
    },
  },
  {
    name: 'tell the moment now, and when a process began, as the same kind of number, and none when it cannot be told',
    check: (out, now) => {
      expect(Math.abs((out['nowMs'] as number) - now)).toBeLessThan(120_000);
      const began = out['startMs'] as number;
      expect(began).toBeGreaterThan(now - 600_000);
      expect(began).toBeLessThanOrEqual(now);
      expect(out['startNone']).toBeNull();
    },
  },
  {
    name: 'take a moment that was read again to be the same moment to within a millisecond, and no more, and none that is not known',
    check: (out) => {
      expect([out['sameExact'], out['sameOneAfter'], out['sameOneBefore']]).toEqual([
        true,
        true,
        true,
      ]);
      expect([
        out['sameTwoAfter'],
        out['sameTwoBefore'],
        out['sameNoStart'],
        out['sameNoMeasure'],
      ]).toEqual([false, false, false, false]);
    },
  },
];

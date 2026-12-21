/**
 * The helper scripts of the doctor (`resources/scripts/doctor-*.ps1` and `_doctor.ps1`), run by a real PowerShell where there is one (PowerShell 7: it is what is on
 * this machine, and what both it and Windows PowerShell 5.1 do with the parts used here is the same). Windows itself is not here, so what the scripts read of it (WMI)
 * is a fake `Get-Rows` that is put in place of the real one in a copy of the folder; everything else is the script's own text, run as it is, and what it prints is held
 * to the very shapes that the doctor checks it against (`replies.ts`). The closing script is run against processes of this machine, so that what it does to a process
 * that is not the one that was measured is seen and not only read. The same scripts are run on Windows in `tests/windows/doctor.windows.test.ts`. Skipped wherever there
 * is no PowerShell 7 (set BEEKEEPER_PWSH to the path of `pwsh` to use another place than the default one).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseHealth, parsePrograms } from '@main/doctor/replies';
import { parseScriptReply } from '@main/system/powershell';
import { pwsh7Path, unixPrivateEnv } from '../../support/uiTreeDriver';

const PWSH = pwsh7Path();
const available = existsSync(PWSH) && process.platform === 'linux';
const SCRIPTS = join(process.cwd(), 'resources', 'scripts');
const DOCTOR_SCRIPTS = [
  '_doctor.ps1',
  'doctor-health.ps1',
  'doctor-programs.ps1',
  'doctor-close.ps1',
];

describe('the scripts of the doctor, as text', () => {
  it.each(DOCTOR_SCRIPTS)(
    '%s is written in ASCII only: Windows PowerShell 5.1 reads a file without a byte order mark in the ANSI code page',
    (file) => {
      const text = readFileSync(join(SCRIPTS, file), 'utf8');
      expect([...text].filter((character) => character.charCodeAt(0) > 127)).toEqual([]);
    },
  );

  it.each(DOCTOR_SCRIPTS)('%s uses nothing that only PowerShell 7 has', (file) => {
    const code = readFileSync(join(SCRIPTS, file), 'utf8')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(/\?\?|\?\.|&&|\|\|\s*\{|\s\?\s.*\s:\s/);
    // No cmdlet that costs more than the work: the first call of one takes ~90 ms, and ConvertTo-Json ~150 ms.
    expect(code).not.toMatch(
      /\b(ConvertTo-Json|Get-CimInstance|Get-WmiObject|Get-Counter|Get-Process)\b/,
    );
  });

  it('say what they read in numbers and in the words of a closed list, and never print the text of an error', () => {
    for (const file of ['doctor-health.ps1', 'doctor-programs.ps1', 'doctor-close.ps1']) {
      const code = readFileSync(join(SCRIPTS, file), 'utf8');
      expect(code, file).not.toMatch(/\$_\.Exception\.Message|\$_\.ToString\(\)|\$Error\[/);
      expect(code, file).toMatch(/Exit-Failure '[a-z-]+' '[A-Z][^']*\.'/);
    }
  });

  it('name the parameters that the readers and the fix hand to them, and no others', () => {
    const paramsOf = (file: string): string[] => {
      const text = readFileSync(join(SCRIPTS, file), 'utf8');
      const block = /^param\(([\s\S]*?)\n\)/m.exec(text)?.[1] ?? '';
      return [...block.matchAll(/\$([A-Za-z]+)\s*(?:=|,|\n|$)/g)]
        .map((match) => match[1] ?? '')
        .sort();
    };
    expect(paramsOf('doctor-health.ps1')).toEqual(['SampleMs']);
    expect(paramsOf('doctor-programs.ps1')).toEqual(['SampleMs', 'SkipPid']);
    // The runner adds the folder of what is compiled by itself, to the scripts that compile a helper.
    expect(paramsOf('doctor-close.ps1')).toEqual(['CacheDir', 'Mode', 'Targets', 'WaitMs']);
  });
});

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

describe.skipIf(!available)('the scripts of the doctor, run by PowerShell', () => {
  let home = '';
  let folder = '';
  const children: ChildProcess[] = [];

  const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
    ...process.env,
    ...unixPrivateEnv(home),
    ...extra,
  });

  function pwsh(args: string[], extra: NodeJS.ProcessEnv = {}): Ran {
    const done = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', ...args], {
      encoding: 'utf8',
      env: env(extra),
      timeout: 90_000,
    });
    return { status: done.status, stdout: done.stdout, stderr: done.stderr };
  }

  /**
   * A script of the folder, run with the loop of events of this program free: a process that is ended is a process of this one, and it is only gone for the one that
   * runs the script once this program has been told that it ended (`spawnSync` would hold that up, and the script would wait for a process that cannot go).
   */
  function scriptAsync(name: string, args: string[]): Promise<Ran> {
    return new Promise((resolve, reject) => {
      const started = spawn(
        PWSH,
        ['-NoProfile', '-NonInteractive', '-File', join(folder, name), ...args],
        {
          env: env(),
        },
      );
      let stdout = '';
      let stderr = '';
      started.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
      started.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
      started.on('error', reject);
      started.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  }

  /** What a script said, as the app reads it: the data of its reply, or the way that it failed. */
  const dataOf = (ran: Ran): unknown => parseScriptReply('doctor', ran.stdout);

  function command(source: string): Ran {
    const helpers = [
      `. '${join(folder, '_common.ps1')}'`,
      `. '${join(folder, '_doctor.ps1')}'`,
    ].join('; ');
    return pwsh(['-Command', `${helpers}; ${source}`]);
  }

  const start = (pid: number): number => {
    const ran = command(
      `[Console]::Out.Write((Get-StartMs ([System.Diagnostics.Process]::GetProcessById(${pid.toString()}))))`,
    );
    return Number(ran.stdout.trim());
  };

  const hexOf = (text: string): string => Buffer.from(text, 'utf8').toString('hex');

  function child(): number {
    const started = spawn('sleep', ['600'], { stdio: 'ignore' });
    children.push(started);
    if (started.pid === undefined) throw new Error('no process was started');
    return started.pid;
  }

  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return !children.some((one) => one.pid === pid && one.exitCode !== null);
    } catch {
      return false;
    }
  };

  /** A copy of the folder in which what Windows says (the rows of WMI) is what a case says it is. */
  function withRows(rows: string): string {
    const copy = mkdtempSync(join(home, 'scripts-'));
    for (const file of [...DOCTOR_SCRIPTS, '_common.ps1', '_windows.ps1']) {
      cpSync(join(SCRIPTS, file), join(copy, file));
    }
    writeFileSync(
      join(copy, '_doctor.ps1'),
      `${readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8')}\n${rows}\n`,
    );
    return copy;
  }

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'beekeeper-doctor-scripts-'));
    folder = join(home, 'scripts');
    mkdirSync(folder);
    for (const file of [...DOCTOR_SCRIPTS, '_common.ps1', '_windows.ps1']) {
      cpSync(join(SCRIPTS, file), join(folder, file));
    }
  });

  afterAll(() => {
    for (const one of children) one.kill('SIGKILL');
    rmSync(home, { recursive: true, force: true });
  });

  it('are read by PowerShell without a single error of syntax', () => {
    for (const file of DOCTOR_SCRIPTS) {
      const ran = pwsh([
        '-Command',
        [
          '$errors = $null; $tokens = $null',
          `[void][System.Management.Automation.Language.Parser]::ParseFile('${join(SCRIPTS, file)}', [ref]$tokens, [ref]$errors)`,
          '$errors | ForEach-Object { $_.Message + " (line " + $_.Extent.StartLineNumber + ")" }',
          'if ($errors.Count -gt 0) { exit 1 }',
        ].join('; '),
      ]);
      expect({ file, status: ran.status, errors: ran.stdout.trim() }).toEqual({
        file,
        status: 0,
        errors: '',
      });
    }
  }, 120_000);

  describe('the helpers that they share', () => {
    let out: Record<string, unknown> = {};

    beforeAll(() => {
      const ran = command(
        [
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
          "$out.hexUnicode = (ConvertFrom-HexText '4bc3a47365').ToCharArray() | ForEach-Object { [int]$_ }",
          "$out.hexEmpty = ConvertFrom-HexText ''",
          "$out.hexOdd = ConvertFrom-HexText 'abc'",
          "$out.hexNotHex = ConvertFrom-HexText 'zz'",
          "$out.hexUpper = ConvertFrom-HexText 'AB'",
          "$out.hexBadUtf8 = ConvertFrom-HexText 'ff'",
          "$out.hexDash = ConvertFrom-HexText (([System.Text.Encoding]::UTF8.GetBytes('-rf') | ForEach-Object { $_.ToString('x2') }) -join '')",
          '$out.nowMs = Get-NowMs',
          '$out.startMs = Get-StartMs ([System.Diagnostics.Process]::GetCurrentProcess())',
          '$out.startNone = Get-StartMs $null',
          '[Console]::Out.Write(($out | ConvertTo-Json -Compress))',
        ].join('\n'),
      );
      expect(ran.status, ran.stderr).toBe(0);
      out = JSON.parse(ran.stdout) as Record<string, unknown>;
    }, 120_000);

    it('write numbers as JSON does, whatever the language of the PC, and no number that JSON does not have', () => {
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
    });

    it('say true, false or null, and a thing that could not be told is not false', () => {
      expect([out['boolNull'], out['boolTrue'], out['boolFalse']]).toEqual([
        'null',
        'true',
        'false',
      ]);
    });

    it('say why something could not be read in one word, however the exception is wrapped, and never in the text of it', () => {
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
    });

    it('keep the gaps as a list, and write them as the doctor reads them', () => {
      expect(out['gapsType']).toMatch(/^List/);
      expect(out['gapsEmpty']).toBe('[]');
      expect(JSON.parse(out['gaps'] as string)).toEqual([
        { part: 'cpu', code: 'denied' },
        { part: 'programs', code: 'timeout' },
      ]);
    });

    it('read a name that came as hexadecimal, as the UTF-8 that it was, and nothing that is not that', () => {
      expect(out['hexChrome']).toBe('chrome');
      expect(out['hexUnicode']).toEqual([75, 228, 115, 101]);
      expect(out['hexDash']).toBe('-rf');
      for (const key of ['hexEmpty', 'hexOdd', 'hexNotHex', 'hexUpper', 'hexBadUtf8']) {
        expect(out[key], key).toBeNull();
      }
    });

    it('tell the moment now, and when a process began, as the same kind of number, and none when it cannot be told', () => {
      const now = Date.now();
      expect(Math.abs((out['nowMs'] as number) - now)).toBeLessThan(120_000);
      const began = out['startMs'] as number;
      expect(began).toBeGreaterThan(now - 600_000);
      expect(began).toBeLessThanOrEqual(now);
      expect(out['startNone']).toBeNull();
    });
  });

  describe('doctor-close.ps1', () => {
    const closing = (pid: number, began: number, name: string, mode = 'force'): Promise<Ran> =>
      scriptAsync('doctor-close.ps1', [
        '-Targets',
        `${pid.toString()}:${began.toString()}:${hexOf(name)}`,
        '-Mode',
        mode,
        '-WaitMs',
        '3000',
      ]);

    it('ends the process that was measured, and says that it was the one that was named and that it has ended', async () => {
      const pid = child();
      const began = start(pid);
      expect(began).toBeGreaterThan(0);
      const ran = await closing(pid, began, 'sleep');
      expect(dataOf(ran)).toEqual({ verified: 1, ended: 1, remaining: 0, denied: 0, gone: 0 });
      expect(alive(pid)).toBe(false);
    }, 120_000);

    it('leaves a process alone that began at another moment than the one that was measured: its id was taken by another program', async () => {
      const pid = child();
      const began = start(pid);
      for (const wrong of [began + 60_000, began - 60_000, began + 5]) {
        expect(dataOf(await closing(pid, wrong, 'sleep'))).toEqual({
          verified: 0,
          ended: 0,
          remaining: 0,
          denied: 0,
          gone: 1,
        });
        expect(alive(pid)).toBe(true);
      }
    }, 120_000);

    it('leaves a process alone that has another name than the one that was measured, in either mode', async () => {
      const pid = child();
      const began = start(pid);
      for (const mode of ['force', 'polite']) {
        expect(dataOf(await closing(pid, began, 'notsleep', mode))).toMatchObject({
          verified: 0,
          gone: 1,
        });
      }
      expect(alive(pid)).toBe(true);
    }, 120_000);

    it('takes a difference of a millisecond in the moment as the rounding of the same moment, and no more', async () => {
      const pid = child();
      const began = start(pid);
      expect(dataOf(await closing(pid, began + 1, 'sleep'))).toMatchObject({
        verified: 1,
        ended: 1,
      });
    }, 120_000);

    it('ends only the processes that were named, and counts the others as gone', async () => {
      const named = child();
      const other = child();
      const gone = 4_194_000;
      const ran = await scriptAsync('doctor-close.ps1', [
        '-Targets',
        [
          `${named.toString()}:${start(named).toString()}:${hexOf('sleep')}`,
          `${gone.toString()}:1766318400000:${hexOf('sleep')}`,
        ].join('|'),
        '-Mode',
        'force',
        '-WaitMs',
        '3000',
      ]);
      expect(dataOf(ran)).toEqual({ verified: 1, ended: 1, remaining: 0, denied: 0, gone: 1 });
      expect(alive(named)).toBe(false);
      expect(alive(other)).toBe(true);
    }, 120_000);

    it('never closes the process that runs it, whatever it is told', () => {
      // The script is called from the very process that it is told to close, so that it runs as that process.
      const ran = pwsh([
        '-Command',
        [
          `. '${join(folder, '_common.ps1')}'; . '${join(folder, '_doctor.ps1')}'`,
          `$me = [System.Diagnostics.Process]::GetCurrentProcess()`,
          `$t = [string]$me.Id + ':' + [string](Get-StartMs $me) + ':' + (([System.Text.Encoding]::UTF8.GetBytes($me.ProcessName) | ForEach-Object { $_.ToString('x2') }) -join '')`,
          `& '${join(folder, 'doctor-close.ps1')}' -Targets $t -Mode force -WaitMs 500`,
        ].join('; '),
      ]);
      // It is still there to say what the script said, and the script counted it as gone and did nothing to it.
      expect(ran.status).toBe(0);
      expect(dataOf(ran)).toEqual({ verified: 0, ended: 0, remaining: 0, denied: 0, gone: 1 });
    }, 120_000);

    it.each([
      ['no target that has the shape', 'junk', 'force'],
      ['a name that is not hexadecimal', '123:1766318400000:zz', 'force'],
      ['a target that is a path', 'C:\\Windows\\notepad.exe', 'polite'],
    ])(
      'refuses %s as an argument that was not understood, and ends nothing',
      async (_what, targets, mode) => {
        const pid = child();
        const ran = await scriptAsync('doctor-close.ps1', ['-Targets', targets, '-Mode', mode]);
        expect(() => dataOf(ran)).toThrow(/targets were not understood/);
        expect(alive(pid)).toBe(true);
      },
      120_000,
    );

    it('refuses a way that it does not have, and ends nothing', async () => {
      const pid = child();
      const began = start(pid);
      const ran = await closing(pid, began, 'sleep', 'terminate');
      expect(ran.status).not.toBe(0);
      expect(ran.stdout).not.toContain('"ok":true');
      expect(alive(pid)).toBe(true);
    }, 120_000);

    it('does not compile what it needs for a window when there is no process to ask, and so says so at once', async () => {
      const ran = await scriptAsync('doctor-close.ps1', [
        '-Targets',
        `4194000:1766318400000:${hexOf('x')}`,
        '-Mode',
        'polite',
      ]);
      expect(dataOf(ran)).toEqual({ verified: 0, ended: 0, remaining: 0, denied: 0, gone: 1 });
    }, 120_000);
  });

  describe('doctor-health.ps1, over rows that a case says', () => {
    const ONE_SECOND = 10_000_000;
    const rows = (fail = ''): string => `
$script:calls = 0
function Get-Rows {
  param([string]$Query, [string]$Scope = 'root\\cimv2')
  if ($Query -like '*Win32_PerfRawData_PerfOS_Processor*') {
    if ('${fail}' -eq 'cpu') { throw [System.UnauthorizedAccessException]::new('no') }
    $script:calls++
    $more = 0
    if ($script:calls -gt 1) { $more = 1 }
    return , @(
      @{ Name = '0'; PercentProcessorTime = [uint64](1000000000 + 5000000 * $more); Timestamp_Sys100NS = [uint64](5000000000 + ${ONE_SECOND} * $more) },
      @{ Name = '1'; PercentProcessorTime = [uint64](2000000000); Timestamp_Sys100NS = [uint64](5000000000 + ${ONE_SECOND} * $more) }
    )
  }
  if ($Query -like '*Win32_OperatingSystem*') {
    if ('${fail}' -eq 'os') { throw [System.InvalidOperationException]::new('C:\\Users\\ana\\secret') }
    return , @(@{ TotalVisibleMemorySize = [uint64]16777216; FreePhysicalMemory = [uint64]4194304; TotalVirtualMemorySize = [uint64]25165824; FreeVirtualMemory = [uint64]8388608; LastBootUpTime = '20261218120000.000000+000' })
  }
  if ($Query -like '*Win32_LogicalDisk*') {
    if ('${fail}' -eq 'disks') { throw [System.InvalidOperationException]::new('x') }
    return , @(
      @{ DeviceID = 'C:'; Size = [uint64]549755813888; FreeSpace = [uint64]107374182400 },
      @{ DeviceID = 'Z:'; Size = $null; FreeSpace = $null }
    )
  }
  throw 'an unexpected query'
}
`;

    it('says what it read of the processors, the memory and the disks, in the shape that the doctor holds it to', () => {
      const copy = withRows(rows());
      const ran = pwsh(['-File', join(copy, 'doctor-health.ps1'), '-SampleMs', '200']);
      const data = dataOf(ran) as Record<string, unknown>;
      // Two processors: one idle for half of the time, one busy all of it.
      expect(data['cpu']).toEqual({ percent: 75, cores: 2, windowMs: 1000 });
      expect(data['memory']).toEqual({
        totalBytes: 16 * 1024 ** 3,
        availableBytes: 4 * 1024 ** 3,
        commitPercent: 66.67,
      });
      expect(data['disks']).toEqual([
        { drive: 'C:', totalBytes: 512 * 1024 ** 3, freeBytes: 100 * 1024 ** 3 },
      ]);
      expect(data['gaps']).toEqual([]);
      expect(parseHealth(data, Date.now())).toMatchObject({
        status: 'ok',
        data: { memory: { usedPercent: 75 }, cpu: { percent: 75 } },
      });
    }, 120_000);

    it('says that a part could not be read, by one word, and is null in it and not a zero; the rest stands', () => {
      const cases: Array<[string, string, string]> = [
        ['cpu', 'cpu', 'denied'],
        ['os', 'memory', 'failed'],
        ['disks', 'disks', 'failed'],
      ];
      for (const [fail, part, code] of cases) {
        const copy = withRows(rows(fail));
        const ran = pwsh(['-File', join(copy, 'doctor-health.ps1'), '-SampleMs', '200']);
        const data = dataOf(ran) as Record<string, unknown>;
        expect(data['gaps'], fail).toEqual([{ part, code }]);
        if (fail === 'cpu') expect(data['cpu']).toBeNull();
        if (fail === 'os') expect(data['memory']).toBeNull();
        if (fail === 'disks') expect(data['disks']).toEqual([]);
        // What the script says is the text of no error: the secret that the exception held is nowhere.
        expect(ran.stdout).not.toContain('secret');
        expect(parseHealth(data, Date.now()).status).toBe('ok');
      }
    }, 240_000);
  });

  describe('doctor-programs.ps1, over rows that a case says', () => {
    const rows = (pids: readonly number[], fail = ''): string => `
$script:calls = 0
function Get-Rows {
  param([string]$Query, [string]$Scope = 'root\\cimv2')
  if ($Query -like '*Win32_OperatingSystem*') { return , @(@{ TotalVisibleMemorySize = [uint64]16777216 }) }
  if ($Query -like '*Win32_PerfRawData_PerfProc_Process*') {
    if ('${fail}' -eq 'processes') { throw [System.UnauthorizedAccessException]::new('C:\\Users\\ana\\secret') }
    $script:calls++
    $more = 0
    if ($script:calls -gt 1) { $more = 1 }
    $rows = [System.Collections.Generic.List[object]]::new()
    $rows.Add(@{ IDProcess = [uint32]0; PercentProcessorTime = [uint64]1; Timestamp_Sys100NS = [uint64]1; WorkingSetPrivate = [uint64]1 })
    $rows.Add(@{ IDProcess = [uint32]4; PercentProcessorTime = [uint64]1; Timestamp_Sys100NS = [uint64]1; WorkingSetPrivate = [uint64]1 })
    $ids = @(${pids.join(',')})
    $held = @([uint64](200 * 1MB), $null)
    for ($i = 0; $i -lt $ids.Count; $i++) {
      $rows.Add(@{ IDProcess = [uint32]$ids[$i]; PercentProcessorTime = [uint64](1000000 + 5000000 * $more); Timestamp_Sys100NS = [uint64](9000000 + 10000000 * $more); WorkingSetPrivate = $held[$i] })
    }
    return , $rows.ToArray()
  }
  throw 'an unexpected query'
}
`;

    it('says the processes that use the PC, with when each began, in the shape that the doctor holds it to', () => {
      const first = child();
      const second = child();
      const copy = withRows(rows([first, second]));
      const ran = pwsh(['-File', join(copy, 'doctor-programs.ps1'), '-SampleMs', '200']);
      const data = dataOf(ran) as {
        cores: number;
        processes: Array<Record<string, unknown>>;
        gaps: unknown[];
      };
      expect(data.gaps).toEqual([]);
      expect(data.processes.map((row) => row['pid']).sort()).toEqual([first, second].sort());
      const one = data.processes.find((row) => row['pid'] === first);
      // Half of one processor, shared by what the PC has.
      expect(one).toMatchObject({
        name: 'sleep',
        ws: 200 * 1024 ** 2,
        start: start(first),
      });
      expect(Math.abs((one?.['cpu'] as number) - 50 / data.cores)).toBeLessThanOrEqual(0.0051);
      expect([true, false, null]).toContain(one?.['window']);
      // A process whose memory could not be read is null and not a zero.
      expect(data.processes.find((row) => row['pid'] === second)?.['ws']).toBeNull();

      const reading = parsePrograms(data, Date.now());
      if (reading.status !== 'ok') throw new Error('no reading');
      expect(reading.data.programs).toMatchObject([{ name: 'sleep', count: 2 }]);
    }, 120_000);

    it('leaves out the system, the idle time, itself and the program that started it', () => {
      const first = child();
      const second = child();
      const copy = withRows(rows([first, second, 1]));
      const ran = pwsh([
        '-File',
        join(copy, 'doctor-programs.ps1'),
        '-SampleMs',
        '200',
        '-SkipPid',
        second.toString(),
      ]);
      const data = dataOf(ran) as { processes: Array<Record<string, unknown>> };
      expect(data.processes.map((row) => row['pid'])).toEqual([first]);
    }, 120_000);

    it('says that it could not read the programs, by one word and not by the text of an error', () => {
      const copy = withRows(rows([], 'processes'));
      const ran = pwsh(['-File', join(copy, 'doctor-programs.ps1'), '-SampleMs', '200']);
      const data = dataOf(ran) as { processes: unknown[]; gaps: unknown[]; cut: boolean };
      expect(data.processes).toEqual([]);
      expect(data.gaps).toEqual([{ part: 'programs', code: 'denied' }]);
      expect(data.cut).toBe(false);
      expect(ran.stdout).not.toContain('secret');
      expect(parsePrograms(data, Date.now())).toMatchObject({
        status: 'ok',
        data: { programs: [], gaps: [{ part: 'programs', code: 'denied' }] },
      });
    }, 120_000);
  });
});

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
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname, networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INTERNET_CHECK_HOST, MAX_ADAPTERS, STARTUP_SOURCES } from '@shared/hive/doctor/readings';
import { WATCHED_PROVIDERS } from '@shared/hive/doctor/events';
import { KNOWN_STARTUP } from '@shared/hive/doctor/startup';
import {
  parseEvents,
  parseHealth,
  parseNetwork,
  parsePrograms,
  parseStartup,
} from '@main/doctor/replies';
import { parseScriptReply } from '@main/system/powershell';
import { HELPER_EXPECTATIONS, runHelperCases } from '../../support/doctorScriptDriver';
import { pwsh7Path, unixPrivateEnv } from '../../support/uiTreeDriver';

const PWSH = pwsh7Path();
const available = existsSync(PWSH) && process.platform === 'linux';
const SCRIPTS = join(process.cwd(), 'resources', 'scripts');
const DOCTOR_SCRIPTS = [
  '_doctor.ps1',
  'doctor-health.ps1',
  'doctor-network.ps1',
  'doctor-programs.ps1',
  'doctor-close.ps1',
  'doctor-events.ps1',
  'doctor-startup.ps1',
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
    for (const file of [
      'doctor-health.ps1',
      'doctor-network.ps1',
      'doctor-programs.ps1',
      'doctor-close.ps1',
      'doctor-events.ps1',
      'doctor-startup.ps1',
    ]) {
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
    // What the network helper reads is its own business: it is handed nothing to look at, so that no word of a model or of a task can name what it reads. It is told one thing, whether to
    // make the internet checks, and that is a number that is 0 or 1.
    expect(paramsOf('doctor-network.ps1')).toEqual(['Probe']);
    expect(readFileSync(join(SCRIPTS, 'doctor-network.ps1'), 'utf8')).toMatch(
      /^param\(\r?\n {2}\[ValidateRange\(0, 1\)\]\[int\]\$Probe = 0\r?\n\)/m,
    );
    // The helper of the system log is told how far back to read and how many records to take of each provider, and nothing that names a log, a provider or an id: the table is its own.
    expect(paramsOf('doctor-events.ps1')).toEqual(['Days', 'MaxPerProvider']);
    expect(readFileSync(join(SCRIPTS, 'doctor-events.ps1'), 'utf8')).toMatch(
      /^param\(\r?\n {2}\[ValidateRange\(1, 31\)\]\[int\]\$Days = 7,\r?\n {2}\[ValidateRange\(10, 5000\)\]\[int\]\$MaxPerProvider = 1000\r?\n\)/m,
    );
    // The helper of the startup entries is told how many entries of a source to tell, and nothing that names a key, a folder or a program: the places are its own table.
    expect(paramsOf('doctor-startup.ps1')).toEqual(['MaxPerSource']);
    expect(readFileSync(join(SCRIPTS, 'doctor-startup.ps1'), 'utf8')).toMatch(
      /^param\(\r?\n {2}\[ValidateRange\(1, 40\)\]\[int\]\$MaxPerSource = 40\r?\n\)/m,
    );
  });

  // DO-05: the table that the helper asks the log for is the table that the doctor judges by: one that is only in one of them is a pair that is read and never told, or told and never read.
  it('hold the system log to the table of the doctor: the same providers, in the same order, with the same ids, and the same one that has a stop code', () => {
    const script = readFileSync(join(SCRIPTS, 'doctor-events.ps1'), 'utf8');
    const rows = [
      ...script.matchAll(
        /@\{ Provider = '([^']+)'; Ids = @\(([^)]*)\)(?:; StopCodeId = (\d+))? \}/g,
      ),
    ].map((found) => ({
      provider: found[1],
      ids: (found[2] ?? '').split(',').map((one) => Number(one.trim())),
      stopCodeId: found[3] === undefined ? undefined : Number(found[3]),
    }));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows).toEqual(
      WATCHED_PROVIDERS.map((watched) => ({
        provider: watched.provider,
        ids: watched.events.map((event) => event.id),
        stopCodeId: watched.events.find((event) => event.stopCode === true)?.id,
      })),
    );
  });

  it('ask the System log of Windows and nothing else, and never read, render or print the text of a record', () => {
    const doctor = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
    const section = doctor.slice(doctor.indexOf('# ---- The System log (doctor-events)'));
    const code = [section, readFileSync(join(SCRIPTS, 'doctor-events.ps1'), 'utf8')]
      .join('\n')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    // One query for one provider, and no other kind of reading of the log.
    expect(code.match(/Get-WinEvent/g)).toHaveLength(1);
    expect(code).toMatch(/LogName = 'System'/);
    expect(code).toMatch(/-FilterHashtable \$filter -MaxEvents \$Max -ErrorAction Stop/);
    expect(code).not.toMatch(
      /Get-EventLog|wevtutil|EventLogReader|EventLogQuery|Security|Application/i,
    );
    // Never the text of a record: not its message, not its XML, not a rendering of it; and of its values only the first, for the stop code.
    expect(code).not.toMatch(
      /\.Message\b|FormatDescription|ToXml|\.Properties\s*\|?\s*\||Properties\[[1-9]|-ExpandProperty|Format-List|Out-String/,
    );
    expect([...code.matchAll(/Properties\[(\d+)\]/g)].map((found) => found[1])).toEqual(['0']);
  });

  // DO-08: the places that the helper reads are a table of its own, held to the closed list of the doctor, and each one is the key or the folder that Windows (Task Manager) uses.
  it('hold the startup places to the list of the doctor, each with the key of approvals that Task Manager keeps for it, and nothing that this account could be asked to read instead', () => {
    const doctor = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
    const table = doctor.slice(
      doctor.indexOf('$script:StartupSources = @('),
      doctor.indexOf('# The longest command that is looked at'),
    );
    const rows = [...table.matchAll(/^ {2}@\{ (.+) \},?$/gm)].map((found): Record<string, string> =>
      Object.fromEntries(
        [...(found[1] ?? '').matchAll(/(\w+) = '([^']*)'/g)].map((pair): [string, string] => [
          pair[1] ?? '',
          pair[2] ?? '',
        ]),
      ),
    );
    const APPROVED = 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\';
    const RUN = 'Software\\Microsoft\\Windows\\CurrentVersion\\Run';
    expect(rows).toEqual([
      {
        Id: 'run-user',
        Kind: 'run',
        Hive: 'CurrentUser',
        Path: RUN,
        Approved: `${APPROVED}Run`,
      },
      {
        Id: 'run-machine',
        Kind: 'run',
        Hive: 'LocalMachine',
        Path: RUN,
        Approved: `${APPROVED}Run`,
      },
      {
        Id: 'run-machine32',
        Kind: 'run',
        Hive: 'LocalMachine',
        Path: 'Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run',
        Approved: `${APPROVED}Run32`,
      },
      {
        Id: 'folder-user',
        Kind: 'folder',
        Hive: 'CurrentUser',
        Special: 'Startup',
        Approved: `${APPROVED}StartupFolder`,
      },
      {
        Id: 'folder-common',
        Kind: 'folder',
        Hive: 'LocalMachine',
        Special: 'CommonStartup',
        Approved: `${APPROVED}StartupFolder`,
      },
    ]);
    expect(rows.map((row) => row['Id'])).toEqual([...STARTUP_SOURCES]);
  });

  it('keep the table of programs of the doctor free of the programs that the helper takes for launchers: a program that cannot be told is never one that is suggested', () => {
    const doctor = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
    const block = /\$script:StartupWrappers = @\(([^)]*)\)/.exec(doctor)?.[1] ?? '';
    const wrappers = [...block.matchAll(/'([^']+)'/g)].map((found) => found[1]);
    expect(wrappers.length).toBeGreaterThan(20);
    for (const word of ['cmd', 'powershell', 'rundll32', 'wscript', 'update', 'chrome']) {
      expect(wrappers, word).toContain(word);
    }
    for (const known of KNOWN_STARTUP) expect(wrappers, known.program).not.toContain(known.program);
  });

  it('read the startup places and nothing else, only to read them, and print no command, no path and no argument', () => {
    const doctor = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
    const section = doctor.slice(
      doctor.indexOf('# ---- What starts with Windows (doctor-startup)'),
    );
    const code = [section, readFileSync(join(SCRIPTS, 'doctor-startup.ps1'), 'utf8')]
      .join('\n')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    // Read only: no write, no delete, no key made, and a key that is opened is opened for reading.
    expect(code).not.toMatch(
      /SetValue|DeleteValue|DeleteSubKey|CreateSubKey|Set-ItemProperty|New-ItemProperty|Remove-ItemProperty|New-Item\b|Set-Content|Add-Content|Out-File|\[System\.IO\.File\]::(?:Write|Delete|Move|Copy|Create|Open)|Remove-Item|Start-Process|Invoke-Expression|\biex\b|Add-Type|Invoke-WebRequest|Invoke-RestMethod|\.Start\(/,
    );
    expect(code.match(/OpenSubKey\(/g)).toHaveLength(1);
    expect(code).toMatch(/OpenSubKey\(\$Path, \$false\)/);
    // Only the registry of the places of the table, and the two folders of Windows' own names.
    expect(code).not.toMatch(/Get-ChildItem|Get-ItemProperty|HKCU:|HKLM:|Registry::/);
    // The command of a Run value is read to be parsed, in one place, and is in no line that is printed.
    expect(code.match(/\.Command\b/g)).toHaveLength(1);
    const script = readFileSync(join(SCRIPTS, 'doctor-startup.ps1'), 'utf8');
    expect(script.match(/\$entry\.Command/g)).toHaveLength(1);
    expect(script).toMatch(/\$program = Get-StartupProgram \$entry\.Command/);
    const printed = script.slice(script.indexOf('Write-Result'));
    expect(printed).not.toMatch(/Command|\$raw|\$entry/);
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
  function scriptAsync(name: string, args: string[], inFolder = folder): Promise<Ran> {
    return new Promise((resolve, reject) => {
      const started = spawn(
        PWSH,
        ['-NoProfile', '-NonInteractive', '-File', join(inFolder, name), ...args],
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
      out = runHelperCases({
        executable: PWSH,
        flags: ['-NoProfile', '-NonInteractive'],
        env: unixPrivateEnv,
      });
    }, 120_000);

    it.each(HELPER_EXPECTATIONS.map((one) => [one.name, one.check] as const))(
      '%s',
      (_name, check) => {
        check(out, Date.now());
      },
    );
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

    // c-win F1 (P0), c-sec F2: a Process that is only asked for its name and its start holds nothing between two questions, so its id could go to another program after the check
    // and before the act. The script takes hold of each process by a handle first (Get-HeldTarget), and acts only on what it holds.
    it('takes hold of each process by Get-HeldTarget, which opens a handle before it reads anything of the process, and reads nothing of a process itself', () => {
      const closing = readFileSync(join(SCRIPTS, 'doctor-close.ps1'), 'utf8')
        .split('\n')
        .filter((line) => !line.trim().startsWith('#'))
        .join('\n');
      expect(closing).toContain('Get-HeldTarget');
      // The code that holds is made ready before the first process is held, and the handles are let go at the end whatever happened.
      expect(closing.indexOf('Import-DoctorPin')).toBeGreaterThan(-1);
      expect(closing.indexOf('Import-DoctorPin')).toBeLessThan(closing.indexOf('Get-HeldTarget'));
      expect(closing).toMatch(/finally \{[\s\S]*?Remove-Pins/);
      expect(closing).not.toMatch(/Get-StartMs|\.ProcessName|\.StartTime/);
      const shared = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
      const bodyOf = (name: string): string => {
        const from = shared.indexOf(`function ${name} {`);
        expect(from, name).toBeGreaterThan(-1);
        return shared.slice(from, shared.indexOf('\n}\n', from));
      };
      // The handle that a Process keeps is the one that its Handle gives (anywhere but Windows), and on Windows the one that a handle of our own gives: a name or a start gives none that lasts.
      expect(bodyOf('Get-ProcessHandle')).toContain('$Process.Handle');
      expect(bodyOf('Get-ProcessHandle')).toContain('[Beekeeper.DoctorPin]::Hold(');
      const held = bodyOf('Get-HeldTarget');
      const handle = held.indexOf('Get-ProcessHandle');
      expect(handle).toBeGreaterThan(-1);
      expect(handle).toBeLessThan(held.indexOf('Get-StartMs'));
      expect(handle).toBeLessThan(held.indexOf('.ProcessName'));
      // No handle is no hold: what it gave is checked, and a process that was not held is never given back as one that was.
      expect(held).toMatch(/\$held = \(\$null -ne \$handle\) -and \(\$handle\.ToInt64\(\) -ne 0\)/);
    });

    // The code that holds a process on Windows cannot be run here, but what can be seen of it is held: it compiles, it asks for the least rights that will do (to know who the process is
    // and to wait for it: not to read its memory, to change it or to end it), and it uses nothing that the compiler of Windows PowerShell 5.1 (C# 5) does not know.
    it('has C# that compiles and that asks for the least rights, and no more than C# 5', () => {
      const shared = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
      const source = /\$script:PinSource = @'\r?\n([\s\S]*?)\r?\n'@/.exec(shared)?.[1] ?? '';
      expect(source).toContain('class DoctorPin');
      expect(source).toMatch(/QueryLimitedInformation = 0x1000;/);
      expect(source).toMatch(/Synchronize = 0x100000;/);
      expect(source).toContain(
        'OpenProcess(QueryLimitedInformation | Synchronize, false, processId)',
      );
      // Nothing else is asked for: no right to read the memory, to write it, to terminate, to change the rights.
      expect([...source.matchAll(/= (0x[0-9A-Fa-f]+);/g)].map((one) => one[1])).toEqual([
        '0x1000',
        '0x100000',
      ]);
      expect(source).not.toMatch(/=>|\?\.|\?\?|\$"|nameof\(|out var|\bis not\b/);
      const compiled = pwsh([
        '-Command',
        [
          `. '${join(folder, '_common.ps1')}'; . '${join(folder, '_doctor.ps1')}'`,
          'Add-Type -TypeDefinition $script:PinSource',
          '[Console]::Out.Write(([Beekeeper.DoctorPin].GetMethods() | Where-Object { $_.IsPublic -and $_.DeclaringType.Name -eq "DoctorPin" -and $_.Name -in "Hold", "Release" } | ForEach-Object { $_.Name + "(" + (($_.GetParameters() | ForEach-Object { $_.ParameterType.Name }) -join ",") + "):" + $_.ReturnType.Name } | Sort-Object) -join ";")',
        ].join('; '),
      ]);
      expect(compiled.status).toBe(0);
      expect(compiled.stdout.trim()).toBe('Hold(UInt32):IntPtr;Release(IntPtr):Void');
    }, 120_000);

    /**
     * A copy of the folder in which a process that is named cannot be held (as one that runs with more rights cannot): `Get-HeldTarget` says "denied" for it and is the real one
     * for the rest.
     */
    function withUnheld(pid: number): string {
      return withRows(
        [
          '$script:RealHeld = ${function:Get-HeldTarget}',
          `function Get-HeldTarget { param($Process, [long]$Start, [string]$Name) if ($Process.Id -eq ${pid.toString()}) { return 'denied' }; return (& $script:RealHeld $Process $Start $Name) }`,
        ].join('\n'),
      );
    }
    const targetOf = (pid: number): string =>
      `${pid.toString()}:${start(pid).toString()}:${hexOf('sleep')}`;

    it('leaves alone a process that was measured but that Windows will not let it hold, tells it as one that is still running and was denied, and ends only what it holds', async () => {
      const held = child();
      const unheld = child();
      const ran = await scriptAsync(
        'doctor-close.ps1',
        ['-Targets', [unheld, held].map(targetOf).join('|'), '-Mode', 'force', '-WaitMs', '3000'],
        withUnheld(unheld),
      );
      expect(dataOf(ran)).toEqual({ verified: 2, ended: 1, remaining: 1, denied: 1, gone: 0 });
      expect(alive(held)).toBe(false);
      expect(alive(unheld)).toBe(true);
    }, 120_000);

    it('asks nothing of a process that it cannot hold, and does not compile what it needs for a window for it', async () => {
      const unheld = child();
      const ran = await scriptAsync(
        'doctor-close.ps1',
        ['-Targets', targetOf(unheld), '-Mode', 'polite'],
        withUnheld(unheld),
      );
      expect(dataOf(ran)).toEqual({ verified: 1, ended: 0, remaining: 1, denied: 1, gone: 0 });
      expect(alive(unheld)).toBe(true);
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
      expect(one).toMatchObject({ name: 'sleep', ws: 200 * 1024 ** 2 });
      // The moment that it began is the one that another run says, to within the millisecond that it is rounded to.
      expect(Math.abs((one?.['start'] as number) - start(first))).toBeLessThanOrEqual(1);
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

  describe('doctor-network.ps1', () => {
    const ran = (): Ran => pwsh(['-File', join(folder, 'doctor-network.ps1')]);

    it('says how this machine is connected, in the shape that the doctor holds it to, and the parts that need Windows as parts that this PC does not offer', () => {
      const done = ran();
      const data = dataOf(done) as { adapters: Array<Record<string, unknown>>; gaps: unknown[] };
      expect(parseNetwork(data, Date.now())).toMatchObject({ status: 'ok' });
      // The registry and COM are Windows': here they are said to be parts that this PC does not offer, and are null, and not "fine".
      expect(data).toMatchObject({ connectivity: null, proxy: null });
      expect(data.gaps).toEqual([
        { part: 'connectivity', code: 'unsupported' },
        { part: 'proxy', code: 'unsupported' },
      ]);
      for (const adapter of data.adapters) {
        expect(Object.keys(adapter).sort()).toEqual([
          'address',
          'dns',
          'gateway',
          'kind',
          'speed',
          'up',
        ]);
      }
    }, 120_000);

    it('says nothing that names the machine: no name of an adapter, no address of any of them, no name of the PC', () => {
      const text = ran().stdout;
      const seen: string[] = [hostname()];
      for (const [name, entries] of Object.entries(networkInterfaces())) {
        seen.push(name);
        for (const entry of entries ?? []) seen.push(entry.address, entry.mac);
      }
      for (const word of seen.filter((one) => one.length >= 3 && one !== '00:00:00:00:00:00')) {
        expect(text, word).not.toContain(word);
      }
      expect(text).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
      expect(text).not.toMatch(/[0-9a-f]{2}(?::[0-9a-f]{2}){5}/i);
    }, 120_000);

    it('lists no more adapters than the machine has, and never its loopback', () => {
      const data = dataOf(ran()) as { adapters: unknown[] };
      const real = Object.entries(networkInterfaces()).filter(([, entries]) =>
        (entries ?? []).some((entry) => !entry.internal),
      );
      expect(data.adapters.length).toBeLessThanOrEqual(real.length);
      expect(data.adapters.length).toBeLessThanOrEqual(MAX_ADAPTERS);
    }, 120_000);

    it('refuses an argument that it does not have, and reads nothing', () => {
      const done = pwsh(['-File', join(folder, 'doctor-network.ps1'), '-Host', 'example.com']);
      expect(done.stdout).not.toContain('"adapters"');
      expect(done.status).not.toBe(0);
    }, 120_000);

    it('makes no internet check unless it is told to with -Probe 1: told nothing, or 0, it says none, and a number that is not 0 or 1 is refused', () => {
      for (const args of [[], ['-Probe', '0']]) {
        const data = dataOf(pwsh(['-File', join(folder, 'doctor-network.ps1'), ...args])) as {
          probes: unknown;
        };
        expect(data.probes, args.join(' ')).toBeNull();
      }
      for (const wrong of ['2', '-1', 'yes']) {
        const done = pwsh(['-File', join(folder, 'doctor-network.ps1'), '-Probe', wrong]);
        expect(done.stdout, wrong).not.toContain('"adapters"');
        expect(done.status, wrong).not.toBe(0);
      }
    }, 120_000);

    it('asks one address of the internet and no other: the one that Windows asks itself, written in the helpers and no parameter of any', () => {
      const code = ['_doctor.ps1', 'doctor-network.ps1']
        .map((file) => readFileSync(join(SCRIPTS, file), 'utf8'))
        .join('\n');
      const addresses = [...code.matchAll(/https?:\/\/[^\s'"]+/g)].map((found) => found[0]);
      // Every address in them: the one that is asked, and the examples of the tests of the proxy words (which are no address that is asked).
      expect(addresses.filter((address) => address.includes(INTERNET_CHECK_HOST))).toEqual([
        `http://${INTERNET_CHECK_HOST}/connecttest.txt`,
      ]);
      expect(code).toContain(`$script:ProbeHost = '${INTERNET_CHECK_HOST}'`);
      expect(code).toContain(`$script:ProbePage = 'Microsoft Connect Test'`);
      // The helpers that make the checks take what they ask as parameters of their own, so that the tests can ask a server of this machine; the script gives them its constants,
      // and is the only place that calls them.
      const script = readFileSync(join(SCRIPTS, 'doctor-network.ps1'), 'utf8');
      const calls = [...script.matchAll(/= Invoke-(Ping|Dns|Web)Probe ([^\r\n}]+)/g)].map(
        (found) => `${found[1] ?? ''}: ${(found[2] ?? '').trim()}`,
      );
      expect(calls).toEqual([
        'Ping: $script:FirstGateway 4 1000',
        'Dns: $script:ProbeHost 5000',
        'Web: $script:ProbeUrl $script:ProbePage 5000',
      ]);
    });

    it('asks a router that is the machine itself, says how many answered, and never more than it was told to ask', () => {
      const ran = command(
        '[Console]::Out.Write((Invoke-PingProbe ([System.Net.IPAddress]::Loopback) 2 1000))',
      );
      const summary = JSON.parse(ran.stdout) as { sent: number; lost: number; ms: number | null };
      expect(summary.sent).toBe(2);
      expect(summary.lost).toBeGreaterThanOrEqual(0);
      expect(summary.lost).toBeLessThanOrEqual(2);
      // A middle answer is told when at least one came, and not otherwise (where a machine may not send a ping, none comes: the shape is the same).
      expect(summary.ms === null).toBe(summary.lost === summary.sent);
    }, 120_000);
  });

  // DO-05: the System log of Windows is not here. The seams are two functions of `_doctor.ps1`: whether this is Windows, and the one query for a provider; the rest is the script's own text.
  describe('doctor-events.ps1', () => {
    const eventsRun = (copy: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}): Ran =>
      pwsh(['-File', join(copy, 'doctor-events.ps1'), ...args], extra);
    const readingOf = (ran: Ran) => parseEvents(dataOf(ran), Date.now(), { windowDays: 7 });

    /** Records written a few hours ago, as the cmdlet of Windows gives them: an id, a level, a time and the values (the first is all that is read). */
    const RECORDS = `
function Rec($id, $level, $hoursAgo, $first) {
  $values = @()
  if ($null -ne $first) { $values = @([pscustomobject]@{ Value = $first }) }
  [pscustomobject]@{ Id = $id; Level = $level; TimeCreated = (Get-Date).AddHours(-$hoursAgo); Properties = $values }
}`;

    it('says that the log is a part that this PC does not offer, when this is not Windows, and that every provider is unread: it is no quiet log', () => {
      const reading = readingOf(eventsRun(folder));
      expect(reading).toMatchObject({
        status: 'ok',
        data: {
          groups: [],
          gaps: [{ part: 'system-log', code: 'unsupported' }],
          windowDays: 7,
        },
      });
      const unread = reading.status === 'ok' ? reading.data.unread : [];
      expect(unread).toEqual(WATCHED_PROVIDERS.map((watched) => watched.provider));
    }, 120_000);

    it('counts what the records of each provider come to, names the providers that it could not read, tells each reason once, and says when a query reached its limit', () => {
      const copy = withRows(`${RECORDS}
function Test-WindowsHere { return $true }
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  switch ($Watch.Provider) {
    'Microsoft-Windows-Kernel-Power' { return , @((Rec 41 1 5 $null), (Rec 41 1 30 $null)) }
    'Microsoft-Windows-WER-SystemErrorReporting' { return , @((Rec 1001 2 4 '0x00000133 (0x1, 0x2)')) }
    'disk' { throw [System.UnauthorizedAccessException]::new('SECRET-WORDS C:\\Users\\ana') }
    'Ntfs' { throw [System.UnauthorizedAccessException]::new('SECRET-WORDS 2') }
    'storahci' { throw [System.TimeoutException]::new('x') }
    'Display' { $many = @(); foreach ($n in 1..$Max) { $many += ,(Rec 4101 3 2 $null) }; return , $many }
    default { return , @() }
  }
}`);
      const ran = eventsRun(copy, ['-MaxPerProvider', '10']);
      expect(ran.stdout).not.toContain('SECRET');
      const reading = readingOf(ran);
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      const groups = reading.data.groups;
      expect(groups.map((group) => [group.provider, group.id, group.level, group.count])).toEqual([
        ['Microsoft-Windows-Kernel-Power', 41, 'critical', 2],
        ['Microsoft-Windows-WER-SystemErrorReporting', 1001, 'error', 1],
        ['Display', 4101, 'warning', 10],
      ]);
      expect(groups[0]?.days).toBeGreaterThanOrEqual(1);
      expect(groups[0]?.days).toBeLessThanOrEqual(2);
      expect(groups[0]?.lastAt).toBeGreaterThan(Date.now() - 6 * 3_600_000);
      expect(groups[0]?.lastAt).toBeLessThan(Date.now() - 4 * 3_600_000);
      expect(groups.map((group) => group.code)).toEqual([null, '0x00000133', null]);
      // Only the query that reached its limit (10 of 10) is cut.
      expect(groups.map((group) => group.cut)).toEqual([false, false, true]);
      expect(reading.data.unread).toEqual(['disk', 'Ntfs', 'storahci']);
      expect(reading.data.gaps).toEqual([
        { part: 'system-log', code: 'denied' },
        { part: 'system-log', code: 'timeout' },
      ]);
    }, 120_000);

    it('asks each provider once, in the order of the table, for the days and the limit that it was given', () => {
      const asked = join(home, 'asked.txt');
      const copy = withRows(`
function Test-WindowsHere { return $true }
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  $days = [math]::Round(((Get-Date) - $Since).TotalDays, 1)
  [System.IO.File]::AppendAllText($env:BK_ASKED, $Watch.Provider + ' ' + [string]$Max + ' ' + [string]$days + ' ' + (($Watch.Ids | ForEach-Object { [string]$_ }) -join ',') + [Environment]::NewLine)
  return , @()
}`);
      const ran = eventsRun(copy, ['-Days', '3', '-MaxPerProvider', '25'], { BK_ASKED: asked });
      expect(readingOf(ran)).toMatchObject({ status: 'gap' });
      const lines = readFileSync(asked, 'utf8').trim().split(/\r?\n/);
      expect(lines).toEqual(
        WATCHED_PROVIDERS.map(
          (watched) =>
            `${watched.provider} 25 3 ${watched.events.map((event) => event.id.toString()).join(',')}`,
        ),
      );
      // The reading is for 3 days, and the doctor asked for 7: it is told as it is, and the reader holds the helper to the window that was asked for.
      expect(dataOf(ran)).toMatchObject({ windowDays: 3 });
    }, 120_000);

    it('gives up on the providers that it has not come to when its time is spent, and says so once', () => {
      const text = readFileSync(join(SCRIPTS, 'doctor-events.ps1'), 'utf8');
      expect(text).toMatch(/^\$BudgetMs = 40000\r?$/m);
      const copy = withRows(`
function Test-WindowsHere { return $true }
function Read-WatchedEvents { param($Watch, [DateTime]$Since, [int]$Max) return , @() }`);
      writeFileSync(
        join(copy, 'doctor-events.ps1'),
        text.replace('$BudgetMs = 40000', '$BudgetMs = -1'),
      );
      const reading = readingOf(eventsRun(copy));
      expect(reading).toMatchObject({
        status: 'ok',
        data: { groups: [], gaps: [{ part: 'system-log', code: 'timeout' }] },
      });
      const unread = reading.status === 'ok' ? reading.data.unread : [];
      expect(unread).toEqual(WATCHED_PROVIDERS.map((watched) => watched.provider));
    }, 120_000);

    it('counts nothing that the table does not name, even when Windows hands it over: a record of another id, another level or with no time is not counted', () => {
      const copy = withRows(`${RECORDS}
function Test-WindowsHere { return $true }
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  if ($Watch.Provider -eq 'Microsoft-Windows-Kernel-Power') {
    return , @((Rec 41 1 5 $null), (Rec 42 1 5 $null), (Rec 41 4 5 $null), (Rec 41 5 5 $null), [pscustomobject]@{ Id = 41; Level = 1; TimeCreated = $null; Properties = @() })
  }
  return , @()
}`);
      const reading = readingOf(eventsRun(copy));
      expect(reading).toMatchObject({ status: 'ok', data: { gaps: [], unread: [] } });
      const groups = reading.status === 'ok' ? reading.data.groups : [];
      expect(groups.map((group) => [group.id, group.count])).toEqual([[41, 1]]);
    }, 120_000);

    it('refuses a number of days or of records that is out of range, and reads nothing', () => {
      for (const args of [
        ['-Days', '0'],
        ['-Days', '32'],
        ['-MaxPerProvider', '9'],
        ['-MaxPerProvider', '5001'],
        ['-Log', 'Security'],
      ]) {
        const ran = eventsRun(folder, args);
        expect(ran.status, args.join(' ')).not.toBe(0);
        expect(ran.stdout, args.join(' ')).not.toContain('"groups"');
      }
    }, 120_000);
  });

  // DO-08: the registry and the Startup folders of Windows are not here. The seams are functions of `_doctor.ps1`: whether this is Windows, what a source holds and what Windows keeps of whether
  // its entries are on; the rest is the script's own text.
  describe('doctor-startup.ps1', () => {
    const startupRun = (copy: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}): Ran =>
      pwsh(['-File', join(copy, 'doctor-startup.ps1'), ...args], extra);
    const readingOf = (ran: Ran) => parseStartup(dataOf(ran), Date.now());

    /** Entries as the registry and the folders give them: a name and, for the value of a Run key, the command that it holds; and an approval of twelve bytes. */
    const ENTRIES = `
function Entry($name, $command) { [pscustomobject]@{ Name = $name; Command = $command } }
function Bytes($first) { return , [byte[]]@($first, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) }
function Test-WindowsHere { return $true }`;

    it('says that the places are a part that this PC does not offer, when this is not Windows, and that every source is unread: it is no empty list', () => {
      const reading = readingOf(startupRun(folder));
      expect(reading).toMatchObject({
        status: 'ok',
        data: { items: [], cut: [], gaps: [{ part: 'startup', code: 'unsupported' }] },
      });
      const unread = reading.status === 'ok' ? reading.data.unread : [];
      expect(unread).toEqual([...STARTUP_SOURCES]);
    }, 120_000);

    it('tells each entry by its name, the program that it starts and whether Windows has it on, and never a command, a path or an argument', () => {
      const copy = withRows(`${ENTRIES}
function Read-StartupSource {
  param($Source, [int]$Max)
  switch ($Source.Id) {
    'run-user' { return , @((Entry 'Spotify' '"C:\\Users\\ana\\AppData\\Roaming\\Spotify\\Spotify.exe" --autostart --SECRET-ARG'), (Entry 'Steam' '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent'), (Entry 'Updater' 'C:\\Program Files\\Some Vendor\\SECRET-TOKEN\\x.exe -x')) }
    'run-machine' { return , @((Entry 'SecurityHealth' '%windir%\\system32\\SecurityHealthSystray.exe'), (Entry 'Weird' 'C:\\apps\\weird.exe')) }
    'folder-user' { return , @((Entry 'Dropbox.lnk' $null)) }
    default { return , @() }
  }
}
function Read-StartupApprovals {
  param($Source)
  switch ($Source.Id) {
    'run-user' { return @{ 'steam' = (Bytes 3) } }
    'run-machine' { return @{ 'weird' = (Bytes 9) } }
    'folder-user' { return @{ 'dropbox.lnk' = (Bytes 2) } }
    default { return @{} }
  }
}`);
      const ran = startupRun(copy);
      expect(ran.stdout).not.toMatch(
        /SECRET|Users|Program Files|AppData|autostart|windir|system32/i,
      );
      const reading = readingOf(ran);
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      expect(reading.data.items).toEqual([
        { source: 'run-user', name: 'Spotify', program: 'Spotify', state: 'on' },
        { source: 'run-user', name: 'Steam', program: 'steam', state: 'off' },
        { source: 'run-user', name: 'Updater', program: null, state: 'on' },
        {
          source: 'run-machine',
          name: 'SecurityHealth',
          program: 'SecurityHealthSystray',
          state: 'on',
        },
        { source: 'run-machine', name: 'Weird', program: 'weird', state: 'unknown' },
        { source: 'folder-user', name: 'Dropbox.lnk', program: null, state: 'on' },
      ]);
      expect(reading.data).toMatchObject({ cut: [], unread: [], gaps: [] });
    }, 120_000);

    it('names the sources that it could not read, tells each reason once, and tells an entry whose approval cannot be read as one that is not known', () => {
      const copy = withRows(`${ENTRIES}
function Read-StartupSource {
  param($Source, [int]$Max)
  switch ($Source.Id) {
    'run-user' { return , @((Entry 'Spotify' 'C:\\apps\\spotify.exe')) }
    'run-machine' { throw [System.TimeoutException]::new('SECRET-WORDS C:\\Users\\ana') }
    'run-machine32' { throw [System.InvalidOperationException]::new('SECRET-WORDS 1') }
    'folder-user' { throw [System.UnauthorizedAccessException]::new('SECRET-WORDS 2') }
    'folder-common' { throw [System.InvalidOperationException]::new('x') }
  }
}
function Read-StartupApprovals { param($Source) throw [System.UnauthorizedAccessException]::new('SECRET-WORDS 3') }`);
      const ran = startupRun(copy);
      expect(ran.stdout).not.toContain('SECRET');
      const reading = readingOf(ran);
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      expect(reading.data.items).toEqual([
        { source: 'run-user', name: 'Spotify', program: 'spotify', state: 'unknown' },
      ]);
      expect(reading.data.unread).toEqual([
        'run-machine',
        'run-machine32',
        'folder-user',
        'folder-common',
      ]);
      // The first reason is the one that the approvals of the first source gave (its entries were read, and not whether they are on).
      expect(reading.data.gaps).toEqual([
        { part: 'startup', code: 'denied' },
        { part: 'startup', code: 'timeout' },
        { part: 'startup', code: 'failed' },
      ]);
    }, 120_000);

    it('names the source that has more entries than it tells as cut, tells the first of them, and says that only part of it could be read; a source with exactly as many is not cut', () => {
      const asked = join(home, 'asked-startup.txt');
      const copy = withRows(`${ENTRIES}
function Read-StartupSource {
  param($Source, [int]$Max)
  [System.IO.File]::AppendAllText($env:BK_ASKED, $Source.Id + ' ' + [string]$Max + [Environment]::NewLine)
  $count = 0
  if ($Source.Id -eq 'run-user') { $count = 5 }
  if ($Source.Id -eq 'run-machine') { $count = 3 }
  $list = @()
  if ($count -gt 0) { foreach ($n in 1..$count) { $list += ,(Entry ('App' + [string]$n) 'C:\\apps\\app.exe') } }
  return , @($list | Select-Object -First $Max)
}
function Read-StartupApprovals { param($Source) return @{} }`);
      const ran = startupRun(copy, ['-MaxPerSource', '3'], { BK_ASKED: asked });
      const reading = readingOf(ran);
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      expect(reading.data.items.map((item) => `${item.source}:${item.name ?? ''}`)).toEqual([
        'run-user:App1',
        'run-user:App2',
        'run-user:App3',
        'run-machine:App1',
        'run-machine:App2',
        'run-machine:App3',
      ]);
      expect(reading.data).toMatchObject({
        cut: ['run-user'],
        unread: [],
        gaps: [{ part: 'startup', code: 'partial' }],
      });
      // Each source is asked once, in the order of the table, for one more entry than is told: that one is how it is known that there are more.
      expect(readFileSync(asked, 'utf8').trim().split(/\r?\n/)).toEqual(
        STARTUP_SOURCES.map((source) => `${source} 4`),
      );
    }, 120_000);

    it('tells a name that is not a short one as no name, and writes a name that holds a quote, a backslash or a control character as text that is JSON, never as JSON that is broken', () => {
      const copy = withRows(`${ENTRIES}
function Read-StartupSource {
  param($Source, [int]$Max)
  if ($Source.Id -ne 'run-user') { return , @() }
  $names = @(('x' * 65), ('y' * 60), 'Say "hi"', 'back\\slash', ('a' + [char]9 + 'b'), ('c' + [char]7), 'Fine')
  return , @($names | ForEach-Object { Entry $_ 'C:\\apps\\app.exe' })
}
function Read-StartupApprovals { param($Source) return @{} }`);
      const ran = startupRun(copy);
      const reading = readingOf(ran);
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      // The script does not tell a name of more than 64 characters at all (the doctor holds a plain name to 60, so the reading of it alone would not show it).
      const told = (dataOf(ran) as { items: Array<{ name: string | null }> }).items.map(
        (item) => item.name,
      );
      expect(told[0]).toBeNull();
      expect(told[1]).toBe('y'.repeat(60));
      expect(reading.data.items.map((item) => item.name)).toEqual([
        null,
        'y'.repeat(60),
        null,
        null,
        null,
        null,
        'Fine',
      ]);
      expect(reading.data.items.every((item) => item.program === 'app')).toBe(true);
    }, 120_000);

    it('tells no program for what a Startup folder holds, even for a name that looks like a command', () => {
      const copy = withRows(`${ENTRIES}
function Read-StartupSource {
  param($Source, [int]$Max)
  if ($Source.Id -eq 'folder-common') { return , @((Entry 'Spotify.lnk' '"C:\\apps\\spotify.exe"')) }
  return , @()
}
function Read-StartupApprovals { param($Source) return @{} }`);
      const reading = readingOf(startupRun(copy));
      expect(reading).toMatchObject({
        status: 'ok',
        data: {
          items: [{ source: 'folder-common', name: 'Spotify.lnk', program: null, state: 'on' }],
        },
      });
    }, 120_000);

    it('gives up on the sources that it has not come to when its time is spent, and says so once', () => {
      const text = readFileSync(join(SCRIPTS, 'doctor-startup.ps1'), 'utf8');
      expect(text).toMatch(/^\$BudgetMs = 10000\r?$/m);
      const copy = withRows(`${ENTRIES}
function Read-StartupSource { param($Source, [int]$Max) return , @() }
function Read-StartupApprovals { param($Source) return @{} }`);
      writeFileSync(
        join(copy, 'doctor-startup.ps1'),
        text.replace('$BudgetMs = 10000', '$BudgetMs = -1'),
      );
      const reading = readingOf(startupRun(copy));
      expect(reading).toMatchObject({
        status: 'ok',
        data: { items: [], gaps: [{ part: 'startup', code: 'timeout' }] },
      });
      const unread = reading.status === 'ok' ? reading.data.unread : [];
      expect(unread).toEqual([...STARTUP_SOURCES]);
    }, 120_000);

    it('refuses a number of entries that is out of range, and anything that names a source, a key or a folder, and reads nothing', () => {
      for (const args of [
        ['-MaxPerSource', '0'],
        ['-MaxPerSource', '41'],
        ['-Source', 'run-user'],
        ['-Path', 'HKLM:\\Software'],
        ['-Folder', 'C:\\'],
      ]) {
        const ran = startupRun(folder, args);
        expect(ran.status, args.join(' ')).not.toBe(0);
        expect(ran.stdout, args.join(' ')).not.toContain('"items"');
      }
    }, 120_000);
  });

  describe('the page that the internet checks fetch, from a server of this machine', () => {
    const PAGE = 'Microsoft Connect Test';
    interface Seen {
      url: string;
      method: string | undefined;
      headers: Record<string, string | string[] | undefined>;
    }
    const seen: Seen[] = [];
    let server: Server;
    let port = 0;

    const without = (names: string[]): NodeJS.ProcessEnv => {
      const copy: NodeJS.ProcessEnv = { ...process.env, ...unixPrivateEnv(home) };
      for (const name of names) delete copy[name];
      return copy;
    };

    /** Runs the helper that fetches the page against each of these addresses of the server, and says what it said of each. */
    function fetchEach(urls: string[], timeoutMs = 1500): Promise<Record<string, unknown>> {
      const source = [
        `. '${join(folder, '_common.ps1')}'`,
        `. '${join(folder, '_doctor.ps1')}'`,
        '$out = [ordered]@{}',
        `foreach ($u in @(${urls.map((url) => `'${url}'`).join(', ')})) { $out[$u] = Invoke-WebProbe $u '${PAGE}' ${timeoutMs.toString()} }`,
        '[Console]::Out.Write(($out | ConvertTo-Json -Compress))',
      ].join('; ');
      return new Promise((resolve, reject) => {
        const started = spawn(PWSH, ['-NoProfile', '-NonInteractive', '-Command', source], {
          env: without(['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'all_proxy']),
        });
        let stdout = '';
        started.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
        started.on('error', reject);
        started.on('close', () => {
          try {
            const answers = JSON.parse(stdout) as Record<string, string>;
            resolve(
              Object.fromEntries(
                Object.entries(answers).map(([url, said]) => [url, JSON.parse(said)]),
              ),
            );
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });
      });
    }

    beforeAll(async () => {
      server = createServer((request, response) => {
        seen.push({ url: request.url ?? '', method: request.method, headers: request.headers });
        switch (request.url) {
          case '/ok':
            response.writeHead(200, { 'Content-Type': 'text/plain' }).end(PAGE);
            break;
          case '/redirect':
            response.writeHead(302, { Location: `http://127.0.0.1:${port.toString()}/elsewhere` });
            response.end();
            break;
          case '/page':
            response.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>Sign in</html>');
            break;
          case '/longer':
            response.writeHead(200).end(`${PAGE}!`);
            break;
          case '/lower':
            response.writeHead(200).end(PAGE.toLowerCase());
            break;
          case '/shorter':
            response.writeHead(200).end('Microsoft Connect');
            break;
          case '/big':
            response.writeHead(200).end('x'.repeat(1_000_000));
            break;
          case '/missing':
            response.writeHead(404).end('no');
            break;
          case '/error':
            response.writeHead(500).end('no');
            break;
          case '/slow':
            // Never answers within the time that the helper is given.
            setTimeout(() => response.writeHead(200).end(PAGE), 8000).unref();
            break;
          default:
            response.writeHead(200).end(PAGE);
        }
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      port = (server.address() as AddressInfo).port;
    });

    afterAll(() => {
      server.closeAllConnections();
      server.close();
    });

    it('says ok only for the very page that was expected, another page for what is not it or for a redirect, and does not follow one', async () => {
      const at = (path: string): string => `http://127.0.0.1:${port.toString()}${path}`;
      const answers = await fetchEach(
        ['/ok', '/redirect', '/page', '/longer', '/lower', '/shorter', '/big'].map(at),
      );
      const said = (path: string) => answers[at(path)] as { result: string; ms: number | null };
      expect(said('/ok')).toMatchObject({ result: 'ok' });
      expect(said('/ok').ms).toBeGreaterThanOrEqual(0);
      for (const other of ['/redirect', '/page', '/longer', '/lower', '/shorter', '/big']) {
        expect(said(other), other).toMatchObject({ result: 'portal' });
        expect(said(other).ms, other).toBeGreaterThanOrEqual(0);
      }
      // A redirect is told and not followed: nothing asked the place that it named.
      expect(seen.filter((one) => one.url === '/elsewhere')).toEqual([]);
    }, 120_000);

    it('says failed for an error and for an address that nobody answers, and timeout for one that does not answer in time, with no time told for any of them', async () => {
      const closed = createServer();
      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
      const gone = (closed.address() as AddressInfo).port;
      await new Promise<void>((resolve) => closed.close(() => resolve()));
      const at = (path: string): string => `http://127.0.0.1:${port.toString()}${path}`;
      const nobody = `http://127.0.0.1:${gone.toString()}/connecttest.txt`;
      const answers = await fetchEach([at('/missing'), at('/error'), nobody, at('/slow')], 1000);
      expect(answers[at('/missing')]).toEqual({ result: 'failed', ms: null });
      expect(answers[at('/error')]).toEqual({ result: 'failed', ms: null });
      expect(answers[nobody]).toEqual({ result: 'failed', ms: null });
      expect(answers[at('/slow')]).toEqual({ result: 'timeout', ms: null });
    }, 120_000);

    it('asks as itself and as no user: a plain GET, no credentials, no cookie, and no more than it asks', async () => {
      seen.length = 0;
      await fetchEach([`http://127.0.0.1:${port.toString()}/ok`]);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.method).toBe('GET');
      const headers = seen[0]?.headers ?? {};
      expect(headers['user-agent']).toBe('Beekeeper PC doctor (connection check)');
      for (const name of ['authorization', 'cookie', 'proxy-authorization', 'referer']) {
        expect(headers[name], name).toBeUndefined();
      }
    }, 120_000);
  });
});

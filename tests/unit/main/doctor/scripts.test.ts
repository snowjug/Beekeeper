/**
 * The helper scripts of the doctor (`resources/scripts/doctor-*.ps1` and `_doctor.ps1`), run by a real PowerShell where there is one (PowerShell 7: it is what is on
 * this machine, and what both it and Windows PowerShell 5.1 do with the parts used here is the same). Windows itself is not here, so what the scripts read of it (WMI)
 * is a fake `Get-Rows` that is put in place of the real one in a copy of the folder; everything else is the script's own text, run as it is, and what it prints is held
 * to the very shapes that the doctor checks it against (`replies.ts`). The closing script is run against processes of this machine, so that what it does to a process
 * that is not the one that was measured is seen and not only read. The same scripts are run on Windows in `tests/windows/doctor.windows.test.ts`. Skipped wherever there
 * is no PowerShell 7 (set BEEKEEPER_PWSH to the path of `pwsh` to use another place than the default one).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname, networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INTERNET_CHECK_HOST, MAX_ADAPTERS, STARTUP_SOURCES } from '@shared/hive/doctor/readings';
import { EvidenceBook } from '@shared/hive/doctor/evidence';
import { WATCHED_PROVIDERS } from '@shared/hive/doctor/events';
import { CRASH_SOURCES } from '@shared/hive/doctor/crashes';
import { SERVICES, SERVICE_FAILURES } from '@shared/hive/doctor/services';
import { KNOWN_STARTUP } from '@shared/hive/doctor/startup';
import { programName } from '@shared/hive/doctor/text';
import { analyzeEvents } from '@main/hive/doctor/eventlog';
import {
  parseActivity,
  parseBackground,
  parseCrashes,
  parseEvents,
  parseHealth,
  parseNetwork,
  parsePrograms,
  parseServices,
  parseStartup,
  parseDocuments,
  parseStartupOff,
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
  'doctor-services.ps1',
  'doctor-crashes.ps1',
  'doctor-startup.ps1',
  'doctor-startup-off.ps1',
  'doctor-background.ps1',
  'doctor-activity.ps1',
  'doctor-documents.ps1',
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
      'doctor-services.ps1',
      'doctor-crashes.ps1',
      'doctor-startup.ps1',
      'doctor-startup-off.ps1',
      'doctor-background.ps1',
      'doctor-activity.ps1',
      'doctor-documents.ps1',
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
    // What runs in the background is told only which process to leave out: the folders and the signature are its own business.
    expect(paramsOf('doctor-background.ps1')).toEqual(['SkipPid']);
    expect(paramsOf('doctor-activity.ps1')).toEqual(['SampleMs']);
    // The runner adds the folder of what is compiled by itself, to the scripts that compile a helper.
    expect(paramsOf('doctor-close.ps1')).toEqual(['CacheDir', 'Mode', 'Targets', 'WaitMs']);
    // What the network helper reads is its own business: it is handed nothing to look at, so that no word of a model or of a task can name what it reads. It is told one thing, whether to
    // make the internet checks, and that is a number that is 0 or 1.
    expect(paramsOf('doctor-network.ps1')).toEqual(['Probe']);
    expect(readFileSync(join(SCRIPTS, 'doctor-network.ps1'), 'utf8')).toMatch(
      /^param\(\r?\n {2}\[ValidateRange\(0, 1\)\]\[int\]\$Probe = 0\r?\n\)/m,
    );
    // The helper of the system log is told how far back to read and how many records to take of each id of each provider, and nothing that names a log, a provider or an id: the table is its own.
    expect(paramsOf('doctor-events.ps1')).toEqual(['Days', 'MaxPerId']);
    expect(readFileSync(join(SCRIPTS, 'doctor-events.ps1'), 'utf8')).toMatch(
      /^param\(\r?\n {2}\[ValidateRange\(1, 31\)\]\[int\]\$Days = 7,\r?\n {2}\[ValidateRange\(10, 5000\)\]\[int\]\$MaxPerId = 1000\r?\n\)/m,
    );
    // The helper of the services is told how far back to read the log and how many records to take of each id, and nothing that names a service, a log or an id: the table is its own.
    expect(paramsOf('doctor-services.ps1')).toEqual(['Days', 'MaxPerId']);
    expect(readFileSync(join(SCRIPTS, 'doctor-services.ps1'), 'utf8')).toMatch(
      /^param\(\r?\n {2}\[ValidateRange\(1, 31\)\]\[int\]\$Days = 7,\r?\n {2}\[ValidateRange\(10, 5000\)\]\[int\]\$MaxPerId = 1000\r?\n\)/m,
    );
    // The helper of the startup entries is told how many entries of a source to tell, and nothing that names a key, a folder or a program: the places are its own table.
    expect(paramsOf('doctor-startup.ps1')).toEqual(['MaxPerSource']);
    expect(readFileSync(join(SCRIPTS, 'doctor-startup.ps1'), 'utf8')).toMatch(
      /^param\(\r?\n {2}\[ValidateRange\(1, 40\)\]\[int\]\$MaxPerSource = 40\r?\n\)/m,
    );
    // The helper that turns an entry off is handed one text, the identity that the reading made of the entry, and nothing that names a key, a folder or a program: the keys are its own table.
    expect(paramsOf('doctor-startup-off.ps1')).toEqual(['Target']);
    expect(readFileSync(join(SCRIPTS, 'doctor-startup-off.ps1'), 'utf8')).toMatch(
      /^param\(\r?\n {2}\[Parameter\(Mandatory = \$true\)\]\[string\]\$Target\r?\n\)/m,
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

  // DO-09: the table that the helper reads is the table that the doctor judges by: a service or an id that is only in one of them is read and never told, or told and never read.
  it('hold the services to the table of the doctor: the same short names in the same order, and the same eight ids of the log with the same place of the name in each', () => {
    const script = readFileSync(join(SCRIPTS, 'doctor-services.ps1'), 'utf8');
    const block = /\$Services = @\(([\s\S]*?)\n\)/.exec(script)?.[1] ?? '';
    const names = [...block.matchAll(/'([^']+)'/g)].map((found) => found[1]);
    expect(names.length).toBeGreaterThan(20);
    expect(names).toEqual(SERVICES.map((one) => one.name));
    const ids = /\$FailureIds = @\(([^)]*)\)/.exec(script)?.[1] ?? '';
    expect(ids.split(',').map((one) => Number(one.trim()))).toEqual(
      SERVICE_FAILURES.map((one) => one.id),
    );
    const at = /\$FailureAt = @\{([^}]*)\}/.exec(script)?.[1] ?? '';
    expect(
      [...at.matchAll(/(\d+) = (\d)/g)].map((found) => [Number(found[1]), Number(found[2])]),
    ).toEqual(SERVICE_FAILURES.map((one) => [one.id, one.at]));
  });

  // DO-05: of a crash, the name of the program and the code of the exception; the rows of the script are held to the table.
  it('read of a crash only the name of the program and the code of the exception, from the Application log, by the two rows of the table, and nothing else of any record', () => {
    const doctor = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
    const script = readFileSync(join(SCRIPTS, 'doctor-crashes.ps1'), 'utf8');
    const section = doctor.slice(
      doctor.indexOf('# ---- The programs that crashed or froze (doctor-crashes)'),
      doctor.indexOf('# ---- The programs that run in the background (doctor-background)'),
    );
    const code = [section, script]
      .join('\n')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    expect(section.length).toBeGreaterThan(500);
    expect(code).not.toMatch(
      /Get-WinEvent|Get-EventLog|wevtutil|EventLogReader|Security|\.Message\b|FormatDescription|ToXml|-ExpandProperty|Format-List|Out-String|Set-Content|Out-File|Invoke-Expression|Start-Process/,
    );
    expect([...code.matchAll(/Properties\[(\d+)\]/g)].map((found) => found[1])).toEqual(['0', '6']);
    expect(
      [...script.matchAll(/Log = 'Application'; Provider = '([^']+)'; Ids = @\((\d+)\)/g)].map(
        (found) => [found[1], Number(found[2])],
      ),
    ).toEqual(CRASH_SOURCES.map((one) => [one.provider, one.id]));
  });

  // DO-09 (review of the design, P0): asking WMI starts the WMI service, so no part of the services is read through it; the state is the Service Control Manager's and the rest is registry, for
  // reading only; nothing starts, stops or changes a service; and nothing of any other service is asked for.
  it('read the services of the table through the Service Control Manager and the registry only: no WMI, nothing that starts, stops or changes a service, no write, and one place that asks', () => {
    const doctor = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
    const section = doctor.slice(
      doctor.indexOf('# ---- The services (doctor-services)'),
      doctor.indexOf('# ---- The programs that crashed or froze (doctor-crashes)'),
    );
    const code = [section, readFileSync(join(SCRIPTS, 'doctor-services.ps1'), 'utf8')]
      .join('\n')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    expect(section.length).toBeGreaterThan(500);
    expect(code).not.toMatch(
      /Get-Rows|Get-CimInstance|Get-WmiObject|ManagementObjectSearcher|\bwmic\b|Start-Service|Stop-Service|Restart-Service|Set-Service|Suspend-Service|Resume-Service|New-Service|Remove-Service|\bsc\.exe\b|\bnet\.exe\b|Invoke-Expression|\biex\b|Add-Type|Start-Process|\.Start\(|SetValue|DeleteValue|DeleteSubKey|CreateSubKey|New-Item\b|Set-Content|Out-File|\[System\.IO\.File\]::(?:Write|Delete|Move|Copy|Create|Open)/,
    );
    // Services are asked for by the names of the table, one at a time: nothing is enumerated (no `Get-Service` with no name, no `GetServices`).
    expect(code.match(/Get-Service\b/g)).toHaveLength(1);
    expect(code).toMatch(/Get-Service -Name \$Name -ErrorAction Stop/);
    expect(code).not.toMatch(/GetServices|ServiceController\]::|Get-Service \*|Get-Service\s*\|/);
    // The key of a service is opened for reading only, by the one helper that opens the keys of the registry for this reading.
    expect(code.match(/Open-StartupKey 'LocalMachine'/g)).toHaveLength(1);
    expect(code).toMatch(/\('SYSTEM\\CurrentControlSet\\Services\\' \+ \$Name\)/);
    expect(code).not.toMatch(/OpenSubKey\([^)]*\$true/);
  });

  // DO-07: what runs in the background is looked at, and nothing is done to it: no network, no write, no start or end of a process, and no chain or revocation check (which asks the network).
  it('look at the background programs without doing anything to them or asking the network', () => {
    const doctor = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
    const section = doctor.slice(
      doctor.indexOf('# ---- The programs that run in the background (doctor-background)'),
    );
    const code = [section, readFileSync(join(SCRIPTS, 'doctor-background.ps1'), 'utf8')]
      .join('\n')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    expect(section.length).toBeGreaterThan(500);
    expect(code).not.toMatch(
      /Invoke-WebRequest|Invoke-RestMethod|System\.Net\.|Get-AuthenticodeSignature|X509Chain|\.Verify\(|Stop-Process|\.Kill\(|CloseMainWindow|Start-Process|\.Start\(|Invoke-Expression|Add-Type|SetValue|DeleteValue|Set-ItemProperty|New-ItemProperty|Set-Content|Out-File|\[System\.IO\.File\]::(?:Write|Delete|Move|Copy|Create|Open|Read)/,
    );
    // The signature is looked at only for a path that is plain and on the drive of Windows.
    expect(code).toMatch(
      /if \(Test-LocalFolder \$path\) \{ \$signature = Get-SignatureState \$path \}/,
    );
  });

  it('ask the System log of Windows and nothing else, and never read, render or print the text of a record', () => {
    const doctor = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
    // The section of the log: up to the section of what starts with Windows (which has its own tests).
    const section = doctor.slice(
      doctor.indexOf('# ---- The System log (doctor-events)'),
      doctor.indexOf('# ---- What starts with Windows (doctor-startup)'),
    );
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
      {
        Id: 'packaged',
        Kind: 'packaged',
        Hive: 'CurrentUser',
        Path: 'Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\SystemAppData',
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
    // The part that reads: up to the part that turns an entry off, which has its own test (below).
    const section = doctor.slice(
      doctor.indexOf('# ---- What starts with Windows (doctor-startup)'),
      doctor.indexOf('# ---- Turning off an entry'),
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
    // The command of a Run value is read in two places and nowhere else: to find the program that it starts, and to make the fingerprint of it that the identity holds (a hash: the command is
    // not printed). It is in no line that is printed.
    expect(code.match(/\.Command\b/g)).toHaveLength(2);
    const script = readFileSync(join(SCRIPTS, 'doctor-startup.ps1'), 'utf8');
    expect(script.match(/\$entry\.Command/g)).toHaveLength(2);
    expect(script).toMatch(/\$program = Get-StartupProgram \$entry\.Command/);
    expect(script).toMatch(/New-StartupPin \$raw \(\[string\]\$entry\.Command\)/);
    const printed = script.slice(script.indexOf('Write-Result'));
    expect(printed).not.toMatch(/Command|\$raw|\$entry/);
  });

  // c-docs F1 (P0): the doctor uses the network for the internet checks and for nothing else, so where it looks for a file is decided before it looks, and the only folders that are looked into are
  // those of the two Startup places.
  it('ask a Startup folder what it holds in one place, behind the check that it is on this PC, and never let Windows look for a folder that it was not asked about', () => {
    const doctor = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
    const section = doctor.slice(
      doctor.indexOf('# ---- What starts with Windows (doctor-startup)'),
      doctor.indexOf('# ---- Turning off an entry'),
    );
    const code = [section, readFileSync(join(SCRIPTS, 'doctor-startup.ps1'), 'utf8')]
      .join('\n')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    // The text of a folder is asked for without verifying it: the default is to look for the folder, which for one on a share is a call to the server.
    const asks = code.match(/GetFolderPath\([^)]*\)/g) ?? [];
    expect(asks).toHaveLength(1);
    for (const ask of asks) expect(ask).toMatch(/SpecialFolderOption\]::DoNotVerify\)$/);
    // The folder is listed in one place and the parts of its path are asked about in one place; no other way of asking a path what it is or what it holds is used.
    expect(code.match(/EnumerateFiles\(/g)).toHaveLength(1);
    expect(code.match(/GetAttributes\(/g)).toHaveLength(1);
    expect(code).not.toMatch(
      /Test-Path|Get-Item\b|Get-ChildItem|Get-PSDrive|DriveInfo|Get-CimInstance|Get-WmiObject|Resolve-Path|Convert-Path|\[System\.IO\.(?:Directory|File)\]::(?!EnumerateFiles|GetAttributes)|\[System\.IO\.(?:DirectoryInfo|FileInfo)\]/,
    );
    // The listing is behind the check.
    const listing = code.slice(code.indexOf('function Get-StartupFolderFiles'));
    expect(listing).toMatch(/Test-LocalFolder/);
    expect(listing.indexOf('Test-LocalFolder')).toBeLessThan(
      listing.indexOf('Get-FolderFilePaths'),
    );
  });

  // DO-08 (the fix): the one change that the doctor makes to what starts with Windows is one write, of the approval of one entry, in the one key of approvals of this account.
  it('turn an entry off by one write of its approval in the key of approvals of this account, and nothing else: no delete, no key of the machine, no way to name a key, and one word printed', () => {
    const doctor = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
    const script = readFileSync(join(SCRIPTS, 'doctor-startup-off.ps1'), 'utf8');
    // The section of the change: up to the section of the services (which opens a key of the machine for reading, and has its own tests).
    const code = [
      doctor.slice(
        doctor.indexOf('# ---- Turning off an entry'),
        doctor.indexOf('# ---- The services (doctor-services)'),
      ),
      script,
    ]
      .join('\n')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(
      /DeleteValue|DeleteSubKey|Set-ItemProperty|New-ItemProperty|Remove-ItemProperty|New-Item\b|Set-Content|Add-Content|Out-File|\[System\.IO\.File\]::|Remove-Item|Start-Process|Invoke-Expression|\biex\b|Add-Type|Invoke-WebRequest|Invoke-RestMethod|\.Start\(/,
    );
    expect(code).not.toMatch(/Get-ChildItem|Get-ItemProperty|HKCU:|HKLM:|Registry::|LocalMachine/);
    // One write, in one place: the key is opened for writing, and made (that key and no other) when it is not there; the hive is the account's.
    expect(code.match(/SetValue\(/g)).toHaveLength(1);
    expect(code.match(/CreateSubKey\(/g)).toHaveLength(1);
    expect(code.match(/OpenSubKey\(/g)).toHaveLength(1);
    expect(code).toMatch(/OpenSubKey\(\[string\]\$source\.Approved, \$true\)/);
    expect(code).toMatch(/CreateSubKey\(\[string\]\$source\.Approved\)/);
    expect(code).toMatch(/\[Microsoft\.Win32\.RegistryHive\]::CurrentUser/);
    expect(code).toMatch(
      /SetValue\(\$Name, \$Bytes, \[Microsoft\.Win32\.RegistryValueKind\]::Binary\)/,
    );
    // The key is the table's row for the own list of the account, found by its word, and nothing that is handed over names a key.
    expect(code).toMatch(/\$source\.Id -eq 'run-user'/);
    expect(script).toMatch(/\$source = Get-OwnRunSource/);
    // The one thing that is printed is a word of a closed list, and the words are the ones that the port reads.
    expect(script.match(/Write-Result/g)).toHaveLength(1);
    const words = new Set([...script.matchAll(/Write-Outcome '([a-z-]+)'/g)].map((one) => one[1]));
    expect([...words].sort()).toEqual(
      ['already-off', 'changed', 'denied', 'not-confirmed', 'turned-off', 'unknown'].sort(),
    );
    for (const word of words) {
      expect(parseStartupOff({ outcome: word }), word ?? '').toEqual({ status: word });
    }
    // Nothing of an entry is in what is printed.
    expect(script).not.toMatch(/Write-Result \(.*(?:\$name|\$value|\$Target|\$_)/);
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

  it('doctor-documents.ps1 says where the Documents folder of the user is', () => {
    const ran = pwsh(['-File', join(SCRIPTS, 'doctor-documents.ps1')]);
    const path = parseDocuments(parseScriptReply('doctor-documents', ran.stdout));
    expect(path).toContain(home);
  });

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

    // c-win F5, c-adv F4 (P2): the helper held a name to 240 digits (120 bytes), and 41 letters of a script that takes three bytes each are 246, so a name that the doctor measures and offers was
    // refused when it was approved. A name is at most 60 letters of at most four bytes each: 480 digits.
    it.each([
      ['41 letters of three bytes each', '\u6e38'.repeat(41)],
      [
        'the longest name that the doctor tells: 60 letters of four bytes each',
        '\u{20000}'.repeat(60),
      ],
    ])(
      'takes the name of a program that the doctor tells as an argument that it understands: %s',
      async (_what, name) => {
        expect(programName(name)).toBe(name);
        const ran = await scriptAsync('doctor-close.ps1', [
          '-Targets',
          `4194000:1766318400000:${hexOf(name)}`,
          '-Mode',
          'polite',
        ]);
        expect(dataOf(ran)).toEqual({ verified: 0, ended: 0, remaining: 0, denied: 0, gone: 1 });
      },
      120_000,
    );

    it('refuses a name of more than 480 digits as an argument that was not understood', async () => {
      // 241 letters are 482 digits, and a name that is good UTF-8: it is the length that is refused, and not what the digits say.
      const ran = await scriptAsync('doctor-close.ps1', [
        '-Targets',
        `4194000:1766318400000:${hexOf('a'.repeat(241))}`,
        '-Mode',
        'polite',
      ]);
      expect(() => dataOf(ran)).toThrow(/targets were not understood/);
      const longest = await scriptAsync('doctor-close.ps1', [
        '-Targets',
        `4194000:1766318400000:${hexOf('a'.repeat(240))}`,
        '-Mode',
        'polite',
      ]);
      expect(dataOf(longest)).toEqual({ verified: 0, ended: 0, remaining: 0, denied: 0, gone: 1 });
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

  describe('doctor-activity.ps1, over rows that a case says', () => {
    const rows = (gpu = 'rows'): string => `
$script:disk = 0
$script:gpu = 0
function Get-Rows {
  param([string]$Query, [string]$Scope = 'root\\cimv2')
  if ($Query -like '*Win32_PerfRawData_PerfDisk_PhysicalDisk*') {
    $more = [uint64]$script:disk
    $script:disk++
    return , @(
      @{ Name = '0 C: D:'; PercentIdleTime = [uint64](1000 + 100 * $more); PercentIdleTime_Base = [uint64](5000 + 10000 * $more) },
      @{ Name = '1'; PercentIdleTime = [uint64](1000 + 9000 * $more); PercentIdleTime_Base = [uint64](5000 + 10000 * $more) }
    )
  }
  if ($Query -like '*Win32_PerfRawData_GPUPerformanceCounters_GPUEngine*') {
    if ('${gpu}' -eq 'denied') { throw [System.UnauthorizedAccessException]::new('C:\\Users\\ana\\secret') }
    if ('${gpu}' -eq 'none') { return , @() }
    $more = [uint64]$script:gpu
    $script:gpu++
    $at = [uint64](100000000 + 10000000 * $more)
    $engine = 'luid_0x00000000_0x0000C50E_phys_0_eng_'
    return , @(
      @{ Name = 'pid_1000_' + $engine + '0_engtype_3D'; UtilizationPercentage = [uint64](6000000 * $more); Timestamp_Sys100NS = $at },
      @{ Name = 'pid_2000_' + $engine + '0_engtype_3D'; UtilizationPercentage = [uint64](3500000 * $more); Timestamp_Sys100NS = $at },
      @{ Name = 'pid_1000_' + $engine + '1_engtype_3D'; UtilizationPercentage = [uint64](5000000 * $more); Timestamp_Sys100NS = $at },
      @{ Name = 'pid_3000_' + $engine + '0_engtype_3D'; UtilizationPercentage = [uint64](999999999 - 999999999 * $more); Timestamp_Sys100NS = $at }
    )
  }
  throw 'an unexpected query'
}
function Get-ProgramOf { param([int]$Id, [long]$Started) if ($Id -eq 1000) { return 'game' }; return $null }
`;
    const run = (gpu?: string): Record<string, unknown> => {
      const copy = withRows(rows(gpu));
      const ran = pwsh(['-File', join(copy, 'doctor-activity.ps1'), '-SampleMs', '200']);
      expect(ran.stdout).not.toContain('secret');
      return dataOf(ran) as Record<string, unknown>;
    };

    it('says how busy each physical drive was by its own base, and the busiest engine of the graphics processor with its programs', () => {
      const data = run();

      expect(data).toMatchObject({
        windowMs: 1000,
        disks: [
          { disk: 0, drives: ['C:', 'D:'], busyPercent: 99 },
          { disk: 1, drives: [], busyPercent: 10 },
        ],
        // Engine 0 has 60% and 35%; engine 1 of the same type has 50% and is not added to it; a counter that went back says nothing.
        gpu: { percent: 95, programs: [{ name: 'game', percent: 60 }] },
        gaps: [],
      });
      expect(parseActivity(data, Date.now())).toMatchObject({ status: 'ok' });
    }, 120_000);

    it('says by one word what could not be measured, and nothing of it is a zero', () => {
      expect(run('denied')).toMatchObject({ gpu: null, gaps: [{ part: 'gpu', code: 'denied' }] });
      expect(run('none')).toMatchObject({
        gpu: null,
        gaps: [{ part: 'gpu', code: 'unavailable' }],
      });
    }, 120_000);

    it('names no program that began after the first sample, whose id may be another one that was given again', () => {
      const shared = readFileSync(join(SCRIPTS, '_doctor.ps1'), 'utf8');
      const own = ['Get-StartMs', 'Get-ProgramOf']
        .map((name) => new RegExp(`^function ${name}[\\s\\S]*?^}`, 'm').exec(shared)?.[0] ?? '')
        .join('\n');
      const asked = command(
        `$script:Epoch = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)\n${own.replace(/\r/g, '')}\n[Console]::Out.Write([string](Get-ProgramOf $PID 0) + '|' + [string](Get-ProgramOf $PID ([long]::MaxValue)))`,
      );
      expect(asked.stdout.trim()).toBe('|pwsh');
    }, 120_000);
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
      // The moment that it began is the one that another run says. Windows gives the kernel's own time; the Linux that this test runs on derives it from a boot time that each
      // process estimates anew, so two runs can be a few milliseconds apart.
      expect(Math.abs((one?.['start'] as number) - start(first))).toBeLessThanOrEqual(10);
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
        'Dns: $script:ProbeHost 5000',
        'Ping: $way 4 1000',
        'Web: $script:ProbeUrl $script:ProbePage 5000',
      ]);
    });

    // c-cor 170352 F2.
    it('asks the router of the way that Windows uses, and none when that way goes through none of the real adapters', () => {
      const ran = command(
        [
          `$gateways = @{ 5 = 'home'; 9 = 'other' }`,
          `function Get-BestInterfaceIndex { param($Address) if ($Address -eq '203.0.113.7') { return 9 }; if ($Address -eq '0.0.0.0') { return 5 }; return 22 }`,
          `$found = @((Get-RouterOfRoute '203.0.113.7' $gateways), (Get-RouterOfRoute $null $gateways), [string](Get-RouterOfRoute '198.51.100.1' $gateways))`,
          `[Console]::Out.Write($found -join ',')`,
        ].join('; '),
      );
      expect(ran.stdout.trim()).toBe('other,home,');
    }, 120_000);

    // c-win 143230 F4: a helper that cannot be loaded is said, and the other checks are made.
    it('says that the router could not be asked when the helper of the route cannot be loaded', () => {
      const copy = withRows(
        [
          `function Invoke-DnsProbe { return @{ Ok = $false; Json = '{"result":"failed","ms":null}' } }`,
          `function Get-RouterOfRoute { throw [System.InvalidOperationException]::new('no compiler') }`,
        ].join('\n'),
      );
      const data = dataOf(pwsh(['-File', join(copy, 'doctor-network.ps1'), '-Probe', '1'])) as {
        probes: { router: unknown; lookup: unknown } | null;
        gaps: Array<{ part: string }>;
      };
      expect(data.probes).toMatchObject({ router: null, lookup: { result: 'failed' } });
      expect(data.gaps.map((gap) => gap.part)).toContain('probes');
    }, 120_000);

    // c-win 192342 F3.
    it('asks for the page by the address of the name only when it did not come by the name and no proxy is used', () => {
      const ran = command(
        [
          `$q = [string][char]34`,
          `function said($word) { return '{' + $q + 'result' + $q + ':' + $q + $word + $q + '}' }`,
          `function Invoke-WebProbe { param($Url, $Expected, $TimeoutMs, $HostName) [Console]::Error.WriteLine($Url + ' by ' + $HostName); return (said 'ok') }`,
          `function Test-NoProxy { param($Url) return $true }`,
          `$first = Get-PageByAddress (said 'timeout') '192.0.2.1'`,
          `$second = Get-PageByAddress (said 'portal') '192.0.2.1'`,
          `function Test-NoProxy { param($Url) return $false }`,
          `$third = Get-PageByAddress (said 'timeout') '192.0.2.1'`,
          `[Console]::Out.Write(($first + $second + $third).Replace($q, ''))`,
        ].join('; '),
      );
      expect(ran.stdout.trim()).toBe('{result:ok}{result:portal}{result:timeout}');
      // Asked once: the page that another came of, and the one that a proxy would be asked for, are not asked again.
      expect(ran.stderr.match(/by /g)).toHaveLength(1);
      expect(ran.stderr).toContain(`http://192.0.2.1/connecttest.txt by ${INTERNET_CHECK_HOST}`);
    }, 120_000);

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
      const ran = eventsRun(copy, ['-MaxPerId', '10']);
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

    // c-win F1 (P1): `-MaxEvents` is the newest N records of the WHOLE filter, so a week of one noisy id (disk 153, corrected hardware errors) filled the limit and an older bad block (disk 7),
    // a predicted failure (52) or a fatal hardware error never reached the reply, while the provider was told as read. The log is now asked once for each id of a provider.
    it('says that the limit was reached for the id that reached it and for no other id of the provider: a noisy id does not make its quiet neighbours cut', () => {
      const copy = withRows(`${RECORDS}
function Test-WindowsHere { return $true }
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  if ($Watch.Provider -eq 'disk') {
    $noisy = @(); foreach ($n in 1..$Max) { $noisy += ,(Rec 153 3 2 $null) }
    return , @($noisy + @((Rec 7 2 100 $null)))
  }
  return , @()
}`);
      const reading = readingOf(eventsRun(copy, ['-MaxPerId', '10']));
      expect(reading.status).toBe('ok');
      const groups = reading.status === 'ok' ? reading.data.groups : [];
      expect(groups.map((group) => [group.id, group.count, group.cut])).toEqual([
        [153, 10, true],
        [7, 1, false],
      ]);
    }, 120_000);

    it('asks the log once for each id of each provider, in the order of the table, each for the days and the limit that it was given: an id that is noisy fills its own share and no other', () => {
      const asked = join(home, 'asked-ids.txt');
      const copy = withRows(`
function Test-WindowsHere { return $true }
function Get-WinEvent {
  [CmdletBinding()] param($FilterHashtable, $MaxEvents)
  $days = [math]::Round(((Get-Date) - $FilterHashtable.StartTime).TotalDays, 1)
  [System.IO.File]::AppendAllText($env:BK_ASKED, $FilterHashtable.LogName + ' ' + $FilterHashtable.ProviderName + ' ' + (@($FilterHashtable.Id) -join ',') + ' ' + [string]$MaxEvents + ' ' + [string]$days + ' ' + (@($FilterHashtable.Level) -join ',') + [Environment]::NewLine)
  throw [System.Management.Automation.ErrorRecord]::new([System.Exception]::new('none'), 'NoMatchingEventsFound,Microsoft.PowerShell.Commands.GetWinEventCommand', [System.Management.Automation.ErrorCategory]::ObjectNotFound, $null)
}`);
      const ran = eventsRun(copy, ['-Days', '7', '-MaxPerId', '25'], { BK_ASKED: asked });
      expect(readingOf(ran)).toMatchObject({
        status: 'ok',
        data: { groups: [], unread: [], gaps: [] },
      });
      const lines = readFileSync(asked, 'utf8').trim().split(/\r?\n/);
      expect(lines).toEqual(
        WATCHED_PROVIDERS.flatMap((watched) =>
          watched.events.map(
            (event) => `System ${watched.provider} ${event.id.toString()} 25 7 1,2,3`,
          ),
        ),
      );
    }, 120_000);

    // c-cor F1 (P1): the time ran out between two ids, and the reader threw away the records of the ids that it had read (a confirmed bad block, disk 7, was lost because id 11 could not be asked): what
    // was read stands, and the provider is told as one that was not read in full, so that what it counted is a lower bound ("at least") and the ids that were not reached are not taken for nothing.
    it('keeps what was read of the ids that were reached when the time is spent between two ids: the provider is told as unread with a time out, and the failing drive is told as at least what was counted', () => {
      const copy = withRows(`${RECORDS}
function Test-WindowsHere { return $true }
function Get-WinEvent {
  [CmdletBinding()] param($FilterHashtable, $MaxEvents)
  if ($FilterHashtable.ProviderName -eq 'disk' -and $FilterHashtable.Id -eq 7) {
    $script:EventsDeadline = [DateTime]::UtcNow.AddMilliseconds(-1)
    return @((Rec 7 2 5 $null))
  }
  if ($FilterHashtable.ProviderName -eq 'Microsoft-Windows-Kernel-Power') { return @((Rec 41 1 5 $null)) }
  throw [System.Management.Automation.ErrorRecord]::new([System.Exception]::new('none'), 'NoMatchingEventsFound,Microsoft.PowerShell.Commands.GetWinEventCommand', [System.Management.Automation.ErrorCategory]::ObjectNotFound, $null)
}`);
      const reading = readingOf(eventsRun(copy));
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      // The record of disk 7 that was read is told, and the provider that it comes from is one that was not read in full, as is every provider after it.
      expect(reading.data.groups.map((group) => [group.provider, group.id])).toEqual([
        ['Microsoft-Windows-Kernel-Power', 41],
        ['disk', 7],
      ]);
      const names = WATCHED_PROVIDERS.map((watched) => watched.provider);
      expect(reading.data.unread).toEqual(names.slice(names.indexOf('disk')));
      expect(reading.data.gaps).toEqual([{ part: 'system-log', code: 'timeout' }]);
      const failing = analyzeEvents({ events: reading.data, book: new EvidenceBook() }).find(
        (output) => output.finding.rule === 'ev-disk-failing',
      )?.finding;
      expect(failing?.severity).toBe('problem');
      expect(failing?.summary).toMatch(/Windows wrote at least 1 report/);
    }, 120_000);

    // c-cor F1 (P1): one id whose query fails is the only id that is lost; the others are asked.
    it('goes on with the ids that are left when the query of one id fails, keeps what they gave, and tells the provider as unread with the reason of the first failure', () => {
      const copy = withRows(`${RECORDS}
function Test-WindowsHere { return $true }
function Get-WinEvent {
  [CmdletBinding()] param($FilterHashtable, $MaxEvents)
  if ($FilterHashtable.ProviderName -eq 'disk' -and $FilterHashtable.Id -eq 11) { throw [System.UnauthorizedAccessException]::new('SECRET-WORDS C:\\Users\\ana') }
  if ($FilterHashtable.ProviderName -eq 'disk' -and $FilterHashtable.Id -eq 7) { return @((Rec 7 2 5 $null)) }
  if ($FilterHashtable.ProviderName -eq 'disk' -and $FilterHashtable.Id -eq 52) { return @((Rec 52 2 3 $null)) }
  throw [System.Management.Automation.ErrorRecord]::new([System.Exception]::new('none'), 'NoMatchingEventsFound,Microsoft.PowerShell.Commands.GetWinEventCommand', [System.Management.Automation.ErrorCategory]::ObjectNotFound, $null)
}`);
      const ran = eventsRun(copy);
      expect(ran.stdout).not.toContain('SECRET');
      const reading = readingOf(ran);
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      expect(reading.data.groups.map((group) => [group.provider, group.id])).toEqual([
        ['disk', 7],
        ['disk', 52],
      ]);
      expect(reading.data.unread).toEqual(['disk']);
      expect(reading.data.gaps).toEqual([{ part: 'system-log', code: 'denied' }]);
    }, 120_000);

    // c-adv F6 (P2): the groups over the cap of 32 were dropped and told as nothing, so 40 blue screens of 40 different codes were told as 32, as if that were all of them.
    it('counts every record when a provider has more groups than the cap: 40 blue screens of 40 codes are told as 40, the ones over the cap as one group with no code', () => {
      const copy = withRows(`${RECORDS}
function Test-WindowsHere { return $true }
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  if ($Watch.Provider -eq 'Microsoft-Windows-WER-SystemErrorReporting') {
    $all = @(); foreach ($n in 1..40) { $all += ,(Rec 1001 2 3 ('0x{0:x8}' -f $n)) }
    return , $all
  }
  return , @()
}`);
      const reading = readingOf(eventsRun(copy));
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      const bugchecks = reading.data.groups.filter((group) => group.id === 1001);
      expect(bugchecks.reduce((sum, group) => sum + group.count, 0)).toBe(40);
      expect(bugchecks.filter((group) => group.code === null)).toHaveLength(1);
      const finding = analyzeEvents({ events: reading.data, book: new EvidenceBook() }).find(
        (output) => output.finding.rule === 'ev-bugcheck',
      )?.finding;
      expect(finding?.title).toBe('Windows stopped with a blue screen 40 times');
      expect(finding?.summary).toContain('40 times');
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
      const ran = eventsRun(copy, ['-Days', '3', '-MaxPerId', '25'], { BK_ASKED: asked });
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

    it('gives the reader of the records the end of its whole time, counted from its budget: one moment for every id of every provider, which is looked at before each id', () => {
      const seen = join(home, 'deadline.txt');
      const copy = withRows(`
function Test-WindowsHere { return $true }
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  [System.IO.File]::AppendAllText($env:BK_SEEN, [string](([DateTime]$script:EventsDeadline - [DateTime]::UtcNow).TotalSeconds) + [Environment]::NewLine)
  return , @()
}`);
      eventsRun(copy, [], { BK_SEEN: seen });
      const left = readFileSync(seen, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => Number(line));
      expect(left).toHaveLength(WATCHED_PROVIDERS.length);
      for (const seconds of left) {
        expect(seconds).toBeGreaterThan(20);
        expect(seconds).toBeLessThanOrEqual(40);
      }
      // The same moment all along: what is left only goes down.
      expect(left).toEqual([...left].sort((a, b) => b - a));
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
        ['-MaxPerId', '9'],
        ['-MaxPerId', '5001'],
        ['-Log', 'Security'],
      ]) {
        const ran = eventsRun(folder, args);
        expect(ran.status, args.join(' ')).not.toBe(0);
        expect(ran.stdout, args.join(' ')).not.toContain('"groups"');
      }
    }, 120_000);
  });

  // DO-05: the programs that crashed or froze. The seams are whether this is Windows and the records of the log; the rest is the script's own text.
  describe('doctor-crashes.ps1', () => {
    const crashesRun = (copy: string): Ran => pwsh(['-File', join(copy, 'doctor-crashes.ps1')]);
    const readingOf = (ran: Ran) => parseCrashes(dataOf(ran), Date.now(), { windowDays: 7 });

    /** Windows as the cases say it: the records of the Application log, with all the values that they hold (a path among them). */
    const WINDOWS = `
function Test-WindowsHere { return $true }
function Rec($id, $level, $hoursAgo, $values) {
  [pscustomobject]@{ Id = $id; Level = $level; TimeCreated = (Get-Date).AddHours(-$hoursAgo); Properties = @($values | ForEach-Object { [pscustomobject]@{ Value = $_ } }) }
}
`;
    const withLog = (body: string) =>
      withRows(
        `${WINDOWS}\nfunction Get-WinEvent { [CmdletBinding()] param($FilterHashtable, $MaxEvents)\n${body}\n}`,
      );

    it('says that the log is a part that this PC does not offer, when this is not Windows: it is no quiet log', () => {
      expect(readingOf(crashesRun(folder))).toMatchObject({
        status: 'ok',
        data: {
          groups: [],
          others: 0,
          unread: true,
          gaps: [{ part: 'application-log', code: 'unsupported' }],
        },
      });
    }, 120_000);

    it('counts the crashes and the freezes of each program by name and code, and prints no path and nothing but the name and the code of a record', () => {
      const ran = crashesRun(
        withLog(`
  if ($FilterHashtable.LogName -ne 'Application') { throw [System.InvalidOperationException]::new('x') }
  if ($FilterHashtable.Id -eq 1000) {
    Rec 1000 2 1 @('chrome.exe', '1.0', 'x', 'ntdll.dll', '1.0', 'x', 'c0000005', '0001', '1', 'x', 'C:\\Users\\secret\\chrome.exe')
    Rec 1000 2 2 @('CHROME.EXE', '1.0', 'x', 'ntdll.dll', '1.0', 'x', 'C0000005')
    Rec 1000 2 3 @('C:\\Users\\secret\\evil.exe', '1.0', 'x', 'm', '1', 'x', 'zzzz')
    return
  }
  Rec 1002 2 4 @('WINWORD.EXE', '16.0', '0x1')`),
      );
      expect(ran.stdout).not.toMatch(/secret|ntdll|Users|16\.0/);
      const reading = readingOf(ran);
      expect(reading).toMatchObject({
        status: 'ok',
        data: {
          unread: false,
          cut: false,
          others: 0,
          gaps: [],
          groups: [
            { kind: 'crash', program: 'chrome', code: '0xc0000005', count: 2 },
            { kind: 'crash', program: null, code: null, count: 1 },
            { kind: 'hang', program: 'WINWORD', code: null, count: 1 },
          ],
        },
      });
    }, 120_000);

    // c-wire 064014 F1: Windows writes a hang as Information (level 4), which the query for it asks for and the count takes.
    it('counts a freeze that Windows wrote as Information', () => {
      const ran = crashesRun(
        withLog(`
  if ($FilterHashtable.Id -eq 1002) {
    Rec 1002 4 1 @('notepad.exe') | Where-Object { $FilterHashtable.Level -contains $_.Level }
  }`),
      );
      expect(readingOf(ran)).toMatchObject({
        status: 'ok',
        data: { unread: false, groups: [{ kind: 'hang', program: 'notepad', count: 1 }] },
      });
    }, 120_000);

    it('tells forty programs one by one and counts the rest, says when a query reached its limit, and keeps what was read when the other query fails', () => {
      const many = crashesRun(
        withLog(`
  if ($FilterHashtable.Id -eq 1000) { foreach ($n in 1..45) { Rec 1000 2 1 @("p$n.exe") }; return }
  throw [System.UnauthorizedAccessException]::new('x')`),
      );
      const reading = readingOf(many);
      expect(reading.status === 'ok' && reading.data.groups).toHaveLength(40);
      expect(reading).toMatchObject({
        data: { others: 5, unread: true, gaps: [{ part: 'application-log', code: 'denied' }] },
      });
      const cut = pwsh([
        '-File',
        join(
          withLog(
            `if ($FilterHashtable.Id -eq 1000) { foreach ($n in 1..10) { Rec 1000 2 1 @('a.exe') } }`,
          ),
          'doctor-crashes.ps1',
        ),
        '-MaxPerId',
        '10',
      ]);
      expect(readingOf(cut)).toMatchObject({ data: { cut: true, unread: false } });
    }, 120_000);
  });

  // DO-09: the services of Windows and what the Service Control Manager wrote of them are not here. The seams are functions of `_doctor.ps1`: whether this is Windows, the facts about a service (the
  // Service Control Manager and the registry) and the records of the log; the rest is the script's own text.
  describe('doctor-services.ps1', () => {
    const servicesRun = (copy: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}): Ran =>
      pwsh(['-File', join(copy, 'doctor-services.ps1'), ...args], extra);
    const readingOf = (ran: Ran, windowDays = 7) =>
      parseServices(dataOf(ran), Date.now(), { windowDays });
    const dayNumber = (hoursAgo: number): number => {
      const when = new Date(Date.now() - hoursAgo * 3_600_000);
      return when.getFullYear() * 10_000 + (when.getMonth() + 1) * 100 + when.getDate();
    };

    /** Windows as the cases say it: what Windows says of a service, and the records of the Service Control Manager, with the values that they hold (the name is among them). */
    const WINDOWS = `
function Test-WindowsHere { return $true }
function Facts($name, $display, $state, $start, $needs = @(), $groups = $false) {
  [pscustomobject]@{ Name = $name; DisplayName = $display; State = $state; Start = $start; Needs = $needs; NeedsGroups = $groups }
}
function ScmRec($id, $level, $hoursAgo, $first, $second) {
  [pscustomobject]@{ Id = $id; Level = $level; TimeCreated = (Get-Date).AddHours(-$hoursAgo); Properties = @([pscustomobject]@{ Value = $first }, [pscustomobject]@{ Value = $second }) }
}
function Get-ServiceFacts { param([string]$Name) return (Facts $Name ('Display of ' + $Name) 'running' 'auto') }
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  $script:EventsStopped = $null
  $script:EventsReached = [System.Collections.Generic.List[int]]::new()
  foreach ($id in $Watch.Ids) { $script:EventsReached.Add([int]$id) }
  return , [System.Collections.Generic.List[object]]::new()
}`;
    const withWindows = (more = '') => withRows(`${WINDOWS}\n${more}`);

    it('says that the services are a part that this PC does not offer, when this is not Windows, and that the states and the log are unread: it is no quiet PC', () => {
      const ran = servicesRun(folder);
      expect(readingOf(ran)).toMatchObject({
        status: 'ok',
        data: {
          services: [],
          absent: [],
          failures: [],
          ids: [],
          unread: ['services', 'failures'],
          gaps: [
            { part: 'services', code: 'unsupported' },
            { part: 'system-log', code: 'unsupported' },
          ],
          windowDays: 7,
        },
      });
    }, 120_000);

    // c-adv 044324 F3: a query that fails after it gave a record loses neither the record nor the states that were read.
    it('keeps a record that a query gave before it failed, and the states that were read', () => {
      const copy = withRows(`
function Test-WindowsHere { return $true }
function Get-ServiceFacts { param([string]$Name) [pscustomobject]@{ Name = $Name; DisplayName = $Name; State = 'running'; Start = 'auto'; Needs = @(); NeedsGroups = $false } }
function Get-WinEvent {
  [CmdletBinding()] param($FilterHashtable, $MaxEvents)
  if ($FilterHashtable.Id -eq 7000) {
    [pscustomobject]@{ Id = 7000; Level = 2; TimeCreated = (Get-Date).AddHours(-1); Properties = @([pscustomobject]@{ Value = 'wuauserv' }) }
    throw [System.InvalidOperationException]::new('query failed')
  }
}`);
      expect(readingOf(servicesRun(copy))).toMatchObject({
        status: 'ok',
        data: { unread: ['failures'], failures: [{ service: 'wuauserv', id: 7000, count: 1 }] },
      });
    }, 120_000);

    it('tells each service of the table, in the order of the table, by its state and how it is set to start and which of the others it needs directly, and says which are not on this PC', () => {
      const copy = withWindows(`
function Get-ServiceFacts {
  param([string]$Name)
  switch ($Name) {
    'WlanSvc' { return $null }
    'wuauserv' { return (Facts 'wuauserv' 'SECRET Display Name' 'stopped' 'manual' @('rpcss', 'RpcEptMapper', 'wuauserv', 'rpcss', 'SECRET-VendorService') $true) }
    'Audiosrv' { return (Facts 'Audiosrv' 'x' 'pending' 'delayed' @('AudioEndpointBuilder')) }
    'Spooler' { return (Facts 'Spooler' 'x' 'running' 'disabled') }
    'bthserv' { return (Facts 'bthserv' 'x' 'unknown' 'unknown') }
    default { return (Facts $Name ('Display of ' + $Name) 'running' 'auto') }
  }
}`);
      const ran = servicesRun(copy);
      // Nothing that Windows called a service is printed, and nothing is printed but one line of JSON.
      expect(ran.stdout).not.toMatch(/SECRET|Display of|VendorService/);
      expect(ran.stdout.trim().split(/\r?\n/)).toHaveLength(1);
      const reading = readingOf(ran);
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      expect(reading.data.services.map((one) => one.name)).toEqual(
        SERVICES.map((one) => one.name).filter((name) => name !== 'WlanSvc'),
      );
      expect(reading.data.absent).toEqual(['WlanSvc']);
      const by = (name: string) => reading.data.services.find((one) => one.name === name);
      // What it needs is told by the names of the table, once each, never itself, and a need that is not in the table (or a group) is not named: it is said to be there.
      expect(by('wuauserv')).toEqual({
        name: 'wuauserv',
        state: 'stopped',
        start: 'manual',
        needs: ['RpcSs', 'RpcEptMapper'],
        needsOthers: true,
      });
      expect(by('Audiosrv')).toEqual({
        name: 'Audiosrv',
        state: 'pending',
        start: 'delayed',
        needs: ['AudioEndpointBuilder'],
        needsOthers: false,
      });
      expect([by('Spooler')?.state, by('Spooler')?.start]).toEqual(['running', 'disabled']);
      expect([by('bthserv')?.state, by('bthserv')?.start]).toEqual(['unknown', 'unknown']);
      expect(reading.data).toMatchObject({ unread: [], gaps: [], failures: [] });
      expect(reading.data.ids.map((one) => one.id)).toEqual(SERVICE_FAILURES.map((one) => one.id));
    }, 120_000);

    it('tells what a service needs by the names of the table, once each and never itself, and says that it needs more when a need is not in the table or is a group: what is printed is the table, and never a name that Windows gave', () => {
      const copy = withWindows(`
function Get-ServiceFacts {
  param([string]$Name)
  switch ($Name) {
    'wuauserv' { return (Facts 'wuauserv' 'x' 'running' 'manual' @('rpcss', 'RpcEptMapper', 'wuauserv', 'RPCSS') $false) }
    'BITS' { return (Facts 'BITS' 'x' 'running' 'manual' @('RpcSs', 'SECRET-VendorService') $false) }
    'msiserver' { return (Facts 'msiserver' 'x' 'running' 'manual' @('RpcSs') $true) }
    'Spooler' { return (Facts 'Spooler' 'x' 'running' 'manual' @() $false) }
    default { return (Facts $Name ('Display of ' + $Name) 'running' 'auto') }
  }
}`);
      const ran = servicesRun(copy);
      expect(ran.stdout).not.toMatch(/SECRET|VendorService|rpcss"/);
      // The reply as the script wrote it, before anything reads it: the parser takes a service twice or itself out, and the script must not give it one.
      const rows = (
        dataOf(ran) as {
          services: Array<{ name: string; needs: string[]; needsOthers: boolean }>;
        }
      ).services;
      const row = (name: string) => rows.find((one) => one.name === name);
      expect(row('wuauserv')).toMatchObject({
        needs: ['RpcSs', 'RpcEptMapper'],
        needsOthers: false,
      });
      expect(row('BITS')).toMatchObject({ needs: ['RpcSs'], needsOthers: true });
      expect(row('msiserver')).toMatchObject({ needs: ['RpcSs'], needsOthers: true });
      expect(row('Spooler')).toMatchObject({ needs: [], needsOthers: false });
    }, 120_000);

    it('matches a record to the display name of a service that Windows tells with blanks around it, and counts it for that service', () => {
      const copy = withWindows(`
function Get-ServiceFacts {
  param([string]$Name)
  if ($Name -eq 'msiserver') { return (Facts 'msiserver' '  Padded  Installer ' 'running' 'manual') }
  return (Facts $Name ('Display of ' + $Name) 'running' 'auto')
}
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  $script:EventsStopped = $null
  $script:EventsReached = [System.Collections.Generic.List[int]]::new()
  foreach ($id in $Watch.Ids) { $script:EventsReached.Add([int]$id) }
  return , @((ScmRec 7000 2 1 'padded  installer' $null))
}`);
      const reading = readingOf(servicesRun(copy));
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      expect(reading.data.failures).toMatchObject([{ service: 'msiserver', id: 7000, count: 1 }]);
    }, 120_000);

    it('gives the reader of the records the end of its whole time, counted from its budget, which is inside the time that the reader of the app gives the helper', () => {
      const seen = join(home, 'services-deadline.txt');
      const copy = withWindows(`
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  [System.IO.File]::AppendAllText($env:BK_SEEN, [string](([DateTime]$script:EventsDeadline - [DateTime]::UtcNow).TotalSeconds) + [Environment]::NewLine)
  $script:EventsStopped = $null
  $script:EventsReached = [System.Collections.Generic.List[int]]::new()
  return , @()
}`);
      servicesRun(copy, [], { BK_SEEN: seen });
      const left = readFileSync(seen, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => Number(line));
      // One query for all the ids, asked once: what is left is the budget less the time that the facts took.
      expect(left).toHaveLength(1);
      expect(left[0]).toBeGreaterThan(15);
      expect(left[0]).toBeLessThanOrEqual(25);
    }, 120_000);

    it('says in one word that the services could not be read when something outside of the readings fails, and tells nothing of what it said', () => {
      const copy = withWindows(`
function New-Gaps { throw [System.InvalidOperationException]::new('SECRET-WORDS C:\\\\Users\\\\ana') }`);
      const ran = servicesRun(copy);
      expect(ran.stdout).not.toContain('SECRET');
      expect(() => dataOf(ran)).toThrow(/The services could not be read/);
    }, 120_000);

    it('counts what the Service Control Manager wrote of a service of the table by its display name or its short name, in any case, and takes a name that matches none, or two of them, for no service', () => {
      const copy = withWindows(`
function Get-ServiceFacts {
  param([string]$Name)
  switch ($Name) {
    'wuauserv' { return (Facts 'wuauserv' 'Windows Update' 'running' 'manual') }
    'BITS' { return (Facts 'BITS' 'Background Intelligent Transfer Service' 'running' 'manual') }
    'Spooler' { return (Facts 'Spooler' 'Shared Name' 'running' 'auto') }
    'W32Time' { return (Facts 'W32Time' 'Shared Name' 'running' 'auto') }
    default { return (Facts $Name ('Display of ' + $Name) 'running' 'auto') }
  }
}
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  $script:EventsStopped = $null
  $script:EventsReached = [System.Collections.Generic.List[int]]::new()
  foreach ($id in $Watch.Ids) { $script:EventsReached.Add([int]$id) }
  return , @(
    (ScmRec 7000 2 5 'Windows Update' $null),
    (ScmRec 7000 2 30 '  windows UPDATE  ' $null),
    (ScmRec 7001 2 1 'Windows Update' 'Remote Procedure Call (RPC)'),
    (ScmRec 7009 2 2 '30000' 'BITS'),
    (ScmRec 7011 2 3 '30000' 'background intelligent transfer service'),
    (ScmRec 7011 2 4 '30000' 'bits'),
    (ScmRec 7031 2 6 'SECRET Vendor Service' '1'),
    (ScmRec 7034 2 7 'Shared Name' '1'),
    (ScmRec 7034 2 8 $null $null),
    (ScmRec 7023 4 9 'Windows Update' $null),
    [pscustomobject]@{ Id = 7000; Level = 2; TimeCreated = $null; Properties = @() },
    [pscustomobject]@{ Id = 7040; Level = 2; TimeCreated = (Get-Date); Properties = @([pscustomobject]@{ Value = 'Windows Update' }) }
  )
}`);
      const ran = servicesRun(copy);
      expect(ran.stdout).not.toMatch(/SECRET|Windows Update|Display of|Shared Name/);
      const reading = readingOf(ran);
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      const failure = (service: string | null, id: number) =>
        reading.data.failures.find((one) => one.service === service && one.id === id);
      // Two records of 7000 for Windows Update, by its display name (the second with blanks and other letters), on two days when they were written so.
      expect(failure('wuauserv', 7000)).toMatchObject({ count: 2 });
      expect(failure('wuauserv', 7000)?.days).toEqual(
        [...new Set([dayNumber(30), dayNumber(5)])].sort(),
      );
      expect(failure('wuauserv', 7000)?.lastAt).toBeGreaterThan(Date.now() - 6 * 3_600_000);
      expect(failure('wuauserv', 7000)?.lastAt).toBeLessThan(Date.now() - 4 * 3_600_000);
      // 7001 names the service that did not start in the first value and what it needed in the second: it is the first that counts.
      expect(failure('wuauserv', 7001)).toMatchObject({ count: 1 });
      // 7009 and 7011 begin with a time: the second value is the service, by its short name or its display name.
      expect(failure('BITS', 7009)).toMatchObject({ count: 1 });
      expect(failure('BITS', 7011)).toMatchObject({ count: 2 });
      // A name that matches no service of the table, one that two of them have, a record with no name and a record that is a record of another kind are no service.
      expect(failure(null, 7031)).toMatchObject({ count: 1 });
      expect(failure(null, 7034)).toMatchObject({ count: 2 });
      expect(failure('Spooler', 7034)).toBeUndefined();
      expect(failure('W32Time', 7034)).toBeUndefined();
      // A record of a level that is not counted, one with no time and an id that is not one of the eight are not counted as failures, but the log gave them: that is what `returned` says.
      expect(reading.data.failures.some((one) => one.id === 7023)).toBe(false);
      expect(reading.data.failures.some((one) => one.id === 7040)).toBe(false);
      const returned = Object.fromEntries(reading.data.ids.map((one) => [one.id, one.returned]));
      expect(returned).toMatchObject({
        7000: 3,
        7001: 1,
        7009: 1,
        7011: 2,
        7023: 1,
        7031: 1,
        7034: 2,
        7024: 0,
      });
      expect(reading.data.ids.every((one) => !one.cut)).toBe(true);
    }, 120_000);

    it('says for each id what the log gave and whether it was cut, even when nothing was about a service of the table: a noisy id is cut and a quiet one is not', () => {
      const copy = withWindows(`
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  $script:EventsStopped = $null
  $script:EventsReached = [System.Collections.Generic.List[int]]::new()
  foreach ($id in $Watch.Ids) { $script:EventsReached.Add([int]$id) }
  $many = @(); foreach ($n in 1..$Max) { $many += ,(ScmRec 7031 2 1 ('Vendor ' + [string]$n) '1') }
  return , $many
}`);
      const reading = readingOf(servicesRun(copy, ['-MaxPerId', '10']));
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      expect(reading.data.failures).toMatchObject([{ service: null, id: 7031, count: 10 }]);
      expect(reading.data.ids.map((one) => [one.id, one.returned, one.cut])).toEqual(
        SERVICE_FAILURES.map((one) => [one.id, one.id === 7031 ? 10 : 0, one.id === 7031]),
      );
    }, 120_000);

    it('keeps what it read of the ids that it reached when the log was not read in full, names the log as unread with the reason, and tells only the ids that were reached', () => {
      const copy = withWindows(`
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  $script:EventsStopped = [System.TimeoutException]::new('SECRET-WORDS')
  $script:EventsReached = [System.Collections.Generic.List[int]]::new()
  $script:EventsReached.Add(7000)
  $script:EventsReached.Add(7001)
  return , @((ScmRec 7000 2 2 'Display of BITS' $null))
}`);
      const ran = servicesRun(copy);
      expect(ran.stdout).not.toContain('SECRET');
      const reading = readingOf(ran);
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      expect(reading.data.failures).toMatchObject([{ service: 'BITS', id: 7000, count: 1 }]);
      expect(reading.data.ids.map((one) => one.id)).toEqual([7000, 7001]);
      expect(reading.data.unread).toEqual(['failures']);
      expect(reading.data.gaps).toEqual([{ part: 'system-log', code: 'timeout' }]);
      expect(reading.data.services).toHaveLength(SERVICES.length);
    }, 120_000);

    it('names the log as unread with the word for why when it cannot be asked at all, and still tells the states', () => {
      const copy = withWindows(`
function Read-WatchedEvents { param($Watch, [DateTime]$Since, [int]$Max) throw [System.UnauthorizedAccessException]::new('SECRET-WORDS C:\\\\Users\\\\ana') }`);
      const ran = servicesRun(copy);
      expect(ran.stdout).not.toContain('SECRET');
      expect(readingOf(ran)).toMatchObject({
        status: 'ok',
        data: {
          unread: ['failures'],
          gaps: [{ part: 'system-log', code: 'denied' }],
          failures: [],
          ids: [],
        },
      });
    }, 120_000);

    it('names the states as unread when Windows will not tell of a service, leaves that service out of the list and out of the absent, and tells the others', () => {
      const copy = withWindows(`
function Get-ServiceFacts {
  param([string]$Name)
  if ($Name -eq 'Spooler') { throw [System.UnauthorizedAccessException]::new('SECRET-WORDS C:\\\\Users\\\\ana') }
  return (Facts $Name ('Display of ' + $Name) 'running' 'auto')
}`);
      const ran = servicesRun(copy);
      expect(ran.stdout).not.toContain('SECRET');
      const reading = readingOf(ran);
      expect(reading.status).toBe('ok');
      if (reading.status !== 'ok') return;
      expect(reading.data.unread).toEqual(['services']);
      expect(reading.data.gaps).toEqual([{ part: 'services', code: 'denied' }]);
      expect(reading.data.services.map((one) => one.name)).not.toContain('Spooler');
      expect(reading.data.absent).not.toContain('Spooler');
      expect(reading.data.services).toHaveLength(SERVICES.length - 1);
    }, 120_000);

    it('asks the log once, for the eight ids of the Service Control Manager in the order of the table, for the days and the limit that it was given', () => {
      const asked = join(home, 'asked-services.txt');
      const copy = withWindows(`
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  $days = [math]::Round(((Get-Date) - $Since).TotalDays, 1)
  [System.IO.File]::AppendAllText($env:BK_ASKED, $Watch.Provider + ' ' + [string]$Max + ' ' + [string]$days + ' ' + (($Watch.Ids | ForEach-Object { [string]$_ }) -join ',') + [Environment]::NewLine)
  $script:EventsStopped = $null
  $script:EventsReached = [System.Collections.Generic.List[int]]::new()
  return , @()
}`);
      const ran = servicesRun(copy, ['-Days', '3', '-MaxPerId', '25'], { BK_ASKED: asked });
      expect(readFileSync(asked, 'utf8').trim()).toBe(
        `Service Control Manager 25 3 ${SERVICE_FAILURES.map((one) => one.id.toString()).join(',')}`,
      );
      expect(dataOf(ran)).toMatchObject({ windowDays: 3 });
    }, 120_000);

    it('refuses a number of days or of records that is out of range, and reads nothing', () => {
      for (const args of [
        ['-Days', '0'],
        ['-Days', '32'],
        ['-MaxPerId', '9'],
        ['-MaxPerId', '5001'],
        ['-Service', 'x'],
      ]) {
        const ran = servicesRun(folder, args);
        expect(ran.status, args.join(' ')).not.toBe(0);
        expect(ran.stdout, args.join(' ')).not.toContain('"services"');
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
function Entry($name, $command, $kind = 'string') { [pscustomobject]@{ Name = $name; Command = $command; Kind = $kind } }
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

    // c-docs F1 (P0): the doctor uses the network for the internet checks and for nothing else. A Startup folder that Windows redirects to a share, to a drive that is a share or through a
    // link is not asked what it holds (that would make this PC contact the other computer, and sign in to it): the source is told as one that was not looked at, and nothing is asked of it.
    describe('a Startup folder that is not a plain folder on the drive of Windows', () => {
      const PLAIN_USER =
        'C:\\Users\\ana\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup';
      const COMMON = 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\StartUp';

      /** Windows as the cases say it: no registry, the user's Startup folder where the case puts it, and what is asked of a path written down (to a file, as the collector prints nothing of it). */
      const where = (userStartup: string): string => `${ENTRIES}
$script:UserStartup = '${userStartup}'
function Open-StartupKey { param($Hive, $Path) return $null }
function Get-StartupFolderPath {
  param([string]$Special)
  if ($Special -eq 'Startup') { return $script:UserStartup }
  return '${COMMON}'
}
function Get-WindowsDriveLetter { return 'C' }
function Get-PathAttributes {
  param([string]$Path)
  [System.IO.File]::AppendAllText($env:BK_TOUCH_LOG, 'ATTR ' + $Path + [char]10)
  if ($Path -like '*Link*') { return ([System.IO.FileAttributes]::Directory -bor [System.IO.FileAttributes]::ReparsePoint) }
  return [System.IO.FileAttributes]::Directory
}
function Get-FolderFilePaths {
  param([string]$Path)
  [System.IO.File]::AppendAllText($env:BK_TOUCH_LOG, 'LIST ' + $Path + [char]10)
  $names = [System.Collections.Generic.List[string]]::new()
  # A slash: the PowerShell that runs this is on Linux, which takes only that for the end of a folder name (Windows takes both).
  $names.Add($Path + '/Welcome.lnk')
  $names.Add($Path + '/desktop.ini')
  return , $names
}`;

      const readOf = (userStartup: string) => {
        const log = join(mkdtempSync(join(home, 'touch-')), 'touched.txt');
        writeFileSync(log, '');
        const ran = startupRun(withRows(where(userStartup)), [], { BK_TOUCH_LOG: log });
        const reading = readingOf(ran);
        if (reading.status !== 'ok') throw new Error(`not read: ${ran.stdout}`);
        const touched = readFileSync(log, 'utf8').split('\n').filter(Boolean);
        return { ran, reading, touched };
      };

      it('lists a plain folder of the drive of Windows, as it is, after asking about each part of its path', () => {
        const { reading, touched } = readOf(PLAIN_USER);
        expect(reading.data).toMatchObject({ cut: [], unread: [], gaps: [] });
        expect(reading.data.items.map((item) => [item.source, item.name])).toEqual([
          ['folder-user', 'Welcome.lnk'],
          ['folder-common', 'Welcome.lnk'],
        ]);
        expect(touched).toContain(`ATTR ${PLAIN_USER}`);
        expect(touched).toContain(`LIST ${PLAIN_USER}`);
      }, 120_000);

      const NOT_HERE: ReadonlyArray<readonly [string, string, RegExp]> = [
        ['a share', '\\\\files\\home\\ana\\Startup', /files|home/i],
        [
          'a share written as a device path',
          '\\\\?\\UNC\\files\\home\\ana\\Startup',
          /files|home/i,
        ],
        ['a drive of another letter (a mapped drive is one)', 'Z:\\Startup', /Z:/],
        [
          'a path through a link (a link may lead to a share)',
          'C:\\Users\\ana\\Link\\Start Menu\\Startup',
          /Start Menu\\Startup/,
        ],
      ];

      it.each(NOT_HERE)(
        'does not ask %s what it holds, names the source as one that was not looked at and keeps the other folder',
        (_name, userStartup, secret) => {
          const { ran, reading, touched } = readOf(userStartup);
          expect(reading.data.unread).toEqual(['folder-user']);
          expect(reading.data.gaps).toEqual([{ part: 'startup', code: 'declined' }]);
          // What is on this PC is told as it is, and the folder that was not looked at is no empty one.
          expect(reading.data.items.map((item) => [item.source, item.name])).toEqual([
            ['folder-common', 'Welcome.lnk'],
          ]);
          expect(touched.filter((line) => secret.test(line))).toEqual([]);
          expect(ran.stdout).not.toMatch(secret);
        },
        120_000,
      );

      it('stops at the link: the parts above it are asked about, and no part below it', () => {
        const { touched } = readOf('C:\\Users\\ana\\Link\\Start Menu\\Startup');
        const mine = touched.filter((line) => line.includes('Users'));
        expect(mine).toEqual([
          'ATTR C:\\Users',
          'ATTR C:\\Users\\ana',
          'ATTR C:\\Users\\ana\\Link',
        ]);
      }, 120_000);

      // The cases above say what a Windows would of a drive and of a link; these two helpers are the ones that really ask, so they are asked here of a real folder and a real link (a symbolic link is
      // a link on Linux as a junction or a symbolic link is on Windows), and what they answer is what the check goes by.
      it.skipIf(process.platform === 'win32')(
        'asks the real file system through its two helpers: a link is told as one, a folder gives the files that it holds, and a part that is not there is not found',
        () => {
          const base = mkdtempSync(join(home, 'real-'));
          const target = join(base, 'target');
          mkdirSync(target);
          writeFileSync(join(target, 'A.lnk'), 'x');
          symlinkSync(target, join(base, 'link'));
          const ran = command(`
$says = [ordered]@{}
$says.plain = [string](Get-PathAttributes '${target}')
$says.link = [string](Get-PathAttributes '${join(base, 'link')}')
$list = Get-FolderFilePaths '${target}'
$says.files = @($list)
try { [void](Get-PathAttributes '${join(base, 'nowhere')}'); $says.missing = 'no error' } catch [System.IO.FileNotFoundException] { $says.missing = 'not found' }
[Console]::Out.Write(($says | ConvertTo-Json -Compress))`);
          const said = JSON.parse(ran.stdout) as Record<string, unknown>;
          expect(said['plain']).toBe('Directory');
          expect(String(said['link'])).toMatch(/ReparsePoint/);
          expect(said['files']).toEqual([join(target, 'A.lnk')]);
          expect(said['missing']).toBe('not found');
        },
        120_000,
      );
    });

    // c-adv F5 (P1): `Directory.Exists` is false for a folder that this account may not look into, and the reader told it as empty: the entries of an unreadable Startup folder vanished
    // from the list and from the notice of what was not read. Only a folder that is not there is empty; any other failure is the collector's, which names the source as unread.
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'does not take a Startup folder that it may not look into for an empty one (it is denied), and takes one that is not there for empty',
      () => {
        const parent = mkdtempSync(join(home, 'locked-'));
        const startup = join(parent, 'Startup');
        mkdirSync(startup);
        writeFileSync(join(startup, 'Important.lnk'), 'x');
        const elsewhere = mkdtempSync(join(home, 'open-'));
        chmodSync(parent, 0);
        try {
          const ran = command(`
function Test-LocalFolder { param([string]$Path) return $true }
$says = [ordered]@{}
try { $list = Get-StartupFolderFiles '${startup}' 40; $says.locked = @($list).Count } catch { $says.locked = Get-GapCode $_.Exception }
try { $list = Get-StartupFolderFiles '${join(elsewhere, 'nowhere')}' 40; $says.missing = @($list).Count } catch { $says.missing = Get-GapCode $_.Exception }
try { $list = Get-StartupFolderFiles '' 40; $says.none = @($list).Count } catch { $says.none = Get-GapCode $_.Exception }
[Console]::Out.Write(($says | ConvertTo-Json -Compress))`);
          expect(JSON.parse(ran.stdout)).toEqual({ locked: 'denied', missing: 0, none: 'failed' });
        } finally {
          chmodSync(parent, 0o700);
          rmSync(parent, { recursive: true, force: true });
          rmSync(elsewhere, { recursive: true, force: true });
        }
      },
      120_000,
    );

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
        {
          source: 'run-user',
          name: 'Spotify',
          program: 'Spotify',
          state: 'on',
          identity: {
            hexName: hexOf('Spotify'),
            valueKind: 'string',
            fingerprint: createHash('sha256')
              .update(
                '"C:\\Users\\ana\\AppData\\Roaming\\Spotify\\Spotify.exe" --autostart --SECRET-ARG',
                'utf8',
              )
              .digest('hex'),
            prior: 'none',
          },
        },
        { source: 'run-user', name: 'Steam', program: 'steam', state: 'off', identity: null },
        { source: 'run-user', name: 'Updater', program: null, state: 'on', identity: null },
        {
          source: 'run-machine',
          name: 'SecurityHealth',
          program: 'SecurityHealthSystray',
          state: 'on',
          identity: null,
        },
        {
          source: 'run-machine',
          name: 'Weird',
          program: 'weird',
          state: 'unknown',
          identity: null,
        },
        {
          source: 'folder-user',
          name: 'Dropbox.lnk',
          program: null,
          state: 'on',
          identity: null,
        },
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
        {
          source: 'run-user',
          name: 'Spotify',
          program: 'spotify',
          state: 'unknown',
          identity: null,
        },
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

    it('tells the identity of an entry of the own list that may be turned off, and of no other: the name in hex, the kind of the value, the fingerprint of the command as it is written and the approval as it was', () => {
      const spotify = '"C:\\apps\\Spotify.exe" --autostart --SECRET-ARG';
      const steam = '"C:\\apps\\steam.exe" -silent';
      const copy = withRows(`${ENTRIES}
function Read-StartupSource {
  param($Source, [int]$Max)
  switch ($Source.Id) {
    'run-user' {
      return , @(
        (Entry 'Spotify' '${spotify}'),
        (Entry 'Steam' '${steam}' 'expand'),
        (Entry 'OffOne' '"C:\\apps\\off.exe"'),
        (Entry 'Updater' 'C:\\Program Files\\Some Vendor\\x.exe -x'),
        (Entry ('n' * 65) '"C:\\apps\\long.exe"'),
        (Entry ('a' + [string][char]0xD800) '"C:\\apps\\lone.exe"'),
        (Entry 'Short12' '"C:\\apps\\s12.exe"'),
        (Entry (([string][char]0x6F22) * 64) '"C:\\apps\\cjk64.exe"'),
        (Entry (([string][char]0x6F22) * 65) '"C:\\apps\\cjk65.exe"'),
        (Entry 'LoneCmd' ('"C:\\apps\\lonecmd.exe" ' + [string][char]0xD800)),
        (Entry 'Replaced' ('"C:\\apps\\replaced.exe" ' + [string][char]0xFFFD))
      )
    }
    'run-machine' { return , @((Entry 'Machine' '"C:\\apps\\m.exe"')) }
    default { return , @() }
  }
}
function Read-StartupApprovals {
  param($Source)
  if ($Source.Id -ne 'run-user') { return @{} }
  return @{ 'steam' = (Bytes 6); 'offone' = (Bytes 3); 'short12' = ([byte[]](2, 0, 0, 0)) }
}`);
      const ran = startupRun(copy);
      expect(ran.stdout).not.toMatch(/SECRET|autostart|apps/i);
      const items = (
        dataOf(ran) as {
          items: Array<{ name: string | null; program: string | null; pin: unknown }>;
        }
      ).items;
      const pin = (name: string) => items.find((item) => item.name === name)?.pin;
      const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
      expect(pin('Spotify')).toEqual({
        n: hexOf('Spotify'),
        k: 's',
        h: sha(spotify),
        p: 'none',
      });
      expect(pin('Steam')).toEqual({
        n: hexOf('Steam'),
        k: 'e',
        h: sha(steam),
        p: '060000000000000000000000',
      });
      // An entry that is off, one whose program cannot be told, a name that is too long or has no UTF-8 that reads back, an approval that is not twelve bytes, and the machine's: none.
      expect(pin('OffOne')).toBeNull();
      expect(pin('Updater')).toBeNull();
      expect(pin('Short12')).toBeNull();
      expect(pin('Machine')).toBeNull();
      // The longest name that gets an identity is 64 letters, which is 192 bytes of UTF-8 and so 384 digits (the change accepts 512): one letter more is none.
      const cjk = '\u6F22'.repeat(64);
      expect(pin(cjk)).toEqual({
        n: hexOf(cjk),
        k: 's',
        h: sha('"C:\\apps\\cjk64.exe"'),
        p: 'none',
      });
      expect((pin(cjk) as { n: string }).n).toHaveLength(384);
      expect(items.find((item) => item.program === 'cjk65')?.pin).toBeNull();
      // A command that has no UTF-8 that reads back has no fingerprint, and so no identity: it would have had the fingerprint of the command that has the replacement character instead.
      expect(pin('LoneCmd')).toBeNull();
      expect(pin('Replaced')).toEqual({
        n: hexOf('Replaced'),
        k: 's',
        h: sha('"C:\\apps\\replaced.exe" \uFFFD'),
        p: 'none',
      });
      expect(items.filter((item) => item.pin !== null)).toHaveLength(4);
      expect(items.every((item) => 'pin' in item)).toBe(true);
    }, 120_000);

    it('tells no identity when what Windows keeps of the entries could not be read, since it is not known that they are on', () => {
      const copy = withRows(`${ENTRIES}
function Read-StartupSource {
  param($Source, [int]$Max)
  if ($Source.Id -eq 'run-user') { return , @((Entry 'Spotify' '"C:\\apps\\Spotify.exe"')) }
  return , @()
}
function Read-StartupApprovals { param($Source) throw [System.UnauthorizedAccessException]::new('x') }`);
      const items = (dataOf(startupRun(copy)) as { items: Array<{ state: string; pin: unknown }> })
        .items;
      expect(items).toEqual([expect.objectContaining({ state: 'unknown', pin: null })]);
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

    it('lists an app from the Microsoft Store once, on when any of its startup tasks is on, by a name that a person knows, and says when Windows would not open one', () => {
      const copy = withRows(`${ENTRIES}
function Open-StartupKey { param($Hive, $Path) return $null }
function Get-StartupFolderFiles { param([string]$Path, [int]$Max) return , @() }
function Get-PackagedTaskStates {
  param([string]$Hive, [string]$Path)
  if ($Hive -ne 'CurrentUser' -or $Path -notlike '*\\AppModel\\SystemAppData') { throw 'an unexpected key' }
  $script:PackagedRefused = $true
  return , @(
    [pscustomobject]@{ Family = 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0'; State = 0 },
    [pscustomobject]@{ Family = 'SpotifyAB.SpotifyMusic_evil'; State = 2 },
    [pscustomobject]@{ Family = 'Contoso.Tool_1'; State = 1 },
    [pscustomobject]@{ Family = 'Contoso.Tool_1'; State = 4 },
    [pscustomobject]@{ Family = 'Contoso.Off_1'; State = 0 },
    [pscustomobject]@{ Family = 'Contoso.Odd_1'; State = 7 }
  )
}`);
      const reading = readingOf(startupRun(copy));
      expect(reading).toMatchObject({
        status: 'ok',
        data: {
          items: [
            { source: 'packaged', name: 'Off', program: null, state: 'off', identity: null },
            { source: 'packaged', name: 'Tool', program: null, state: 'on', identity: null },
            // c-sec 151502 F1: a package of another publisher is another app, and names no program.
            { source: 'packaged', name: 'SpotifyMusic', program: null, state: 'on' },
            { source: 'packaged', name: 'Spotify', program: 'spotify', state: 'off' },
          ],
          cut: ['packaged'],
          unread: [],
          gaps: [{ part: 'startup', code: 'partial' }],
        },
      });
    }, 120_000);

    // c-cor 151245 F2: a task that cannot be read does not make its app "off".
    it('does not tell an app as off when one of its startup tasks could not be read', () => {
      const copy = withRows(`${ENTRIES}
function Get-StartupFolderFiles { param([string]$Path, [int]$Max) return , @() }
function Open-StartupKey {
  param($Hive, $Path)
  if ($Path -like '*\\Contoso.App_1\\Denied') { throw [System.Security.SecurityException]::new('no') }
  if ($Path -notlike '*\\AppModel\\SystemAppData*') { return $null }
  $names = @()
  if ($Path -like '*\\SystemAppData') { $names = @('Contoso.App_1') } elseif ($Path -like '*\\Contoso.App_1') { $names = @('Off', 'Denied') }
  $key = [pscustomobject]@{ Names = $names }
  $key | Add-Member -MemberType ScriptMethod -Name GetSubKeyNames -Value { return , $this.Names }
  $key | Add-Member -MemberType ScriptMethod -Name GetValue -Value { param($n) return 0 }
  $key | Add-Member -MemberType ScriptMethod -Name Dispose -Value { }
  return $key
}`);
      const reading = readingOf(startupRun(copy));
      expect(reading).toMatchObject({
        status: 'ok',
        data: {
          items: [{ source: 'packaged', name: 'App', program: null, state: 'unknown' }],
          cut: ['packaged'],
        },
      });
    }, 120_000);

    // c-sec 151502 F3: the walk of the packages stops at its cap, and says that something was left out.
    it('opens at most a set number of keys for the apps from the Microsoft Store', () => {
      const copy = withRows(`${ENTRIES}
function Get-StartupFolderFiles { param([string]$Path, [int]$Max) return , @() }
$script:MaxPackagedKeys = 2
function Open-StartupKey {
  param($Hive, $Path)
  if ($Path -notlike '*\\AppModel\\SystemAppData*') { return $null }
  $names = @()
  if ($Path -like '*\\SystemAppData') { $names = @('Contoso.One_1', 'Contoso.Two_1') } elseif ($Path -like '*_1') { $names = @('Task') }
  $key = [pscustomobject]@{ Names = $names }
  $key | Add-Member -MemberType ScriptMethod -Name GetSubKeyNames -Value { return , $this.Names }
  $key | Add-Member -MemberType ScriptMethod -Name GetValue -Value { param($n) return 2 }
  $key | Add-Member -MemberType ScriptMethod -Name Dispose -Value { }
  return $key
}`);
      expect(readingOf(startupRun(copy))).toMatchObject({
        status: 'ok',
        data: {
          items: [{ source: 'packaged', name: 'One', state: 'on' }],
          cut: ['packaged'],
        },
      });
    }, 120_000);

    // c-cor 181818 F3: a package whose tasks were not all read is not told as off.
    it('does not tell an app as off when the cap came before all its startup tasks', () => {
      const copy = withRows(`${ENTRIES}
function Get-StartupFolderFiles { param([string]$Path, [int]$Max) return , @() }
$script:MaxPackagedKeys = 2
function Open-StartupKey {
  param($Hive, $Path)
  if ($Path -notlike '*\\AppModel\\SystemAppData*') { return $null }
  $names = @()
  if ($Path -like '*\\SystemAppData') { $names = @('Contoso.App_1') } elseif ($Path -like '*_1') { $names = @('Off', 'On') }
  $key = [pscustomobject]@{ Names = $names; State = [int]($Path -like '*\\On') * 2 }
  $key | Add-Member -MemberType ScriptMethod -Name GetSubKeyNames -Value { return , $this.Names }
  $key | Add-Member -MemberType ScriptMethod -Name GetValue -Value { param($n) return $this.State }
  $key | Add-Member -MemberType ScriptMethod -Name Dispose -Value { }
  return $key
}`);
      expect(readingOf(startupRun(copy))).toMatchObject({
        status: 'ok',
        data: {
          items: [{ source: 'packaged', name: 'App', state: 'unknown' }],
          cut: ['packaged'],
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

  // DO-08 (the fix): the helper that turns an entry off, over a registry that a case says (the functions that read and write it are put in their place in a copy of the folder, as the readers'
  // are), so that the real decision logic runs: what it checks, what it writes, and what it says for each way that it can go.
  describe('doctor-startup-off.ps1', () => {
    const COMMAND = '"C:\\apps\\Spotify.exe" --autostart --SECRET-ARG';
    const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
    /** The identity that a reading made of an entry that is called `name`, as the helper is handed it. */
    const targetOf = (
      name: string,
      patch: { kind?: string; command?: string; prior?: string } = {},
    ): string =>
      `run-user:${hexOf(name)}:${patch.kind ?? 's'}:${sha(patch.command ?? COMMAND)}:${patch.prior ?? 'none'}`;

    /** A text for PowerShell: one that is plain, or an expression of its own (what an ASCII source cannot hold is made of its characters). */
    type Text = string | { ps: string };
    const ps = (text: Text): string =>
      typeof text === 'string' ? `'${text.replace(/'/g, "''")}'` : text.ps;
    const bytesPs = (hex: string): string =>
      `([byte[]](${(hex.match(/../g) ?? []).map((pair) => `0x${pair}`).join(',')}))`;

    interface World {
      /** The value that the Run key has for the name that was looked at: as the registry has stored it. `null`: none. */
      value?: { name: Text; command: Text; kind?: 'string' | 'expand' } | null;
      /** What the key of approvals holds: for each name its bytes in hex, or `kind:<word>` for a value that is not bytes. */
      approvals?: Record<string, string>;
      readValue?: 'denied' | 'fails';
      /** The first reading of the approvals fails. */
      readApprovals?: 'denied' | 'fails';
      /** What the write does; `writes` is what it does when nothing is wrong. */
      write?: 'writes' | 'denied' | 'security' | 'fails' | 'fails-after-write' | 'ignored';
      /** The reading of the approvals after the write fails. */
      readBack?: 'denied' | 'fails';
    }

    const failure = (how: 'denied' | 'security' | 'fails'): string =>
      how === 'denied'
        ? "throw [System.UnauthorizedAccessException]::new('x')"
        : how === 'security'
          ? "throw [System.Security.SecurityException]::new('x')"
          : "throw [System.IO.IOException]::new('SECRET C:\\Users\\ana')";

    function seams(world: World): string {
      const value = world.value === undefined ? { name: 'Spotify', command: COMMAND } : world.value;
      const approvals = Object.entries(world.approvals ?? {})
        .map(
          ([name, what]) =>
            `${ps(name)} = ${what.startsWith('kind:') ? ps(what.slice(5)) : bytesPs(what)}`,
        )
        .join('; ');
      const write = world.write ?? 'writes';
      // The names of the variables of the seams are their own: PowerShell does not tell $approvals from $Approvals, and the script has its own.
      const writes = '$script:SeamStored[$Name] = $Bytes';
      const onWrite =
        write === 'writes'
          ? writes
          : write === 'ignored'
            ? ''
            : write === 'fails-after-write'
              ? `${writes}; ${failure('fails')}`
              : failure(write);
      return `
function Test-WindowsHere { return $true }
$script:SeamLog = $env:BK_LOG
$script:SeamStored = @{ ${approvals} }
$script:SeamReads = 0
function Note { param([string]$Line) [System.IO.File]::AppendAllText($script:SeamLog, $Line + [char]10) }
function Read-StartupValue {
  param([string]$Name)
  Note ('value:' + $Name)
  ${world.readValue === undefined ? '' : failure(world.readValue)}
  ${
    value === null
      ? 'return $null'
      : `return [pscustomobject]@{ Name = ${ps(value.name)}; Command = ${ps(value.command)}; Kind = '${value.kind ?? 'string'}' }`
  }
}
function Read-StartupApprovals {
  param($Source)
  $script:SeamReads++
  Note ('approvals:' + $script:SeamReads)
  ${world.readApprovals === undefined ? '' : `if ($script:SeamReads -eq 1) { ${failure(world.readApprovals)} }`}
  ${world.readBack === undefined ? '' : `if ($script:SeamReads -ge 2) { ${failure(world.readBack)} }`}
  $copy = @{}
  foreach ($key in $script:SeamStored.Keys) { $copy[$key] = $script:SeamStored[$key] }
  return $copy
}
function Write-StartupApproval {
  param([string]$Name, [byte[]]$Bytes)
  Note ('write:' + $Name + ':' + (ConvertTo-HexBytes $Bytes))
  ${onWrite}
}`;
    }

    interface Reply {
      ok: boolean;
      data?: { outcome?: string };
      code?: string;
    }

    function runOff(world: World, target: string) {
      const copy = withRows(seams(world));
      const log = join(copy, 'calls.log');
      writeFileSync(log, '');
      const ran = pwsh(['-File', join(copy, 'doctor-startup-off.ps1'), '-Target', target], {
        BK_LOG: log,
      });
      const line =
        ran.stdout
          .split(/\r?\n/)
          .filter((text) => text.startsWith('{'))
          .at(-1) ?? '{}';
      return {
        ran,
        reply: JSON.parse(line) as Reply,
        calls: readFileSync(log, 'utf8')
          .split('\n')
          .filter((one) => one !== ''),
      };
    }

    const OFF = '030000000000000000000000';
    const ON = '020000000000000000000000';
    const writes = (calls: string[]): string[] => calls.filter((one) => one.startsWith('write:'));
    const says = (outcome: string): Reply => ({ ok: true, data: { outcome } });

    it('turns off an entry that is as it was looked at: looks at it again, writes the twelve bytes that Task Manager writes for that name once, reads back, and says that it is turned off', () => {
      const { ran, reply, calls } = runOff({}, targetOf('Spotify'));
      expect(ran.status).toBe(0);
      expect(reply).toEqual(says('turned-off'));
      expect(ran.stdout.trim()).toBe('{"ok":true,"data":{"outcome":"turned-off"}}');
      expect(calls.map((one) => one.replace(/:03000000[0-9a-f]{16}$/, ':<bytes>'))).toEqual([
        'value:Spotify',
        'approvals:1',
        'write:Spotify:<bytes>',
        'approvals:2',
      ]);
      // 03, the flags (none were there), and the moment as the time of Windows (eight bytes, little-endian: 100 ns since 1601).
      const hex = /^write:Spotify:(03000000[0-9a-f]{16})$/.exec(calls[2] ?? '')?.[1] ?? '';
      const time = Buffer.from(hex.slice(8), 'hex');
      const fileTime = time.readUInt32LE(4) * 2 ** 32 + time.readUInt32LE(0);
      expect(Math.abs(fileTime / 10_000 - 11_644_473_600_000 - Date.now())).toBeLessThan(120_000);
    }, 120_000);

    it('keeps the flags of the approval as it was, and writes over it', () => {
      const prior = '020a0b0c0000000000000000';
      const { reply, calls } = runOff(
        { approvals: { Spotify: prior } },
        targetOf('Spotify', { prior }),
      );
      expect(reply).toEqual(says('turned-off'));
      expect(writes(calls)).toHaveLength(1);
      expect(writes(calls)[0]).toMatch(/^write:Spotify:030a0b0c[0-9a-f]{16}$/);
    }, 120_000);

    it('turns off an entry whose value has variables in it, as the kind says, and an entry whose name has no plain letters in it', () => {
      expect(
        runOff(
          { value: { name: 'Spotify', command: COMMAND, kind: 'expand' } },
          targetOf('Spotify', { kind: 'e' }),
        ).reply,
      ).toEqual(says('turned-off'));
      const name = { ps: '(([string][char]0x6F22) * 64)' };
      const cjk = '\u6F22'.repeat(64);
      const { reply, calls } = runOff({ value: { name, command: COMMAND } }, targetOf(cjk));
      // The longest name that the doctor makes an identity of is 64 letters, which is 384 digits of hex: the helper takes it.
      expect(hexOf(cjk)).toHaveLength(384);
      expect(reply).toEqual(says('turned-off'));
      expect(writes(calls)).toEqual([
        expect.stringMatching(new RegExp(`^write:${cjk}:03`)) as string,
      ]);
    }, 120_000);

    it('says that it is off already, and writes nothing, whatever the case of the name that Windows keeps it under', () => {
      const { reply, calls } = runOff({ approvals: { SPOTIFY: OFF } }, targetOf('Spotify'));
      expect(reply).toEqual(says('already-off'));
      expect(writes(calls)).toEqual([]);
      expect(calls).toEqual(['value:Spotify', 'approvals:1']);
      // An approval that says off by its other byte (7) is off too.
      expect(
        runOff({ approvals: { Spotify: '070000000000000000000000' } }, targetOf('Spotify')).reply,
      ).toEqual(says('already-off'));
    }, 120_000);

    it.each<[string, World, string?]>([
      ['the entry is gone', { value: null }],
      [
        'its name is another case of the name that was looked at',
        { value: { name: 'spotify', command: COMMAND } },
      ],
      [
        'its value is of another kind',
        { value: { name: 'Spotify', command: COMMAND, kind: 'expand' } },
      ],
      [
        'its command is another',
        { value: { name: 'Spotify', command: '"C:\\apps\\other.exe" --autostart' } },
      ],
      [
        'its command has a lone surrogate, which no UTF-8 has',
        { value: { name: 'Spotify', command: { ps: "('a' + [string][char]0xD800)" } } },
      ],
      [
        'it was approved as it was not: it has an approval now, and had none',
        { approvals: { Spotify: ON } },
      ],
      [
        'its approval is gone, and it had one',
        {},
        targetOf('Spotify', { prior: '020000000000000000000000' }),
      ],
      ['its approval is another state', { approvals: { Spotify: '040000000000000000000000' } }],
      ['its approval is not bytes', { approvals: { Spotify: 'kind:DWord' } }],
      ['its approval is not twelve bytes long', { approvals: { Spotify: '02000000' } }],
    ])(
      'says that it is not what was looked at when %s, and writes nothing',
      (_what, world, own) => {
        const { reply, calls } = runOff(world, own ?? targetOf('Spotify'));
        expect(reply).toEqual(says('changed'));
        expect(writes(calls)).toEqual([]);
      },
      120_000,
    );

    // The P0 of the second review: a lax encoder writes a lone surrogate as the replacement character, and two commands would be one.
    it('does not take a command with a lone surrogate for the command that has the replacement character in its place: it is another command', () => {
      const looked = 'a\uFFFD';
      const { reply, calls } = runOff(
        { value: { name: 'Spotify', command: { ps: "('a' + [string][char]0xD800)" } } },
        targetOf('Spotify', { command: looked }),
      );
      expect(reply).toEqual(says('changed'));
      expect(writes(calls)).toEqual([]);
      // And the command that has the replacement character itself is the one that was looked at.
      expect(
        runOff(
          { value: { name: 'Spotify', command: { ps: "('a' + [string][char]0xFFFD)" } } },
          targetOf('Spotify', { command: looked }),
        ).reply,
      ).toEqual(says('turned-off'));
    }, 120_000);

    it.each([
      ['Windows does not allow it, by access', 'denied'],
      ['Windows does not allow it, by security', 'security'],
    ] as const)(
      'says that nothing was written when %s, and does not read back',
      (_what, how) => {
        const { reply, calls } = runOff({ write: how }, targetOf('Spotify'));
        expect(reply).toEqual(says('denied'));
        expect(calls.filter((one) => one.startsWith('approvals:'))).toEqual(['approvals:1']);
      },
      120_000,
    );

    it('reads back after a write that failed in any other way, and says what it reads: it is not known whether the write was made', () => {
      // It failed before anything was written: the entry reads as on.
      expect(runOff({ write: 'fails' }, targetOf('Spotify')).reply).toEqual(says('not-confirmed'));
      // It failed after the value was written: the entry reads as off.
      expect(runOff({ write: 'fails-after-write' }, targetOf('Spotify')).reply).toEqual(
        says('turned-off'),
      );
    }, 120_000);

    it('says that it did not work when the write was made and the entry does not read as off', () => {
      const { reply, calls } = runOff({ write: 'ignored' }, targetOf('Spotify'));
      expect(reply).toEqual(says('not-confirmed'));
      expect(writes(calls)).toHaveLength(1);
    }, 120_000);

    // The P1 of the second review: Windows refusing to be read after the write was made is no "nothing was changed".
    it.each(['denied', 'fails'] as const)(
      'says that it does not know when the write was made and reading it back %s',
      (how) => {
        const { reply, calls } = runOff({ readBack: how }, targetOf('Spotify'));
        expect(reply).toEqual(says('unknown'));
        expect(writes(calls)).toHaveLength(1);
      },
      120_000,
    );

    it('says that Windows did not allow it when it could not read the entry, or what Windows keeps of it, before anything was written; any other failure is a failure that nothing says more of', () => {
      for (const world of [{ readValue: 'denied' }, { readApprovals: 'denied' }] as World[]) {
        const { reply, calls } = runOff(world, targetOf('Spotify'));
        expect(reply).toEqual(says('denied'));
        expect(writes(calls)).toEqual([]);
      }
      for (const world of [{ readValue: 'fails' }, { readApprovals: 'fails' }] as World[]) {
        const { ran, reply, calls } = runOff(world, targetOf('Spotify'));
        expect(reply).toEqual({ ok: false, code: 'failed', message: expect.any(String) as string });
        expect(writes(calls)).toEqual([]);
        expect(ran.stdout).not.toMatch(/SECRET|Users|ana/);
      }
    }, 120_000);

    it.each<[string, string]>([
      ['another source', targetOf('Spotify').replace('run-user:', 'run-machine:')],
      ['a source that names a key', `HKLM\\Software:${hexOf('Spotify')}:s:${'a'.repeat(64)}:none`],
      ['no source', targetOf('Spotify').replace('run-user:', '')],
      [
        'a name in upper case',
        targetOf('Spotify').replace(hexOf('Spotify'), hexOf('Spotify').toUpperCase()),
      ],
      [
        'a name of an odd number of digits',
        targetOf('Spotify').replace(hexOf('Spotify'), '53706f7469667'),
      ],
      ['no name', targetOf('Spotify').replace(hexOf('Spotify'), '')],
      ['a name that is not UTF-8', targetOf('Spotify').replace(hexOf('Spotify'), 'ff')],
      [
        'a name of more than 256 bytes',
        targetOf('Spotify').replace(hexOf('Spotify'), 'ab'.repeat(257)),
      ],
      ['a name of more than the doctor tells (65 letters)', targetOf('a'.repeat(65))],
      ['a kind that is not s or e', targetOf('Spotify', { kind: 'x' })],
      [
        'a fingerprint that is short',
        targetOf('Spotify').replace(sha(COMMAND), sha(COMMAND).slice(1)),
      ],
      [
        'a fingerprint in upper case',
        targetOf('Spotify').replace(sha(COMMAND), sha(COMMAND).toUpperCase()),
      ],
      ['an approval that is a word', targetOf('Spotify', { prior: 'on' })],
      ['an approval of the wrong length', targetOf('Spotify', { prior: '02'.repeat(11) })],
      ['an approval in upper case', targetOf('Spotify', { prior: 'AB'.repeat(12) })],
      ['a part more', `${targetOf('Spotify')}:more`],
      ['a command after it', `${targetOf('Spotify')}; calc`],
      ['a line break at the end', `${targetOf('Spotify')}\n`],
      ['a line more', `${targetOf('Spotify')}\nrun-user:${hexOf('x')}:s:${'a'.repeat(64)}:none`],
      ['nothing but blanks', '   '],
    ])(
      'refuses %s as an identity that a reading made, and reads and writes nothing',
      (_what, target) => {
        const { ran, reply, calls } = runOff({}, target);
        expect(reply).toMatchObject({ ok: false, code: 'invalid-argument' });
        expect(calls).toEqual([]);
        expect(ran.stdout).not.toMatch(/SECRET|Spotify/);
      },
      120_000,
    );

    it('says that it is a part of Windows, where this is not Windows, and reads and writes nothing', () => {
      const copy = withRows('');
      const ran = pwsh([
        '-File',
        join(copy, 'doctor-startup-off.ps1'),
        '-Target',
        targetOf('Spotify'),
      ]);
      expect(JSON.parse(ran.stdout.trim()) as Reply).toMatchObject({
        ok: false,
        code: 'unsupported',
      });
    }, 120_000);

    it('prints one word of a closed list for every end, and nothing of the entry: not its name, its command, a path or the text of an error', () => {
      const worlds: World[] = [
        {},
        { approvals: { Spotify: OFF } },
        { value: null },
        { write: 'denied' },
        { write: 'fails' },
        { write: 'ignored' },
        { readBack: 'denied' },
        { approvals: { Spotify: 'kind:DWord' } },
      ];
      for (const world of worlds) {
        const { ran } = runOff(world, targetOf('Spotify'));
        expect(ran.stdout.trim()).toMatch(
          /^\{"ok":true,"data":\{"outcome":"(?:turned-off|already-off|changed|denied|not-confirmed|unknown)"\}\}$/,
        );
        expect(ran.stdout).not.toMatch(/SECRET|Spotify|apps|Users|ana/);
        expect(ran.stderr).toBe('');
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
          case '/trickle': {
            // Answers at once and then sends the page a byte at a time, each well within the time that one read is given.
            response.writeHead(200);
            let sent = 0;
            const next = (): void => {
              if (response.destroyed || sent >= PAGE.length) return void response.end();
              response.write(PAGE.charAt(sent));
              sent += 1;
              setTimeout(next, 250).unref();
            };
            next();
            break;
          }
          case '/sign-in':
            response.writeHead(511).end('sign in first');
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

    // c-cor 170352 F1, F3.
    it('gives the whole page one time, headers and body, and takes "network authentication required" for a sign-in page', async () => {
      const at = (path: string): string => `http://127.0.0.1:${port.toString()}${path}`;
      const started = Date.now();
      const answers = await fetchEach([at('/trickle'), at('/sign-in')], 1000);

      expect(answers[at('/trickle')]).toEqual({ result: 'timeout', ms: null });
      expect(answers[at('/sign-in')]).toMatchObject({ result: 'portal' });
      // The page would take more than five seconds to come: the helper did not wait for it.
      expect(Date.now() - started).toBeLessThan(60_000);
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

  describe('doctor-background.ps1', () => {
    const run = (copy: string): Ran => pwsh(['-File', join(copy, 'doctor-background.ps1')]);
    const AT = 'C:\\Users\\ana\\AppData\\Local';
    /** A Windows whose processes, folders and signatures a case says. */
    const windows = (processes: string, more = ''): string =>
      withRows(`
function Test-WindowsHere { return $true }
function Get-WindowsDriveLetter { return 'C' }
function Get-UnusualRoots { return @{ temp = @('${AT}\\Temp'); downloads = @('C:\\Users\\ana\\Downloads') } }
function Get-PathAttributes { param([string]$Path) if ($Path -like '*linked*') { return [System.IO.FileAttributes]::ReparsePoint }; return [System.IO.FileAttributes]::Normal }
function Get-SignatureState { param([string]$Path) [Console]::Error.WriteLine('asked ' + $Path); if ($Path -like '*unsigned*') { return 'absent' }; return 'present' }
function Read-WindowlessProcesses { param([int]$SkipPid) return , @(${processes}) }
${more}`);
    const running = (name: string, path: string | null): string =>
      `@{ Name = '${name}'; Path = ${path === null ? '$null' : `'${path}'`} }`;

    it('tells the programs that run from Temp or Downloads by name, place and signature, the worst of each, and counts those whose file is not named; no path is written', () => {
      const copy = windows(
        [
          running('setup', `${AT}\\Temp\\a\\setup.exe`),
          running('Setup', `${AT}\\Temp\\unsigned\\setup.exe`),
          running('tool', 'c:\\users\\ANA\\downloads\\tool.exe'),
          running('near', `${AT}\\Temporary\\near.exe`),
          running('other', 'C:\\Program Files\\Other\\other.exe'),
          running('hidden', null),
          running('far', 'D:\\Temp\\far.exe'),
        ].join(','),
      );
      const ran = run(copy);
      const data = dataOf(ran);
      expect(data).toMatchObject({
        programs: [
          { name: 'setup', where: 'temp', signature: 'absent' },
          { name: 'tool', where: 'downloads', signature: 'present' },
        ],
        unread: 1,
        cut: false,
        gaps: [],
      });
      expect(ran.stdout).not.toMatch(/Users|AppData|\\\\/);
      expect(parseBackground(data, Date.now())).toMatchObject({ status: 'ok' });
    }, 120_000);

    it('does not look at the signature of a file that is reached through a link or is on another drive', () => {
      const copy = windows(
        [
          running('linked', `${AT}\\Temp\\linked\\linked.exe`),
          running('share', `${AT}\\Temp\\x\\..\\share.exe`),
        ].join(','),
      );
      const ran = run(copy);
      expect(dataOf(ran)).toMatchObject({
        programs: [
          { name: 'linked', where: 'temp', signature: 'unknown' },
          { name: 'share', where: 'temp', signature: 'unknown' },
        ],
      });
      expect(ran.stderr).not.toContain('asked');
    }, 120_000);

    it('says by one word that it could not look, and says that a PC that is not Windows offers it not', () => {
      const failing = windows(
        '',
        "function Read-WindowlessProcesses { param([int]$SkipPid) throw [System.UnauthorizedAccessException]::new('C:\\Users\\ana\\secret') }",
      );
      const ran = run(failing);
      expect(dataOf(ran)).toMatchObject({
        programs: [],
        gaps: [{ part: 'background', code: 'denied' }],
      });
      expect(ran.stdout).not.toContain('secret');
      expect(dataOf(run(folder))).toMatchObject({
        programs: [],
        gaps: [{ part: 'background', code: 'unsupported' }],
      });
    }, 120_000);

    it('names a folder of Temp or Downloads as a whole folder, and never one that holds the own folder of the user', () => {
      const ran = command(
        [
          `$env:USERPROFILE = 'C:\\Users\\ana'`,
          `$env:TEMP = 'C:\\Users\\ana'`,
          `$env:TMP = 'D:\\'`,
          `$env:LOCALAPPDATA = 'C:\\Users\\ana\\AppData\\Local'`,
          `$env:SystemRoot = 'C:\\Windows'`,
          '$roots = Get-UnusualRoots',
          "[Console]::Out.Write(($roots.temp -join ';') + '|' + ($roots.downloads -join ';'))",
        ].join('; '),
      );
      expect(ran.stdout.trim()).toBe(
        'C:\\Users\\ana\\AppData\\Local\\Temp;C:\\Windows\\Temp|C:\\Users\\ana\\Downloads',
      );
    }, 120_000);

    // c-cor 105851 F3: the value of the registry is kept unexpanded.
    it('expands a moved Downloads folder, and leaves out one that names a variable that is not set', () => {
      const downloads = (value: string): string => {
        const ran = command(
          [
            `$env:USERPROFILE = 'C:\\Users\\ana'`,
            `function Get-ItemProperty { param($LiteralPath, $Name, $ErrorAction) return [pscustomobject]@{ $Name = '${value}' } }`,
            '$roots = Get-UnusualRoots',
            "[Console]::Out.Write(($roots.downloads -join ';'))",
          ].join('; '),
        );
        return ran.stdout.trim();
      };
      expect(downloads('%USERPROFILE%\\OneDrive\\Downloads')).toBe(
        'C:\\Users\\ana\\OneDrive\\Downloads;C:\\Users\\ana\\Downloads',
      );
      expect(downloads('%NoSuchVariable%\\Downloads')).toBe('C:\\Users\\ana\\Downloads');
    }, 120_000);

    // c-adv 120211 F4: a file that could not be read was told as one with no signature.
    it('says unknown, and not absent, of a file that it could not read', () => {
      const ran = command(
        `[Console]::Out.Write((Get-SignatureState '${join(folder, 'gone.exe')}'))`,
      );
      expect(ran.stdout.trim()).toBe('unknown');
    }, 120_000);

    // c-cor 105851 F4: past the cap, one with no signature is not left out for one with a signature.
    it('keeps the programs with no signature when there are more than the list holds', () => {
      const many = Array.from({ length: 41 }, (_unused, index) =>
        running(`signed${index.toString()}`, `${AT}\\Temp\\a\\signed${index.toString()}.exe`),
      );
      const copy = windows([...many, running('late', `${AT}\\Temp\\unsigned\\late.exe`)].join(','));
      const data = dataOf(run(copy)) as { programs: Array<{ name: string }>; cut: boolean };

      expect(data.cut).toBe(true);
      expect(data.programs).toHaveLength(40);
      expect(data.programs.map((one) => one.name)).toContain('late');
    }, 120_000);
  });
});

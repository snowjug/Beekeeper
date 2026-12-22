/**
 * The PC doctor's helper scripts and readers, run on the real PC with Windows PowerShell 5.1 (the shell that the app uses): what is read of the processors, the memory,
 * the disks and the programs is real, and the helper that closes a program is tried on windows of our own (the throw-away form), never on a program of the user's.
 * Switched on by `npm run verify:windows`. What a person must still do is in docs/WINDOWS-VERIFICATION.md.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { cpus, hostname, networkInterfaces, tmpdir, totalmem } from 'node:os';
import { join, parse } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { silentLogger } from '@shared/logger';
import { ERRORS } from '@shared/hive/doctor/errors';
import { emptyHistory, localDay, withHelped, withSeen } from '@shared/hive/doctor/history';
import { INTERNET_CHECK_HOST } from '@shared/hive/doctor/readings';
import { SERVICES } from '@shared/hive/doctor/services';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { judge } from '@shared/hive/doctor/verify';
import { withLook } from '@shared/hive/doctor/trends';
import { createCollectors } from '@main/doctor/collectors';
import { createFixPorts } from '@main/doctor/fixes';
import { createHistoryStore } from '@main/doctor/historyStore';
import { createLiveSampler } from '@main/doctor/live';
import { createSampler } from '@main/doctor/monitor';
import { createProgramPolicy } from '@main/doctor/policy';
import { parseDocuments } from '@main/doctor/replies';
import { createReportStore } from '@main/doctor/reportStore';
import { createTrendStore } from '@main/doctor/trendStore';
import { taskScope } from '@main/hive/doctor/proposals';
import { createDoctorService } from '@main/hive/doctor/service';
import { createLazyDrivePort } from '@main/system/drives';
import { defaultExecFile } from '@main/system/exec';
import { createPowerShellRunner } from '@main/system/powershell';
import { HELPER_EXPECTATIONS, runHelperCases } from '../unit/support/doctorScriptDriver';
import { holdFile, type FileHolder } from './support/fileHolder';
import { lazy } from './support/lazy';
import {
  WINDOWS_POWERSHELL,
  WINDOWS_POWERSHELL_FLAGS,
  windowsPrivateEnv,
} from './support/powershell';
import { startThrowawayWindow, type ThrowawayWindow } from './support/throwawayWindow';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';
const GIB = 1024 ** 3;
const signal = new AbortController().signal;

/** The key of a sealed folder is kept as it is here: what Windows would seal it with needs Electron. */
const unsealedSecret = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(text, 'utf8'),
  decryptString: (sealed: Buffer) => sealed.toString('utf8'),
};

describe.skipIf(!enabled)('the doctor, reading and closing on the real PC', () => {
  const runner = createPowerShellRunner({
    exec: defaultExecFile,
    powershellPath: WINDOWS_POWERSHELL,
    scriptsDir: join(process.cwd(), 'resources', 'scripts'),
    platform: 'win32',
    logger: silentLogger,
  });
  const collectors = createCollectors({ runner, now: Date.now, selfPid: process.pid });
  const policy = createProgramPolicy({ selfPids: () => [process.pid], selfName: 'Beekeeper' });
  const fixes = createFixPorts({ runner, policy, logger: silentLogger });
  const forms = lazy(() => startThrowawayWindow());
  const spare = lazy(() => startThrowawayWindow());
  const opened: ThrowawayWindow[] = [];

  beforeAll(() => undefined);
  afterAll(async () => {
    for (const form of [await forms.made(), await spare.made()]) await form?.stop();
    for (const form of opened) await form.stop();
  });

  /** When the process of a form began, as the helper that reads the programs says it (the number that the helper that closes is held to). */
  async function startedAt(pid: number): Promise<number> {
    const data = (await runner.run(
      'doctor-programs',
      { SampleMs: 200, SkipPid: process.pid },
      { signal, timeoutMs: 60_000 },
    )) as { processes: Array<{ pid: number; start: number | null }> };
    const row = data.processes.find((one) => one.pid === pid);
    if (row?.start == null)
      throw new Error(`The helper does not give when process ${String(pid)} began.`);
    return row.start;
  }

  it('[WIN-HELPERS] reads how the PC is doing: the processors, the memory, the drives and how long it has been on, from the real counters', async () => {
    const reading = await collectors.health(signal);
    if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
    const { cpu, memory, disks, uptimeSeconds, gaps } = reading.data;
    expect(gaps, 'a part of the PC could not be read').toEqual([]);
    expect(cpu?.percent).toBeGreaterThanOrEqual(0);
    expect(cpu?.percent).toBeLessThanOrEqual(100);
    expect(cpu?.cores).toBeGreaterThanOrEqual(1);
    expect(cpu?.cores).toBeLessThanOrEqual(cpus().length);
    expect(cpu?.windowMs).toBeGreaterThan(500);
    // What Windows keeps for itself is not visible: the total is a little less than the memory that is fitted.
    expect(memory?.totalBytes).toBeGreaterThan(totalmem() * 0.7);
    expect(memory?.totalBytes).toBeLessThanOrEqual(totalmem());
    expect(memory?.availableBytes).toBeLessThan(memory?.totalBytes ?? 0);
    expect(memory?.usedPercent).toBeGreaterThan(0);
    expect(memory?.usedPercent).toBeLessThan(100);
    const system = (process.env['SystemDrive'] ?? 'C:').toUpperCase();
    expect(disks.map((disk) => disk.drive)).toContain(system);
    expect(disks.find((disk) => disk.drive === system)?.totalBytes).toBeGreaterThan(GIB);
    expect(uptimeSeconds).toBeGreaterThan(0);
  }, 120_000);

  it('[WIN-HELPERS] reads the programs that use the PC: grouped by name, with when each process began, without the program that asked', async () => {
    const reading = await collectors.programs(signal);
    if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
    const { programs, cores, totalMemoryBytes, gaps } = reading.data;
    expect(gaps, 'the programs could not be read').toEqual([]);
    expect(programs.length).toBeGreaterThan(3);
    expect(cores).toBeGreaterThanOrEqual(1);
    expect(totalMemoryBytes).toBeGreaterThan(GIB);
    expect(programs.some((use) => use.members.some((member) => member.pid === process.pid))).toBe(
      false,
    );
    const held = programs.reduce((sum, use) => sum + (use.workingSetBytes ?? 0), 0);
    expect(held).toBeGreaterThan(100 * 1024 ** 2);
    expect(held).toBeLessThan(totalMemoryBytes);
    // A person is at the desktop: the shell is there, with its windows, and a process of the user has its start time read.
    expect(programs.some((use) => use.hasWindow)).toBe(true);
    expect(programs.flatMap((use) => use.members).some((member) => member.startedAt !== null)).toBe(
      true,
    );
    for (const use of programs) {
      expect(use.count).toBeGreaterThanOrEqual(use.members.length);
      expect(use.cpuPercent ?? 0).toBeLessThanOrEqual(100);
    }
  }, 120_000);

  it('[DO-03] reads how the PC is connected under Windows PowerShell 5.1: its real adapters, what Windows says that it reaches and whether a proxy is set, and nothing that names the PC', async () => {
    const reading = await collectors.network(signal, { probes: false });
    if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
    const { adapters, connectivity, proxy, gaps } = reading.data;
    expect(gaps, 'a part of the network could not be read').toEqual([]);
    expect(connectivity, 'Windows has a verdict of its own').not.toBeNull();
    expect(proxy).not.toBeNull();
    // Node sees the same adapters under their names: when it sees an address that a network gave, one real adapter is up and has one.
    const seen = Object.values(networkInterfaces())
      .flatMap((entries) => entries ?? [])
      .filter(
        (entry) =>
          !entry.internal && entry.family === 'IPv4' && !entry.address.startsWith('169.254.'),
      );
    if (seen.length > 0) {
      expect(adapters.some((adapter) => adapter.up && adapter.address === 'assigned')).toBe(true);
    }
    // What the helper said holds no name of an adapter or of a network, no address and no name of the PC.
    const text = JSON.stringify(
      await runner.run('doctor-network', { Probe: 0 }, { signal, timeoutMs: 60_000 }),
    );
    expect(text).not.toContain(hostname());
    for (const [name, entries] of Object.entries(networkInterfaces())) {
      // A name that is one of the words that the helper writes itself ("wifi") would be found in what it says whatever it did.
      if (!/^[a-z]+$/.test(name)) expect(text, name).not.toContain(name);
      for (const entry of entries ?? []) {
        expect(text).not.toContain(entry.address);
        expect(text).not.toContain(entry.mac);
      }
    }
    expect(text).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  }, 120_000);

  it('[DO-04] asks the router and the one Microsoft address that Windows asks itself, under Windows PowerShell 5.1, and says in words and numbers how each answered, and nothing of the address', async () => {
    // This PC is online (a person is at it, and this is run on purpose): the name is found, and the page is the very one that was expected.
    const reading = await collectors.network(signal, { probes: true });
    if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
    const { probes, gaps } = reading.data;
    expect(gaps, 'the helper could not make the internet checks').toEqual([]);
    expect(probes?.lookup?.result, 'the name of the test address was not found').toBe('ok');
    expect(probes?.lookup?.ms).toBeGreaterThanOrEqual(0);
    expect(probes?.fetch?.result, 'the page was not the one that was expected').toBe('ok');
    expect(probes?.fetch?.ms).toBeGreaterThanOrEqual(0);
    // A router that is asked four times (one that does not answer a ping says so, and is no fault). It is the router of the way that Windows uses (GetBestInterface): a PC with a real
    // adapter that is up, has an address from a network and a way out has one, unless the way to the address that is asked is a link that is not counted, such as a VPN (c-win 143230 F2,
    // c-win 192732 F2: a split tunnel routes each destination apart).
    const realWayOut = shell(
      `$to = [System.Net.Dns]::GetHostAddresses('${INTERNET_CHECK_HOST}') | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | Select-Object -First 1; $route = Find-NetRoute -RemoteIPAddress $to.IPAddressToString | Select-Object -First 1; (Get-NetAdapter -InterfaceIndex $route.InterfaceIndex -ErrorAction SilentlyContinue).HardwareInterface; exit 0`,
    );
    const wayOut =
      realWayOut === 'True' &&
      reading.data.adapters.some((one) => one.up && one.gateway && one.address === 'assigned');
    if (wayOut) expect(probes?.router?.sent, 'no router was found for the way out').toBe(4);
    if (probes?.router !== null && probes?.router !== undefined) {
      expect(probes.router.sent).toBe(4);
      expect(probes.router.lost).toBeLessThanOrEqual(4);
    }
    // Not asked for, the helper makes none of them.
    const plain = await collectors.network(signal, { probes: false });
    expect(plain.status === 'ok' ? plain.data.probes : 'gap').toBeNull();
    // What the helper said holds no address, no host name and no page.
    const raw = JSON.stringify(
      await runner.run('doctor-network', { Probe: 1 }, { signal, timeoutMs: 90_000 }),
    );
    expect(raw).not.toMatch(/msftconnecttest|Connect Test|\d+\.\d+\.\d+\.\d+/i);
  }, 180_000);

  it('[DO-05] reads the System log under Windows PowerShell 5.1: counts of the events that the table names, no provider unread, and not a word of a record', async () => {
    const reading = await collectors.events(signal);
    if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
    const { groups, unread, gaps, windowDays } = reading.data;
    expect(gaps, 'a part of the system log could not be read').toEqual([]);
    expect(unread, 'a provider could not be read').toEqual([]);
    expect(windowDays).toBe(7);
    // Every group is of a pair that the table names, and is a count: not a message, a path or a name.
    for (const group of groups) {
      expect(group.count).toBeGreaterThanOrEqual(1);
      expect(group.days).toBeGreaterThanOrEqual(1);
      expect(group.days).toBeLessThanOrEqual(group.count);
      expect(group.lastAt).toBeLessThanOrEqual(Date.now() + 60_000);
    }
    // The raw reply: nothing but the fields of a group, and no text that Windows wrote in a record. A day of the log holds no more than a week of it.
    const week = await runner.run(
      'doctor-events',
      { Days: 7, MaxPerId: 1000 },
      { signal, timeoutMs: 90_000 },
    );
    const day = await runner.run(
      'doctor-events',
      { Days: 1, MaxPerId: 1000 },
      { signal, timeoutMs: 90_000 },
    );
    const total = (reply: unknown): number =>
      (reply as { groups: Array<{ count: number }> }).groups.reduce(
        (sum, group) => sum + group.count,
        0,
      );
    expect(total(day)).toBeLessThanOrEqual(total(week));
    expect(JSON.stringify(week)).not.toMatch(
      /\\Device|Harddisk|C:\\|The previous system shutdown|has rebooted from a bugcheck/i,
    );
  }, 180_000);

  it('[DO-05] reads the Application log under Windows PowerShell 5.1: the programs that crashed or froze by name and code, both queries answered, and not a path or a word of a record', async () => {
    const reading = await collectors.crashes(signal);
    if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
    const { groups, unread, gaps, windowDays } = reading.data;
    expect(gaps, 'a part of the application log could not be read').toEqual([]);
    expect(unread).toBe(false);
    expect(windowDays).toBe(7);
    for (const group of groups) {
      expect(group.count).toBeGreaterThanOrEqual(1);
      expect(group.days.length).toBeLessThanOrEqual(group.count);
      if (group.program !== null) expect(group.program).not.toMatch(/[\\/:]/);
      if (group.code !== null) expect(group.code).toMatch(/^0x[0-9a-f]{8}$/);
    }
    const raw = JSON.stringify(
      await runner.run(
        'doctor-crashes',
        { Days: 7, MaxPerId: 1000 },
        { signal, timeoutMs: 90_000 },
      ),
    );
    expect(raw).not.toMatch(/C:\\\\|\.dll|Faulting|Report Id/i);
  }, 180_000);

  it('[DO-09] reads the services of the table under Windows PowerShell 5.1: each is told or is absent, the start types are what Get-Service says, the services that should always run do, and not a name that Windows gave, a path or an account is in the reply', async () => {
    const reading = await collectors.services(signal);
    if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
    const { services, absent, unread, gaps, windowDays } = reading.data;
    expect(gaps, 'a part of the services or of the log could not be read').toEqual([]);
    expect(unread, 'a part could not be read').toEqual([]);
    expect(windowDays).toBe(7);
    // Every service of the table is told or is absent, and none is both.
    const told = new Set(services.map((one) => one.name));
    expect(absent.filter((name) => told.has(name))).toEqual([]);
    expect([...told, ...absent].sort()).toEqual(SERVICES.map((one) => one.name).sort());
    // Get-Service asks the same Service Control Manager, and the start type is not a thing that changes between two looks: what the helper says must be what it says (Automatic is `auto` or `delayed`:
    // Windows PowerShell 5.1 does not tell them apart). The services that should always run, run on a PC that is up.
    const asked = spawnSync(
      WINDOWS_POWERSHELL,
      [
        ...WINDOWS_POWERSHELL_FLAGS,
        '-Command',
        `Get-Service -Name ${SERVICES.map((one) => `'${one.name}'`).join(',')} -ErrorAction SilentlyContinue | ForEach-Object { $_.Name + ' ' + $_.Status + ' ' + $_.StartType }`,
      ],
      { encoding: 'utf8', timeout: 60_000 },
    );
    const said = new Map(
      asked.stdout
        .split(/\r?\n/)
        .map((line) => line.trim().split(' '))
        .filter((parts) => parts.length === 3)
        .map(([name, status, type]) => [(name ?? '').toLowerCase(), { status, type }] as const),
    );
    for (const one of services) {
      const known = SERVICES.find((candidate) => candidate.name === one.name);
      const theirs = said.get(one.name.toLowerCase());
      expect(theirs, `Get-Service has no ${one.name}`).toBeDefined();
      const type = theirs?.type ?? '';
      const expected =
        type === 'Automatic'
          ? ['auto', 'delayed']
          : type === 'Manual'
            ? ['manual']
            : type === 'Disabled'
              ? ['disabled']
              : [];
      expect(expected, `${one.name}: ${type}`).toContain(one.start);
      if (known?.always === true)
        expect(one.state, `${one.name} should be running`).toBe('running');
    }
    // The raw reply: the fields of the reply and of a row and no more, and no text that Windows wrote (a path, an account, the name of a service that is not in the table).
    const raw = await runner.run(
      'doctor-services',
      { Days: 7, MaxPerId: 1000 },
      { signal, timeoutMs: 90_000 },
    );
    expect(Object.keys(raw as object).sort()).toEqual([
      'absent',
      'failures',
      'gaps',
      'ids',
      'services',
      'takenAt',
      'unread',
      'windowDays',
    ]);
    for (const row of (raw as { services: Array<Record<string, unknown>> }).services) {
      expect(Object.keys(row).sort()).toEqual(['name', 'needs', 'needsOthers', 'start', 'state']);
    }
    expect(JSON.stringify(raw)).not.toMatch(
      /\.exe|[A-Za-z]:\\|LocalSystem|NT AUTHORITY|NetworkService|LocalService/i,
    );
  }, 180_000);

  it('[DO-08] reads what starts with Windows under Windows PowerShell 5.1: the Run keys and the Startup folders of this PC, each entry by its name with the program that it starts and whether it is on, and not a command, a path or an argument', async () => {
    const reading = await collectors.startup(signal);
    if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
    const { items, unread, cut, gaps } = reading.data;
    // A Startup folder that Windows has redirected to another computer, that is on a drive of another letter or that is reached through a link is not looked at, and is told as "declined" (DO-08 step 20 of the
    // checklist): on a PC like that it is the right answer, and it is for a person to confirm. Nothing else may be unread.
    expect(
      gaps.filter((gap) => gap.code !== 'declined'),
      'a place could not be read',
    ).toEqual([]);
    expect(
      unread.filter((source) => !source.startsWith('folder-')),
      'a place could not be read',
    ).toEqual([]);
    if (unread.length > 0) expect(gaps.map((gap) => gap.code)).toContain('declined');
    expect(cut, 'a place has more entries than the doctor reads').toEqual([]);
    for (const item of items) {
      // The entry of a Startup folder is a file: nothing is made of what a shortcut points at. (A state that is not known is the doctor's safe answer for an approval that it does not understand, and is for a person to compare with Task Manager.)
      if (item.source.startsWith('folder-')) expect(item.program, item.source).toBeNull();
    }
    // The raw reply: the fields of an entry and no more, and a program that is a file name and never a path.
    const raw = (await runner.run(
      'doctor-startup',
      { MaxPerSource: 40 },
      { signal, timeoutMs: 90_000 },
    )) as { items: Array<Record<string, string | null>> } & Record<string, unknown>;
    expect(Object.keys(raw).sort()).toEqual(['cut', 'gaps', 'items', 'takenAt', 'unread']);
    for (const item of raw.items) {
      expect(Object.keys(item).sort()).toEqual(['name', 'pin', 'program', 'source', 'state']);
      expect(item['program'] ?? '').not.toMatch(/[\\/]/);
      expect((item['name'] ?? '').length).toBeLessThanOrEqual(64);
      // The identity of an entry that may be turned off is a name in hex, the kind, a hash of the command and how it was approved: no command, no path.
      if (item['pin'] != null) {
        expect(JSON.stringify(item['pin'])).toMatch(
          /^\{"n":"(?:[0-9a-f]{2})+","k":"[se]","h":"[0-9a-f]{64}","p":"(?:none|[0-9a-f]{24})"\}$/,
        );
      }
    }
  }, 180_000);

  /** Runs a command of the test itself in Windows PowerShell and gives what it printed. */
  function shell(script: string): string {
    const done = spawnSync(
      WINDOWS_POWERSHELL,
      [
        ...WINDOWS_POWERSHELL_FLAGS,
        '-Command',
        // UTF-8 out, whatever code page the console has: a profile may have any letter (c-win 192732 F1).
        `[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; ${script}`,
      ],
      { encoding: 'utf8', timeout: 60_000 },
    );
    if (done.status !== 0) {
      throw new Error(`PowerShell ended with ${String(done.status)}: ${done.stderr}${done.stdout}`);
    }
    return done.stdout.trim();
  }

  it('[DO-08] gets the paths of the PC from PowerShell whole, also with letters that a console code page lacks', () => {
    expect(shell("Write-Output ('Zo' + [char]0x00EB + [char]0x0142)")).toBe('Zo\u00eb\u0142');
  });

  // DO-08: a file of our own in the Startup folder of this account, made for the test and removed after. It holds nothing, so nothing would start if it were left behind.
  it('[DO-08] lists a shortcut in the Startup folder of this account by its name, with no program, as on', async () => {
    // The folder as Windows says where it is, which may be moved away from AppData (c-win 163026 F1). One that is not a plain folder on the drive of Windows is not looked at, so
    // nothing is put there and the reading says that it was not.
    const folder = shell("[Environment]::GetFolderPath('Startup', 'DoNotVerify'); exit 0");
    const system = (process.env['SystemDrive'] ?? 'C:').toUpperCase();
    let walked = system;
    const plain =
      folder.toUpperCase().startsWith(`${system}\\`) &&
      folder
        .slice(3)
        .split('\\')
        .every((part) => {
          walked = `${walked}\\${part}`;
          return !existsSync(walked) || !lstatSync(walked).isSymbolicLink();
        });
    if (!plain) {
      const reading = await collectors.startup(signal);
      if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
      expect(reading.data.unread).toContain('folder-user');
      return;
    }
    const name = `BkTest${randomUUID().slice(0, 8)}.lnk`;
    const made = !existsSync(folder);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, name), '');
    try {
      const reading = await collectors.startup(signal);
      if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
      expect(reading.data.items).toContainEqual({
        source: 'folder-user',
        name,
        program: null,
        state: 'on',
        identity: null,
      });
    } finally {
      rmSync(join(folder, name), { force: true });
      // A Startup folder that was made for the check is taken away again, when nothing else is in it.
      if (made && readdirSync(folder).length === 0) rmdirSync(folder);
    }
  }, 180_000);

  // DO-08: the startup switches of the apps from the Microsoft Store are keys of this account; a package of our own is made for the test and removed after.
  it('[DO-08] reads the startup switch of an app from the Microsoft Store: a package of its own with a task that is on is listed as on, by the name of the package', async () => {
    const tag = `Probe${randomUUID().slice(0, 8)}`;
    const key = `HKCU:\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\SystemAppData\\BkTest.${tag}_0000000000000`;
    try {
      shell(
        `New-Item -Path '${key}\\Task' -Force | Out-Null; New-ItemProperty -Path '${key}\\Task' -Name State -PropertyType DWord -Value 2 | Out-Null`,
      );
      const reading = await collectors.startup(signal);
      if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
      expect(reading.data.items).toContainEqual({
        source: 'packaged',
        name: tag,
        program: null,
        state: 'on',
        identity: null,
      });
    } finally {
      shell(`Remove-Item -Path '${key}' -Recurse -Force -ErrorAction SilentlyContinue; exit 0`);
    }
    expect(shell(`Test-Path -Path '${key}'`)).toBe('False');
  }, 180_000);

  // c-docs F1 (P0): the check lists a Startup folder only when it is a plain folder on the drive of Windows, so that a folder that Windows has redirected to another computer cannot make this PC contact it. The folders of this
  // account are only read for their names (nothing is changed), and the cases below are made of throw-away folders of our own and of names that are not there; nothing is asked of a real share.
  it('[DO-08] looks into a Startup folder only when it is a plain folder on the drive of Windows, under Windows PowerShell 5.1: a share, a drive of another letter and a path through a link are not looked at, quickly and with no name looked up', () => {
    const systemLetter = (process.env['SystemDrive'] ?? 'C:').slice(0, 1).toUpperCase();
    const other = systemLetter === 'Z' ? 'Y' : 'Z';
    /** What the check must say of a path, worked out another way: written with a drive letter, on the drive of Windows, with no link at any part of it. */
    const plain = (path: string): boolean => {
      if (!/^[A-Za-z]:\\[^:/]*$/.test(path) || path.slice(0, 1).toUpperCase() !== systemLetter)
        return false;
      let walked = path.slice(0, 2);
      for (const part of path.slice(3).split('\\')) {
        if (part === '') continue;
        walked = `${walked}\\${part}`;
        try {
          if (lstatSync(walked).isSymbolicLink()) return false;
        } catch {
          return true;
        }
      }
      return true;
    };
    // The folders of the case are made in the profile of this account (on the drive of Windows on a PC that is set up as usual) and not in the folder for temporary files, which may be on another drive:
    // the case of the junction means nothing where they are not plain folders, and says so.
    const base = mkdtempSync(
      join(process.env['LOCALAPPDATA'] ?? tmpdir(), 'beekeeper-startup-check-'),
    );
    try {
      expect(
        plain(base),
        'the profile of this account is not a plain folder on the drive of Windows, so this check cannot be made here',
      ).toBe(true);
      const real = join(base, 'real');
      mkdirSync(join(real, 'Startup'), { recursive: true });
      writeFileSync(join(real, 'Startup', 'Check.lnk'), 'x');
      // A junction needs no right of an administrator, and a link is not followed whatever it leads to.
      const link = join(base, 'link');
      symlinkSync(real, link, 'junction');
      const folder = join(base, 'plain', 'Startup');
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'Check.lnk'), 'x');
      const out = runHelperCases(
        {
          executable: WINDOWS_POWERSHELL,
          flags: WINDOWS_POWERSHELL_FLAGS,
          env: (shell) => ({
            ...windowsPrivateEnv(shell),
            BK_PLAIN: folder,
            BK_LINKED: join(link, 'Startup'),
            BK_OTHER: `${other}:\\Startup`,
          }),
        },
        [
          '$out = [ordered]@{}',
          '$out.letter = Get-WindowsDriveLetter',
          "$out.userPath = Get-StartupFolderPath 'Startup'",
          "$out.commonPath = Get-StartupFolderPath 'CommonStartup'",
          '$out.userLocal = Test-LocalFolder ([string]$out.userPath)',
          '$out.commonLocal = Test-LocalFolder ([string]$out.commonPath)',
          '$out.plainLocal = Test-LocalFolder $env:BK_PLAIN',
          '$out.linkedLocal = Test-LocalFolder $env:BK_LINKED',
          '$out.otherLocal = Test-LocalFolder $env:BK_OTHER',
          '$clock = [System.Diagnostics.Stopwatch]::StartNew()',
          String.raw`$out.shareLocal = Test-LocalFolder '\\bk-nowhere-test.invalid\Startup'`,
          String.raw`try { [void](Get-StartupFolderFiles '\\bk-nowhere-test.invalid\Startup' 10); $out.shareListed = 'no error' } catch { $out.shareListed = Get-GapCode $_.Exception }`,
          String.raw`try { [void](Get-StartupFolderFiles $env:BK_OTHER 10); $out.otherListed = 'no error' } catch { $out.otherListed = Get-GapCode $_.Exception }`,
          String.raw`try { [void](Get-StartupFolderFiles $env:BK_LINKED 10); $out.linkedListed = 'no error' } catch { $out.linkedListed = Get-GapCode $_.Exception }`,
          '$out.refusedMs = $clock.ElapsedMilliseconds',
          'try { $list = Get-StartupFolderFiles $env:BK_PLAIN 10; $out.plainListed = @($list) } catch { $out.plainListed = Get-GapCode $_.Exception }',
          '[Console]::Out.Write(($out | ConvertTo-Json -Compress))',
        ],
      );
      expect(String(out['letter']).toUpperCase()).toBe(systemLetter);
      // The real folders of this account: whatever Windows says that they are, the check says what a plain folder on the drive of Windows is, and not more.
      expect(out['userLocal'], String(out['userPath'])).toBe(plain(String(out['userPath'])));
      expect(out['commonLocal'], String(out['commonPath'])).toBe(plain(String(out['commonPath'])));
      expect(out['plainLocal'], folder).toBe(plain(folder));
      // What is not a plain folder of this PC is not looked at, and is told as that (a path through a junction, a drive of another letter, a share that is not there).
      expect(out['linkedLocal']).toBe(false);
      expect(out['otherLocal']).toBe(false);
      expect(out['shareLocal']).toBe(false);
      expect([out['shareListed'], out['otherListed'], out['linkedListed']]).toEqual([
        'declined',
        'declined',
        'declined',
      ]);
      expect(out['plainListed']).toEqual(plain(folder) ? ['Check.lnk'] : 'declined');
      // Asking a server that is not there makes Windows wait for seconds: three refusals are answered at once.
      expect(Number(out['refusedMs'])).toBeLessThan(2_000);
      // And no name was looked up for it (the cache of names that Windows keeps would hold it). A PC that will not show the cache says nothing here.
      const ipconfig = spawnSync(
        join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'ipconfig.exe'),
        ['/displaydns'],
        {
          encoding: 'utf8',
          windowsHide: true,
        },
      );
      expect(ipconfig.stdout ?? '').not.toMatch(/bk-nowhere-test/i);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 180_000);

  // DO-08 (the fix): the one change that the doctor makes to what starts with Windows, tried on a value of its own that is made for the test and removed after, never on an entry of the user's.
  it('[DO-08] turns off an entry of its own with the helper under Windows PowerShell 5.1: a throw-away value in the Run key of this account is read with an identity, turned off, reads as off in the key of approvals as Task Manager keeps it, is refused when its command changed, and both values are removed', async () => {
    const name = `BeekeeperDoctorTest-${randomUUID()}`;
    const command = 'C:\\Windows\\System32\\notepad.exe';
    const RUN = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
    const APPROVED =
      'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
    const hexName = Buffer.from(name, 'utf8').toString('hex');
    /** The approval as the key of approvals has it, as hex; none when there is no value. */
    const approval = (): string =>
      shell(
        `$v = (Get-ItemProperty -Path '${APPROVED}' -Name '${name}' -ErrorAction SilentlyContinue).'${name}'; if ($null -eq $v) { 'none' } else { [System.BitConverter]::ToString($v).Replace('-', '').ToLower() }`,
      );
    // By its list and name: an entry that is off has no identity, which is kept for an entry that is on only.
    const entryOf = async () => {
      const reading = await collectors.startup(signal);
      if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
      return reading.data.items.find((item) => item.source === 'run-user' && item.name === name);
    };
    try {
      shell(`Set-ItemProperty -Path '${RUN}' -Name '${name}' -Value '${command}'`);
      const entry = await entryOf();
      expect(entry, 'the doctor did not read the throw-away entry').toBeDefined();
      expect(entry?.state).toBe('on');
      const identity = entry?.identity;
      if (identity == null) throw new Error('no identity');
      expect(identity.hexName).toBe(hexName);
      expect(identity.valueKind).toBe('string');
      expect(identity.prior).toBe('none');
      const request = { source: 'run-user', ...identity } as const;

      expect(await fixes.disableStartup(request, signal)).toEqual({ status: 'turned-off' });
      // Twelve bytes, the first of them 03: what Task Manager shows as disabled.
      expect(approval()).toMatch(/^03[0-9a-f]{22}$/);
      expect((await entryOf())?.state, 'the reading says that it is off now').toBe('off');
      // The entry itself was not touched.
      expect(shell(`(Get-ItemProperty -Path '${RUN}' -Name '${name}').'${name}'`)).toBe(command);
      expect(await fixes.disableStartup(request, signal)).toEqual({ status: 'already-off' });

      // The command changed since it was looked at, and the entry is on again: it is not the entry that was looked at, and nothing is written.
      shell(
        `Remove-ItemProperty -Path '${APPROVED}' -Name '${name}'; Set-ItemProperty -Path '${RUN}' -Name '${name}' -Value 'C:\\Windows\\System32\\calc.exe'`,
      );
      expect(await fixes.disableStartup(request, signal)).toEqual({ status: 'changed' });
      expect(approval()).toBe('none');
    } finally {
      // One of the two may be gone already, which Windows PowerShell reports by ending with 1 however quiet it is told to be: what is gone is checked below.
      shell(
        `Remove-ItemProperty -Path '${RUN}' -Name '${name}' -ErrorAction SilentlyContinue; Remove-ItemProperty -Path '${APPROVED}' -Name '${name}' -ErrorAction SilentlyContinue; exit 0`,
      );
    }
    // Both values are gone.
    expect(shell(`(Get-ItemProperty -Path '${RUN}' -ErrorAction SilentlyContinue).'${name}'`)).toBe(
      '',
    );
    expect(approval()).toBe('none');
  }, 240_000);

  it('[WIN-HELPERS] says the same of the helpers that the scripts share under Windows PowerShell 5.1 as under PowerShell 7: numbers with a point, one word for why, a name as hexadecimal', () => {
    const out = runHelperCases({
      executable: WINDOWS_POWERSHELL,
      flags: WINDOWS_POWERSHELL_FLAGS,
      env: windowsPrivateEnv,
    });
    for (const expectation of HELPER_EXPECTATIONS) expectation.check(out, Date.now());
  }, 120_000);

  it('[WIN-HELPERS] asks a window of our own to close, the way the X button does, and says that the process that was measured has ended', async () => {
    const form = await forms.get();
    const began = await startedAt(form.pid);
    const outcome = await fixes.closePrograms(
      { name: 'powershell', members: [{ pid: form.pid, startedAt: began }], mode: 'polite' },
      signal,
    );
    expect(outcome).toEqual({ status: 'closed' });
  }, 180_000);

  it('[WIN-HELPERS] leaves a window alone that is of a process that began at another moment than the one that was measured, and says that nothing was running as measured', async () => {
    const form = await spare.get();
    const began = await startedAt(form.pid);
    for (const mode of ['polite', 'force'] as const) {
      const outcome = await fixes.closePrograms(
        { name: 'powershell', members: [{ pid: form.pid, startedAt: began + 60_000 }], mode },
        signal,
      );
      expect(outcome, mode).toEqual({ status: 'not-running' });
    }
    // The window is still there: asking again with what was measured closes it, by force this time.
    const forced = await fixes.closePrograms(
      { name: 'powershell', members: [{ pid: form.pid, startedAt: began }], mode: 'force' },
      signal,
    );
    expect(forced).toEqual({ status: 'closed' });
  }, 240_000);

  it('[WIN-HELPERS] never asks the helper to close what the doctor does not close, and the helper is not started', async () => {
    const outcome = await fixes.closePrograms(
      { name: 'explorer', members: [{ pid: 4, startedAt: Date.now() }], mode: 'force' },
      signal,
    );
    expect(outcome).toEqual({ status: 'denied' });
    const own = await fixes.closePrograms(
      { name: 'node', members: [{ pid: process.pid, startedAt: Date.now() }], mode: 'force' },
      signal,
    );
    expect(own).toEqual({ status: 'denied' });
  });

  // DO-07: a program of our own (a copy of a system program that Windows signs through its catalog, so it has no signature inside it) run without a window from the Temp folder.
  it('[DO-07] finds a program without a window that runs from a Temp folder, says that it has no signature inside, and writes no path, under Windows PowerShell 5.1', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'beekeeper-bg-'));
    const name = `bkbg${randomUUID().slice(0, 8)}`;
    const program = join(folder, `${name}.exe`);
    copyFileSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'PING.EXE'), program);
    const child = spawn(program, ['-n', '120', '127.0.0.1'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    try {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const reading = await collectors.background(signal);
      if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
      expect(reading.data.gaps).toEqual([]);
      expect(reading.data.programs).toContainEqual({ name, where: 'temp', signature: 'absent' });
      const raw = JSON.stringify(
        await runner.run(
          'doctor-background',
          { SkipPid: process.pid },
          { signal, timeoutMs: 60_000 },
        ),
      );
      expect(raw).not.toMatch(/Users|AppData|\\\\/);
    } finally {
      child.kill();
      await ended;
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }, 180_000);

  // UX-14, DO-01 and DO-17 read the figures from the runtime of Beekeeper itself.
  it('[DO-17] takes the looks of the notices from the real PC: the processors after the first look, the memory and the drive of Windows', async () => {
    const sample = createSampler();
    expect((await sample()).cpuPercent).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const look = await sample();
    expect(look.cpuPercent).toBeGreaterThanOrEqual(0);
    expect(look.cpuPercent).toBeLessThanOrEqual(100);
    expect(look.memory.totalBytes).toBe(totalmem());
    expect(look.memory.usedBytes).toBeGreaterThan(0);
    const system = (process.env['SystemDrive'] ?? 'C:').toUpperCase();
    expect(look.systemDrive?.name).toBe(system);
    expect(look.systemDrive?.totalBytes).toBeGreaterThan(GIB);
  });

  // DO-11: the record of the real figures, written to a real folder of Windows and removed from it. The key is not sealed by Windows here (there is no Electron in this run).
  it('[DO-11] keeps ten minutes of the real figures of this PC in a folder of its own, reads them back and removes the folder', async () => {
    const dir = join(tmpdir(), `beekeeper-trends-${randomUUID()}`);
    const deps = {
      dir,
      secret: unsealedSecret,
      enabled: () => true,
      isPrivate: () => false,
      days: () => 7,
      now: Date.now,
      logger: silentLogger,
    };
    const store = createTrendStore(deps);
    try {
      const sample = createSampler();
      await sample();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const { cpuPercent, memory, systemDrive } = await sample();
      const bucket = withLook(
        null,
        {
          cpuPercent,
          memoryPercent: (memory.usedBytes / memory.totalBytes) * 100,
          drive: systemDrive,
        },
        Date.now(),
      );

      await store.add(bucket, store.ticket(), () => true);

      // A store made anew over the same folder, as after a restart, reads what is on the disk, not what this one holds (c-docs 143413 F3).
      expect(createTrendStore(deps).read()?.buckets).toEqual([bucket]);
      expect(bucket.cpuLooks).toBe(1);
      expect(bucket.size).toBeGreaterThan(GIB);
      expect(readFileSync(join(dir, 'memory.bin'), 'utf8')).not.toContain('memoryHigh');
      await store.forget();
      expect(existsSync(dir)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // DO-11: a file that another program holds cannot be removed by Windows: the history stays closed, and is removed once the file is let go (c-win 175519 F2).
  // The folder has an apostrophe, as a user's temporary folder may (C:\Users\O'Brien), so the holder must not put the path into PowerShell source (c-docs 195440 F1).
  it('[DO-11] keeps the history closed while another program holds a file of it, and removes it once it is let go', async () => {
    const dir = join(tmpdir(), `beekeeper-trends-o'brien-${randomUUID()}`);
    const store = createTrendStore({
      dir,
      secret: unsealedSecret,
      enabled: () => true,
      isPrivate: () => false,
      days: () => 7,
      now: Date.now,
      logger: silentLogger,
    });
    let holder: FileHolder | undefined;
    try {
      const sample = createSampler();
      const { cpuPercent, memory, systemDrive } = await sample();
      const look = {
        cpuPercent,
        memoryPercent: (memory.usedBytes / memory.totalBytes) * 100,
        drive: systemDrive,
      };
      await store.add(withLook(null, look, Date.now()), store.ticket(), () => true);

      // A program that opens the file and lets no one else read, write or remove it.
      holder = await holdFile(join(dir, 'memory.bin'), 120_000);

      expect(await store.forget()).toBe(false);
      expect(store.failed()).toBe(true);
      expect(store.read()).toBeNull();

      await holder.stop();
      await store.expire();
      expect(store.failed()).toBe(false);
      expect(existsSync(dir)).toBe(false);
      expect(existsSync(`${dir}.delete`)).toBe(false);
    } finally {
      await holder?.stop();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      rmSync(`${dir}.delete`, { force: true });
    }
  }, 120_000);

  it('[UX-14] reads the figures of the health view from the real PC', async () => {
    const health = await createLiveSampler()();
    expect(health.cpuPercent).toBeGreaterThanOrEqual(0);
    expect(health.memory.totalBytes).toBe(totalmem());
    expect(health.systemDrive?.totalBytes).toBeGreaterThan(GIB);
    expect(health.uptimeSeconds).toBeGreaterThan(0);
  });

  // DO-15: a report is a new file of a folder of Beekeeper's inside Documents (a folder of the test's own here), never over one that is there and never through a junction.
  it('[DO-15] writes a report as a new file, keeps one of the same name, and writes nothing through a junction', async () => {
    const documents = mkdtempSync(join(tmpdir(), 'beekeeper-documents-'));
    try {
      const drives = createLazyDrivePort();
      // Windows itself says that the drive of this folder is a disk of this PC (GetDriveTypeW).
      expect(await drives.kindOf(parse(documents).root)).toBe('local');
      const store = createReportStore({ documents: () => documents, drives });
      const guard = { signal, mayWrite: () => Promise.resolve(true) };
      const reports = join(documents, 'Beekeeper', 'Reports');

      expect(await store.save('report.md', '# first\n', guard)).toBe(join(reports, 'report.md'));
      expect(await store.save('report.md', '# second\n', guard)).toBe(
        join(reports, 'report (2).md'),
      );
      expect(readFileSync(join(reports, 'report.md'), 'utf8')).toBe('# first\n');
      expect(store.remote?.()).toBe(false);

      rmSync(reports, { recursive: true });
      const elsewhere = join(documents, 'elsewhere');
      mkdirSync(elsewhere);
      symlinkSync(elsewhere, reports, 'junction');
      await expect(store.save('report.md', '# third\n', guard)).rejects.toThrow('is a link');
      expect(readdirSync(elsewhere)).toEqual([]);

      // A Documents folder that a junction leads to another folder of this PC is followed there, and is no network drive (the security review of the phase gate).
      const linked = join(documents, 'linked');
      symlinkSync(elsewhere, linked, 'junction');
      const through = createReportStore({ documents: () => linked, drives });
      await through.look?.();
      expect(through.remote?.()).toBe(false);
    } finally {
      rmSync(documents, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });

  // DO-15: Electron keeps the Documents folder it was first told, so each check asks Windows for it again (c-win 204845 F1).
  it('[DO-15] asks Windows for the Documents folder as it is now', async () => {
    const path = parseDocuments(await runner.run('doctor-documents'));
    expect(path).toBe(shell("[Environment]::GetFolderPath('MyDocuments', 'DoNotVerify')"));
  }, 60_000);

  // DO-16 and ME-06: what the doctor remembers, in a folder of the test's own on a real drive of Windows. The key is not sealed by Windows here (there is no Electron in this run).
  it('[DO-16] keeps what was found and what helped sealed on the disk, reads it back, and forgets it', async () => {
    const dir = join(tmpdir(), `beekeeper-history-${randomUUID()}`);
    const open = () =>
      createHistoryStore({
        dir,
        secret: unsealedSecret,
        enabled: () => true,
        isPrivate: () => false,
        logger: silentLogger,
      });
    const now = Date.now();
    try {
      const written = await open().record((current) => {
        const seen = withSeen(current, ['memory-full'], now) ?? current;
        const next = withHelped(
          seen,
          { rules: ['memory-full'], kind: 'close-app', program: 'bkremembered' },
          now,
        );
        return { kind: 'write', next: next ?? seen, result: null };
      });
      expect(written).toEqual({ ok: true, result: null });
      for (const file of readdirSync(dir)) {
        expect(readFileSync(join(dir, file), 'latin1')).not.toContain('bkremembered');
      }

      const store = open();
      expect(store.view().value.seen).toEqual([{ rule: 'memory-full', day: localDay(now) }]);
      expect(store.view().value.helped.map((entry) => entry.program)).toEqual(['bkremembered']);
      expect(await store.forgetAll()).toEqual({ ok: true, result: undefined });
      expect(open().view().value).toEqual(emptyHistory());
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });

  /** A copy of the runtime of this test under a name of its own, holding `bytes` of memory until it is ended. */
  async function holder(
    bytes: number,
  ): Promise<{ name: string; pid: number; stop: () => Promise<void> }> {
    const folder = mkdtempSync(join(tmpdir(), 'beekeeper-hold-'));
    const name = `bkhold${randomUUID().slice(0, 8)}`;
    const program = join(folder, `${name}.exe`);
    copyFileSync(process.execPath, program);
    const child = spawn(
      program,
      [
        '-e',
        // In pieces: one buffer of many gigabytes is more than the runtime makes.
        `const held = []; for (let left = ${bytes.toString()}; left > 0; left -= 2 ** 29) held.push(Buffer.alloc(Math.min(left, 2 ** 29), 1)); process.stdout.write('held'); setTimeout(() => held.length, 600000)`,
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    const discard = (): void =>
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout.once('data', () => resolve());
        child.once('error', reject);
        child.once('exit', () => reject(new Error('the holder ended at once')));
      });
    } catch (error) {
      // Nothing of a holder that did not come up stays behind (c-cor 115233 F2).
      child.kill();
      discard();
      throw error;
    }
    return {
      name,
      pid: child.pid ?? 0,
      stop: async () => {
        child.kill();
        await ended;
        discard();
      },
    };
  }

  // DO-02: the drives are measured from their own counters; a virtual PC often has no counters of a graphics processor, which is said and is not a failure.
  it('[DO-02] measures over a moment how busy the drives of this PC were, with their letters, and the graphics processor, or says that it could not', async () => {
    const reading = await collectors.activity(signal);
    if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
    const { windowMs, disks, gpu, gaps } = reading.data;
    expect(windowMs).toBeGreaterThan(500);
    const system = (process.env['SystemDrive'] ?? 'C:').toUpperCase();
    expect(disks?.flatMap((disk) => disk.drives)).toContain(system);
    for (const { busyPercent } of disks ?? []) {
      expect(busyPercent).toBeGreaterThanOrEqual(0);
      expect(busyPercent).toBeLessThanOrEqual(100);
    }
    if (gpu === null) {
      expect(gaps).toEqual([{ part: 'gpu', code: 'unavailable' }]);
    } else {
      expect(gaps).toEqual([]);
      expect(gpu.percent).toBeGreaterThanOrEqual(0);
      expect(gpu.percent).toBeLessThanOrEqual(100);
    }
  }, 120_000);

  it('[DO-06] names a program that holds a lot of memory, with what it holds, and that it has no window', async () => {
    const held = await holder(GIB);
    try {
      const reading = await collectors.programs(signal);
      if (reading.status !== 'ok') throw new Error(`no reading: ${reading.gap.code}`);
      const found = reading.data.programs.find((use) => use.name === held.name);
      expect(found?.workingSetBytes).toBeGreaterThan(0.9 * GIB);
      expect(found?.hasWindow).toBe(false);
      expect(found?.members.map((member) => member.pid)).toEqual([held.pid]);
    } finally {
      await held.stop();
    }
  }, 180_000);

  // DO-13 and DO-14: a fix that is carried out on a program of our own, and measured again from the real counters.
  it('[DO-13] [DO-14] ends a program of its own with the fix helper, and measures again that the memory in use came down', async () => {
    // Enough that letting it go is more than the noise of the figure, whatever memory the PC has: the judgement needs three points (c-win 111125 F3).
    const BYTES = Math.max(GIB, Math.ceil(totalmem() * 0.06));
    const held = await holder(BYTES);
    try {
      const before = await collectors.health(signal);
      if (before.status !== 'ok' || before.data.memory === null) throw new Error('no reading');
      const startedAtOfHeld = await startedAt(held.pid);
      const outcome = await fixes.closePrograms(
        {
          name: held.name,
          members: [{ pid: held.pid, startedAt: startedAtOfHeld }],
          mode: 'force',
        },
        signal,
      );
      expect(outcome.status).toBe('closed');
      await new Promise((resolve) => setTimeout(resolve, THRESHOLDS.settleMs));
      const after = await collectors.health(signal);
      if (after.status !== 'ok' || after.data.memory === null) throw new Error('no reading');
      const verified = judge(
        {
          settleMs: THRESHOLDS.settleMs,
          symptom: {
            metric: 'memory-used-percent',
            before: before.data.memory.usedPercent,
            expected: (BYTES / before.data.memory.totalBytes) * 100,
            noise: THRESHOLDS.noise['memory-used-percent'],
          },
        },
        { completion: 'confirmed', after: after.data.memory.usedPercent, guardAfter: null },
      );
      expect(verified.outcome).toBe('improved');
    } finally {
      await held.stop();
    }
  }, 240_000);

  // DO-10: the table of the errors is written by hand: a number that Windows does not know would be an invented one.
  it('[DO-10] explains only system error numbers that Windows knows', () => {
    const codes = ERRORS.filter((entry) => entry.space === 'win32').map((entry) => entry.code);
    // One that no table knows, to show that the lookup can say no.
    const unknown = 999_999;
    // Windows is asked for the text itself: the codes of the internet functions (12000 to 12175) are in the table of wininet.dll, not in that of the system (c-cor 115233 F1).
    const lookup = [
      `Add-Type -Namespace BkTest -Name Messages -MemberDefinition '[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr LoadLibraryExW(string name, IntPtr file, uint flags); [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern int FormatMessageW(uint flags, IntPtr source, uint id, uint language, System.Text.StringBuilder buffer, int size, IntPtr arguments);'`,
      `$inet = [BkTest.Messages]::LoadLibraryExW('wininet.dll', [IntPtr]::Zero, 0x802)`,
      `foreach ($code in @(${[...codes, unknown].join(',')})) {`,
      `  $text = New-Object System.Text.StringBuilder 1024`,
      `  $found = [BkTest.Messages]::FormatMessageW(0x1200, [IntPtr]::Zero, $code, 0, $text, 1024, [IntPtr]::Zero) -gt 0`,
      `  if (-not $found -and $code -ge 12000 -and $code -le 12175) { $found = [BkTest.Messages]::FormatMessageW(0xA00, $inet, $code, 0, $text, 1024, [IntPtr]::Zero) -gt 0 }`,
      `  if (-not $found) { $code }`,
      `}`,
    ].join('\n');
    const done = spawnSync(WINDOWS_POWERSHELL, [...WINDOWS_POWERSHELL_FLAGS, '-Command', lookup], {
      encoding: 'utf8',
      timeout: 90_000,
    });
    expect(done.status, done.stderr).toBe(0);
    expect(codes.length).toBeGreaterThan(50);
    expect(done.stdout.trim()).toBe(unknown.toString());
  }, 120_000);

  it('[DO-12] every finding of a check of the real PC stands on records that are in it', async () => {
    const service = createDoctorService({
      collectors,
      fixes,
      policy,
      enabled: () => true,
      now: Date.now,
      sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
      newId: randomUUID,
      logger: silentLogger,
    });
    const result = await service.diagnose(taskScope(randomUUID()), signal);
    if (!result.ok) throw new Error(result.reason);
    const { evidence, findings } = result.diagnosis;
    const known = new Set(evidence.map((record) => record.id));
    expect(evidence.length).toBeGreaterThan(3);
    for (const finding of findings) {
      expect(finding.evidence.length, finding.id).toBeGreaterThan(0);
      for (const id of finding.evidence) expect(known.has(id), `${finding.id}: ${id}`).toBe(true);
    }
    service.cancelAll();
  }, 180_000);
});

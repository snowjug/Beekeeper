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
  // The network: what an adapter is, from the name of its type and its description; what its addresses, gateways and name servers come to; what Windows' flags and the
  // settings of the proxy come to. The addresses are made here, so that the case does not depend on the machine that it runs on.
  "$out.kindWifi = Get-AdapterKind 'Wireless80211' 'Intel(R) Wi-Fi 6 AX201 160MHz'",
  "$out.kindEthernet = Get-AdapterKind 'Ethernet' 'Realtek PCIe GbE Family Controller'",
  "$out.kindGigabit = Get-AdapterKind 'GigabitEthernet' 'Intel(R) Ethernet Connection'",
  "$out.kindMobile = Get-AdapterKind 'Wwanpp' 'Mobile Broadband Adapter'",
  "$out.kindLoopback = Get-AdapterKind 'Loopback' 'Software Loopback Interface 1'",
  "$out.kindTunnel = Get-AdapterKind 'Tunnel' 'Microsoft ISATAP Adapter'",
  "$out.kindHyperV = Get-AdapterKind 'Ethernet' 'Hyper-V Virtual Ethernet Adapter'",
  "$out.kindGuest = Get-AdapterKind 'Ethernet' 'Microsoft Hyper-V Network Adapter #2'",
  "$out.kindVirtio = Get-AdapterKind 'Ethernet' 'Red Hat VirtIO Ethernet Adapter'",
  "$out.kindVmxnet = Get-AdapterKind 'Ethernet' 'vmxnet3 Ethernet Adapter'",
  "$out.kindVmware = Get-AdapterKind 'Ethernet' 'VMware Virtual Ethernet Adapter for VMnet8'",
  "$out.kindTap = Get-AdapterKind 'Ethernet' 'TAP-Windows Adapter V9'",
  "$out.kindWifiDirect = Get-AdapterKind 'Wireless80211' 'Microsoft Wi-Fi Direct Virtual Adapter'",
  "$out.kindBluetooth = Get-AdapterKind 'Ethernet' 'Bluetooth Device (Personal Area Network)'",
  "$out.kindPpp = Get-AdapterKind 'Ppp' 'WAN Miniport (PPPOE)'",
  "$out.kindNothing = Get-AdapterKind '' ''",
  "$out.addrAssigned = Get-AddressState @([System.Net.IPAddress]::Parse('192.168.1.20'))",
  "$out.addrSelf = Get-AddressState @([System.Net.IPAddress]::Parse('169.254.12.9'))",
  '$out.addrNone = Get-AddressState @()',
  "$out.addrLinkLocalV6 = Get-AddressState @([System.Net.IPAddress]::Parse('fe80::1'))",
  "$out.addrGlobalV6 = Get-AddressState @([System.Net.IPAddress]::Parse('2001:db8::5'))",
  "$out.addrSelfAndV6 = Get-AddressState @([System.Net.IPAddress]::Parse('169.254.12.9'), [System.Net.IPAddress]::Parse('2001:db8::5'))",
  "$out.addrZero = Get-AddressState @([System.Net.IPAddress]::Parse('0.0.0.0'), [System.Net.IPAddress]::IPv6Any)",
  "$out.addrLoopback = Get-AddressState @([System.Net.IPAddress]::Parse('127.0.0.1'), [System.Net.IPAddress]::IPv6Loopback)",
  "$out.gatewayYes = Test-HasGateway @([System.Net.IPAddress]::Parse('192.168.1.1'))",
  "$out.gatewayZero = Test-HasGateway @([System.Net.IPAddress]::Parse('0.0.0.0'), [System.Net.IPAddress]::IPv6Any)",
  '$out.gatewayNone = Test-HasGateway @()',
  "$out.dnsRouter = Get-DnsKind @([System.Net.IPAddress]::Parse('192.168.1.1')) @([System.Net.IPAddress]::Parse('192.168.1.1'))",
  "$out.dnsRouterAmongOthers = Get-DnsKind @([System.Net.IPAddress]::Parse('8.8.8.8'), [System.Net.IPAddress]::Parse('192.168.1.1')) @([System.Net.IPAddress]::Parse('192.168.1.1'))",
  "$out.dnsPublic = Get-DnsKind @([System.Net.IPAddress]::Parse('1.1.1.1'), [System.Net.IPAddress]::Parse('1.0.0.1')) @([System.Net.IPAddress]::Parse('192.168.1.1'))",
  "$out.dnsPublicV6 = Get-DnsKind @([System.Net.IPAddress]::Parse('2001:4860:4860::8888')) @()",
  "$out.dnsOther = Get-DnsKind @([System.Net.IPAddress]::Parse('10.0.0.53')) @([System.Net.IPAddress]::Parse('10.0.0.1'))",
  "$out.dnsNone = Get-DnsKind @() @([System.Net.IPAddress]::Parse('10.0.0.1'))",
  "$out.dnsSiteLocalOnly = Get-DnsKind @([System.Net.IPAddress]::Parse('fec0:0:0:ffff::1')) @()",
  '$out.verdictInternet = ConvertTo-ConnectivityWord 0x40',
  '$out.verdictInternetV6 = ConvertTo-ConnectivityWord 0x400',
  '$out.verdictBoth = ConvertTo-ConnectivityWord 0x460',
  '$out.verdictLocal = ConvertTo-ConnectivityWord 0x20',
  '$out.verdictSubnet = ConvertTo-ConnectivityWord 0x10',
  '$out.verdictLocalV6 = ConvertTo-ConnectivityWord 0x200',
  '$out.verdictNone = ConvertTo-ConnectivityWord 0',
  '$out.verdictNoTraffic = ConvertTo-ConnectivityWord 3',
  "$out.proxyManual = ConvertTo-ProxyWord 1 'proxy.example:8080' $null",
  "$out.proxyOffWithServer = ConvertTo-ProxyWord 0 'proxy.example:8080' $null",
  "$out.proxyScript = ConvertTo-ProxyWord 0 $null 'http://wpad.example/wpad.dat'",
  '$out.proxyNone = ConvertTo-ProxyWord $null $null $null',
  "$out.proxyEmptyServer = ConvertTo-ProxyWord 1 '' $null",
  "$out.proxyBlankScript = ConvertTo-ProxyWord $null $null '  '",
  '$out.gapNotSupported = Get-GapCode ([System.PlatformNotSupportedException]::new("x"))',
  // A key that the account may not open is a refusal by security and not one of access: both are "Windows did not allow it".
  '$out.gapSecurity = Get-GapCode ([System.Security.SecurityException]::new("x"))',
  // The internet checks: how the answers of a router are summed up (the middle one, and what was lost), which gateway is asked, and a name that is looked up (one of this machine,
  // and one that is too long to be a name, which fails before anything is asked of anyone).
  '$out.pingSome = Get-PingSummary @(3, 4, $null, 5)',
  '$out.pingAll = Get-PingSummary @(3, 4, 5, 6)',
  '$out.pingNone = Get-PingSummary @($null, $null)',
  '$out.pingOne = Get-PingSummary @(7)',
  '$out.pingRounded = Get-PingSummary @(2.6, 2.7)',
  "$out.firstV4 = (Get-FirstGateway @([System.Net.IPAddress]::Parse('fe80::1'), [System.Net.IPAddress]::Parse('192.168.1.1'))).ToString()",
  "$out.firstV6 = (Get-FirstGateway @([System.Net.IPAddress]::Parse('fe80::1'))).ToString()",
  "$out.firstZero = $null -eq (Get-FirstGateway @([System.Net.IPAddress]::Parse('0.0.0.0'), [System.Net.IPAddress]::IPv6Any))",
  '$out.firstNone = $null -eq (Get-FirstGateway @())',
  "$found = Invoke-DnsProbe 'localhost' 5000",
  '$out.lookupFoundOk = $found.Ok',
  '$out.lookupFound = $found.Json',
  "$lost = Invoke-DnsProbe ('a' * 300) 5000",
  '$out.lookupLostOk = $lost.Ok',
  '$out.lookupLost = $lost.Json',
  // A process that was found by its id is held by a handle FIRST and read after (c-win F1, c-sec F2). The real handle of this very process, where a handle can be had (on Windows it is the one of
  // the code of the doctor, compiled here, with the least rights; elsewhere the one that the Process keeps): it is a handle, and what lets it go is asked and does not fail.
  'Import-DoctorPin',
  '$ownHandle = Get-ProcessHandle ([System.Diagnostics.Process]::GetCurrentProcess())',
  '$out.pinOwn = $ownHandle.ToInt64() -ne 0',
  'Close-ProcessHandle $ownHandle',
  '$out.pinOwnLetGo = $true',
  // These stand in for a Process of Windows and for the one function that asks it for its handle, and say in what order they were asked. A refusal is an exception; a getter that fails may also
  // read as nothing, which is no handle either.
  'function New-FakeProcess { param($Log, [long]$Began, [string]$Name, [string]$HandleMode) $startTime = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc).AddMilliseconds($Began).ToLocalTime(); $fake = [pscustomobject]@{ Id = 4242; Log = $Log; HandleMode = $HandleMode }; $fake | Add-Member -MemberType ScriptProperty -Name StartTime -Value ({ $Log.Add("start"); $startTime }.GetNewClosure()); $fake | Add-Member -MemberType ScriptProperty -Name ProcessName -Value ({ $Log.Add("name"); $Name }.GetNewClosure()); return $fake }',
  'function Get-ProcessHandle { param($Process) $Process.Log.Add("handle"); switch ($Process.HandleMode) { "ok" { return [IntPtr]7 } "zero" { return [IntPtr]::Zero } "nothing" { return $null } "denied" { throw [System.UnauthorizedAccessException]::new("x") } "win32denied" { throw [System.ComponentModel.Win32Exception]::new(5) } "exited" { throw [System.InvalidOperationException]::new("has exited") } } }',
  '$log = [System.Collections.Generic.List[string]]::new()',
  "$out.heldSame = Get-HeldTarget (New-FakeProcess $log 1766318400000 'chrome' 'ok') 1766318400000 'chrome'",
  '$out.heldSameLog = @($log)',
  '$log.Clear()',
  "$out.heldNameCase = Get-HeldTarget (New-FakeProcess $log 1766318400000 'Chrome' 'ok') 1766318400000 'chrome'",
  '$log.Clear()',
  "$out.heldOtherStart = Get-HeldTarget (New-FakeProcess $log 1766318460000 'chrome' 'ok') 1766318400000 'chrome'",
  '$out.heldOtherStartLog = @($log)',
  '$log.Clear()',
  "$out.heldOtherName = Get-HeldTarget (New-FakeProcess $log 1766318400000 'firefox' 'ok') 1766318400000 'chrome'",
  '$out.heldOtherNameLog = @($log)',
  '$log.Clear()',
  // No handle: a refusal, a handle that is nothing, a handle that is zero. The process is read all the same, and left alone.
  "$out.heldDenied = Get-HeldTarget (New-FakeProcess $log 1766318400000 'chrome' 'denied') 1766318400000 'chrome'",
  '$out.heldDeniedLog = @($log)',
  '$log.Clear()',
  "$out.heldDeniedWin32 = Get-HeldTarget (New-FakeProcess $log 1766318400000 'chrome' 'win32denied') 1766318400000 'chrome'",
  '$log.Clear()',
  "$out.heldNothing = Get-HeldTarget (New-FakeProcess $log 1766318400000 'chrome' 'nothing') 1766318400000 'chrome'",
  '$out.heldNothingLog = @($log)',
  '$log.Clear()',
  "$out.heldZero = Get-HeldTarget (New-FakeProcess $log 1766318400000 'chrome' 'zero') 1766318400000 'chrome'",
  '$log.Clear()',
  "$out.heldNothingOther = Get-HeldTarget (New-FakeProcess $log 1766318460000 'chrome' 'nothing') 1766318400000 'chrome'",
  '$log.Clear()',
  "$out.heldDeniedOther = Get-HeldTarget (New-FakeProcess $log 1766318460000 'chrome' 'denied') 1766318400000 'chrome'",
  '$log.Clear()',
  "$out.heldExited = Get-HeldTarget (New-FakeProcess $log 1766318400000 'chrome' 'exited') 1766318400000 'chrome'",
  '$out.heldExitedLog = @($log)',
  // The system log (DO-05): a level is a word of the doctor or none, the stop code of a blue screen is the hex at the very beginning of the first value and nothing else, the records of one
  // provider come to a line for each id, level and code (how many, on how many days, when the newest was written), and the one query asks for the records of the ids and levels of the
  // table, in the days that were asked for, the newest few. These stand in for the records of Windows and for the cmdlet that reads them; a time is given in UTC so that the days are the same wherever this runs.
  '$levels = @(); foreach ($one in @(1, 2, 3, 4, 5, 0, $null, "x")) { $levels += ,(ConvertTo-LevelWord $one) }',
  '$out.levels = $levels',
  'function New-FakeRecord { param([int]$Id, $Level, $When, $First) $props = @(); if ($null -ne $First) { $props = @([pscustomobject]@{ Value = $First }) }; return [pscustomobject]@{ Id = $Id; Level = $Level; TimeCreated = $When; Properties = $props } }',
  '$d1 = [DateTime]::new(2026, 12, 20, 10, 0, 0, [DateTimeKind]::Utc)',
  '$d2 = [DateTime]::new(2026, 12, 21, 9, 0, 0, [DateTimeKind]::Utc)',
  '$d3 = [DateTime]::new(2026, 12, 21, 10, 0, 0, [DateTimeKind]::Utc)',
  "$out.stopFull = Get-StopCodeOf (New-FakeRecord 1001 2 $d1 '0x00000133 (0x0000000000000003, 0x1)')",
  "$out.stopShort = Get-StopCodeOf (New-FakeRecord 1001 2 $d1 '0xA (1, 2)')",
  "$out.stopUpperDigits = Get-StopCodeOf (New-FakeRecord 1001 2 $d1 '0x0000000A')",
  "$out.stopUpperX = Get-StopCodeOf (New-FakeRecord 1001 2 $d1 '0X0000000A')",
  "$out.stopTooLong = Get-StopCodeOf (New-FakeRecord 1001 2 $d1 '0x123456789 (1)')",
  "$out.stopInWords = Get-StopCodeOf (New-FakeRecord 1001 2 $d1 'The bugcheck was: 0x133')",
  "$out.stopWord = Get-StopCodeOf (New-FakeRecord 1001 2 $d1 '0xzz')",
  '$out.stopNoValue = Get-StopCodeOf (New-FakeRecord 1001 2 $d1 $null)',
  '$out.stopNoRecord = Get-StopCodeOf $null',
  '$diskWatch = @{ Provider = "disk"; Ids = @(7, 153) }',
  '$diskRecords = @((New-FakeRecord 153 3 $d1 $null), (New-FakeRecord 153 3 $d2 $null), (New-FakeRecord 153 3 $d3 $null), (New-FakeRecord 7 2 $d1 $null), (New-FakeRecord 99 2 $d1 $null), (New-FakeRecord 7 4 $d1 $null), (New-FakeRecord 7 2 $null $null), (New-FakeRecord 153 "x" $d1 $null))',
  '$diskLines = Get-EventGroups $diskWatch $diskRecords 1000',
  '$out.groupsType = $diskLines.GetType().Name',
  '$out.groups = @($diskLines)',
  // The limit is for each id (the log is asked once for each id): the id that has as many records as the limit is cut, and another id of the same provider is not.
  '$cutLines = Get-EventGroups $diskWatch $diskRecords 4',
  '$out.groupsCut = @($cutLines)',
  '$emptyLines = Get-EventGroups $diskWatch @() 1000',
  '$out.groupsEmpty = @($emptyLines).Count',
  '$bugWatch = @{ Provider = "Microsoft-Windows-WER-SystemErrorReporting"; Ids = @(1001); StopCodeId = 1001 }',
  '$bugRecords = @((New-FakeRecord 1001 2 $d1 "0x0000000A (0x1)"), (New-FakeRecord 1001 2 $d2 "0x0000000a (0x2)"), (New-FakeRecord 1001 2 $d3 "garbage"), (New-FakeRecord 1001 2 $d3 $null))',
  '$bugLines = Get-EventGroups $bugWatch $bugRecords 1000',
  '$out.groupsBug = @($bugLines)',
  // A pair that has no stop code never has one, whatever the first value of its records is.
  '$noCodeLines = Get-EventGroups @{ Provider = "disk"; Ids = @(7) } @((New-FakeRecord 7 2 $d1 "0x00000133")) 1000',
  '$out.groupsNoCode = @($noCodeLines)',
  '$manyRecords = @(); foreach ($n in 1..60) { $manyRecords += ,(New-FakeRecord 1001 2 $d1 ("0x{0:x8}" -f $n)) }',
  '$cappedLines = Get-EventGroups $bugWatch $manyRecords 1000',
  '$out.groupsCapped = @($cappedLines)',
  // What the cap leaves out is not dropped: it is added to the group of the same id and level that has no code (made when there is none), so that the total of the records stays the total.
  '$mixedRecords = @($manyRecords | Select-Object -First 40) + @((New-FakeRecord 1001 2 $d2 "garbage"), (New-FakeRecord 1001 2 $d2 "garbage"), (New-FakeRecord 1001 2 $d2 "garbage"))',
  '$mixedLines = Get-EventGroups $bugWatch $mixedRecords 1000',
  '$out.groupsMixed = @($mixedLines)',
  'function Get-WinEvent { [CmdletBinding()] param($FilterHashtable, $MaxEvents) $script:askedCount = [int]$script:askedCount + 1; $script:asked = [ordered]@{ keys = @($FilterHashtable.Keys | Sort-Object); log = $FilterHashtable.LogName; provider = $FilterHashtable.ProviderName; ids = @($FilterHashtable.Id); levels = @($FilterHashtable.Level); start = ($FilterHashtable.StartTime -is [DateTime]); max = $MaxEvents }; if ($script:mode -eq "none") { throw [System.Management.Automation.ErrorRecord]::new([System.Exception]::new("No events were found that match the specified selection criteria."), "NoMatchingEventsFound,Microsoft.PowerShell.Commands.GetWinEventCommand", [System.Management.Automation.ErrorCategory]::ObjectNotFound, $null) }; if ($script:mode -eq "denied") { throw [System.UnauthorizedAccessException]::new("x") }; return @((New-FakeRecord 41 1 $d1 $null), (New-FakeRecord 41 1 $d2 $null)) }',
  '$script:mode = "records"',
  '$read = Read-WatchedEvents @{ Provider = "Microsoft-Windows-Kernel-Power"; Ids = @(41) } $d1 50',
  '$out.readCount = @($read).Count',
  '$out.readAsked = $script:asked',
  '$script:mode = "none"',
  '$none = Read-WatchedEvents @{ Provider = "disk"; Ids = @(7, 153) } $d1 50',
  '$out.readNone = @($none).Count',
  '$script:mode = "denied"',
  // A query that fails does not take the records of the ids that were read with it (a confirmed bad block is told, whatever happened to the ids after it): the reader keeps them, goes on with
  // the ids that are left, and says why it did not read all of them (`$script:EventsStopped`, the first failure), for the caller to tell the provider as one that was not read in full.
  '$deniedList = Read-WatchedEvents @{ Provider = "disk"; Ids = @(7) } $d1 50',
  '$out.readDenied = Get-GapCode $script:EventsStopped',
  '$out.readDeniedCount = @($deniedList).Count',
  // The log is asked once for each id of a provider, in the order of its row (a noisy id fills its own share of records and no other id's), and the records come back together. The time of the whole
  // script is looked at between two ids: when it is spent nothing more is asked, and what was read before stands.
  'function Get-WinEvent { [CmdletBinding()] param($FilterHashtable, $MaxEvents) $script:idsAsked += ,([string]$FilterHashtable.Id + "/" + [string]$MaxEvents); if ($FilterHashtable.Id -eq 7) { return @((New-FakeRecord 7 2 $d1 $null)) }; if ($FilterHashtable.Id -eq 153) { return @((New-FakeRecord 153 3 $d2 $null), (New-FakeRecord 153 3 $d3 $null)) }; throw [System.Management.Automation.ErrorRecord]::new([System.Exception]::new("none"), "NoMatchingEventsFound,Microsoft.PowerShell.Commands.GetWinEventCommand", [System.Management.Automation.ErrorCategory]::ObjectNotFound, $null) }',
  '$script:idsAsked = @()',
  '$perId = Read-WatchedEvents @{ Provider = "disk"; Ids = @(7, 153, 11) } $d1 50',
  '$out.perIdAsked = @($script:idsAsked)',
  '$out.perIdCount = @($perId).Count',
  '$out.perIdType = $perId.GetType().Name',
  '$script:idsAsked = @()',
  '$script:EventsDeadline = [DateTime]::UtcNow.AddMilliseconds(-1)',
  '$spentList = Read-WatchedEvents @{ Provider = "disk"; Ids = @(7, 153) } $d1 50',
  '$out.spent = Get-GapCode $script:EventsStopped',
  '$out.spentAsked = @($script:idsAsked).Count',
  '$out.spentCount = @($spentList).Count',
  '$script:EventsDeadline = $null',
  // The time runs out between two ids (the first id's query spends it): the record that it gave stands, the id after it is not asked, and the reason is a time out.
  'function Get-WinEvent { [CmdletBinding()] param($FilterHashtable, $MaxEvents) $script:idsAsked += ,([string]$FilterHashtable.Id + "/" + [string]$MaxEvents); if ($FilterHashtable.Id -eq 7) { $script:EventsDeadline = [DateTime]::UtcNow.AddMilliseconds(-1); return @((New-FakeRecord 7 2 $d1 $null)) }; throw [System.Management.Automation.ErrorRecord]::new([System.Exception]::new("none"), "NoMatchingEventsFound,Microsoft.PowerShell.Commands.GetWinEventCommand", [System.Management.Automation.ErrorCategory]::ObjectNotFound, $null) }',
  '$script:idsAsked = @()',
  '$midList = Read-WatchedEvents @{ Provider = "disk"; Ids = @(7, 153, 11) } $d1 50',
  '$out.midSpent = Get-GapCode $script:EventsStopped',
  '$out.midSpentAsked = @($script:idsAsked)',
  '$out.midSpentCount = @($midList).Count',
  '$script:EventsDeadline = $null',
  // An id whose query fails is the only id that is lost: the ids after it are asked, and what they give is kept; the reason is the FIRST failure (a later one of another kind does not replace it).
  'function Get-WinEvent { [CmdletBinding()] param($FilterHashtable, $MaxEvents) $script:idsAsked += ,([string]$FilterHashtable.Id + "/" + [string]$MaxEvents); if ($FilterHashtable.Id -eq 153) { throw [System.UnauthorizedAccessException]::new("x") }; if ($FilterHashtable.Id -eq 52) { throw [System.TimeoutException]::new("x") }; if ($FilterHashtable.Id -eq 7) { return @((New-FakeRecord 7 2 $d1 $null)) }; return @((New-FakeRecord 11 2 $d2 $null)) }',
  '$script:idsAsked = @()',
  '$partialList = Read-WatchedEvents @{ Provider = "disk"; Ids = @(7, 153, 11, 52) } $d1 50',
  '$out.partialStopped = Get-GapCode $script:EventsStopped',
  '$out.partialAsked = @($script:idsAsked)',
  '$out.partialIds = @($partialList | ForEach-Object { [int]$_.Id })',
  '$script:EventsStopped = $null',
  // A query that fails after it gave a record has given it (a bad block that was read is told), and the id is not one that was read in full.
  'function Get-WinEvent { [CmdletBinding()] param($FilterHashtable, $MaxEvents) if ($FilterHashtable.Id -eq 7) { New-FakeRecord 7 2 $d1 $null; throw [System.InvalidOperationException]::new("x") }; return @((New-FakeRecord 11 2 $d2 $null)) }',
  '$streamList = Read-WatchedEvents @{ Provider = "disk"; Ids = @(7, 11) } $d1 50',
  '$out.streamIds = @($streamList | ForEach-Object { [int]$_.Id })',
  '$out.streamStopped = Get-GapCode $script:EventsStopped',
  '$out.streamReached = @($script:EventsReached)',
  '$script:EventsStopped = $null',
  // The services (DO-09): what the Service Control Manager says of a service and how the registry says that it is set to start, each as one word of a closed list; anything else is not told.
  '$st = [System.Collections.Generic.List[string]]::new()',
  "foreach ($word in @('Running', 'Stopped', 'Paused', 'StartPending', 'StopPending', 'ContinuePending', 'PausePending', 'running', 'stopped', 'PAUSED', 'startpending', 'Exploded')) { $st.Add($word + ':' + (ConvertTo-ServiceState $word)) }",
  "$st.Add('null:' + (ConvertTo-ServiceState $null))",
  '$out.svcStates = @($st)',
  '$sa = [ordered]@{}',
  '$sa.auto = ConvertTo-ServiceStart 2 $null',
  '$sa.autoZero = ConvertTo-ServiceStart 2 0',
  '$sa.delayed = ConvertTo-ServiceStart 2 1',
  '$sa.manual = ConvertTo-ServiceStart 3 $null',
  '$sa.manualDelayed = ConvertTo-ServiceStart 3 1',
  '$sa.disabled = ConvertTo-ServiceStart 4 $null',
  '$sa.boot = ConvertTo-ServiceStart 0 $null',
  '$sa.system = ConvertTo-ServiceStart 1 $null',
  '$sa.five = ConvertTo-ServiceStart 5 $null',
  "$sa.text = ConvertTo-ServiceStart 'x' $null",
  "$sa.numberAsText = ConvertTo-ServiceStart '4' $null",
  '$sa.none = ConvertTo-ServiceStart $null 1',
  '$out.svcStarts = $sa',
  // The facts about one service: `Get-Service` (the Service Control Manager) and the key of the service in the registry are the only two things that are asked of Windows, and here the cases say what they
  // answer. A PC with no such service has none (that is no error), any other trouble is an error, how it is set to start and what it needs are the key's, and the key is closed after.
  "$script:FakeServices = @{ Plain = @{ Display = 'Plain Display'; Status = 'Running' }; Late = @{ Display = 'Late Display'; Status = 'StartPending' }; Bare = @{ Display = 'Bare Display'; Status = 'Stopped' }; Locked = @{ Fail = $true } }",
  "$script:FakeKeys = @{ Plain = @{ Start = 2; DelayedAutostart = 1; DependOnService = [string[]]@('RpcSs', 'Other'); DependOnGroup = [string[]]@('', 'TDI') }; Late = @{ Start = 3; DependOnService = 'not a list'; DependOnGroup = [string[]]@('') } }",
  '$script:KeysClosed = 0',
  "function Get-Service { [CmdletBinding()] param([string]$Name) $one = $script:FakeServices[$Name]; if ($null -eq $one) { throw [System.Management.Automation.ErrorRecord]::new([System.Management.Automation.ItemNotFoundException]::new('no service'), 'NoServiceFoundForGivenName,Microsoft.PowerShell.Commands.GetServiceCommand', [System.Management.Automation.ErrorCategory]::ObjectNotFound, $Name) }; if ($one.Fail) { throw [System.UnauthorizedAccessException]::new('x') }; return [pscustomobject]@{ ServiceName = $Name; DisplayName = $one.Display; Status = $one.Status } }",
  "function Open-StartupKey { param([string]$Hive, [string]$Path) $prefix = 'SYSTEM\\CurrentControlSet\\Services\\'; if ($Hive -ne 'LocalMachine' -or -not $Path.StartsWith($prefix)) { return $null }; $values = $script:FakeKeys[$Path.Substring($prefix.Length)]; if ($null -eq $values) { return $null }; $key = [pscustomobject]@{ Values = $values }; $key | Add-Member -MemberType ScriptMethod -Name GetValue -Value { param($n, $d) if ($this.Values.ContainsKey($n)) { return , $this.Values[$n] }; return $d }; $key | Add-Member -MemberType ScriptMethod -Name Dispose -Value { $script:KeysClosed = [int]$script:KeysClosed + 1 }; return $key }",
  "$f = Get-ServiceFacts 'Plain'",
  '$out.svcFactsPlain = [ordered]@{ name = $f.Name; display = $f.DisplayName; state = $f.State; start = $f.Start; needs = @($f.Needs); groups = $f.NeedsGroups; closed = $script:KeysClosed }',
  "$f = Get-ServiceFacts 'Late'",
  '$out.svcFactsLate = [ordered]@{ state = $f.State; start = $f.Start; needs = @($f.Needs).Count; groups = $f.NeedsGroups; closed = $script:KeysClosed }',
  "$f = Get-ServiceFacts 'Bare'",
  '$out.svcFactsBare = [ordered]@{ state = $f.State; start = $f.Start; needs = @($f.Needs).Count; groups = $f.NeedsGroups; closed = $script:KeysClosed }',
  "$out.svcFactsAbsent = ($null -eq (Get-ServiceFacts 'Nowhere'))",
  "$out.svcFactsDenied = 'none'",
  "try { [void](Get-ServiceFacts 'Locked') } catch { $out.svcFactsDenied = $_.Exception.GetType().Name }",
  // The name that a record of the Service Control Manager holds: the text at the place that was asked, with its blanks taken off, and nothing else (a number, a blank text, a text that is longer than a name can be).
  'function New-ScmRecord($first, $second) { [pscustomobject]@{ Properties = @([pscustomobject]@{ Value = $first }, [pscustomobject]@{ Value = $second }) } }',
  '$tk = [ordered]@{}',
  "$tk.trim = Get-ServiceToken (New-ScmRecord '  Print Spooler  ' $null) 0",
  "$tk.second = Get-ServiceToken (New-ScmRecord '30000' 'BITS') 1",
  '$tk.number = Get-ServiceToken (New-ScmRecord 7 $null) 0',
  "$tk.blank = Get-ServiceToken (New-ScmRecord '   ' $null) 0",
  "$tk.long256 = (Get-ServiceToken (New-ScmRecord ('x' * 256) $null) 0).Length",
  "$tk.long257 = Get-ServiceToken (New-ScmRecord ('x' * 257) $null) 0",
  '$tk.missing = Get-ServiceToken (New-ScmRecord $null $null) 5',
  '$out.svcTokens = $tk',
  // What starts with Windows (DO-08): the program that a command starts is the file name when that is certain and none otherwise; whether an entry is on comes from the first byte of its approval;
  // and the files of a Startup folder are the files, by name, without desktop.ini. The commands are written here, so that the cases do not depend on the machine that they run on.
  '$progs = [ordered]@{}',
  String.raw`$progs.quoted = Get-StartupProgram '"C:\Program Files (x86)\Steam\steam.exe" -silent'`,
  String.raw`$progs.quotedArgs = Get-StartupProgram '"C:\Users\ana\AppData\Roaming\Spotify\Spotify.exe" --minimized --autostart'`,
  String.raw`$progs.bare = Get-StartupProgram 'C:\Windows\System32\SecurityHealthSystray.exe'`,
  String.raw`$progs.bareArgs = Get-StartupProgram 'C:\Users\ana\AppData\Local\Viber\Viber.exe StartMinimized'`,
  String.raw`$progs.variable = Get-StartupProgram '%LOCALAPPDATA%\Microsoft\OneDrive\OneDrive.exe /background'`,
  String.raw`$progs.blanks = Get-StartupProgram 'C:\Program Files\Foo\foo.exe -x'`,
  String.raw`$progs.upper = Get-StartupProgram 'C:\apps\FOO.EXE'`,
  String.raw`$progs.slashes = Get-StartupProgram 'C:/x/y/zoom.exe'`,
  String.raw`$progs.unc = Get-StartupProgram '\\server\share\tool.exe'`,
  String.raw`$progs.noPath = Get-StartupProgram 'notepad.exe'`,
  String.raw`$progs.spaceName = Get-StartupProgram '"C:\Program Files\My App\my app.exe"'`,
  // The entry that the checklist of Windows tells to make (docs/WINDOWS-VERIFICATION.md, DO-08 step 11), in a profile with a blank in its name: with quotes around the path the program is told, and
  // without them it is not (c-docs F2), so the entry is made with quotes stored in the value.
  String.raw`$progs.fixtureQuoted = Get-StartupProgram '"C:\Users\Jane Doe\AppData\Local\Temp\Spotify.exe"'`,
  String.raw`$progs.fixtureUnquoted = Get-StartupProgram 'C:\Users\Jane Doe\AppData\Local\Temp\Spotify.exe'`,
  String.raw`$progs.leading = Get-StartupProgram '   "C:\apps\foo.exe"'`,
  String.raw`$progs.afterQuote = Get-StartupProgram '"C:\apps\foo.exe"x'`,
  // The name is what the file is called, with ONE ending taken off and nothing else cleaned (the reader holds it to that: a second ending and a blank are no name of a known program).
  String.raw`$progs.doubleExt = Get-StartupProgram '"C:\apps\Spotify.exe.exe" --autostart'`,
  String.raw`$progs.blankBeforeExt = Get-StartupProgram '"C:\apps\Spotify .exe" --autostart'`,
  String.raw`$progs.blankAtStart = Get-StartupProgram '"C:\apps\ Spotify.exe" --autostart'`,
  String.raw`$progs.cmd = Get-StartupProgram 'cmd.exe /c start foo'`,
  String.raw`$progs.cmdQuoted = Get-StartupProgram '"C:\Windows\System32\cmd.exe" /c "C:\apps\spotify.exe"'`,
  String.raw`$progs.powershell = Get-StartupProgram 'powershell.exe -File x.ps1'`,
  String.raw`$progs.update = Get-StartupProgram 'C:\Users\ana\AppData\Local\Discord\Update.exe --processStart Discord.exe'`,
  String.raw`$progs.rundll = Get-StartupProgram 'C:\Windows\System32\rundll32.exe x.dll,Go'`,
  String.raw`$progs.browser = Get-StartupProgram '"C:\Program Files\Google\Chrome\Application\chrome.exe" --app=https://x'`,
  String.raw`$progs.script = Get-StartupProgram 'wscript.exe x.vbs'`,
  String.raw`$progs.batch = Get-StartupProgram 'C:\apps\run.bat'`,
  String.raw`$progs.backup = Get-StartupProgram 'C:\apps\tool.exe.bak'`,
  String.raw`$progs.openQuote = Get-StartupProgram '"C:\apps\foo.exe -silent'`,
  String.raw`$progs.openQuoteExe = Get-StartupProgram '"C:\apps\foo.exe'`,
  String.raw`$progs.emptyQuotes = Get-StartupProgram '""'`,
  String.raw`$progs.spaceBeforeQuote = Get-StartupProgram '"C:\apps\foo.exe "'`,
  "$progs.empty = Get-StartupProgram ''",
  "$progs.blank = Get-StartupProgram '   '",
  '$progs.nothing = Get-StartupProgram $null',
  '$progs.number = Get-StartupProgram 123',
  String.raw`$progs.long = Get-StartupProgram ('"C:\' + ('a' * 1100) + '\foo.exe"')`,
  String.raw`$progs.longName = Get-StartupProgram ('C:\apps\' + ('a' * 70) + '.exe')`,
  String.raw`$progs.longestName = Get-StartupProgram ('C:\apps\' + ('a' * 64) + '.exe')`,
  '$out.progs = $progs',
  '$states = [ordered]@{}',
  '$states.none = ConvertTo-ApprovalState $null',
  '$states.two = ConvertTo-ApprovalState ([byte[]](2,0,0,0,0,0,0,0,0,0,0,0))',
  '$states.six = ConvertTo-ApprovalState ([byte[]](6,0,0,0,0,0,0,0,0,0,0,0))',
  '$states.three = ConvertTo-ApprovalState ([byte[]](3,0,0,0,1,2,3,4,5,6,7,8))',
  '$states.seven = ConvertTo-ApprovalState ([byte[]](7,0,0,0,0,0,0,0,0,0,0,0))',
  '$states.zero = ConvertTo-ApprovalState ([byte[]](0,0,0,0))',
  '$states.one = ConvertTo-ApprovalState ([byte[]](1,0,0,0))',
  '$states.four = ConvertTo-ApprovalState ([byte[]](4,0,0,0))',
  '$states.high = ConvertTo-ApprovalState ([byte[]](255,0,0,0))',
  '$states.empty = ConvertTo-ApprovalState ([byte[]]@())',
  "$states.text = ConvertTo-ApprovalState 'text'",
  '$states.number = ConvertTo-ApprovalState 2',
  '$out.states = $states',
  // What a change to an entry of the own list is held to (DO-08): the fingerprint of a command is the SHA-256 of its strict UTF-8 (a lone surrogate has none: the lax encoder turns it into the
  // replacement character, and two commands would be one), the approval as it was is "none" or its twelve bytes (and nothing for an approval that is not on, or not bytes), and what is
  // written to turn an entry off is the twelve bytes that Task Manager writes.
  "$out.fpAbc = Get-CommandFingerprint 'abc'",
  "$out.fpEmpty = Get-CommandFingerprint ''",
  "$out.fpLone = $null -eq (Get-CommandFingerprint ('a' + [string][char]0xD800))",
  "$out.fpReplacement = [bool]((Get-CommandFingerprint ('a' + [string][char]0xFFFD)) -cmatch '^[0-9a-f]{64}$')",
  "$out.priorNone = Get-ApprovalPrior @{} 'x'",
  "$out.priorTwo = Get-ApprovalPrior @{ x = ([byte[]](2,10,11,12,0,0,0,0,0,0,0,0)) } 'X'",
  "$out.priorSix = Get-ApprovalPrior @{ x = ([byte[]](6,0,0,0,0,0,0,0,0,0,0,0)) } 'x'",
  "$out.priorOff = $null -eq (Get-ApprovalPrior @{ x = ([byte[]](3,0,0,0,0,0,0,0,0,0,0,0)) } 'x')",
  "$out.priorUnknown = $null -eq (Get-ApprovalPrior @{ x = ([byte[]](4,0,0,0,0,0,0,0,0,0,0,0)) } 'x')",
  "$out.priorShort = $null -eq (Get-ApprovalPrior @{ x = ([byte[]](2,0,0,0)) } 'x')",
  "$out.priorMarker = $null -eq (Get-ApprovalPrior @{ x = 'DWord' } 'x')",
  "$out.priorNull = $null -eq (Get-ApprovalPrior @{ x = $null } 'x')",
  "$off = New-ApprovalOff 'none'",
  '$out.offType = $off.GetType().Name',
  '$out.offLength = $off.Length',
  '$out.offHead = (ConvertTo-HexBytes $off).Substring(0, 8)',
  '$out.offUnixMs = [long]([System.BitConverter]::ToInt64($off, 4) / 10000) - 11644473600000',
  "$kept = New-ApprovalOff '020a0b0c0000000000000000'",
  '$out.offKept = (ConvertTo-HexBytes $kept).Substring(0, 8)',
  // Which folders are asked what they hold (c-docs F1, P0): a Startup folder on a share, behind a link or on a drive that is not the one of Windows would make this PC contact another computer, so
  // only a folder that is written with a drive letter, is on the drive of Windows and has no link in its path is looked at. What a Windows says of its own drive and of the attributes of a part
  // of a path is said here, so that no drive is asked: `Asked` is what the check looked at, part by part.
  '$script:Asked = [System.Collections.Generic.List[string]]::new()',
  'function Get-WindowsDriveLetter { return "C" }',
  'function Get-PathAttributes { param([string]$Path) $script:Asked.Add($Path); if ($Path -like "*Missing*") { throw [System.IO.FileNotFoundException]::new("x") }; if ($Path -like "*Gone*") { throw [System.IO.DirectoryNotFoundException]::new("x") }; if ($Path -like "*Link*") { return ([System.IO.FileAttributes]::Directory -bor [System.IO.FileAttributes]::ReparsePoint) }; return [System.IO.FileAttributes]::Directory }',
  'function Test-FolderAsked { param([string]$Path) $script:Asked.Clear(); $says = Test-LocalFolder $Path; return [pscustomobject]@{ says = $says; asked = @($script:Asked) } }',
  "$out.gPlain = Test-FolderAsked 'C:\\Users\\ana\\AppData\\Roaming\\Startup'",
  "$out.gLowerDrive = Test-FolderAsked 'c:\\Users\\ana'",
  "$out.gTrailing = Test-FolderAsked 'C:\\Users\\ana\\\\'",
  "$out.gMissing = Test-FolderAsked 'C:\\Users\\Missing\\Startup'",
  "$out.gGone = Test-FolderAsked 'C:\\Users\\Gone\\Startup'",
  "$out.gShare = Test-FolderAsked '\\\\server\\share\\Startup'",
  "$out.gExtendedShare = Test-FolderAsked '\\\\?\\UNC\\server\\share\\Startup'",
  "$out.gExtendedLocal = Test-FolderAsked '\\\\?\\C:\\Users\\ana'",
  "$out.gDevice = Test-FolderAsked '\\\\.\\C:\\Users\\ana'",
  "$out.gMapped = Test-FolderAsked 'Z:\\Startup'",
  "$out.gLinkMiddle = Test-FolderAsked 'C:\\Users\\ana\\Link\\Startup'",
  "$out.gLinkLeaf = Test-FolderAsked 'C:\\Users\\ana\\StartupLink'",
  "$out.gDots = Test-FolderAsked 'C:\\Users\\ana\\..\\..\\Startup'",
  "$out.gDot = Test-FolderAsked 'C:\\Users\\.\\ana'",
  "$out.gBlankPart = Test-FolderAsked 'C:\\Users\\ \\ana'",
  "$out.gStream = Test-FolderAsked 'C:\\Users\\ana:Zone'",
  "$out.gRelative = Test-FolderAsked 'Startup'",
  "$out.gRooted = Test-FolderAsked '\\Users\\ana'",
  "$out.gDriveRelative = Test-FolderAsked 'C:Users\\ana'",
  "$out.gSlashes = Test-FolderAsked 'C:/Users/ana'",
  "$out.gSlashInside = Test-FolderAsked 'C:\\Users\\ana\\Link/Startup'",
  "$out.gEmpty = Test-FolderAsked ''",
  '$script:Asked.Clear()',
  "try { [void](Get-StartupFolderFiles '\\\\server\\share\\Startup' 10); $out.shareListed = 'no error' } catch { $out.shareListed = Get-GapCode $_.Exception; $out.shareListedMessage = $_.Exception.Message }",
  '$out.shareListedAsked = $script:Asked.Count',
  // From here a folder is a folder: what the listing does with the names is what these cases are about, on whatever system they run (the check has its own cases above).
  'function Test-LocalFolder { param([string]$Path) return $true }',
  "$folder = Join-Path ([System.IO.Path]::GetTempPath()) ('bk-startup-' + [guid]::NewGuid().ToString('N'))",
  '[void][System.IO.Directory]::CreateDirectory($folder)',
  "foreach ($n in @('b.lnk', 'A.url', 'c.exe', 'Z.lnk', 'desktop.ini', 'Desktop.INI')) { [System.IO.File]::WriteAllText([System.IO.Path]::Combine($folder, $n), 'x') }",
  "[void][System.IO.Directory]::CreateDirectory([System.IO.Path]::Combine($folder, 'sub'))",
  "[System.IO.File]::WriteAllText([System.IO.Path]::Combine($folder, 'sub', 'inner.lnk'), 'x')",
  '$files = Get-StartupFolderFiles $folder 10',
  '$out.folderType = $files.GetType().Name',
  '$out.folder = @($files)',
  '$capped = Get-StartupFolderFiles $folder 2',
  '$out.folderCapped = @($capped)',
  "$absent = Get-StartupFolderFiles ([System.IO.Path]::Combine($folder, 'missing')) 10",
  '$out.folderMissing = @($absent).Count',
  "try { [void](Get-StartupFolderFiles '' 10); $out.folderNoPath = 'listed' } catch { $out.folderNoPath = Get-GapCode $_.Exception }",
  'Remove-Item -LiteralPath $folder -Recurse -Force',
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

/** Runs every case in one PowerShell (the cases of the helpers, or those that the caller gives), and answers what it reported for each. Throws when it could not be run. */
export function runHelperCases(
  options: HelperRunOptions,
  cases: readonly string[] = CASES,
): Record<string, unknown> {
  const folder = mkdtempSync(join(tmpdir(), 'beekeeper-doctor-helpers-'));
  try {
    const driver = join(folder, 'driver.ps1');
    writeFileSync(
      driver,
      [
        `. ${quoted(join(SCRIPTS, '_common.ps1'))}`,
        `. ${quoted(join(SCRIPTS, '_doctor.ps1'))}`,
        ...cases,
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
    name: 'hold a process that was found by its id by a handle FIRST and read it after, so that its id cannot go to another program in between, and leave alone what is not the one that was measured or cannot be held (c-win F1, c-sec F2)',
    check: (out) => {
      // The real handle of this very process is a handle: not nothing and not zero.
      expect(out['pinOwn']).toBe(true);
      expect(out['pinOwnLetGo']).toBe(true);
      // The handle is asked before anything is read of the process, and what was read of it is its start and, only when that was right, its name.
      expect(out['heldSame']).toBe('held');
      expect(out['heldSameLog']).toEqual(['handle', 'start', 'name']);
      expect(out['heldNameCase']).toBe('held');
      expect([out['heldOtherStart'], out['heldOtherName']]).toEqual(['gone', 'gone']);
      expect(out['heldOtherStartLog']).toEqual(['handle', 'start']);
      expect(out['heldOtherNameLog']).toEqual(['handle', 'start', 'name']);
      // A process that Windows will not let this one hold (a refusal, or a handle that is nothing or zero: a getter that fails may read as nothing) is read all the same, and is told as the one
      // that was measured (denied) or as none (gone); it is never "held", since a handle that does not exist holds nothing.
      expect([
        out['heldDenied'],
        out['heldDeniedWin32'],
        out['heldNothing'],
        out['heldZero'],
      ]).toEqual(['denied', 'denied', 'denied', 'denied']);
      expect(out['heldDeniedLog']).toEqual(['handle', 'start', 'name']);
      expect(out['heldNothingLog']).toEqual(['handle', 'start', 'name']);
      expect([out['heldDeniedOther'], out['heldNothingOther']]).toEqual(['gone', 'gone']);
      // A process that has ended when the handle is asked for is gone, and nothing is read of it.
      expect(out['heldExited']).toBe('gone');
      expect(out['heldExitedLog']).toEqual(['handle']);
    },
  },
  {
    name: 'count the records of the system log without reading a word of them: the level, the stop code at the very beginning of the first value, a line for each id, level and code, and the one query for a provider (DO-05)',
    check: (out) => {
      // 1, 2 and 3 are critical, error and warning; information, verbose, nothing and what is no number are no level.
      expect(out['levels']).toEqual(['critical', 'error', 'warning', null, null, null, null, null]);
      // The code: eight digits and lower case whatever was written, and only when it is the very beginning of the value and has no more digits than a code.
      expect(out['stopFull']).toBe('0x00000133');
      expect(out['stopShort']).toBe('0x0000000a');
      expect(out['stopUpperDigits']).toBe('0x0000000a');
      for (const key of [
        'stopUpperX',
        'stopTooLong',
        'stopInWords',
        'stopWord',
        'stopNoValue',
        'stopNoRecord',
      ]) {
        expect(out[key], key).toBeNull();
      }
      const at = (...parts: [number, number, number, number, number]): number =>
        Date.UTC(parts[0], parts[1] - 1, parts[2], parts[3], parts[4]);
      /** The lines of JSON that the helper wrote for a provider, as the objects that they are. */
      const linesOf = (value: unknown): Array<Record<string, unknown>> =>
        (value as string[]).map((line) => JSON.parse(line) as Record<string, unknown>);
      const d1 = at(2026, 12, 20, 10, 0);
      const d2 = at(2026, 12, 21, 9, 0);
      const d3 = at(2026, 12, 21, 10, 0);
      // What counts: the ids of the row, at a level that is a level, with a time. The biggest group first; the days are the different days of the records.
      expect(out['groupsType']).toMatch(/^List/);
      expect(linesOf(out['groups'])).toEqual([
        {
          provider: 'disk',
          id: 153,
          level: 'warning',
          count: 3,
          days: 2,
          lastAt: d3,
          code: null,
          cut: false,
        },
        {
          provider: 'disk',
          id: 7,
          level: 'error',
          count: 1,
          days: 1,
          lastAt: d1,
          code: null,
          cut: false,
        },
      ]);
      // The limit is for each id: the id that has as many records as the limit says (153 has four of them, whatever their level) is cut, and the other id of the provider (7 has three) is not.
      expect(linesOf(out['groupsCut']).map((line) => [line['id'], line['cut']])).toEqual([
        [153, true],
        [7, false],
      ]);
      expect(linesOf(out['groups']).map((line) => line['cut'])).toEqual([false, false]);
      expect(out['groupsEmpty']).toBe(0);
      // A blue screen is told by its code, and a record with no code at the beginning of its value is a group of its own with none.
      expect(linesOf(out['groupsBug'])).toEqual([
        {
          provider: 'Microsoft-Windows-WER-SystemErrorReporting',
          id: 1001,
          level: 'error',
          count: 2,
          days: 1,
          lastAt: d3,
          code: null,
          cut: false,
        },
        {
          provider: 'Microsoft-Windows-WER-SystemErrorReporting',
          id: 1001,
          level: 'error',
          count: 2,
          days: 2,
          lastAt: d2,
          code: '0x0000000a',
          cut: false,
        },
      ]);
      // Only the row that has a stop code reads one.
      expect(linesOf(out['groupsNoCode']).map((line) => line['code'])).toEqual([null]);
      // A provider made to write records with many codes cannot make the reply long: 32 groups, and the rest is one group with no code (c-adv F6: the groups that were over the cap were dropped, and
      // a crash history of 40 records was told as 32 blue screens, as if it were complete).
      const capped = linesOf(out['groupsCapped']);
      expect(capped).toHaveLength(33);
      expect(capped.reduce((sum, line) => sum + (line['count'] as number), 0)).toBe(60);
      expect(capped.filter((line) => line['code'] === null)).toEqual([
        {
          provider: 'Microsoft-Windows-WER-SystemErrorReporting',
          id: 1001,
          level: 'error',
          count: 28,
          days: 1,
          lastAt: d1,
          code: null,
          cut: false,
        },
      ]);
      expect(capped.filter((line) => line['code'] !== null)).toHaveLength(32);
      // A group with no code that is there is the one that the rest is added to (and never a second one of the same id and level), and the days are the days of both.
      const mixed = linesOf(out['groupsMixed']);
      expect(mixed).toHaveLength(32);
      expect(mixed.reduce((sum, line) => sum + (line['count'] as number), 0)).toBe(43);
      expect(mixed.filter((line) => line['code'] === null)).toEqual([
        {
          provider: 'Microsoft-Windows-WER-SystemErrorReporting',
          id: 1001,
          level: 'error',
          count: 12,
          days: 2,
          lastAt: d2,
          code: null,
          cut: false,
        },
      ]);
      // The one query: the log is the System log, the provider, ids and levels are those of the row and of the table, the start is a time and the limit is the one that was given.
      expect(out['readCount']).toBe(2);
      expect(out['readAsked']).toEqual({
        keys: ['Id', 'Level', 'LogName', 'ProviderName', 'StartTime'],
        log: 'System',
        provider: 'Microsoft-Windows-Kernel-Power',
        ids: [41],
        levels: [1, 2, 3],
        start: true,
        max: 50,
      });
      // A provider that wrote none of them gives none (Windows says it as an error that is known by its id), and any other failure is not hidden: the caller tells it by one word.
      expect(out['readNone']).toBe(0);
      expect(out['readDenied']).toBe('denied');
      expect(out['readDeniedCount']).toBe(0);
      // One query for each id, in the order of the row, each for the limit that was given; the records of all of them come back together, as a list that is not unrolled.
      expect(out['perIdAsked']).toEqual(['7/50', '153/50', '11/50']);
      expect(out['perIdCount']).toBe(3);
      expect(out['perIdType']).toMatch(/^List/);
      // The time of the whole script is spent: nothing is asked, and the reason is a time out.
      expect(out['spent']).toBe('timeout');
      expect(out['spentAsked']).toBe(0);
      expect(out['spentCount']).toBe(0);
      // c-cor F1 (P1): the time runs out after the first id: the record that it gave stands, the ids after it are not asked, and the reason is a time out.
      expect(out['midSpent']).toBe('timeout');
      expect(out['midSpentAsked']).toEqual(['7/50']);
      expect(out['midSpentCount']).toBe(1);
      // An id whose query fails is the only id that is lost: the others are asked and give what they have, and the reason is the first failure.
      expect(out['partialStopped']).toBe('denied');
      expect(out['partialAsked']).toEqual(['7/50', '153/50', '11/50', '52/50']);
      expect(out['partialIds']).toEqual([7, 11]);
      expect(out['streamIds']).toEqual([7, 11]);
      expect(out['streamStopped']).toBe('failed');
      expect(out['streamReached']).toEqual([11]);
    },
  },
  {
    name: 'tell what the Service Control Manager says of a service as one word of a closed list (a name in another case, and what it does not say, is not told), and how a service is set to start from its number in the registry (delayed only for an automatic start, and anything else is not told)',
    check: (out) => {
      expect(out['svcStates']).toEqual([
        'Running:running',
        'Stopped:stopped',
        'Paused:paused',
        'StartPending:pending',
        'StopPending:pending',
        'ContinuePending:pending',
        'PausePending:pending',
        // Windows says the words in one case; a word in another is not what it said.
        'running:unknown',
        'stopped:unknown',
        'PAUSED:unknown',
        'startpending:unknown',
        'Exploded:unknown',
        'null:unknown',
      ]);
      expect(out['svcStarts']).toEqual({
        auto: 'auto',
        autoZero: 'auto',
        delayed: 'delayed',
        manual: 'manual',
        manualDelayed: 'manual',
        disabled: 'disabled',
        boot: 'unknown',
        system: 'unknown',
        five: 'unknown',
        text: 'unknown',
        numberAsText: 'disabled',
        none: 'unknown',
      });
    },
  },
  {
    name: 'tell the facts about a service from the Service Control Manager and the key of the service (none for a PC that has no such service, and an error for any other trouble; a start and what it needs only as the key says, a group only when it names one; the key closed), and the name that a record holds as the text at the place that was asked, with no blank at its ends and nothing that is not a name',
    check: (out) => {
      expect(out['svcFactsPlain']).toEqual({
        name: 'Plain',
        display: 'Plain Display',
        state: 'running',
        start: 'delayed',
        needs: ['RpcSs', 'Other'],
        groups: true,
        closed: 1,
      });
      // A start that is manual, a need that is not a list, and a group of nothing but an empty text: no needs, and no group. A service with no key has an unknown start and nothing is closed for it.
      expect(out['svcFactsLate']).toEqual({
        state: 'pending',
        start: 'manual',
        needs: 0,
        groups: false,
        closed: 2,
      });
      expect(out['svcFactsBare']).toEqual({
        state: 'stopped',
        start: 'unknown',
        needs: 0,
        groups: false,
        closed: 2,
      });
      expect(out['svcFactsAbsent']).toBe(true);
      expect(out['svcFactsDenied']).toBe('UnauthorizedAccessException');
      expect(out['svcTokens']).toEqual({
        trim: 'Print Spooler',
        second: 'BITS',
        number: null,
        blank: null,
        long256: 256,
        long257: null,
        missing: null,
      });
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
  {
    name: 'tell an adapter that is a real one of this PC by what it is, and what is no adapter of the PC (a loopback, a tunnel, a virtual switch, a link of a VPN, Bluetooth) as none',
    check: (out) => {
      expect([out['kindWifi'], out['kindEthernet'], out['kindGigabit'], out['kindMobile']]).toEqual(
        ['wifi', 'ethernet', 'ethernet', 'other'],
      );
      // Inside a virtual machine the card that the machine is given is its one real card (a Windows run in Azure found it left out, DO-03; a VMware guest's says no "virtual", c-win 143230 F1).
      expect([out['kindGuest'], out['kindVirtio'], out['kindVmxnet']]).toEqual([
        'ethernet',
        'ethernet',
        'ethernet',
      ]);
      for (const key of [
        'kindLoopback',
        'kindTunnel',
        'kindHyperV',
        'kindVmware',
        'kindTap',
        'kindWifiDirect',
        'kindBluetooth',
        'kindPpp',
        'kindNothing',
      ]) {
        expect(out[key], key).toBeNull();
      }
    },
  },
  {
    name: 'tell an address that a network gave from one that the adapter made up for itself, and from none, and an address that is only of the link, the loopback or zeros is none',
    check: (out) => {
      expect([out['addrAssigned'], out['addrGlobalV6'], out['addrSelfAndV6']]).toEqual([
        'assigned',
        'assigned',
        'assigned',
      ]);
      expect(out['addrSelf']).toBe('self');
      for (const key of ['addrNone', 'addrLinkLocalV6', 'addrZero', 'addrLoopback']) {
        expect(out[key], key).toBe('none');
      }
    },
  },
  {
    name: 'tell a way out from none: a gateway of zeros is none',
    check: (out) => {
      expect(out['gatewayYes']).toBe(true);
      expect([out['gatewayZero'], out['gatewayNone']]).toEqual([false, false]);
    },
  },
  {
    name: 'tell whose name servers an adapter uses: the router, a public service, another, or none (a site-local server that Windows puts on an adapter that has none is no server)',
    check: (out) => {
      expect([out['dnsRouter'], out['dnsRouterAmongOthers']]).toEqual(['router', 'router']);
      expect([out['dnsPublic'], out['dnsPublicV6']]).toEqual(['public', 'public']);
      expect(out['dnsOther']).toBe('other');
      expect([out['dnsNone'], out['dnsSiteLocalOnly']]).toEqual(['none', 'none']);
    },
  },
  {
    name: 'say what Windows says that the PC reaches from its flags: the internet over either version, the local network, or none (connected with no traffic is none)',
    check: (out) => {
      expect([out['verdictInternet'], out['verdictInternetV6'], out['verdictBoth']]).toEqual([
        'internet',
        'internet',
        'internet',
      ]);
      expect([out['verdictLocal'], out['verdictSubnet'], out['verdictLocalV6']]).toEqual([
        'local',
        'local',
        'local',
      ]);
      expect([out['verdictNone'], out['verdictNoTraffic']]).toEqual(['none', 'none']);
    },
  },
  {
    name: 'say whether a proxy is set from the settings of the user: by hand only when it is on and has a server, by a script when an address of one is set, else none',
    check: (out) => {
      expect(out['proxyManual']).toBe('manual');
      expect(out['proxyScript']).toBe('script');
      for (const key of [
        'proxyOffWithServer',
        'proxyNone',
        'proxyEmptyServer',
        'proxyBlankScript',
      ]) {
        expect(out[key], key).toBe('none');
      }
    },
  },
  {
    name: 'say that a PC that does not have what is asked (no registry, no COM) is a PC that does not offer it, and not one that refused',
    check: (out) => {
      expect(out['gapNotSupported']).toBe('unsupported');
    },
  },
  {
    name: 'sum up the answers of a router as how many were asked, how many were lost and how long the middle one took, and say none when none came',
    check: (out) => {
      const sum = (key: string): unknown => JSON.parse(out[key] as string);
      expect(sum('pingSome')).toEqual({ sent: 4, lost: 1, ms: 4 });
      expect(sum('pingAll')).toEqual({ sent: 4, lost: 0, ms: 4 });
      expect(sum('pingNone')).toEqual({ sent: 2, lost: 2, ms: null });
      expect(sum('pingOne')).toEqual({ sent: 1, lost: 0, ms: 7 });
      expect(sum('pingRounded')).toEqual({ sent: 2, lost: 0, ms: 3 });
    },
  },
  {
    name: 'ask through an IPv4 gateway when there is one, and through another when there is no other, and through none when all are zeros',
    check: (out) => {
      expect([out['firstV4'], out['firstV6']]).toEqual(['192.168.1.1', 'fe80::1']);
      expect([out['firstZero'], out['firstNone']]).toEqual([true, true]);
    },
  },
  {
    name: 'look a name up through the resolver, and say that it was found with how long it took, or that it was not, and ask nobody for a name that is too long to be one',
    check: (out) => {
      expect(out['lookupFoundOk']).toBe(true);
      const found = JSON.parse(out['lookupFound'] as string) as { result: string; ms: number };
      expect(found.result).toBe('ok');
      expect(found.ms).toBeGreaterThanOrEqual(0);
      expect(out['lookupLostOk']).toBe(false);
      expect(JSON.parse(out['lookupLost'] as string)).toEqual({ result: 'failed', ms: null });
    },
  },
  {
    name: 'tell the program that a command of a startup entry starts only when that is certain (the file name of a path in quotes, or without blanks, that ends in .exe), and none for what is not',
    check: (out) => {
      expect(out['progs']).toEqual({
        quoted: 'steam',
        quotedArgs: 'Spotify',
        bare: 'SecurityHealthSystray',
        bareArgs: 'Viber',
        // A name in a variable is not expanded: only the file name is used.
        variable: 'OneDrive',
        // Blanks and no quotes: a command that Windows itself tries one way after another is no certainty.
        blanks: null,
        upper: 'FOO',
        slashes: 'zoom',
        unc: 'tool',
        noPath: 'notepad',
        spaceName: 'my app',
        fixtureQuoted: 'Spotify',
        fixtureUnquoted: null,
        leading: 'foo',
        // What follows the closing quote is what the program is given, and is not looked at.
        afterQuote: 'foo',
        doubleExt: 'Spotify.exe',
        blankBeforeExt: 'Spotify ',
        blankAtStart: ' Spotify',
        // A program that starts other programs, a launcher, a browser and a script host say nothing of which program they start.
        cmd: null,
        cmdQuoted: null,
        powershell: null,
        update: null,
        rundll: null,
        browser: null,
        script: null,
        // What is not a program, an open quote, a path that does not end where it should, nothing, and what is too long.
        batch: null,
        backup: null,
        openQuote: null,
        openQuoteExe: null,
        emptyQuotes: null,
        spaceBeforeQuote: null,
        empty: null,
        blank: null,
        nothing: null,
        number: null,
        long: null,
        longName: null,
        longestName: 'a'.repeat(64),
      });
    },
  },
  {
    name: 'tell whether Windows has an entry on from the first byte of its approval: 2 and 6 are on, 3 and 7 are off, no value is on, and any other byte or shape is not known (never on or off)',
    check: (out) => {
      expect(out['states']).toEqual({
        none: 'on',
        two: 'on',
        six: 'on',
        three: 'off',
        seven: 'off',
        zero: 'unknown',
        one: 'unknown',
        four: 'unknown',
        high: 'unknown',
        empty: 'unknown',
        text: 'unknown',
        number: 'unknown',
      });
    },
  },
  {
    name: 'make the fingerprint of a command from its strict UTF-8: a command that is not UTF-8 has none, and no two commands are one (a lone surrogate and the replacement character are not alike)',
    check: (out) => {
      expect(out['fpAbc']).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
      expect(out['fpEmpty']).toBe(
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      );
      expect(out['fpLone']).toBe(true);
      expect(out['fpReplacement']).toBe(true);
    },
  },
  {
    name: 'say how an entry was approved only when it is on: "none" or its twelve bytes, whatever the case of its name, and nothing for one that is off, not known, of another length, or not bytes',
    check: (out) => {
      expect(out['priorNone']).toBe('none');
      expect(out['priorTwo']).toBe('020a0b0c0000000000000000');
      expect(out['priorSix']).toBe('060000000000000000000000');
      for (const key of ['priorOff', 'priorUnknown', 'priorShort', 'priorMarker', 'priorNull']) {
        expect(out[key], key).toBe(true);
      }
    },
  },
  {
    name: 'write the twelve bytes that Task Manager writes to turn an entry off: 03, the flags of the approval as it was, and the moment, as the time of Windows',
    check: (out, now) => {
      expect([out['offType'], out['offLength']]).toEqual(['Byte[]', 12]);
      expect(out['offHead']).toBe('03000000');
      expect(out['offKept']).toBe('030a0b0c');
      expect(Math.abs(Number(out['offUnixMs']) - now)).toBeLessThan(120_000);
    },
  },
  {
    name: 'say that Windows did not allow it for a refusal by security as well as for one of access',
    check: (out) => {
      expect(out['gapSecurity']).toBe('denied');
    },
  },
  {
    name: 'list the files of a Startup folder by name, without desktop.ini and without a folder, the first few when asked for few, none for a folder that is not there, and as not read one that Windows has no path for',
    check: (out) => {
      expect(out['folderType']).toMatch(/^List/);
      expect(out['folder']).toEqual(['A.url', 'b.lnk', 'c.exe', 'Z.lnk']);
      expect(out['folderCapped']).toEqual(['A.url', 'b.lnk']);
      expect([out['folderMissing'], out['folderNoPath']]).toEqual([0, 'failed']);
    },
  },
  {
    name: 'look into a Startup folder only when it is written with a drive letter, is on the drive of Windows and has no link in its path, asking about the parts of its path one by one from the drive down and never about a part below a link',
    check: (out) => {
      const root = 'C:\\Users\\ana';
      expect(out['gPlain']).toEqual({
        says: true,
        asked: [
          'C:\\Users',
          root,
          `${root}\\AppData`,
          `${root}\\AppData\\Roaming`,
          `${root}\\AppData\\Roaming\\Startup`,
        ],
      });
      // The letter of the drive is the same whatever its case, and a part that is written twice or last is no other part.
      expect(out['gLowerDrive']).toEqual({ says: true, asked: ['c:\\Users', 'c:\\Users\\ana'] });
      expect(out['gTrailing']).toEqual({ says: true, asked: ['C:\\Users', root] });
      // A part that is not there ends the walk: nothing is protected where there is nothing, and the listing says that the folder is not there (whether Windows says that the file or that the
      // folder was not found).
      expect(out['gMissing']).toEqual({ says: true, asked: ['C:\\Users', 'C:\\Users\\Missing'] });
      expect(out['gGone']).toEqual({ says: true, asked: ['C:\\Users', 'C:\\Users\\Gone'] });
      // A link ends it too, and nothing below it is asked.
      expect(out['gLinkMiddle']).toEqual({
        says: false,
        asked: ['C:\\Users', root, `${root}\\Link`],
      });
      expect(out['gLinkLeaf']).toEqual({
        says: false,
        asked: ['C:\\Users', root, `${root}\\StartupLink`],
      });
    },
  },
  {
    name: 'ask nothing at all of a share, of a drive that is not the one of Windows, of a path that is not written in full and of a name that leads somewhere else: it is not looked at, and no connection can be made',
    check: (out) => {
      for (const key of [
        'gShare',
        'gExtendedShare',
        'gExtendedLocal',
        'gDevice',
        'gMapped',
        'gDots',
        'gDot',
        'gBlankPart',
        'gStream',
        'gRelative',
        'gRooted',
        'gDriveRelative',
        'gSlashes',
        // A slash is a separator for Windows as much as a backslash is: a part that holds one is two parts, of which the first would be walked through before it is asked about.
        'gSlashInside',
        'gEmpty',
      ]) {
        expect(out[key], key).toEqual({ says: false, asked: [] });
      }
    },
  },
  {
    name: 'refuse to list a Startup folder that is not looked at, with the word that says so and in no word of its path, having asked nothing',
    check: (out) => {
      expect(out['shareListed']).toBe('declined');
      expect(String(out['shareListedMessage'])).not.toMatch(/server|share|Startup|\\/i);
      expect(out['shareListedAsked']).toBe(0);
    },
  },
];

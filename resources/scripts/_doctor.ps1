# Helpers shared by the scripts of the PC doctor (doctor-health, doctor-programs, doctor-close). Dot-source it after _common.ps1.
#
# Keep it ASCII-only (Windows PowerShell 5.1 reads a file without a byte order mark in the ANSI code page) and free of what only PowerShell 7 has (no ternary, no
# "&&", no "??"): the app runs it in Windows PowerShell 5.1, and the tests run the parts that do not need Windows in PowerShell 7.
#
# What a script of the doctor says is numbers and, for what it could not read, one word of a closed list (see Get-GapCode). It never prints the text of an error:
# the text of an error can hold a path, a name or a user, and what the doctor shows or tells a model is made of fixed words and numbers.

$script:Epoch = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)

# A whole number as JSON, or null.
function ConvertTo-JsonInt {
  param($Value)
  if ($null -eq $Value) { return 'null' }
  return ([long][math]::Round([double]$Value)).ToString([System.Globalization.CultureInfo]::InvariantCulture)
}

# A number with at most two decimals, written with a point whatever the language of the PC is. NaN and infinity are no numbers in JSON: they are null.
function ConvertTo-JsonDouble {
  param($Value)
  if ($null -eq $Value) { return 'null' }
  $number = [double]$Value
  if ([double]::IsNaN($number) -or [double]::IsInfinity($number)) { return 'null' }
  return [math]::Round($number, 2).ToString('0.##', [System.Globalization.CultureInfo]::InvariantCulture)
}

# true, false or null (a thing that could not be told is not false).
function ConvertTo-JsonNullableBool {
  param($Value)
  if ($null -eq $Value) { return 'null' }
  return ConvertTo-JsonBool ([bool]$Value)
}

# The word for what a management (WMI) error is called: access refused, or a class or a provider that this PC does not have. Anything else is "failed".
function Get-WmiGapCode {
  param([string]$ErrorCode)
  if ($ErrorCode -eq 'AccessDenied') { return 'denied' }
  if ($ErrorCode -eq 'InvalidClass' -or $ErrorCode -eq 'InvalidNamespace' -or $ErrorCode -eq 'NotFound' -or $ErrorCode -eq 'ProviderLoadFailure' -or $ErrorCode -eq 'InvalidQuery') {
    return 'unavailable'
  }
  return 'failed'
}

# Why something could not be read, as one word: denied (Windows did not allow it), unavailable (this PC does not have what is asked: a class of WMI that is
# missing or broken), declined (a folder that was not looked at, because it is not a plain folder of this PC: see Test-LocalFolder), timeout, or failed. The exceptions are told by the name of
# their type, so that this runs where the types of Windows are not.
function Get-GapCode {
  param($Exception)
  $current = $Exception
  $depth = 0
  while ($null -ne $current -and $depth -lt 6) {
    $type = $current.GetType().FullName
    if ($type -eq 'System.InvalidOperationException' -and $current.Message -ceq $script:DeclinedMessage) { return 'declined' }
    if ($type -eq 'System.UnauthorizedAccessException' -or $type -eq 'System.Security.SecurityException') { return 'denied' }
    if ($type -eq 'System.ComponentModel.Win32Exception' -and $current.NativeErrorCode -eq 5) { return 'denied' }
    if ($type -eq 'System.TimeoutException') { return 'timeout' }
    # A PC that does not have what is asked (there is no registry or no COM where this runs) is not a PC that refused.
    if ($type -eq 'System.PlatformNotSupportedException' -or $type -eq 'System.NotSupportedException') { return 'unsupported' }
    if ($type -eq 'System.Management.ManagementException') {
      $word = Get-WmiGapCode ([string]$current.ErrorCode)
      if ($word -ne 'failed') { return $word }
    }
    $current = $current.InnerException
    $depth++
  }
  return 'failed'
}

function New-Gaps {
  return , [System.Collections.Generic.List[string]]::new()
}

# `$Part` and `$Code` are words of the closed lists of the doctor (see src/shared/hive/doctor/readings.ts): they are written as they are.
function Add-Gap {
  param($Gaps, [string]$Part, [string]$Code)
  $Gaps.Add('{"part":"' + $Part + '","code":"' + $Code + '"}')
}

function ConvertTo-GapsJson {
  param($Gaps)
  return '[' + [string]::Join(',', $Gaps) + ']'
}

# The rows of a WMI query, as an array (an empty one when there is none). A class that is not there, or one that is refused, is an exception that the caller
# turns into a gap.
function Get-Rows {
  param([string]$Query, [string]$Scope = 'root\cimv2')
  $searcher = [System.Management.ManagementObjectSearcher]::new($Scope, $Query)
  try {
    $searcher.Options.Rewindable = $false
    $searcher.Options.ReturnImmediately = $true
    $rows = [System.Collections.Generic.List[object]]::new()
    foreach ($row in $searcher.Get()) { $rows.Add($row) }
    return , $rows.ToArray()
  } finally {
    $searcher.Dispose()
  }
}

# The moment now, as epoch milliseconds.
function Get-NowMs {
  return [long][math]::Floor(([DateTime]::UtcNow - $script:Epoch).TotalMilliseconds)
}

# When a process began, as epoch milliseconds: the same number in every script that names a process, so that what one measured is what another is asked to close.
# Null when Windows will not say (a process that runs with more rights than this one).
function Get-StartMs {
  param($Process)
  try {
    $started = $Process.StartTime.ToUniversalTime()
    return [long][math]::Floor(($started - $script:Epoch).TotalMilliseconds)
  } catch {
    return $null
  }
}

# The name of the program of a process id, or $null when it has ended or began after `$Since` (epoch milliseconds): then it is another one that was given the id.
function Get-ProgramOf {
  param([int]$Id, [long]$Since)
  try { $process = [System.Diagnostics.Process]::GetProcessById($Id) } catch { return $null }
  try {
    $began = Get-StartMs $process
    if ($null -ne $began -and $began -gt $Since) { return $null }
    return $process.ProcessName
  } catch {
    return $null
  } finally {
    $process.Dispose()
  }
}

# Whether a process began at the moment that it was measured at, in epoch milliseconds. A moment that was read twice may differ by one millisecond (Windows says it to
# the tenth of a microsecond and it is rounded down: the same moment, written twice, is the same to within one), and a process that began at another moment than that
# is another process, whatever its id. A moment that is not known (Get-StartMs gave null) is no moment that was measured.
function Test-SameMoment {
  param($Start, $Measured)
  if ($null -eq $Start -or $null -eq $Measured) { return $false }
  return [math]::Abs([long]$Start - [long]$Measured) -le 1
}

# Whether this is Windows: the code that holds a process by a handle of its own is Windows', and anywhere else the Process object has to do.
function Test-WindowsHere {
  return [System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT
}

# What it takes to hold a process by a handle of its own. The handle is opened with the least rights that will do (to read who the process is and to wait for it: no right to read its
# memory, to change it or to end it), so that every process that can be read at all can be held, which a Process object's own Handle (all rights) cannot promise. C# 5 only (Windows
# PowerShell compiler).
$script:PinSource = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

namespace Beekeeper
{
    public static class DoctorPin
    {
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint processId);

        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr handle);

        private const uint QueryLimitedInformation = 0x1000;
        private const uint Synchronize = 0x100000;

        // A handle to the process with this id, kept open until Release: Windows gives the id to another program only when no handle to the process that had it is open. Throws what
        // Windows said (a Win32Exception: access refused for a program that runs with more rights, a wrong parameter for an id that is no process any more) when it cannot be had.
        public static IntPtr Hold(uint processId)
        {
            IntPtr handle = OpenProcess(QueryLimitedInformation | Synchronize, false, processId);
            if (handle == IntPtr.Zero) { throw new Win32Exception(Marshal.GetLastWin32Error()); }
            return handle;
        }

        public static void Release(IntPtr handle)
        {
            if (handle != IntPtr.Zero) { CloseHandle(handle); }
        }
    }
}
'@

# Makes the code that holds a process available (compiled once and cached, as the window helper is). Nothing on a PC that is not Windows.
function Import-DoctorPin {
  param([string]$CacheDir = '')
  if (Test-WindowsHere) {
    Import-CachedType -Name 'BeekeeperDoctorPin' -Source $script:PinSource -CacheDir $CacheDir
  }
}

# The handles that were taken by Get-HeldTarget and are still held: they are let go by Remove-Pins, and by the end of the script whatever happens.
$script:Pins = [System.Collections.Generic.List[object]]::new()

# A handle that is let go. Not being able to is no matter: it ends with the script.
function Close-ProcessHandle {
  param($Handle)
  if (Test-WindowsHere) {
    try { [Beekeeper.DoctorPin]::Release($Handle) } catch { }
  }
}

function Remove-Pins {
  foreach ($pin in $script:Pins) { Close-ProcessHandle $pin }
  $script:Pins.Clear()
}

# A handle to a process that stays open until it is let go. On Windows it is opened by Import-DoctorPin's code, with the least rights that will do, and a refusal is an exception;
# anywhere else it is the handle that the Process object keeps, which reads as nothing when it cannot be had (a property whose getter fails may do that): what comes back is checked
# by the one that asks (see Get-HeldTarget), and no handle is no hold.
function Get-ProcessHandle {
  param($Process)
  if (Test-WindowsHere) { return [Beekeeper.DoctorPin]::Hold([uint32]$Process.Id) }
  return $Process.Handle
}

# Takes hold of a process that was found by its id, and says whether it is the one that was measured: "held" (it is, and this script holds it by a handle of its own until Remove-Pins),
# "denied" (it is, but Windows will not let this script hold it, as one that runs with more rights: nothing may be done to it) or "gone" (it is not: it has ended, or its id belongs
# to another program now). The handle is opened FIRST and the process is read after it. Windows gives an id to another program only when no handle to the process that had it is open any
# more, so what is read next is of the one process that the handle is, and what is done to it later (its windows asked to close, the process ended, its end waited for) is done to that
# one: the id cannot go to another program between the check and the act. A Process object that is only asked for its name or its start opens a handle for the moment of the question and
# closes it again, and holds nothing between two questions. A handle that was not given (an exception, nothing, or zero) is no hold: the process is read all the same, to tell the one
# that was measured from another, and is left alone.
function Get-HeldTarget {
  param($Process, [long]$Start, [string]$Name)
  $handle = $null
  $held = $false
  try {
    $handle = Get-ProcessHandle $Process
    $held = ($null -ne $handle) -and ($handle.ToInt64() -ne 0)
  } catch {
    # One that has ended is gone. One that Windows will not open for this script may still be the one that was measured: it is read, and left alone.
    if ((Get-GapCode $_.Exception) -ne 'denied') { return 'gone' }
  }
  $began = Get-StartMs $Process
  if (-not ((Test-SameMoment $began $Start) -and ($Process.ProcessName -eq $Name))) {
    if ($held) { Close-ProcessHandle $handle }
    return 'gone'
  }
  if (-not $held) { return 'denied' }
  $script:Pins.Add($handle)
  return 'held'
}

# Text that came as hexadecimal digits (a name: so that nothing in it is read as a part of the command line), two digits for each byte of its UTF-8. Null when it is
# not that.
function ConvertFrom-HexText {
  param([string]$Hex)
  if ($Hex.Length -eq 0 -or ($Hex.Length % 2) -ne 0 -or -not [System.Text.RegularExpressions.Regex]::IsMatch($Hex, '^[0-9a-f]+$')) { return $null }
  try {
    $bytes = New-Object 'byte[]' ([int]($Hex.Length / 2))
    for ($i = 0; $i -lt $bytes.Length; $i++) {
      $bytes[$i] = [System.Convert]::ToByte($Hex.Substring($i * 2, 2), 16)
    }
    return [System.Text.UTF8Encoding]::new($false, $true).GetString($bytes)
  } catch {
    return $null
  }
}

# ---- The network (doctor-network) -------------------------------------------------------------------------------------------------------------------------------------
# What these say is a word of a closed list: the name of an adapter, the name of a network, an address, the name of a server and the text of a proxy setting are read
# to be told apart and are never printed.

# What kind of connection a network adapter makes, from the name of its type (System.Net.NetworkInformation.NetworkInterfaceType) and its description: "wifi", "ethernet",
# "other" (a mobile modem), or $null for what is no real adapter of this PC (a loopback, a tunnel, a virtual switch, a Bluetooth link, a link of a VPN). The card of a virtual
# machine ("Microsoft Hyper-V Network Adapter", in Hyper-V and Azure, or "vmxnet3 Ethernet Adapter" in VMware) is its one real card: the host's virtual switches say "virtual" (or "vEthernet").
function Get-AdapterKind {
  param([string]$Type, [string]$Description)
  if ([System.Text.RegularExpressions.Regex]::IsMatch($Description, 'virtual|virtualbox|vethernet|tap-windows|\btap\b|tunnel|wintun|wireguard|vpn|bluetooth|loopback|npcap|pseudo|miniport|teredo|isatap|6to4|docker|wsl', 'IgnoreCase')) { return $null }
  if ($Type -eq 'Wireless80211') { return 'wifi' }
  if ($Type -eq 'Ethernet' -or $Type -eq 'GigabitEthernet' -or $Type -eq 'FastEthernetT' -or $Type -eq 'FastEthernetFx' -or $Type -eq 'Ethernet3Megabit') { return 'ethernet' }
  if ($Type -eq 'Wwanpp' -or $Type -eq 'Wwanpp2' -or $Type -eq 'Wman') { return 'other' }
  return $null
}

# Whether an adapter has an address that a network gave it ("assigned"), only one that it made up for itself because no network gave it one ("self": 169.254.x.x), or none.
# An address of the link alone (fe80::), of the loopback, or one that is all zeros is no address of a network.
function Get-AddressState {
  param($Addresses)
  $self = $false
  foreach ($address in $Addresses) {
    $bytes = $address.GetAddressBytes()
    if ($bytes.Length -eq 4) {
      if ($bytes[0] -eq 0 -or $bytes[0] -eq 127) { continue }
      if ($bytes[0] -eq 169 -and $bytes[1] -eq 254) { $self = $true; continue }
      return 'assigned'
    }
    if ($bytes.Length -eq 16) {
      if ($address.IsIPv6LinkLocal -or $address.IsIPv6SiteLocal -or $address.IsIPv6Multicast -or [System.Net.IPAddress]::IsLoopback($address) -or $address.Equals([System.Net.IPAddress]::IPv6Any)) { continue }
      return 'assigned'
    }
  }
  if ($self) { return 'self' }
  return 'none'
}

# Whether an adapter has a way out of its own network: one of its gateways is an address that is not all zeros.
function Test-HasGateway {
  param($Gateways)
  foreach ($gateway in $Gateways) {
    foreach ($byte in $gateway.GetAddressBytes()) {
      if ($byte -ne 0) { return $true }
    }
  }
  return $false
}

# The servers that a public service runs for anyone: they say "public" and not "other". The list is short on purpose; a server that is not on it is "other".
$script:PublicDnsServers = @(
  '8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9', '149.112.112.112', '208.67.222.222', '208.67.220.220', '94.140.14.14', '94.140.15.15',
  '2001:4860:4860::8888', '2001:4860:4860::8844', '2606:4700:4700::1111', '2606:4700:4700::1001', '2620:fe::fe', '2620:fe::9'
)

# Whose name servers an adapter uses: "router" (one of them is one of its own gateways: the usual), "public", "other" or "none". Windows puts the site-local servers
# (fec0:0:0:ffff::1) on an adapter that has none of its own: they are no servers.
function Get-DnsKind {
  param($Servers, $Gateways)
  $count = 0
  $public = $false
  foreach ($server in $Servers) {
    if ($server.AddressFamily -eq 'InterNetworkV6' -and $server.IsIPv6SiteLocal) { continue }
    $count++
    foreach ($gateway in $Gateways) {
      if ($server.Equals($gateway)) { return 'router' }
    }
    if ($script:PublicDnsServers -contains $server.ToString()) { $public = $true }
  }
  if ($count -eq 0) { return 'none' }
  if ($public) { return 'public' }
  return 'other'
}

# What Windows says that a connection reaches, from the flags of INetworkListManager.GetConnectivity (NLM_CONNECTIVITY): "internet" (IPv4 0x40, IPv6 0x400), "local" (the
# subnet or the local network of either: 0x10, 0x20, 0x100, 0x200) or "none" (not connected, or connected with no traffic).
function ConvertTo-ConnectivityWord {
  param([int]$Flags)
  if (($Flags -band 0x440) -ne 0) { return 'internet' }
  if (($Flags -band 0x330) -ne 0) { return 'local' }
  return 'none'
}

# Whether the programs of this user go through a proxy, from the values of the Internet Settings of the user: "manual" (a proxy server that was set by hand, and is on),
# "script" (an address of a script of configuration is set), or "none". What the server is called is not read into the answer.
function ConvertTo-ProxyWord {
  param($Enabled, $Server, $ConfigUrl)
  if ($null -ne $Enabled -and [long]$Enabled -ne 0 -and $Server -is [string] -and $Server.Trim().Length -gt 0) { return 'manual' }
  if ($ConfigUrl -is [string] -and $ConfigUrl.Trim().Length -gt 0) { return 'script' }
  return 'none'
}

# The first gateway that is a way out, as an address to ask: an IPv4 one when there is one (an address of the link of IPv6 needs the number of its adapter, and has it only when it
# was read with it), then any, and $null when there is none (all zeros is none).
function Get-FirstGateway {
  param($Gateways)
  $found = $null
  foreach ($gateway in $Gateways) {
    $used = $false
    foreach ($byte in $gateway.GetAddressBytes()) {
      if ($byte -ne 0) { $used = $true }
    }
    if (-not $used) { continue }
    if ($gateway.AddressFamily -eq 'InterNetwork') { return $gateway }
    if ($null -eq $found) { $found = $gateway }
  }
  return $found
}

# The router of the way that Windows uses to the address (the default route when it was not found or is no IPv4 address), among the gateways of the adapters that are up with an address
# that a network gave them, by the number of the interface (c-cor 170352 F2). $null when the way goes through none of them (a VPN) or cannot be told: a router is never guessed. A helper
# that cannot be loaded throws.
function Get-RouterOfRoute {
  param([string]$V4, $Gateways, [string]$CacheDir = '')
  $destination = if ($V4) { $V4 } else { '0.0.0.0' }
  $index = Get-BestInterfaceIndex $destination $CacheDir
  if ($null -eq $index -or -not $Gateways.ContainsKey([int]$index)) { return $null }
  return $Gateways[[int]$index]
}

$script:RouteSource = @'
using System.Runtime.InteropServices;
namespace Beekeeper {
  public static class DoctorRoute {
    [DllImport("iphlpapi.dll")] public static extern int GetBestInterface(uint destination, out uint index);
  }
}
'@

# The interface that the routing table of Windows names for an IPv4 address (GetBestInterface: a look in the table, nothing is sent), or $null. The helper is compiled once and kept, as
# the others are; one that cannot be loaded throws, so that the check can say that the router was not asked (c-win 143230 F4).
function Get-BestInterfaceIndex {
  param([string]$Address, [string]$CacheDir = '')
  if (-not (Test-WindowsHere)) { return $null }
  if (-not ('Beekeeper.DoctorRoute' -as [type])) {
    Import-CachedType -Name 'BeekeeperDoctorRoute' -Source $script:RouteSource -CacheDir $CacheDir
  }
  try {
    # The address is given in the order of the network, as the bytes of an address are.
    $destination = [System.BitConverter]::ToUInt32([System.Net.IPAddress]::Parse($Address).GetAddressBytes(), 0)
    $index = [uint32]0
    if ([Beekeeper.DoctorRoute]::GetBestInterface($destination, [ref]$index) -ne 0) { return $null }
    return [int]$index
  } catch {
    return $null
  }
}

# ---- The internet checks (doctor-network -Probe 1) --------------------------------------------------------------------------------------------------------------------------
# They ask the router of this PC and ONE address of the internet: the one that Windows itself asks to tell whether it is online. Nothing of the user is in what they ask, and what
# they print is a word of a closed list and numbers: not an address that answered, not a page. They are made only when the script is called with -Probe 1, which the doctor does
# only when the user has switched the internet checks on.

$script:ProbeHost = 'www.msftconnecttest.com'
$script:ProbeUrl = 'http://www.msftconnecttest.com/connecttest.txt'
$script:ProbePage = 'Microsoft Connect Test'
$script:ProbeAgent = 'Beekeeper PC doctor (connection check)'

# How a router answered when it was asked a few times: how many times, how many it did not answer, and how long the middle answer took ($null when none came).
# `$Times` is the time of each answer in milliseconds, and $null for one that did not come.
function Get-PingSummary {
  param($Times)
  $sent = 0
  $heard = [System.Collections.Generic.List[double]]::new()
  foreach ($time in $Times) {
    $sent++
    if ($null -ne $time) { $heard.Add([double]$time) }
  }
  $middle = 'null'
  if ($heard.Count -gt 0) {
    $heard.Sort()
    $middle = ConvertTo-JsonInt $heard[[int][math]::Floor(($heard.Count - 1) / 2)]
  }
  return '{"sent":' + $sent + ',"lost":' + ($sent - $heard.Count) + ',"ms":' + $middle + '}'
}

# Asks an address to answer, a few times one after the other, and says how it went. An answer that does not come in time, or a failure of the ask, is an answer that did not come.
function Invoke-PingProbe {
  param($Address, [int]$Count = 4, [int]$TimeoutMs = 1000)
  $ping = [System.Net.NetworkInformation.Ping]::new()
  $times = [System.Collections.Generic.List[object]]::new()
  try {
    for ($i = 0; $i -lt $Count; $i++) {
      $time = $null
      try {
        $reply = $ping.Send($Address, $TimeoutMs)
        if ([string]$reply.Status -eq 'Success') { $time = $reply.RoundtripTime }
      } catch {
        $time = $null
      }
      $times.Add($time)
    }
  } finally {
    $ping.Dispose()
  }
  return Get-PingSummary $times
}

# Looks a name up as a program does, through the resolver of this PC. `Ok` is whether it was found, and `Json` how it went: found (with how long it took), not found, or too long.
function Invoke-DnsProbe {
  param([string]$Name, [int]$TimeoutMs = 5000)
  $watch = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    $task = [System.Net.Dns]::GetHostAddressesAsync($Name)
    if (-not $task.Wait($TimeoutMs)) { return @{ Ok = $false; Json = '{"result":"timeout","ms":null}' } }
    if ($task.Result.Length -eq 0) { return @{ Ok = $false; Json = '{"result":"failed","ms":null}' } }
    $v4 = @($task.Result | Where-Object { [string]$_.AddressFamily -eq 'InterNetwork' })
    $found = @{ Ok = $true; Json = '{"result":"ok","ms":' + (ConvertTo-JsonInt $watch.ElapsedMilliseconds) + '}'; V4 = $null }
    if ($v4.Length -gt 0) { $found.V4 = $v4[0].ToString() }
    return $found
  } catch {
    return @{ Ok = $false; Json = '{"result":"failed","ms":null}' }
  }
}

# Fetches a small page and says what it was: the page that was expected ("ok"), another page, a redirect or "network authentication required" (511) ("portal": what a sign-in page of a
# public network does), an address that could not be reached or answered with an error ("failed"), or "timeout". It follows no redirect, sends no credentials and no cookie, reads at
# most 256 bytes, and prints no part of the page. `$TimeoutMs` is for the whole of it, headers and body (c-cor 170352 F1). `$HostName` is the name to ask by when the address of the
# URL is a number.
function Invoke-WebProbe {
  param([string]$Url, [string]$Expected, [int]$TimeoutMs = 5000, [string]$HostName = '')
  $watch = [System.Diagnostics.Stopwatch]::StartNew()
  $response = $null
  $request = $null
  $late = '{"result":"timeout","ms":null}'
  try {
    $request = [System.Net.HttpWebRequest]::Create($Url)
    $request.Method = 'GET'
    $request.AllowAutoRedirect = $false
    $request.Timeout = $TimeoutMs
    $request.ReadWriteTimeout = $TimeoutMs
    $request.KeepAlive = $false
    $request.UserAgent = $script:ProbeAgent
    $request.UseDefaultCredentials = $false
    $request.Credentials = $null
    if ($HostName) { $request.Host = $HostName }
    $task = $request.GetResponseAsync()
    if (-not $task.Wait([math]::Max(1, $TimeoutMs - [int]$watch.ElapsedMilliseconds))) {
      $request.Abort()
      return $late
    }
    $response = $task.Result
    $code = [int]$response.StatusCode
    $took = ConvertTo-JsonInt $watch.ElapsedMilliseconds
    if (($code -ge 300 -and $code -lt 400) -or $code -eq 511) { return '{"result":"portal","ms":' + $took + '}' }
    if ($code -ne 200) { return '{"result":"failed","ms":null}' }
    $stream = $response.GetResponseStream()
    $buffer = New-Object 'byte[]' 256
    $total = 0
    while ($total -lt 256) {
      $reading = $stream.ReadAsync($buffer, $total, 256 - $total)
      if (-not $reading.Wait([math]::Max(1, $TimeoutMs - [int]$watch.ElapsedMilliseconds))) {
        $request.Abort()
        return $late
      }
      $read = $reading.Result
      if ($read -le 0) { break }
      $total += $read
    }
    $page = [System.Text.Encoding]::ASCII.GetString($buffer, 0, $total)
    if ($total -lt 256 -and $page -ceq $Expected) { return '{"result":"ok","ms":' + (ConvertTo-JsonInt $watch.ElapsedMilliseconds) + '}' }
    return '{"result":"portal","ms":' + (ConvertTo-JsonInt $watch.ElapsedMilliseconds) + '}'
  } catch {
    $inner = $_.Exception
    while ($null -ne $inner.InnerException -and $inner -isnot [System.Net.WebException]) { $inner = $inner.InnerException }
    if ($inner -is [System.Net.WebException]) {
      if ([string]$inner.Status -eq 'Timeout') { return $late }
      if ($null -ne $inner.Response) {
        $code = [int]$inner.Response.StatusCode
        if (($code -ge 300 -and $code -lt 400) -or $code -eq 511) { return '{"result":"portal","ms":' + (ConvertTo-JsonInt $watch.ElapsedMilliseconds) + '}' }
      }
    }
    return '{"result":"failed","ms":null}'
  } finally {
    if ($null -ne $response) { $response.Close() }
  }
}

# Whether the URL is asked without a proxy, as far as can be told.
function Test-NoProxy {
  param([string]$Url)
  try { return [System.Net.WebRequest]::DefaultWebProxy.IsBypassed([System.Uri]$Url) } catch { return $false }
}

# The page that did not come by its name, asked by the IPv4 address that the name was found at (c-win 192342 F3: .NET can wait out a broken IPv6 route and never try IPv4). Only
# without a proxy (a proxy may refuse a number), and only an answer that the page came, or that another one did, is taken from it.
function Get-PageByAddress {
  param([string]$Fetch, [string]$V4)
  if ($Fetch -match '"result":"(ok|portal)"' -or -not $V4 -or -not (Test-NoProxy $script:ProbeUrl)) { return $Fetch }
  $again = Invoke-WebProbe $script:ProbeUrl.Replace($script:ProbeHost, $V4) $script:ProbePage 5000 $script:ProbeHost
  if ($again -match '"result":"(ok|portal)"') { return $again }
  return $Fetch
}

# ---- The System log (doctor-events) -----------------------------------------------------------------------------------------------------------------------------------------
# What the doctor counts in the System log of Windows: records of a short list of providers and ids that is written in doctor-events.ps1 (and held to the one in
# src/shared/hive/doctor/events.ts by a test). The text of a record is never read, never rendered and never printed: only how many there are, on how many days, when the newest was
# written and, for a blue screen, the hex code at the beginning of its first value. What a record says is data that someone else wrote.

# The level of a record as the word of the doctor: 1 is critical, 2 an error, 3 a warning. Information, verbose and what is no level at all give no word, and are never counted.
function ConvertTo-LevelWord {
  param($Level)
  $number = 0
  try { $number = [int]$Level } catch { return $null }
  if ($number -eq 1) { return 'critical' }
  if ($number -eq 2) { return 'error' }
  if ($number -eq 3) { return 'warning' }
  return $null
}

# The stop code of a blue screen: the "0x" and the one to eight hex digits at the very beginning of the first value of the record, written with eight digits and in lower case. A
# value that does not begin with one (or has more digits than a code can) gives null: the rest of the value (the parameters of the bug check) is never looked at.
function Get-StopCodeOf {
  param($Record)
  $first = $null
  try { $first = $Record.Properties[0].Value } catch { return $null }
  if ($null -eq $first) { return $null }
  $found = [System.Text.RegularExpressions.Regex]::Match([string]$first, '^\s*(0x[0-9a-fA-F]{1,8})(?![0-9a-zA-Z])')
  if (-not $found.Success) { return $null }
  return '0x' + $found.Groups[1].Value.Substring(2).ToLowerInvariant().PadLeft(8, '0')
}

# The most groups that one provider may give (apart from the group with no code that takes the rest of them, see Get-EventGroups): a provider that is made to write records of many ids or
# codes cannot make the reply long.
$script:MaxGroupsPerProvider = 32

# What the records of ONE provider come to, as one line of JSON for each id, level and (for the provider that has one) stop code: how many records, on how many different days of
# this PC, when the newest was written, and whether the query that made them reached its limit. `$Watch` is a row of the table of doctor-events.ps1: @{ Provider; Ids; StopCodeId }.
# The log is asked once for each id of a row (see Read-WatchedEvents), so the limit `$Max` is for each id: an id that has as many records as the limit has been cut (the older ones were
# not given), and another id of the same row, that has fewer, has not. A record of an id that is not in the row, of a level that is no level, or with no time, is not counted. The lines
# are returned as a list (never unrolled), the largest group first.
function Get-EventGroups {
  param($Watch, $Records, [int]$Max)
  $groups = @{}
  $returned = @{}
  foreach ($record in $Records) {
    $id = 0
    try { $id = [int]$record.Id } catch { continue }
    if ($Watch.Ids -notcontains $id) { continue }
    # What the log gave for this id, whatever the level and the time of the record: it is what the limit was asked of.
    $returned[[string]$id] = [int]$returned[[string]$id] + 1
    $level = ConvertTo-LevelWord $record.Level
    if ($null -eq $level) { continue }
    $when = $null
    try { $when = $record.TimeCreated } catch { continue }
    if ($when -isnot [DateTime]) { continue }
    $code = $null
    if ($null -ne $Watch.StopCodeId -and $id -eq [int]$Watch.StopCodeId) { $code = Get-StopCodeOf $record }
    $ms = [long][math]::Floor(($when.ToUniversalTime() - $script:Epoch).TotalMilliseconds)
    $key = [string]$id + '|' + $level + '|' + [string]$code
    if (-not $groups.ContainsKey($key)) {
      # Not a hashtable with a key called "Count": a hashtable gives its own number of entries for that name in some versions of PowerShell.
      $groups[$key] = [pscustomobject]@{ Id = $id; Level = $level; Code = $code; Total = 0; Seen = @{}; Newest = [long]0 }
    }
    $group = $groups[$key]
    $group.Total = [int]$group.Total + 1
    $group.Seen[$when.ToString('yyyyMMdd', [System.Globalization.CultureInfo]::InvariantCulture)] = $true
    if ($ms -gt [long]$group.Newest) { $group.Newest = $ms }
  }
  $lines = [System.Collections.Generic.List[string]]::new()
  $ordered = @($groups.Values | Sort-Object -Property @{ Expression = { $_.Total }; Descending = $true }, @{ Expression = { $_.Id } }, @{ Expression = { $_.Level } }, @{ Expression = { [string]$_.Code } })
  $kept = @($ordered | Select-Object -First $script:MaxGroupsPerProvider)
  if ($ordered.Count -gt $kept.Count) {
    # What the cap leaves out is not dropped (a crash history with many codes would be told as a smaller one, and as a whole): it is added to the group of the same id and level that has no
    # code, which is made when there is none, so that the records are all counted and the codes of the smaller groups are not told.
    $rest = @{}
    foreach ($group in $kept) { if ($null -eq $group.Code) { $rest[[string]$group.Id + '|' + [string]$group.Level] = $group } }
    foreach ($group in @($ordered | Select-Object -Skip $script:MaxGroupsPerProvider)) {
      $key = [string]$group.Id + '|' + [string]$group.Level
      if (-not $rest.ContainsKey($key)) {
        $rest[$key] = [pscustomobject]@{ Id = $group.Id; Level = $group.Level; Code = $null; Total = 0; Seen = @{}; Newest = [long]0 }
        $kept += $rest[$key]
      }
      $into = $rest[$key]
      $into.Total = [int]$into.Total + [int]$group.Total
      foreach ($day in $group.Seen.Keys) { $into.Seen[$day] = $true }
      if ([long]$group.Newest -gt [long]$into.Newest) { $into.Newest = [long]$group.Newest }
    }
  }
  foreach ($group in $kept) {
    $codeJson = 'null'
    if ($null -ne $group.Code) { $codeJson = '"' + $group.Code + '"' }
    $cut = $Max -gt 0 -and [int]$returned[[string]$group.Id] -ge $Max
    $lines.Add('{"provider":"' + $Watch.Provider + '","id":' + [string]$group.Id + ',"level":"' + $group.Level + '","count":' + [string]$group.Total +
      ',"days":' + [string]$group.Seen.Count + ',"lastAt":' + [string]$group.Newest + ',"code":' + $codeJson + ',"cut":' + (ConvertTo-JsonBool $cut) + '}')
  }
  return , $lines
}

# The records of ONE provider: the log is asked once for each id of its row, in the order of the row, each time for the records of that id in the last days, at the levels that are taken,
# the newest `$Max` of them at most. (One query for the whole row gives the newest `$Max` of ALL its ids: a week of one noisy id fills it, and an older bad block or a predicted failure
# of a quiet id never comes: that provider is told as read all the same.) The records of all the ids come back together, as a list that is not unrolled. An id that wrote none gives none, and
# that is no failure (Windows says it as an error that is known by its id, never by its text). The time of the whole script (`$script:EventsDeadline`, set by doctor-events.ps1) is looked at
# before each id: when it is spent nothing more is asked. What was read of the ids that were reached STANDS (a confirmed bad block is not lost because a later id could not be asked): the reader
# keeps it and says why it did not read the rest in `$script:EventsStopped` (a time out, or the exception of the first query that failed: a query that fails costs only its own id), which is
# $null when every id was read. The caller tells the provider as one that was not read in full, with the word for that reason, so that what was counted is a lower bound. The one place that asks
# the log of Windows: the tests of this helper put their own records in its place.
$script:EventsStopped = $null
# The ids whose query was made and answered (with records or with none) in the last read of Read-WatchedEvents, in the order of the row: the ids that were reached. The log helper that tells the
# state of each id (the services) needs them; the one that tells only counts does not.
$script:EventsReached = $null
function Read-WatchedEvents {
  param($Watch, [DateTime]$Since, [int]$Max)
  $script:EventsStopped = $null
  $script:EventsReached = [System.Collections.Generic.List[int]]::new()
  $all = [System.Collections.Generic.List[object]]::new()
  foreach ($id in $Watch.Ids) {
    if ($null -ne $script:EventsDeadline -and [DateTime]::UtcNow -gt $script:EventsDeadline) {
      $script:EventsStopped = [System.TimeoutException]::new('The time for the system log is spent.')
      break
    }
    $filter = @{ LogName = 'System'; ProviderName = [string]$Watch.Provider; Id = [int]$id; Level = [int[]]@(1, 2, 3); StartTime = $Since }
    # A row of the crashes names the log that it is about, and the levels when the record is written at another (a hang is Information); every other row is of the System log.
    if ($null -ne $Watch.Log) { $filter.LogName = [string]$Watch.Log }
    if ($null -ne $Watch.Levels) { $filter.Level = [int[]]$Watch.Levels }
    try {
      # Each record is kept as it comes: a query that fails part way has still told what it gave before.
      Get-WinEvent -FilterHashtable $filter -MaxEvents $Max -ErrorAction Stop | ForEach-Object { $all.Add($_) }
      $script:EventsReached.Add([int]$id)
    } catch {
      if ([string]$_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*') { $script:EventsReached.Add([int]$id); continue }
      if ($null -eq $script:EventsStopped) { $script:EventsStopped = $_.Exception }
    }
  }
  return , $all
}

# ---- What starts with Windows (doctor-startup) ------------------------------------------------------------------------------------------------------------------------------
# The places that Windows starts programs from when the user signs in, which Task Manager (Startup apps) and Settings (Apps > Startup) show and switch: the Run keys of the registry (of the
# account, of all accounts, and of all accounts for 32-bit programs), the two Startup folders (of the account and of all accounts), and the startup switches of the apps from the Microsoft
# Store (`packaged`: a key for each startup task of a package, with its state). Each Run key and folder has its own key of approvals (Explorer\StartupApproved\...) where Windows keeps whether
# the entry is on or off. Nothing else is read: not the scheduled tasks, not the services, not the entries that a policy sets, not RunOnce, and not another user's. What is printed of an entry
# is its name (when that is short), the program that its command starts (the file name, never a path, an argument or the command), and whether it is on: what a command says is data that
# someone else wrote and may hold a path, a user name or a secret.
#
# The table is held to the closed list of the doctor (STARTUP_SOURCES in src/shared/hive/doctor/readings.ts) by a test. `Hive` and `Path` are Windows' own: nothing that is given to a
# script ever names a key or a folder (a script of this kind is told which source by the table's `Id` and no more).

$script:StartupSources = @(
  @{ Id = 'run-user'; Kind = 'run'; Hive = 'CurrentUser'; Path = 'Software\Microsoft\Windows\CurrentVersion\Run'; Approved = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' },
  @{ Id = 'run-machine'; Kind = 'run'; Hive = 'LocalMachine'; Path = 'Software\Microsoft\Windows\CurrentVersion\Run'; Approved = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' },
  @{ Id = 'run-machine32'; Kind = 'run'; Hive = 'LocalMachine'; Path = 'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'; Approved = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32' },
  @{ Id = 'folder-user'; Kind = 'folder'; Hive = 'CurrentUser'; Special = 'Startup'; Approved = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder' },
  @{ Id = 'folder-common'; Kind = 'folder'; Hive = 'LocalMachine'; Special = 'CommonStartup'; Approved = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder' },
  @{ Id = 'packaged'; Kind = 'packaged'; Hive = 'CurrentUser'; Path = 'Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\SystemAppData' }
)

# The longest command that is looked at, and the longest name that is told: a longer one is no entry that anyone made by hand, and it is read as one that cannot be told.
$script:MaxStartupCommand = 1024
$script:MaxStartupName = 64

# Programs that start other programs, from their arguments: an entry that starts one of them does not say which program it starts, so none is told (a program that is told is one that is
# known for certain). The launchers of the apps that update themselves (Update.exe starts Discord, Slack and the like with `--processStart name.exe`) and the browsers (they start an app of
# their own with `--app=`) are among them.
$script:StartupWrappers = @(
  'cmd', 'powershell', 'powershell_ise', 'pwsh', 'wscript', 'cscript', 'rundll32', 'mshta', 'regsvr32', 'msiexec', 'conhost', 'schtasks', 'explorer', 'update', 'wmic', 'bitsadmin',
  'certutil', 'forfiles', 'pcalua', 'cmstp', 'installutil', 'regasm', 'regsvcs', 'msbuild', 'start', 'chrome', 'msedge', 'firefox', 'brave', 'opera', 'iexplore', 'wsl', 'bash'
)

# The program that a command of a Run key starts, as the file name without its ".exe", or $null when that is not certain. It is certain for a path in quotes that ends in ".exe" (what
# follows the closing quote is what the program is given, and is ignored), and for a path with no blank in it that ends in ".exe" (what follows the first blank is ignored); a path that
# has blanks and no quotes ("C:\Program Files\x\y.exe") is a command that Windows itself tries one way after another, and is no certainty. A command that is empty, longer than
# $script:MaxStartupCommand, has a quote that is never closed, does not end in ".exe" (a script, a shortcut, a document) or starts one of $script:StartupWrappers gives $null. A name in
# a variable ("%LOCALAPPDATA%\x\y.exe") is not expanded: only the file name is used, and that is as written.
function Get-StartupProgram {
  param($Command)
  if ($Command -isnot [string]) { return $null }
  $text = $Command.Trim()
  if ($text.Length -eq 0 -or $text.Length -gt $script:MaxStartupCommand) { return $null }
  $path = $null
  if ($text[0] -eq [char]'"') {
    $close = $text.IndexOf([char]'"', 1)
    if ($close -lt 1) { return $null }
    $path = $text.Substring(1, $close - 1)
  } else {
    $found = [System.Text.RegularExpressions.Regex]::Match($text, '^\S+')
    if (-not $found.Success) { return $null }
    $path = $found.Value
  }
  if (-not $path.EndsWith('.exe', [System.StringComparison]::OrdinalIgnoreCase)) { return $null }
  $name = $path.Substring(0, $path.Length - 4)
  $cut = [math]::Max($name.LastIndexOf([char]'\'), $name.LastIndexOf([char]'/'))
  if ($cut -ge 0) { $name = $name.Substring($cut + 1) }
  if ($name.Length -eq 0 -or $name.Length -gt $script:MaxStartupName) { return $null }
  if ($script:StartupWrappers -contains $name.ToLowerInvariant()) { return $null }
  return $name
}

# Whether Windows has an entry on, from the value that Task Manager keeps for it in the key of approvals: the first byte of its twelve. 2 and 6 are "on", 3 and 7 are "off" (the other
# eleven bytes are flags and the time at which it was turned off); no value at all is on (an entry that nobody turned off); a value of another shape or of another first byte is
# "unknown", which is never counted as on or off.
function ConvertTo-ApprovalState {
  param($Bytes)
  if ($null -eq $Bytes) { return 'on' }
  if ($Bytes -isnot [byte[]] -or $Bytes.Length -lt 1) { return 'unknown' }
  $first = [int]$Bytes[0]
  if ($first -eq 2 -or $first -eq 6) { return 'on' }
  if ($first -eq 3 -or $first -eq 7) { return 'off' }
  return 'unknown'
}

# A key of the registry opened for reading, or $null when it is not there. A key that is there and that Windows will not open for this account is an exception, which the caller turns into
# a gap. The 64-bit view of the machine's keys is asked for by name, so that a 32-bit process that runs this does not read the 32-bit view of "Software" and call it the 64-bit one.
function Open-StartupKey {
  param([string]$Hive, [string]$Path)
  $view = [Microsoft.Win32.RegistryView]::Default
  if ($Hive -eq 'LocalMachine') { $view = [Microsoft.Win32.RegistryView]::Registry64 }
  $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]$Hive, $view)
  try {
    return $base.OpenSubKey($Path, $false)
  } finally {
    $base.Dispose()
  }
}

# The text of a Startup folder as Windows has it written, and nothing more: it is not looked for. The default of Environment.GetFolderPath is to look for the folder (and to give an empty text for
# one that is not there), which for a folder that Windows has redirected to a share is a call to the server; DoNotVerify asks Windows for the text that it keeps. The tests put their own text in
# its place.
function Get-StartupFolderPath {
  param([string]$Special)
  return [System.Environment]::GetFolderPath([System.Environment+SpecialFolder]$Special, [System.Environment+SpecialFolderOption]::DoNotVerify)
}

# The letter of the drive that Windows is on, from the text of its system folder (no drive is asked), or $null. That drive is on this PC whatever else is: Windows starts from it. The tests say a
# letter of their own.
function Get-WindowsDriveLetter {
  $system = [System.Environment]::SystemDirectory
  if ($system.Length -ge 3 -and $system[1] -eq [char]':' -and $system[2] -eq [char]'\') { return [string]$system[0] }
  return $null
}

# The attributes of one part of a path: of a link, those of the link and not of what it leads to. The tests say what a Windows would.
function Get-PathAttributes {
  param([string]$Path)
  return [System.IO.File]::GetAttributes($Path)
}

# The paths of the files of a folder. The one place that asks a folder what it holds: it is called only for a folder that Test-LocalFolder let through. The tests put their own files in its place.
function Get-FolderFilePaths {
  param([string]$Path)
  $paths = [System.Collections.Generic.List[string]]::new()
  foreach ($file in [System.IO.Directory]::EnumerateFiles($Path)) { $paths.Add($file) }
  return , $paths
}

# What says that a folder was not looked at, and why (see Get-GapCode): an error that holds this text and no other, so that no path is in it.
$script:DeclinedMessage = 'BeekeeperDoctor: not a folder on the drive of Windows'
function New-DeclinedError {
  return [System.InvalidOperationException]::new($script:DeclinedMessage)
}

# Whether a folder may be asked what it holds. The doctor uses the network for the internet checks that the user turned on and for nothing else, and a Startup folder that Windows has redirected
# to a share on another computer (a path that begins with two backslashes, or a drive that is a share) or that is reached through a link (a link may lead to a share) would make this PC contact
# that computer, and sign in to it, only to list it. So only a folder that is written in full with a drive letter and with backslashes alone (a slash separates parts as well, and a part that held one would
# be walked through before it was asked about), is on the drive that Windows is on (a drive of another letter may be a share, and asking a drive what it is can ask the server) and has no link in its
# path is looked at. The parts of the path are asked about one by one from the drive down, so that nothing below a link is ever
# asked; a part that is not there ends the walk (there is nothing to protect where there is nothing, and the listing says that the folder is not there). The check and the listing are two steps:
# a link made between them is not caught.
function Test-LocalFolder {
  param([string]$Path)
  if ($Path -notmatch '^[A-Za-z]:\\[^:/]*$') { return $false }
  if ($Path -match '(^|\\)[. ]+(\\|$)') { return $false }
  $letter = Get-WindowsDriveLetter
  if ($null -eq $letter -or -not $Path.Substring(0, 1).Equals($letter, [System.StringComparison]::OrdinalIgnoreCase)) { return $false }
  $walked = $Path.Substring(0, 2)
  foreach ($part in $Path.Substring(3).Split([char]'\')) {
    if ($part.Length -eq 0) { continue }
    $walked = $walked + '\' + $part
    $attributes = $null
    try {
      $attributes = Get-PathAttributes $walked
    } catch [System.IO.FileNotFoundException] {
      return $true
    } catch [System.IO.DirectoryNotFoundException] {
      return $true
    }
    if (($attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
  }
  return $true
}

# The files of a Startup folder, by name: not a folder, and not desktop.ini (Windows puts one in it, and it starts nothing). A folder that is not a plain folder of this PC (see Test-LocalFolder) is
# not looked at: that is an error (told as `declined`, see Get-GapCode), and the caller names the source as one that was not looked at. Only a folder that is not there has none: a folder that this
# account may not look into, or that cannot be read, is an exception too (the caller names the source as one that was not read, and never as an empty one). At most `$Max` names, the first of
# them in the order of their names (upper and lower case are alike), so that the same folder is told the same way wherever it is read. The list is returned as a list (never unrolled).
function Get-StartupFolderFiles {
  param([string]$Path, [int]$Max)
  $names = [System.Collections.Generic.List[string]]::new()
  # Windows has no path for the folder (no profile folder of that kind): it was not read, and is not told as empty (c-cor 015159 F2).
  if ([string]::IsNullOrEmpty($Path)) { throw [System.IO.IOException]::new('Windows has no path for this folder.') }
  if (-not (Test-LocalFolder $Path)) { throw (New-DeclinedError) }
  try {
    foreach ($file in (Get-FolderFilePaths $Path)) {
      $name = [System.IO.Path]::GetFileName($file)
      if ($name.Equals('desktop.ini', [System.StringComparison]::OrdinalIgnoreCase)) { continue }
      $names.Add($name)
    }
  } catch [System.IO.DirectoryNotFoundException] {
    return , $names
  }
  $names.Sort([System.StringComparer]::OrdinalIgnoreCase)
  if ($names.Count -gt $Max) { $names.RemoveRange($Max, $names.Count - $Max) }
  return , $names
}

# The startup switches of the apps from the Microsoft Store: under the key of each package, a key for each of its startup tasks with its `State` (2 and 4 on; 0, 1 and 3 off). A task that Windows will not
# open is given with no state; a package that it will not open, and what is past `$script:MaxPackagedKeys` keys, is left out; `$script:PackagedRefused` says that something was. The tests put their own
# states in its place.
$script:MaxPackagedKeys = 5000
function Get-PackagedTaskStates {
  param([string]$Hive, [string]$Path)
  $script:PackagedRefused = $false
  $states = [System.Collections.Generic.List[object]]::new()
  $root = Open-StartupKey $Hive $Path
  if ($null -eq $root) { return , $states }
  try { $families = $root.GetSubKeyNames() } finally { $root.Dispose() }
  $opened = 0
  foreach ($family in $families) {
    if ($opened -ge $script:MaxPackagedKeys) { $script:PackagedRefused = $true; break }
    $opened++
    try {
      $key = Open-StartupKey $Hive "$Path\$family"
      if ($null -eq $key) { continue }
      try { $tasks = $key.GetSubKeyNames() } finally { $key.Dispose() }
    } catch [System.Security.SecurityException], [System.UnauthorizedAccessException] {
      $script:PackagedRefused = $true
      continue
    }
    foreach ($task in $tasks) {
      # A task that is past the cap is not read: its package is not called off for it (c-cor 181818 F3).
      if ($opened -ge $script:MaxPackagedKeys) {
        $script:PackagedRefused = $true
        $states.Add([pscustomobject]@{ Family = [string]$family; State = $null })
        break
      }
      $opened++
      try {
        $sub = Open-StartupKey $Hive "$Path\$family\$task"
        if ($null -eq $sub) { continue }
        try { $value = $sub.GetValue('State') } finally { $sub.Dispose() }
        if ($value -is [int]) { $states.Add([pscustomobject]@{ Family = [string]$family; State = [int]$value }) }
      } catch [System.Security.SecurityException], [System.UnauthorizedAccessException] {
        $script:PackagedRefused = $true
        $states.Add([pscustomobject]@{ Family = [string]$family; State = $null })
      }
    }
  }
  return , $states
}

# The apps from the Microsoft Store that have a startup switch, one entry for each package, by its whole family name (a package of another publisher is another app): on when any of its tasks is
# on, and not known when one of its tasks could not be read and none that was read is on. At most `$Max`, the first of them in the order of their names.
function Read-PackagedStartup {
  param($Source, [int]$Max)
  $on = @{}
  $unread = @{}
  foreach ($task in (Get-PackagedTaskStates ([string]$Source.Hive) ([string]$Source.Path))) {
    $name = [string]$task.Family
    if ($name.Length -eq 0) { continue }
    if ($null -eq $task.State) {
      $unread[$name] = $true
      $on[$name] = [bool]$on[$name]
      continue
    }
    if ($task.State -lt 0 -or $task.State -gt 4) { continue }
    $on[$name] = [bool]$on[$name] -or $task.State -eq 2 -or $task.State -eq 4
  }
  $names = [System.Collections.Generic.List[string]]::new()
  foreach ($name in $on.Keys) { $names.Add([string]$name) }
  $names.Sort([System.StringComparer]::OrdinalIgnoreCase)
  $found = [System.Collections.Generic.List[object]]::new()
  foreach ($name in $names) {
    if ($found.Count -ge $Max) { break }
    $state = 'off'
    if ($on[$name]) { $state = 'on' } elseif ($unread[$name]) { $state = 'unknown' }
    $found.Add([pscustomobject]@{ Name = $name; Command = $null; State = $state })
  }
  return , $found
}

# What one source holds, as a list of @{ Name; Command }: for a Run key the name and the command of each value that is text (what Windows runs; a number or bytes it does not run), the
# command not expanded; for a Startup folder the name of each file, with no command; for the apps from the Microsoft Store as Read-PackagedStartup says. At most `$Max` entries: the caller
# asks for one more than it tells, to know that there are more. A key that is not there holds nothing, and one that Windows refuses is an exception. The list is returned as a list (never
# unrolled). The place that reads the registry and the folders: the tests of this helper put their own entries in its place.
function Read-StartupSource {
  param($Source, [int]$Max)
  if ($Source.Kind -eq 'packaged') { return , (Read-PackagedStartup $Source $Max) }
  $found = [System.Collections.Generic.List[object]]::new()
  if ($Source.Kind -eq 'folder') {
    $files = Get-StartupFolderFiles (Get-StartupFolderPath ([string]$Source.Special)) $Max
    foreach ($file in $files) { $found.Add([pscustomobject]@{ Name = [string]$file; Command = $null }) }
    return , $found
  }
  $key = Open-StartupKey ([string]$Source.Hive) ([string]$Source.Path)
  if ($null -eq $key) { return , $found }
  try {
    foreach ($name in $key.GetValueNames()) {
      if ($found.Count -ge $Max) { break }
      if ($name.Length -eq 0) { continue }
      $kind = [string]$key.GetValueKind($name)
      if ($kind -ne 'String' -and $kind -ne 'ExpandString') { continue }
      $valueKind = 'string'
      if ($kind -eq 'ExpandString') { $valueKind = 'expand' }
      $text = $key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      $found.Add([pscustomobject]@{ Name = $name; Command = [string]$text; Kind = $valueKind })
    }
  } finally {
    $key.Dispose()
  }
  return , $found
}

# What Windows keeps of whether the entries of a source are on: a table of the name of each entry to the bytes of its approval (a table of PowerShell does not tell two names apart that differ in
# case, as Windows does not). A value that is there and is not bytes (Task Manager writes bytes) is kept as the word of its kind, so that it is told as not known and is never taken for an
# entry that is on. A key that is not there has no value: every entry is on. A key that Windows refuses is an exception. The tests put their own table in its place.
function Read-StartupApprovals {
  param($Source)
  $table = @{}
  $key = Open-StartupKey ([string]$Source.Hive) ([string]$Source.Approved)
  if ($null -eq $key) { return $table }
  try {
    foreach ($name in $key.GetValueNames()) {
      $kind = $key.GetValueKind($name)
      if ($kind -eq [Microsoft.Win32.RegistryValueKind]::Binary) {
        $table[$name] = $key.GetValue($name)
      } else {
        $table[$name] = [string]$kind
      }
    }
  } finally {
    $key.Dispose()
  }
  return $table
}

# ---- What identifies an entry of the user's own list (doctor-startup prints it, doctor-startup-off holds a change to it) --------------------------------------------------------------
# An entry that may be turned off is told apart from every other by its literal name (the hex of its UTF-8: a name can hold what would be read as a part of a path or of a command line),
# by the kind of its value, by the SHA-256 of its command as it is written (not expanded) and by the approval as it was. None of it is ever said to a person or a model: it only lets the change
# find out that the entry that it is asked to turn off is the one that was looked at.

# Two hexadecimal digits for each byte, in lower case.
function ConvertTo-HexBytes {
  param([byte[]]$Bytes)
  return [System.BitConverter]::ToString($Bytes).Replace('-', '').ToLowerInvariant()
}

# The hex of the UTF-8 of a text, or $null when the text has no UTF-8 that reads back as it is (a lone surrogate is turned into another character by an encoder that is not strict: such a name
# is no identity). The inverse is ConvertFrom-HexText.
function ConvertTo-HexText {
  param([string]$Text)
  try {
    return ConvertTo-HexBytes ([System.Text.UTF8Encoding]::new($false, $true).GetBytes($Text))
  } catch {
    return $null
  }
}

# The SHA-256 of a command as it is written, as 64 digits of hex in lower case: of its STRICT UTF-8, or $null for a text that has none. A lone surrogate is written as the replacement
# character by an encoder that is not strict, and a command with one would have the fingerprint of another command: such a command has no fingerprint, and so no identity.
function Get-CommandFingerprint {
  param([string]$Command)
  $bytes = $null
  try {
    $bytes = [System.Text.UTF8Encoding]::new($false, $true).GetBytes($Command)
  } catch {
    return $null
  }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    return ConvertTo-HexBytes ($sha.ComputeHash($bytes))
  } finally {
    $sha.Dispose()
  }
}

# The approval of an entry as it was, for an entry that is on: "none" when Windows keeps no value for it, its twelve bytes as 24 digits of hex when it keeps one that is twelve bytes long and
# says on, and $null for anything else (another length or shape, or an entry that is not on): such an entry has no identity and is never turned off.
function Get-ApprovalPrior {
  param($Approvals, [string]$Name)
  if (-not $Approvals.ContainsKey($Name)) { return 'none' }
  $bytes = $Approvals[$Name]
  if ($bytes -isnot [byte[]] -or $bytes.Length -ne 12) { return $null }
  if ((ConvertTo-ApprovalState $bytes) -ne 'on') { return $null }
  return ConvertTo-HexBytes $bytes
}

# The identity of an entry as JSON ({"n": the name in hex, "k": "s" or "e" for the kind of the value, "h": the fingerprint of the command, "p": the approval as it was}), or $null when the entry
# has none: a name that is no short plain-length name or has no UTF-8 that reads back, a command that has no strict UTF-8, a value that is not text, a state that is not on, or approvals that
# could not be read. A name of at most $script:MaxStartupName characters is at most 192 bytes of UTF-8, which is at most 384 digits of hex: the shape that the change accepts is 512.
function New-StartupPin {
  param([string]$Name, [string]$Command, [string]$Kind, $Approvals)
  if ($null -eq $Approvals) { return $null }
  if ($Name.Length -eq 0 -or $Name.Length -gt $script:MaxStartupName) { return $null }
  if ($Kind -ne 'string' -and $Kind -ne 'expand') { return $null }
  $hex = ConvertTo-HexText $Name
  if ($null -eq $hex) { return $null }
  $fingerprint = Get-CommandFingerprint $Command
  if ($null -eq $fingerprint) { return $null }
  $prior = Get-ApprovalPrior $Approvals $Name
  if ($null -eq $prior) { return $null }
  $short = 's'
  if ($Kind -eq 'expand') { $short = 'e' }
  return '{"n":"' + $hex + '","k":"' + $short + '","h":"' + $fingerprint + '","p":"' + $prior + '"}'
}

# ---- Turning off an entry of the user's own list (doctor-startup-off) ----------------------------------------------------------------------------------------------------------
# The one change that the doctor makes to what starts with Windows: the approval of ONE entry of the Run key of THIS account is set to "off", which is the switch that Task Manager (Startup apps)
# and Settings (Apps > Startup) keep. The Run value itself is never touched, nothing is deleted, and nothing of the machine (HKLM) is written. Nothing that a script is given names a key: the
# source is the word `run-user` of the table of the places, the name is only ever the name of a value, and both keys are the table's.

# The row of the table for the own list of this account: the Run key that is read and the key of approvals that is written.
function Get-OwnRunSource {
  foreach ($source in $script:StartupSources) {
    if ($source.Id -eq 'run-user') { return $source }
  }
  return $null
}

# The entry of the own Run key that is called exactly this, as { Name; Command; Kind } in the shape that Read-StartupSource gives (the command is not expanded), or $null when there is no value
# that is called so or when it is not text. The name is held letter for letter: it must be the name that the registry has stored, and not another case of it. The tests put their own entry in its place.
function Read-StartupValue {
  param([string]$Name)
  $source = Get-OwnRunSource
  $key = Open-StartupKey ([string]$source.Hive) ([string]$source.Path)
  if ($null -eq $key) { return $null }
  try {
    foreach ($stored in $key.GetValueNames()) {
      if (-not ($stored -ceq $Name)) { continue }
      $kind = [string]$key.GetValueKind($stored)
      if ($kind -ne 'String' -and $kind -ne 'ExpandString') { return $null }
      $valueKind = 'string'
      if ($kind -eq 'ExpandString') { $valueKind = 'expand' }
      $text = $key.GetValue($stored, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      return [pscustomobject]@{ Name = $stored; Command = [string]$text; Kind = $valueKind }
    }
  } finally {
    $key.Dispose()
  }
  return $null
}

# The twelve bytes that Task Manager writes when it turns an entry off: the first is 03, the next three are the flags of the approval as it was (`$Prior` is "none" or its twelve bytes in hex),
# and the last eight are the moment, as the time of Windows (FILETIME, as eight bytes). Returned as an array of bytes that is not unrolled.
function New-ApprovalOff {
  param([string]$Prior)
  $bytes = New-Object 'byte[]' 12
  if ($Prior -cmatch '^[0-9a-f]{24}$') {
    for ($i = 1; $i -le 3; $i++) { $bytes[$i] = [System.Convert]::ToByte($Prior.Substring($i * 2, 2), 16) }
  }
  $bytes[0] = 3
  [System.Array]::Copy([System.BitConverter]::GetBytes([DateTime]::UtcNow.ToFileTimeUtc()), 0, $bytes, 4, 8)
  return , $bytes
}

# Writes the approval of an entry in the key of approvals of this account, the one value and nothing else. The key is opened for writing and made when it is not there (an account that never turned
# an entry off in Task Manager has none); it is the key of the table and no other. A refusal is an exception (see Get-GapCode). The tests put their own place of writing in its place.
function Write-StartupApproval {
  param([string]$Name, [byte[]]$Bytes)
  $source = Get-OwnRunSource
  $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryView]::Default)
  try {
    $key = $base.OpenSubKey([string]$source.Approved, $true)
    if ($null -eq $key) { $key = $base.CreateSubKey([string]$source.Approved) }
    try {
      $key.SetValue($Name, $Bytes, [Microsoft.Win32.RegistryValueKind]::Binary)
    } finally {
      $key.Dispose()
    }
  } finally {
    $base.Dispose()
  }
}

# ---- The services (doctor-services) -----------------------------------------------------------------------------------------------------------------------------------
# What the doctor reads of a short, closed list of the services of Windows (the table of doctor-services.ps1, held to src/shared/hive/doctor/services.ts by a test): whether each is running (the
# Service Control Manager, through Get-Service: WMI is NOT used, because a client that asks WMI starts the WMI service when it is stopped and enabled, and the doctor must not change what it
# looks at), how it is set to start and what it needs directly (the key of the service in the registry, opened for reading only). Nothing is asked about a service that is not in the table, so no
# name of another maker's software is read, and what is printed of one that is in it is a word of a closed list and a name of the table, never what the PC calls it.

# How the Service Control Manager says that a service is, as one word of the closed list of the doctor: running, stopped, paused, pending (going from one to another) or not told.
function ConvertTo-ServiceState {
  param($Status)
  $word = [string]$Status
  if ($word -ceq 'Running') { return 'running' }
  if ($word -ceq 'Stopped') { return 'stopped' }
  if ($word -ceq 'Paused') { return 'paused' }
  if ($word -ceq 'StartPending' -or $word -ceq 'StopPending' -or $word -ceq 'ContinuePending' -or $word -ceq 'PausePending') { return 'pending' }
  return 'unknown'
}

# How a service is set to start, from the registry: `Start` 2 is automatic (and delayed when `DelayedAutostart` is 1), 3 is manual and 4 is disabled. Anything else (the boot or system start of a
# driver, a value that is not a number, no value) is not told: it is `unknown`, never one of the others.
function ConvertTo-ServiceStart {
  param($Start, $Delayed)
  if ($null -eq $Start) { return 'unknown' }
  $number = -1
  try { $number = [int]$Start } catch { return 'unknown' }
  if ($number -eq 2) {
    if ($Delayed -eq 1) { return 'delayed' }
    return 'auto'
  }
  if ($number -eq 3) { return 'manual' }
  if ($number -eq 4) { return 'disabled' }
  return 'unknown'
}

# The facts about one service of the table, or $null when this PC has no service of that name (a PC with no Wi-Fi has no WLAN service: that is no fault). A service that Windows will not tell of
# is an exception (see Get-GapCode). `Name` and `DisplayName` are what Windows calls it, used only to be matched to the name that a record of the log holds; `Needs` are the names that its key lists
# as services that it needs (`DependOnService`), and `NeedsGroups` says that it also needs a group of services (one running member of a group is enough, which is not judged here). The one place
# that asks Windows about a service: the tests of the helper put their own facts in its place.
function Get-ServiceFacts {
  param([string]$Name)
  $found = $null
  try {
    $found = Get-Service -Name $Name -ErrorAction Stop
  } catch {
    if ([string]$_.FullyQualifiedErrorId -like 'NoServiceFoundForGivenName*') { return $null }
    throw
  }
  $start = $null
  $delayed = $null
  $needs = @()
  $groups = $false
  $key = Open-StartupKey 'LocalMachine' ('SYSTEM\CurrentControlSet\Services\' + $Name)
  if ($null -ne $key) {
    try {
      $start = $key.GetValue('Start', $null)
      $delayed = $key.GetValue('DelayedAutostart', $null)
      $depends = $key.GetValue('DependOnService', $null)
      if ($depends -is [string[]]) { $needs = @($depends) }
      $group = $key.GetValue('DependOnGroup', $null)
      if ($group -is [string[]] -and @($group | Where-Object { $_ -ne '' }).Count -gt 0) { $groups = $true }
    } finally {
      $key.Dispose()
    }
  }
  return [pscustomobject]@{
    Name = [string]$found.ServiceName
    DisplayName = [string]$found.DisplayName
    State = (ConvertTo-ServiceState $found.Status)
    Start = (ConvertTo-ServiceStart $start $delayed)
    Needs = $needs
    NeedsGroups = $groups
  }
}

# The name that a record of the Service Control Manager holds of its service, as the text that is at `$At` among its values (the first, or the second where the first is a time), with the blanks
# at its ends taken off; $null when there is none, when it is not text or when it is longer than a name can be. It is only ever matched: it is never printed.
function Get-ServiceToken {
  param($Record, [int]$At)
  $value = $null
  try { $value = $Record.Properties[$At].Value } catch { return $null }
  if ($value -isnot [string]) { return $null }
  $text = $value.Trim()
  if ($text.Length -eq 0 -or $text.Length -gt 256) { return $null }
  return $text
}

# What the records of the Service Control Manager come to, as one line of JSON for each service of the table (or for the records that name none: `service` null) and id: how many records, on
# which days of this PC (as numbers like 20261222, so that the days of several ids can be put together without counting a day twice) and when the newest was written; and, apart, how many records
# the log gave for each id whoever they were about (`$returned`, a table of id to number), which is what the limit `$Max` was asked of. `$Tokens` is a table of a name in lower case to the short
# name of the one service of the table that has it (its short name or its display name: a name that two of them have is not in it, so that a record is never given to the wrong one); a record that
# names nothing that is in it is told as no service, and never as the service of another maker. `$At` is a table of id to the place of the name in a record, and `$Ids` the ids that are counted. A
# record of another id, of a level that is no critical, error or warning, or with no time is not counted. The lines are returned as a list (never unrolled), the services in the order of `$Order`.
function Get-ServiceFailureGroups {
  param($Records, $Tokens, $At, $Ids, $Order, [int]$Max)
  $groups = @{}
  $returned = @{}
  foreach ($record in $Records) {
    $id = 0
    try { $id = [int]$record.Id } catch { continue }
    if ($Ids -notcontains $id) { continue }
    $returned[[string]$id] = [int]$returned[[string]$id] + 1
    if ($null -eq (ConvertTo-LevelWord $record.Level)) { continue }
    $when = $null
    try { $when = $record.TimeCreated } catch { continue }
    if ($when -isnot [DateTime]) { continue }
    $service = $null
    $token = Get-ServiceToken $record ([int]$At[$id])
    if ($null -ne $token -and $Tokens.ContainsKey($token.ToLowerInvariant())) { $service = [string]$Tokens[$token.ToLowerInvariant()] }
    $key = [string]$service + '|' + [string]$id
    if (-not $groups.ContainsKey($key)) {
      $groups[$key] = [pscustomobject]@{ Service = $service; Id = $id; Total = 0; Seen = @{}; Newest = [long]0 }
    }
    $group = $groups[$key]
    $group.Total = [int]$group.Total + 1
    $group.Seen[[int]$when.ToString('yyyyMMdd', [System.Globalization.CultureInfo]::InvariantCulture)] = $true
    $ms = [long][math]::Floor(($when.ToUniversalTime() - $script:Epoch).TotalMilliseconds)
    if ($ms -gt [long]$group.Newest) { $group.Newest = $ms }
  }
  $lines = [System.Collections.Generic.List[string]]::new()
  $rank = @{}
  for ($i = 0; $i -lt $Order.Count; $i++) { $rank[[string]$Order[$i]] = $i }
  $ordered = @($groups.Values | Sort-Object -Property @{ Expression = { if ($null -eq $_.Service) { -1 } else { [int]$rank[[string]$_.Service] } } }, @{ Expression = { $_.Id } })
  foreach ($group in $ordered) {
    $serviceJson = 'null'
    if ($null -ne $group.Service) { $serviceJson = '"' + [string]$group.Service + '"' }
    $days = [System.Collections.Generic.List[string]]::new()
    foreach ($day in @($group.Seen.Keys | Sort-Object)) { $days.Add([string][int]$day) }
    $lines.Add('{"service":' + $serviceJson + ',"id":' + [string]$group.Id + ',"count":' + [string]$group.Total +
      ',"days":[' + [string]::Join(',', $days) + '],"lastAt":' + [string]$group.Newest + '}')
  }
  return @{ Lines = $lines; Returned = $returned }
}

# ---- The programs that crashed or froze (doctor-crashes) ---------------------------------------------------------------------------------------------------------------------

# The most groups of crashed and hung programs that are told apart (the records of the rest are counted together): a program that writes records with a name of its own at each
# one cannot make the reply long.
$script:MaxCrashGroups = 40

# What the records of the Application log say of programs that crashed or stopped responding, as one line of JSON for each program, kind and (for a crash) exception code: how many
# records, on which days of this PC, and when the newest was written. `$Kinds` is a table of id to 'crash' or 'hang'. Only the first value of a record is read (the name of the file of
# the program) and, for a crash, the seventh (the code of the exception): never a path, a version or any text of the record. Anyone can write to this log, so a name is data: one that
# is not the plain name of a file is told as no name. A record of another id, of a level that is no level, or with no time is not counted. The most frequent groups are told one by
# one, the rest only as a number (`Others`); `Returned` is what the log gave for each id (what the limit `$Max` was asked of).
function Get-CrashGroups {
  param($Records, $Kinds)
  $groups = @{}
  $returned = @{}
  foreach ($record in $Records) {
    $id = 0
    try { $id = [int]$record.Id } catch { continue }
    if (-not $Kinds.ContainsKey($id)) { continue }
    $returned[[string]$id] = [int]$returned[[string]$id] + 1
    # Windows writes a hang (Application Hang) as Information, which of the other records is never counted.
    if (($null -eq (ConvertTo-LevelWord $record.Level)) -and -not ([string]$Kinds[$id] -eq 'hang' -and [string]$record.Level -eq '4')) { continue }
    $when = $null
    try { $when = $record.TimeCreated } catch { continue }
    if ($when -isnot [DateTime]) { continue }
    $kind = [string]$Kinds[$id]
    $program = $null
    try {
      $first = [string]$record.Properties[0].Value
      if ([System.Text.RegularExpressions.Regex]::IsMatch($first, '^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._()+&-]{0,63}\z')) { $program = $first }
    } catch { $program = $null }
    $code = $null
    if ($kind -eq 'crash') {
      try {
        $seventh = [string]$record.Properties[6].Value
        if ([System.Text.RegularExpressions.Regex]::IsMatch($seventh, '^[0-9a-fA-F]{8}\z')) { $code = $seventh.ToLowerInvariant() }
      } catch { $code = $null }
    }
    $key = $kind + '|' + ([string]$program).ToLowerInvariant() + '|' + [string]$code
    if (-not $groups.ContainsKey($key)) {
      $groups[$key] = [pscustomobject]@{ Kind = $kind; Program = $program; Code = $code; Total = 0; Seen = @{}; Newest = [long]0 }
    }
    $group = $groups[$key]
    $group.Total = [int]$group.Total + 1
    $group.Seen[[int]$when.ToString('yyyyMMdd', [System.Globalization.CultureInfo]::InvariantCulture)] = $true
    $ms = [long][math]::Floor(($when.ToUniversalTime() - $script:Epoch).TotalMilliseconds)
    if ($ms -gt [long]$group.Newest) { $group.Newest = $ms }
  }
  $ordered = @($groups.Values | Sort-Object -Property @{ Expression = { $_.Total }; Descending = $true }, @{ Expression = { $_.Kind } }, @{ Expression = { [string]$_.Program } }, @{ Expression = { [string]$_.Code } })
  $lines = [System.Collections.Generic.List[string]]::new()
  $others = 0
  for ($i = 0; $i -lt $ordered.Count; $i++) {
    $group = $ordered[$i]
    if ($i -ge $script:MaxCrashGroups) { $others += [int]$group.Total; continue }
    $programJson = 'null'
    if ($null -ne $group.Program) { $programJson = ConvertTo-JsonString $group.Program }
    $codeJson = 'null'
    if ($null -ne $group.Code) { $codeJson = '"' + $group.Code + '"' }
    $days = [System.Collections.Generic.List[string]]::new()
    foreach ($day in @($group.Seen.Keys | Sort-Object)) { $days.Add([string][int]$day) }
    $lines.Add('{"kind":"' + $group.Kind + '","program":' + $programJson + ',"code":' + $codeJson + ',"count":' + [string]$group.Total +
      ',"days":[' + [string]::Join(',', $days) + '],"lastAt":' + [string]$group.Newest + '}')
  }
  return @{ Lines = $lines; Returned = $returned; Others = $others }
}

# ---- The programs that run in the background (doctor-background) ----

# The folders that programs are not usually run from (DO-07), named by the variables of Windows and by the one value of the registry that says where the Downloads folder was moved to: nothing is
# asked of any folder. A folder that holds the user's own folder (or is a drive) says nothing and is left out.
function Get-UnusualRoots {
  $profileFolder = [string]$env:USERPROFILE
  $usable = {
    param($path)
    $folder = ([string]$path).TrimEnd([char]'\') + '\'
    if ($folder.Length -le 3) { return $false }
    return -not ($profileFolder.TrimEnd([char]'\') + '\').StartsWith($folder, [System.StringComparison]::OrdinalIgnoreCase)
  }
  $temp = [System.Collections.Generic.List[string]]::new()
  foreach ($path in @($env:TEMP, $env:TMP, ([string]$env:LOCALAPPDATA + '\Temp'), ([string]$env:SystemRoot + '\Temp'))) {
    if ($path -and $path.Length -gt 5 -and (& $usable $path)) { $temp.Add($path) }
  }
  $downloads = [System.Collections.Generic.List[string]]::new()
  $moved = $null
  try {
    $value = '{374DE290-123F-4565-9164-39C4925E467B}'
    $moved = (Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders' -Name $value -ErrorAction Stop).$value
  } catch { $moved = $null }
  # The value is kept unexpanded ("%USERPROFILE%\OneDrive\Downloads"); a path that names a variable that is not set is left out.
  if ($moved) { $moved = [System.Environment]::ExpandEnvironmentVariables([string]$moved) }
  if ($moved -and -not ([string]$moved).Contains('%') -and (& $usable $moved)) { $downloads.Add([string]$moved) }
  if ($profileFolder -and (& $usable ($profileFolder + '\Downloads'))) { $downloads.Add($profileFolder + '\Downloads') }
  return @{ temp = $temp; downloads = $downloads }
}

# 'temp', 'downloads' or $null: the path is under a whole folder of that kind, in upper or lower case ("Temporary" is not "Temp").
function Get-UnusualPlace {
  param([string]$Path, $Roots)
  foreach ($kind in @('temp', 'downloads')) {
    foreach ($root in $Roots[$kind]) {
      if ($Path.StartsWith(([string]$root).TrimEnd([char]'\') + '\', [System.StringComparison]::OrdinalIgnoreCase)) { return $kind }
    }
  }
  return $null
}

# The processes that have no window for sure (one that Windows does not say is left out), with the path of the file of each where Windows gives it. The tests put their own in its place.
function Read-WindowlessProcesses {
  param([int]$SkipPid)
  $found = [System.Collections.Generic.List[object]]::new()
  $processes = [System.Diagnostics.Process]::GetProcesses()
  try {
    foreach ($process in $processes) {
      $id = $process.Id
      if ($id -le 4 -or $id -eq $PID -or $id -eq $SkipPid) { continue }
      $window = $null
      try { $window = ($process.MainWindowHandle -ne [IntPtr]::Zero) } catch { $window = $null }
      if ($window -ne $false) { continue }
      $path = $null
      try { $path = $process.MainModule.FileName } catch { $path = $null }
      $found.Add(@{ Name = $process.ProcessName; Path = $path })
    }
  } finally {
    foreach ($process in $processes) { $process.Dispose() }
  }
  return , $found
}

# 'present' when the file has a signature inside it, 'absent' when it has none, 'unknown' when it cannot be told. No chain is built and nothing is asked of the network: a signature proves nothing.
function Get-SignatureState {
  param([string]$Path)
  try {
    [void][System.Security.Cryptography.X509Certificates.X509Certificate]::CreateFromSignedFile($Path)
    return 'present'
  } catch {
    # Only Windows' own "there is no signature" says so: a file that is gone or cannot be read is unknown (c-adv 120211 F4, c-win 111125 F4).
    $code = 0
    try { $code = [int]$_.Exception.GetBaseException().HResult } catch { $code = 0 }
    # CRYPT_E_NO_MATCH and TRUST_E_NOSIGNATURE
    if ($code -eq -2146885623 -or $code -eq -2146762496) { return 'absent' }
    return 'unknown'
  }
}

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
# missing or broken), timeout, or failed. The exceptions are told by the name of their type, so that this runs where the types of Windows are not.
function Get-GapCode {
  param($Exception)
  $current = $Exception
  $depth = 0
  while ($null -ne $current -and $depth -lt 6) {
    $type = $current.GetType().FullName
    if ($type -eq 'System.UnauthorizedAccessException') { return 'denied' }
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
  param([System.Diagnostics.Process]$Process)
  try {
    $started = $Process.StartTime.ToUniversalTime()
    return [long][math]::Floor(($started - $script:Epoch).TotalMilliseconds)
  } catch {
    return $null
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
# "other" (a mobile modem), or $null for what is no real adapter of this PC (a loopback, a tunnel, a virtual switch, a Bluetooth link, a link of a VPN).
function Get-AdapterKind {
  param([string]$Type, [string]$Description)
  if ([System.Text.RegularExpressions.Regex]::IsMatch($Description, 'virtual|vmware|virtualbox|hyper-v|vethernet|tap-windows|\btap\b|tunnel|wintun|wireguard|vpn|bluetooth|loopback|npcap|pseudo|miniport|teredo|isatap|6to4|docker|wsl', 'IgnoreCase')) { return $null }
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

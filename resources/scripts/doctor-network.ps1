[CmdletBinding()]
param(
  [ValidateRange(0, 1)][int]$Probe = 0,
  [string]$CacheDir = ''
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))
. ([System.IO.Path]::Combine($PSScriptRoot, '_doctor.ps1'))

# How the PC is connected, in the words of a closed list and in numbers: which of its real network adapters are up and how fast, whether each has an address that a
# network gave it, a way out (a gateway) and which sort of name server it uses, what Windows itself says that the PC reaches (the internet, or only the local network),
# and whether a proxy is set. It reads what Windows already knows and sends nothing to anyone: not a packet, not a request. Each part is read on its own, and a part that
# could not be read is told in "gaps" by one word (see Get-GapCode): a part that is not known is never taken for one that is fine.
#
# With -Probe 1 (which the doctor gives only when the user has switched the internet checks on) it also asks: the router of this PC, four times, to answer; the name of the
# one address that Windows itself asks to tell whether it is online, to be looked up; and a small page of that address. Nothing of the user is in what it asks, there is no
# other address that it can be made to ask (the address is written here and is no parameter), and what it says of them is a word of a closed list and numbers.
#
# It never says the name of an adapter or of a network, an address, the name of a server or the text of a proxy setting: they are read to be told apart (see the
# functions at the end of _doctor.ps1) and what is printed is the word that they came to.

$MaxAdapters = 8
# The router that is asked is the one of the way that Windows uses to the internet: the ways out of the adapters that are up with an address that a network gave them, by interface.
$script:Gateways = @{}

function Read-Adapters {
  $rows = [System.Collections.Generic.List[string]]::new()
  foreach ($nic in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    if ($rows.Count -ge $MaxAdapters) { break }
    $kind = Get-AdapterKind ([string]$nic.NetworkInterfaceType) ([string]$nic.Description)
    if ($null -eq $kind) { continue }
    $up = ([string]$nic.OperationalStatus -eq 'Up')
    $speed = 'null'
    $address = 'none'
    $gateway = $false
    $dns = 'none'
    if ($up) {
      # A link that has no speed that is known is not one with a speed of nothing: it is null.
      try {
        $bits = [double]$nic.Speed
        if ($bits -gt 0) { $speed = ConvertTo-JsonInt ($bits / 1000000.0) }
      } catch {
        $speed = 'null'
      }
      $properties = $nic.GetIPProperties()
      $addresses = [System.Collections.Generic.List[object]]::new()
      foreach ($unicast in $properties.UnicastAddresses) { $addresses.Add($unicast.Address) }
      $gateways = [System.Collections.Generic.List[object]]::new()
      foreach ($way in $properties.GatewayAddresses) { $gateways.Add($way.Address) }
      $servers = [System.Collections.Generic.List[object]]::new()
      foreach ($server in $properties.DnsAddresses) { $servers.Add($server) }
      $address = Get-AddressState $addresses
      $gateway = Test-HasGateway $gateways
      $dns = Get-DnsKind $servers $gateways
      if ($address -eq 'assigned' -and $gateway) {
        $index = $null
        try { $index = [int]$properties.GetIPv4Properties().Index } catch { $index = $null }
        if ($null -ne $index -and -not $script:Gateways.ContainsKey($index)) { $script:Gateways[$index] = Get-FirstGateway $gateways }
      }
    }
    $rows.Add('{"kind":"' + $kind + '","up":' + (ConvertTo-JsonBool $up) + ',"speed":' + $speed +
      ',"address":"' + $address + '","gateway":' + (ConvertTo-JsonBool $gateway) + ',"dns":"' + $dns + '"}')
  }
  return '[' + [string]::Join(',', $rows) + ']'
}

# The registry and COM are Windows': anywhere else the parts that need them are told as parts that this PC does not offer.
function Assert-WindowsHere {
  if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) {
    throw [System.PlatformNotSupportedException]::new('This is not Windows.')
  }
}

# What Windows itself says that this PC reaches. It is the answer that Windows keeps for its own icon in the taskbar: asking costs no traffic.
function Read-Connectivity {
  Assert-WindowsHere
  $type = [System.Type]::GetTypeFromCLSID([System.Guid]'DCB00C01-570F-4A9B-8D69-199FDBA5723B')
  $manager = [System.Activator]::CreateInstance($type)
  try {
    return ConvertTo-ConnectivityWord ([int]$manager.GetConnectivity())
  } finally {
    try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($manager) } catch { }
  }
}

function Read-Proxy {
  Assert-WindowsHere
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Internet Settings')
  if ($null -eq $key) { return 'none' }
  try {
    return ConvertTo-ProxyWord $key.GetValue('ProxyEnable') $key.GetValue('ProxyServer') $key.GetValue('AutoConfigURL')
  } finally {
    $key.Close()
  }
}

# The internet checks: the lookup of the name, the router of the way to it (when it can be told), and, only when the name was found, a small page. Only called with -Probe 1.
function Read-Probes {
  param($Gaps)
  $lookup = Invoke-DnsProbe $script:ProbeHost 5000
  $router = 'null'
  try {
    $way = Get-RouterOfRoute $lookup.V4 $script:Gateways $CacheDir
    if ($null -ne $way) { $router = Invoke-PingProbe $way 4 1000 }
  } catch {
    Add-Gap $Gaps 'probes' (Get-GapCode $_.Exception)
  }
  $fetch = 'null'
  if ($lookup.Ok) {
    $fetch = Invoke-WebProbe $script:ProbeUrl $script:ProbePage 5000
    $fetch = Get-PageByAddress $fetch $lookup.V4
  }
  return '{"router":' + $router + ',"lookup":' + $lookup.Json + ',"fetch":' + $fetch + '}'
}

try {
  $gaps = New-Gaps
  $adaptersJson = '[]'
  $connectivityJson = 'null'
  $proxyJson = 'null'
  $probesJson = 'null'

  try {
    $adaptersJson = Read-Adapters
  } catch {
    Add-Gap $gaps 'adapters' (Get-GapCode $_.Exception)
  }
  try {
    $connectivityJson = '"' + (Read-Connectivity) + '"'
  } catch {
    Add-Gap $gaps 'connectivity' (Get-GapCode $_.Exception)
  }
  try {
    $proxyJson = '"' + (Read-Proxy) + '"'
  } catch {
    Add-Gap $gaps 'proxy' (Get-GapCode $_.Exception)
  }
  if ($Probe -eq 1) {
    try {
      $probesJson = Read-Probes $gaps
    } catch {
      Add-Gap $gaps 'probes' (Get-GapCode $_.Exception)
    }
  }

  Write-Result ('{"takenAt":' + (ConvertTo-JsonInt (Get-NowMs)) +
    ',"adapters":' + $adaptersJson +
    ',"connectivity":' + $connectivityJson +
    ',"proxy":' + $proxyJson +
    ',"probes":' + $probesJson +
    ',"gaps":' + (ConvertTo-GapsJson $gaps) + '}')
} catch {
  Exit-Failure 'failed' 'The network could not be read.'
}

[CmdletBinding()]
param(
  [ValidateRange(1, 31)][int]$Days = 7,
  [ValidateRange(10, 5000)][int]$MaxPerId = 1000
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))
. ([System.IO.Path]::Combine($PSScriptRoot, '_doctor.ps1'))

# What the doctor can tell of the services of Windows (DO-09): for a short, closed list of them, whether each is running, how it is set to start and which of the others on the list it needs directly;
# and what the Service Control Manager wrote in the System log, in the last days, of trouble with them (a service that did not start, that did not answer in time, that ended with an error or
# without warning). It reads only the services of the list, one by one: nothing is enumerated, so a service of another maker is not read, counted or named. It does NOT use WMI (asking WMI starts the
# WMI service when it is stopped and enabled, and the doctor must not change what it looks at): the state comes from the Service Control Manager and the rest from the key of the service in the
# registry, which is opened for reading only. It never starts, stops or changes a service, and sends nothing to anyone.
#
# What it prints is a name of the list and a word of a closed list for each state and start, numbers, days as numbers and one word (see Get-GapCode) for a part that it could not read, and
# nothing else: not what Windows calls a service, not its command, its account or its description. A record of the log names its service by a name that is only MATCHED to the short names and the
# display names of the list (which are read from this PC and never printed); a record that matches none is told as no service, and never as the service of another maker. Each id of the log that
# was asked says what it gave, so that a noisy service that fills the limit for an id is seen as a cut id and not as a quiet one.
#
# The table is held to src/shared/hive/doctor/services.ts by a test: a service or an id that is here and not there (or the other way round) fails it.

$Services = @(
  'RpcSs', 'RpcEptMapper', 'DcomLaunch', 'EventLog', 'Winmgmt', 'Schedule', 'ProfSvc', 'Power', 'PlugPlay', 'CryptSvc', 'BFE',
  'wuauserv', 'BITS', 'TrustedInstaller', 'msiserver',
  'Dhcp', 'Dnscache', 'NlaSvc', 'netprofm', 'LanmanWorkstation', 'WlanSvc',
  'Audiosrv', 'AudioEndpointBuilder', 'Spooler',
  'mpssvc', 'WinDefend', 'wscsvc',
  'W32Time', 'SysMain', 'WSearch', 'DiagTrack', 'bthserv'
)

# The records of the Service Control Manager that are counted, and where the name of the service is in each (the first value, or the second where the first is a time in milliseconds).
$FailureIds = @(7000, 7001, 7009, 7011, 7023, 7024, 7031, 7034)
$FailureAt = @{ 7000 = 0; 7001 = 0; 7009 = 1; 7011 = 1; 7023 = 0; 7024 = 0; 7031 = 0; 7034 = 0 }

# The longest that the log may take: an id that is not reached by then is not read (told as a time out), and what was read before stands.
$BudgetMs = 25000
$script:EventsDeadline = [DateTime]::UtcNow.AddMilliseconds($BudgetMs)

try {
  $items = [System.Collections.Generic.List[string]]::new()
  $absent = [System.Collections.Generic.List[string]]::new()
  $failures = [System.Collections.Generic.List[string]]::new()
  $ids = [System.Collections.Generic.List[string]]::new()
  $unread = [System.Collections.Generic.List[string]]::new()
  $gaps = New-Gaps
  $told = @{}

  # A gap is told once for each part and word, however many services or ids it came from.
  $tell = {
    param([string]$Part, [string]$Code)
    $key = $Part + '|' + $Code
    if (-not $told.ContainsKey($key)) {
      $told[$key] = $true
      Add-Gap $gaps $Part $Code
    }
  }

  # The short name of the list in the case that the list has it, for a name that is any case of one of them: what is printed is the list's own.
  $canonical = @{}
  foreach ($name in $Services) { $canonical[$name.ToLowerInvariant()] = $name }

  if (-not (Test-WindowsHere)) {
    # Services are Windows': anywhere else it is a part that this PC does not offer.
    $unread.Add('services')
    $unread.Add('failures')
    & $tell 'services' 'unsupported'
    & $tell 'system-log' 'unsupported'
  } else {
    $facts = @{}
    $incomplete = $false
    foreach ($name in $Services) {
      try {
        $one = Get-ServiceFacts $name
        if ($null -eq $one) {
          $absent.Add('"' + $name + '"')
          continue
        }
        $facts[$name] = $one
        $needs = [System.Collections.Generic.List[string]]::new()
        $others = [bool]$one.NeedsGroups
        foreach ($need in @($one.Needs)) {
          $known = $canonical[([string]$need).ToLowerInvariant()]
          if ($null -eq $known) { $others = $true; continue }
          if ($known -ne $name -and -not $needs.Contains('"' + $known + '"')) { $needs.Add('"' + $known + '"') }
        }
        $items.Add('{"name":"' + $name + '","state":"' + [string]$one.State + '","start":"' + [string]$one.Start + '","needs":[' + [string]::Join(',', $needs) + '],"needsOthers":' + (ConvertTo-JsonBool $others) + '}')
      } catch {
        $incomplete = $true
        & $tell 'services' (Get-GapCode $_.Exception)
      }
    }
    if ($incomplete) { $unread.Add('services') }

    # The names that a record may hold for a service of the list: its short name and its display name, in lower case; a name that two of them have is given to neither.
    $tokens = @{}
    $twice = @{}
    foreach ($name in $facts.Keys) {
      foreach ($token in @($name, [string]$facts[$name].DisplayName)) {
        $lower = ([string]$token).Trim().ToLowerInvariant()
        if ($lower.Length -eq 0) { continue }
        if ($tokens.ContainsKey($lower) -and $tokens[$lower] -ne $name) { $twice[$lower] = $true } else { $tokens[$lower] = $name }
      }
    }
    foreach ($lower in $twice.Keys) { $tokens.Remove($lower) }

    try {
      $since = (Get-Date).AddDays(-$Days)
      $script:EventsStopped = $null
      $script:EventsReached = $null
      $records = Read-WatchedEvents @{ Provider = 'Service Control Manager'; Ids = $FailureIds } $since $MaxPerId
      $made = Get-ServiceFailureGroups $records $tokens $FailureAt $FailureIds $Services $MaxPerId
      foreach ($line in $made.Lines) { $failures.Add($line) }
      if ($null -ne $script:EventsReached) {
        # An id whose query failed part way has told what it gave before: it is listed too (the log is named as not read in full), so that what it gave is not refused as of no query.
        $listed = [System.Collections.Generic.List[int]]::new()
        foreach ($id in @($script:EventsReached)) { $listed.Add([int]$id) }
        foreach ($id in $FailureIds) {
          if (-not $listed.Contains([int]$id) -and [int]$made.Returned[[string]$id] -gt 0) { $listed.Add([int]$id) }
        }
        foreach ($id in $listed) {
          $count = [int]$made.Returned[[string]$id]
          $ids.Add('{"id":' + [string]$id + ',"returned":' + [string]$count + ',"cut":' + (ConvertTo-JsonBool ($count -ge $MaxPerId)) + '}')
        }
      }
      # What was read of the ids that were reached is told, and the log is named as not read in full, and why, when some id was not reached.
      if ($null -ne $script:EventsStopped) {
        $unread.Add('failures')
        & $tell 'system-log' (Get-GapCode $script:EventsStopped)
      }
    } catch {
      $unread.Add('failures')
      & $tell 'system-log' (Get-GapCode $_.Exception)
    }
  }

  $parts = [System.Collections.Generic.List[string]]::new()
  foreach ($part in $unread) { $parts.Add('"' + $part + '"') }
  Write-Result ('{"takenAt":' + (ConvertTo-JsonInt (Get-NowMs)) +
    ',"windowDays":' + [string]$Days +
    ',"services":[' + [string]::Join(',', $items) + ']' +
    ',"absent":[' + [string]::Join(',', $absent) + ']' +
    ',"failures":[' + [string]::Join(',', $failures) + ']' +
    ',"ids":[' + [string]::Join(',', $ids) + ']' +
    ',"unread":[' + [string]::Join(',', $parts) + ']' +
    ',"gaps":' + (ConvertTo-GapsJson $gaps) + '}')
} catch {
  Exit-Failure 'failed' 'The services could not be read.'
}

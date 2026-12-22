[CmdletBinding()]
param(
  [ValidateRange(1, 31)][int]$Days = 7,
  [ValidateRange(10, 5000)][int]$MaxPerId = 1000
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))
. ([System.IO.Path]::Combine($PSScriptRoot, '_doctor.ps1'))

# What the System log of Windows holds of a short list of events that say something about the health of a PC: that it shut down or restarted without warning, that Windows stopped with
# a blue screen (and its stop code), that a drive reported errors or had to retry, that the hardware reported an error (and whether it corrected it), that the graphics driver was reset,
# that Windows ran short of virtual memory, that the firmware held the processor back and that a Windows update failed. It reads the System log only (an ordinary program cannot write
# to it; the Application log can be written by any program, and the Security log is nobody's business here), one query for each id of each provider of the table below, so that an id that
# is noisy fills its own share of records and no other's (a week of one id of a provider would otherwise hide an older, rarer id of the same provider).
#
# It never reads the text of a record, never renders one and never prints one: what it prints is, for each id, level and (for a blue screen) stop code, how many records there are,
# on how many different days, when the newest was written, and whether the query of that id reached its limit; and one word of a closed list (see Get-GapCode) for a provider that it could
# not read. A record of another provider, of another id or of a level that is no critical, error or warning is not asked for. It sends nothing to anyone and changes nothing.
#
# The table is held to src/shared/hive/doctor/events.ts by a test: a provider or an id that is here and not there (or the other way round) fails it.

$Watched = @(
  @{ Provider = 'Microsoft-Windows-Kernel-Power'; Ids = @(41) },
  @{ Provider = 'EventLog'; Ids = @(6008) },
  @{ Provider = 'Microsoft-Windows-WER-SystemErrorReporting'; Ids = @(1001); StopCodeId = 1001 },
  @{ Provider = 'disk'; Ids = @(7, 11, 52, 51, 153) },
  @{ Provider = 'Ntfs'; Ids = @(55) },
  @{ Provider = 'storahci'; Ids = @(129) },
  @{ Provider = 'stornvme'; Ids = @(129) },
  @{ Provider = 'Microsoft-Windows-WHEA-Logger'; Ids = @(17, 18, 19, 47) },
  @{ Provider = 'Display'; Ids = @(4101) },
  @{ Provider = 'Microsoft-Windows-Resource-Exhaustion-Detector'; Ids = @(2004) },
  @{ Provider = 'Microsoft-Windows-Kernel-Processor-Power'; Ids = @(37) },
  @{ Provider = 'Microsoft-Windows-WindowsUpdateClient'; Ids = @(20, 31) }
)

# The longest that all the queries together may take: a provider that is not reached by then is told as one that could not be read, and not waited for. The time is looked at before each
# provider here and before each id in Read-WatchedEvents (through `$script:EventsDeadline`): a provider whose ids were not all reached keeps what it read and is told as not read in full.
$BudgetMs = 40000
$script:EventsDeadline = [DateTime]::UtcNow.AddMilliseconds($BudgetMs)

try {
  $groups = [System.Collections.Generic.List[string]]::new()
  $unread = [System.Collections.Generic.List[string]]::new()
  $gaps = New-Gaps
  $told = @{}
  $clock = [System.Diagnostics.Stopwatch]::StartNew()

  # A gap is told once for each word, however many providers it came from.
  $tell = {
    param([string]$Code)
    if (-not $told.ContainsKey($Code)) {
      $told[$Code] = $true
      Add-Gap $gaps 'system-log' $Code
    }
  }

  if (-not (Test-WindowsHere)) {
    # The log of Windows is Windows': anywhere else it is a part that this PC does not offer.
    foreach ($watch in $Watched) { $unread.Add($watch.Provider) }
    & $tell 'unsupported'
  } else {
    $since = (Get-Date).AddDays(-$Days)
    foreach ($watch in $Watched) {
      if ($clock.ElapsedMilliseconds -gt $BudgetMs) {
        $unread.Add($watch.Provider)
        & $tell 'timeout'
        continue
      }
      try {
        $script:EventsStopped = $null
        $records = Read-WatchedEvents $watch $since $MaxPerId
        $lines = Get-EventGroups $watch $records $MaxPerId
        foreach ($line in $lines) { $groups.Add($line) }
        # What was read of the ids that were reached is told (a count that was made is a right count, as far as it goes); the provider is named as one that was not read in full, and why, so that the
        # reader of the counts takes them for the least that there is, and not for the whole of it.
        if ($null -ne $script:EventsStopped) {
          $unread.Add($watch.Provider)
          & $tell (Get-GapCode $script:EventsStopped)
        }
      } catch {
        $unread.Add($watch.Provider)
        & $tell (Get-GapCode $_.Exception)
      }
    }
  }

  $names = [System.Collections.Generic.List[string]]::new()
  foreach ($name in $unread) { $names.Add('"' + $name + '"') }
  Write-Result ('{"takenAt":' + (ConvertTo-JsonInt (Get-NowMs)) +
    ',"windowDays":' + [string]$Days +
    ',"groups":[' + [string]::Join(',', $groups) + ']' +
    ',"unread":[' + [string]::Join(',', $names) + ']' +
    ',"gaps":' + (ConvertTo-GapsJson $gaps) + '}')
} catch {
  Exit-Failure 'failed' 'The system log could not be read.'
}

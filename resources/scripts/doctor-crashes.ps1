[CmdletBinding()]
param(
  [ValidateRange(1, 31)][int]$Days = 7,
  [ValidateRange(10, 5000)][int]$MaxPerId = 1000
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))
. ([System.IO.Path]::Combine($PSScriptRoot, '_doctor.ps1'))

# What the Application log of Windows holds of programs that crashed (Application Error, id 1000) or stopped responding (Application Hang, id 1002) in the last days: for each program,
# how many times, on how many days, when the last one was, and for a crash the code of the exception. One query for each of the two ids. The name of the file of a program and the code
# are all that is read of a record (see Get-CrashGroups): never a path, a version, a module or any text. Any program can write to this log, so what a record says is data and no more.
# It sends nothing to anyone and changes nothing.
#
# The two rows are held to src/shared/hive/doctor/crashes.ts by a test.

$Watched = @(
  @{ Log = 'Application'; Provider = 'Application Error'; Ids = @(1000) },
  @{ Log = 'Application'; Provider = 'Application Hang'; Ids = @(1002); Levels = @(1, 2, 3, 4) }
)
$Kinds = @{ 1000 = 'crash'; 1002 = 'hang' }

# The longest that the two queries together may take.
$BudgetMs = 30000
$script:EventsDeadline = [DateTime]::UtcNow.AddMilliseconds($BudgetMs)

try {
  $records = [System.Collections.Generic.List[object]]::new()
  $reached = [System.Collections.Generic.List[int]]::new()
  $unread = $false
  $gaps = New-Gaps
  $told = @{}

  # A gap is told once for each word, however many queries it came from.
  $tell = {
    param([string]$Code)
    if (-not $told.ContainsKey($Code)) {
      $told[$Code] = $true
      Add-Gap $gaps 'application-log' $Code
    }
  }

  if (-not (Test-WindowsHere)) {
    $unread = $true
    & $tell 'unsupported'
  } else {
    $since = (Get-Date).AddDays(-$Days)
    foreach ($watch in $Watched) {
      try {
        $script:EventsStopped = $null
        $read = Read-WatchedEvents $watch $since $MaxPerId
        foreach ($record in $read) { $records.Add($record) }
        foreach ($id in @($script:EventsReached)) { $reached.Add([int]$id) }
        if ($null -ne $script:EventsStopped) {
          $unread = $true
          & $tell (Get-GapCode $script:EventsStopped)
        }
      } catch {
        $unread = $true
        & $tell (Get-GapCode $_.Exception)
      }
    }
  }

  $made = Get-CrashGroups $records $Kinds
  $ids = [System.Collections.Generic.List[string]]::new()
  foreach ($id in $reached) {
    $count = [int]$made.Returned[[string]$id]
    $ids.Add('{"id":' + [string]$id + ',"returned":' + [string]$count + ',"cut":' + (ConvertTo-JsonBool ($count -ge $MaxPerId)) + '}')
  }

  Write-Result ('{"takenAt":' + (ConvertTo-JsonInt (Get-NowMs)) +
    ',"windowDays":' + [string]$Days +
    ',"groups":[' + [string]::Join(',', $made.Lines) + ']' +
    ',"others":' + [string]$made.Others +
    ',"ids":[' + [string]::Join(',', $ids) + ']' +
    ',"unread":' + (ConvertTo-JsonBool $unread) +
    ',"gaps":' + (ConvertTo-GapsJson $gaps) + '}')
} catch {
  Exit-Failure 'failed' 'The application log could not be read.'
}

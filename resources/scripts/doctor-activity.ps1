param(
  [ValidateRange(200, 5000)][int]$SampleMs = 1000
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))
. ([System.IO.Path]::Combine($PSScriptRoot, '_doctor.ps1'))

# How busy the drives and the graphics processor were over a short sample (DO-02). A helper of its own, so that counters that are slow or missing cost only their own part and
# nothing of the check of the PC or of a fix. Like the processors, both are read from the raw counters of WMI (called the same in every language of Windows), twice.
#
# A drive: the share of the time that it was not idle, from its counter of idle time and that counter's own base. A drive is a physical one, with the letters on it (never its
# name or serial number).
#
# The graphics processor: each instance is one process on one engine of one adapter. The figure is that of the busiest engine (the sum of its processes), as Task Manager's
# is; the programs that used it are named by the name of their process.

$diskQuery = "SELECT Name, PercentIdleTime, PercentIdleTime_Base FROM Win32_PerfRawData_PerfDisk_PhysicalDisk WHERE Name <> '_Total'"
$gpuQuery = 'SELECT Name, UtilizationPercentage, Timestamp_Sys100NS FROM Win32_PerfRawData_GPUPerformanceCounters_GPUEngine'
$maxPrograms = 3
$maxDisks = 32

function Read-Sample {
  param([string]$Query, [string]$Value, [string]$Base)
  $sample = @{}
  foreach ($row in (Get-Rows $Query)) {
    if ($null -eq $row[$Value] -or $null -eq $row[$Base]) { continue }
    $sample[[string]$row['Name']] = @([double]$row[$Value], [double]$row[$Base])
  }
  return $sample
}

# What went by between two samples of each instance that is in both: the counter and its base. An instance that began, ended or started again in between says nothing.
function Get-Deltas {
  param($First, $Second)
  $deltas = @{}
  foreach ($name in $First.Keys) {
    if (-not $Second.ContainsKey($name)) { continue }
    $value = $Second[$name][0] - $First[$name][0]
    $base = $Second[$name][1] - $First[$name][1]
    if ($base -le 0 -or $value -lt 0) { continue }
    $deltas[$name] = @($value, $base)
  }
  return $deltas
}

function Get-Share {
  param([double]$Value)
  if ($Value -lt 0) { return 0.0 }
  if ($Value -gt 100) { return 100.0 }
  return $Value
}

# The drives, each by its number and the letters on it: "0 C: D:" is drive 0 with C: and D:.
function Format-Disks {
  param($Deltas)
  $rows = [System.Collections.Generic.List[string]]::new()
  foreach ($name in @($Deltas.Keys | Sort-Object)) {
    if ($rows.Count -ge $maxDisks) { break }
    $found = [System.Text.RegularExpressions.Regex]::Match([string]$name, '^(\d{1,3})((?: [A-Za-z]:)*)$')
    if (-not $found.Success) { continue }
    $busy = Get-Share (100.0 * (1.0 - ($Deltas[$name][0] / $Deltas[$name][1])))
    $letters = @($found.Groups[2].Value.Trim().ToUpperInvariant().Split(' ') | Where-Object { $_ } | ForEach-Object { ConvertTo-JsonString $_ })
    $rows.Add('{"disk":' + [int]$found.Groups[1].Value + ',"drives":[' + [string]::Join(',', $letters) + '],"busyPercent":' + (ConvertTo-JsonDouble $busy) + '}')
  }
  if ($rows.Count -eq 0) { return $null }
  return '[' + [string]::Join(',', $rows) + ']'
}

# The busiest engine of the adapters and the processes that used it. `$Started` is the moment of the first sample: a process that began after it is another one that was given the
# id of one that used the engine, and is not named.
function Format-Gpu {
  param($Deltas, [long]$Started)
  $engines = @{}
  foreach ($name in $Deltas.Keys) {
    $found = [System.Text.RegularExpressions.Regex]::Match([string]$name, '^pid_(\d+)_(luid_0x[0-9A-Fa-f]+_0x[0-9A-Fa-f]+_phys_\d+_eng_\d+)_engtype_')
    if (-not $found.Success) { continue }
    $engine = $found.Groups[2].Value
    $id = [int]$found.Groups[1].Value
    if (-not $engines.ContainsKey($engine)) { $engines[$engine] = @{ Total = 0.0; Processes = @{} } }
    $share = 100.0 * $Deltas[$name][0] / $Deltas[$name][1]
    $engines[$engine].Total += $share
    $engines[$engine].Processes[$id] = [double]$engines[$engine].Processes[$id] + $share
  }
  if ($engines.Count -eq 0) { return $null }
  $busiest = $null
  foreach ($engine in $engines.Keys) {
    if ($null -eq $busiest -or $engines[$engine].Total -gt $engines[$busiest].Total) { $busiest = $engine }
  }
  $programs = [System.Collections.Generic.List[string]]::new()
  $ids = @($engines[$busiest].Processes.Keys | Where-Object { $engines[$busiest].Processes[$_] -ge 10 } |
      Sort-Object { $engines[$busiest].Processes[$_] } -Descending)
  foreach ($id in $ids) {
    if ($programs.Count -ge $maxPrograms) { break }
    if ($id -le 4) { continue }
    $name = Get-ProgramOf $id $Started
    if ($null -eq $name) { continue }
    $programs.Add('{"name":' + (ConvertTo-JsonString $name) + ',"percent":' + (ConvertTo-JsonDouble (Get-Share $engines[$busiest].Processes[$id])) + '}')
  }
  return '{"percent":' + (ConvertTo-JsonDouble (Get-Share $engines[$busiest].Total)) + ',"programs":[' + [string]::Join(',', $programs) + ']}'
}

try {
  $gaps = New-Gaps
  $disksJson = $null
  $gpuJson = $null
  $windowMs = 0.0
  $diskFirst = $null
  $gpuFirst = $null
  $started = Get-NowMs
  $watch = [System.Diagnostics.Stopwatch]::StartNew()

  try { $diskFirst = Read-Sample $diskQuery 'PercentIdleTime' 'PercentIdleTime_Base' } catch { Add-Gap $gaps 'drive-activity' (Get-GapCode $_.Exception) }
  try { $gpuFirst = Read-Sample $gpuQuery 'UtilizationPercentage' 'Timestamp_Sys100NS' } catch { Add-Gap $gaps 'gpu' (Get-GapCode $_.Exception) }
  [System.Threading.Thread]::Sleep($SampleMs)

  if ($null -ne $diskFirst) {
    try {
      $deltas = Get-Deltas $diskFirst (Read-Sample $diskQuery 'PercentIdleTime' 'PercentIdleTime_Base')
      $disksJson = Format-Disks $deltas
      if ($null -eq $disksJson) { Add-Gap $gaps 'drive-activity' 'unavailable' }
    } catch {
      Add-Gap $gaps 'drive-activity' (Get-GapCode $_.Exception)
    }
  }
  if ($null -ne $gpuFirst) {
    try {
      $deltas = Get-Deltas $gpuFirst (Read-Sample $gpuQuery 'UtilizationPercentage' 'Timestamp_Sys100NS')
      # Its base is the time itself, in units of 100 nanoseconds.
      if ($deltas.Count -gt 0) { $windowMs = (@($deltas.Values)[0])[1] / 10000.0 }
      $gpuJson = Format-Gpu $deltas $started
      if ($null -eq $gpuJson) { Add-Gap $gaps 'gpu' 'unavailable' }
    } catch {
      Add-Gap $gaps 'gpu' (Get-GapCode $_.Exception)
    }
  }
  if ($windowMs -le 0) { $windowMs = $watch.ElapsedMilliseconds }

  if ($null -eq $disksJson) { $disksJson = 'null' }
  if ($null -eq $gpuJson) { $gpuJson = 'null' }
  Write-Result ('{"takenAt":' + (ConvertTo-JsonInt (Get-NowMs)) +
    ',"windowMs":' + (ConvertTo-JsonInt $windowMs) +
    ',"disks":' + $disksJson +
    ',"gpu":' + $gpuJson +
    ',"gaps":' + (ConvertTo-GapsJson $gaps) + '}')
} catch {
  Exit-Failure 'failed' 'The drives and the graphics processor could not be read.'
}

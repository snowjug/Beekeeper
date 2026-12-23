param(
  [ValidateRange(200, 5000)][int]$SampleMs = 1000,
  [int]$SkipPid = 0
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))
. ([System.IO.Path]::Combine($PSScriptRoot, '_doctor.ps1'))

# The processes that use the PC, one row for each: how much of all the processors it used over a short sample, the memory that it holds for itself (its private
# working set: the memory that it would free if it ended, and the figure that Task Manager shows as "Memory"), when it began and whether it has a window. The
# caller groups the rows into programs, takes the heaviest and holds them to its own checks of what a name may be.
#
# The processor use and the memory come from the raw counters of the processes (a WMI class, which has the same name in every language of Windows) read twice, a
# moment apart: the raw counter of a process counts the time that it was busy, so its share of one processor is 100 * (busy time / time that went by), and of the
# whole PC that divided by the number of processors. A process that began after the first sample has no share (null), and one that cannot be told is null and never
# a zero. This script and the helper that reads it are never counted: the process that runs this script, and the one that started it (`SkipPid`).

$processQuery = 'SELECT IDProcess, PercentProcessorTime, Timestamp_Sys100NS, WorkingSetPrivate FROM Win32_PerfRawData_PerfProc_Process'
# More rows than this are never written: a PC does not have so many processes that matter, and what is written must stay small.
$maxRows = 1500

function Read-ProcessSample {
  $sample = @{}
  foreach ($row in (Get-Rows $processQuery)) {
    $id = [int]$row['IDProcess']
    # 0 is the idle time of the processors and 4 is the system itself: they are no programs.
    if ($id -le 4) { continue }
    $held = $null
    if ($null -ne $row['WorkingSetPrivate']) { $held = [double]$row['WorkingSetPrivate'] }
    $sample[$id] = @([double]$row['PercentProcessorTime'], [double]$row['Timestamp_Sys100NS'], $held)
  }
  return $sample
}

function Read-TotalMemory {
  $rows = Get-Rows 'SELECT TotalVisibleMemorySize FROM Win32_OperatingSystem'
  if ($rows.Length -eq 0) { throw [System.InvalidOperationException]::new('No operating system was read.') }
  return [double]$rows[0]['TotalVisibleMemorySize'] * 1024
}

try {
  $gaps = New-Gaps
  $cores = [Environment]::ProcessorCount
  $rows = [System.Collections.Generic.List[string]]::new()
  $cut = $false
  $windowMs = 0
  $total = 0.0

  try {
    $total = Read-TotalMemory
    $first = Read-ProcessSample
    $watch = [System.Diagnostics.Stopwatch]::StartNew()
    [System.Threading.Thread]::Sleep($SampleMs)
    $second = Read-ProcessSample
    $windowMs = $watch.ElapsedMilliseconds

    $processes = [System.Diagnostics.Process]::GetProcesses()
    try {
      foreach ($process in $processes) {
        $id = $process.Id
        if ($id -le 4 -or $id -eq $PID -or $id -eq $SkipPid) { continue }
        if (-not $second.ContainsKey($id)) { continue }
        if ($rows.Count -ge $maxRows) { $cut = $true; break }
        $now = $second[$id]
        $share = $null
        if ($first.ContainsKey($id)) {
          $before = $first[$id]
          $elapsed = $now[1] - $before[1]
          $busy = $now[0] - $before[0]
          if ($elapsed -gt 0 -and $busy -ge 0) {
            $share = 100.0 * ($busy / $elapsed) / $cores
            if ($share -gt 100) { $share = 100.0 }
          }
        }
        $window = $null
        try { $window = ($process.MainWindowHandle -ne [IntPtr]::Zero) } catch { $window = $null }
        $rows.Add('{"pid":' + $id +
          ',"name":' + (ConvertTo-JsonString $process.ProcessName) +
          ',"cpu":' + (ConvertTo-JsonDouble $share) +
          ',"ws":' + (ConvertTo-JsonInt $now[2]) +
          ',"start":' + (ConvertTo-JsonInt (Get-StartMs $process)) +
          ',"window":' + (ConvertTo-JsonNullableBool $window) + '}')
      }
    } finally {
      foreach ($process in $processes) { $process.Dispose() }
    }
  } catch {
    $rows.Clear()
    $cut = $false
    Add-Gap $gaps 'programs' (Get-GapCode $_.Exception)
  }

  Write-Result ('{"takenAt":' + (ConvertTo-JsonInt (Get-NowMs)) +
    ',"windowMs":' + (ConvertTo-JsonInt $windowMs) +
    ',"cores":' + $cores +
    ',"totalMemoryBytes":' + (ConvertTo-JsonInt $total) +
    ',"processes":[' + [string]::Join(',', $rows) + ']' +
    ',"cut":' + (ConvertTo-JsonBool $cut) +
    ',"gaps":' + (ConvertTo-GapsJson $gaps) + '}')
} catch {
  Exit-Failure 'failed' 'The programs could not be read.'
}

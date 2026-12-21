param(
  [ValidateRange(200, 5000)][int]$SampleMs = 1000
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))
. ([System.IO.Path]::Combine($PSScriptRoot, '_doctor.ps1'))

# How the PC is doing, in numbers: how busy the processors were over a short sample, the memory, the fixed disks and how long the PC has been on. Each part is read
# on its own, and a part that could not be read is null and is told in "gaps" by one word (see Get-GapCode): a part that is not known is never a zero.
#
# The processors are read from the raw counters of every processor, twice, a moment apart. They are WMI classes, which are called the same in every language of
# Windows, where the paths of the performance counters are translated. The raw counter of a processor counts its idle time, so how busy it was is
# 100 * (1 - idle time / time that went by), and the PC is the mean of its processors.

$processorQuery = "SELECT Name, PercentProcessorTime, Timestamp_Sys100NS FROM Win32_PerfRawData_PerfOS_Processor WHERE Name <> '_Total'"

function Read-ProcessorSample {
  $sample = @{}
  foreach ($row in (Get-Rows $processorQuery)) {
    $sample[[string]$row['Name']] = @([double]$row['PercentProcessorTime'], [double]$row['Timestamp_Sys100NS'])
  }
  return $sample
}

function Read-Cpu {
  $first = Read-ProcessorSample
  [System.Threading.Thread]::Sleep($SampleMs)
  $second = Read-ProcessorSample
  $busy = 0.0
  $elapsedTotal = 0.0
  $count = 0
  foreach ($name in $first.Keys) {
    if (-not $second.ContainsKey($name)) { continue }
    $idle = $second[$name][0] - $first[$name][0]
    $elapsed = $second[$name][1] - $first[$name][1]
    if ($elapsed -le 0) { continue }
    $share = 100.0 * (1.0 - ($idle / $elapsed))
    if ($share -lt 0) { $share = 0.0 }
    if ($share -gt 100) { $share = 100.0 }
    $busy += $share
    $elapsedTotal += $elapsed
    $count++
  }
  if ($count -eq 0) { throw [System.InvalidOperationException]::new('No processor could be read.') }
  # The time is in units of 100 nanoseconds.
  return '{"percent":' + (ConvertTo-JsonDouble ($busy / $count)) +
    ',"cores":' + $count +
    ',"windowMs":' + (ConvertTo-JsonInt ($elapsedTotal / $count / 10000.0)) + '}'
}

function Read-OperatingSystem {
  $rows = Get-Rows 'SELECT TotalVisibleMemorySize, FreePhysicalMemory, TotalVirtualMemorySize, FreeVirtualMemory, LastBootUpTime FROM Win32_OperatingSystem'
  if ($rows.Length -eq 0) { throw [System.InvalidOperationException]::new('No operating system was read.') }
  return $rows[0]
}

# Memory in use is what is not available: the total less what is free or can be given up at once. How much of the commit limit (memory and paging file) is
# promised is read from the same row.
function Read-Memory {
  param($System)
  $total = [double]$System['TotalVisibleMemorySize'] * 1024
  $available = [double]$System['FreePhysicalMemory'] * 1024
  if ($total -le 0 -or $available -lt 0 -or $available -gt $total) { throw [System.InvalidOperationException]::new('The memory was not read.') }
  $commit = $null
  $limit = [double]$System['TotalVirtualMemorySize']
  if ($limit -gt 0) {
    $promised = 100.0 * (1.0 - ([double]$System['FreeVirtualMemory'] / $limit))
    if ($promised -ge 0 -and $promised -le 100) { $commit = $promised }
  }
  return '{"totalBytes":' + (ConvertTo-JsonInt $total) +
    ',"availableBytes":' + (ConvertTo-JsonInt $available) +
    ',"commitPercent":' + (ConvertTo-JsonDouble $commit) + '}'
}

function Read-Uptime {
  param($System)
  $boot = [System.Management.ManagementDateTimeConverter]::ToDateTime([string]$System['LastBootUpTime'])
  $seconds = ([DateTime]::Now - $boot).TotalSeconds
  if ($seconds -lt 0) { throw [System.InvalidOperationException]::new('The start was not read.') }
  return ConvertTo-JsonInt $seconds
}

# The drives that are in this PC (fixed disks): not the optical drives, the removable ones or the shares.
function Read-Disks {
  $disks = [System.Collections.Generic.List[string]]::new()
  foreach ($row in (Get-Rows 'SELECT DeviceID, Size, FreeSpace FROM Win32_LogicalDisk WHERE DriveType = 3')) {
    if ($null -eq $row['Size'] -or $null -eq $row['FreeSpace']) { continue }
    $size = [double]$row['Size']
    $free = [double]$row['FreeSpace']
    if ($size -le 0 -or $free -lt 0 -or $free -gt $size) { continue }
    $disks.Add('{"drive":' + (ConvertTo-JsonString ([string]$row['DeviceID'])) +
      ',"totalBytes":' + (ConvertTo-JsonInt $size) +
      ',"freeBytes":' + (ConvertTo-JsonInt $free) + '}')
  }
  return '[' + [string]::Join(',', $disks) + ']'
}

try {
  $gaps = New-Gaps
  $cpuJson = 'null'
  $memoryJson = 'null'
  $uptimeJson = 'null'
  $disksJson = '[]'

  try {
    $cpuJson = Read-Cpu
  } catch {
    Add-Gap $gaps 'cpu' (Get-GapCode $_.Exception)
  }

  $system = $null
  try {
    $system = Read-OperatingSystem
  } catch {
    $code = Get-GapCode $_.Exception
    Add-Gap $gaps 'memory' $code
  }
  if ($null -ne $system) {
    try {
      $memoryJson = Read-Memory $system
    } catch {
      Add-Gap $gaps 'memory' (Get-GapCode $_.Exception)
    }
    # How long the PC has been on is not a part of its own: if it cannot be read it is null, and nothing says that it was not read.
    try {
      $uptimeJson = Read-Uptime $system
    } catch {
      $uptimeJson = 'null'
    }
  }

  try {
    $disksJson = Read-Disks
  } catch {
    Add-Gap $gaps 'disks' (Get-GapCode $_.Exception)
  }

  Write-Result ('{"takenAt":' + (ConvertTo-JsonInt (Get-NowMs)) +
    ',"cpu":' + $cpuJson +
    ',"memory":' + $memoryJson +
    ',"disks":' + $disksJson +
    ',"uptimeSeconds":' + $uptimeJson +
    ',"gaps":' + (ConvertTo-GapsJson $gaps) + '}')
} catch {
  Exit-Failure 'failed' 'The PC could not be read.'
}

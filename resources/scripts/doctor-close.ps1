param(
  [Parameter(Mandatory = $true)][string]$Targets,
  [Parameter(Mandatory = $true)][ValidateSet('polite', 'force')][string]$Mode,
  [ValidateRange(500, 15000)][int]$WaitMs = 5000,
  [string]$CacheDir = ''
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))
. ([System.IO.Path]::Combine($PSScriptRoot, '_doctor.ps1'))
. ([System.IO.Path]::Combine($PSScriptRoot, '_windows.ps1'))

# Asks the processes of one program to close (like the X button of their windows), or ends them at once, and waits until they are gone.
#
# $Targets is "pid:start:name|pid:start:name": the id of a process, the moment it began as epoch milliseconds (the number that doctor-programs.ps1 gave) and its
# name as hexadecimal digits (the UTF-8 of it, so that nothing in a name is read as a part of the command line). A process is closed only when it is the one that
# was measured: its id, its name and the moment that it began are all as they were. Windows uses an id again for another program once the first has ended, so an id
# is no name of a process; a target that is not that process any more is left alone and counted as gone. Each process is taken hold of by a handle of its own BEFORE
# anything is read of it and until the end (see Get-HeldTarget in _doctor.ps1): Windows gives its id to another program only when no handle to it is open, so what is
# checked is what is closed or ended, and an id cannot go to another program in between. A process that cannot be held (one that runs with more rights) is left alone.
#
# Prints {"verified":n,"ended":n,"remaining":n,"denied":n,"gone":n}: how many of the targets were the processes that were measured (held, or that Windows would not let
# this script hold), how many of those had ended when the wait was over, how many were still running, how many Windows would not let this end (a program that runs with
# more rights), and how many were not running as measured at the start.

# A name is at most 60 letters (`MAX_PROGRAM_NAME`), each of at most four bytes of UTF-8, as two digits for each byte: 480 digits.
$targetShape = '^[0-9]{1,10}:[0-9]{10,15}:[0-9a-f]{2,480}$'

try {
  $wanted = [System.Collections.Generic.List[object]]::new()
  foreach ($target in $Targets.Split('|')) {
    if (-not [System.Text.RegularExpressions.Regex]::IsMatch($target, $targetShape)) {
      Exit-Failure 'invalid-argument' 'The targets were not understood.'
    }
    $parts = $target.Split(':')
    $name = ConvertFrom-HexText $parts[2]
    if ($null -eq $name -or $name.Length -eq 0) { Exit-Failure 'invalid-argument' 'The targets were not understood.' }
    $wanted.Add(@([int]$parts[0], [long]$parts[1], $name))
  }

  $verified = [System.Collections.Generic.List[object]]::new()
  # The processes that were the ones measured but that Windows will not let this script hold: nothing is done to them.
  $unheld = 0
  $gone = 0
  $pinReady = $false
  foreach ($want in $wanted) {
    # This script is never one of the programs that it closes.
    if ($want[0] -eq $PID) {
      $gone++
      continue
    }
    $process = $null
    try {
      $process = [System.Diagnostics.Process]::GetProcessById($want[0])
    } catch {
      $gone++
      continue
    }
    # The code that holds a process by a handle of its own is made ready once, for the first process that there is (Windows only: if it cannot be had, nothing is closed, since
    # nothing may be done to a process that is not held).
    if (-not $pinReady) {
      Import-DoctorPin -CacheDir $CacheDir
      $pinReady = $true
    }
    $held = Get-HeldTarget $process $want[1] $want[2]
    if ($held -eq 'held') {
      $verified.Add($process)
      continue
    }
    if ($held -eq 'denied') { $unheld++ } else { $gone++ }
    $process.Dispose()
  }

  $denied = 0
  $ended = 0
  try {
    if ($verified.Count -gt 0) {
      if ($Mode -eq 'polite') {
        Import-WindowsHelper -CacheDir $CacheDir
        foreach ($process in $verified) {
          # Every process that was checked is waited for, whether or not Windows took the message: a program that refuses it (one that runs with more rights cannot be
          # posted to by one that does not) keeps running, and is told as a program that is still running.
          [void][Beekeeper.Windows]::Close([uint32]$process.Id)
        }
      } else {
        foreach ($process in $verified) {
          try {
            $process.Kill()
          } catch {
            if ((Get-GapCode $_.Exception) -eq 'denied') { $denied++ }
          }
        }
      }
    }

    $deadline = [DateTime]::UtcNow.AddMilliseconds($WaitMs)
    while ($true) {
      $ended = 0
      foreach ($process in $verified) {
        $process.Refresh()
        if ($process.HasExited) { $ended++ }
      }
      if ($ended -eq $verified.Count -or [DateTime]::UtcNow -ge $deadline) { break }
      [System.Threading.Thread]::Sleep(150)
    }
  } finally {
    foreach ($process in $verified) { $process.Dispose() }
    Remove-Pins
  }

  # The processes that were the ones measured: those that were held, and those that Windows would not let this script hold (nothing was done to them, and they are still running).
  $count = $verified.Count + $unheld
  Write-Result ('{"verified":' + $count +
    ',"ended":' + $ended +
    ',"remaining":' + ($count - $ended) +
    ',"denied":' + ($denied + $unheld) +
    ',"gone":' + $gone + '}')
} catch {
  Exit-Failure 'failed' 'The program could not be closed.'
}

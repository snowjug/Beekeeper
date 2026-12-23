[CmdletBinding()]
param(
  [ValidateRange(1, 40)][int]$MaxPerSource = 40
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))
. ([System.IO.Path]::Combine($PSScriptRoot, '_doctor.ps1'))

# What starts when the user signs in to Windows, from the places that Task Manager (Startup apps) and Settings (Apps > Startup) show (see $script:StartupSources in _doctor.ps1): the Run keys
# of the account, of all accounts and of all accounts for 32-bit programs, the two Startup folders, and the startup switches of the apps from the Microsoft Store. For each entry it says its
# name (when that is a short one), the program that its command starts (the file name, when that is certain: see Get-StartupProgram) and whether Windows has it on or off (the approval that
# Task Manager keeps, or the state of the app). It reads nothing else that starts with Windows (not the scheduled tasks, the services, the entries that a policy sets, RunOnce, or another
# user's), and says so by being silent about them: the doctor tells that at the end of what it says.
#
# A Startup folder is listed only when it is a plain folder on the drive that Windows is on (see Test-LocalFolder in _doctor.ps1): one that is redirected to another computer, is on a drive of another
# letter or is reached through a link is not looked at, because the doctor uses the network for the internet checks that the user turned on and for nothing else. It is told as a source that was not
# read, with the word `declined`; the other sources are read as usual.
#
# It never prints a command, a path, an argument or the text of an error; a name that is too long is told as no name. A source that it could not read is named (and what it holds is not
# known: it is never told as empty), a source with more entries than it reads is named as cut, and one word of a closed list (see Get-GapCode) says why. It sends nothing to anyone and
# changes nothing: what Windows keeps of an entry is read and never written.
#
# For an entry of the user's own list that is on and whose program is told it also prints a private identity ("pin": the name in hex, the kind of the value, a fingerprint of the command
# and the approval as it was: see New-StartupPin in _doctor.ps1), which the doctor keeps in an offer and never says: it is what a change to that entry is held to (doctor-startup-off.ps1).
# The fingerprint is a hash, so the command is still not printed.
#
# The places are held to src/shared/hive/doctor/readings.ts (STARTUP_SOURCES) by a test: a source that is here and not there (or the other way round) fails it.

# The longest that all the sources together may take: a source that is not reached by then is told as one that could not be read, and not waited for.
$BudgetMs = 10000

try {
  $items = [System.Collections.Generic.List[string]]::new()
  $cut = [System.Collections.Generic.List[string]]::new()
  $unread = [System.Collections.Generic.List[string]]::new()
  $gaps = New-Gaps
  $told = @{}
  $clock = [System.Diagnostics.Stopwatch]::StartNew()

  # A gap is told once for each word, however many sources it came from.
  $tell = {
    param([string]$Code)
    if (-not $told.ContainsKey($Code)) {
      $told[$Code] = $true
      Add-Gap $gaps 'startup' $Code
    }
  }

  if (-not (Test-WindowsHere)) {
    # The places that Windows starts programs from are Windows': anywhere else it is a part that this PC does not offer.
    foreach ($source in $script:StartupSources) { $unread.Add([string]$source.Id) }
    & $tell 'unsupported'
  } else {
    foreach ($source in $script:StartupSources) {
      if ($clock.ElapsedMilliseconds -gt $BudgetMs) {
        $unread.Add([string]$source.Id)
        & $tell 'timeout'
        continue
      }
      $entries = $null
      try {
        # One more than is told, to know that there are more.
        $entries = Read-StartupSource $source ($MaxPerSource + 1)
      } catch {
        $unread.Add([string]$source.Id)
        & $tell (Get-GapCode $_.Exception)
        continue
      }
      # What Windows keeps of whether they are on. When that cannot be read, the entries are told with a state that is not known: not as on, and not as off. An app from the Microsoft Store
      # keeps its own state in its entry.
      $approvals = $null
      if ($source.Kind -ne 'packaged') {
        try {
          $approvals = Read-StartupApprovals $source
        } catch {
          & $tell (Get-GapCode $_.Exception)
        }
      }
      $more = $source.Kind -eq 'packaged' -and $script:PackagedRefused
      $taken = 0
      foreach ($entry in $entries) {
        if ($taken -ge $MaxPerSource) {
          $more = $true
          break
        }
        $taken++
        $name = $null
        $raw = [string]$entry.Name
        if ($raw.Length -gt 0 -and $raw.Length -le $script:MaxStartupName) { $name = $raw }
        $program = $null
        if ($source.Kind -eq 'run') { $program = Get-StartupProgram $entry.Command }
        $state = 'unknown'
        if ($source.Kind -eq 'packaged') {
          $state = [string]$entry.State
        } elseif ($null -ne $approvals) {
          $state = 'on'
          if ($approvals.ContainsKey($raw)) { $state = ConvertTo-ApprovalState $approvals[$raw] }
        }
        $nameJson = 'null'
        if ($null -ne $name) { $nameJson = ConvertTo-JsonString $name }
        $programJson = 'null'
        if ($null -ne $program) { $programJson = ConvertTo-JsonString $program }
        # The identity that a change to this entry would be held to: only for an entry of the user's own list that is on and whose program is told (see New-StartupPin).
        $pinJson = 'null'
        if ($source.Id -eq 'run-user' -and $null -ne $program -and $state -eq 'on') {
          $made = New-StartupPin $raw ([string]$entry.Command) ([string]$entry.Kind) $approvals
          if ($null -ne $made) { $pinJson = $made }
        }
        $items.Add('{"source":"' + [string]$source.Id + '","name":' + $nameJson + ',"program":' + $programJson + ',"state":"' + $state + '","pin":' + $pinJson + '}')
      }
      if ($more) {
        $cut.Add([string]$source.Id)
        & $tell 'partial'
      }
    }
  }

  $cutNames = [System.Collections.Generic.List[string]]::new()
  foreach ($id in $cut) { $cutNames.Add('"' + $id + '"') }
  $unreadNames = [System.Collections.Generic.List[string]]::new()
  foreach ($id in $unread) { $unreadNames.Add('"' + $id + '"') }
  Write-Result ('{"takenAt":' + (ConvertTo-JsonInt (Get-NowMs)) +
    ',"items":[' + [string]::Join(',', $items) + ']' +
    ',"cut":[' + [string]::Join(',', $cutNames) + ']' +
    ',"unread":[' + [string]::Join(',', $unreadNames) + ']' +
    ',"gaps":' + (ConvertTo-GapsJson $gaps) + '}')
} catch {
  Exit-Failure 'failed' 'What starts with Windows could not be read.'
}

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Target
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))
. ([System.IO.Path]::Combine($PSScriptRoot, '_doctor.ps1'))

# Turns off ONE entry of the user's own startup list, the way that Task Manager (Startup apps) and Settings (Apps > Startup) do: it sets the approval of the entry (a value of twelve bytes in
# Explorer\StartupApproved\Run of this account) to "off". The entry itself (the value of the Run key) is never touched, nothing is deleted, nothing of the machine is written, and turning the
# entry back on there puts everything as it was.
#
# $Target is "run-user:<name>:<kind>:<fingerprint>:<approval>": the word of the source (the own Run key of this account, and no other), the name of the value as hexadecimal digits (the UTF-8 of it,
# so that nothing in a name is read as a part of a path or of the command line), "s" or "e" for the kind of the value (text, or text with variables), the SHA-256 of the command as it is written,
# and how the entry was approved when it was looked at ("none" for no value, or its twelve bytes in hex). It is the identity that doctor-startup.ps1 made of the entry. The entry is changed only
# when it is that entry: the value is read again, and the entry is refused ("changed") when it is not there, when its name is not the name that was looked at letter for letter, when it is not of
# that kind, when its command has another fingerprint (or none: a command that is not UTF-8) or when its approval is not as it was (another state, or another kind of value, which is never written
# over). An entry that is off already is left as it is ("already-off").
#
# The registry is not transactional and has no lock: the entry is looked at again and then changed, which are two steps of one script, and what could change in between is the command of an entry
# that the user has just agreed to turn off by its name. That is narrowed and not claimed away (SECURITY.md). The change is one write of the twelve bytes that Task Manager writes (03, the flags as
# they were, the moment), and what is told is what is read back: "turned-off" only when the entry reads as off.
#
# Prints {"outcome":"<word>"} with one word of a closed list: turned-off, already-off, changed, denied (Windows did not allow the write: nothing was written), not-confirmed (it was written and the entry
# does not read as off) or unknown (what was written could not be read back). It never prints a name, a command, a path or the text of an error.

# One of the lines that a target is: the source, a name in hex of one to 256 bytes, the kind, a SHA-256 and the approval. `\z` is the very end of the text: `$` would let a line break through.
$targetShape = '^run-user:(?:[0-9a-f]{2}){1,256}:[se]:[0-9a-f]{64}:(?:none|[0-9a-f]{24})\z'

# What the script ends with: the word, and no more.
function Write-Outcome {
  param([string]$Word)
  Write-Result ('{"outcome":"' + $Word + '"}')
  exit 0
}

try {
  if (-not [System.Text.RegularExpressions.Regex]::IsMatch($Target, $targetShape)) {
    Exit-Failure 'invalid-argument' 'The entry was not understood.'
  }
  $parts = $Target.Split(':')
  # A name that is longer than the doctor tells is no entry that it made an identity of.
  $name = ConvertFrom-HexText $parts[1]
  if ($null -eq $name -or $name.Length -eq 0 -or $name.Length -gt $script:MaxStartupName) {
    Exit-Failure 'invalid-argument' 'The entry was not understood.'
  }
  $kind = 'string'
  if ($parts[2] -ceq 'e') { $kind = 'expand' }
  $fingerprint = $parts[3]
  $prior = $parts[4]

  if (-not (Test-WindowsHere)) {
    Exit-Failure 'unsupported' 'The startup list is a part of Windows.'
  }
  $source = Get-OwnRunSource

  # Before anything is changed: the entry is the one that was looked at. What cannot be read is nothing that was changed, and is not told as a refusal unless Windows said so.
  $value = $null
  try {
    $value = Read-StartupValue $name
  } catch {
    if ((Get-GapCode $_.Exception) -eq 'denied') { Write-Outcome 'denied' }
    Exit-Failure 'failed' 'The entry could not be read.'
  }
  if ($null -eq $value -or -not ([string]$value.Name -ceq $name) -or [string]$value.Kind -cne $kind) { Write-Outcome 'changed' }
  # A command that has no strict UTF-8 has no fingerprint ($null), and is no command that was looked at: it is another one.
  $now = Get-CommandFingerprint ([string]$value.Command)
  if ($now -cne $fingerprint) { Write-Outcome 'changed' }

  $approvals = $null
  try {
    $approvals = Read-StartupApprovals $source
  } catch {
    if ((Get-GapCode $_.Exception) -eq 'denied') { Write-Outcome 'denied' }
    Exit-Failure 'failed' 'What Windows keeps of the entry could not be read.'
  }
  if ($approvals.ContainsKey($name) -and (ConvertTo-ApprovalState $approvals[$name]) -eq 'off') { Write-Outcome 'already-off' }
  if ((Get-ApprovalPrior $approvals $name) -cne $prior) { Write-Outcome 'changed' }

  # The change: the one write, of the approval of this entry, as Task Manager writes it. Windows refusing it is the one failure that says that nothing was written; any other failure leaves it
  # not known whether the write was made, and what is read back says which.
  $bytes = New-ApprovalOff $prior
  try {
    Write-StartupApproval $name $bytes
  } catch {
    if ((Get-GapCode $_.Exception) -eq 'denied') { Write-Outcome 'denied' }
  }

  # What Windows has now. From here on a failure is never "nothing was written": it is not known.
  $after = $null
  try {
    $after = Read-StartupApprovals $source
  } catch {
    Write-Outcome 'unknown'
  }
  if ($after.ContainsKey($name) -and (ConvertTo-ApprovalState $after[$name]) -eq 'off') { Write-Outcome 'turned-off' }
  Write-Outcome 'not-confirmed'
} catch {
  Exit-Failure 'failed' 'The entry could not be turned off.'
}

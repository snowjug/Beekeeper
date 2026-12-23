param(
  [int]$SkipPid = 0
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))
. ([System.IO.Path]::Combine($PSScriptRoot, '_doctor.ps1'))

# What runs without a window from a folder that programs are not usually run from (DO-07): the Temp folders and the Downloads folder. For each such program its name, which of the two it is and
# whether the file has a signature inside it. No path is written, and nothing of any other process but how many of them Windows did not name a file of. The signature of a file is looked at only
# when the whole of its path is plain and on the drive of Windows (no share, no link, see Test-LocalFolder), so that no file is read over the network.

$maxRows = 40

try {
  $gaps = New-Gaps
  $found = [ordered]@{}
  $unread = 0
  $cut = $false
  # What is said of a program is the worst of its files: a file with no signature, then one that could not be told.
  $rank = @{ present = 0; unknown = 1; absent = 2 }

  if (-not (Test-WindowsHere)) {
    Add-Gap $gaps 'background' 'unsupported'
  } else {
    try {
      $roots = Get-UnusualRoots
      foreach ($one in (Read-WindowlessProcesses $SkipPid)) {
        $path = [string]$one.Path
        if (-not $path) { $unread++; continue }
        $where = Get-UnusualPlace $path $roots
        if ($null -eq $where) { continue }
        $signature = 'unknown'
        try { if (Test-LocalFolder $path) { $signature = Get-SignatureState $path } } catch { $signature = 'unknown' }
        $key = $where + '|' + ([string]$one.Name).ToLowerInvariant()
        if ($found.Contains($key)) {
          if ($rank[$signature] -gt $rank[$found[$key].Signature]) { $found[$key].Signature = $signature }
        } elseif ($found.Count -ge $maxRows) {
          $cut = $true
          # What is worse takes the place of what is better: a file with no signature is not left out for one with a signature.
          $better = @($found.Keys | Where-Object { $rank[$found[$_].Signature] -lt $rank[$signature] }) | Select-Object -First 1
          if ($null -ne $better) {
            $found.Remove($better)
            $found[$key] = @{ Name = [string]$one.Name; Where = $where; Signature = $signature }
          }
        } else {
          $found[$key] = @{ Name = [string]$one.Name; Where = $where; Signature = $signature }
        }
      }
    } catch {
      $found.Clear()
      $unread = 0
      $cut = $false
      Add-Gap $gaps 'background' (Get-GapCode $_.Exception)
    }
  }

  $rows = [System.Collections.Generic.List[string]]::new()
  foreach ($row in $found.Values) {
    $rows.Add('{"name":' + (ConvertTo-JsonString $row.Name) + ',"where":"' + $row.Where + '","signature":"' + $row.Signature + '"}')
  }
  Write-Result ('{"takenAt":' + (ConvertTo-JsonInt (Get-NowMs)) +
    ',"programs":[' + [string]::Join(',', $rows) + ']' +
    ',"unread":' + [string]$unread +
    ',"cut":' + (ConvertTo-JsonBool $cut) +
    ',"gaps":' + (ConvertTo-GapsJson $gaps) + '}')
} catch {
  Exit-Failure 'failed' 'The background programs could not be read.'
}

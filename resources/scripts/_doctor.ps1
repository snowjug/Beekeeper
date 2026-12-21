# Helpers shared by the scripts of the PC doctor (doctor-health, doctor-programs, doctor-close). Dot-source it after _common.ps1.
#
# Keep it ASCII-only (Windows PowerShell 5.1 reads a file without a byte order mark in the ANSI code page) and free of what only PowerShell 7 has (no ternary, no
# "&&", no "??"): the app runs it in Windows PowerShell 5.1, and the tests run the parts that do not need Windows in PowerShell 7.
#
# What a script of the doctor says is numbers and, for what it could not read, one word of a closed list (see Get-GapCode). It never prints the text of an error:
# the text of an error can hold a path, a name or a user, and what the doctor shows or tells a model is made of fixed words and numbers.

$script:Epoch = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)

# A whole number as JSON, or null.
function ConvertTo-JsonInt {
  param($Value)
  if ($null -eq $Value) { return 'null' }
  return ([long][math]::Round([double]$Value)).ToString([System.Globalization.CultureInfo]::InvariantCulture)
}

# A number with at most two decimals, written with a point whatever the language of the PC is. NaN and infinity are no numbers in JSON: they are null.
function ConvertTo-JsonDouble {
  param($Value)
  if ($null -eq $Value) { return 'null' }
  $number = [double]$Value
  if ([double]::IsNaN($number) -or [double]::IsInfinity($number)) { return 'null' }
  return [math]::Round($number, 2).ToString('0.##', [System.Globalization.CultureInfo]::InvariantCulture)
}

# true, false or null (a thing that could not be told is not false).
function ConvertTo-JsonNullableBool {
  param($Value)
  if ($null -eq $Value) { return 'null' }
  return ConvertTo-JsonBool ([bool]$Value)
}

# The word for what a management (WMI) error is called: access refused, or a class or a provider that this PC does not have. Anything else is "failed".
function Get-WmiGapCode {
  param([string]$ErrorCode)
  if ($ErrorCode -eq 'AccessDenied') { return 'denied' }
  if ($ErrorCode -eq 'InvalidClass' -or $ErrorCode -eq 'InvalidNamespace' -or $ErrorCode -eq 'NotFound' -or $ErrorCode -eq 'ProviderLoadFailure' -or $ErrorCode -eq 'InvalidQuery') {
    return 'unavailable'
  }
  return 'failed'
}

# Why something could not be read, as one word: denied (Windows did not allow it), unavailable (this PC does not have what is asked: a class of WMI that is
# missing or broken), timeout, or failed. The exceptions are told by the name of their type, so that this runs where the types of Windows are not.
function Get-GapCode {
  param($Exception)
  $current = $Exception
  $depth = 0
  while ($null -ne $current -and $depth -lt 6) {
    $type = $current.GetType().FullName
    if ($type -eq 'System.UnauthorizedAccessException') { return 'denied' }
    if ($type -eq 'System.ComponentModel.Win32Exception' -and $current.NativeErrorCode -eq 5) { return 'denied' }
    if ($type -eq 'System.TimeoutException') { return 'timeout' }
    if ($type -eq 'System.Management.ManagementException') {
      $word = Get-WmiGapCode ([string]$current.ErrorCode)
      if ($word -ne 'failed') { return $word }
    }
    $current = $current.InnerException
    $depth++
  }
  return 'failed'
}

function New-Gaps {
  return , [System.Collections.Generic.List[string]]::new()
}

# `$Part` and `$Code` are words of the closed lists of the doctor (see src/shared/hive/doctor/readings.ts): they are written as they are.
function Add-Gap {
  param($Gaps, [string]$Part, [string]$Code)
  $Gaps.Add('{"part":"' + $Part + '","code":"' + $Code + '"}')
}

function ConvertTo-GapsJson {
  param($Gaps)
  return '[' + [string]::Join(',', $Gaps) + ']'
}

# The rows of a WMI query, as an array (an empty one when there is none). A class that is not there, or one that is refused, is an exception that the caller
# turns into a gap.
function Get-Rows {
  param([string]$Query, [string]$Scope = 'root\cimv2')
  $searcher = [System.Management.ManagementObjectSearcher]::new($Scope, $Query)
  try {
    $searcher.Options.Rewindable = $false
    $searcher.Options.ReturnImmediately = $true
    $rows = [System.Collections.Generic.List[object]]::new()
    foreach ($row in $searcher.Get()) { $rows.Add($row) }
    return , $rows.ToArray()
  } finally {
    $searcher.Dispose()
  }
}

# The moment now, as epoch milliseconds.
function Get-NowMs {
  return [long][math]::Floor(([DateTime]::UtcNow - $script:Epoch).TotalMilliseconds)
}

# When a process began, as epoch milliseconds: the same number in every script that names a process, so that what one measured is what another is asked to close.
# Null when Windows will not say (a process that runs with more rights than this one).
function Get-StartMs {
  param([System.Diagnostics.Process]$Process)
  try {
    $started = $Process.StartTime.ToUniversalTime()
    return [long][math]::Floor(($started - $script:Epoch).TotalMilliseconds)
  } catch {
    return $null
  }
}

# Whether a process began at the moment that it was measured at, in epoch milliseconds. A moment that was read twice may differ by one millisecond (Windows says it to
# the tenth of a microsecond and it is rounded down: the same moment, written twice, is the same to within one), and a process that began at another moment than that
# is another process, whatever its id. A moment that is not known (Get-StartMs gave null) is no moment that was measured.
function Test-SameMoment {
  param($Start, $Measured)
  if ($null -eq $Start -or $null -eq $Measured) { return $false }
  return [math]::Abs([long]$Start - [long]$Measured) -le 1
}

# Text that came as hexadecimal digits (a name: so that nothing in it is read as a part of the command line), two digits for each byte of its UTF-8. Null when it is
# not that.
function ConvertFrom-HexText {
  param([string]$Hex)
  if ($Hex.Length -eq 0 -or ($Hex.Length % 2) -ne 0 -or -not [System.Text.RegularExpressions.Regex]::IsMatch($Hex, '^[0-9a-f]+$')) { return $null }
  try {
    $bytes = New-Object 'byte[]' ([int]($Hex.Length / 2))
    for ($i = 0; $i -lt $bytes.Length; $i++) {
      $bytes[$i] = [System.Convert]::ToByte($Hex.Substring($i * 2, 2), 16)
    }
    return [System.Text.UTF8Encoding]::new($false, $true).GetString($bytes)
  } catch {
    return $null
  }
}

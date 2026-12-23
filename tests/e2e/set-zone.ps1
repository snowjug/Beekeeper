# Sets the time zone of the PC and tells every window so, as the date and time settings of Windows do.
# Only for a throwaway runner of CI (tests/e2e/time-zone.spec.ts).
param([Parameter(Mandatory)][string]$Id)

$ErrorActionPreference = 'Stop'
tzutil /s $Id
if ($LASTEXITCODE -ne 0) { throw "tzutil /s failed with $LASTEXITCODE" }

Add-Type -Namespace Bk -Name User32 -MemberDefinition @'
[DllImport("user32.dll")]
public static extern System.IntPtr SendMessageTimeout(System.IntPtr window, uint message, System.IntPtr wParam,
  System.IntPtr lParam, uint flags, uint timeout, out System.IntPtr result);
'@
$result = [IntPtr]::Zero
# WM_TIMECHANGE to every top-level window, without waiting for one that hangs.
[void][Bk.User32]::SendMessageTimeout([IntPtr]0xffff, 0x1E, [IntPtr]::Zero, [IntPtr]::Zero, 0x2, 5000, [ref]$result)

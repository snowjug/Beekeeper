# For installer.spec.ts, on a throwaway runner: installs the packaged Beekeeper the way a person does, photographs what
# the installer, the icons, the shortcuts, the taskbar and the uninstaller show into $Out, and removes it again.
# The last line printed is a JSON summary.
param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [Parameter(Mandatory = $true)][string]$Unpacked,
  [Parameter(Mandatory = $true)][string]$Out
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BkShots {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, IntPtr[] icons, uint[] ids, uint count, uint flags);
  [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr icon);
}
'@
[void][BkShots]::SetProcessDPIAware()
New-Item -ItemType Directory -Force -Path $Out | Out-Null

$result = [ordered]@{
  installed = $false; walked = $false; desktopShortcut = $false; startShortcut = $false
  uninstallWalked = $false; removed = $false; notes = @()
}
function Add-Note([string]$text) { $script:result.notes += $text; Write-Host "note: $text" }

function Save-Screen([string]$name, [System.Drawing.Rectangle]$area) {
  try {
    $bitmap = New-Object System.Drawing.Bitmap($area.Width, $area.Height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
      $graphics.CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
      $bitmap.Save((Join-Path $Out "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
      $graphics.Dispose()
      $bitmap.Dispose()
    }
  } catch { Add-Note "no picture $name : $($_.Exception.Message)" }
}

function Save-Window([string]$name, [IntPtr]$handle) {
  # On top of whatever else the runner has open (SWP_NOSIZE | SWP_NOMOVE | SWP_SHOWWINDOW).
  [void][BkShots]::SetWindowPos($handle, [IntPtr](-1), 0, 0, 0, 0, 0x43)
  [void][BkShots]::SetForegroundWindow($handle)
  Start-Sleep -Milliseconds 800
  $r = New-Object BkShots+RECT
  [void][BkShots]::GetWindowRect($handle, [ref]$r)
  Save-Screen $name ([System.Drawing.Rectangle]::FromLTRB($r.Left, $r.Top, $r.Right, $r.Bottom))
}

# Every icon size that Windows asks an exe for, on a light and on a dark background.
function Save-Icons([string]$name, [string[]]$files) {
  try {
    $sizes = 16, 20, 24, 32, 48, 256
    $row = 272
    $width = 16 + ($sizes | Measure-Object -Sum).Sum + 16 * $sizes.Count
    $sheet = New-Object System.Drawing.Bitmap($width, ($row * 2 * $files.Count))
    $graphics = [System.Drawing.Graphics]::FromImage($sheet)
    $y = 0
    foreach ($file in $files) {
      foreach ($background in [System.Drawing.Color]::White, [System.Drawing.Color]::FromArgb(32, 32, 32)) {
        $graphics.FillRectangle((New-Object System.Drawing.SolidBrush($background)), 0, $y, $width, $row)
        $x = 16
        foreach ($size in $sizes) {
          $icons = [IntPtr[]]::new(1)
          $ids = [uint32[]]::new(1)
          if ([BkShots]::PrivateExtractIcons($file, 0, $size, $size, $icons, $ids, 1, 0) -eq 1 -and $icons[0] -ne [IntPtr]::Zero) {
            $icon = [System.Drawing.Icon]::FromHandle($icons[0])
            $graphics.DrawIcon($icon, (New-Object System.Drawing.Rectangle($x, ($y + 8), $size, $size)))
            [void][BkShots]::DestroyIcon($icons[0])
          } else { Add-Note "no $size px icon in $file" }
          $x += $size + 16
        }
        $y += $row
      }
    }
    $sheet.Save((Join-Path $Out "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $sheet.Dispose()
  } catch { Add-Note "no icons $name : $($_.Exception.Message)" }
}

function Get-Controls($window, $type) {
  $condition = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty, $type)
  @($window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition))
}

function Get-PageText($window) {
  $all = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  (@($all) | ForEach-Object { "$($_.Current.Name)/$($_.Current.IsEnabled)" }) -join '|'
}

# The wizard's forward button (Next, Install, Uninstall, Finish or Close) is control 1 of its dialog in any language.
function Find-Forward($window) {
  foreach ($button in Get-Controls $window ([System.Windows.Automation.ControlType]::Button)) {
    if ($button.Current.AutomationId -eq '1' -and $button.Current.IsEnabled) { return $button }
  }
}

# Walks a wizard page by page, photographing each one. True when it was walked through to its Finish.
function Start-Walk([string]$prefix, [scriptblock]$find, [int]$seconds) {
  $until = (Get-Date).AddSeconds($seconds)
  $page = 0
  $busy = $false
  $gone = 0
  while ((Get-Date) -lt $until) {
    $handle = & $find
    if (-not $handle -or $handle -eq [IntPtr]::Zero) {
      $gone += 1
      if ($page -gt 0 -and $gone -gt 20) { return $false }
      Start-Sleep -Milliseconds 500
      continue
    }
    $gone = 0
    try {
      $window = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
      $button = Find-Forward $window
      if (-not $button) {
        if ($page -gt 0 -and -not $busy) { $page += 1; Save-Window "$prefix-$page-busy" $handle; $busy = $true }
        Start-Sleep -Milliseconds 500
        continue
      }
      $page += 1
      $label = ($button.Current.Name -replace '[&<>]', '').Trim()
      $last = @('Finish', 'Close') -contains $label
      if ($last) {
        foreach ($box in Get-Controls $window ([System.Windows.Automation.ControlType]::CheckBox)) {
          $toggle = $box.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
          if ($toggle.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On) { $toggle.Toggle() }
        }
      }
      Save-Window "$prefix-$page" $handle
      $before = Get-PageText $window
      $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
      if ($last) { return $true }
      $busy = $false
      $changed = (Get-Date).AddSeconds(20)
      while ((Get-Date) -lt $changed) {
        Start-Sleep -Milliseconds 500
        $now = & $find
        if (-not $now -or (Get-PageText ([System.Windows.Automation.AutomationElement]::FromHandle($now))) -ne $before) { break }
      }
    } catch {
      Add-Note "$prefix page $page : $($_.Exception.Message)"
      Start-Sleep -Milliseconds 500
    }
  }
  return $false
}

# The runner is elevated, so the installer may install for everyone (HKLM, the public desktop) or for one user.
function Get-Entry {
  $keys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  Get-ItemProperty $keys -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -like 'Beekeeper*' } | Select-Object -First 1
}

function Find-Shortcut([string[]]$folders) {
  foreach ($folder in $folders) {
    $path = Join-Path ([Environment]::GetFolderPath($folder)) 'Beekeeper.lnk'
    if (Test-Path -LiteralPath $path) { return $path }
  }
}

function Stop-Beekeeper {
  Get-Process -Name Beekeeper -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
}

try {
  Stop-Beekeeper
  Save-Icons 'installer-icons-before' @($Installer, $Unpacked)

  $setup = Start-Process -FilePath $Installer -PassThru
  $result.walked = Start-Walk 'installer-page' { $setup.Refresh(); if (-not $setup.HasExited) { $setup.MainWindowHandle } } 240
  if (-not $setup.WaitForExit(60000)) { Add-Note 'the installer was still open'; $setup.Kill() }
  Stop-Beekeeper

  if (-not (Get-Entry)) {
    Add-Note 'the walk did not install it: installing silently'
    Start-Process -FilePath $Installer -ArgumentList '/S' -Wait
  }
  $entry = Get-Entry
  if (-not $entry) { throw 'Beekeeper is not in the list of installed apps' }
  $exe = ($entry.DisplayIcon -split ',')[0].Trim('"')
  $result.installed = Test-Path -LiteralPath $exe
  $desktop = Find-Shortcut 'DesktopDirectory', 'CommonDesktopDirectory'
  $startMenu = Find-Shortcut 'Programs', 'CommonPrograms'
  $result.desktopShortcut = [bool]$desktop
  $result.startShortcut = [bool]$startMenu

  if ($entry.UninstallString -match '^"([^"]+)"\s*(.*)$') {
    $uninstaller = $Matches[1]
    $uninstallerArguments = $Matches[2]
  } else {
    $uninstaller = $entry.UninstallString
    $uninstallerArguments = ''
  }
  Save-Icons 'installer-icons-installed' @($exe, $uninstaller)

  $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  (New-Object -ComObject Shell.Application).MinimizeAll()
  Start-Sleep -Seconds 4
  Save-Screen 'installer-desktop' $screen

  if ($result.startShortcut) {
    Start-Process -FilePath $startMenu
    Start-Sleep -Seconds 30
    Save-Screen 'installer-running' $screen
    Stop-Beekeeper
  }

  $arguments = @{ FilePath = $uninstaller; PassThru = $true }
  if ($uninstallerArguments) { $arguments.ArgumentList = $uninstallerArguments }
  [void](Start-Process @arguments)
  # The uninstaller copies itself to the temporary folder and runs from there.
  $result.uninstallWalked = Start-Walk 'uninstaller-page' {
    (Get-Process -ErrorAction SilentlyContinue |
      Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like '*Beekeeper*Uninstall*' } |
      Select-Object -First 1).MainWindowHandle
  } 120
  $until = (Get-Date).AddSeconds(30)
  while ((Test-Path -LiteralPath $exe) -and (Get-Date) -lt $until) { Start-Sleep -Seconds 1 }
  if (Test-Path -LiteralPath $exe) {
    Add-Note 'the walk did not remove it: uninstalling silently'
    Start-Process -FilePath $uninstaller -ArgumentList "$uninstallerArguments /S" -Wait
    $until = (Get-Date).AddSeconds(60)
    while ((Test-Path -LiteralPath $exe) -and (Get-Date) -lt $until) { Start-Sleep -Seconds 1 }
  }
  $result.removed = -not (Test-Path -LiteralPath $exe)
} catch {
  Add-Note "failed: $($_.Exception.Message)"
} finally {
  Stop-Beekeeper
  Write-Output ($result | ConvertTo-Json -Compress)
}

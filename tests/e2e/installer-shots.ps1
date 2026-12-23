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
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class BkShots {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public delegate bool EachWindow(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool EnumWindows(EachWindow each, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EachWindow each, IntPtr data);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr dialog, int id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int most);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int most);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, IntPtr[] icons, uint[] ids, uint count, uint flags);
  [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr icon);

  public static string Text(IntPtr window) {
    StringBuilder text = new StringBuilder(512);
    GetWindowText(window, text, text.Capacity);
    return text.ToString();
  }
  public static string ClassOf(IntPtr window) {
    StringBuilder name = new StringBuilder(256);
    GetClassName(window, name, name.Capacity);
    return name.ToString();
  }
  public static IntPtr[] TopWindows() {
    List<IntPtr> found = new List<IntPtr>();
    EnumWindows(delegate(IntPtr window, IntPtr data) { if (IsWindowVisible(window)) found.Add(window); return true; }, IntPtr.Zero);
    return found.ToArray();
  }
  public static IntPtr[] Children(IntPtr parent) {
    List<IntPtr> found = new List<IntPtr>();
    EnumChildWindows(parent, delegate(IntPtr window, IntPtr data) { if (IsWindowVisible(window)) found.Add(window); return true; }, IntPtr.Zero);
    return found.ToArray();
  }
}
'@
[void][BkShots]::SetProcessDPIAware()
New-Item -ItemType Directory -Force -Path $Out | Out-Null

$result = [ordered]@{
  installed = $false; walked = $false; desktopShortcut = $false; startShortcut = $false
  uninstallWalked = $false; removed = $false; pictures = @(); notes = @()
}
function Add-Note([string]$text) { $script:result.notes += $text; Write-Host "note: $text" }

function Save-Screen([string]$name, [System.Drawing.Rectangle]$area) {
  try {
    $bitmap = New-Object System.Drawing.Bitmap($area.Width, $area.Height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
      $graphics.CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
      $bitmap.Save((Join-Path $Out "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
      $script:result.pictures += $name
    } finally {
      $graphics.Dispose()
      $bitmap.Dispose()
    }
  } catch { Add-Note "no picture $name : $($_.Exception.Message)" }
}

# The tester keeps only the pictures of a run, so the notes come back as one.
function Save-Notes {
  try {
    $lines = @("installed=$($result.installed) walked=$($result.walked) uninstallWalked=$($result.uninstallWalked) removed=$($result.removed)")
    $lines = @(($lines + $result.notes) | ForEach-Object { $_ -split '(?<=\G.{150})' } | Where-Object { $_ })
    $bitmap = New-Object System.Drawing.Bitmap(1100, [int](16 * $lines.Count + 16))
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.Clear([System.Drawing.Color]::White)
    $font = New-Object System.Drawing.Font('Consolas', 9)
    $y = 8
    foreach ($line in $lines) {
      $graphics.DrawString($line, $font, [System.Drawing.Brushes]::Black, 8, $y)
      $y += 16
    }
    $bitmap.Save((Join-Path $Out 'installer-notes.png'), [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $bitmap.Dispose()
  } catch { Write-Host "no notes picture: $($_.Exception.Message)" }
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
    $sizes = 16, 20, 24, 30, 32, 36, 40, 48, 256
    $row = 272
    $width = [int](16 + ($sizes | Measure-Object -Sum).Sum + 16 * $sizes.Count)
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
    $script:result.pictures += $name
    $graphics.Dispose()
    $sheet.Dispose()
  } catch { Add-Note "no icons $name : $($_.Exception.Message)" }
}

# A wizard is a window of Beekeeper's that is a dialog with the forward button (Next, Install, Uninstall, Finish or
# Close), which NSIS and Windows call control 1 in every language.
function Find-Wizard {
  foreach ($window in [BkShots]::TopWindows()) {
    if ([BkShots]::ClassOf($window) -eq '#32770' -and [BkShots]::Text($window) -like '*Beekeeper*' -and
      [BkShots]::GetDlgItem($window, 1) -ne [IntPtr]::Zero) { return $window }
  }
}

# What a page shows, to see that it changed.
function Get-Signature([IntPtr]$window) {
  ([BkShots]::Children($window) | ForEach-Object {
    "$([BkShots]::ClassOf($_))/$([BkShots]::Text($_))/$([BkShots]::IsWindowEnabled($_))"
  }) -join '|'
}

# The windows on screen with their titles, for the note of a walk that stopped.
function Get-Titles {
  ([BkShots]::TopWindows() | Where-Object { [BkShots]::Text($_) } |
    ForEach-Object { "$([BkShots]::Text($_)) [$([BkShots]::ClassOf($_))]" }) -join '; '
}

# Walks the wizard page by page, photographing each one. True when it was walked through to its Finish.
function Start-Walk([string]$prefix, [int]$seconds) {
  $until = (Get-Date).AddSeconds($seconds)
  $page = 0
  $busy = $false
  $gone = 0
  while ((Get-Date) -lt $until) {
    $window = Find-Wizard
    if (-not $window) {
      $gone += 1
      # No wizard for 90 s, or for 10 s after a page: there is none to walk.
      if ($gone -gt $(if ($page -gt 0) { 20 } else { 180 })) { break }
      Start-Sleep -Milliseconds 500
      continue
    }
    $gone = 0
    $forward = [BkShots]::GetDlgItem($window, 1)
    if (-not [BkShots]::IsWindowVisible($forward) -or -not [BkShots]::IsWindowEnabled($forward)) {
      if ($page -gt 0 -and -not $busy) { $page += 1; Save-Window "$prefix-$page-busy" $window; $busy = $true }
      Start-Sleep -Milliseconds 500
      continue
    }
    $page += 1
    $label = ([BkShots]::Text($forward) -replace '[&<>]', '').Trim()
    $last = @('Finish', 'Close') -contains $label
    if ($last) {
      # Nothing is to be started when the wizard finishes: BM_GETCHECK and BM_SETCHECK of its boxes.
      foreach ($child in [BkShots]::Children($window)) {
        if ([BkShots]::ClassOf($child) -eq 'Button' -and
          [BkShots]::SendMessage($child, 0xF0, [IntPtr]::Zero, [IntPtr]::Zero) -eq [IntPtr]1) {
          [void][BkShots]::SendMessage($child, 0xF1, [IntPtr]::Zero, [IntPtr]::Zero)
        }
      }
    }
    Save-Window "$prefix-$page" $window
    $before = Get-Signature $window
    # WM_COMMAND of the forward button, which works without the focus.
    if (-not [BkShots]::PostMessage($window, 0x111, [IntPtr]1, $forward)) {
      Add-Note "$prefix page $page : Windows did not take the click"
      return $false
    }
    if ($last) {
      # Walked only once the wizard is gone.
      $closed = (Get-Date).AddSeconds(30)
      while ((Find-Wizard) -and (Get-Date) -lt $closed) { Start-Sleep -Milliseconds 500 }
      if (-not (Find-Wizard)) { return $true }
      Add-Note "$prefix : the wizard stayed open after $label"
      return $false
    }
    $busy = $false
    $changed = (Get-Date).AddSeconds(20)
    while ((Get-Date) -lt $changed) {
      Start-Sleep -Milliseconds 500
      $now = Find-Wizard
      if (-not $now -or (Get-Signature $now) -ne $before) { break }
    }
  }
  Add-Note "$prefix walk stopped after page $page ; on screen: $(Get-Titles)"
  Save-Screen "$prefix-stuck" ([System.Windows.Forms.Screen]::PrimaryScreen.Bounds)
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
  $result.walked = Start-Walk 'installer-page' 240
  if (-not $setup.WaitForExit(60000)) {
    Add-Note 'the installer was still open'
    $setup.Kill()
    $result.walked = $false
  }
  Stop-Beekeeper

  if (-not (Get-Entry)) {
    Add-Note 'the walk did not install it: installing silently'
    $result.walked = $false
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
  # Named so that they sort with the installer's: the tester keeps the first 40 pictures of a run.
  $result.uninstallWalked = Start-Walk 'installer-uninstall' 120
  $until = (Get-Date).AddSeconds(30)
  while ((Test-Path -LiteralPath $exe) -and (Get-Date) -lt $until) { Start-Sleep -Seconds 1 }
  if (Test-Path -LiteralPath $exe) {
    Add-Note 'the walk did not remove it: uninstalling silently'
    $result.uninstallWalked = $false
    $silent = Start-Process -FilePath $uninstaller -ArgumentList "$uninstallerArguments /S" -PassThru
    if (-not $silent.WaitForExit(120000)) { Add-Note 'the silent uninstaller was still open'; $silent.Kill() }
    $until = (Get-Date).AddSeconds(60)
    while ((Test-Path -LiteralPath $exe) -and (Get-Date) -lt $until) { Start-Sleep -Seconds 1 }
  }
  $result.removed = -not (Test-Path -LiteralPath $exe)
} catch {
  Add-Note "failed: $($_.Exception.Message)"
} finally {
  Stop-Beekeeper
  Save-Notes
  Write-Output ($result | ConvertTo-Json -Compress)
}

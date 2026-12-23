/**
 * `Start-Walk` of `tests/e2e/installer-shots.ps1`, run by PowerShell 7 on a wizard of one Finish page whose click is
 * taken or refused and which closes or stays: the walk counts only when the wizard is gone. Set BEEKEEPER_PWSH to use
 * another place than the default one.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pwsh7Path, unixPrivateEnv } from '../../support/uiTreeDriver';

const PWSH = pwsh7Path();
const available = existsSync(PWSH) && process.platform === 'linux';

// Win32 and the script's own helpers are stand-ins; the clock moves 5 s a look, so that a wait ends at once.
const HARNESS = `
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:BK_SCRIPT, [ref]$null, [ref]$null)
$walk = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Start-Walk' }, $true)
Add-Type -TypeDefinition @'
using System;
public static class BkShots {
  public static bool Takes, Closes, Closed;
  public static IntPtr GetDlgItem(IntPtr window, int id) { return (IntPtr)2; }
  public static bool IsWindowVisible(IntPtr window) { return true; }
  public static bool IsWindowEnabled(IntPtr window) { return true; }
  public static string Text(IntPtr window) { return "&Finish"; }
  public static IntPtr[] Children(IntPtr window) { return new IntPtr[0]; }
  public static string ClassOf(IntPtr window) { return "Button"; }
  public static IntPtr SendMessage(IntPtr window, uint message, IntPtr w, IntPtr l) { return IntPtr.Zero; }
  public static bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l) { Closed = Takes && Closes; return Takes; }
}
'@
function Find-Wizard { if (-not [BkShots]::Closed) { [IntPtr]1 } }
$script:clock = [datetime]'2026-01-01'
function Get-Date { $script:clock = $script:clock.AddSeconds(5); $script:clock }
function Start-Sleep {}
function Save-Window {}
function Save-Screen {}
function Add-Note {}
function Get-Signature { 'page' }
function Get-Titles { '' }
Invoke-Expression $walk.Extent.Text
[BkShots]::Takes = $env:BK_TAKES -eq '1'
[BkShots]::Closes = $env:BK_CLOSES -eq '1'
"walked=$(Start-Walk 'installer-page' 60)"
`;

describe.skipIf(!available)('the walk of the installer script', () => {
  const home = mkdtempSync(join(tmpdir(), 'bk-walk-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  const walk = (takes: boolean, closes: boolean): string => {
    const ran = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-Command', HARNESS], {
      encoding: 'utf8',
      timeout: 90_000,
      env: {
        ...process.env,
        ...unixPrivateEnv(home),
        BK_SCRIPT: join(process.cwd(), 'tests', 'e2e', 'installer-shots.ps1'),
        BK_TAKES: takes ? '1' : '0',
        BK_CLOSES: closes ? '1' : '0',
      },
    });
    return ran.stdout.trim().split('\n').at(-1) ?? ran.stderr;
  };

  it('counts when the click on Finish closes the wizard', () => {
    expect(walk(true, true)).toBe('walked=True');
  });

  it('does not count when Windows refuses the click, or the wizard stays open', () => {
    expect(walk(false, false)).toBe('walked=False');
    expect(walk(true, false)).toBe('walked=False');
  });
});

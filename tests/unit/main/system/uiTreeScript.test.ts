import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { UiReadArgs } from '@main/hive/ui/reader';

/**
 * What `ui-tree.ps1` does, held to what its caller relies on. It cannot be run here (there is no PowerShell and no Windows
 * UI Automation), so these are checks of its text; the same is tried against a window of a program on Windows in
 * docs/WINDOWS-VERIFICATION.md (VI-10).
 */
const SCRIPT = readFileSync(
  join(process.cwd(), 'resources', 'scripts', 'ui-tree.ps1'),
  'utf8',
).replace(/\r\n/g, '\n');

/** The script without its comments, so that what is checked is code and not what the code says about itself. */
const CODE = SCRIPT.split('\n')
  .filter((line) => !line.trim().startsWith('#'))
  .join('\n');

describe('ui-tree.ps1', () => {
  it('is written in ASCII only: Windows PowerShell 5.1 reads a file without a byte order mark in the ANSI code page', () => {
    const outside = [...SCRIPT].filter((character) => character.charCodeAt(0) > 127);
    expect(outside).toEqual([]);
  });

  it('takes the arguments that the reader passes, and no other that the reader does not know of', () => {
    const block = /param\(([\s\S]*?)\n\)/.exec(SCRIPT)?.[1] ?? '';
    const names = [...block.matchAll(/\$([A-Za-z]+)\s*=/g)].map((match) => match[1]);
    const passed: UiReadArgs = {
      WindowHandle: 1,
      ProcessId: 1,
      MaxControls: 1,
      MaxTexts: 1,
      MaxTextChars: 1,
      MaxVisits: 1,
    };
    // The runner adds the cache directory by itself, to the scripts that compile a helper.
    expect([...names].sort()).toEqual([...Object.keys(passed), 'CacheDir'].sort());
  });

  it('reads the window that it was given by its handle, and only after it has checked whose it is', () => {
    expect(CODE).toContain(
      '[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$WindowHandle)',
    );
    const asked = CODE.indexOf('$windowInfo.ProcessId -ne $ProcessId');
    const walked = CODE.indexOf('$queue.Enqueue(@($window, 0))');
    expect(asked).toBeGreaterThan(0);
    expect(walked).toBeGreaterThan(asked);
    expect(CODE).toMatch(/Exit-Failure 'not-found' 'That window belongs to another program now\.'/);
  });

  it('never picks a window itself: not the one with the focus, and not the first one behind it', () => {
    expect(CODE).not.toContain('FocusedElement');
    expect(CODE).not.toContain('RootElement');
    expect(CODE).not.toContain('ExcludeProcessId');
  });

  it('is made aware of the screen scaling before it asks Windows for any rectangle', () => {
    const aware = CODE.indexOf('[Beekeeper.UiDpi]::Aware()');
    const asked = CODE.indexOf('[System.Windows.Automation.AutomationElement]::FromHandle');
    expect(aware).toBeGreaterThan(0);
    expect(asked).toBeGreaterThan(aware);
    expect(CODE).toContain('SetProcessDpiAwarenessContext(new IntPtr(-4))');
  });

  it('reads the words that are in view and not the whole of a document', () => {
    expect(CODE).toContain('GetVisibleRanges()');
    expect(CODE).not.toContain('DocumentRange');
  });

  it('never reads the words of a password box, or of a box whose name says that it holds a secret', () => {
    expect(CODE).toMatch(/if \(\$holdsWords -and -not \(Test-Secret \$info\)\)/);
    expect(CODE).toContain('if ($Info.IsPassword) { return $true }');
    for (const word of ['pass(word|code|phrase)', 'secret', '\\bcvv\\b', 'card number', 'token']) {
      expect(CODE).toContain(word);
    }
  });

  it('tells a secret by everything that names the box, as a person reads it, and leaves alone a box that cannot be asked', () => {
    const body = /function Test-Secret \{[\s\S]*?\n\}/.exec(CODE)?.[0] ?? '';
    // Whatever the box is called, labelled or described by, over the whole name and not the part that is kept.
    for (const source of [
      '$Info.Name',
      '$Info.AutomationId',
      '$Info.HelpText',
      '$Info.LabeledBy',
    ]) {
      expect(body).toContain(source);
    }
    // Look-alike forms made plain, and the characters that cannot be seen taken out, before the names are matched.
    expect(body).toContain('.Normalize([System.Text.NormalizationForm]::FormKC)');
    expect(body).toContain("-replace '[\\p{Cf}\\p{Cc}]', ''");
    expect(body.indexOf('Normalize(')).toBeLessThan(body.indexOf('$secretName.IsMatch($plain)'));
    // A box that cannot be asked about is one that is not read.
    expect(body).toMatch(/\} catch \{ return \$true \}\s*\}$/);
    expect(CODE).not.toMatch(/Test-Secret \$name/);
  });

  it('gives no more of a value than fits in the box, and says that there was more', () => {
    const body = /function Read-Words \{[\s\S]*?\n\}/.exec(CODE)?.[0] ?? '';
    expect(body).toContain('[Math]::Floor($Rect.Width / 6)');
    expect(body).toContain('$script:valueCut = $true');
    expect(body).toContain('$value.Substring(0, $fits)');
    expect(CODE).toContain('if ($script:valueCut) { $textCut = $true }');
    expect(CODE).toContain('Read-Words $child $rect');
  });

  it('says what the title of the window was when it was done, and a window that is gone by then is not read', () => {
    const walked = CODE.indexOf('while ($queue.Count -gt 0');
    const asked = CODE.indexOf('$titleEnd = [string]$window.Current.Name');
    expect(walked).toBeGreaterThan(0);
    expect(asked).toBeGreaterThan(walked);
    expect(CODE).toMatch(
      /\$titleEnd = \[string\]\$window\.Current\.Name \} catch \{ Exit-Failure 'not-found' 'That window is gone\.' \}/,
    );
  });

  it('only looks: no control is pressed, switched, opened, filled in or moved, and nothing is started or written', () => {
    const operating =
      /\.(Invoke|SetValue|Select|AddToSelection|RemoveFromSelection|Toggle|Expand|Collapse|SetFocus|Scroll|ScrollIntoView|Move|Resize|Rotate|Close|SetWindowVisualState)\s*\(/;
    expect(CODE).not.toMatch(operating);
    for (const word of [
      'InvokePattern',
      'ValuePattern]::Pattern).SetValue',
      'SendKeys',
      'SendInput',
      'keybd_event',
      'mouse_event',
      'Invoke-Expression',
      'Start-Process',
      'Stop-Process',
      'Set-Content',
      'Out-File',
      'Add-Content',
      'Remove-Item',
      'New-Item',
      'Set-ItemProperty',
    ]) {
      expect(CODE).not.toContain(word);
    }
    expect(CODE).not.toMatch(/\biex\b/);
  });

  it('is bounded: in the number of controls, of nodes visited, of words, in depth and in time', () => {
    expect(CODE).toContain('[Math]::Min($MaxControls, 500)');
    expect(CODE).toContain('[Math]::Min($MaxTexts, 5)');
    expect(CODE).toContain('[Math]::Min($MaxTextChars, 20000)');
    expect(CODE).toContain('[Math]::Min($MaxVisits, 10000)');
    expect(CODE).toContain('$visits -ge $visitLimit');
    expect(CODE).toContain('[DateTime]::UtcNow -gt $deadline');
    expect(CODE).toContain('$depth -lt $maxDepth');
    expect(CODE).toMatch(/\$maxNameChars = 300/);
  });

  it('answers with every field that the reader reads, and with the window that it read', () => {
    for (const field of [
      'handle',
      'pid',
      'title',
      'titleEnd',
      'app',
      'x',
      'y',
      'width',
      'height',
      'controls',
      'texts',
      'truncated',
      'textCut',
      'unreadable',
      'id',
      'name',
      'kind',
      'enabled',
      'focused',
      'state',
      'control',
      'text',
    ]) {
      expect(CODE).toContain(`"${field}":`);
    }
  });

  it('says that it could not read a window, and not that there is none, when Windows would not tell what the window is', () => {
    expect(CODE).toMatch(/\} catch \{\s*\$unreadable = \$true/);
    expect(CODE).toMatch(
      /if \(\$controls\.Count -eq 0 -and \$failedReads -gt 0\) \{ \$unreadable = \$true \}/,
    );
  });
});

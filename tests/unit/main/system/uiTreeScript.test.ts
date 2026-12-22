import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LETTER_FORMS, isControlCodePoint, isInvisibleCodePoint } from '@shared/guardian/text';
import { CAMEL_BREAKS, SECRET_NAME } from '@shared/hive/ui';
import type { UiReadArgs } from '@main/hive/ui/reader';

/**
 * What `ui-tree.ps1` does, held to what its caller relies on. Windows UI Automation is not here, so most of these are checks of
 * its text; the functions that decide what is read (the tell of a secret, a name as a person reads it, the words that a box
 * gives) are also run by a real PowerShell where there is one (`uiTreeLogic.test.ts`). The script is tried against a window of
 * a program on Windows in docs/WINDOWS-VERIFICATION.md (VI-10).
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
  it('registers the providers of the classic controls of Windows before it asks for any window, without which a password box is a pane that is named by what it holds, and reads on where they cannot be (WINDOWS CI, VI-10)', () => {
    const register = '[void][Beekeeper.UiProxies]::Register()';
    const block =
      /try \{\n\s*Add-Type -AssemblyName UIAutomationClientsideProviders\n[\s\S]*?\n\}\n/.exec(
        CODE,
      )?.[0] ?? '';
    expect(block).toContain(register);
    // A PC that cannot register them is read all the same: a registration that failed once must not stop every read.
    expect(block).not.toContain('Exit-Failure');
    expect(CODE.indexOf(register)).toBeLessThan(
      CODE.indexOf('[System.Windows.Automation.AutomationElement]::FromHandle'),
    );
    // The table is registered in compiled code on a thread of its own: a method of PowerShell on the stack makes Windows fail with a null reference.
    const source = /\$proxySource = @'\n([\s\S]*?)\n'@\n/.exec(SCRIPT)?.[1] ?? '';
    const onThread = /new Thread\(delegate\(\)\s*\{([\s\S]*?)\}\);/.exec(source)?.[1] ?? '';
    expect(onThread).toContain(
      'ClientSettings.RegisterClientSideProviders(UIAutomationClientsideProviders.UIAutomationClientSideProviders.ClientSideProviderDescriptionTable)',
    );
  });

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

  it('takes a window by a handle that is a negative number, and refuses only none: a handle with its high bit set is written so', () => {
    expect(SCRIPT).toContain('[Int64]$WindowHandle = 0');
    expect(CODE).toContain('if ($WindowHandle -eq 0 -or $ProcessId -le 0) {');
    expect(CODE).not.toContain('$WindowHandle -le 0');
    expect(CODE).not.toContain('$WindowHandle -lt 0');
  });

  it('reads the window that it was given by its handle, and only after it has checked whose it is', () => {
    expect(CODE).toContain(
      '[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$WindowHandle)',
    );
    const asked = CODE.indexOf('$windowProcess -ne $ProcessId');
    const bound = CODE.indexOf('$walkRoots = $inside');
    const walked = CODE.indexOf('$queue.Enqueue(@($root, 0, $noOthers))');
    expect(asked).toBeGreaterThan(0);
    // A window of another process is read from the verified windows inside it and from nothing else that it holds.
    expect(bound).toBeGreaterThan(asked);
    expect(walked).toBeGreaterThan(bound);
    expect(CODE).toContain('$walkRoots = @($window)\n');
    expect(CODE).toContain('foreach ($root in $walkRoots) {');
    expect(CODE).not.toContain('$queue.Enqueue(@($window, 0, $noOthers))');
    expect(CODE).toMatch(/Exit-Failure 'not-found' 'That window belongs to another program now\.'/);
  });

  it('asks a frame for all of its children that belong to the program, and not for the first of them', () => {
    expect(CODE).toContain(
      '$window.FindAll([System.Windows.Automation.TreeScope]::Children, $belongs)',
    );
    expect(CODE).not.toContain('FindFirst');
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

  it('goes on only when it is aware of the scaling of every monitor, judged by the awareness that it has and not by what the calls that ask for it return, and never falls back on the scaling of the system', () => {
    // A call that is refused does not say that the process is not aware (it is refused for one that was made aware before, by its
    // manifest or by another call), and a call that is accepted is not the end of it: what the process is, is asked for.
    expect(CODE).toContain(
      'return GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext());',
    );
    expect(CODE).not.toContain('SetProcessDPIAware');
    expect(CODE).not.toMatch(/if \(SetProcessDpiAwarenessContext/);
    // A window that is on a monitor whose scaling is not the one of the system would be read in other pixels than the probe's: no
    // rectangle is given then, and the caller is told that reading is not available.
    const asked = CODE.indexOf('$scaling = [Beekeeper.UiDpi]::Aware()');
    const judged = CODE.indexOf("if ($scaling -ne 2) {\n  Exit-Failure 'unsupported'");
    expect(asked).toBeGreaterThan(0);
    expect(judged).toBeGreaterThan(asked);
    expect(judged).toBeLessThan(
      CODE.indexOf('[System.Windows.Automation.AutomationElement]::FromHandle'),
    );
  });

  it('reads the words that are in view and not the whole of a document', () => {
    expect(CODE).toContain('GetVisibleRanges()');
    expect(CODE).not.toContain('DocumentRange');
  });

  it('never reads the words of a password box, or of a box whose name says that it holds a secret, and says nothing of its name or its id', () => {
    expect(CODE).toContain('if ($holdsWords -and -not $secret) {');
    expect(CODE).toContain('$secret = Test-Secret $info');
    // The box is told from one that holds a secret before anything of it is kept: its name and its id are not given for one that
    // does, nor for one that cannot be told (which the read says is a step that failed).
    expect(CODE.indexOf('$secret = Test-Secret $info')).toBeLessThan(
      CODE.indexOf('$controls.Add('),
    );
    expect(CODE).toContain('if ($script:secretUnread) { $partial = $true }');
    // A classic edit box that is a pane is left out as a secret box is, and is no failed step: only a class that cannot be read is one (c-wire 123812 F1).
    expect(CODE).toContain(
      "try { $secret = [string]$info.get_ClassName() -match 'edit|textbox|memo' } catch { $secret = $true; $partial = $true }",
    );
    expect(CODE).not.toContain('if ($secret) { $partial = $true }');
    expect(CODE).toMatch(
      /if \(\$secret\) \{\s*\$name = ''\s*\} else \{\s*\$idText = Get-RuntimeId \$child/,
    );
    expect(CODE).toContain(
      `'{"id":' + (ConvertTo-JsonString $idText) + ',"name":' + (ConvertTo-JsonString $name)`,
    );
    expect(CODE).toContain('if ($password) { return $true }');
    for (const word of [
      'pass[^a-z0-9]*(word|code|phrase)',
      'secret',
      '(?<![a-z])(pin|cvv|cvc|otp)(?![a-z])',
      'card[^a-z0-9]*number',
      'recovery[^a-z0-9]*(key|code|phrase)',
      'token',
    ]) {
      expect(CODE).toContain(word);
    }
  });

  it('tells a secret by everything that names the box, as a person reads it, and leaves alone a box that cannot be asked', () => {
    const names = /function Get-Names \{[\s\S]*?\n\}/.exec(CODE)?.[0] ?? '';
    // Whatever the box is called, labelled or described by, over the whole name and not the part that is kept.
    for (const source of [
      '$Info.get_Name()',
      '$Info.get_AutomationId()',
      '$Info.get_HelpText()',
      '$Info.get_LabeledBy()',
    ]) {
      expect(names).toContain(source);
    }
    const body = /function Test-Secret \{[\s\S]*?\n\}/.exec(CODE)?.[0] ?? '';
    expect(body).toContain('foreach ($text in $names)');
    expect(body).toContain('try { $names = Get-Names $Info } catch { }');
    // The names are matched as they read (and with the words of camel case written apart), and never as they are written.
    expect(body).toContain('$plain = Get-Plain ([string]$text)');
    expect(body).toContain(
      '$secretName.IsMatch($plain) -or $secretName.IsMatch((Split-Camel $plain))',
    );
    expect(body).not.toContain('$secretName.IsMatch($text)');
    // A box that cannot be asked about is one that is not read.
    expect(body).toMatch(/\} catch \{ return \$true \}\s*\}$/);
    expect(CODE).not.toMatch(/Test-Secret \$name/);
  });

  it('gives the names that it judged by with the words of each box, so that the caller can judge once more', () => {
    expect(CODE).toContain(`',"named":[' + $named + '],"text":'`);
    expect(CODE).toMatch(/\$named = \(@\(Get-Names \$info \|/);
    // They are the very names that Test-Secret asks, and each is cut to the length of a name.
    expect(CODE).toContain('ConvertTo-JsonString (Cut-Text ([string]$_) $maxNameChars)');
  });

  it('writes a name as it reads: what cannot be seen is taken out, look-alike forms are made plain, and what that brought up is taken out again', () => {
    const body = /function Get-Plain \{[\s\S]*?\n\}/.exec(CODE)?.[0] ?? '';
    const first = body.indexOf('$unseen.Replace($Text,');
    const made = body.indexOf('.Normalize([System.Text.NormalizationForm]::FormKC)');
    const last = body.lastIndexOf('$unseen.Replace(');
    expect(first).toBeGreaterThanOrEqual(0);
    expect(made).toBeGreaterThan(first);
    expect(last).toBeLessThan(made);
    // The call that takes out what the normal forms brought up wraps the normalising one.
    expect(body).toMatch(
      /\$plain = \$unseen\.Replace\(\$[A-Za-z]+\.Normalize\(\[System\.Text\.NormalizationForm\]::FormKC\), ''\)/,
    );
    // The dotted capital I and the dotless i of Turkish are written as I and i, once everything else is plain.
    expect(body).toMatch(
      /return \$plain\.Replace\(\[string\]\[char\]0x0130, 'I'\)\.Replace\(\[string\]\[char\]0x0131, 'i'\)/,
    );
  });

  it('takes out exactly the characters that the text hygiene of the caller takes out: every code point of Unicode, by the pattern that the script holds', () => {
    const pattern =
      /\$unseen = \[System\.Text\.RegularExpressions\.Regex\]::new\('([^'\n]+)'\)/.exec(CODE)?.[1];
    expect(pattern).toBeDefined();
    // The same pattern, as a regular expression over UTF-16 units: what .NET reads of it, and nothing it adds.
    const unseen = new RegExp(`^(?:${pattern ?? ''})$`);
    const wrong: string[] = [];
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
      const expected = isInvisibleCodePoint(codePoint) || isControlCodePoint(codePoint);
      if (unseen.test(String.fromCodePoint(codePoint)) !== expected) {
        wrong.push(`U+${codePoint.toString(16).toUpperCase()}`);
        if (wrong.length === 10) break;
      }
    }
    expect(wrong).toEqual([]);
    // A character that is half of a pair is not taken out by itself: the pair is, as one.
    expect(unseen.test('\ud83d')).toBe(false);
    expect(unseen.test('\udc00')).toBe(false);
  }, 60_000);

  it('holds the very words of the reader to tell a secret by: one list for both, so that neither can lag behind', () => {
    const quoted =
      /\$secretName = \[System\.Text\.RegularExpressions\.Regex\]::new\(\s*'([^'\n]+)'/.exec(
        CODE,
      )?.[1];
    expect(quoted).toBe(SECRET_NAME.source);
    expect(SECRET_NAME.flags).toBe('i');
  });

  it('takes off exactly the marks of Unicode, those beyond the first plane as well (a pair of units, which the category M of .NET does not see): every code point of Unicode, by the pattern that the script holds', () => {
    const pattern =
      /^\$marks = \[System\.Text\.RegularExpressions\.Regex\]::new\('([^'\n]+)'\)$/m.exec(
        CODE,
      )?.[1];
    expect(pattern).toBeDefined();
    // The same pattern, as a regular expression over UTF-16 units, which is how .NET reads it: one whole character, or a run.
    const marks = new RegExp(`^${pattern ?? ''}$`);
    const wrong: string[] = [];
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
      const character = String.fromCodePoint(codePoint);
      if (marks.test(character) !== /^\p{M}$/u.test(character)) {
        wrong.push(`U+${codePoint.toString(16).toUpperCase()}`);
        if (wrong.length === 10) break;
      }
    }
    expect(wrong).toEqual([]);
    // A character that is half of a pair is no mark by itself; a run of marks, of both kinds, is taken off as one.
    expect(marks.test('\ud834')).toBe(false);
    expect(marks.test('\udd65')).toBe(false);
    expect(marks.test('\u0301\ud834\udd65\u0302')).toBe(true);
  }, 60_000);

  it('takes the marks off a letter and writes the letters with a stroke or a hook as the letters that they are forms of, by the very list of the reader, one for both', () => {
    expect(CODE).toMatch(
      /^\$marks = \[System\.Text\.RegularExpressions\.Regex\]::new\('[^'\n]+'\)$/m,
    );
    expect(
      /^\$letterForms = \[System\.Collections\.Generic\.Dictionary\[string, string\]\]::new\(\)$/m.test(
        CODE,
      ),
    ).toBe(true);
    const list = /^foreach \(\$form in '([^'\n]+)'\.Split\(' '\)\) \{/m.exec(CODE)?.[1];
    expect(list).toBe(LETTER_FORMS);
    // The code point is read in hex, and what stands for it is the letters that follow the sign.
    expect(CODE).toContain(
      "$letterForms[[string][char][Convert]::ToInt32($form.Substring(0, $form.IndexOf('=')), 16)] = $form.Substring($form.IndexOf('=') + 1)",
    );
    const body = /function Get-Plain \{[\s\S]*?\n\}/.exec(CODE)?.[0] ?? '';
    const compat = body.indexOf('[System.Text.NormalizationForm]::FormKC');
    const decomposed = body.indexOf(
      "$plain = $marks.Replace($plain.Normalize([System.Text.NormalizationForm]::FormKD), '')",
    );
    const forms = body.indexOf(
      'foreach ($letter in $letterForms.Keys) { $plain = $plain.Replace($letter, $letterForms[$letter]) }',
    );
    const turkish = body.indexOf('return $plain.Replace([string][char]0x0130');
    // Once the look-alike forms are plain: the marks come off the decomposed letters, then the forms are written as letters.
    expect(compat).toBeGreaterThan(0);
    expect(decomposed).toBeGreaterThan(compat);
    expect(forms).toBeGreaterThan(decomposed);
    expect(turkish).toBeGreaterThan(forms);
  });

  it('breaks the words of camel case apart by the very patterns of the reader, one list for both', () => {
    const quoted = [
      ...CODE.matchAll(
        /\$camel(?:Lower|Capitals) = \[System\.Text\.RegularExpressions\.Regex\]::new\('([^'\n]+)'\)/g,
      ),
    ].map((one) => one[1]);
    expect(quoted).toEqual([...CAMEL_BREAKS]);
    const body = /function Split-Camel \{[\s\S]*?\n\}/.exec(CODE)?.[0] ?? '';
    expect(body).toContain(
      "return $camelCapitals.Replace($camelLower.Replace($Text, '$1 $2'), '$1 $2')",
    );
  });

  it('matches without regard to case and to the culture of the PC: on one of Turkish settings the capital of i is not I', () => {
    const made = /\$secretName = [\s\S]*?\)$/m.exec(CODE)?.[0] ?? '';
    expect(made).toContain(
      '[System.Text.RegularExpressions.RegexOptions]::IgnoreCase -bor [System.Text.RegularExpressions.RegexOptions]::CultureInvariant',
    );
    // No pattern of the script is made to match without regard to case by the culture of the PC.
    const options = [...CODE.matchAll(/RegexOptions\]::IgnoreCase\b[^)\n]*/g)].map((one) => one[0]);
    expect(options.length).toBeGreaterThan(0);
    for (const one of options) expect(one).toContain('CultureInvariant');
    expect(CODE).not.toMatch(/\.To(Lower|Upper)\(\)/);
  });

  it('never reads the value of a box that does not say which part of it is in view: a box that was scrolled shows the end of it', () => {
    const body = /function Read-Words \{[\s\S]*?\n\}/.exec(CODE)?.[0] ?? '';
    // Only the ranges that are in view are returned, and a box that only gives its value gives none of it.
    expect(body).toContain('GetVisibleRanges()');
    expect(body).not.toContain('Substring');
    expect(body).not.toContain('$fits');
    expect(body).not.toContain('$Rect');
    expect(body).not.toMatch(/return \$value\b/);
    // What leaves it is what the ranges in view said, or nothing: no value is ever returned.
    expect(body.match(/\breturn\b/g)).toHaveLength(2);
    expect(body).toContain('return $builder.ToString()');
    expect(body).toMatch(/return \$null\s*\}$/);
    // The value is only asked whether there is one, and through its getter methods: a getter that fails is a value that cannot be read,
    // which is no value that is empty (PowerShell gives nothing, and no error, for a property whose getter fails, as it does for none).
    expect(body.match(/get_Value\(\)/g)).toHaveLength(1);
    expect(body).toContain('$value = $pattern.get_Current().get_Value()');
    expect(body).not.toMatch(/\.Current\.Value/);
    expect(body).toContain('[string]::IsNullOrEmpty([string]$value)');
    // That words were left out is told, also when the ranges in view could not be read: the reader says that some words were not read.
    expect(body.match(/\$script:wordsLeft = \$true/g)).toHaveLength(2);
    expect(body).toMatch(/\} catch \{ \$script:wordsLeft = \$true \}/);
    expect(CODE).toContain('if ($script:wordsLeft) { $textCut = $true }');
    expect(CODE).toContain('Read-Words $child');
    expect(CODE).not.toContain('Read-Words $child $rect');
    expect(CODE).not.toContain('valueCut');
  });

  it('says what the title of the window was when it was done, and a window that cannot say it again is no window that is gone', () => {
    const walked = CODE.indexOf('while (($queue.Count -gt 0');
    const asked = CODE.indexOf('$nameNow = $window.Current.get_Name()');
    expect(walked).toBeGreaterThan(0);
    expect(asked).toBeGreaterThan(walked);
    expect(CODE).toMatch(
      /\$titleEnd = \[string\]\$nameNow\s*\$titleEndJson = ConvertTo-JsonString \$titleEnd\s*\} catch \{ \}/,
    );
    // A name that cannot be read again is told as null (the caller does not use such a read), and never as a window that is gone.
    expect(CODE).toContain("$titleEndJson = 'null'");
    expect(CODE).toContain(`',"titleEnd":' + $titleEndJson`);
    expect(CODE.slice(asked)).not.toMatch(/Exit-Failure/);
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
      'failed',
      'textCut',
      'unreadable',
      'id',
      'name',
      'nameCut',
      'kind',
      'enabled',
      'focused',
      'state',
      'stateUnread',
      'pids',
      'control',
      'text',
    ]) {
      expect(CODE).toContain(`"${field}":`);
    }
  });

  it('says that it could not read a window, and not that there is none, when Windows would not tell what the window is', () => {
    expect(CODE).toMatch(/\} catch \{\s*\$unreadable = \$true/);
    // That a window which gives no control at all is one that cannot be read is held in uiTreeWalk.test.ts.
    expect(CODE).toMatch(/if \(\$controls\.Count -eq 0 -and \(\$failedReads -gt 0/);
  });
});

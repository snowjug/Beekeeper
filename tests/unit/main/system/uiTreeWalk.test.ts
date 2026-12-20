import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * How `ui-tree.ps1` walks the tree of a window, held to what its caller relies on: that what it did not read is said not
 * to have been read, and that a window that gives nothing is not one that is empty. The walk needs Windows UI Automation,
 * which is not here, so these are checks of its text; the Windows run (`npm run verify:windows`) reads a real window.
 */
const SCRIPT = readFileSync(
  join(process.cwd(), 'resources', 'scripts', 'ui-tree.ps1'),
  'utf8',
).replace(/\r\n/g, '\n');

/** The script without its comments, so that what is checked is code and not what the code says about itself. */
const CODE = SCRIPT.split('\n')
  .filter((line) => !line.trim().startsWith('#'))
  .join('\n');

/** The text of the block that opens at `opening` (up to its matching brace), or an empty text. */
function blockAt(text: string, opening: string): string {
  const start = text.indexOf(opening);
  if (start < 0) return '';
  let depth = 0;
  for (let at = start + opening.length - 1; at < text.length; at += 1) {
    if (text[at] === '{') depth += 1;
    if (text[at] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, at + 1);
    }
  }
  return '';
}

describe('the walk of ui-tree.ps1', () => {
  // The first child of a node, the next sibling of a child, and a node that cannot be read each leave out what is after them; the
  // walk goes on with the nodes that can be read, and the reply says that it is not whole.
  it('says that the read is not whole when the first child of a node cannot be asked for', () => {
    expect(CODE).toContain(
      'try { $child = $walker.GetFirstChild($item[0]) } catch { $failedReads++; $partial = $true }',
    );
  });

  it('says that the read is not whole when the next sibling of a child cannot be asked for', () => {
    expect(CODE).toContain(
      'try { $child = $walker.GetNextSibling($child) } catch { $child = $null; $partial = $true }',
    );
  });

  it('says that the read is not whole when a node cannot be read, and goes on with the next one, but not once the time is over', () => {
    expect(CODE).toMatch(
      /\} catch \{ \$failedReads\+\+; \$partial = \$true \}\s*if \(\[DateTime\]::UtcNow -gt \$deadline\) \{\s*\$truncated = \$true\s*break\s*\}\s*try \{ \$child = \$walker\.GetNextSibling/,
    );
    expect(CODE).not.toMatch(/\$failedReads\+\+; \$truncated/);
    expect(CODE).toContain(
      'while (($queue.Count -gt 0 -or $later.Count -gt 0) -and -not $truncated) {',
    );
  });

  it('tells a step that failed apart from a limit that was reached in the reply', () => {
    expect(CODE).toContain('"truncated":\' + (ConvertTo-JsonBool $truncated)');
    expect(CODE).toContain('"failed":\' + (ConvertTo-JsonBool $partial)');
    expect(CODE).not.toContain('$truncated -or $partial');
  });

  it('looks at the time before it asks for the first child of a node, and takes the nodes in view before the ones that are off screen', () => {
    expect(CODE).toContain(
      '$depth = [int]$item[1]\n  $above = [int[]]$item[2]\n  if ([DateTime]::UtcNow -gt $deadline) {\n    $truncated = $true\n    break\n  }\n  $child = $null',
    );
    expect(CODE).toContain(
      'if ($queue.Count -gt 0) { $item = $queue.Dequeue() } else { $item = $later.Dequeue() }',
    );
  });

  it('goes into the children of a control that is off screen: a container can be, and what it holds be in view', () => {
    const walked = blockAt(CODE, 'if (-not $offscreen) {');
    expect(walked).not.toBe('');
    // The control itself is listed only when it is on screen, and its children are asked for whether it is or not.
    expect(walked).toContain('$controls.Add(');
    expect(walked).not.toContain('$queue.Enqueue');
    expect(walked).not.toContain('$later.Enqueue');
    const loop = blockAt(CODE, 'while ($null -ne $child) {');
    const after = loop.slice(loop.indexOf(walked) + walked.length);
    expect(after).toContain('if ($depth -lt $maxDepth) {');
    expect(after).toContain(
      'if ($offscreen) { $later.Enqueue(@($child, ($depth + 1), $others)) } else { $queue.Enqueue(@($child, ($depth + 1), $others)) }',
    );
  });

  it('says that the read is not whole when the depth that it goes to is reached on a control that has something under it, in view or off screen alike, and asks for it only there', () => {
    expect(CODE).toContain('} elseif ($null -ne $walker.GetFirstChild($child)) {');
    expect(CODE).not.toContain('} elseif (-not $offscreen) { $truncated = $true }');
  });

  it('does not take a window that gives no control at all for one that is empty: it is one that cannot be read', () => {
    expect(CODE).toContain(
      'if ($controls.Count -eq 0 -and ($failedReads -gt 0 -or $visits -eq 0)) { $unreadable = $true }',
    );
  });

  // What a program shows that belongs to another process than the window's is of that program, and so is everything under it.
  it("tells for every node the processes, other than the window's, that it belongs to or lies under, and hands them on to what is under it, in view or off screen alike", () => {
    expect(CODE).toContain('$noOthers = [int[]]@()');
    expect(CODE).toContain('$queue.Enqueue(@($walkRoot, 0, $noOthers))');
    expect(CODE).toContain(
      'if ($owner -ne $ProcessId -and $above -notcontains $owner) { $others = [int[]](@($above) + [int]$owner) }',
    );
    expect(CODE).toContain(
      "if ($others.Count -gt 0) { $othersJson = ',\"pids\":[' + ($others -join ',') + ']' }",
    );
    // It is asked of every node before anything of it is kept or walked, and the node itself is told by what it is told of.
    const asked = CODE.indexOf('$owner = $info.ProcessId');
    expect(asked).toBeGreaterThan(CODE.indexOf('$kind = $info.ControlType.ProgrammaticName'));
    expect(asked).toBeLessThan(CODE.indexOf('$secret = Test-Secret $info'));
    // The processes are told of a control and of the words of a box alike.
    expect(CODE).toContain("',\"nameCut\":' + (ConvertTo-JsonBool $nameCut) + $othersJson + '}')");
    expect(CODE).toContain("(Get-RectJson $rect) + $othersJson + '}')");
  });

  // PowerShell gives $null, and no error, for a property whose getter fails, so that no catch is reached: every flag, number, place
  // or type that the walk, the head and the end of the script read is checked for $null before it is used.
  it.each([
    "if ($null -eq $offscreen) { throw 'A node cannot be read.' }",
    "if ($null -eq $rect) { throw 'A node cannot be read.' }",
    "if ($null -eq $kind) { throw 'A node cannot be read.' }",
    "if ($null -eq $owner) { throw 'A node cannot be read.' }",
    "if ($null -eq $enabled) { throw 'A node cannot be read.' }",
    "if ($null -eq $focused) { throw 'A node cannot be read.' }",
    "if ($null -eq $windowPlace) { throw 'The window cannot be read.' }",
    "if ($null -eq $windowProcess) { throw 'The window cannot be read.' }",
    'if ($null -eq $password) {',
    "if ($null -eq $value) { throw 'A state cannot be read.' }",
    "if ($null -eq $selected) { throw 'A state cannot be read.' }",
  ])('checks for $null what a read gives: %s', (line) => {
    expect(CODE).toContain(line);
  });

  // A program may give nothing for a text that it has none of (an unnamed pane, an untitled window): that is the empty text, and it
  // is no read that failed. A text is read through its getter method, which fails when it cannot be read.
  it.each([
    '$name = $info.get_Name()',
    '$windowName = $windowInfo.get_Name()',
    '$nameNow = $window.Current.get_Name()',
    '$Info.get_Name()',
    '$Info.get_AutomationId()',
    '$Info.get_HelpText()',
    '$Info.get_LabeledBy()',
    '$label.get_Current().get_Name()',
    '$pattern.get_Current().get_Value()',
  ])('reads a text through its getter method: %s', (source) => {
    expect(CODE).toContain(source);
  });

  it('gives the empty text for the name of a node that gives nothing for it, and does not take that for a step that failed', () => {
    expect(CODE).toContain("if ($null -eq $name) { $name = '' }");
    expect(CODE).not.toContain('if ($null -eq $name) { throw');
    expect(CODE).not.toContain('if ($null -eq $windowName) { throw');
  });

  it('reads no text by its property, which gives nothing when its getter fails as it does when there is no text', () => {
    expect(CODE).not.toMatch(
      /\$(?:info|Info|windowInfo|labelInfo)\.(?:Name|AutomationId|HelpText|LabeledBy)\b/,
    );
    expect(CODE).not.toMatch(/\.Current\.Name\b/);
  });
});

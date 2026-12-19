/**
 * The parts of `ui-tree.ps1` that decide what a model is told of a window, run by a real PowerShell: how a name is read as a
 * person reads it, the tell of a box that holds a secret, and the words that a box gives. Windows UI Automation is not on
 * this machine, so a box is stood in for by a small object that records what it is asked; the functions are the script's own
 * text, cut out of it, and nothing of them is written again here. It is skipped wherever there is no PowerShell 7 (Windows
 * PowerShell 5.1 is what the app uses; the parts that are run only use what both have). Set BEEKEEPER_PWSH to the path of
 * `pwsh` to use another place than the default one. The program runs in a home directory of its own that is removed after.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PWSH =
  process.env['BEEKEEPER_PWSH'] ?? join(homedir(), 'beekeeper-run', 'tools', 'pwsh-7.7.1', 'pwsh');
const available = existsSync(PWSH);

const SCRIPT = readFileSync(
  join(process.cwd(), 'resources', 'scripts', 'ui-tree.ps1'),
  'utf8',
).replace(/\r\n/g, '\n');

function cutOut(pattern: RegExp): string {
  const found = pattern.exec(SCRIPT);
  if (found === null) throw new Error(`ui-tree.ps1 has nothing like ${pattern.source}`);
  return found[0];
}

const functionOf = (name: string): string =>
  cutOut(new RegExp(`^function ${name} \\{[\\s\\S]*?\\n\\}`, 'm'));

/** A lone half of a pair of UTF-16 units cannot be written in JSON that every parser takes: the driver puts it in. */
const LONE = '<LONE>';

interface SecretCase {
  key: string;
  name?: string;
  id?: string;
  help?: string;
  labeledBy?: string;
  password?: boolean;
  secret: boolean;
}

const SECRET_CASES: readonly SecretCase[] = [
  { key: 'a password box, whatever it is called', name: 'Search', password: true, secret: true },
  { key: 'a box called PIN', name: 'PIN', secret: true },
  { key: 'a variation selector inside PIN', name: 'P\ufe0fIN', secret: true },
  { key: 'a grapheme joiner inside PIN', name: 'P\u034fIN', secret: true },
  { key: 'a zero width space inside password', name: 'Pass\u200bword', secret: true },
  {
    key: 'a tag character (two units) inside password',
    name: 'pass\udb40\udc20word',
    secret: true,
  },
  {
    key: 'a variation selector of the supplement inside PIN',
    name: 'P\udb40\udd00IN',
    secret: true,
  },
  { key: 'a Hangul filler inside security code', name: 'Security\u3164 code', secret: true },
  { key: 'a half-width Hangul filler inside api key', name: 'API\uffa0 key', secret: true },
  { key: 'a Khmer inherent vowel inside token', name: 'To\u17b4ken', secret: true },
  { key: 'a Mongolian selector inside secret', name: 'Sec\u180bret', secret: true },
  {
    key: 'a soft hyphen and a direction mark in card number',
    name: 'Card\u00ad number\u200e',
    secret: true,
  },
  { key: 'a control character inside password', name: 'Pass\u0007word', secret: true },
  { key: 'full-width letters of PIN', name: '\uff30\uff29\uff2e', secret: true },
  {
    key: 'a hidden character inside the AutomationId',
    name: 'Field',
    id: 'txt_P\ufe0fassword',
    secret: true,
  },
  {
    key: 'a hidden character inside the help text',
    name: 'Field',
    help: 'Type your p\ufe0fin here',
    secret: true,
  },
  {
    key: 'a hidden character inside the label',
    name: 'Field',
    labeledBy: 'Enter your P\u034fIN',
    secret: true,
  },
  { key: 'the end of a long name', name: `${'x '.repeat(300)}PIN`, secret: true },
  { key: 'a name that cannot be written plainly', name: `Notes${LONE}`, secret: true },
  { key: 'a box called Search', name: 'Search', secret: false },
  { key: 'a box that has no name at all', secret: false },
  { key: 'pin inside a longer word', name: 'Spinning', secret: false },
  { key: 'a name with an emoji and its selector', name: 'Notes \u2764\ufe0f', secret: false },
];

interface WordsCase {
  key: string;
  ranges?: string[];
  value?: string;
  /** The range that is read fails. */
  fails?: boolean;
  words: string | null;
  left: boolean;
  asked: string[];
}

const SCROLLED = 'CONFIDENTIAL-PREFIX-0000 ... the end of a long line that is what is in view';

const WORDS_CASES: readonly WordsCase[] = [
  {
    key: 'a box that says what is in view',
    ranges: ['first line', 'second line'],
    words: 'first line\nsecond line\n',
    left: false,
    asked: ['text'],
  },
  {
    key: 'a box that says what is in view and also gives its whole value',
    ranges: ['in view'],
    value: SCROLLED,
    words: 'in view\n',
    left: false,
    asked: ['text'],
  },
  {
    key: 'a box that only gives its value, scrolled past a confidential start',
    value: SCROLLED,
    words: null,
    left: true,
    asked: ['text', 'value'],
  },
  {
    key: 'a box that only gives its value, and has none',
    value: '',
    words: null,
    left: false,
    asked: ['text', 'value'],
  },
  { key: 'a box that gives nothing', words: null, left: false, asked: ['text', 'value'] },
  {
    key: 'a box whose range cannot be read',
    ranges: ['never seen'],
    fails: true,
    words: null,
    left: true,
    asked: ['text'],
  },
];

interface Outcome {
  secret: Record<string, boolean>;
  words: Record<string, { words: string | null; left: boolean; asked: string[] }>;
}

const STUBS = String.raw`
namespace System.Windows.Automation
{
    public class AutomationPattern { }
    public static class TextPattern { public static readonly AutomationPattern Pattern = new AutomationPattern(); }
    public static class ValuePattern { public static readonly AutomationPattern Pattern = new AutomationPattern(); }
}
namespace Fixture
{
    public class Range
    {
        public string Text;
        public string GetText(int most) { return Text.Length > most ? Text.Substring(0, most) : Text; }
    }
    public class TextProvider
    {
        public Range[] Ranges;
        public bool Fails;
        public Range[] GetVisibleRanges()
        {
            if (Fails) { throw new System.InvalidOperationException("the range cannot be read"); }
            return Ranges;
        }
    }
    public class ValueCurrent { public string Value; }
    public class ValueProvider { public ValueCurrent Current = new ValueCurrent(); }
    public class Element
    {
        public TextProvider Text;
        public ValueProvider Value;
        public System.Collections.Generic.List<string> Asked = new System.Collections.Generic.List<string>();
        public bool TryGetCurrentPattern(System.Windows.Automation.AutomationPattern pattern, out object result)
        {
            if (pattern == System.Windows.Automation.TextPattern.Pattern) { Asked.Add("text"); result = Text; return Text != null; }
            if (pattern == System.Windows.Automation.ValuePattern.Pattern) { Asked.Add("value"); result = Value; return Value != null; }
            result = null;
            return false;
        }
    }
}
`;

const DRIVER = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '$MaxTextChars = 4000',
  `Add-Type -TypeDefinition @'${STUBS}'@`,
  cutOut(/^\$charLimit = .*$/m),
  cutOut(/^\$secretName = [\s\S]*?RegexOptions\]::IgnoreCase\)$/m),
  cutOut(/^\$unseen = .*$/m),
  functionOf('Get-Plain'),
  functionOf('Test-Secret'),
  functionOf('Read-Words'),
  `$lone = [string][char]0xD800`,
  '$cases = Get-Content -Raw -LiteralPath $args[0] -Encoding UTF8 | ConvertFrom-Json',
  '$result = [ordered]@{ secret = [ordered]@{}; words = [ordered]@{} }',
  'foreach ($case in $cases.secret) {',
  '  $label = $null',
  '  if ($null -ne $case.labeledBy) { $label = [pscustomobject]@{ Current = [pscustomobject]@{ Name = [string]$case.labeledBy } } }',
  `  $name = $case.name; if ($null -ne $name) { $name = $name.Replace('${LONE}', $lone) }`,
  '  $info = [pscustomobject]@{ IsPassword = [bool]$case.password; Name = $name; AutomationId = $case.id; HelpText = $case.help; LabeledBy = $label }',
  '  $result.secret[$case.key] = [bool](Test-Secret $info)',
  '}',
  'foreach ($case in $cases.words) {',
  '  $element = New-Object Fixture.Element',
  '  if ($null -ne $case.ranges) {',
  '    $element.Text = New-Object Fixture.TextProvider',
  '    $element.Text.Fails = [bool]$case.fails',
  '    $element.Text.Ranges = @($case.ranges | ForEach-Object { $one = New-Object Fixture.Range; $one.Text = [string]$_; $one })',
  '  }',
  '  if ($null -ne $case.value) {',
  '    $element.Value = New-Object Fixture.ValueProvider',
  '    $element.Value.Current.Value = [string]$case.value',
  '  }',
  '  $script:wordsLeft = $false',
  '  $words = Read-Words $element',
  '  $result.words[$case.key] = [ordered]@{ words = $words; left = [bool]$script:wordsLeft; asked = @($element.Asked) }',
  '}',
  '$result | ConvertTo-Json -Depth 6 -Compress',
].join('\n');

let folder = '';
let outcome: Outcome | null = null;

function run(): Outcome {
  folder = mkdtempSync(join(tmpdir(), 'beekeeper-uitree-'));
  const driver = join(folder, 'driver.ps1');
  const cases = join(folder, 'cases.json');
  writeFileSync(driver, DRIVER, 'utf8');
  writeFileSync(
    cases,
    JSON.stringify({
      secret: SECRET_CASES.map(({ key, name, id, help, labeledBy, password }) => ({
        key,
        name,
        id,
        help,
        labeledBy,
        password,
      })),
      words: WORDS_CASES.map(({ key, ranges, value, fails }) => ({ key, ranges, value, fails })),
    }),
    'utf8',
  );
  const done = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', driver, cases], {
    encoding: 'utf8',
    timeout: 120_000,
    env: {
      ...process.env,
      HOME: folder,
      XDG_CACHE_HOME: join(folder, 'cache'),
      XDG_DATA_HOME: join(folder, 'data'),
      XDG_CONFIG_HOME: join(folder, 'config'),
      POWERSHELL_TELEMETRY_OPTOUT: '1',
      POWERSHELL_UPDATECHECK: 'Off',
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
      DOTNET_NOLOGO: '1',
    },
  });
  if (done.status !== 0) {
    throw new Error(`PowerShell ended with ${String(done.status)}: ${done.stderr}${done.stdout}`);
  }
  return JSON.parse(done.stdout) as Outcome;
}

describe.skipIf(!available)('ui-tree.ps1, run by PowerShell', () => {
  beforeAll(() => {
    outcome = run();
  }, 180_000);

  afterAll(() => {
    if (folder !== '') rmSync(folder, { recursive: true, force: true });
  });

  describe('telling a box that holds a secret', () => {
    it.each(SECRET_CASES)('$key: secret is $secret', ({ key, secret }) => {
      expect(outcome?.secret[key]).toBe(secret);
    });
  });

  describe('the words that a box gives', () => {
    it.each(WORDS_CASES)('$key', ({ key, words, left, asked }) => {
      expect(outcome?.words[key]).toEqual({ words, left, asked });
    });

    it('never has a word of the value of a box that did not say which part of it was in view', () => {
      const answers = JSON.stringify(outcome?.words);
      expect(answers).not.toContain('CONFIDENTIAL-PREFIX');
      expect(answers).not.toContain('never seen');
    });
  });
});

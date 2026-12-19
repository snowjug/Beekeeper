/**
 * The cases for the parts of `ui-tree.ps1` that decide what a model is told of a window (how a name is read as a person reads it,
 * the tell of a box that holds a secret, the words that a box gives), and the PowerShell program that runs them. Windows UI
 * Automation is not on every machine, so a box is stood in for by a small object that records what it is asked; the functions are
 * the script's own text, cut out of it, and nothing of them is written again here. `uiTreeLogic.test.ts` runs the cases with
 * PowerShell 7 where there is one, and `tests/windows/uiTreeLogic.windows.test.ts` with the Windows PowerShell 5.1 that the app
 * uses. The program runs in a folder of its own that is removed after.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/** `pwsh` of PowerShell 7 on this machine; set BEEKEEPER_PWSH to the path of another one. */
export function pwsh7Path(): string {
  return (
    process.env['BEEKEEPER_PWSH'] ?? join(homedir(), 'beekeeper-run', 'tools', 'pwsh-7.7.1', 'pwsh')
  );
}

/** The settings that keep PowerShell 7 on Linux inside a folder of its own, and quiet. */
export function unixPrivateEnv(home: string): NodeJS.ProcessEnv {
  return {
    HOME: home,
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_CONFIG_HOME: join(home, 'config'),
    POWERSHELL_TELEMETRY_OPTOUT: '1',
    POWERSHELL_UPDATECHECK: 'Off',
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_NOLOGO: '1',
  };
}

/** The text of the script, with the line ends of Unix. */
export function readUiTreeScript(root: string = process.cwd()): string {
  return readFileSync(join(root, 'resources', 'scripts', 'ui-tree.ps1'), 'utf8').replace(
    /\r\n/g,
    '\n',
  );
}

/** A lone half of a pair of UTF-16 units cannot be written in JSON that every parser takes: the driver puts it in. */
const LONE = '<LONE>';

export interface SecretCase {
  key: string;
  name?: string;
  id?: string;
  help?: string;
  labeledBy?: string;
  password?: boolean;
  secret: boolean;
  /** A case about what the shell does (the password flag, a half of a pair of units), which a name in text cannot say. */
  shellOnly?: boolean;
}

export const SECRET_CASES: readonly SecretCase[] = [
  {
    key: 'a password box, whatever it is called',
    name: 'Search',
    password: true,
    secret: true,
    shellOnly: true,
  },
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
  { key: 'API KEY in capitals', name: 'API KEY', secret: true },
  { key: 'SECURITY CODE in capitals', name: 'SECURITY CODE', secret: true },
  { key: 'CARD NUMBER in capitals', name: 'CARD NUMBER', secret: true },
  { key: 'a line feed between the words of api key', name: 'API\nkey', secret: true },
  { key: 'a tab between the words of api key', name: 'API\tkey', secret: true },
  { key: 'two spaces between the words of api key', name: 'API  key', secret: true },
  {
    key: 'a carriage return and a line feed between the words of security code',
    name: 'Security\r\ncode',
    secret: true,
  },
  { key: 'two spaces between the words of card number', name: 'Card  number', secret: true },
  {
    key: 'a no-break space between the words of card number',
    name: 'Card\u00a0number',
    secret: true,
  },
  {
    key: 'two ideographic spaces between the words of api key',
    name: 'API\u3000\u3000key',
    secret: true,
  },
  { key: 'a dotted capital I in PIN, as Turkish writes it', name: 'P\u0130N', secret: true },
  { key: 'a dotless i in pin', name: 'p\u0131n', secret: true },
  { key: 'dotted capitals I in SECURITY CODE', name: 'SECUR\u0130TY CODE', secret: true },
  {
    key: 'a capital I and a dot above, as two characters, in PIN',
    name: 'PI\u0307N',
    secret: true,
  },
  {
    key: 'an underscore between the words of api key, in the id',
    name: 'Field',
    id: 'txt_api_key',
    secret: true,
  },
  {
    key: 'a hyphen between the words of security code, in the help text',
    name: 'Field',
    help: 'security-code',
    secret: true,
  },
  { key: 'api key as one word, in the id', name: 'Field', id: 'apiKey', secret: true },
  { key: 'PIN after an underscore, in the id', name: 'Field', id: 'txt_pin', secret: true },
  { key: 'PIN after a prefix in camel case, in the id', name: 'Field', id: 'txtPin', secret: true },
  { key: 'PIN before a word in capitals and small letters', name: 'PINCode', secret: true },
  {
    key: 'a capital run of letters before a word: PINBox',
    name: 'Field',
    id: 'PINBox',
    secret: true,
  },
  { key: 'pin and code written as one word', name: 'pincode', secret: true },
  { key: 'pin and number with an underscore', name: 'Field', id: 'pin_number', secret: true },
  {
    key: 'a capital run of letters before a word, in the id',
    name: 'Field',
    id: 'APIKey',
    secret: true,
  },
  { key: 'api key after a prefix in camel case', name: 'Field', id: 'txtApiKey', secret: true },
  { key: 'card number in camel case', name: 'Field', id: 'cardNumber', secret: true },
  { key: 'security code with an underscore', name: 'Field', id: 'security_code', secret: true },
  { key: 'a digit before a capital: cvv2Code', name: 'Field', id: 'cvv2Code', secret: true },
  { key: 'cvv followed by a digit', name: 'CVV2', secret: true },
  { key: 'pass word as two words', name: 'Pass word', secret: true },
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
  {
    key: 'a name that cannot be written plainly',
    name: `Notes${LONE}`,
    secret: true,
    shellOnly: true,
  },
  { key: 'a box called Search', name: 'Search', secret: false },
  { key: 'a box that has no name at all', secret: false },
  { key: 'pin inside a longer word', name: 'Spinning', secret: false },
  { key: 'pin inside a longer word, in capitals', name: 'SPINNING', secret: false },
  { key: 'pin at the start or the end of longer words', name: 'Ping the pins', secret: false },
  { key: 'pin inside words in camel case', name: 'Field', id: 'txtSpinningWheel', secret: false },
  {
    key: 'pin at the start of a word in camel case',
    name: 'Field',
    id: 'PinterestSearch',
    secret: false,
  },
  {
    key: 'the capitals of a word that is not a secret',
    name: 'Field',
    id: 'TOPINFO',
    secret: false,
  },
  {
    key: 'a capital run that ends in the s of spin: SPINBox',
    name: 'Field',
    id: 'SPINBox',
    secret: false,
  },
  { key: 'a name with an emoji and its selector', name: 'Notes \u2764\ufe0f', secret: false },
];

export interface WordsCase {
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

export const WORDS_CASES: readonly WordsCase[] = [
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

/** What the driver reports, by the `key` of each case. */
export interface UiTreeOutcome {
  secret: Record<string, boolean>;
  /** The same cases of `secret`, with the Turkish culture on, in which a capital I is not the capital of i. */
  secretTurkish: Record<string, boolean>;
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

/** The program that runs the cases: the stand-ins, then the functions of the script cut out of it, then the loop over the cases. */
export function buildDriver(script: string): string {
  const cutOut = (pattern: RegExp): string => {
    const found = pattern.exec(script);
    if (found === null) throw new Error(`ui-tree.ps1 has nothing like ${pattern.source}`);
    return found[0];
  };
  const functionOf = (name: string): string =>
    cutOut(new RegExp(`^function ${name} \\{[\\s\\S]*?\\n\\}`, 'm'));
  // The pattern that tells a secret is made when the script starts, in the culture that it runs in: it is cut out once to be made
  // as the script makes it, and once more after the culture was changed, as it is made on a PC where that culture is on.
  const secretName = cutOut(/^\$secretName = [\s\S]*?\)$/m);
  const secretPass = (into: string): string[] => [
    'foreach ($case in $cases.secret) {',
    '  $label = $null',
    '  if ($null -ne $case.labeledBy) { $label = [pscustomobject]@{ Current = [pscustomobject]@{ Name = [string]$case.labeledBy } } }',
    `  $name = $case.name; if ($null -ne $name) { $name = $name.Replace('${LONE}', $lone) }`,
    '  $info = [pscustomobject]@{ IsPassword = [bool]$case.password; Name = $name; AutomationId = $case.id; HelpText = $case.help; LabeledBy = $label }',
    `  $result.${into}[$case.key] = [bool](Test-Secret $info)`,
    '}',
  ];
  return [
    "$ErrorActionPreference = 'Stop'",
    // Where there is no console to give an encoding to, Windows PowerShell says so by failing: the answer is plain ASCII anyway.
    'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }',
    '$MaxTextChars = 4000',
    `Add-Type -TypeDefinition @'${STUBS}'@`,
    cutOut(/^\$charLimit = .*$/m),
    secretName,
    cutOut(/^\$unseen = .*$/m),
    cutOut(/^\$camelLower = .*$/m),
    cutOut(/^\$camelCapitals = .*$/m),
    functionOf('Get-Plain'),
    functionOf('Split-Camel'),
    functionOf('Get-Names'),
    functionOf('Test-Secret'),
    functionOf('Read-Words'),
    `$lone = [string][char]0xD800`,
    '$cases = Get-Content -Raw -LiteralPath $args[0] -Encoding UTF8 | ConvertFrom-Json',
    '$result = [ordered]@{ secret = [ordered]@{}; secretTurkish = [ordered]@{}; words = [ordered]@{} }',
    ...secretPass('secret'),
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
    "[System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::GetCultureInfo('tr-TR')",
    secretName,
    ...secretPass('secretTurkish'),
    '$result | ConvertTo-Json -Depth 6 -Compress',
  ].join('\n');
}

/** The last line of the output that is a JSON object: a shell may print a byte order mark or a notice besides it. */
function outcomeOf(stdout: string): UiTreeOutcome {
  const line = stdout
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter((part) => part.startsWith('{'))
    .at(-1);
  if (line === undefined) throw new Error(`PowerShell printed no JSON: ${stdout}`);
  return JSON.parse(line) as UiTreeOutcome;
}

export interface UiTreeRunOptions {
  /** The PowerShell to run: `pwsh` of PowerShell 7, or `powershell.exe` of Windows. */
  executable: string;
  /** What goes before `-File`: `-NoProfile`, `-NonInteractive`, and `-ExecutionPolicy Bypass` for Windows PowerShell. */
  flags: readonly string[];
  /** What to add to the environment, given the folder that the run has to itself. */
  env?: (folder: string) => NodeJS.ProcessEnv;
  /** The text of `ui-tree.ps1`; the file of the project when left out. */
  script?: string;
}

/** Runs every case in one PowerShell, and answers what it reported for each. Throws when it could not be run. */
export function runUiTreeCases(options: UiTreeRunOptions): UiTreeOutcome {
  const folder = mkdtempSync(join(tmpdir(), 'beekeeper-uitree-'));
  try {
    const driver = join(folder, 'driver.ps1');
    const cases = join(folder, 'cases.json');
    writeFileSync(driver, buildDriver(options.script ?? readUiTreeScript()), 'utf8');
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
    const done = spawnSync(options.executable, [...options.flags, '-File', driver, cases], {
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env, ...options.env?.(folder) },
    });
    if (done.status !== 0) {
      const why = done.error === undefined ? '' : `${done.error.message} `;
      throw new Error(
        `PowerShell ended with ${String(done.status)}: ${why}${done.stderr}${done.stdout}`,
      );
    }
    return outcomeOf(done.stdout);
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

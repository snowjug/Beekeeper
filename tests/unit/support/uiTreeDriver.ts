/**
 * The cases for the parts of `ui-tree.ps1` that decide what a model is told of a window (how a name is read as a person reads it,
 * the tell of a box that holds a secret, the words that a box gives, the walk over the tree of the window), and the PowerShell
 * program that runs them. Windows UI Automation is not on every machine, so a node is stood in for by a small object that gives
 * what the script reads of it, records what it is asked, and fails where a case says it does; the functions and the loop are the
 * script's own text, cut out of it, and nothing of them is written again here. `uiTreeLogic.test.ts` runs the cases with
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

/** The text of the helpers that every script of the folder shares (the way it writes JSON), with the line ends of Unix. */
export function readCommonScript(root: string = process.cwd()): string {
  return readFileSync(join(root, 'resources', 'scripts', '_common.ps1'), 'utf8').replace(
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
  /**
   * The property is given as nothing, and no error: a program may have no text to give for a name, an id or a help text, and gives
   * nothing for it as readily as the empty text. It is the empty text, and what is left names the box.
   */
  nothing?: 'name' | 'id' | 'help';
  /**
   * The property cannot be read: a getter that fails (PowerShell gives nothing for such a property, as it does for a text that was
   * never there, which is why the script reads these through their getters). The box is not known to hold no secret.
   */
  fails?: 'name' | 'id' | 'help' | 'password' | 'labeledBy' | 'label';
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
  { key: 'a two-em dash between the words of api key', name: 'API\u2e3akey', secret: true },
  { key: 'a three-em dash between the words of api key', name: 'API\u2e3bkey', secret: true },
  {
    key: 'a double oblique hyphen between the words of api key',
    name: 'API\u2e17key',
    secret: true,
  },
  { key: 'a double hyphen between the words of api key', name: 'API\u2e40key', secret: true },
  { key: 'an Armenian hyphen between the words of api key', name: 'API\u058akey', secret: true },
  { key: 'a Hebrew maqaf between the words of password', name: 'Pass\u05beword', secret: true },
  { key: 'a wave dash between the words of private key', name: 'Private\u301ckey', secret: true },
  {
    key: 'a middle dot between the words of security code',
    name: 'Security\u00b7code',
    secret: true,
  },
  { key: 'a slash between the words of api key', name: 'API/key', secret: true },
  { key: 'punctuation and a space between the words of api key', name: 'API: key', secret: true },
  {
    key: 'a dash that Unicode gives in the id of a card number',
    name: 'Field',
    id: 'card\u2e3anumber',
    secret: true,
  },
  { key: 'a dotted capital I in PIN, as Turkish writes it', name: 'P\u0130N', secret: true },
  { key: 'a dotless i in pin', name: 'p\u0131n', secret: true },
  { key: 'an acute accent on the a of password', name: 'p\u00e1ssword', secret: true },
  { key: 'an acute accent on the e of secret', name: 's\u00e9cret', secret: true },
  { key: 'an acute accent on the e of key, after a hyphen', name: 'api-k\u00e9y', secret: true },
  {
    key: 'an acute accent, apart from its letter, after the p of password',
    name: 'p\u0301assword',
    secret: true,
  },
  {
    key: 'an acute accent after the last letter of the first word',
    name: 'pass\u0301 word',
    secret: true,
  },
  { key: 'two accents on one letter of secret', name: 's\u0301\u0302ecret', secret: true },
  { key: 'a diaeresis on the o of token', name: 't\u00f6ken', secret: true },
  { key: 'a circle round a letter of password', name: 'pas\u20ddsword', secret: true },
  {
    key: 'a stem of a musical sign (a mark beyond the first plane, two units) inside password',
    name: 'pa\ud834\udd65ssword',
    secret: true,
  },
  {
    key: 'a Brahmi sign (a mark beyond the first plane, two units) inside secret',
    name: 'sec\ud804\udc00ret',
    secret: true,
  },
  {
    key: 'a Glagolitic mark (beyond the first plane) after the last letter of token, in the id',
    name: 'Field',
    id: 'token\ud838\udc00',
    secret: true,
  },
  {
    key: 'a mark beyond the first plane in passport, which is not password',
    name: 'Pa\ud834\udd65ssport',
    secret: false,
  },
  { key: 'a stroke through the o of token', name: 't\u00f8ken', secret: true },
  { key: 'a sharp s for the two s of password', name: 'pa\u00dfword', secret: true },
  { key: 'a bar across the l of credential', name: 'credentia\u0142', secret: true },
  {
    key: 'the small capitals of password',
    name: '\u1d18\u1d00\ua731\ua731\u1d21\u1d0f\u0280\u1d05',
    secret: true,
  },
  {
    key: 'a grave accent in the id of a pin, in camel case',
    name: 'Field',
    id: 'txtP\u00ecn',
    secret: true,
  },
  {
    key: 'accents in a name that holds no secret',
    name: 'R\u00e9sum\u00e9 d\u00e9j\u00e0 vu',
    secret: false,
  },
  { key: 'an accent in passport, which is not password', name: 'P\u00e1ssport', secret: false },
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
  { key: 'words between the words of api key', name: 'API of the key', secret: false },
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
  // PowerShell gives $null, and no error, for a property that cannot be read: a box of which one of the properties that it is told by
  // cannot be read is not one that holds no secret. The script reads them through their getters, which fail.
  {
    key: 'a box whose name cannot be read is left alone',
    fails: 'name',
    secret: true,
    shellOnly: true,
  },
  {
    key: 'a box whose id cannot be read is left alone, whatever it is called',
    name: 'Search',
    fails: 'id',
    secret: true,
    shellOnly: true,
  },
  {
    key: 'a box whose help text cannot be read is left alone, whatever it is called',
    name: 'Search',
    fails: 'help',
    secret: true,
    shellOnly: true,
  },
  {
    key: 'a box that cannot be asked whether it holds a password is left alone, whatever it is called',
    name: 'Search',
    fails: 'password',
    secret: true,
    shellOnly: true,
  },
  {
    key: 'a box that cannot be asked for the label that it is bound to is left alone, whatever it is called',
    name: 'Search',
    fails: 'labeledBy',
    secret: true,
    shellOnly: true,
  },
  {
    key: 'a box whose label cannot be read is left alone, whatever it is called',
    name: 'Search',
    labeledBy: 'Shown',
    fails: 'label',
    secret: true,
    shellOnly: true,
  },
  // A program may give nothing, and no error, for a text that it has none of: that is the empty text, and what is left names the box.
  {
    key: 'a box whose name is given as nothing is told by what else names it: no secret in an innocent id',
    nothing: 'name',
    id: 'search',
    secret: false,
    shellOnly: true,
  },
  {
    key: 'a box whose name is given as nothing is a secret when its id says so',
    nothing: 'name',
    id: 'recoveryCode',
    secret: true,
    shellOnly: true,
  },
  {
    key: 'a box whose id is given as nothing is told by its name',
    name: 'Search',
    nothing: 'id',
    secret: false,
    shellOnly: true,
  },
  {
    key: 'a box whose help text is given as nothing is a secret when its name says so',
    name: 'PIN',
    nothing: 'help',
    secret: true,
    shellOnly: true,
  },
  // The words of a name may be apart by any dash of Unicode: a non-breaking hyphen is written as the hyphen of Unicode by the
  // plain form of a name, and that, an en dash and a minus sign are dashes as much as the one of the keyboard.
  { key: 'api key with a non-breaking hyphen', name: 'API\u2011key', secret: true },
  { key: 'api key with the hyphen of Unicode', name: 'api\u2010key', secret: true },
  { key: 'api key with an en dash', name: 'API\u2013key', secret: true },
  { key: 'api key with a minus sign', name: 'api\u2212key', secret: true },
  { key: 'a password with a non-breaking hyphen', name: 'Pass\u2011word', secret: true },
  { key: 'a recovery key', name: 'Recovery key', secret: true },
  {
    key: 'a recovery key with a non-breaking hyphen, in the label',
    name: 'Field',
    labeledBy: 'Recovery\u2011key',
    secret: true,
  },
  { key: 'a recovery code, in the id', name: 'Field', id: 'recoveryCode', secret: true },
  { key: 'a recovery phrase', name: 'Recovery phrase', secret: true },
  { key: 'a private key', name: 'Private key', secret: true },
  { key: 'a seed phrase', name: 'Seed phrase', secret: true },
  { key: 'the words of a seed', name: 'Seed words', secret: true },
  { key: 'a mnemonic', name: 'Mnemonic', secret: true },
  { key: 'a backup code', name: 'Backup code', secret: true },
  { key: 'a one-time code with a non-breaking hyphen', name: 'One\u2011time code', secret: true },
  { key: 'a one time password', name: 'One time password', secret: true },
  { key: 'OTP', name: 'OTP', secret: true },
  { key: 'OTP after a prefix in camel case, in the id', name: 'Field', id: 'txtOtp', secret: true },
  { key: 'a verification code', name: 'Verification code', secret: true },
  { key: 'an authentication key', name: 'Authentication key', secret: true },
  { key: 'credentials', name: 'Credentials', secret: true },
  { key: 'recovery options', name: 'Recovery options', secret: false },
  { key: 'private browsing', name: 'Private browsing', secret: false },
  { key: 'seed packets', name: 'Seed packets', secret: false },
  { key: 'a backup folder', name: 'Backup folder', secret: false },
  { key: 'otp inside a longer word', name: 'Footprint', secret: false },
  { key: 'a one way street', name: 'One way street', secret: false },
];

export interface WordsCase {
  key: string;
  ranges?: string[];
  value?: string;
  /**
   * What fails when the value of the box is read through its value pattern, as a getter of a real pattern may: the information
   * of the pattern (`Current`) or the value in it (`Value`). PowerShell gives nothing, and no error, for a property whose getter fails.
   */
  valueFails?: 'Current' | 'Value';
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
  {
    key: 'a box that only gives its value, whose pattern cannot give its information: that it has no words is not known',
    value: '',
    valueFails: 'Current',
    words: null,
    left: true,
    asked: ['text', 'value'],
  },
  {
    key: 'a box that only gives its value, whose value cannot be read: that it has no words is not known',
    value: '',
    valueFails: 'Value',
    words: null,
    left: true,
    asked: ['text', 'value'],
  },
  {
    key: 'a box that gives what is in view, and also a value that cannot be read: the words in view are read, and nothing is said to be left',
    ranges: ['in view'],
    value: SCROLLED,
    valueFails: 'Value',
    words: 'in view\n',
    left: false,
    asked: ['text'],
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

/** The place of a node on the screen: whole numbers or not, or one of the rectangles that Windows gives for a node that has none. */
export type WalkRect =
  | { x: number; y: number; width: number; height: number }
  | 'empty'
  | 'infinite'
  | 'infinite-origin';

/** A node of UI Automation as the script reads it, and what goes wrong when it is asked. */
export interface WalkNode {
  /** Names the node in the facts: no two of a case have the same one (letters are not told apart), and none is `root`. */
  id: string;
  /** The window (`root`) or the node that this one is a child of; the children of one node come in the order of the list. */
  parent: string;
  /** What it is called: its id when left out. */
  name?: string;
  /** The type of control, as `ControlType.<kind>`: Pane when left out. */
  kind?: string;
  rect?: WalkRect;
  offscreen?: boolean;
  /** True when left out. */
  enabled?: boolean;
  focused?: boolean;
  /** The id that the program gives it: `[42, its place in the list]` when left out, none when null. */
  runtimeId?: readonly number[] | null;
  automationId?: string;
  /** The class of the window that the node is: empty when left out. */
  className?: string;
  help?: string;
  labeledBy?: string;
  password?: boolean;
  /** The ranges of words in view that the box gives through its text pattern, one text each: left out, the box has no such pattern. */
  ranges?: readonly string[];
  /** The value that the box gives through its value pattern: left out, the box has no such pattern. */
  value?: string;
  /** What fails when that value is read: the information of the pattern (`Current`) or the value in it (`Value`). */
  valueFails?: 'Current' | 'Value';
  /** What the control says it is switched to (`On`, `Off`, `Indeterminate`), selected in (a boolean) or open to (`Expanded`, ...). */
  toggle?: string;
  selected?: boolean;
  expand?: string;
  idThrows?: boolean;
  /**
   * Reading what the node is (its `Current`) fails. PowerShell does not pass on the failure of a property: the script is given
   * nothing (`$null`), and has to tell that for itself.
   */
  currentThrows?: boolean;
  /**
   * Properties of what the node gives that fail one by one, as the properties of a real node do when it is gone or does not
   * answer: `Name`, `IsOffscreen`, `BoundingRectangle`, `ControlType`, `ProgrammaticName` (of the type), `IsEnabled`,
   * `HasKeyboardFocus`, `IsPassword`, `AutomationId`, `HelpText`, `LabeledBy`. PowerShell gives `$null` for each of them, as it does
   * for `Current`, unless the script reads it through its getter, which fails: the script does that for the ones that are text.
   */
  fails?: readonly string[];
  /** The name is given as nothing, and no error: an unnamed pane has no text to give, and the empty text is what that is. */
  nameNull?: boolean;
  /** The id that the program gives (`AutomationId`) is given as nothing, and no error. */
  idNull?: boolean;
  /** The help text is given as nothing, and no error. */
  helpNull?: boolean;
  /** The label that the box is bound to cannot be read (its `Current` fails). */
  labelFails?: boolean;
  /** What the node says it is switched to, selected in or open to (whichever of `toggle`, `selected` and `expand` it has) cannot be read. */
  stateFails?: boolean;
  /** The node cannot be asked for its patterns at all. */
  patternsThrow?: boolean;
  firstChildThrows?: boolean;
  nextSiblingThrows?: boolean;
  /** Asking for the next sibling gives this node again, for ever. */
  siblingsLoop?: boolean;
  /** Asking for the next sibling takes this long. */
  siblingDelayMs?: number;
  /** Asking for the first child takes this long. */
  firstChildDelayMs?: number;
  /** Reading what the node is (its `Current`) takes this long. */
  readDelayMs?: number;
  /**
   * The process that the node belongs to: the one that the script was asked about when left out. The children of a frame that
   * belong to that process are the windows of the program that the frame shows (`setup.windowProcess` is the frame's own).
   */
  process?: number;
}

/** What the script is told besides the nodes: the numbers it was started with, and the window. */
export interface WalkSetup {
  maxControls?: number;
  maxTexts?: number;
  maxTextChars?: number;
  maxVisits?: number;
  /** The time that is left to read, from the start of the walk; negative: it is over already. A long one when left out. */
  deadlineMs?: number;
  /** What the window is called when the walk starts (the script asks for it once, before the walk). */
  title?: string;
  /** The window is given no name when the walk starts, and no error: it is an untitled one. */
  titleNull?: boolean;
  /** What the window is called once the walk is over (the script asks again): the title when left out. */
  rootName?: string;
  /** The window is given no name once the walk is over, and no error. */
  rootEndNameNull?: boolean;
  rootFirstChildThrows?: boolean;
  /** The frame cannot be searched for the windows that belong to the program (see `windowProcess`). */
  rootSearchThrows?: boolean;
  /** The window cannot be asked what it is: PowerShell gives nothing, from the first time on (see `currentThrows`). */
  rootCurrentThrows?: boolean;
  /** The window can be asked what it is when the walk starts, and cannot be once the walk is over. */
  rootCurrentThrowsAtEnd?: boolean;
  /** Properties of what the window gives that fail when the walk starts: `Name`, `BoundingRectangle`, `ProcessId`. */
  rootFails?: readonly string[];
  /** The same, when the walk is over. */
  rootEndFails?: readonly string[];
  /** The process that Windows says the window belongs to; the one that the script was asked about when left out. */
  windowProcess?: number;
}

export interface WalkControl {
  id: string;
  name: string;
  kind: string;
  x: number;
  y: number;
  width: number;
  height: number;
  enabled: boolean;
  focused: boolean;
  state: string;
  /**
   * The state could not be read (its getter failed): `state` is empty, and that is not the state of a control that has none. Two
   * reads are compared by the state of a control only when it was read in both.
   */
  stateUnread: boolean;
  /** The name was cut to the length that the script keeps: what is left of it cannot tell controls apart. */
  nameCut: boolean;
  /**
   * The processes, other than the window's, that the control belongs to or lies under (the process of the control, and of every
   * node above it that has one of another): none when it belongs to the window's own and lies under none of another.
   */
  pids?: readonly number[];
}

export interface WalkText {
  control: string;
  named: string[];
  text: string;
  /** Where the box is that holds the words, in the pixels of the screen. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The processes, other than the window's, that the box belongs to or lies under: none when it is of the window's own. */
  pids?: readonly number[];
}

/** A box with its words as far as a case says of it: where the box is is not looked at when the case leaves it out. */
export type WalkTextFact = Pick<WalkText, 'control' | 'named' | 'text'> &
  Partial<Pick<WalkText, 'x' | 'y' | 'width' | 'height' | 'pids'>>;

/** What the reply of the script is held to. What a case leaves out is held to be nothing: no word cut, nothing cut short. */
export interface WalkFacts {
  /** The names of the controls that the reply lists, in the order of the list. */
  listed?: readonly string[];
  /** The controls that the reply lists, as far as each of them says (a field that is left out is not looked at). */
  controls?: readonly Partial<WalkControl>[];
  texts?: readonly WalkTextFact[];
  /** What the boxes that were given words were asked for, by id (a box that is left out is not looked at). */
  asked?: Readonly<Record<string, readonly string[]>>;
  /** A limit of the walk was reached (controls, nodes visited, time, depth): what is after it was not read. */
  truncated?: boolean;
  /** A step of the walk failed: controls may be missing anywhere in the list, not only at its end. */
  failed?: boolean;
  /** Something under a box that holds a secret, or that cannot be told from one that does, was left unread on purpose. */
  withheld?: boolean;
  textCut?: boolean;
  unreadable?: boolean;
  title?: string;
  /** What the window is called when the walk is over; null: that could not be read. */
  titleEnd?: string | null;
  /** The script gave up with this code, and made no reply that counts. */
  exit?: string;
}

export interface WalkCase {
  key: string;
  nodes: readonly WalkNode[];
  setup?: WalkSetup;
  /** The case is run on a PC of Turkish settings (in which a capital I is not the capital of i), as the secret cases are twice. */
  turkish?: boolean;
  facts: WalkFacts;
  /**
   * What a model is told of the window when the reply is read as the app reads it (the reader, then what `read_window` makes of
   * it): none of the texts of `without` is in it, whatever the tool is asked for, and every one of `with` is when the words are
   * asked for. Cases that say it are also run end to end in `tests/unit/main/hive/ui/tools.test.ts`.
   */
  reads?: { without: readonly string[]; with: readonly string[] };
}

const place = (x: number, y: number, width: number, height: number): WalkRect => ({
  x,
  y,
  width,
  height,
});

/** What a box that holds a secret, or cannot be told from one that does, gives of itself: no name, no id, no state. */
const GENERIC_BOX: Partial<WalkControl> = {
  id: '',
  name: '',
  kind: 'ControlType.Edit',
  enabled: true,
  focused: false,
  state: '',
  stateUnread: false,
  nameCut: false,
};
/** The same for a document. */
const GENERIC_DOCUMENT: Partial<WalkControl> = { ...GENERIC_BOX, kind: 'ControlType.Document' };
/** Every synthetic secret of the cases that follow begins with this, so that a model is told none of them by one check. */
const SECRET_MARK = 'SECRET-';
/**
 * What may lie under a box that holds a secret, each called and holding what a secret may be: a text that is its value, an edit
 * box and a document in it, and a text a level further down.
 */
const underABox = (parent: string, tag: string): WalkNode[] => [
  { id: `${parent}Text`, parent, name: `${SECRET_MARK}TEXT-${tag}`, kind: 'Text' },
  {
    id: `${parent}Edit`,
    parent,
    name: `${SECRET_MARK}EDIT-${tag}`,
    kind: 'Edit',
    ranges: [`${SECRET_MARK}WORDS-${tag}`],
  },
  {
    id: `${parent}Doc`,
    parent,
    name: `${SECRET_MARK}DOC-${tag}`,
    kind: 'Document',
    ranges: [`${SECRET_MARK}WORDS-${tag}-DOC`],
  },
  { id: `${parent}Deep`, parent: `${parent}Text`, name: `${SECRET_MARK}DEEP-${tag}`, kind: 'Text' },
];
/** A case that is run on a PC of Turkish settings as well as on one of the usual settings, as the secret cases are. */
const bothCultures = (one: WalkCase): WalkCase[] => [
  one,
  { ...one, key: `${one.key} (on a PC of Turkish settings)`, turkish: true },
];
const DEFAULT_PLACE = place(0, 0, 100, 20);
const names = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, at) => `${prefix}${String(at + 1)}`);
/** `count` nodes side by side. */
const row = (prefix: string, count: number, parent: string, more: Partial<WalkNode> = {}) =>
  names(prefix, count).map((id): WalkNode => ({ id, parent, ...more }));
/** `count` nodes, each the child of the one before it. */
const line = (
  prefix: string,
  count: number,
  parent: string,
  more: (position: number) => Partial<WalkNode> = () => ({}),
) =>
  names(prefix, count).map((id, at): WalkNode => ({
    id,
    parent: at === 0 ? parent : `${prefix}${String(at)}`,
    ...more(at + 1),
  }));

/** What a control that is named by an enemy of the reply might be called: a name is data, and may be made of anything. */
const HOSTILE_NAME = 'a "quoted" \\ name",\n"enabled":false,"x":"\tand \u0007 bell';

/** What a control says of itself when it has nothing to say of its state, its id or its place. */
const plain = { enabled: true, focused: false, state: '' } as const;

/** A node that fails at one of its properties, among nodes that do not: only it is left out, with what is under it. */
const failingProperty = (property: string): WalkCase => ({
  key: `a node whose ${property} cannot be read is a step that failed: it is left out with what is under it, the read is not whole, and its next sibling is read`,
  nodes: [
    { id: 'A', parent: 'root', fails: [property] },
    { id: 'B', parent: 'root' },
    { id: 'A1', parent: 'A' },
    { id: 'B1', parent: 'B' },
  ],
  facts: { listed: ['B', 'B1'], failed: true },
});

/** A window that cannot be read at what the script first asks of it: the walk is not made, and the title is not asked for again. */
const unreadableWindow = (what: string, setup: WalkSetup): WalkCase => ({
  key: `a window whose ${what} cannot be read is one that cannot be read: it is not walked, and its title is not asked for again`,
  nodes: [{ id: 'A', parent: 'root' }],
  setup,
  facts: { listed: [], unreadable: true, title: '', titleEnd: '' },
});

export const WALK_CASES: readonly WalkCase[] = [
  {
    key: 'a plain tree is listed breadth first, with the id, the kind and the place of each control',
    nodes: [
      { id: 'A', parent: 'root', kind: 'Button', rect: place(10, 10, 50, 20) },
      { id: 'B', parent: 'root', kind: 'Hyperlink', rect: place(10, 40, 50, 20) },
      { id: 'C', parent: 'root', kind: 'Pane', rect: place(0, 70, 200, 100) },
      { id: 'A1', parent: 'A', kind: 'Text', rect: place(12, 12, 40, 16) },
      { id: 'C1', parent: 'C', kind: 'Text', rect: place(5, 75, 60, 20) },
      { id: 'C2', parent: 'C', kind: 'Text', rect: place(5, 95, 60, 20) },
    ],
    facts: {
      listed: ['A', 'B', 'C', 'A1', 'C1', 'C2'],
      controls: [
        { id: '42.1', kind: 'ControlType.Button', x: 10, y: 10, width: 50, height: 20, ...plain },
        {
          id: '42.2',
          kind: 'ControlType.Hyperlink',
          x: 10,
          y: 40,
          width: 50,
          height: 20,
          ...plain,
        },
        { id: '42.3', kind: 'ControlType.Pane', x: 0, y: 70, width: 200, height: 100, ...plain },
        { id: '42.4', kind: 'ControlType.Text', x: 12, y: 12, width: 40, height: 16, ...plain },
        { id: '42.5', kind: 'ControlType.Text', x: 5, y: 75, width: 60, height: 20, ...plain },
        { id: '42.6', kind: 'ControlType.Text', x: 5, y: 95, width: 60, height: 20, ...plain },
      ],
    },
  },
  {
    key: 'a place with a fraction is rounded to a whole pixel, half to the even one, and may be left of the screen',
    nodes: [
      { id: 'Left', parent: 'root', rect: place(-1920.4, 20.6, 49.5, 20.5) },
      { id: 'Even', parent: 'root', rect: place(0.5, 1.5, 2.5, 3.5) },
    ],
    facts: {
      listed: ['Left', 'Even'],
      controls: [
        { x: -1920, y: 21, width: 50, height: 20 },
        { x: 0, y: 2, width: 2, height: 4 },
      ],
    },
  },
  {
    key: 'a control says whether it is enabled and has the keys, and what it is switched to, selected in or open to',
    nodes: [
      { id: 'on', parent: 'root', kind: 'Button', toggle: 'On' },
      { id: 'off', parent: 'root', kind: 'CheckBox', toggle: 'Off', enabled: false, focused: true },
      { id: 'mixed', parent: 'root', kind: 'RadioButton', toggle: 'Indeterminate' },
      { id: 'picked', parent: 'root', kind: 'ListItem', selected: true },
      { id: 'unpicked', parent: 'root', kind: 'ListItem', selected: false },
      { id: 'open', parent: 'root', kind: 'MenuItem', expand: 'Expanded' },
      { id: 'shut', parent: 'root', kind: 'TreeItem', expand: 'Collapsed' },
      { id: 'half', parent: 'root', kind: 'ComboBox', expand: 'PartiallyExpanded' },
      { id: 'leaf', parent: 'root', kind: 'SplitButton', expand: 'LeafNode' },
      { id: 'pane', parent: 'root', kind: 'Pane', toggle: 'On' },
      { id: 'both', parent: 'root', kind: 'TabItem', toggle: 'Off', selected: true },
    ],
    facts: {
      listed: [
        'on',
        'off',
        'mixed',
        'picked',
        'unpicked',
        'open',
        'shut',
        'half',
        'leaf',
        'pane',
        'both',
      ],
      controls: [
        { state: 'on', enabled: true, focused: false, stateUnread: false },
        { state: 'off', enabled: false, focused: true, stateUnread: false },
        { state: 'mixed', stateUnread: false },
        { state: 'selected', stateUnread: false },
        { state: '', stateUnread: false },
        { state: 'expanded', stateUnread: false },
        { state: 'collapsed', stateUnread: false },
        { state: '', stateUnread: false },
        { state: '', stateUnread: false },
        { state: '', stateUnread: false },
        { state: 'off', stateUnread: false },
      ],
    },
  },
  // PowerShell gives $null, and no error, for a state that cannot be read: it is not a state that is mixed (or not selected, or
  // neither open nor shut). The control is listed, with no state, and the reply says that the state could not be read (that is
  // not a state that is none), and that a step of the read failed.
  ...(
    [
      ['a toggle', { id: 'Switch', kind: 'CheckBox', toggle: 'On' }],
      ['a selection', { id: 'Item', kind: 'ListItem', selected: true }],
      ['an expansion', { id: 'Branch', kind: 'TreeItem', expand: 'Expanded' }],
    ] as const
  ).map(([what, node]): WalkCase => ({
    key: `${what} whose state cannot be read is listed with no state, and the read is not whole: it is not a state that is mixed, or none`,
    nodes: [{ ...node, parent: 'root', stateFails: true }],
    facts: {
      listed: [node.id],
      controls: [{ state: '', stateUnread: true }],
      failed: true,
    },
  })),
  {
    key: 'a control that cannot be asked for its patterns is listed with no state, and the read is not whole',
    nodes: [{ id: 'Press', parent: 'root', kind: 'Button', patternsThrow: true }],
    facts: {
      listed: ['Press'],
      controls: [{ state: '', stateUnread: true }],
      failed: true,
    },
  },
  {
    key: 'only the control whose state cannot be read is told so: the one beside it, and one that has no state to read, are not',
    nodes: [
      { id: 'Switch', parent: 'root', kind: 'CheckBox', toggle: 'On', stateFails: true },
      { id: 'Other', parent: 'root', kind: 'CheckBox', toggle: 'Off' },
      { id: 'Press', parent: 'root', kind: 'Button' },
    ],
    facts: {
      listed: ['Switch', 'Other', 'Press'],
      controls: [
        { state: '', stateUnread: true },
        { state: 'off', stateUnread: false },
        { state: '', stateUnread: false },
      ],
      failed: true,
    },
  },
  {
    key: 'a control that cannot say its id is listed without one',
    nodes: [
      { id: 'noid', parent: 'root', runtimeId: null },
      { id: 'thrown', parent: 'root', idThrows: true },
      { id: 'empty', parent: 'root', runtimeId: [] },
      { id: 'some', parent: 'root', runtimeId: [7, 8, 9] },
    ],
    facts: {
      listed: ['noid', 'thrown', 'empty', 'some'],
      controls: [{ id: '' }, { id: '' }, { id: '' }, { id: '7.8.9' }],
    },
  },
  {
    key: 'the first child of a node cannot be asked for: what is under it is not read, the read is not whole, and the walk goes on',
    nodes: [
      { id: 'A', parent: 'root', firstChildThrows: true },
      { id: 'B', parent: 'root' },
      { id: 'A1', parent: 'A' },
      { id: 'B1', parent: 'B' },
    ],
    facts: { listed: ['A', 'B', 'B1'], failed: true },
  },
  {
    key: 'the next sibling of a control cannot be asked for: the controls after it are not read, the read is not whole, and what is under the ones that were read still is',
    nodes: [
      { id: 'A', parent: 'root', nextSiblingThrows: true },
      { id: 'B', parent: 'root' },
      { id: 'C', parent: 'root' },
      { id: 'A1', parent: 'A' },
    ],
    facts: { listed: ['A', 'A1'], failed: true },
  },
  {
    key: 'a node that cannot be turned into a control is left out with what is under it, the read is not whole, and its next sibling is read',
    nodes: [
      { id: 'A', parent: 'root', rect: place(2 ** 40, 0, 50, 20) },
      { id: 'B', parent: 'root' },
      { id: 'A1', parent: 'A' },
      { id: 'B1', parent: 'B' },
    ],
    facts: { listed: ['B', 'B1'], failed: true },
  },
  {
    // PowerShell hides the failure of a property of a .NET object and gives $null: the script has to tell that for itself, and
    // takes a node that gave nothing for a step that failed, like one that throws.
    key: 'a node whose description cannot be asked for is a step that failed: it is left out with what is under it, the read is not whole, and its next sibling is read',
    nodes: [
      { id: 'A', parent: 'root', currentThrows: true },
      { id: 'B', parent: 'root' },
      { id: 'A1', parent: 'A' },
      { id: 'B1', parent: 'B' },
    ],
    facts: { listed: ['B', 'B1'], failed: true },
  },
  ...[
    'Name',
    'IsOffscreen',
    'BoundingRectangle',
    'ControlType',
    'ProgrammaticName',
    'IsEnabled',
    'HasKeyboardFocus',
    'ProcessId',
  ].map(failingProperty),
  {
    key: 'what is not read of a control that is off screen is not a failed read, whatever it would have said',
    nodes: [
      {
        id: 'A',
        parent: 'root',
        offscreen: true,
        fails: ['Name', 'BoundingRectangle', 'IsEnabled', 'HasKeyboardFocus'],
      },
      { id: 'A1', parent: 'A' },
    ],
    facts: { listed: ['A1'] },
  },
  // What a node is, is asked of every node, for an edit box or a document that is off screen may hold a secret with boxes in view
  // under it: a node of which that cannot be told is not known to hold none, and nothing is read under it.
  ...(['ControlType', 'ProgrammaticName', 'ProcessId'] as const).map((property): WalkCase => ({
    key: `a control that is off screen and whose ${property} cannot be read is a step that failed: it is not known to hold no secret, so what is under it is not walked, and its next sibling is read`,
    nodes: [
      { id: 'A', parent: 'root', offscreen: true, fails: [property] },
      { id: 'B', parent: 'root' },
      { id: 'A1', parent: 'A' },
      { id: 'B1', parent: 'B' },
    ],
    facts: { listed: ['B', 'B1'], failed: true },
  })),
  {
    key: 'what is not read of a control that has no place is not a failed read, whatever it would have said',
    nodes: [
      {
        id: 'A',
        parent: 'root',
        rect: place(0, 0, 0, 20),
        fails: ['Name', 'IsEnabled', 'HasKeyboardFocus'],
      },
      { id: 'A1', parent: 'A' },
    ],
    facts: { listed: ['A1'] },
  },
  {
    key: 'an off-screen container with controls in view: the controls are listed and the container is not',
    nodes: [
      { id: 'P', parent: 'root', offscreen: true },
      { id: 'Q', parent: 'root' },
      { id: 'C1', parent: 'P' },
      { id: 'C2', parent: 'P' },
      { id: 'PP', parent: 'P', offscreen: true },
      { id: 'D', parent: 'PP' },
    ],
    facts: { listed: ['Q', 'C1', 'C2', 'D'] },
  },
  {
    key: 'the depth that the walk goes to is reached at a control that is in view: the read is not whole',
    nodes: line('n', 14, 'root'),
    facts: { listed: names('n', 13), truncated: true },
  },
  {
    key: 'the depth that the walk goes to is reached at a control that is off screen with controls in view under it: they are not read, and the read is not whole',
    nodes: line('n', 14, 'root', (position) => (position === 13 ? { offscreen: true } : {})),
    facts: { listed: names('n', 12), truncated: true },
  },
  {
    key: 'a tree as deep as the walk goes is read whole',
    nodes: line('n', 12, 'root'),
    facts: { listed: names('n', 12) },
  },
  {
    key: 'a control at the depth that the walk goes to, with nothing under it, is read whole',
    nodes: line('n', 13, 'root'),
    facts: { listed: names('n', 13) },
  },
  {
    key: 'a control that is off screen at the depth that the walk goes to, with nothing under it, is read whole',
    nodes: line('n', 13, 'root', (position) => (position === 13 ? { offscreen: true } : {})),
    facts: { listed: names('n', 12) },
  },
  {
    key: 'a control at the depth that the walk goes to whose first child cannot be asked for is a failed read, and not a cut',
    nodes: line('n', 13, 'root', (position) => (position === 13 ? { firstChildThrows: true } : {})),
    facts: { listed: names('n', 13), failed: true },
  },
  {
    key: 'a control at the depth that the walk goes to is not asked for its first child once the time is over: the read is not whole',
    nodes: line('n', 13, 'root', (position) => (position === 13 ? { readDelayMs: 1500 } : {})),
    setup: { deadlineMs: 1000 },
    facts: { listed: names('n', 13), truncated: true },
  },
  {
    key: 'what is in view is expanded before what is off screen: the nodes visited are not spent on the hidden ones first',
    nodes: [
      ...Array.from({ length: 40 }, (_, at): WalkNode[] => [
        { id: `o${String(at + 1)}`, parent: 'root', offscreen: true },
        ...row(`o${String(at + 1)}x`, 3, `o${String(at + 1)}`, { offscreen: true }),
      ]).flat(),
      { id: 'P', parent: 'root' },
      { id: 'B', parent: 'P' },
    ],
    setup: { maxVisits: 10 },
    facts: { listed: ['P', 'B'], truncated: true },
  },
  {
    key: 'a node that is off screen is not asked for its first child once the time is over: what is in view was read, and the read is not whole',
    nodes: [
      ...row('h', 5, 'root', { offscreen: true, firstChildDelayMs: 1000 }),
      { id: 'P', parent: 'root' },
      { id: 'B', parent: 'P' },
    ],
    setup: { deadlineMs: 1500 },
    facts: { listed: ['P', 'B'], truncated: true },
  },
  {
    key: 'a name that was cut to the length that is kept says so, and one that was not does not',
    nodes: [
      { id: 'Wide', parent: 'root', name: 'x'.repeat(400) },
      { id: 'Edge', parent: 'root', name: 'y'.repeat(300) },
      { id: 'Short', parent: 'root' },
    ],
    facts: {
      listed: ['x'.repeat(300), 'y'.repeat(300), 'Short'],
      controls: [{ nameCut: true }, { nameCut: false }, { nameCut: false }],
    },
  },
  {
    key: 'once the depth is reached, what is still to be walked is left, and the read is not whole',
    nodes: [...line('A', 14, 'root'), ...line('B', 14, 'root')],
    facts: {
      listed: [...names('A', 12).flatMap((one, at) => [one, `B${String(at + 1)}`]), 'A13'],
      truncated: true,
    },
  },
  {
    key: 'the limit of controls: the ones after it are not listed, and the read is not whole',
    nodes: row('c', 5, 'root'),
    setup: { maxControls: 3 },
    facts: { listed: names('c', 3), truncated: true },
  },
  {
    key: 'as many controls as the limit is not too many',
    nodes: row('c', 3, 'root'),
    setup: { maxControls: 3 },
    facts: { listed: names('c', 3) },
  },
  {
    key: 'the limit of controls is never under one, whatever it is asked for',
    nodes: row('c', 3, 'root'),
    setup: { maxControls: 0 },
    facts: { listed: ['c1'], truncated: true },
  },
  {
    key: 'the limit of controls is never over five hundred, whatever it is asked for',
    nodes: row('c', 520, 'root'),
    setup: { maxControls: 100_000 },
    facts: { listed: names('c', 500), truncated: true },
  },
  {
    key: 'the limit of nodes visited is never under a hundred, whatever it is asked for: the ones after it are not read, and the read is not whole',
    nodes: row('c', 105, 'root'),
    setup: { maxVisits: 10 },
    facts: { listed: names('c', 100), truncated: true },
  },
  {
    key: 'nodes that are out of view are visited all the same, and count against the limit of nodes visited',
    nodes: row('h', 105, 'root', { offscreen: true }),
    setup: { maxVisits: 100 },
    facts: { listed: [], truncated: true },
  },
  {
    key: 'the time that is allowed is over before the first node: nothing is read, and the window is said not to have been read',
    nodes: row('c', 3, 'root'),
    setup: { deadlineMs: -1000 },
    facts: { listed: [], truncated: true, unreadable: true },
  },
  {
    key: 'the time that is allowed runs out in the middle of the walk: what was read stays, and the read is not whole',
    nodes: [
      { id: 'A', parent: 'root', siblingDelayMs: 3000 },
      { id: 'B', parent: 'root' },
      { id: 'C', parent: 'root' },
    ],
    setup: { deadlineMs: 2000 },
    facts: { listed: ['A'], truncated: true },
  },
  {
    key: 'the time that is allowed is over once a node has been read: its next sibling is not asked for, so that the read is cut and no step of it failed',
    nodes: [
      { id: 'A', parent: 'root' },
      { id: 'B', parent: 'root', readDelayMs: 1200, nextSiblingThrows: true },
      { id: 'C', parent: 'root' },
    ],
    setup: { deadlineMs: 1000 },
    facts: { listed: ['A', 'B'], truncated: true, failed: false },
  },
  {
    key: 'the time that is allowed is over once a node that could not be read has taken it: the siblings after it are not asked for, and the read is cut',
    nodes: [
      { id: 'A', parent: 'root', readDelayMs: 1200, currentThrows: true },
      { id: 'B', parent: 'root' },
    ],
    setup: { deadlineMs: 1000 },
    facts: { listed: [], truncated: true, failed: true, unreadable: true },
  },
  {
    key: 'a window whose root has no child at all is one that cannot be read, and not an empty one',
    nodes: [],
    facts: { listed: [], unreadable: true },
  },
  {
    key: 'a window whose root cannot be asked for its first child is one that cannot be read',
    nodes: [{ id: 'A', parent: 'root' }],
    setup: { rootFirstChildThrows: true },
    facts: { listed: [], failed: true, unreadable: true },
  },
  {
    key: 'a window of which every node failed to be read is one that cannot be read',
    nodes: [{ id: 'A', parent: 'root', rect: place(2 ** 40, 0, 50, 20) }],
    facts: { listed: [], failed: true, unreadable: true },
  },
  {
    key: 'a window of which every node gave nothing is one that cannot be read, and not an empty one',
    nodes: [
      { id: 'A', parent: 'root', currentThrows: true },
      { id: 'B', parent: 'root', fails: ['IsOffscreen'] },
    ],
    facts: { listed: [], failed: true, unreadable: true },
  },
  {
    key: 'a window whose only node cannot be asked for its first child is one that cannot be read',
    nodes: [
      { id: 'A', parent: 'root', offscreen: true, firstChildThrows: true },
      { id: 'A1', parent: 'A' },
    ],
    facts: { listed: [], failed: true, unreadable: true },
  },
  {
    key: 'a window with nothing in view is an empty one, and not one that cannot be read',
    nodes: [
      { id: 'A', parent: 'root', offscreen: true },
      { id: 'B', parent: 'root', offscreen: true },
      { id: 'C', parent: 'root', rect: place(0, 0, 0, 20) },
    ],
    facts: { listed: [] },
  },
  unreadableWindow('description', { rootCurrentThrows: true }),
  unreadableWindow('name', { rootFails: ['Name'] }),
  unreadableWindow('place', { rootFails: ['BoundingRectangle'] }),
  unreadableWindow('process', { rootFails: ['ProcessId'] }),
  {
    key: 'a window that belongs to another program now is not read: none of what its frame holds is of the program, but the parts of the frame and what another process shows in it',
    nodes: [
      { id: 'A', parent: 'root', process: 4242 },
      { id: 'B', parent: 'root', process: 777 },
      { id: 'B1', parent: 'B', process: 777 },
    ],
    setup: { windowProcess: 4242 },
    facts: { exit: 'not-found' },
  },
  {
    key: 'a program of the store, shown in a frame that belongs to Windows, is read from the window inside it that is its own: what is under that window, and nothing that the frame holds besides',
    nodes: [
      { id: 'Bar', parent: 'root', process: 4242 },
      { id: 'BarButton', parent: 'Bar', process: 4242 },
      { id: 'Inside', parent: 'root' },
      { id: 'A', parent: 'Inside' },
      { id: 'A1', parent: 'A' },
      { id: 'Chrome', parent: 'root', process: 4242 },
      { id: 'ChromeButton', parent: 'Chrome', process: 4242 },
      { id: 'Shown', parent: 'root', process: 777 },
      { id: 'ShownText', parent: 'Shown', process: 777 },
    ],
    setup: { windowProcess: 4242 },
    facts: { listed: ['A', 'A1'] },
  },
  {
    key: 'a frame that holds more than one window of the program is read from all of them, the second as the first, and nothing that the frame holds besides',
    nodes: [
      { id: 'Bar', parent: 'root', process: 4242 },
      { id: 'BarButton', parent: 'Bar', process: 4242 },
      { id: 'First', parent: 'root' },
      { id: 'F1', parent: 'First' },
      { id: 'Second', parent: 'root' },
      { id: 'S1', parent: 'Second' },
      { id: 'S2', parent: 'S1' },
      { id: 'Chrome', parent: 'root', process: 4242 },
      { id: 'ChromeButton', parent: 'Chrome', process: 4242 },
    ],
    setup: { windowProcess: 4242 },
    facts: { listed: ['F1', 'S1', 'S2'] },
  },
  {
    key: 'a frame that cannot be searched for the windows of the program is not read, and is told to belong to another program now: its own parts are not what the program shows',
    nodes: [
      { id: 'A', parent: 'root' },
      { id: 'A1', parent: 'A' },
      { id: 'Bar', parent: 'root', process: 4242 },
    ],
    setup: { windowProcess: 4242, rootSearchThrows: true },
    facts: { exit: 'not-found' },
  },
  {
    key: 'a frame whose first window of the program cannot be walked still gives the second, and the read says that it is not whole',
    nodes: [
      { id: 'First', parent: 'root', firstChildThrows: true },
      { id: 'Second', parent: 'root' },
      { id: 'S1', parent: 'Second' },
    ],
    setup: { windowProcess: 4242 },
    facts: { listed: ['S1'], failed: true },
  },
  {
    key: 'a control that has no place on the screen is not listed, and what is under it is walked',
    nodes: [
      { id: 'noWidth', parent: 'root', rect: place(0, 0, 0, 20) },
      { id: 'noHeight', parent: 'root', rect: place(0, 0, 100, 0) },
      { id: 'empty', parent: 'root', rect: 'empty' },
      { id: 'wide', parent: 'root', rect: 'infinite' },
      { id: 'far', parent: 'root', rect: 'infinite-origin' },
      { id: 'fine', parent: 'root' },
      { id: 'under1', parent: 'noWidth' },
      { id: 'under2', parent: 'noHeight' },
      { id: 'under3', parent: 'empty' },
      { id: 'under4', parent: 'wide' },
      { id: 'under5', parent: 'far' },
    ],
    facts: { listed: ['fine', 'under1', 'under2', 'under3', 'under4', 'under5'] },
  },
  {
    key: 'a box named like a secret, or with a password, gives only what is generic of it (its kind, its place, whether it is enabled): no name, no id and no words; the other boxes and a document give their names and their words with the names that they were judged by',
    nodes: [
      { id: 'PIN', parent: 'root', kind: 'Edit', ranges: ['1234'] },
      {
        id: 'Notes',
        parent: 'root',
        kind: 'Edit',
        ranges: ['hello', 'world'],
        automationId: 'notesBox',
        help: 'a note',
        labeledBy: 'Your notes',
      },
      {
        id: 'Pass',
        parent: 'root',
        name: 'Search',
        kind: 'Edit',
        password: true,
        ranges: ['hunter2'],
      },
      { id: 'Doc', parent: 'root', kind: 'Document', ranges: ['A page'] },
      { id: 'Entry', parent: 'root', kind: 'Edit', automationId: 'txtPin', ranges: ['9999'] },
      { id: 'Card', parent: 'root', kind: 'Edit', labeledBy: 'Card number', ranges: ['4111'] },
    ],
    facts: {
      listed: ['', 'Notes', '', 'Doc', '', ''],
      controls: [
        GENERIC_BOX,
        { id: '42.2', name: 'Notes', kind: 'ControlType.Edit' },
        GENERIC_BOX,
        { id: '42.4', name: 'Doc', kind: 'ControlType.Document' },
        GENERIC_BOX,
        GENERIC_BOX,
      ],
      texts: [
        {
          control: 'Notes',
          named: ['Notes', 'notesBox', 'a note', 'Your notes'],
          text: 'hello\nworld\n',
        },
        { control: 'Doc', named: ['Doc'], text: 'A page\n' },
      ],
      asked: { PIN: [], Notes: ['text'], Pass: [], Doc: ['text'], Entry: [], Card: [] },
    },
  },
  {
    key: 'a password box whose name is what was typed gives no name: a provider may put the value in the name',
    nodes: [
      {
        id: 'Pass',
        parent: 'root',
        name: 'hunter2',
        kind: 'Edit',
        password: true,
        ranges: ['hunter2'],
      },
    ],
    facts: { listed: [''], controls: [GENERIC_BOX], asked: { Pass: [] } },
  },
  {
    key: 'a box named recovery key, or labelled api key with a non-breaking hyphen, or with the id apiKey, gives only what is generic of it',
    nodes: [
      { id: 'Recovery', parent: 'root', name: 'Recovery key', kind: 'Edit', ranges: ['one two'] },
      {
        id: 'Field',
        parent: 'root',
        kind: 'Edit',
        labeledBy: 'API\u2011key',
        ranges: ['sk-0123'],
      },
      { id: 'Shown', parent: 'root', kind: 'Edit', automationId: 'apiKey', ranges: ['sk-4567'] },
      { id: 'Next', parent: 'root' },
    ],
    facts: {
      listed: ['', '', '', 'Next'],
      controls: [GENERIC_BOX, GENERIC_BOX, GENERIC_BOX, { id: '42.4', name: 'Next' }],
      asked: { Recovery: [], Field: [], Shown: [] },
    },
  },
  {
    key: 'on a PC of Turkish settings, a box named PIN, or with a dotted capital I in it, gives only what is generic of it, and a box that is no secret gives its name and its words',
    turkish: true,
    nodes: [
      { id: 'PIN', parent: 'root', kind: 'Edit', ranges: ['1234'] },
      { id: 'Dotted', parent: 'root', name: 'P\u0130N', kind: 'Edit', ranges: ['5678'] },
      { id: 'Notes', parent: 'root', kind: 'Edit', ranges: ['hello'] },
    ],
    facts: {
      listed: ['', '', 'Notes'],
      controls: [GENERIC_BOX, GENERIC_BOX, { id: '42.3', name: 'Notes' }],
      texts: [{ control: 'Notes', named: ['Notes'], text: 'hello\n' }],
      asked: { PIN: [], Dotted: [], Notes: ['text'] },
    },
  },
  {
    key: 'only an edit box and a document are read for words',
    nodes: [
      { id: 'Label', parent: 'root', kind: 'Text', ranges: ['seen on the screen'] },
      { id: 'Field', parent: 'root', kind: 'Edit', ranges: ['typed'] },
    ],
    facts: {
      listed: ['Label', 'Field'],
      texts: [{ control: 'Field', named: ['Field'], text: 'typed\n' }],
      asked: { Label: [], Field: ['text'] },
    },
  },
  {
    key: 'a box that gives words says where it is, in the pixels of the screen, next to them: the place of the box, and not of the window or of another box',
    nodes: [
      {
        id: 'Notes',
        parent: 'root',
        kind: 'Edit',
        rect: place(30, 40, 500, 300),
        ranges: ['hello'],
      },
      {
        id: 'Doc',
        parent: 'root',
        kind: 'Document',
        rect: place(560, 70, 640, 480),
        ranges: ['A page'],
      },
    ],
    facts: {
      listed: ['Notes', 'Doc'],
      texts: [
        {
          control: 'Notes',
          named: ['Notes'],
          text: 'hello\n',
          x: 30,
          y: 40,
          width: 500,
          height: 300,
        },
        {
          control: 'Doc',
          named: ['Doc'],
          text: 'A page\n',
          x: 560,
          y: 70,
          width: 640,
          height: 480,
        },
      ],
    },
  },
  // PowerShell gives $null, and no error, for a property that cannot be read. The password flag, the name, the id, the help text and
  // the label of a box say whether it holds a secret: one of which a property cannot be read is a box that is not known to hold
  // none. It gives only what is generic of it, as a box that holds one does, and the read says that a step failed.
  {
    key: 'a box that cannot be asked whether it holds a password gives only what is generic of it, and the read says that a step failed',
    nodes: [
      {
        id: 'Pass',
        parent: 'root',
        name: 'Search',
        kind: 'Edit',
        fails: ['IsPassword'],
        ranges: ['hunter2'],
      },
      { id: 'Next', parent: 'root' },
    ],
    facts: {
      listed: ['', 'Next'],
      controls: [GENERIC_BOX, {}],
      failed: true,
      asked: { Pass: [] },
    },
  },
  {
    key: 'a box whose label cannot be read gives only what is generic of it, and the read says that a step failed',
    nodes: [
      {
        id: 'Card',
        parent: 'root',
        kind: 'Edit',
        labeledBy: 'Shown',
        labelFails: true,
        ranges: ['4111'],
      },
      { id: 'Next', parent: 'root' },
    ],
    facts: {
      listed: ['', 'Next'],
      controls: [GENERIC_BOX, {}],
      failed: true,
      asked: { Card: [] },
    },
  },
  ...(['AutomationId', 'HelpText'] as const).map((property): WalkCase => ({
    key: `a box whose ${property} cannot be read gives only what is generic of it, nothing under it is read, and the read says that a step failed and that part of it was left out`,
    nodes: [
      {
        id: 'Search',
        parent: 'root',
        kind: 'Edit',
        fails: [property],
        automationId: 'search',
        help: 'Search the notes',
        ranges: ['private words'],
      },
      { id: 'Inner', parent: 'Search' },
      { id: 'Next', parent: 'root' },
    ],
    facts: {
      listed: ['', 'Next'],
      controls: [GENERIC_BOX, {}],
      failed: true,
      withheld: true,
      asked: { Search: [] },
    },
  })),
  // Nothing is read under a box that holds a secret, or that cannot be told from one that does: what is in it (a text that is its
  // value, an edit box that holds the value, a document) says nothing of the box that it is in, and a name is no sign of a secret
  // that a text has by its words. The box is listed as before, with what is generic of it, and the read says that something was
  // left out (a step that failed), and that it was left out on purpose.
  ...bothCultures({
    key: 'nothing is read under a box that holds a secret, however it says so (a password, its name, its id, its help text, the name of its label, a capital I): not a text that is its value, nor an edit box or a document in it; the boxes beside it and elsewhere are read',
    nodes: [
      {
        id: 'Pass',
        parent: 'root',
        kind: 'Edit',
        name: 'SECRET-NAME',
        password: true,
        ranges: ['SECRET-VALUE'],
      },
      {
        id: 'Recovery',
        parent: 'root',
        kind: 'Edit',
        name: 'Recovery key',
        ranges: ['SECRET-VALUE'],
      },
      {
        id: 'ApiDoc',
        parent: 'root',
        kind: 'Document',
        name: 'Page',
        labeledBy: 'API\u2011key',
        ranges: ['SECRET-VALUE'],
      },
      {
        id: 'Token',
        parent: 'root',
        kind: 'Edit',
        name: 'Field',
        automationId: 'apiToken',
        ranges: ['SECRET-VALUE'],
      },
      {
        id: 'Help',
        parent: 'root',
        kind: 'Document',
        name: 'Page',
        help: 'Your one-time code',
        ranges: ['SECRET-VALUE'],
      },
      { id: 'Key', parent: 'root', kind: 'Edit', name: 'API KEY', ranges: ['SECRET-VALUE'] },
      { id: 'Dotted', parent: 'root', kind: 'Edit', name: 'P\u0130N', ranges: ['SECRET-VALUE'] },
      // A mark beyond the first plane (two units of UTF-16) in the name, and in the help text, of a box that holds a secret.
      {
        id: 'Stem',
        parent: 'root',
        kind: 'Edit',
        name: 'pa\ud834\udd65ssword',
        ranges: ['SECRET-VALUE'],
      },
      {
        id: 'Brahmi',
        parent: 'root',
        kind: 'Document',
        name: 'Page',
        help: 'sec\ud804\udc00ret',
        ranges: ['SECRET-VALUE'],
      },
      { id: 'Notes', parent: 'root', kind: 'Edit', ranges: ['benign words'] },
      { id: 'Elsewhere', parent: 'root' },
      ...underABox('Pass', '1'),
      ...underABox('Recovery', '2'),
      ...underABox('ApiDoc', '3'),
      ...underABox('Token', '4'),
      ...underABox('Help', '5'),
      ...underABox('Key', '6'),
      ...underABox('Dotted', '7'),
      ...underABox('Stem', '8'),
      ...underABox('Brahmi', '9'),
      { id: 'NotesInner', parent: 'Notes', name: 'Notes inner', kind: 'Text' },
      { id: 'ElsewhereInner', parent: 'Elsewhere', name: 'Elsewhere inner', kind: 'Text' },
    ],
    facts: {
      listed: [
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        'Notes',
        'Elsewhere',
        'Notes inner',
        'Elsewhere inner',
      ],
      controls: [
        GENERIC_BOX,
        GENERIC_BOX,
        GENERIC_DOCUMENT,
        GENERIC_BOX,
        GENERIC_DOCUMENT,
        GENERIC_BOX,
        GENERIC_BOX,
        GENERIC_BOX,
        GENERIC_DOCUMENT,
        {},
        {},
        {},
        {},
      ],
      texts: [{ control: 'Notes', named: ['Notes'], text: 'benign words\n' }],
      failed: true,
      withheld: true,
    },
    reads: {
      without: [SECRET_MARK],
      with: ['Notes', 'Notes inner', 'Elsewhere', 'Elsewhere inner', 'benign words'],
    },
  }),
  ...(['IsPassword', 'AutomationId', 'HelpText', 'LabeledBy'] as const).flatMap((property) =>
    bothCultures({
      key: `a box and a document whose ${property} cannot be read give only what is generic of them, nothing under them is read, and the read says that a step failed and that part of it was left out`,
      nodes: [
        { id: 'Field', parent: 'root', kind: 'Edit', fails: [property], ranges: ['SECRET-VALUE'] },
        {
          id: 'Page',
          parent: 'root',
          kind: 'Document',
          fails: [property],
          ranges: ['SECRET-VALUE'],
        },
        { id: 'Next', parent: 'root' },
        ...underABox('Field', '1'),
        ...underABox('Page', '2'),
        { id: 'NextInner', parent: 'Next', name: 'Next inner', kind: 'Text' },
      ],
      facts: {
        listed: ['', '', 'Next', 'Next inner'],
        controls: [GENERIC_BOX, GENERIC_DOCUMENT, {}, {}],
        failed: true,
        withheld: true,
      },
      reads: { without: [SECRET_MARK], with: ['Next', 'Next inner'] },
    }),
  ),
  ...bothCultures({
    key: 'a box that holds a secret is found however deep it lies, and what is under it is left out and no more: what lies beside it is read',
    nodes: [
      { id: 'Form', parent: 'root' },
      { id: 'Footer', parent: 'root' },
      { id: 'Fields', parent: 'Form' },
      { id: 'Hello', parent: 'Fields', kind: 'Text' },
      { id: 'Pw', parent: 'Fields', kind: 'Edit', name: 'Password', password: true },
      { id: 'Last', parent: 'Fields', kind: 'Text' },
      ...underABox('Pw', '1'),
    ],
    facts: {
      listed: ['Form', 'Footer', 'Fields', 'Hello', '', 'Last'],
      controls: [{}, {}, {}, {}, GENERIC_BOX, {}],
      failed: true,
      withheld: true,
    },
    reads: { without: [SECRET_MARK], with: ['Form', 'Fields', 'Hello', 'Last'] },
  }),
  ...bothCultures({
    key: 'a box that holds a secret and is off screen is told as well, and what is under it, in view as it may be, is left out: an off-screen box that holds none is walked',
    nodes: [
      {
        id: 'HiddenDoc',
        parent: 'root',
        kind: 'Document',
        name: 'Page',
        offscreen: true,
        labeledBy: 'API key',
        ranges: ['SECRET-VALUE'],
      },
      { id: 'HiddenPw', parent: 'root', kind: 'Edit', offscreen: true, password: true },
      { id: 'Scroll', parent: 'root', offscreen: true },
      { id: 'Shown', parent: 'root' },
      ...underABox('HiddenDoc', '1'),
      ...underABox('HiddenPw', '2'),
      { id: 'Seen', parent: 'Scroll', kind: 'Text' },
    ],
    facts: { listed: ['Shown', 'Seen'], failed: true, withheld: true },
    reads: { without: [SECRET_MARK], with: ['Shown', 'Seen'] },
  }),
  ...bothCultures({
    key: 'a box that holds a secret and has no place that can be used is told as well, and what is under it is left out',
    nodes: [
      { id: 'Page', parent: 'root', kind: 'Document', name: 'Secret notes', rect: 'empty' },
      { id: 'Next', parent: 'root' },
      ...underABox('Page', '1'),
    ],
    facts: { listed: ['Next'], failed: true, withheld: true },
    reads: { without: [SECRET_MARK], with: ['Next'] },
  }),
  // What it costs: a page in a browser is one document, which is called by the title of the page and has no label besides. A page
  // that is called like a secret (a password, a token, a recovery key) is read as no content at all, and the browser around it is
  // read. A rule that left the title out would read a page called "Recovery key" that shows the key in a text of its own, which
  // is what this is for.
  ...bothCultures({
    key: 'a page whose title says that it is about a password is read as no content: its document is told to hold a secret and nothing is read under it, but the browser around it is read',
    nodes: [
      { id: 'Toolbar', parent: 'root' },
      {
        id: 'Page',
        parent: 'root',
        kind: 'Document',
        name: 'Password reset - Example',
        ranges: ['Choose a new one'],
      },
      { id: 'Footer', parent: 'root' },
      { id: 'Back', parent: 'Toolbar', kind: 'Button' },
      { id: 'Welcome', parent: 'Page', kind: 'Text', name: 'Welcome back' },
      { id: 'SignIn', parent: 'Page', kind: 'Hyperlink', name: 'Sign in' },
      { id: 'Mail', parent: 'Page', kind: 'Edit', name: 'Email', ranges: ['me@example.com'] },
    ],
    facts: {
      listed: ['Toolbar', '', 'Footer', 'Back'],
      controls: [{}, GENERIC_DOCUMENT, {}, {}],
      failed: true,
      withheld: true,
    },
    reads: {
      without: ['Welcome back', 'Sign in', 'me@example.com', 'Choose a new one'],
      with: ['Toolbar', 'Footer', 'Back'],
    },
  }),
  {
    key: 'what is left out under a box that holds a secret is not counted against the limit of controls, and is no limit that was reached',
    nodes: [
      { id: 'Pass', parent: 'root', kind: 'Edit', password: true },
      { id: 'B1', parent: 'root' },
      { id: 'B2', parent: 'root' },
      ...row('P', 5, 'Pass', { kind: 'Text' }),
    ],
    setup: { maxControls: 3 },
    facts: { listed: ['', 'B1', 'B2'], failed: true, withheld: true },
  },
  {
    key: 'what is left out under a box that holds a secret is not counted against the limit of nodes visited either',
    nodes: [
      { id: 'Pass', parent: 'root', kind: 'Edit', password: true },
      ...row('B', 3, 'root'),
      ...row('P', 150, 'Pass', { kind: 'Text' }),
    ],
    setup: { maxVisits: 100 },
    facts: { listed: ['', 'B1', 'B2', 'B3'], failed: true, withheld: true },
  },
  {
    key: 'a chain under a box that holds a secret is left out, and the read is not said to have been cut short by the depth that is gone to',
    nodes: line('n', 14, 'root', (position) =>
      position === 3 ? { kind: 'Edit', password: true } : {},
    ),
    facts: { listed: ['n1', 'n2', ''], failed: true, withheld: true },
  },
  {
    key: 'a box that holds a secret at the depth that is gone to is left out with what is under it, and the read is not said to have been cut short by that depth',
    nodes: line('n', 14, 'root', (position) =>
      position === 13 ? { kind: 'Edit', password: true } : {},
    ),
    facts: { listed: [...names('n', 12), ''], failed: true, withheld: true },
  },
  {
    key: 'a pane that is a classic edit box without its provider gives no name, no id and nothing under it: its name may be what a password box holds',
    nodes: [
      { id: 'Pass', parent: 'root', name: `${SECRET_MARK}TYPED`, className: 'Edit' },
      { id: 'Rich', parent: 'root', name: `${SECRET_MARK}NOTE`, className: 'RICHEDIT50W' },
      {
        id: 'Forms',
        parent: 'root',
        name: `${SECRET_MARK}BOX`,
        className: 'WindowsForms10.EDIT.app.0.1',
      },
      { id: 'Under', parent: 'Pass', name: `${SECRET_MARK}UNDER`, kind: 'Text' },
      { id: 'Panel', parent: 'root', className: 'WindowsForms10.Window.8.app.0.1' },
    ],
    facts: { listed: ['', '', '', 'Panel'], failed: true, withheld: true },
    reads: { without: [SECRET_MARK], with: ['Panel'] },
  },
  {
    key: 'a classic edit box that is a pane and has nothing under it is no step that failed, as a password box that Windows knows to be one is none: a read that says that it failed sends the model to the screen (c-wire 123812 F1)',
    nodes: [
      { id: 'Pass', parent: 'root', name: `${SECRET_MARK}TYPED`, className: 'Edit' },
      { id: 'Next', parent: 'root' },
    ],
    facts: { listed: ['', 'Next'], failed: false, withheld: false },
    reads: { without: [SECRET_MARK], with: ['Next'] },
  },
  {
    key: 'a pane whose class cannot be read cannot be told from an edit box, and is left alone',
    nodes: [
      { id: 'Odd', parent: 'root', name: `${SECRET_MARK}ODD`, fails: ['ClassName'] },
      { id: 'Next', parent: 'root' },
    ],
    facts: { listed: ['', 'Next'], failed: true },
    reads: { without: [SECRET_MARK], with: ['Next'] },
  },
  {
    key: 'a box that holds a secret and has nothing under it is no step that failed and nothing that was left out',
    nodes: [
      { id: 'Pass', parent: 'root', kind: 'Edit', password: true, ranges: ['SECRET-VALUE'] },
      {
        id: 'Doc',
        parent: 'root',
        kind: 'Document',
        name: 'Recovery key',
        ranges: ['SECRET-VALUE'],
      },
      { id: 'Next', parent: 'root' },
    ],
    facts: { listed: ['', '', 'Next'], controls: [GENERIC_BOX, GENERIC_DOCUMENT, {}] },
    reads: { without: [SECRET_MARK], with: ['Next'] },
  },
  {
    key: 'a box that does not hold a secret is walked, and so is what is beside one that does, as many times as there are such boxes',
    nodes: [
      { id: 'Pass', parent: 'root', kind: 'Edit', password: true },
      { id: 'Notes', parent: 'root', kind: 'Edit', ranges: ['benign words'] },
      { id: 'Group', parent: 'root' },
      { id: 'Search', parent: 'root', kind: 'Edit', ranges: ['more words'] },
      ...underABox('Pass', '1'),
      { id: 'NotesInner', parent: 'Notes', name: 'Notes inner', kind: 'Text' },
      { id: 'GroupInner', parent: 'Group', name: 'Group inner', kind: 'Text' },
      { id: 'SearchInner', parent: 'Search', name: 'Search inner', kind: 'Text' },
    ],
    facts: {
      listed: ['', 'Notes', 'Group', 'Search', 'Notes inner', 'Group inner', 'Search inner'],
      texts: [
        { control: 'Notes', named: ['Notes'], text: 'benign words\n' },
        { control: 'Search', named: ['Search'], text: 'more words\n' },
      ],
      failed: true,
      withheld: true,
    },
  },
  {
    key: 'a box that holds a secret is not asked for its first child once the time is over: the read is cut short, and nothing is said of what was left out under it',
    nodes: [
      { id: 'Pass', parent: 'root', kind: 'Edit', password: true, readDelayMs: 1500 },
      { id: 'Inner', parent: 'Pass', kind: 'Text' },
    ],
    setup: { deadlineMs: 1000 },
    facts: { listed: [''], truncated: true },
  },
  {
    key: 'a box that holds a secret is no reason to leave out a box that does not, nor what is under it, though a box that does comes after it',
    nodes: [
      { id: 'Pass', parent: 'root', kind: 'Edit', password: true },
      { id: 'Group', parent: 'root' },
      { id: 'Edit', parent: 'root', kind: 'Edit', ranges: ['fine words'] },
      { id: 'GroupInner', parent: 'Group', name: 'Group inner', kind: 'Text' },
      { id: 'EditInner', parent: 'Edit', name: 'Edit inner', kind: 'Text' },
      ...underABox('Pass', '1'),
    ],
    facts: {
      listed: ['', 'Group', 'Edit', 'Group inner', 'Edit inner'],
      texts: [{ control: 'Edit', named: ['Edit'], text: 'fine words\n' }],
      failed: true,
      withheld: true,
    },
  },
  {
    key: 'a box whose id and help text are empty, as they are for a box that has none, is read',
    nodes: [
      {
        id: 'Search',
        parent: 'root',
        kind: 'Edit',
        automationId: '',
        help: '',
        ranges: ['seen words'],
      },
    ],
    facts: {
      listed: ['Search'],
      texts: [{ control: 'Search', named: ['Search'], text: 'seen words\n' }],
      asked: { Search: ['text'] },
    },
  },
  {
    key: 'words that fill more than the limit of characters are cut, and the read says that words were left out',
    nodes: [{ id: 'Long', parent: 'root', kind: 'Edit', ranges: ['x'.repeat(150)] }],
    setup: { maxTextChars: 100 },
    facts: {
      listed: ['Long'],
      texts: [{ control: 'Long', named: ['Long'], text: 'x'.repeat(100) }],
      textCut: true,
    },
  },
  {
    key: 'the limit of characters is never under a hundred, whatever it is asked for',
    nodes: [{ id: 'Long', parent: 'root', kind: 'Edit', ranges: ['x'.repeat(150)] }],
    setup: { maxTextChars: 10 },
    facts: {
      listed: ['Long'],
      texts: [{ control: 'Long', named: ['Long'], text: 'x'.repeat(100) }],
      textCut: true,
    },
  },
  {
    key: 'the limit of characters is never over twenty thousand, whatever it is asked for',
    nodes: [{ id: 'Long', parent: 'root', kind: 'Edit', ranges: ['x'.repeat(25_000)] }],
    setup: { maxTextChars: 99_999 },
    facts: {
      listed: ['Long'],
      texts: [{ control: 'Long', named: ['Long'], text: 'x'.repeat(20_000) }],
      textCut: true,
    },
  },
  {
    key: 'words that stop short of the limit of characters are not said to be cut',
    nodes: [{ id: 'Near', parent: 'root', kind: 'Edit', ranges: ['x'.repeat(98)] }],
    setup: { maxTextChars: 100 },
    facts: {
      listed: ['Near'],
      texts: [{ control: 'Near', named: ['Near'], text: `${'x'.repeat(98)}\n` }],
    },
  },
  {
    key: 'words that reach the limit of characters with their line end are said to be cut, for the box may hold more',
    nodes: [{ id: 'Edge', parent: 'root', kind: 'Edit', ranges: ['x'.repeat(99)] }],
    setup: { maxTextChars: 100 },
    facts: {
      listed: ['Edge'],
      texts: [{ control: 'Edge', named: ['Edge'], text: `${'x'.repeat(99)}\n` }],
      textCut: true,
    },
  },
  {
    key: 'a box that only has a value gives no words, and the read says that words were left out',
    nodes: [{ id: 'Value', parent: 'root', kind: 'Edit', value: 'some words' }],
    facts: { listed: ['Value'], textCut: true, asked: { Value: ['text', 'value'] } },
  },
  {
    key: 'a box that only has a value that is the empty text has no words that were left out',
    nodes: [{ id: 'Empty', parent: 'root', kind: 'Edit', value: '' }],
    facts: { listed: ['Empty'], asked: { Empty: ['text', 'value'] } },
  },
  ...(['Current', 'Value'] as const).map((fails): WalkCase => ({
    key: `a box that only has a value that cannot be read (its ${fails}) is not known to have none: the read says that words were left out`,
    nodes: [{ id: 'Field', parent: 'root', kind: 'Edit', value: '', valueFails: fails }],
    facts: { listed: ['Field'], textCut: true, asked: { Field: ['text', 'value'] } },
  })),
  {
    key: 'a box that has no words gives none, and the read does not say that any were left out',
    nodes: [{ id: 'Empty', parent: 'root', kind: 'Edit', ranges: [] }],
    facts: { listed: ['Empty'], asked: { Empty: ['text'] } },
  },
  {
    key: 'the limit of boxes that are read: the later ones are not read, and the read says that words were left out',
    nodes: [
      { id: 'First', parent: 'root', kind: 'Edit', ranges: ['one'] },
      { id: 'Second', parent: 'root', kind: 'Edit', ranges: ['two'] },
    ],
    setup: { maxTexts: 1 },
    facts: {
      listed: ['First', 'Second'],
      texts: [{ control: 'First', named: ['First'], text: 'one\n' }],
      textCut: true,
      asked: { First: ['text'], Second: [] },
    },
  },
  {
    key: 'as many boxes with words as the limit is not too many',
    nodes: [
      { id: 'First', parent: 'root', kind: 'Edit', ranges: ['one'] },
      { id: 'Second', parent: 'root', kind: 'Edit', ranges: ['two'] },
    ],
    setup: { maxTexts: 2 },
    facts: {
      listed: ['First', 'Second'],
      texts: [
        { control: 'First', named: ['First'], text: 'one\n' },
        { control: 'Second', named: ['Second'], text: 'two\n' },
      ],
    },
  },
  {
    key: 'the limit of boxes that are read is never over five, whatever it is asked for',
    nodes: row('e', 6, 'root', { kind: 'Edit', ranges: ['w'] }),
    setup: { maxTexts: 50 },
    facts: {
      listed: names('e', 6),
      texts: names('e', 5).map((control) => ({ control, named: [control], text: 'w\n' })),
      textCut: true,
    },
  },
  {
    key: 'a long name is cut to the length that is kept, in the list and in the names that go with the words',
    nodes: [{ id: 'Wide', parent: 'root', name: 'x'.repeat(400), kind: 'Edit', ranges: ['typed'] }],
    facts: {
      listed: ['x'.repeat(300)],
      texts: [{ control: 'x'.repeat(300), named: ['x'.repeat(300)], text: 'typed\n' }],
    },
  },
  {
    key: 'a name with quotes, slashes, line ends and a bell is written as the text that it is, and cannot add to the reply',
    nodes: [{ id: 'Odd', parent: 'root', name: HOSTILE_NAME }],
    facts: { listed: [HOSTILE_NAME], controls: [{ name: HOSTILE_NAME, enabled: true, state: '' }] },
  },
  {
    key: 'the title of the window is asked for again when the walk is over',
    nodes: [{ id: 'A', parent: 'root' }],
    setup: { title: 'Before', rootName: 'After' },
    facts: { listed: ['A'], title: 'Before', titleEnd: 'After' },
  },
  // PowerShell gives $null, and no error, for a name that cannot be read: a window of which the name cannot be read again when the
  // walk is over is not a window that is gone, and has no title that confirms the read. The reply says that the title is nothing,
  // and the reader does not use a read that cannot be confirmed.
  {
    key: 'a window that cannot be asked for its description again when the walk is over has no title to confirm the read by, and is not told to be gone',
    nodes: [{ id: 'A', parent: 'root' }],
    setup: { title: 'Before', rootCurrentThrowsAtEnd: true },
    facts: { listed: ['A'], title: 'Before', titleEnd: null },
  },
  {
    key: 'a window that cannot be asked for its name again when the walk is over has no title to confirm the read by, and is not told to be gone',
    nodes: [{ id: 'A', parent: 'root' }],
    setup: { title: 'Before', rootEndFails: ['Name'] },
    facts: { listed: ['A'], title: 'Before', titleEnd: null },
  },
  // A program may give nothing, and no error, for a text that it has none of (an unnamed pane, an untitled window): that is the
  // empty text, and it is no step that failed. A property that cannot be read is told apart from it by being read through its getter.
  {
    key: 'a node whose name is given as nothing is listed with an empty name, and what is under it is walked: that is no step that failed',
    nodes: [
      { id: 'Pane', parent: 'root', kind: 'Pane', nameNull: true },
      { id: 'Inner', parent: 'Pane', kind: 'Button' },
    ],
    facts: { listed: ['', 'Inner'], controls: [{ name: '' }, { name: 'Inner' }] },
  },
  {
    key: 'an edit box whose id and help text are given as nothing is told by its name, and its words are read',
    nodes: [
      {
        id: 'Notes',
        parent: 'root',
        kind: 'Edit',
        idNull: true,
        helpNull: true,
        ranges: ['seen words'],
      },
    ],
    facts: {
      listed: ['Notes'],
      texts: [{ control: 'Notes', named: ['Notes'], text: 'seen words\n' }],
    },
  },
  {
    key: 'an edit box whose name is given as nothing is told by its id, and its words are read when that is no secret',
    nodes: [
      {
        id: 'Field',
        parent: 'root',
        kind: 'Edit',
        nameNull: true,
        automationId: 'notes',
        ranges: ['seen words'],
      },
    ],
    facts: {
      listed: [''],
      texts: [{ control: '', named: ['notes'], text: 'seen words\n' }],
    },
  },
  {
    key: 'an edit box whose name is given as nothing and whose id says that it holds a secret gives only what is generic of it',
    nodes: [
      {
        id: 'Field',
        parent: 'root',
        kind: 'Edit',
        nameNull: true,
        automationId: 'recoveryCode',
        ranges: ['hunter2'],
      },
    ],
    facts: { listed: [''], controls: [GENERIC_BOX], asked: { Field: [] } },
  },
  {
    key: 'a box that cannot be asked for the label that it is bound to gives only what is generic of it, and the read says that a step failed',
    nodes: [
      { id: 'Card', parent: 'root', kind: 'Edit', fails: ['LabeledBy'], ranges: ['4111'] },
      { id: 'Next', parent: 'root' },
    ],
    facts: {
      listed: ['', 'Next'],
      controls: [GENERIC_BOX, {}],
      failed: true,
      asked: { Card: [] },
    },
  },
  {
    key: 'a window whose name is given as nothing is an untitled one: it is read, and its title is the empty text at the start and at the end',
    nodes: [{ id: 'A', parent: 'root' }],
    setup: { titleNull: true, rootEndNameNull: true },
    facts: { listed: ['A'], title: '', titleEnd: '' },
  },
  {
    key: 'a window that is named at the start and is given no name when the walk is over has an empty title at the end, which is not the one that it had',
    nodes: [{ id: 'A', parent: 'root' }],
    setup: { title: 'Before', rootEndNameNull: true },
    facts: { listed: ['A'], title: 'Before', titleEnd: '' },
  },
  {
    key: 'a provider that gives the same sibling again and again is stopped by the limit of controls',
    nodes: [{ id: 'A', parent: 'root', siblingsLoop: true }],
    setup: { maxControls: 3 },
    facts: { listed: ['A', 'A', 'A'], truncated: true },
  },
  // What a program shows that belongs to another process than the window's (a frame, a web view, a window that was put inside
  // another) is told by that process, and so is everything under it, whatever the process of each node under it: the caller judges
  // the program of each process as it judges a window, and leaves out what lies under one that may not be looked at.
  {
    key: 'a node that belongs to another process is told by that process, and so is everything under it, of whatever process: what lies beside it is told by none',
    nodes: [
      { id: 'Own', parent: 'root', kind: 'Button' },
      { id: 'Frame', parent: 'root', name: 'FRAME-OF-9001', process: 9001 },
      { id: 'Beside', parent: 'root', kind: 'Button' },
      { id: 'Inner', parent: 'Frame', kind: 'Button', name: 'INNER-OF-9001', process: 9001 },
      { id: 'Mine', parent: 'Frame', kind: 'Button', name: 'MINE-UNDER-9001' },
      { id: 'Deep', parent: 'Frame', name: 'DEEP-OF-9002', process: 9002 },
      { id: 'Deeper', parent: 'Deep', kind: 'Button', name: 'DEEPER-OF-9001', process: 9001 },
    ],
    facts: {
      listed: [
        'Own',
        'FRAME-OF-9001',
        'Beside',
        'INNER-OF-9001',
        'MINE-UNDER-9001',
        'DEEP-OF-9002',
        'DEEPER-OF-9001',
      ],
      controls: [
        { pids: [] },
        { pids: [9001] },
        { pids: [] },
        { pids: [9001] },
        { pids: [9001] },
        { pids: [9001, 9002] },
        { pids: [9001, 9002] },
      ],
    },
    reads: {
      without: [
        'FRAME-OF-9001',
        'INNER-OF-9001',
        'MINE-UNDER-9001',
        'DEEP-OF-9002',
        'DEEPER-OF-9001',
      ],
      with: ['Own', 'Beside'],
    },
  },
  {
    key: "the words of a box that belongs to another process are told by that process, as the box is, and those of a box of the window's own are told by none",
    nodes: [
      { id: 'Notes', parent: 'root', kind: 'Edit', ranges: ['own words'] },
      {
        id: 'Page',
        parent: 'root',
        kind: 'Document',
        name: 'A page of 9001',
        ranges: ['words of 9001'],
        process: 9001,
      },
    ],
    facts: {
      listed: ['Notes', 'A page of 9001'],
      controls: [{ pids: [] }, { pids: [9001] }],
      texts: [
        { control: 'Notes', named: ['Notes'], text: 'own words\n', pids: [] },
        {
          control: 'A page of 9001',
          named: ['A page of 9001'],
          text: 'words of 9001\n',
          pids: [9001],
        },
      ],
    },
    reads: { without: ['A page of 9001', 'words of 9001'], with: ['Notes', 'own words'] },
  },
  {
    key: 'a node that is off screen and belongs to another process tells what is under it by that process',
    nodes: [
      { id: 'Hidden', parent: 'root', offscreen: true, process: 9001 },
      { id: 'Shown', parent: 'Hidden', kind: 'Button', name: 'SHOWN-OF-9001' },
    ],
    facts: { listed: ['SHOWN-OF-9001'], controls: [{ pids: [9001] }] },
    reads: { without: ['SHOWN-OF-9001'], with: [] },
  },
  {
    key: 'a box that holds a secret and belongs to another process gives only what is generic of it, and is told by that process: nothing under it is read',
    nodes: [
      { id: 'Pin', parent: 'root', kind: 'Edit', name: 'PIN', password: true, process: 9001 },
      { id: 'PinText', parent: 'Pin', kind: 'Text', name: `${SECRET_MARK}OF-9001`, process: 9001 },
      { id: 'Next', parent: 'root' },
    ],
    facts: {
      listed: ['', 'Next'],
      controls: [{ ...GENERIC_BOX, pids: [9001] }, { pids: [] }],
      failed: true,
      withheld: true,
    },
    reads: { without: [SECRET_MARK, 'PIN'], with: ['Next'] },
  },
];

/** What the program says of one walk. */
export interface UiTreeWalkOutcome {
  /** The data of the reply, as the text that the script would have printed; null when it gave up instead. */
  reply: string | null;
  /** The code that the script gave up with, when it did. */
  exit: string | null;
  /** What each node that was given words was asked for, by id. */
  asked: Record<string, string[]>;
  /** What went wrong in the program itself, when something did: not the answer of the script. */
  failure: string | null;
}

/** What the driver reports, by the `key` of each case. */
export interface UiTreeOutcome {
  secret: Record<string, boolean>;
  /** The same cases of `secret`, with the Turkish culture on, in which a capital I is not the capital of i. */
  secretTurkish: Record<string, boolean>;
  words: Record<string, { words: string | null; left: boolean; asked: string[] }>;
  walk: Record<string, UiTreeWalkOutcome>;
}

interface WalkReply {
  window: { title: string; titleEnd: string | null };
  controls: WalkControl[];
  texts: WalkText[];
  truncated: boolean;
  failed: boolean;
  withheld?: boolean;
  textCut: boolean;
  unreadable: boolean;
}

/** A case as the program reads it: every node says all that is told of it, and the ids of the program are in. */
function walkSpecOf(one: WalkCase): object {
  const title = one.setup?.title ?? 'A window';
  return {
    key: one.key,
    ...one.setup,
    turkish: one.turkish === true,
    title,
    rootName: one.setup?.rootName ?? title,
    nodes: one.nodes.map((node, at) => ({
      ...node,
      name: node.name ?? node.id,
      kind: node.kind ?? 'Pane',
      rect: node.rect ?? DEFAULT_PLACE,
      runtimeId: node.runtimeId === undefined ? [42, at + 1] : node.runtimeId,
    })),
  };
}

/** What a walk has to come to, as far as its case says: what the case leaves out is nothing. */
export function walkExpected(facts: WalkFacts): Record<string, unknown> {
  if (facts.exit !== undefined) return { exit: facts.exit };
  return {
    listed: facts.listed ?? [],
    ...(facts.controls === undefined ? {} : { controls: facts.controls }),
    texts: facts.texts ?? [],
    ...(facts.asked === undefined ? {} : { asked: facts.asked }),
    truncated: facts.truncated ?? false,
    failed: facts.failed ?? false,
    withheld: facts.withheld ?? false,
    textCut: facts.textCut ?? false,
    unreadable: facts.unreadable ?? false,
    ...(facts.title === undefined ? {} : { title: facts.title }),
    ...(facts.titleEnd === undefined ? {} : { titleEnd: facts.titleEnd }),
  };
}

const only = (from: object, keys: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(
    keys.map((key): [string, unknown] => [key, (from as Record<string, unknown>)[key]]),
  );

/** What a case says of an entry of the reply: the fields that it names, and for the processes that it names none when the entry has none. */
const entryFacts = (entry: object, wanted: object | undefined): Record<string, unknown> => {
  const keys = Object.keys(wanted ?? {});
  const picked = only(entry, keys);
  return keys.includes('pids')
    ? { ...picked, pids: (entry as { pids?: readonly number[] }).pids ?? [] }
    : picked;
};

/** What the program found a walk to come to, cut to what its case speaks of, to be held to `walkExpected`. */
export function walkObserved(
  facts: WalkFacts,
  walk: UiTreeWalkOutcome | undefined,
): Record<string, unknown> {
  if (walk === undefined) throw new Error('The program said nothing of this case.');
  if (walk.failure !== null) throw new Error(`The program failed on this case: ${walk.failure}`);
  if (facts.exit !== undefined) return { exit: walk.exit };
  if (walk.exit !== null) throw new Error(`The script gave up with ${walk.exit}.`);
  if (walk.reply === null) throw new Error('The script made no reply.');
  const reply = JSON.parse(walk.reply) as WalkReply;
  const wanted = facts.controls;
  return {
    listed: reply.controls.map((control) => control.name),
    ...(wanted === undefined
      ? {}
      : { controls: reply.controls.map((control, at) => entryFacts(control, wanted[at])) }),
    texts: reply.texts.map((one, at) => entryFacts(one, facts.texts?.[at])),
    ...(facts.asked === undefined ? {} : { asked: only(walk.asked, Object.keys(facts.asked)) }),
    truncated: reply.truncated,
    failed: reply.failed,
    // A script that does not say it has left nothing out on purpose.
    withheld: reply.withheld ?? false,
    textCut: reply.textCut,
    unreadable: reply.unreadable,
    ...(facts.title === undefined ? {} : { title: reply.window.title }),
    ...(facts.titleEnd === undefined ? {} : { titleEnd: reply.window.titleEnd }),
  };
}

const STUBS = String.raw`
namespace System.Windows.Automation
{
    public class AutomationPattern { }
    public static class TextPattern { public static readonly AutomationPattern Pattern = new AutomationPattern(); }
    public static class ValuePattern { public static readonly AutomationPattern Pattern = new AutomationPattern(); }
    public static class TogglePattern { public static readonly AutomationPattern Pattern = new AutomationPattern(); }
    public static class SelectionItemPattern { public static readonly AutomationPattern Pattern = new AutomationPattern(); }
    public static class ExpandCollapsePattern { public static readonly AutomationPattern Pattern = new AutomationPattern(); }
    public class AutomationProperty { }
    public static class AutomationElement { public static readonly AutomationProperty ProcessIdProperty = new AutomationProperty(); }
    public enum TreeScope { Children }
    public class PropertyCondition
    {
        public AutomationProperty Property;
        public object Value;
        public PropertyCondition(AutomationProperty property, object value) { Property = property; Value = value; }
    }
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
    public class ValueCurrent
    {
        public string ValueText;
        public bool Fails;
        // A getter, as the value of a real pattern is: PowerShell gives nothing, and no error, for one that fails.
        public string Value { get { if (Fails) { throw new System.InvalidOperationException("the value cannot be read"); } return ValueText; } }
    }
    public class ValueProvider
    {
        public ValueCurrent CurrentInformation = new ValueCurrent();
        public bool CurrentFails;
        public ValueCurrent Current { get { if (CurrentFails) { throw new System.InvalidOperationException("the information of the pattern cannot be read"); } return CurrentInformation; } }
    }
    public class ToggleCurrent
    {
        public string ToggleStateText;
        public bool Fails;
        public string ToggleState { get { if (Fails) { throw new System.InvalidOperationException("the state cannot be read"); } return ToggleStateText; } }
    }
    public class ToggleProvider { public ToggleCurrent Current = new ToggleCurrent(); }
    public class SelectionCurrent
    {
        public bool IsSelectedValue;
        public bool Fails;
        public bool IsSelected { get { if (Fails) { throw new System.InvalidOperationException("the state cannot be read"); } return IsSelectedValue; } }
    }
    public class SelectionItemProvider { public SelectionCurrent Current = new SelectionCurrent(); }
    public class ExpandCurrent
    {
        public string ExpandCollapseStateText;
        public bool Fails;
        public string ExpandCollapseState { get { if (Fails) { throw new System.InvalidOperationException("the state cannot be read"); } return ExpandCollapseStateText; } }
    }
    public class ExpandCollapseProvider { public ExpandCurrent Current = new ExpandCurrent(); }
    public class Element
    {
        public TextProvider Text;
        public ValueProvider Value;
        public System.Collections.Generic.List<string> Asked = new System.Collections.Generic.List<string>();
        public virtual bool TryGetCurrentPattern(System.Windows.Automation.AutomationPattern pattern, out object result)
        {
            if (pattern == System.Windows.Automation.TextPattern.Pattern) { Asked.Add("text"); result = Text; return Text != null; }
            if (pattern == System.Windows.Automation.ValuePattern.Pattern) { Asked.Add("value"); result = Value; return Value != null; }
            result = null;
            return false;
        }
    }

    // As System.Windows.Rect gives a place: a number for each side, and one that says that there is none.
    public class Rect
    {
        public double X;
        public double Y;
        public double Width;
        public double Height;
        public Rect() { }
        public Rect(double x, double y, double width, double height) { X = x; Y = y; Width = width; Height = height; }
        public bool IsEmpty { get { return Width < 0; } }
    }

    // A property that fails is read as nothing by PowerShell, whatever it throws: the stand-ins throw where a case says so.
    public class ControlTypeInfo
    {
        public string Name;
        public bool Fails;
        public string ProgrammaticName
        {
            get
            {
                if (Fails) { throw new System.InvalidOperationException("the name of the type cannot be read"); }
                return Name;
            }
        }
    }
    public class Node : Element
    {
        public Info Data;
        public Node Parent;
        public System.Collections.Generic.List<Node> Children = new System.Collections.Generic.List<Node>();
        public int[] RuntimeId;
        public bool RuntimeIdThrows;
        public bool CurrentThrows;
        public bool FirstChildThrows;
        public bool FindThrows;
        public bool PatternsThrow;
        public bool NextSiblingThrows;
        public bool SiblingsLoop;
        public int SiblingDelayMs;
        public int FirstChildDelayMs;
        public ToggleProvider Toggle;
        public SelectionItemProvider Selection;
        public ExpandCollapseProvider Expand;
        public Info Later;
        public int CurrentFailsFrom;
        public int CurrentDelayMs;
        private int reads;
        public Info Current
        {
            get
            {
                reads++;
                if (CurrentDelayMs > 0) { System.Threading.Thread.Sleep(CurrentDelayMs); }
                if (CurrentThrows || (CurrentFailsFrom > 0 && reads >= CurrentFailsFrom)) { throw new System.InvalidOperationException("the node cannot be read"); }
                return (reads > 1 && Later != null) ? Later : Data;
            }
        }
        // The immediate children that belong to the process of the condition, in the order of the tree: what the search of UI Automation
        // gives for that condition, not whatever child there is.
        public Node[] FindAll(System.Windows.Automation.TreeScope scope, System.Windows.Automation.PropertyCondition condition)
        {
            if (FindThrows) { throw new System.InvalidOperationException("the node cannot be searched"); }
            var found = new System.Collections.Generic.List<Node>();
            foreach (Node child in Children)
            {
                if (child.Data.Process == System.Convert.ToInt32(condition.Value)) { found.Add(child); }
            }
            return found.ToArray();
        }
        public Node FindFirst(System.Windows.Automation.TreeScope scope, System.Windows.Automation.PropertyCondition condition)
        {
            Node[] found = FindAll(scope, condition);
            return found.Length > 0 ? found[0] : null;
        }
        public int[] GetRuntimeId()
        {
            if (RuntimeIdThrows) { throw new System.InvalidOperationException("the id of the node cannot be read"); }
            return RuntimeId;
        }
        public override bool TryGetCurrentPattern(System.Windows.Automation.AutomationPattern pattern, out object result)
        {
            if (PatternsThrow) { throw new System.InvalidOperationException("the patterns of the node cannot be asked for"); }
            if (pattern == System.Windows.Automation.TogglePattern.Pattern) { result = Toggle; return Toggle != null; }
            if (pattern == System.Windows.Automation.SelectionItemPattern.Pattern) { result = Selection; return Selection != null; }
            if (pattern == System.Windows.Automation.ExpandCollapsePattern.Pattern) { result = Expand; return Expand != null; }
            return base.TryGetCurrentPattern(pattern, out result);
        }
    }
    public class Info
    {
        public string NameText;
        public bool NameNull;
        public string AutomationIdText;
        public bool AutomationIdNull;
        public string ClassNameText;
        public string HelpTextText;
        public bool HelpTextNull;
        public bool Offscreen;
        public bool Enabled;
        public bool Focused;
        public bool Password;
        public int Process;
        public Rect Place;
        public ControlTypeInfo Kind;
        public Node Label;
        public string Fails = ",";
        private void Check(string property)
        {
            if (Fails.IndexOf("," + property + ",") >= 0) { throw new System.InvalidOperationException("the property " + property + " cannot be read"); }
        }
        // A text that a node has none of is the empty text for a node that is fine, or nothing: a program may give either. (A
        // null is kept in a flag: PowerShell turns a null that is assigned to a text of these classes into the empty text.)
        public string Name { get { Check("Name"); if (NameNull) { return null; } return NameText; } }
        public string AutomationId { get { Check("AutomationId"); if (AutomationIdNull) { return null; } return AutomationIdText ?? ""; } }
        public string ClassName { get { Check("ClassName"); return ClassNameText ?? ""; } }
        public string HelpText { get { Check("HelpText"); if (HelpTextNull) { return null; } return HelpTextText ?? ""; } }
        public Node LabeledBy { get { Check("LabeledBy"); return Label; } }
        public bool IsOffscreen { get { Check("IsOffscreen"); return Offscreen; } }
        public bool IsEnabled { get { Check("IsEnabled"); return Enabled; } }
        public bool HasKeyboardFocus { get { Check("HasKeyboardFocus"); return Focused; } }
        public bool IsPassword { get { Check("IsPassword"); return Password; } }
        public int ProcessId { get { Check("ProcessId"); return Process; } }
        public Rect BoundingRectangle { get { Check("BoundingRectangle"); return Place; } }
        public ControlTypeInfo ControlType { get { Check("ControlType"); return Kind; } }
    }
    public class Walker
    {
        public Node GetFirstChild(Element element)
        {
            Node node = (Node)element;
            if (node.FirstChildDelayMs > 0) { System.Threading.Thread.Sleep(node.FirstChildDelayMs); }
            if (node.FirstChildThrows) { throw new System.InvalidOperationException("the first child cannot be asked for"); }
            return node.Children.Count > 0 ? node.Children[0] : null;
        }
        public Node GetNextSibling(Element element)
        {
            Node node = (Node)element;
            if (node.NextSiblingThrows) { throw new System.InvalidOperationException("the next sibling cannot be asked for"); }
            if (node.SiblingDelayMs > 0) { System.Threading.Thread.Sleep(node.SiblingDelayMs); }
            if (node.SiblingsLoop) { return node; }
            if (node.Parent == null) { return null; }
            int at = node.Parent.Children.IndexOf(node);
            return at + 1 < node.Parent.Children.Count ? node.Parent.Children[at + 1] : null;
        }
    }
}
`;

/**
 * The programs of the walk that the script's own text does not give: what it calls to say something or to give up, and the tree of
 * stand-in nodes that a case describes. The walk itself is cut out of the script and put in `Invoke-StandInWalk`.
 */
const WALK_HELPERS = String.raw`
function Write-Result {
  param([string]$DataJson = 'null')
  $script:walkReply = $DataJson
}

# The script ends where it calls this, and nothing catches that end. A throw stands in for it, and the script's own catch (the
# head of the script has a call inside a try) may take it for an error and go on: the first code is the one that is kept, and
# what the script makes after it is not looked at.
function Exit-Failure {
  param([string]$Code, [string]$Message)
  if ($null -eq $script:walkExit) { $script:walkExit = $Code }
  throw ('exit-failure:' + $Code)
}

function New-StandInRect {
  param($Spec)
  $rect = New-Object Fixture.Rect
  if ($Spec -is [string]) {
    if ($Spec -eq 'empty') {
      $rect.X = [double]::PositiveInfinity
      $rect.Y = [double]::PositiveInfinity
      $rect.Width = [double]::NegativeInfinity
      $rect.Height = [double]::NegativeInfinity
    } elseif ($Spec -eq 'infinite') {
      $rect.Width = [double]::PositiveInfinity
      $rect.Height = [double]::PositiveInfinity
    } elseif ($Spec -eq 'infinite-origin') {
      $rect.X = [double]::PositiveInfinity
      $rect.Y = [double]::PositiveInfinity
      $rect.Width = 10
      $rect.Height = 10
    } else {
      throw ('there is no place called ' + $Spec)
    }
  } else {
    $rect.X = [double]$Spec.x
    $rect.Y = [double]$Spec.y
    $rect.Width = [double]$Spec.width
    $rect.Height = [double]$Spec.height
  }
  return $rect
}

function New-StandInNode {
  param([string]$Name)
  $node = New-Object Fixture.Node
  $node.Data = New-Object Fixture.Info
  $node.Data.NameText = $Name
  $node.Data.Enabled = $true
  return $node
}

# The names of the properties that fail, in the form that the stand-in reads them.
function Get-FailList {
  param($Names)
  return ',' + (@($Names) -join ',') + ','
}

# The window is the root; every node of the case is the child of the one it names, in the order of the case. The window is read
# twice by the script, before the walk and after it: the second time it is called what the case says, and fails where it says.
function New-StandInTree {
  param($Spec, [int]$Process)
  $root = New-StandInNode ([string]$Spec.title)
  $rootInfo = $root.Data
  $rootInfo.Place = [Fixture.Rect]::new(0, 0, 800, 600)
  $rootInfo.Process = $Process
  if ($null -ne $Spec.windowProcess) { $rootInfo.Process = [int]$Spec.windowProcess }
  $rootInfo.Fails = Get-FailList $Spec.rootFails
  if ([bool]$Spec.titleNull) { $rootInfo.NameNull = $true }
  $later = New-StandInNode ([string]$Spec.rootName)
  $root.Later = $later.Data
  $root.Later.Place = $rootInfo.Place
  $root.Later.Process = $rootInfo.Process
  $root.Later.Fails = Get-FailList $Spec.rootEndFails
  if ([bool]$Spec.rootEndNameNull) { $root.Later.NameNull = $true }
  $root.CurrentThrows = [bool]$Spec.rootCurrentThrows
  if ([bool]$Spec.rootCurrentThrowsAtEnd) { $root.CurrentFailsFrom = 2 }
  $root.FirstChildThrows = [bool]$Spec.rootFirstChildThrows
  $root.FindThrows = [bool]$Spec.rootSearchThrows
  $byId = [ordered]@{}
  foreach ($one in @($Spec.nodes)) {
    if ($null -eq $one) { continue }
    $node = New-StandInNode ([string]$one.name)
    $info = $node.Data
    $info.Process = $Process
    if ($null -ne $one.process) { $info.Process = [int]$one.process }
    $info.Kind = New-Object Fixture.ControlTypeInfo
    $info.Kind.Name = 'ControlType.' + [string]$one.kind
    $info.Kind.Fails = (@($one.fails) -contains 'ProgrammaticName')
    $info.Offscreen = [bool]$one.offscreen
    if ($null -ne $one.enabled) { $info.Enabled = [bool]$one.enabled }
    $info.Focused = [bool]$one.focused
    $info.Password = [bool]$one.password
    $info.AutomationIdText = $one.automationId
    $info.ClassNameText = $one.className
    $info.HelpTextText = $one.help
    $info.Place = New-StandInRect $one.rect
    $info.Fails = Get-FailList $one.fails
    if ([bool]$one.nameNull) { $info.NameNull = $true }
    $info.AutomationIdNull = [bool]$one.idNull
    $info.HelpTextNull = [bool]$one.helpNull
    if ($null -ne $one.labeledBy) {
      $info.Label = New-StandInNode ([string]$one.labeledBy)
      $info.Label.CurrentThrows = [bool]$one.labelFails
    }
    if ($null -ne $one.runtimeId) { $node.RuntimeId = [int[]]@($one.runtimeId) }
    $node.RuntimeIdThrows = [bool]$one.idThrows
    $node.CurrentThrows = [bool]$one.currentThrows
    $node.FirstChildThrows = [bool]$one.firstChildThrows
    $node.PatternsThrow = [bool]$one.patternsThrow
    $node.NextSiblingThrows = [bool]$one.nextSiblingThrows
    $node.SiblingsLoop = [bool]$one.siblingsLoop
    if ($null -ne $one.siblingDelayMs) { $node.SiblingDelayMs = [int]$one.siblingDelayMs }
    if ($null -ne $one.firstChildDelayMs) { $node.FirstChildDelayMs = [int]$one.firstChildDelayMs }
    if ($null -ne $one.readDelayMs) { $node.CurrentDelayMs = [int]$one.readDelayMs }
    if ($null -ne $one.ranges) {
      $node.Text = New-Object Fixture.TextProvider
      $node.Text.Ranges = @($one.ranges | ForEach-Object { $piece = New-Object Fixture.Range; $piece.Text = [string]$_; $piece })
    }
    if ($null -ne $one.value) {
      $node.Value = New-Object Fixture.ValueProvider
      $node.Value.CurrentInformation.ValueText = [string]$one.value
      $node.Value.CurrentFails = ([string]$one.valueFails -eq 'Current')
      $node.Value.CurrentInformation.Fails = ([string]$one.valueFails -eq 'Value')
    }
    if ($null -ne $one.toggle) {
      $node.Toggle = New-Object Fixture.ToggleProvider
      $node.Toggle.Current.ToggleStateText = [string]$one.toggle
      $node.Toggle.Current.Fails = [bool]$one.stateFails
    }
    if ($null -ne $one.selected) {
      $node.Selection = New-Object Fixture.SelectionItemProvider
      $node.Selection.Current.IsSelectedValue = [bool]$one.selected
      $node.Selection.Current.Fails = [bool]$one.stateFails
    }
    if ($null -ne $one.expand) {
      $node.Expand = New-Object Fixture.ExpandCollapseProvider
      $node.Expand.Current.ExpandCollapseStateText = [string]$one.expand
      $node.Expand.Current.Fails = [bool]$one.stateFails
    }
    $byId[[string]$one.id] = $node
  }
  foreach ($one in @($Spec.nodes)) {
    if ($null -eq $one) { continue }
    $node = $byId[[string]$one.id]
    $parent = $root
    if ([string]$one.parent -ne 'root') {
      $parent = $byId[[string]$one.parent]
    }
    if ($null -eq $parent) { throw ('there is no node called ' + [string]$one.parent) }
    $node.Parent = $parent
    $parent.Children.Add($node)
  }
  $script:walkNodes = $byId
  return $root
}
`;

/** The program that runs the cases: the stand-ins, then the functions of the script cut out of it, then the loop over the cases. */
export function buildDriver(script: string, common: string): string {
  const cutFrom = (text: string, pattern: RegExp): string => {
    const found = pattern.exec(text);
    if (found === null) throw new Error(`The script has nothing like ${pattern.source}`);
    return found[0];
  };
  const cutOut = (pattern: RegExp): string => cutFrom(script, pattern);
  const functionPattern = (name: string): RegExp =>
    new RegExp(`^function ${name} \\{[\\s\\S]*?\\n\\}`, 'm');
  const functionOf = (name: string): string => cutOut(functionPattern(name));
  // What the script is started with when nothing is said: the defaults of its parameters.
  const defaultOf = (name: string): string =>
    cutOut(new RegExp(`\\[int\\]\\$${name} = \\d+`)).replace(/^.* = /, '');
  // The pattern that tells a secret is made when the script starts, in the culture that it runs in: it is cut out once to be made
  // as the script makes it, and once more after the culture was changed, as it is made on a PC where that culture is on.
  const secretName = cutOut(/^\$secretName = [\s\S]*?\)$/m);
  const secretPass = (into: string): string[] => [
    'foreach ($case in $cases.secret) {',
    // The box is a node of the stand-ins, whose properties fail or give nothing where the case says so (a property that cannot be
    // read, and a text that there is none of, are told apart by the way that the script reads the property).
    '  $info = New-Object Fixture.Info',
    `  $name = $case.name; if ($null -ne $name) { $name = $name.Replace('${LONE}', $lone) }`,
    '  $info.NameText = [string]$name',
    '  $info.AutomationIdText = [string]$case.id',
    '  $info.HelpTextText = [string]$case.help',
    '  $info.Password = [bool]$case.password',
    '  if ($null -ne $case.labeledBy) {',
    '    $info.Label = New-Object Fixture.Node',
    '    $info.Label.Data = New-Object Fixture.Info',
    '    $info.Label.Data.NameText = [string]$case.labeledBy',
    '  }',
    "  if ($case.nothing -eq 'name') { $info.NameNull = $true }",
    "  if ($case.nothing -eq 'id') { $info.AutomationIdNull = $true }",
    "  if ($case.nothing -eq 'help') { $info.HelpTextNull = $true }",
    "  if ($case.fails -eq 'name') { $info.Fails = ',Name,' }",
    "  if ($case.fails -eq 'id') { $info.Fails = ',AutomationId,' }",
    "  if ($case.fails -eq 'help') { $info.Fails = ',HelpText,' }",
    "  if ($case.fails -eq 'password') { $info.Fails = ',IsPassword,' }",
    "  if ($case.fails -eq 'labeledBy') { $info.Fails = ',LabeledBy,' }",
    "  if ($case.fails -eq 'label') { $info.Label.CurrentThrows = $true }",
    `  $result.${into}[$case.key] = [bool](Test-Secret $info)`,
    '}',
  ];
  // The walk is the script's text from the lists that it fills to the reply that it makes. What the script has made by then (the
  // window, its title, the limits, the time that is left) is made here, from the case.
  const walkFunction = [
    'function Invoke-StandInWalk {',
    '  param($Spec)',
    `  $MaxControls = ${defaultOf('MaxControls')}`,
    `  $MaxTexts = ${defaultOf('MaxTexts')}`,
    `  $MaxTextChars = ${defaultOf('MaxTextChars')}`,
    `  $MaxVisits = ${defaultOf('MaxVisits')}`,
    '  if ($null -ne $Spec.maxControls) { $MaxControls = [int]$Spec.maxControls }',
    '  if ($null -ne $Spec.maxTexts) { $MaxTexts = [int]$Spec.maxTexts }',
    '  if ($null -ne $Spec.maxTextChars) { $MaxTextChars = [int]$Spec.maxTextChars }',
    '  if ($null -ne $Spec.maxVisits) { $MaxVisits = [int]$Spec.maxVisits }',
    cutOut(/^\$limit = .*$/m),
    cutOut(/^\$textLimit = .*$/m),
    cutOut(/^\$charLimit = .*$/m),
    cutOut(/^\$visitLimit = .*$/m),
    cutOut(/^\$maxDepth = .*$/m),
    cutOut(/^\$maxNameChars = .*$/m),
    cutOut(/^\$stateKinds = @\([\s\S]*?\)$/m),
    '  $walker = New-Object Fixture.Walker',
    '  $WindowHandle = 1234',
    '  $ProcessId = 5678',
    '  $window = New-StandInTree $Spec $ProcessId',
    '  $deadline = [DateTime]::UtcNow.AddMinutes(10)',
    '  if ($null -ne $Spec.deadlineMs) { $deadline = [DateTime]::UtcNow.AddMilliseconds([double]$Spec.deadlineMs) }',
    // From what the script first asks of the window (the head) to the reply. The place of the window is a System.Windows.Rect there,
    // which is not here: the stand-in of the same four numbers is used in its stead.
    cutOut(/^\$unreadable = \$false\n[\s\S]*$/m).replaceAll(
      '[System.Windows.Rect]::new(',
      '[Fixture.Rect]::new(',
    ),
    '}',
  ].join('\n');
  return [
    "$ErrorActionPreference = 'Stop'",
    // Where there is no console to give an encoding to, Windows PowerShell says so by failing: the answer is plain ASCII anyway.
    'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }',
    '$MaxTextChars = 4000',
    `Add-Type -TypeDefinition @'${STUBS}'@`,
    cutOut(/^\$charLimit = .*$/m),
    secretName,
    cutOut(/^\$unseen = .*$/m),
    cutOut(/^\$marks = .*$/m),
    cutOut(/^\$letterForms = .*$/m),
    cutOut(/^foreach \(\$form in '.*$/m),
    cutOut(/^\$camelLower = .*$/m),
    cutOut(/^\$camelCapitals = .*$/m),
    functionOf('Get-Plain'),
    functionOf('Split-Camel'),
    functionOf('Get-Names'),
    functionOf('Test-Secret'),
    functionOf('Read-Words'),
    functionOf('Get-RectJson'),
    functionOf('Test-UsableRect'),
    functionOf('Cut-Text'),
    functionOf('Get-RuntimeId'),
    functionOf('Get-State'),
    cutFrom(common, functionPattern('ConvertTo-JsonString')),
    cutFrom(common, functionPattern('ConvertTo-JsonBool')),
    WALK_HELPERS,
    walkFunction,
    `$lone = [string][char]0xD800`,
    '$cases = Get-Content -Raw -LiteralPath $args[0] -Encoding UTF8 | ConvertFrom-Json',
    '$result = [ordered]@{ secret = [ordered]@{}; secretTurkish = [ordered]@{}; words = [ordered]@{}; walk = [ordered]@{} }',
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
    '    $element.Value.CurrentInformation.ValueText = [string]$case.value',
    "    $element.Value.CurrentFails = ([string]$case.valueFails -eq 'Current')",
    "    $element.Value.CurrentInformation.Fails = ([string]$case.valueFails -eq 'Value')",
    '  }',
    '  $script:wordsLeft = $false',
    '  $words = Read-Words $element',
    '  $result.words[$case.key] = [ordered]@{ words = $words; left = [bool]$script:wordsLeft; asked = @($element.Asked) }',
    '}',
    // A case that goes wrong in the program itself is told of, and does not end the others that share this PowerShell. The cases
    // of a PC of Turkish settings are run once the culture is Turkish, after the others.
    'function Invoke-WalkCases {',
    '  param([bool]$Turkish)',
    '  foreach ($case in $cases.walk) {',
    '    if ([bool]$case.turkish -ne $Turkish) { continue }',
    '    $script:walkReply = $null',
    '    $script:walkExit = $null',
    '    $script:walkNodes = [ordered]@{}',
    '    $failure = $null',
    '    try {',
    '      $null = Invoke-StandInWalk $case',
    '    } catch {',
    '      $text = [string]$_.Exception.Message',
    "      if (-not $text.StartsWith('exit-failure:')) { $failure = $text }",
    '    }',
    '    $asked = [ordered]@{}',
    '    foreach ($key in $script:walkNodes.Keys) { $asked[$key] = @($script:walkNodes[$key].Asked) }',
    '    $result.walk[$case.key] = [ordered]@{ reply = $script:walkReply; exit = $script:walkExit; asked = $asked; failure = $failure }',
    '  }',
    '}',
    'Invoke-WalkCases $false',
    "[System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::GetCultureInfo('tr-TR')",
    secretName,
    ...secretPass('secretTurkish'),
    'Invoke-WalkCases $true',
    '$result | ConvertTo-Json -Depth 8 -Compress',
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
  /** The text of `_common.ps1`; the file of the project when left out. */
  common?: string;
  /** The walks to run: all of `WALK_CASES` when left out. */
  walk?: readonly WalkCase[];
}

/** Runs every case in one PowerShell, and answers what it reported for each. Throws when it could not be run. */
export function runUiTreeCases(options: UiTreeRunOptions): UiTreeOutcome {
  const folder = mkdtempSync(join(tmpdir(), 'beekeeper-uitree-'));
  try {
    const driver = join(folder, 'driver.ps1');
    const cases = join(folder, 'cases.json');
    writeFileSync(
      driver,
      buildDriver(options.script ?? readUiTreeScript(), options.common ?? readCommonScript()),
      'utf8',
    );
    writeFileSync(
      cases,
      JSON.stringify({
        secret: SECRET_CASES.map(
          ({ key, name, id, help, labeledBy, password, nothing, fails }) => ({
            key,
            name,
            id,
            help,
            labeledBy,
            password,
            nothing,
            fails,
          }),
        ),
        words: WORDS_CASES.map(({ key, ranges, value, valueFails, fails }) => ({
          key,
          ranges,
          value,
          valueFails,
          fails,
        })),
        walk: (options.walk ?? WALK_CASES).map(walkSpecOf),
      }),
      'utf8',
    );
    const done = spawnSync(options.executable, [...options.flags, '-File', driver, cases], {
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 64 * 1024 * 1024,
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

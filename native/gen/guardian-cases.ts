// The "never" rules of the guardian (src/shared/guardian): what titles are matched as, which programs a rule's name
// stands for, and which windows are off limits. Titles are never empty and no rule names the Control Panel: there the
// Rust app is stricter than the Electron app.

export const MATCHED_TEXTS: readonly string[] = [
  'Confidential plans',
  'Confi\u200bdential plans',
  'CONFI\u00adDEN\u2060TIAL',
  '\uff23\uff4f\uff4e\uff46\uff49\uff44\uff45\uff4e\uff54\uff49\uff41\uff4c',
  'pássword p\u0301in tøken ﬁle ß Đ ł',
  'İstanbul kapı',
  'Online-Banking | My Account',
  'बैंक खाता',
  'ｗｉｄｅ\u00a0space\ttab',
  '\u202eright to left\u202c',
  'ᴀʙᴄ small capitals Ꜳ',
  'e\u0301galite\u0301',
];

export const RULE_NAMES: readonly string[] = [
  'Google Chrome',
  'chrome',
  'Chrome browser',
  'Word',
  'Microsoft Word',
  'VS Code',
  'Visual Studio Code',
  'Task Manager',
  'Command Prompt',
  'PowerShell 7 (x64)',
  'Git Bash',
  'Notepad',
  'Calculator',
  'Paint',
  'File Explorer',
  'files',
  'Device Manager',
  'Event Viewer',
  'Settings',
  'Downloads',
  'the Edge app',
  'Spotfy',
  'whatsapp web',
  'My Bank',
  '',
];

export const GUARD_RULES = [
  { app: 'Google Chrome', title: 'Confidential', access: 'never' },
  { app: 'Word', title: 'pássword', access: 'never' },
  { app: 'Paint', access: 'never' },
  { app: 'Task Manager', access: 'never' },
  { app: 'outlook', title: 'Payroll', access: 'ask' },
  { app: 'notepad.exe', title: '\u200b', access: 'never' },
] as const;

export const GUARD_WINDOWS: readonly (readonly [app: string, title: string, cut?: boolean])[] = [
  ['chrome', 'Confidential - Google Chrome'],
  ['chrome', 'Confi\u200bdential plans - Google Chrome'],
  ['chrome', '\uff23onfidential'],
  ['chrome', 'Weather - Google Chrome'],
  ['chrome', `${'A'.repeat(600)} Confidential`, true],
  ['chrome', 'A'.repeat(40), true],
  ['CHROME.EXE', 'confidential'],
  ['msedge', 'Confidential'],
  ['winword', 'My password list - Word'],
  ['winword', 'My pass\u0301word list'],
  ['winword', 'Report - Word'],
  ['mspaint', 'Untitled - Paint'],
  ['taskmgr', 'Task Manager'],
  ['outlook', 'Payroll - Outlook'],
  ['notepad', 'anything'],
  ['keepassxc', 'vault'],
  ['powershell', 'Windows PowerShell'],
  ['explorer', 'Documents'],
];

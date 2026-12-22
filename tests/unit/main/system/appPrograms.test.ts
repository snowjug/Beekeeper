import { describe, expect, it } from 'vitest';
import { BUILTIN_BLOCKED_APPS, isBuiltinBlockedApp } from '@shared/guardian/policy';
import {
  hidesWhatItRuns,
  programOfShortcutTarget,
  programsOf,
  startsWhatItIsTold,
} from '@main/system/appPrograms';

describe('a program that starts what it is told', () => {
  it.each(['explorer', 'rundll32', 'wscript', 'msiexec'])(
    'is %s: a shortcut to it starts what is in its arguments',
    (program) => {
      expect(startsWhatItIsTold(program)).toBe(true);
    },
  );

  it.each(['notepad', 'code', 'cmd', ''])(
    'is not %s: it starts itself (or is a shell, which is never touched at all)',
    (program) => {
      expect(startsWhatItIsTold(program)).toBe(false);
    },
  );
});

describe('a shortcut that does not tell what it runs', () => {
  const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

  it.each([
    ['cmd', 'C:\\Windows\\System32\\cmd.exe'],
    ['cmd', 'C:\\scripts\\deploy.bat'],
    ['cmd', 'C:\\scripts\\DEPLOY.CMD'],
    ['powershell', POWERSHELL],
    ['powershell', 'C:\\scripts\\backup.ps1'],
    ['pwsh', 'C:\\scripts\\backup.ps1'],
    ['wscript', 'C:\\scripts\\clean.vbs'],
    ['explorer', 'C:\\Windows\\explorer.exe'],
  ])('is one that leads to %s by %s', (program, target) => {
    expect(hidesWhatItRuns(program, target)).toBe(true);
  });

  it.each([
    // Windows has no built-in app for PowerShell 7: its own shortcut is how it is started. Its installer gives it an argument that only sets the folder.
    ['pwsh', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', ''],
    ['pwsh', ' C:\\Program Files\\PowerShell\\7\\PWSH.EXE ', ''],
    ['pwsh', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', '-WorkingDirectory ~'],
    ['notepad', 'C:\\Windows\\notepad.exe', ''],
    ['notepad', 'C:\\Windows\\notepad.exe', 'C:\\notes.txt'],
    ['code', 'C:\\notes\\todo.md', ''],
  ])('is not one that leads to %s by %s with the arguments "%s"', (program, target, args) => {
    expect(hidesWhatItRuns(program, target, args)).toBe(false);
  });

  it.each(['-File C:\\setup.ps1', '-c Get-Date', '-WorkingDirectory ~ -File x.ps1'])(
    'is a shortcut to PowerShell 7 with the arguments "%s"',
    (args) => {
      const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
      expect(hidesWhatItRuns('pwsh', pwsh, args)).toBe(true);
    },
  );
});

describe('the program that a shortcut starts', () => {
  it.each([
    ['C:\\Windows\\System32\\cmd.exe', 'cmd'],
    ['C:\\Program Files\\Microsoft VS Code\\Code.EXE', 'code'],
    ['d:\\tools\\Dev Tool.exe', 'dev tool'],
    ['C:\\Windows\\explorer.exe', 'explorer'],
    ['C:\\scripts\\build.bat', 'cmd'],
    ['C:\\scripts\\BUILD.CMD', 'cmd'],
    ['  C:\\Windows\\System32\\notepad.exe  ', 'notepad'],
    ['\\\\server\\share\\tool.exe', 'tool'],
    // A file that the shorter name would be taken for another by keeps its whole name, as the arranger compares it.
    ['C:\\tools\\tool.exe.exe', 'tool.exe.exe'],
  ])('is the program %s -> %s', (target, program) => {
    expect(programOfShortcutTarget(target)).toBe(program);
  });

  it.each([
    '',
    'C:\\Users\\me\\Documents',
    'C:\\Users\\me\\Documents\\',
    'C:\\Users\\me\\notes.txt',
    'C:\\Users\\me\\paper.pdf',
    'C:\\Users\\me\\other.lnk',
    'https://example.com',
    'shell:AppsFolder\\Some.App_1!App',
    // These open in the program that the user chose for that kind of file, which can be an editor: it is asked of Windows.
    'C:\\scripts\\clean.vbs',
    'C:\\scripts\\clean.js',
    'C:\\scripts\\clean.wsf',
    'C:\\Windows\\System32\\devmgmt.msc',
  ])('is not told for %j: what opens it depends on Windows', (target) => {
    expect(programOfShortcutTarget(target)).toBeNull();
  });

  it('is held to the list of programs that are never touched, as the name of one is', () => {
    expect(
      isBuiltinBlockedApp(programOfShortcutTarget('C:\\Windows\\System32\\cmd.exe') ?? ''),
    ).toBe(true);
    expect(isBuiltinBlockedApp(programOfShortcutTarget('C:\\x\\run.bat') ?? '')).toBe(true);
  });
});

describe('the programs an app name stands for', () => {
  it.each([
    ['Task Manager', 'taskmgr'],
    ['task mgr', 'taskmgr'],
    ['Command Prompt', 'cmd'],
    ['Windows PowerShell', 'powershell'],
    ['Windows Terminal', 'windowsterminal'],
    ['Terminal', 'windowsterminal'],
    ['Registry Editor', 'regedit'],
    ['Device Manager', 'mmc'],
    ['Event Viewer', 'mmc'],
    ['VS Code', 'code'],
    ['Google Chrome', 'chrome'],
    ['Microsoft Edge', 'msedge'],
  ])('is %s -> %s', (wording, program) => {
    expect(programsOf(wording)).toContain(program);
  });

  it('keeps the wording in mind through typos, the way the commands do', () => {
    expect(programsOf('Taskmanager')).toContain('taskmgr');
    expect(programsOf('powrshell')).toContain('powershell');
  });

  it('finds a shell in the middle of a longer name, but not in a name that only sounds like one', () => {
    expect(programsOf('Git Bash')).toContain('bash');
    expect(programsOf('PowerShell 7 (x64)')).toContain('powershell');
    expect(programsOf('C:\\Windows\\System32\\cmd.exe')).toContain('cmd');
    expect(programsOf('Notepad')).toEqual(['notepad']);
    expect(programsOf('Xbox Console Companion')).toEqual([]);
    expect(programsOf('Spotify')).toEqual(['spotify']);
  });

  it('says nothing for what it does not know, so that only the name itself is checked', () => {
    expect(programsOf('Some Unknown Program')).toEqual([]);
    expect(programsOf('')).toEqual([]);
  });

  it('puts every shell and password manager of the list that is never touched out of reach by the words of a person', () => {
    const wordings = [
      'Task Manager',
      'Command Prompt',
      'cmd.exe',
      'Windows PowerShell',
      'PowerShell 7',
      'Windows Terminal',
      'Terminal',
      'Registry Editor',
      'Device Manager',
      'Event Viewer',
      'WSL',
      'Git Bash',
    ];
    for (const wording of wordings) {
      expect(isBuiltinBlockedApp(wording, programsOf(wording)), wording).toBe(true);
    }
    expect(BUILTIN_BLOCKED_APPS).toContain('mmc');
  });
});

import { describe, expect, it } from 'vitest';
import { BUILTIN_BLOCKED_APPS, isBuiltinBlockedApp } from '@shared/guardian/policy';
import { programsOf } from '@main/system/appPrograms';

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

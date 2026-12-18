import { describe, expect, it } from 'vitest';
import { decide, checkPath } from '@main/guardian/policy';
import { protectedPaths } from '@main/guardian/protectedPaths';
import { GuardianSchema } from '@shared/guardian/policy';

const env = {
  SystemRoot: 'C:\\Windows',
  windir: 'C:\\Windows',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  ProgramData: 'C:\\ProgramData',
  APPDATA: 'C:\\Users\\me\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
  USERPROFILE: 'C:\\Users\\me',
};

const base = {
  userData: 'C:\\Users\\me\\AppData\\Roaming\\Beekeeper',
  appRoot: 'C:\\Users\\me\\AppData\\Local\\Programs\\Beekeeper\\resources\\app.asar',
  env,
};

describe('protected paths', () => {
  it('cover Beekeeper, Windows, programs, application data and credential folders', () => {
    const roots = protectedPaths(base);
    expect(roots).toEqual(
      expect.arrayContaining([
        'C:\\Users\\me\\AppData\\Roaming\\Beekeeper',
        'C:\\Users\\me\\AppData\\Local\\Programs\\Beekeeper\\resources\\app.asar',
        'C:\\Windows',
        'C:\\Program Files',
        'C:\\Program Files (x86)',
        'C:\\ProgramData',
        'C:\\Users\\me\\AppData\\Roaming',
        'C:\\Users\\me\\AppData\\Local',
        'C:\\Users\\me\\.ssh',
        'C:\\Users\\me\\.aws',
        'C:\\Users\\me\\.azure',
        'C:\\Users\\me\\.gnupg',
        'C:\\Users\\me\\.kube',
        'C:\\Users\\me\\.docker',
        'C:\\Users\\me\\.config',
      ]),
    );
  });

  it('list each place once, however the variables are spelled', () => {
    const roots = protectedPaths({
      ...base,
      env: { SYSTEMROOT: 'c:\\windows\\', Windir: 'C:\\WINDOWS' },
    });
    expect(roots.filter((root) => root.toLowerCase() === 'c:\\windows')).toHaveLength(1);
    expect(roots).toHaveLength(3);
    expect(new Set(roots.map((root) => root.toLowerCase())).size).toBe(roots.length);
  });

  it('read variable names the way Windows does, ignoring case', () => {
    const roots = protectedPaths({
      ...base,
      env: { appdata: 'D:\\Roaming', userprofile: 'D:\\Me' },
    });
    expect(roots).toEqual(expect.arrayContaining(['D:\\Roaming', 'D:\\Me\\.ssh']));
  });

  it('skip a variable that is missing, empty or not an absolute path', () => {
    const roots = protectedPaths({
      ...base,
      env: { SystemRoot: '', ProgramFiles: 'Program Files', APPDATA: undefined, USERPROFILE: 'me' },
    });
    expect(roots).toEqual([base.userData, base.appRoot]);
  });

  it('keep an agent out of its own settings, keys and audit log, and out of nothing the user owns', () => {
    const roots = protectedPaths(base);
    const settings = GuardianSchema.parse({ fileAccess: 'allow' });
    const read = (path: string) =>
      decide({ kind: 'file.read', target: { path } }, { settings, protectedPaths: roots });
    for (const path of [
      'C:\\Users\\me\\AppData\\Roaming\\Beekeeper\\settings.json',
      'C:\\Users\\me\\AppData\\Roaming\\Beekeeper\\secrets.json',
      'C:\\Users\\me\\AppData\\Roaming\\Beekeeper\\audit\\audit-000001.jsonl',
      'C:\\Users\\me\\.ssh\\id_ed25519',
      'C:\\Windows\\System32\\drivers\\etc\\hosts',
      'C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Login Data',
    ]) {
      expect(read(path), path).toMatchObject({ verdict: 'deny', code: 'protected-path' });
    }
    for (const path of [
      'C:\\Users\\me\\Documents\\report.docx',
      'C:\\Users\\me\\Desktop\\notes.txt',
      'C:\\Users\\me\\Pictures\\Beekeeper\\shot.png',
      'D:\\Projects\\app\\main.ts',
    ]) {
      expect(read(path), path).toMatchObject({ verdict: 'allow' });
      expect(checkPath(path, roots)).toBe('ok');
    }
  });
});

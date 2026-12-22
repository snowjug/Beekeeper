import { describe, expect, it } from 'vitest';
import {
  folderProblem,
  isSafeName,
  isSecretName,
  isSkippedFolder,
  MAX_PROJECT_PATH,
  parseRelative,
} from '@shared/hive/developer/paths';

// AG-07a: the rules for the names of a project folder, which the Developer Bee reads. They are pure text rules of Windows, so that they hold on any machine that runs the tests.

const UNSEEN = '\u200b';
const BIDI = '\u202e';

describe('the folder that the user chooses', () => {
  it.each([
    'C:\\Projects\\app',
    'D:\\code',
    'E:\\Users\\Ana\\source\\repos\\my app',
    'c:\\dev\\x.y-z_(1)',
    'C:\\caf\u00e9\\\u4e2d\u6587',
  ])('may be a folder on a drive: %s', (path) => {
    expect(folderProblem(path)).toBeNull();
  });

  it.each([
    ['nothing', ''],
    ['a share', '\\\\server\\share\\app'],
    ['a long path prefix', '\\\\?\\C:\\app'],
    ['a device path', '\\\\.\\C:\\app'],
    ['a relative path', 'app\\src'],
    ['a path of the current folder of a drive', 'C:app'],
    ['a path from the root with no drive', '\\app'],
    ['a path of another system', '/home/me/app'],
    ['forward slashes', 'C:/app'],
    ['a whole drive', 'C:\\'],
    ['a drive with no slash', 'C:'],
    ['a trailing slash', 'C:\\app\\'],
    ['two slashes', 'C:\\a\\\\b'],
    ['a step up', 'C:\\a\\..\\b'],
    ['a step in place', 'C:\\a\\.\\b'],
    ['a stream of a file', 'C:\\a:stream'],
    ['a name that ends in a dot', 'C:\\app.'],
    ['a name that ends in a blank', 'C:\\app '],
    ['a short name', 'C:\\PROGRA~1'],
    ['a device name', 'C:\\app\\NUL'],
    ['a device name with an ending', 'C:\\app\\com1.txt'],
    ['a control character', 'C:\\a\u0007b'],
    ['a character that is not seen', `C:\\a${UNSEEN}b`],
    ['a character that turns the text', `C:\\a${BIDI}b`],
    ['a sign that a name cannot have', 'C:\\a<b'],
    ['a longer path than a question can show', `C:\\${'a'.repeat(MAX_PROJECT_PATH)}`],
  ])('is refused when it is %s', (_what, path) => {
    expect(typeof folderProblem(path)).toBe('string');
  });

  it('is judged the same in capitals', () => {
    expect(folderProblem('C:\\app\\Con')).not.toBeNull();
    expect(folderProblem('c:\\APP\\lpt9.log')).not.toBeNull();
  });

  it.each([
    'C:\\app\\.git',
    'C:\\app\\.GIT\\hooks',
    'C:\\app\\.svn',
    'C:\\Users\\Ana\\.ssh',
    'D:\\keys\\.gnupg\\x',
    'C:\\Users\\Ana\\.gcloud',
  ])('is not one that holds keys or the records of a version control: %s', (path) => {
    expect(folderProblem(path)).toMatch(/keys or the records of a version control/);
  });

  it('may have a name of a folder that is built or installed on the way, since a person may keep projects under one', () => {
    for (const path of ['C:\\build\\app', 'D:\\vendor\\tool', 'C:\\out\\x', 'C:\\dist']) {
      expect(folderProblem(path), path).toBeNull();
    }
  });
});

describe('a name of a file or of a folder', () => {
  it.each([
    'a',
    'main.ts',
    '.eslintrc',
    '.github',
    'a b',
    'caf\u00e9',
    'COM',
    'COM10',
    'console.log',
    'x~y',
  ])('may be %s', (name) => {
    expect(isSafeName(name)).toBe(true);
  });

  it.each([
    '',
    '.',
    '..',
    'a/b',
    'a\\b',
    'a:b',
    'a*',
    'a?',
    'a"b',
    'a<b',
    'a>b',
    'a|b',
    'a.',
    'a ',
    'con',
    'PRN.txt',
    'aux',
    'nul .txt',
    'com0',
    'lpt1',
    'COM\u00b9',
    'lpt\u00b2.log',
    'conin$',
    'CONOUT$',
    'file~1',
    'a\u0000',
    'a\tb',
    `a${UNSEEN}`,
    `${BIDI}a`,
    'a'.repeat(256),
  ])('may not be %j', (name) => {
    expect(isSafeName(name)).toBe(false);
  });

  it('has no step that the rules miss, whatever the name is made of (seeded)', () => {
    const parts = [
      'a',
      'B',
      '.',
      ' ',
      '~',
      '1',
      'con',
      'nul',
      '*',
      ':',
      '\\',
      '/',
      '?',
      '"',
      '|',
      '<',
      '>',
      UNSEEN,
      '\u0001',
    ];
    let seed = 20261222;
    const next = (n: number): number => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    for (let round = 0; round < 2_000; round += 1) {
      const name = Array.from({ length: 1 + next(5) }, () => parts[next(parts.length)] ?? '').join(
        '',
      );
      if (!isSafeName(name)) continue;
      // What is kept is a name that Windows reads as it is written: no separator, no stream, no step up, and no sign that it takes off the end.
      expect(name, `round ${round}: ${JSON.stringify(name)}`).not.toMatch(
        // eslint-disable-next-line no-control-regex -- control characters are what a name must not have, so they are named
        /[\\/:*?"<>|\u0000-\u001f\u200b]/,
      );
      expect(name, `round ${round}: ${JSON.stringify(name)}`).not.toMatch(/[. ]$/);
      expect(name, `round ${round}: ${JSON.stringify(name)}`).not.toMatch(/^\.{1,2}$/);
    }
  });
});

describe('a path inside the project', () => {
  it.each([
    ['', []],
    ['.', []],
    ['src', ['src']],
    ['src\\main.ts', ['src', 'main.ts']],
    ['src/main.ts', ['src', 'main.ts']],
    ['src/sub\\a.ts', ['src', 'sub', 'a.ts']],
    ['src\\', ['src']],
    ['.github/workflows', ['.github', 'workflows']],
    ['~\\a', ['~', 'a']],
  ] as const)('is read as %j', (path, segments) => {
    expect(parseRelative(path)).toEqual({ ok: true, segments });
  });

  it.each([
    'C:\\x',
    '\\x',
    '/x',
    '..',
    '..\\x',
    'a\\..\\..\\b',
    'a//b',
    'a\\\\b',
    'x:y',
    'CON',
    'a\\nul.txt',
    'a .',
    `a\\b${UNSEEN}`,
    '\\\\server\\share',
    'a'.repeat(241),
  ])('is refused: %j', (path) => {
    const parsed = parseRelative(path);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? '' : parsed.message).not.toBe('');
  });
});

describe('the files that hold secrets are not read, by their name', () => {
  it.each([
    '.env',
    '.ENV',
    '.env.local',
    '.env.example',
    '.env.production',
    'prod.env',
    '.envrc',
    '.dev.vars',
    'server.pem',
    'tls.key',
    'cert.p12',
    'cert.pfx',
    'key.p8',
    'store.jks',
    'a.keystore',
    'vault.kdbx',
    'k.ppk',
    'k.keytab',
    'vpn.ovpn',
    'pc.rdp',
    'sig.asc',
    'sig.gpg',
    'id_rsa',
    'id_rsa.pub',
    'id_ed25519',
    'id_ecdsa',
    '.npmrc',
    '.pypirc',
    '.netrc',
    '_netrc',
    '.git-credentials',
    '.htpasswd',
    '.yarnrc',
    '.yarnrc.yml',
    '.dockercfg',
    'gradle.properties',
    'NuGet.Config',
    'local.settings.json',
    'appsettings.json',
    'appsettings.Development.json',
    'wp-config.php',
    'database.yml',
    'master.key',
    'main.tfstate',
    'main.tfstate.backup',
    'prod.tfvars',
    'prod.tfvars.json',
    'secrets',
    'credentials',
    'secrets.yml',
    'credentials.json',
    'my-secrets.yaml',
    'app.secret',
    'aws_credentials.ini',
    'client_secret_123.json',
    'service-account.json',
    'serviceAccountKey.json',
    'application_default_credentials.json',
    'auth.json',
    'token.json',
    '.pgpass',
    'pgpass.conf',
    '.s3cfg',
    '.boto',
    '.sentryclirc',
    '.terraformrc',
    'terraform.rc',
    '.vault-token',
    'kubeconfig',
    'prod.kubeconfig',
    'aws.credentials',
  ])('%s', (name) => {
    expect(isSecretName(name)).toBe(true);
  });

  it.each([
    'main.ts',
    'environment.ts',
    'env.py',
    'keyboard.ts',
    'monkey.js',
    'secretary.md',
    'credentials.ts',
    'secrets.py',
    'README.md',
    'package.json',
    'tsconfig.json',
    'settings.json',
    'keys.ts',
    'idea.txt',
    'pem.ts',
    // The design values of a page are named so, and are not secrets.
    'tokens.json',
    'auth.ts',
  ])('and not %s', (name) => {
    expect(isSecretName(name)).toBe(false);
  });
});

describe('the folders that are not read', () => {
  it.each([
    '.git',
    '.GIT',
    '.hg',
    '.svn',
    'node_modules',
    'bower_components',
    '.venv',
    'venv',
    'env',
    '__pycache__',
    '.tox',
    '.gradle',
    '.idea',
    '.vs',
    'dist',
    'build',
    'out',
    'target',
    'coverage',
    '.next',
    '.nuxt',
    '.cache',
    '.terraform',
    'obj',
    'vendor',
    '.ssh',
    '.aws',
    '.azure',
    '.gnupg',
    '.kube',
    '.docker',
    '.gcloud',
  ])('are %s', (name) => {
    expect(isSkippedFolder(name)).toBe(true);
  });

  it.each(['src', 'lib', 'bin', 'tests', '.github', '.config', 'docs', 'environment', 'outbox'])(
    'and not %s',
    (name) => {
      expect(isSkippedFolder(name)).toBe(false);
    },
  );
});

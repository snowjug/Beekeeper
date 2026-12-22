/**
 * The rules for the names of a project folder (AG-07), which the Developer Bee reads and never changes. Windows reads a name in ways that a person does not (it takes a dot or a blank off the end, it
 * takes `NUL` and `COM1` for a device, `a:b` for a stream of a file, `PROGRA~1` for another name), so a name is taken only when it is read as it is written. Pure text rules: they hold on any machine,
 * and whoever reads the folder checks the disk for the rest (links, hard links, placeholders, protected places).
 */
import { hasUnseen } from '../../guardian/text';

/** The longest path that is taken, for the folder and for a path inside it: a question shows the whole of it. */
export const MAX_PROJECT_PATH = 240;
/** The longest name of one file or folder that Windows keeps. */
const MAX_NAME = 255;

/** The names that Windows reads as a device, whatever ending they have (`NUL.txt` is the device too), in the digits that it takes (the superscript ones among them). */
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9\u00b9\u00b2\u00b3])$/i;
/** The signs that a name cannot have, and `\` and `/`, which are between names: a `:` is a stream of a file, or a drive. */
// eslint-disable-next-line no-control-regex -- control characters are what a name must not have, so they are named
const BAD_SIGNS = /[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/;
/** A short name that Windows makes for a long one (`PROGRA~1`): it is another name for the same file, which the rules for names would not see. */
const SHORT_NAME = /~\d/;

/** The folders that a version control or a tool that keeps keys writes: neither the project folder nor a folder above it may be one. */
const KEY_FOLDERS: ReadonlySet<string> = new Set([
  '.git',
  '.hg',
  '.svn',
  '.ssh',
  '.aws',
  '.azure',
  '.gnupg',
  '.kube',
  '.docker',
  '.gcloud',
]);

/** Whether a name of one file or folder is one that Windows reads as it is written. */
export function isSafeName(name: string): boolean {
  if (name === '' || name === '.' || name === '..' || name.length > MAX_NAME) return false;
  if (BAD_SIGNS.test(name) || SHORT_NAME.test(name) || hasUnseen(name)) return false;
  if (name.endsWith('.') || name.endsWith(' ')) return false;
  return !DEVICE.test((name.split('.')[0] ?? '').trimEnd());
}

/** Why a folder cannot be the project, in words for the person who chose it, or null when its name can be. What the disk says of it is asked where it is read. */
export function folderProblem(path: string): string | null {
  if (path === '') return 'Choose a folder.';
  if (path.length > MAX_PROJECT_PATH) {
    return `Choose a folder whose path is at most ${MAX_PROJECT_PATH} characters long.`;
  }
  if (!/^[A-Za-z]:\\/.test(path)) {
    return 'Choose a folder on a drive of this PC, such as C:\\Projects\\app.';
  }
  const names = path.slice(3);
  if (names === '') return 'Choose a folder inside the drive, not the whole drive.';
  const parts = names.split('\\');
  if (!parts.every(isSafeName)) return 'That folder name cannot be used.';
  if (parts.some((part) => KEY_FOLDERS.has(part.toLowerCase()))) {
    return 'That folder holds keys or the records of a version control, so it cannot be a project.';
  }
  return null;
}

/** A path inside the project, as a model writes it (with either slash, and a slash at the end of a folder), as the names that it goes through; none is the folder itself. */
export function parseRelative(
  path: string,
): { ok: true; segments: string[] } | { ok: false; message: string } {
  const refused = {
    ok: false as const,
    message:
      'Give a path inside the project folder, such as src\\main.ts, with no drive and no "..".',
  };
  if (path === '' || path === '.') return { ok: true, segments: [] };
  if (path.length > MAX_PROJECT_PATH) return refused;
  const segments = path.replace(/[\\/]$/, '').split(/[\\/]/);
  return segments.every(isSafeName) ? { ok: true, segments } : refused;
}

/** The names of files that hold keys, passwords or tokens: they are not listed, searched or read. A code file that is called `credentials.ts` is code and is read. */
const SECRET_NAMES: readonly RegExp[] = [
  /^\.env(?:$|\.)/,
  /\.env$/,
  /^\.(?:envrc|dev\.vars|npmrc|pypirc|netrc|git-credentials|htpasswd|yarnrc|yarnrc\.yml|dockercfg)$/,
  /^(?:_netrc|shadow|gradle\.properties|nuget\.config|local\.settings\.json|wp-config\.php|database\.yml|master\.key)$/,
  /\.(?:pem|key|p12|pfx|p8|jks|keystore|kdbx|ppk|keytab|ovpn|rdp|asc|gpg|pgp|mobileprovision|secret|secrets)$/,
  /\.tfstate(?:\.|$)/,
  /\.tfvars(?:\.json)?$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/,
  /^appsettings.*\.json$/,
  /^(?:secrets?|credentials?)$/,
  /(?:secret|credential)s?[^.]*\.(?:json|ya?ml|ini|toml|properties|xml|txt|cfg|conf|csv)$/,
  /service[-_.]?account.*\.json$/,
  /^(?:auth|token)\.json$/,
  /^(?:\.pgpass|pgpass\.conf|\.s3cfg|\.boto|\.sentryclirc|\.terraformrc|terraform\.rc|\.vault-token)$/,
  /(?:^|\.)kubeconfig$/,
  /\.credentials$/,
];

export function isSecretName(name: string): boolean {
  const lower = name.toLowerCase();
  return SECRET_NAMES.some((pattern) => pattern.test(lower));
}

/** The files that Beekeeper makes while it changes a file of the project. One that is left behind holds text as it was before, so it is not listed, searched or read. */
export function isScratchName(name: string): boolean {
  return /^\.bk-(?:write|old)-[\w-]+\.tmp$/i.test(name);
}

/** The folders that are not listed, searched or read: what a version control keeps (it may keep tokens), what is installed or built, and where tools keep keys. */
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'bower_components',
  'vendor',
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
  'obj',
  'target',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.terraform',
  '.ssh',
  '.aws',
  '.azure',
  '.gnupg',
  '.kube',
  '.docker',
  '.gcloud',
]);

export const isSkippedFolder = (name: string): boolean => SKIPPED_FOLDERS.has(name.toLowerCase());

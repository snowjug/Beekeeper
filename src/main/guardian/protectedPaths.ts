import { win32 } from 'node:path';

export interface ProtectedPathsInput {
  /** Beekeeper's own data: settings, keys, history, the audit log. */
  userData: string;
  /** Where the app itself is installed. */
  appRoot: string;
  env: Readonly<Record<string, string | undefined>>;
}

/** Windows itself, installed programs and per-user application data. */
const SYSTEM_VARIABLES = [
  'SystemRoot',
  'windir',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'ProgramData',
  'APPDATA',
  'LOCALAPPDATA',
] as const;

/** Folders of the user profile where tools keep keys and tokens. */
const CREDENTIAL_FOLDERS = [
  '.ssh',
  '.aws',
  '.azure',
  '.gnupg',
  '.kube',
  '.docker',
  '.config',
] as const;

function variable(env: ProtectedPathsInput['env'], name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted && value !== undefined && value !== '') return value;
  }
  return undefined;
}

/**
 * The places an agent may neither read nor change, whatever the autonomy level: Beekeeper's own data
 * (so an agent cannot edit its own settings, keys or audit log), the app, Windows, installed programs,
 * application data and the folders where credentials live. Windows paths only; a value that is not an
 * absolute path is ignored.
 */
export function protectedPaths(input: ProtectedPathsInput): string[] {
  const candidates = [input.userData, input.appRoot];
  for (const name of SYSTEM_VARIABLES) {
    const value = variable(input.env, name);
    if (value !== undefined) candidates.push(value);
  }
  const home = variable(input.env, 'USERPROFILE');
  if (home !== undefined && win32.isAbsolute(home)) {
    for (const folder of CREDENTIAL_FOLDERS) candidates.push(win32.join(home, folder));
  }
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const candidate of candidates) {
    if (!win32.isAbsolute(candidate)) continue;
    const root = win32.resolve(candidate);
    const key = root.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push(root);
  }
  return roots;
}

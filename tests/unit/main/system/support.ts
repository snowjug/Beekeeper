import { win32 } from 'node:path';
import type { ExecFileFn, ExecFileOptions, ExecFileResult } from '@main/system/exec';
import type {
  PowerShellRunOptions,
  PowerShellRunner,
  PowerShellScript,
  ScriptArgs,
} from '@main/system/powershell';
import type { DriveKind } from '@main/system/drives';
import { fingerprintOf, NOT_A_FILE, type DirEntry, type SystemFs } from '@main/system/systemFs';
import type { InstalledApp } from '@main/system/types';
import { normalizeAppName } from '@main/system/appAliases';

export interface ExecCall {
  file: string;
  args: readonly string[];
  options: ExecFileOptions | undefined;
}

type ExecHandler = (call: ExecCall) => ExecFileResult | Promise<ExecFileResult>;

/** An ExecFileFn that records its calls and answers through `handler` (default: empty output). */
export function fakeExec(handler: ExecHandler = () => ({ stdout: '', stderr: '' })): {
  exec: ExecFileFn;
  calls: ExecCall[];
} {
  const calls: ExecCall[] = [];
  const exec: ExecFileFn = async (file, args, options) => {
    const call = { file, args, options };
    calls.push(call);
    return await handler(call);
  };
  return { exec, calls };
}

export interface RunnerCall {
  script: PowerShellScript;
  args: ScriptArgs;
  options: PowerShellRunOptions;
}

/** A PowerShellRunner that records its calls and returns whatever `handler` produces (or throws). */
export function fakeRunner(handler: (call: RunnerCall) => unknown): {
  runner: PowerShellRunner;
  calls: RunnerCall[];
} {
  const calls: RunnerCall[] = [];
  const runner: PowerShellRunner = {
    async run(script, args = {}, options = {}) {
      const call = { script, args, options };
      calls.push(call);
      return await Promise.resolve(handler(call));
    },
  };
  return { runner, calls };
}

export function successReply(data: unknown): string {
  return JSON.stringify({ ok: true, data });
}

export function failureReply(code: string, message: string): string {
  return JSON.stringify({ ok: false, code, message });
}

/** Error shaped like the ones child_process rejects with. */
export function childProcessError(
  fields: { code?: string | number; killed?: boolean; stderr?: string; stdout?: string },
  message = 'Command failed',
): Error {
  return Object.assign(new Error(message), fields);
}

// ---------------------------------------------------------------------------
// In-memory filesystem
// ---------------------------------------------------------------------------

export interface MemoryFs extends SystemFs {
  files: Map<string, Uint8Array>;
  dirs: Set<string>;
  /** Every path that `kind` was asked about, in order. */
  looked: string[];
  /** The paths that were looked at from inside a link: nothing is to be looked at through one. */
  through: string[];
  /** Every root that `driveKind` was asked about, in order. */
  drivesAsked: string[];
}

function key(path: string): string {
  return win32
    .normalize(path)
    .replace(/[\\/]+$/, '')
    .toLowerCase();
}

/**
 * Builds a filesystem from absolute file paths; their parent folders exist implicitly. A path in `links` is a link (a
 * symbolic link or a junction): `kind` says so, and a path inside it is recorded in `through` and is nowhere. Every
 * drive is a drive of this PC unless `drives` says what it is ("X:": "remote").
 */
export function createMemoryFs(
  filePaths: readonly string[] = [],
  options: {
    unreadable?: readonly string[];
    links?: readonly string[];
    drives?: Readonly<Record<string, DriveKind>>;
  } = {},
): MemoryFs {
  const names = new Map<string, string>();
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const unreadable = new Set((options.unreadable ?? []).map(key));
  const links = new Set((options.links ?? []).map(key));
  const driveOf = (path: string): string => path.slice(0, 2).toLowerCase();
  const kinds = new Map(
    Object.entries(options.drives ?? {}).map(([drive, kind]) => [driveOf(drive), kind] as const),
  );
  const looked: string[] = [];
  const through: string[] = [];
  const drivesAsked: string[] = [];

  const addDirectory = (path: string): void => {
    let current = win32.normalize(path).replace(/[\\/]+$/, '');
    while (current !== '' && !dirs.has(key(current))) {
      dirs.add(key(current));
      names.set(key(current), current);
      const parent = win32.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  };
  for (const path of filePaths) {
    files.set(key(path), new Uint8Array());
    names.set(key(path), path);
    addDirectory(win32.dirname(path));
  }
  for (const link of options.links ?? []) addDirectory(win32.dirname(link));
  const insideLink = (here: string): boolean =>
    [...links].some((link) => here.startsWith(`${link}\\`));

  return {
    files,
    dirs,
    looked,
    through,
    drivesAsked,
    driveKind(root) {
      drivesAsked.push(root);
      return Promise.resolve(kinds.get(driveOf(root)) ?? 'local');
    },
    kind(path) {
      looked.push(path);
      const here = key(path);
      if (insideLink(here)) {
        through.push(path);
        return Promise.resolve(null);
      }
      if (links.has(here)) return Promise.resolve('link');
      if (files.has(here)) return Promise.resolve('file');
      return Promise.resolve(dirs.has(here) ? 'folder' : null);
    },
    readdir(path) {
      const directory = key(path);
      // Reading a folder follows a link, as it follows nothing else: that is looking through it.
      if (insideLink(directory) || links.has(directory)) through.push(path);
      if (unreadable.has(directory) || !dirs.has(directory)) {
        return Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      }
      const entries: DirEntry[] = [];
      for (const [candidate, name] of names) {
        if (candidate === directory || key(win32.dirname(name)) !== directory) continue;
        entries.push({
          name: win32.basename(name),
          isDirectory: dirs.has(candidate),
          isFile: files.has(candidate),
        });
      }
      return Promise.resolve(entries);
    },
    exists: (path) => Promise.resolve(files.has(key(path)) || dirs.has(key(path))),
    mkdir(path) {
      addDirectory(path);
      return Promise.resolve();
    },
    writeNewFile(path, data) {
      if (files.has(key(path))) {
        return Promise.reject(Object.assign(new Error('EEXIST'), { code: 'EEXIST' }));
      }
      addDirectory(win32.dirname(path));
      files.set(key(path), data);
      names.set(key(path), path);
      return Promise.resolve();
    },
    remove(path) {
      files.delete(key(path));
      names.delete(key(path));
      return Promise.resolve();
    },
    fingerprint(path) {
      const here = key(path);
      if (insideLink(here) || links.has(here)) return Promise.resolve(NOT_A_FILE);
      const data = files.get(here);
      if (data !== undefined) return Promise.resolve(fingerprintOf(data));
      return Promise.resolve(dirs.has(here) ? NOT_A_FILE : null);
    },
    /** Looks and deletes through the methods of the object, so that a test that makes either of them fail is heard. */
    async removeWhileHolding(path, held) {
      const found = await this.fingerprint(path);
      if (found === null) return 'gone';
      if (found !== held) return 'changed';
      await this.remove(path);
      return 'removed';
    },
    fingerprintPartOf(path, whole) {
      const here = key(path);
      if (insideLink(here) || links.has(here)) return Promise.resolve(null);
      const data = files.get(here);
      if (data === undefined) return Promise.resolve(null);
      const begins = data.length <= whole.length && data.every((byte, at) => byte === whole[at]);
      return Promise.resolve(begins ? fingerprintOf(data) : null);
    },
  };
}

export function app(
  name: string,
  kind: InstalledApp['kind'] = 'shortcut',
  target = `C:\\Programs\\${name}.lnk`,
): InstalledApp {
  return { name, key: normalizeAppName(name), kind, target };
}

export const silent = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** The programs that Windows can have taken away, where they are on a PC that has them (the home of Windows is C:\Windows). */
export const REMOVABLE_PROGRAMS: readonly string[] = [
  'C:\\Windows\\System32\\notepad.exe',
  'C:\\Windows\\System32\\mspaint.exe',
  'C:\\Windows\\System32\\SnippingTool.exe',
];

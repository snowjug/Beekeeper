/**
 * Windows PowerShell 5.1, the shell that the app runs its helper scripts with, and the program that asks it whether a script
 * parses. Nothing here is Windows only: the program is also run by PowerShell 7 in the unit tests of the checks.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSystemPaths } from '@main/system/exec';

/** `powershell.exe` as the app finds it (in the system folder), and never by a name that a folder in the way could answer to. */
export const WINDOWS_POWERSHELL = resolveSystemPaths(process.env).powershell;

/** What the app starts it with, less the script. `-ExecutionPolicy Bypass` is what lets a script file run at all on a PC. */
export const WINDOWS_POWERSHELL_FLAGS = [
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy',
  'Bypass',
] as const;

/** A folder for the temporary files of the shell (it compiles C# into some), so that they are removed after. */
export function windowsPrivateEnv(folder: string): NodeJS.ProcessEnv {
  const temp = join(folder, 'temp');
  mkdirSync(temp, { recursive: true });
  return { TEMP: temp, TMP: temp };
}

/**
 * ASCII only: Windows PowerShell 5.1 reads a script file without a byte order mark in the code page of the PC. It says per
 * script what the parser of the shell found; the words of a message are made ASCII (a `?` for what is not), so that nothing
 * depends on the code page of the console.
 */
const PARSE_DRIVER = [
  'param([string]$Folder)',
  "$ErrorActionPreference = 'Stop'",
  "foreach ($file in (Get-ChildItem -LiteralPath $Folder -Filter '*.ps1')) {",
  '  $tokens = $null',
  '  $errors = $null',
  '  [void][System.Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors)',
  "  Write-Output ('FILE' + [char]9 + $file.Name)",
  '  foreach ($one in $errors) {',
  "    $said = [System.Text.RegularExpressions.Regex]::Replace([string]$one.Message, '[^\\x20-\\x7E]', '?')",
  "    Write-Output ('ERROR' + [char]9 + $one.Extent.StartLineNumber + ':' + $one.Extent.StartColumnNumber + ' ' + $said)",
  '  }',
  '}',
].join('\n');

export interface ParsedScript {
  file: string;
  /** `line:column message` for every error that the parser found; none when the script parses. */
  errors: string[];
}

export interface ParseScriptsOptions {
  /** `powershell.exe`, or `pwsh`. */
  executable: string;
  /** What goes before `-File`. */
  flags: readonly string[];
  /** The folder with the `.ps1` files to parse (not its subfolders). */
  folder: string;
  /** What to add to the environment. */
  env?: NodeJS.ProcessEnv;
}

/** Parses every `.ps1` of a folder with the parser of the shell, and says what it found, by file name. Throws when it cannot. */
export function parseScripts(options: ParseScriptsOptions): ParsedScript[] {
  const work = mkdtempSync(join(tmpdir(), 'beekeeper-verify-parse-'));
  try {
    const driver = join(work, 'parse.ps1');
    writeFileSync(driver, PARSE_DRIVER, 'utf8');
    const done = spawnSync(
      options.executable,
      [...options.flags, '-File', driver, options.folder],
      { encoding: 'utf8', timeout: 120_000, env: { ...process.env, ...options.env } },
    );
    if (done.status !== 0) {
      const why = done.error === undefined ? '' : `${done.error.message} `;
      throw new Error(
        `PowerShell ended with ${String(done.status)}: ${why}${done.stderr}${done.stdout}`,
      );
    }
    const parsed: ParsedScript[] = [];
    for (const line of done.stdout.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const [kind, text = ''] = line.split('\t');
      if (kind === 'FILE') parsed.push({ file: text, errors: [] });
      else if (kind === 'ERROR') parsed.at(-1)?.errors.push(text);
    }
    return parsed.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

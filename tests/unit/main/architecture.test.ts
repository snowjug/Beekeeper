/**
 * Architecture rules of the agent layer. Everything an agent does to the computer goes through the
 * Guardian gate, so the modules that decide and plan must not reach the computer themselves:
 *
 * - `src/main/guardian`, `src/main/hive` and `src/main/ai` hold logic only. Electron, child processes and
 *   native bindings are handed in by `app.ts` (or a thin adapter), never imported.
 * - `src/main/guardian` and `src/main/hive` may not import an input or capture adapter (`system`,
 *   `capture`, `circle`, `studio`, `dictation`, `wake`, `speech`, `windows`) or the composition root. A tool
 *   that needs one is an adapter outside these folders, injected through a port and called through the gate.
 *
 * The checker is tested on sample code first, so that a pass on the real tree means something.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, relative, resolve, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..', '..', '..');

const LOGIC_FOLDERS = ['src/main/guardian', 'src/main/hive', 'src/main/ai'] as const;
const NO_ADAPTER_FOLDERS = ['src/main/guardian', 'src/main/hive'] as const;
const ADAPTER_FOLDERS = [
  'src/main/system',
  'src/main/capture',
  'src/main/circle',
  'src/main/studio',
  'src/main/dictation',
  'src/main/wake',
  'src/main/speech',
  'src/main/windows',
  'src/main/doctor',
  'src/main/app',
  'src/main/index',
] as const;
const FORBIDDEN_PACKAGES = ['electron', 'child_process', 'koffi'] as const;
const ALIASES: ReadonlyArray<readonly [string, string]> = [
  ['@main/', 'src/main/'],
  ['@shared/', 'src/shared/'],
  ['@renderer/', 'src/renderer/'],
];

type Rule = 'electron-free' | 'no-adapters';

interface Violation {
  file: string;
  specifier: string;
  rule: Rule;
}

/** Drops comments that stand on their own lines, so a commented-out import is not an import. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** Every module a source imports, re-exports, requires or loads dynamically. */
function importsOf(source: string): string[] {
  const text = withoutComments(source);
  const patterns = [
    /\bimport\s+(?:type\s+)?[\w\s{},*$]+?\s+from\s+['"]([^'"]+)['"]/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\})(?:\s+as\s+\w+)?\s+from\s+['"]([^'"]+)['"]/g,
    /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  const found = new Set<string>();
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      if (match[1] !== undefined) found.add(match[1]);
    }
  }
  return [...found];
}

function isUnder(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

/** Project-relative path of a relative or aliased import; null for a package. */
function resolveSpecifier(specifier: string, file: string): string | null {
  if (specifier.startsWith('.')) return posix.normalize(posix.join(posix.dirname(file), specifier));
  for (const [alias, target] of ALIASES) {
    if (specifier.startsWith(alias)) return `${target}${specifier.slice(alias.length)}`;
  }
  return null;
}

/** `file` is project-relative with forward slashes. */
function violationsIn(file: string, source: string): Violation[] {
  const logic = LOGIC_FOLDERS.some((folder) => isUnder(file, folder));
  const noAdapters = NO_ADAPTER_FOLDERS.some((folder) => isUnder(file, folder));
  const found: Violation[] = [];
  for (const specifier of importsOf(source)) {
    const bare = specifier.startsWith('node:') ? specifier.slice('node:'.length) : specifier;
    if (logic && FORBIDDEN_PACKAGES.some((pkg) => bare === pkg || bare.startsWith(`${pkg}/`))) {
      found.push({ file, specifier, rule: 'electron-free' });
    }
    const target = resolveSpecifier(specifier, file);
    if (noAdapters && target !== null && ADAPTER_FOLDERS.some((dir) => isUnder(target, dir))) {
      found.push({ file, specifier, rule: 'no-adapters' });
    }
  }
  return found;
}

function walk(dir: string, into: string[]): void {
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch (error) {
    // A folder that does not exist yet (Hive modules arrive with the planner) has nothing to check.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const name of names) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, into);
    else if (/\.tsx?$/.test(name)) into.push(full);
  }
}

function sourceFiles(root: string, folders: readonly string[] = LOGIC_FOLDERS): string[] {
  const files: string[] = [];
  for (const folder of folders) walk(join(root, folder), files);
  return files;
}

function scan(root: string): Violation[] {
  return sourceFiles(root).flatMap((full) =>
    violationsIn(relative(root, full).split(sep).join('/'), readFileSync(full, 'utf8')),
  );
}

function describeAll(violations: readonly Violation[]): string[] {
  return violations.map((v) => `${v.file} imports "${v.specifier}" (${v.rule})`);
}

const HIVE = 'src/main/hive/planner.ts';
const GATE = 'src/main/guardian/gate.ts';
const AI = 'src/main/ai/provider.ts';

describe('the import checker', () => {
  it('sees every way a module can be pulled in', () => {
    const source = [
      "import { app } from 'electron';",
      "import type { Foo } from '../system/types';",
      "import '../capture/screen';",
      "export * from '../windows/manager';",
      "export { a, b as c } from '../circle/windowController';",
      "const cp = require('node:child_process');",
      "const later = await import('../system/inputInjector');",
      'import {',
      '  one,',
      '  two,',
      "} from 'koffi';",
    ].join('\n');
    expect(importsOf(source).sort()).toEqual(
      [
        'electron',
        '../system/types',
        '../capture/screen',
        '../windows/manager',
        '../circle/windowController',
        'node:child_process',
        '../system/inputInjector',
        'koffi',
      ].sort(),
    );
  });

  it('ignores imports that are only written in comments', () => {
    const source = [
      "// import { app } from 'electron';",
      '/*',
      " * import { send } from '../system/inputInjector';",
      ' */',
      "import { ok } from '@shared/guardian/actions';",
    ].join('\n');
    expect(importsOf(source)).toEqual(['@shared/guardian/actions']);
  });

  it('flags Electron, child processes and koffi in every logic folder, however they are named', () => {
    for (const file of [HIVE, GATE, AI]) {
      for (const specifier of [
        'electron',
        'electron/main',
        'child_process',
        'node:child_process',
        'koffi',
      ]) {
        expect(violationsIn(file, `import x from '${specifier}';`), `${file} ${specifier}`).toEqual(
          [{ file, specifier, rule: 'electron-free' }],
        );
      }
    }
  });

  it('flags a Hive or Guardian module that imports an input or capture adapter, by path or by alias', () => {
    for (const file of [HIVE, GATE]) {
      for (const specifier of [
        '../system/inputInjector',
        '../capture/screen',
        '../../main/system/win32',
        '@main/system/powershell',
        '@main/capture/gdi',
        '../windows/manager',
        '../app',
      ]) {
        expect(violationsIn(file, `import { x } from '${specifier}';`), specifier).toEqual([
          { file, specifier, rule: 'no-adapters' },
        ]);
      }
    }
  });

  it('flags both rules at once for a module that breaks both', () => {
    expect(
      describeAll(
        violationsIn(
          HIVE,
          "import { app } from 'electron';\nimport { sendInput } from '../system/inputInjector';",
        ),
      ),
    ).toEqual([
      'src/main/hive/planner.ts imports "electron" (electron-free)',
      'src/main/hive/planner.ts imports "../system/inputInjector" (no-adapters)',
    ]);
  });

  it('lets the ordinary imports of a logic module through', () => {
    const source = [
      "import { z } from 'zod';",
      "import { randomBytes } from 'node:crypto';",
      "import type { ConfirmRequest } from '../commands/types';",
      "import { decide } from './policy';",
      "import { silentLogger } from '@shared/logger';",
      "import type { IpcRouter } from '../ipc/router';",
      "import { systemsThinking } from '../systems/notes';",
    ].join('\n');
    expect(violationsIn(HIVE, source)).toEqual([]);
    expect(violationsIn(GATE, source)).toEqual([]);
  });

  it('does not apply the adapter rule to the folders that are allowed to use adapters', () => {
    const source = "import { app } from 'electron';\nimport { x } from '../system/win32';";
    expect(violationsIn('src/main/system/shell.ts', source)).toEqual([]);
    expect(violationsIn('src/main/app.ts', source)).toEqual([]);
    expect(violationsIn('src/renderer/assistant/App.tsx', source)).toEqual([]);
  });

  it('lets the AI providers import adapter-free code, and stops them importing Electron', () => {
    expect(violationsIn(AI, "import { x } from '../system/types';")).toEqual([]);
    expect(violationsIn(AI, "import { net } from 'electron';")).toEqual([
      { file: AI, specifier: 'electron', rule: 'electron-free' },
    ]);
  });
});

describe('the scan of a source tree', () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function tree(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'beekeeper-architecture-'));
    made.push(root);
    for (const [name, text] of Object.entries(files)) {
      const full = join(root, name);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, text);
    }
    return root;
  }

  it('finds a violation in a nested file of a Hive module, and only there', () => {
    const root = tree({
      'src/main/hive/ok.ts': "import { decide } from '../guardian/policy';\nexport const a = 1;\n",
      'src/main/hive/drive/clicker.ts':
        "import { sendClick } from '../../system/inputInjector';\nexport const b = sendClick;\n",
      'src/main/guardian/clean.ts': "import { z } from 'zod';\nexport const c = z;\n",
      'src/main/guardian/leaky.ts':
        "import { screen } from 'electron';\nexport const d = screen;\n",
      'src/main/ai/provider.ts':
        "const cp = require('node:child_process');\nexport const e = cp;\n",
      // Outside the folders that are checked: may do what it likes.
      'src/main/system/shell.ts': "import { shell } from 'electron';\nexport const f = shell;\n",
      'src/main/hive/notes.md': "import { shell } from 'electron';\n",
    });
    expect(describeAll(scan(root)).sort()).toEqual([
      'src/main/ai/provider.ts imports "node:child_process" (electron-free)',
      'src/main/guardian/leaky.ts imports "electron" (electron-free)',
      'src/main/hive/drive/clicker.ts imports "../../system/inputInjector" (no-adapters)',
    ]);
  });

  it('finds nothing in a clean tree, and does not mind a folder that does not exist yet', () => {
    const root = tree({ 'src/main/guardian/clean.ts': "import { z } from 'zod';\n" });
    expect(scan(root)).toEqual([]);
    expect(sourceFiles(root)).toHaveLength(1);
  });
});

describe('the agent layer of this repository', () => {
  it('has the folders the rules are about, so a pass is not an empty scan', () => {
    const guardian = sourceFiles(ROOT, ['src/main/guardian']);
    const ai = sourceFiles(ROOT, ['src/main/ai']);
    expect(guardian.length).toBeGreaterThanOrEqual(15);
    expect(ai.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps Guardian, Hive and the AI providers free of Electron, child processes, native bindings and adapters', () => {
    expect(describeAll(scan(ROOT))).toEqual([]);
  });
});

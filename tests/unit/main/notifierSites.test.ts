/**
 * Every notice of the PC that Beekeeper makes is made by `src/main/notifier.electron.ts` and sent through `notifier.notify({ kind })` (R19): a mode that asks for quiet (focus mode, TO-16) can only hold back the
 * notices that arrive by themselves if no place makes one on its own. The checker is tested on sample code first, so that a pass on the real tree means something.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..', '..', '..');
const THE_ONE = 'src/main/notifier.electron.ts';

/** Drops comments, so that a notice that is only written about in a comment is no notice. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

const MAKES_ONE = [
  /\bnew\s+(?:\w+\.)?Notification\s*\(/,
  // Whoever imports the class of the notices of the PC can make one, and so is held to the same place.
  /\bimport\s*\{[^}]*\bNotification\b[^}]*\}\s*from\s*['"]electron['"]/,
  /\{[^}]*\bNotification\b[^}]*\}\s*=\s*require\(\s*['"]electron['"]\s*\)/,
];

/** Whether the code makes a notice of the PC itself, or takes in what is needed to make one. */
export function makesANotice(source: string): boolean {
  const code = withoutComments(source);
  return MAKES_ONE.some((pattern) => pattern.test(code));
}

function sourcesUnder(folder: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(folder)) {
    const path = join(folder, entry);
    if (statSync(path).isDirectory()) found.push(...sourcesUnder(path));
    else if (/\.tsx?$/.test(entry)) found.push(path);
  }
  return found;
}

describe('the checker of the places that make a notice', () => {
  it('sees a notice that is made, with or without a namespace, and not one that is only written about', () => {
    expect(makesANotice("new Notification({ title: 'a', body: 'b' }).show();")).toBe(true);
    expect(makesANotice('const n = new  Notification ({ title });')).toBe(true);
    expect(makesANotice('const n = new electron.Notification({ title });')).toBe(true);
    expect(makesANotice('// new Notification({ title })')).toBe(false);
    expect(makesANotice('/* new Notification({ title }) */ const a = 1;')).toBe(false);
    expect(makesANotice("const text = 'a Notification is shown'; notify({ title });")).toBe(false);
    expect(makesANotice('if (Notification.isSupported()) show();')).toBe(false);
  });

  it('sees the class of the notices being taken in from Electron, however it is written, and not the other things of Electron', () => {
    expect(makesANotice("import { app, Notification } from 'electron';")).toBe(true);
    expect(makesANotice('import { Notification as PcNotice } from "electron";')).toBe(true);
    expect(makesANotice("import {\n  app,\n  Notification,\n  shell,\n} from 'electron';")).toBe(
      true,
    );
    expect(makesANotice("const { app, Notification } = require('electron');")).toBe(true);
    expect(makesANotice("import { app, shell } from 'electron';")).toBe(false);
    expect(makesANotice("// import { Notification } from 'electron';")).toBe(false);
    expect(makesANotice("import type { Notifier } from '../notifier';")).toBe(false);
  });
});

describe('the notices of the PC', () => {
  it('are made in one place, notifier.electron.ts, and nowhere else in the main process: the others send them through the notifier, with a kind', () => {
    const offenders = sourcesUnder(join(ROOT, 'src', 'main'))
      .map((path) => relative(ROOT, path).split(sep).join('/'))
      .filter((path) => path !== THE_ONE)
      .filter((path) => makesANotice(readFileSync(join(ROOT, path), 'utf8')));
    expect(
      offenders,
      'These files make a notice of their own. Send it through the notifier instead: notifier.notify({ title, body, kind }) with kind "informational", "own" or "essential" (see src/main/notifier.ts), so that focus mode can hold back the ones that arrive by themselves.',
    ).toEqual([]);
  });

  it('are made in notifier.electron.ts, which is where the test looks', () => {
    expect(makesANotice(readFileSync(join(ROOT, THE_ONE), 'utf8'))).toBe(true);
  });
});

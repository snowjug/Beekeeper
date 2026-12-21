/**
 * `app.ts` is where the smart clipboard history (TO-04) meets the PC, and it is not run by any test: so what it must do is read from the file as it is, and a line that is taken out stops the test.
 * What each part does when it is told is tested where the part is (`history.test.ts`, `compose.test.ts`, `ipc.test.ts`, `src/main/system` for the adapters).
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const APP = join(resolve(__dirname, '..', '..', '..', '..', '..', '..'), 'src/main/app.ts');
const app = ts.createSourceFile(APP, readFileSync(APP, 'utf8'), ts.ScriptTarget.Latest, true);

function everyNode(node: ts.Node): ts.Node[] {
  return [node, ...node.getChildren(app).flatMap(everyNode)];
}

function callsOf(callee: string): ts.CallExpression[] {
  return everyNode(app).filter(
    (node): node is ts.CallExpression =>
      ts.isCallExpression(node) && node.expression.getText(app) === callee,
  );
}

/** Whether a node is inside an argument of a call of this function. */
function within(node: ts.Node, callee: string): boolean {
  for (let up: ts.Node | undefined = node.parent; up !== undefined; up = up.parent) {
    if (ts.isCallExpression(up) && up.expression.getText(app) === callee) return true;
  }
  return false;
}

/** What each property of an object is given, as it is written. */
function properties(object: ts.ObjectLiteralExpression): Record<string, string> {
  return Object.fromEntries(
    object.properties
      .filter(ts.isPropertyAssignment)
      .map((property) => [property.name.getText(app), property.initializer.getText(app)]),
  );
}

function clipboardDeps(): ts.ObjectLiteralExpression {
  const calls = callsOf('createHiveTools');
  expect(calls).toHaveLength(1);
  const options = calls[0]?.arguments[0];
  if (options === undefined || !ts.isObjectLiteralExpression(options)) {
    throw new Error('createHiveTools is not given an object');
  }
  const clipboard = options.properties
    .filter(ts.isPropertyAssignment)
    .find((property) => property.name.getText(app) === 'clipboard')?.initializer;
  if (clipboard === undefined || !ts.isObjectLiteralExpression(clipboard)) {
    throw new Error('the clipboard history is not given its ports');
  }
  return clipboard;
}

describe('app.ts and the clipboard history', () => {
  it('gives it the real ports of the PC, its own process, and the private session', () => {
    const given = properties(clipboardDeps());
    expect(given['probe']).toBe('createLazyClipboardProbe()');
    expect(given['text']).toBe('createElectronClipboardText()');
    expect(given['selfPid']).toBe('process.pid');
    expect(given['isPrivate']).toBe('() => privateSession.isOn()');
    expect(given['foreground']).toMatch(/^createClipboardForeground\(\s*createLazyWindowProbe\(/);
    // What is kept over a restart is sealed with a key that Windows seals for this user, in a folder of the user data.
    expect(given['storage']).toMatch(/^createSealedStorage\(/);
    expect(given['storage']).toContain("join(paths.userData, 'clipboard')");
    expect(given['storage']).toContain('cipher: createMemoryCipher(safeStorage)');
    // The timer never keeps the program alive.
    expect(given['every']).toContain('.unref()');
  });

  it('is told when a switch of the tools turns, and when a private session starts or ends', () => {
    const refreshes = callsOf('hiveTools.refresh');
    expect(refreshes.filter((call) => within(call, 'settings.onChange'))).toHaveLength(1);
    expect(refreshes.filter((call) => within(call, 'privateSession.onChange'))).toHaveLength(1);
    // And once at the start, for a history that was left on in an earlier session.
    expect(
      refreshes.filter(
        (call) => !within(call, 'settings.onChange') && !within(call, 'privateSession.onChange'),
      ),
    ).toHaveLength(1);
  });

  it('stops with the program', () => {
    const disposals = callsOf('hiveTools.dispose');
    expect(disposals).toHaveLength(1);
    expect(disposals.every((call) => within(call, 'app.on'))).toBe(true);
  });

  it('puts its channels on the router that every window talks to', () => {
    const handling = callsOf('hiveTools.handle');
    expect(handling).toHaveLength(1);
    expect(handling[0]?.arguments.map((argument) => argument.getText(app))).toEqual(['router']);
  });
});

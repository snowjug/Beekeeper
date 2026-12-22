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

function toolsDeps(name: string): ts.ObjectLiteralExpression {
  const calls = callsOf('createHiveTools');
  expect(calls).toHaveLength(1);
  const options = calls[0]?.arguments[0];
  if (options === undefined || !ts.isObjectLiteralExpression(options)) {
    throw new Error('createHiveTools is not given an object');
  }
  const deps = options.properties
    .filter(ts.isPropertyAssignment)
    .find((property) => property.name.getText(app) === name)?.initializer;
  if (deps === undefined || !ts.isObjectLiteralExpression(deps)) {
    throw new Error(`the everyday tools are not given the ports of ${name}`);
  }
  return deps;
}

const clipboardDeps = (): ts.ObjectLiteralExpression => toolsDeps('clipboard');

describe('app.ts and the clipboard history', () => {
  it('gives it the real ports of the PC, its own process, and the private session', () => {
    const given = properties(clipboardDeps());
    expect(given['probe']).toBe('createLazyClipboardProbe()');
    expect(given['text']).toBe('createElectronClipboardText()');
    expect(given['selfPid']).toBe('process.pid');
    expect(given['isPrivate']).toBe('() => privateSession.isOn()');
    expect(clipboardDeps().properties.map((property) => property.name?.getText(app))).toContain(
      'programsOf',
    );
    expect(given['foreground']).toMatch(/^createClipboardForeground\(/);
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

  it('is told when read-only mode or the permission to use files turns as well, so that what is being done is ended at once', () => {
    const [told] = callsOf('hiveTools.refresh').filter((call) => within(call, 'settings.onChange'));
    let condition: string | null = null;
    for (let up: ts.Node | undefined = told?.parent; up !== undefined; up = up.parent) {
      if (ts.isIfStatement(up)) {
        condition = up.expression.getText(app);
        break;
      }
    }
    expect(condition).toContain('next.tools');
    expect(condition).toContain('next.guardian.readOnly !== previous.guardian.readOnly');
    expect(condition).toContain('next.guardian.fileAccess !== previous.guardian.fileAccess');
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

describe('app.ts and pasting into other apps (c-wire 182015 F2)', () => {
  it('gives the engine the windows, keys and rules of this PC, and holds the bar while a selection is copied', () => {
    const given = properties(toolsDeps('transfer'));
    expect(given['pasteKeys']).toBe('(guard) => pasteTarget.pasteKeys(guard)');
    expect(given['copyKeys']).toBe('(guard) => pasteTarget.copyKeys(guard)');
    expect(given['holdBar']).toBe('() => assistant.holdBlur()');
    expect(given['programsOfName']).toBe('programsOfKnownApp');
    expect(given['mayPaste']).toMatch(/^pasteRules\(/);
    expect(given['audit']).toMatch(/^transferAudit\(/);
    // The module that tells a window's class and elevation is loaded before the windows are listed.
    expect(given['windows']).toContain('await pasteTarget.ready();');
    expect(given['windows']).toContain('pasteTarget.classOf(window)');
    expect(given['windows']).toContain('pasteTarget.blocksInput(window)');
    expect(callsOf('createLazyPasteTarget')).toHaveLength(1);
  });
});

describe('app.ts and arranging windows', () => {
  it('gives it the probe that sees the windows, the placer that moves them, the monitors of Electron and its own process', () => {
    const given = properties(toolsDeps('windows'));
    expect(given['probe']).toBe('toolsWindowProbe');
    expect(given['placer']).toBe('windowPlacer');
    expect(given['monitors']).toBe('createElectronMonitors()');
    expect(given['selfPid']).toBe('process.pid');
  });

  it('asks which window is in front right before the bar is shown, and loads the native module at the start so that the answer need not wait for it', () => {
    const controllers = everyNode(app).filter(
      (node): node is ts.NewExpression =>
        ts.isNewExpression(node) && node.expression.getText(app) === 'AssistantController',
    );
    expect(controllers).toHaveLength(1);
    const options = controllers[0]?.arguments?.[0];
    if (options === undefined || !ts.isObjectLiteralExpression(options)) {
      throw new Error('the bar is not given an object');
    }
    // The program that was in front is noted right after, for the Queen (VI-12, builder extras): both before the bar takes the keys.
    expect(properties(options)['beforeShow']?.replace(/\s+/g, ' ')).toBe(
      '() => { noteForeground(); noteProgram(); }',
    );
    const assignments = everyNode(app).filter(
      (node): node is ts.BinaryExpression =>
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        node.left.getText(app) === 'noteForeground',
    );
    expect(assignments.map((node) => node.right.getText(app))).toEqual([
      '() => hiveTools.noteForeground()',
    ]);
    expect(callsOf('windowPlacer.warm')).toHaveLength(1);
  });

  it('shares the probe with the clipboard history, which asks which window is in front too', () => {
    expect(properties(toolsDeps('clipboard'))['foreground']).toBe(
      'createClipboardForeground(toolsWindowProbe)',
    );
    const probes = everyNode(app).filter(
      (node): node is ts.VariableDeclaration =>
        ts.isVariableDeclaration(node) && node.name.getText(app) === 'toolsWindowProbe',
    );
    expect(probes).toHaveLength(1);
    expect(probes[0]?.initializer?.getText(app)).toMatch(/^createLazyWindowProbe\(/);
  });
});

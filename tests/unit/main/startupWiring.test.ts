/**
 * `app.ts` is the one place where the shortcuts and the stores meet the events of Electron and of the settings, and it is not run by any test: so what it must do is read from the file as it is, and a line that is
 * taken out stops the test. What each part does when it is told is tested where the part is (`hotkeyManager.test.ts`, `sessionEnd.test.ts`).
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const APP = join(resolve(__dirname, '..', '..', '..'), 'src/main/app.ts');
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

describe('app.ts and the shortcuts', () => {
  // c-cor 112245 F3 [P1]: the settings could not be read when the shortcuts were registered, and nothing registered the saved ones when they could.
  it('makes the shortcuts what the settings say whenever the settings change, which is also when a file that could not be read is read', () => {
    const reconciling = callsOf('hotkeys.reconcile');
    expect(reconciling).toHaveLength(1);
    expect(reconciling.every((call) => within(call, 'settings.onChange'))).toBe(true);
  });

  it('registers them once at the start from the settings', () => {
    expect(callsOf('hotkeys.registerAll')).toHaveLength(1);
  });
});

/** What each property of an object is given, as it is written. */
function properties(object: ts.ObjectLiteralExpression): Record<string, string> {
  return Object.fromEntries(
    object.properties
      .filter(ts.isPropertyAssignment)
      .map((property) => [property.name.getText(app), property.initializer.getText(app)]),
  );
}

describe('app.ts and the end of the session', () => {
  // c-win 081847 F1 [P1]: Windows ends the session without `before-quit`, and what the stores still held back was lost.
  it('writes the stores out when Windows ends the session, with the function that the end of the program uses', () => {
    const calls = callsOf('flushWhenTheSessionEnds');
    expect(calls).toHaveLength(1);
    const options = calls[0]?.arguments[0];
    if (options === undefined || !ts.isObjectLiteralExpression(options)) {
      throw new Error('flushWhenTheSessionEnds is not given an object');
    }
    const given = properties(options);
    expect(given['flush']).toBe('flushStores');
    expect(given['windows']).toBe('() => BrowserWindow.getAllWindows()');
    // The end of the program writes them out with the same function.
    const atQuit = callsOf('flushStores').filter((call) => within(call, 'app.on'));
    expect(atQuit).toHaveLength(1);
  });

  it('writes each of the stores out in that one function and nowhere else', () => {
    /** The name of the variable whose value the node is part of, as `const flushStores = () => ...` has it. */
    const declaredIn = (node: ts.Node): string | null => {
      for (let up: ts.Node | undefined = node.parent; up !== undefined; up = up.parent) {
        if (ts.isVariableDeclaration(up)) return up.name.getText(app);
      }
      return null;
    };
    // `usageLeftover` is the file of its own for the counts that could not be written to `usage.json` (c-sec 192847 F2): the end of the program is when it is needed most.
    for (const store of [
      'settings',
      'historyStore',
      'notesStore',
      'timersStore',
      'usageStore',
      'usageLeftover',
      'phrasesStore',
      'schedulesStore',
      'triggersStore',
      'workspacesFile',
    ]) {
      const calls = callsOf(`${store}.flushSync`);
      expect(calls, store).toHaveLength(1);
      expect(calls[0] === undefined ? null : declaredIn(calls[0]), store).toBe('flushStores');
    }
  });
});

describe('app.ts and the count of what the models used', () => {
  // c-sec 192847 F2 [P1]: what could not be written to usage.json while a program held it was only in memory, and the end of the program lost it.
  it('gives the meter the file of its own for what could not be written to the file of the count', () => {
    const meters = everyNode(app).filter(
      (node): node is ts.NewExpression =>
        ts.isNewExpression(node) && node.expression.getText(app) === 'UsageMeter',
    );
    expect(meters).toHaveLength(1);
    const options = meters[0]?.arguments?.[0];
    if (options === undefined || !ts.isObjectLiteralExpression(options)) {
      throw new Error('UsageMeter is not given an object');
    }
    const given = properties(options);
    expect(given['store']).toBe('usageStore');
    expect(given['leftover']).toBe('usageLeftover');
  });
});

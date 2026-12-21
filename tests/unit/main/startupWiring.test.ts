/**
 * `app.ts` is the one place where the shortcuts meet the events of Electron and of the settings, and it is not run by any test: so what it must do is read from the file as it is, and a line that is
 * taken out stops the test. What each part does when it is told is tested where the part is (`hotkeyManager.test.ts`).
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

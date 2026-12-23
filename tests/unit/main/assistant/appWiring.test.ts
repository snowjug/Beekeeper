/**
 * `app.ts` tells the assistant service of the changes that it does not see by itself, and it is not run by any test: so what it must do is read from the file as it is, and a line that is taken out stops the
 * test. What the service does with what it is told is run by `assistantService.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const APP = join(resolve(__dirname, '..', '..', '..', '..'), 'src/main/app.ts');
const app = ts.createSourceFile(APP, readFileSync(APP, 'utf8'), ts.ScriptTarget.Latest, true);

function everyNode(node: ts.Node): ts.Node[] {
  return [node, ...node.getChildren(app).flatMap(everyNode)];
}

/** Whether a node is inside an argument of a call of this function. */
function within(node: ts.Node, callee: string): boolean {
  for (let up: ts.Node | undefined = node.parent; up !== undefined; up = up.parent) {
    if (ts.isCallExpression(up) && up.expression.getText(app) === callee) return true;
  }
  return false;
}

describe('app.ts tells the assistant service', () => {
  it('of every change of a task of the Queen, and tells the bar of the history when the service changes it (UX-15)', () => {
    const follows = everyNode(app).filter(
      (node): node is ts.CallExpression =>
        ts.isCallExpression(node) &&
        node.expression.getText(app) === 'queen.manager.onChange' &&
        node.arguments[0]?.getText(app) === 'assistantService.followTask',
    );
    expect(follows).toHaveLength(1);
    const [made] = everyNode(app).filter(
      (node): node is ts.NewExpression =>
        ts.isNewExpression(node) && node.expression.getText(app) === 'AssistantService',
    );
    const deps = made?.arguments?.[0];
    if (deps === undefined || !ts.isObjectLiteralExpression(deps)) {
      throw new Error('the assistant service is not made from an object');
    }
    const told = deps.properties
      .filter(ts.isPropertyAssignment)
      .find((property) => property.name.getText(app) === 'historyChanged');
    // The bar, which lists the requests, and the dashboard of Settings, which lists the newest.
    for (const role of ['assistant', 'settings']) {
      expect(told?.initializer.getText(app)).toContain(
        `windows.send('${role}', 'assistant:historyChanged', null)`,
      );
    }
  });

  // c-wire 165355 F1 (P1): the answer of an action that waits for a yes arrives after the request, so the service is told of it or "copy that" never has it.
  it('of what an agreed-to action came to, so that "copy that" means the answer that came after the yes', () => {
    const told = everyNode(app).filter(
      (node): node is ts.IfStatement =>
        ts.isIfStatement(node) &&
        within(node, 'createConfirmationService') &&
        node.thenStatement
          .getText(app)
          .includes('assistantService.noteSettled(event.confirmId, event.card)'),
    );
    expect(told.map((node) => node.expression.getText(app))).toEqual([
      "event.status === 'executed' && event.card !== undefined",
    ]);
  });

  // c-sec 024705 F1 (P1): a request that is under way is not saved to the history across a switch that was turned off and on again; the service cannot see that by itself (it reads the settings at its start and at its end).
  it('of every turn of "Save conversation history", whichever way, so that a request that is under way is not saved across it', () => {
    const told = everyNode(app).filter(
      (node): node is ts.IfStatement =>
        ts.isIfStatement(node) &&
        within(node, 'settings.onChange') &&
        node.thenStatement.getText(app).includes('assistantService.historySwitched()'),
    );
    expect(told.map((node) => node.expression.getText(app))).toEqual([
      'next.privacy.saveHistory !== previous.privacy.saveHistory',
    ]);
  });

  // c-sec 221848 F1: a question whether a request about the user's files may be a task is taken back by any change of the AI settings, whatever it switches.
  it('of every change of the AI settings, so that a yes to an older question starts no task', () => {
    const told = everyNode(app).filter(
      (node): node is ts.IfStatement =>
        ts.isIfStatement(node) &&
        within(node, 'settings.onChange') &&
        node.thenStatement.getText(app).includes('assistantService.withdrawTaskOffers()'),
    );
    expect(told.map((node) => node.expression.getText(app))).toEqual([
      'JSON.stringify(next.ai) !== JSON.stringify(previous.ai)',
    ]);
  });
});

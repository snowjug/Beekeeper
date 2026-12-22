/**
 * `app.ts` is the one place where the change of a bee that the user made reaches the task that has it at work (AG-14), and it is not run by any test: so what it must do is read from the file as it
 * is, and a line that is taken out stops the test. What the manager does with it is run by `managerBees.test.ts` and `customBees.test.ts`; here is only that `app.ts` tells it, and tells it
 * which bees were changed, and only when the list of the bees did.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const APP = join(resolve(__dirname, '..', '..', '..', '..', '..'), 'src/main/app.ts');
const app = ts.createSourceFile(APP, readFileSync(APP, 'utf8'), ts.ScriptTarget.Latest, true);

function everyNode(node: ts.Node): ts.Node[] {
  return [node, ...node.getChildren(app).flatMap(everyNode)];
}

/** What each property of an object is given, as it is written; a shorthand property is given the name that it has. */
function properties(object: ts.ObjectLiteralExpression): Record<string, string> {
  return Object.fromEntries(
    object.properties.flatMap((property) => {
      if (ts.isPropertyAssignment(property)) {
        return [[property.name.getText(app), property.initializer.getText(app)]];
      }
      if (ts.isShorthandPropertyAssignment(property)) {
        return [[property.name.getText(app), property.name.getText(app)]];
      }
      return [];
    }),
  );
}

/** The objects that are the first argument of every call (or `new`) of this function, as the properties that they give. */
function givenTo(callee: string): Array<Record<string, string>> {
  return everyNode(app).flatMap((node) => {
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return [];
    if (node.expression.getText(app) !== callee) return [];
    const [first] = node.arguments ?? [];
    return first !== undefined && ts.isObjectLiteralExpression(first) ? [properties(first)] : [];
  });
}

/** Whether a node is inside an argument of a call of this function. */
function within(node: ts.Node, callee: string): boolean {
  for (let up: ts.Node | undefined = node.parent; up !== undefined; up = up.parent) {
    if (ts.isCallExpression(up) && up.expression.getText(app) === callee) return true;
  }
  return false;
}

describe('app.ts tells the manager when a bee of the user is changed', () => {
  it('asks it to stop the task that has a bee that was changed or taken away at work, as the settings change, and only when the list of the bees changed', () => {
    const told = everyNode(app).filter(
      (node): node is ts.IfStatement =>
        ts.isIfStatement(node) &&
        within(node, 'settings.onChange') &&
        node.thenStatement.getText(app).includes('revokeBees'),
    );
    expect(told.map((node) => node.expression.getText(app))).toEqual([
      'JSON.stringify(next.ai.customBees) !== JSON.stringify(previous.ai.customBees)',
    ]);
    expect(told[0]?.thenStatement.getText(app)).toContain(
      'queen?.manager.revokeBees(changedBees(previous.ai.customBees, next.ai.customBees))',
    );
  });

  it('makes the Queen from the settings as they are when the bees are asked for, so that a bee that was added or changed is the next call’s', () => {
    const queens = givenTo('createQueen');
    expect(queens).toHaveLength(1);
    expect(queens[0]?.settings).toBe('() => settings.get()');
  });
});

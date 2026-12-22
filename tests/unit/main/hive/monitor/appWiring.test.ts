/**
 * `app.ts` is the one place where the history of the tasks and the monitor of the Hive are put into the application (AG-15, AG-16), and it is not run by any test: so what it must do is read
 * from the file as it is, and a line that is taken out (or that is given to nothing) stops the test. The history, the monitor and the channels are run by `activity.test.ts`, `monitor.test.ts`
 * and `handlers.test.ts`; here is only that `app.ts` makes them from the right things and gives each of them to the one that uses it.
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

function callsOf(callee: string): string[][] {
  return everyNode(app).flatMap((node) =>
    ts.isCallExpression(node) && node.expression.getText(app) === callee
      ? [node.arguments.map((argument) => argument.getText(app))]
      : [],
  );
}

/** The properties of the object that a variable is declared as. */
function declaredAs(name: string): Record<string, string> {
  const declaration = everyNode(app).find(
    (node): node is ts.VariableDeclaration =>
      ts.isVariableDeclaration(node) && node.name.getText(app) === name,
  );
  const initializer = declaration?.initializer;
  if (initializer === undefined || !ts.isObjectLiteralExpression(initializer))
    throw new Error(`${name} is not declared as an object in app.ts`);
  return properties(initializer);
}

/** Whether a node is inside an argument of a call of this function. */
function within(node: ts.Node, callee: string): boolean {
  for (let up: ts.Node | undefined = node.parent; up !== undefined; up = up.parent) {
    if (ts.isCallExpression(up) && up.expression.getText(app) === callee) return true;
  }
  return false;
}

describe('app.ts puts the history of the tasks and the monitor in', () => {
  it('makes the history once, from the switch of the history and the private session as they are when it is asked, and tells the monitor when it changed', () => {
    const made = givenTo('HiveActivity');
    expect(made).toHaveLength(1);
    expect(made[0]).toEqual({
      enabled: '() => settings.get().privacy.saveHistory',
      isPrivate: '() => privateSession.isOn()',
      changed: '() => hiveMonitor?.changed()',
      forget: '() => queen?.manager.forgetFinished()',
    });
  });

  it('gives the history to the Queen, so that each task that is over is recorded, and to "Clear history", so that it goes with the history', () => {
    const queens = givenTo('createQueen');
    expect(queens).toHaveLength(1);
    expect(queens[0]?.activity).toBe('hiveActivity');
    expect(declaredAs('ctx')).toMatchObject({ hiveActivity: 'hiveActivity' });
  });

  it('makes the monitor over the manager of the Queen and the history, and tells the window of Settings, and no other, only while its page is loaded', () => {
    const made = givenTo('HiveMonitor');
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ manager: 'queen.manager', activity: 'hiveActivity' });
    const send = made[0]?.send ?? '';
    expect(send).toContain("windows.isLoaded('settings')");
    expect(send).toContain("windows.send('settings', 'hive:activityChanged', snapshot)");
    expect(send).not.toMatch(/broadcast|'assistant'/);
  });

  it('starts the monitor, so that every change of a task is told, and stops it when the program ends', () => {
    expect(callsOf('hiveMonitor.start')).toEqual([[]]);
    expect(callsOf('hiveMonitor?.stop')).toEqual([[]]);
  });

  it('answers the channels of the page through the router with the monitor that it made', () => {
    const registered = givenTo('registerHiveHandlers');
    expect(registered).toEqual([
      { router: 'router', manager: 'queen.manager', monitor: 'hiveMonitor' },
    ]);
  });

  // The history looks at the private session and the switch only when it is used, so a change that is undone before it is looked at again is missed, unless the one who changes it says so.
  it('tells the history, and the page, of every start and end of a private session', () => {
    const told = callsOf('privateSession.onChange').filter((call) =>
      call.some((argument) => argument.includes('hiveActivity.modeChanged()')),
    );
    expect(told).toHaveLength(1);
    expect(told[0]?.[0]).toContain('hiveMonitor?.changed()');
  });

  it('tells the history, and the page, of every change of the switch of the history, and of no other setting', () => {
    const told = everyNode(app).filter(
      (node): node is ts.IfStatement =>
        ts.isIfStatement(node) &&
        within(node, 'settings.onChange') &&
        node.thenStatement.getText(app).includes('hiveActivity.modeChanged()'),
    );
    expect(told.map((node) => node.expression.getText(app))).toEqual([
      'next.privacy.saveHistory !== previous.privacy.saveHistory',
    ]);
    expect(told[0]?.thenStatement.getText(app)).toContain('hiveMonitor?.changed()');
  });
});

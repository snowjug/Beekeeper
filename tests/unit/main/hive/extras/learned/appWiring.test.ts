/**
 * `app.ts` is the one place where what Beekeeper learns and the pointing out in the bar (ME-14) are put into the application, and it is not run by any test: so what it must do is read from
 * the file as it is, and a line that is taken out (or that is given to nothing) stops the test. The parts themselves are run by `compose.test.ts` and `suggest/service.test.ts`; here is only that
 * `app.ts` makes them from the right things and tells them of the changes that they do not see by themselves.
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

/** What each property of an object is given, as it is written. Shorthand properties are not there: they have no value of their own. */
function properties(object: ts.ObjectLiteralExpression): Record<string, string> {
  return Object.fromEntries(
    object.properties
      .filter(ts.isPropertyAssignment)
      .map((property) => [property.name.getText(app), property.initializer.getText(app)]),
  );
}

/** The object literals that are the first argument of every call of this function. */
function argumentsOf(callee: string): ts.ObjectLiteralExpression[] {
  return everyNode(app).flatMap((node) => {
    if (!ts.isCallExpression(node) || node.expression.getText(app) !== callee) return [];
    const [first] = node.arguments;
    return first !== undefined && ts.isObjectLiteralExpression(first) ? [first] : [];
  });
}

/** The object that a property of an object is given, as the properties that it gives. */
function objectOf(object: ts.ObjectLiteralExpression, name: string): Record<string, string> {
  const property = object.properties.find(
    (one): one is ts.PropertyAssignment =>
      ts.isPropertyAssignment(one) && one.name.getText(app) === name,
  );
  const value = property?.initializer;
  if (value === undefined || !ts.isObjectLiteralExpression(value))
    throw new Error(`${name} is not given as an object in app.ts`);
  return properties(value);
}

function callsOf(callee: string): string[][] {
  return everyNode(app).flatMap((node) =>
    ts.isCallExpression(node) && node.expression.getText(app) === callee
      ? [node.arguments.map((argument) => argument.getText(app))]
      : [],
  );
}

/** Whether a node is inside an argument of a call of this function. */
function within(node: ts.Node, callee: string): boolean {
  for (let up: ts.Node | undefined = node.parent; up !== undefined; up = up.parent) {
    if (ts.isCallExpression(up) && up.expression.getText(app) === callee) return true;
  }
  return false;
}

describe('app.ts puts what Beekeeper learns and the pointing out in the bar in', () => {
  it('makes what is learned once, from its own switch and the private session as they are when it is used', () => {
    const made = argumentsOf('createLearned');
    expect(made).toHaveLength(1);
    expect(properties(made[0] as ts.ObjectLiteralExpression)).toMatchObject({
      dir: "join(paths.userData, 'learned')",
      secret: 'safeStorage',
      enabled: '() => settings.get().memory.learn',
      isPrivate: '() => privateSession.isOn()',
    });
  });

  it('gives the pointing out its own switch, read-only mode, the private session and whether a task of the Queen runs, so that nothing is offered in any of them', () => {
    const [made] = argumentsOf('createLearned');
    expect(objectOf(made as ts.ObjectLiteralExpression, 'suggestions')).toMatchObject({
      enabled: '() => settings.get().memory.suggestions',
      readOnly: '() => settings.get().guardian.readOnly',
      isPrivate: '() => privateSession.isOn()',
      busy: '() => queen?.port.active() ?? false',
    });
  });

  // c-adv 005826 F2, c-sec 010246 F2: a card that was drawn before a private session began is not the user's to answer in it, and an answer that waits for the disk is not kept for one that ended.
  it('tells the pointing out of every start and end of a private session, as well as what is learned', () => {
    const told = callsOf('privateSession.onChange').filter((call) =>
      call.some((argument) => argument.includes('learned.suggest.switched()')),
    );
    expect(told).toHaveLength(1);
    expect(told[0]?.[0]).toContain('learned.modeChanged()');
  });

  it('tells the pointing out of every turn of learning, of its own switch and of read-only mode beginning, so that what was offered is not kept or left on the screen', () => {
    const told = everyNode(app).filter(
      (node): node is ts.IfStatement =>
        ts.isIfStatement(node) &&
        within(node, 'settings.onChange') &&
        node.thenStatement.getText(app).includes('learned.suggest.switched()'),
    );
    // c-cor 002123 F1: a card that was drawn before learning was turned off is not the user's to answer: the pointing out needs it. c-wire 232821 F1: nor one drawn before read-only mode began.
    expect(told.map((node) => node.expression.getText(app))).toEqual([
      '!previous.guardian.readOnly && next.guardian.readOnly',
      'next.memory.learn !== previous.memory.learn',
      'next.memory.suggestions !== previous.memory.suggestions',
    ]);
    // Read-only mode is no setting that the bar is given: it is told to drop its card.
    expect(told[0]?.thenStatement.getText(app)).toContain(
      "windows.send('assistant', 'suggestions:withdrawn', null)",
    );
  });

  it('tells what is learned of the turn of learning, as well as the pointing out: a count that was begun before is not made after it', () => {
    const [learn] = everyNode(app).filter(
      (node): node is ts.IfStatement =>
        ts.isIfStatement(node) &&
        within(node, 'settings.onChange') &&
        node.expression.getText(app) === 'next.memory.learn !== previous.memory.learn',
    );
    expect(learn).toBeDefined();
    const calls = everyNode((learn as ts.IfStatement).thenStatement)
      .filter(ts.isCallExpression)
      .map((call) => call.expression.getText(app));
    expect(calls.sort()).toEqual(['learned.modeChanged', 'learned.suggest.switched']);
  });
});

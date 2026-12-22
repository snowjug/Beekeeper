/**
 * `app.ts` is the one place where the program in front (VI-12) is put into the application, and no test runs it: so what it must do is read from the file as it is, and a line that is taken out (or
 * given to nothing) stops the test. The parts themselves are run by `activeContext.test.ts`, `plannerHint.test.ts` and `managerHint.test.ts`.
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

/** A piece of the file with its blanks made one: how it is written over lines is no matter. */
const textOf = (node: ts.Node): string => node.getText(app).replace(/\s+/g, ' ');

/** The calls of a function, by what is written before the parentheses. */
function calls(callee: string): ts.CallExpression[] {
  return everyNode(app).filter(
    (node): node is ts.CallExpression =>
      ts.isCallExpression(node) && node.expression.getText(app) === callee,
  );
}

/** What a property of the object that is the first argument of a call is given, as it is written; a shorthand property is its own name. */
function given(object: ts.ObjectLiteralExpression, name: string): string | undefined {
  for (const property of object.properties) {
    if (ts.isShorthandPropertyAssignment(property) && property.name.getText(app) === name) {
      return name;
    }
    if (ts.isPropertyAssignment(property) && property.name.getText(app) === name) {
      return textOf(property.initializer);
    }
  }
  return undefined;
}

function firstArgument(callee: string): ts.ObjectLiteralExpression {
  const [call, ...more] = calls(callee);
  const [first] = call?.arguments ?? [];
  if (more.length > 0 || first === undefined || !ts.isObjectLiteralExpression(first)) {
    throw new Error(`${callee} is not called once with an object in app.ts`);
  }
  return first;
}

describe('app.ts puts the program in front into the Queen', () => {
  it('makes it once, with the switch of the user, the screen as it is, Guardian’s "Always", the private session, the rules of Guardian and the fixed list of names', () => {
    const deps = firstArgument('createActiveContext');
    expect(given(deps, 'enabled')).toBe('() => settings.get().ai.agentActiveContext');
    expect(given(deps, 'screenOn')).toBe(
      "() => settings.get().ai.driveEnabled && engines.status().state === 'ready'",
    );
    expect(given(deps, 'screenAlways')).toBe(
      "() => settings.get().guardian.screenAccess === 'allow'",
    );
    expect(given(deps, 'isPrivate')).toBe('() => privateSession.isOn()');
    // The programs that Guardian never looks at, and the ones that the user listed, are told of neither (c-win 025413 F2).
    expect(given(deps, 'mayLookAt')).toBe(
      '(window) => !isOffLimits( settings.get().guardian, { app: window.app ?? undefined, title: window.title, titleCut: window.titleCut, }, programsOf, )',
    );
    expect(given(deps, 'programName')).toBe('programName');
    expect(given(deps, 'probe')).toBe('queenWindows');
  });

  it('asks it for each task of the Queen, over the same probe that her screen tools use', () => {
    const queen = firstArgument('createQueen');
    expect(given(queen, 'hint')).toBe('(signal) => activeContext.acquire(signal)');
    expect(given(queen, 'drive')).toContain('windows: queenWindows,');
    expect(calls('createLazyWindowProbe').map((call) => textOf(call.parent))).toContainEqual(
      expect.stringContaining('queenWindows = createLazyWindowProbe('),
    );
  });

  it('notes the window that is in front right before the bar is shown', () => {
    expect(textOf(app)).toContain('noteProgram = () => activeContext.note();');
    const bars = everyNode(app).filter(
      (node): node is ts.NewExpression =>
        ts.isNewExpression(node) && node.expression.getText(app) === 'AssistantController',
    );
    expect(bars).toHaveLength(1);
    const [options] = bars[0]?.arguments ?? [];
    expect(options !== undefined && ts.isObjectLiteralExpression(options)).toBe(true);
    expect(given(options as ts.ObjectLiteralExpression, 'beforeShow')).toBe(
      '() => { noteForeground(); noteProgram(); }',
    );
  });

  it('tells it of every private session and of every change of what allows it, so that what was noted before is not told', () => {
    expect(
      calls('privateSession.onChange').filter((call) =>
        textOf(call).includes('activeContext.modeChanged()'),
      ),
    ).toHaveLength(1);
    const told = everyNode(app).filter(
      (node): node is ts.IfStatement =>
        ts.isIfStatement(node) &&
        textOf(node.thenStatement).includes('activeContext.modeChanged()'),
    );
    expect(told.map((node) => textOf(node.expression))).toEqual([
      'next.ai.agentActiveContext !== previous.ai.agentActiveContext || next.ai.driveEnabled !== previous.ai.driveEnabled || next.guardian.screenAccess !== previous.guardian.screenAccess',
    ]);
  });
});

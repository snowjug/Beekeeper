/**
 * `app.ts` is where focus mode (TO-16) and the one notifier meet the PC, and it is not run by any test: so what it must do is read from the file as it is, and a line that is taken out stops the test. What each
 * part does when it is told is tested where the part is (`service.test.ts`, `compose.test.ts`, `ipc.test.ts`, `stop.test.ts`, `notifier.test.ts`, `trayFocus.test.ts`).
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const APP = join(resolve(__dirname, '..', '..', '..', '..', '..', '..'), 'src/main/app.ts');
const source = readFileSync(APP, 'utf8');
const app = ts.createSourceFile(APP, source, ts.ScriptTarget.Latest, true);

function everyNode(node: ts.Node): ts.Node[] {
  return [node, ...node.getChildren(app).flatMap(everyNode)];
}

function callsOf(callee: string): ts.CallExpression[] {
  return everyNode(app).filter(
    (node): node is ts.CallExpression =>
      ts.isCallExpression(node) && node.expression.getText(app) === callee,
  );
}

/** What each property of an object is given, as it is written (`notifier,` is given `notifier`). */
function properties(object: ts.ObjectLiteralExpression): Record<string, string> {
  return Object.fromEntries(
    object.properties.flatMap((property): Array<[string, string]> => {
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

/** The object literal that is the first argument of every call of this function (or of `new` of this class). */
function givenTo(callee: string): Array<Record<string, string>> {
  return everyNode(app).flatMap((node) => {
    const called =
      (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
      node.expression.getText(app) === callee;
    if (!called) return [];
    const [first] = node.arguments ?? [];
    return first !== undefined && ts.isObjectLiteralExpression(first) ? [properties(first)] : [];
  });
}

/** The object that a property of the first argument of a call is given. */
function nested(callee: string, name: string): Record<string, string> {
  const [call] = callsOf(callee);
  const options = call?.arguments[0];
  if (options === undefined || !ts.isObjectLiteralExpression(options)) {
    throw new Error(`${callee} is not given an object`);
  }
  const given = options.properties
    .filter(ts.isPropertyAssignment)
    .find((property) => property.name.getText(app) === name)?.initializer;
  if (given === undefined || !ts.isObjectLiteralExpression(given)) {
    throw new Error(`${callee} is not given ${name}`);
  }
  return properties(given);
}

/** Every assignment to a variable, as what it is given. */
function assignmentsTo(name: string): string[] {
  return everyNode(app)
    .filter(
      (node): node is ts.BinaryExpression =>
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        node.left.getText(app) === name,
    )
    .map((node) => node.right.getText(app));
}

const squashed = (text: string): string => text.replace(/\s+/g, ' ');

describe('app.ts and the one notifier', () => {
  it('makes it once, with the real one, and gives that one to the features and to the tools', () => {
    expect(callsOf('createElectronNotifier')).toHaveLength(1);
    const made = everyNode(app).filter(
      (node): node is ts.VariableDeclaration =>
        ts.isVariableDeclaration(node) && node.name.getText(app) === 'notifier',
    );
    expect(made).toHaveLength(1);
    expect(made[0]?.initializer?.getText(app)).toBe('createElectronNotifier(logger)');
    expect(givenTo('createFeatures').map((given) => given['notifier'])).toEqual(['notifier']);
    expect(nested('createHiveTools', 'focus')['notifier']).toBe('notifier');
  });

  it('makes no notice of the PC itself: that is for the one place that is tested for it (notifierSites.test.ts)', () => {
    expect(source).not.toContain('new Notification(');
  });

  it('sends the end of a task as a notice that the person asked for, and a question that a task waits on as an essential one: none of them is what focus mode holds back', () => {
    const text = squashed(source);
    expect(text).toContain("kind: question === true ? 'essential' : 'own'");
    expect(text).not.toContain("kind: 'informational'");
  });

  it('asks the notifier before it shows the toast of an update, as an own notice when the person asked for the check and as one that arrives by itself when the schedule made it, and says the state to the windows either way', () => {
    const [controller] = givenTo('UpdateController');
    const onState = squashed(controller?.['onState'] ?? '');
    expect(onState).toContain('(state, { requested })');
    expect(onState).toContain("notifier.admit(requested ? 'own' : 'informational') === 'shown'");
    expect(onState.indexOf('notifier.admit(')).toBeLessThan(
      onState.indexOf("windows.send('assistant', 'toast:show'"),
    );
    expect(onState).toContain("windows.broadcast('updates:state', state)");
  });
});

describe('app.ts and focus mode', () => {
  it('gives it the notifier and the private session', () => {
    const given = nested('createHiveTools', 'focus');
    expect(given['notifier']).toBe('notifier');
    expect(given['isPrivate']).toBe('() => privateSession.isOn()');
  });

  it('tells the windows when it changes (a window that is not there fetches it when it is shown), and says so to the tray, which says when it ends', () => {
    const [changed] = callsOf('focus.onChange');
    expect(callsOf('focus.onChange')).toHaveLength(1);
    const body = squashed(changed?.arguments[0]?.getText(app) ?? '');
    expect(body).toContain("windows.broadcast('focus:changed', focusView(status))");
    expect(body).toContain('tray.refresh()');
  });

  it('gives the tray where it stands, and the way to end it, from the focus that the tools made', () => {
    const [tray] = givenTo('TrayController');
    expect(tray?.['focus']).toBe('() => focusNow()');
    expect(squashed(tray?.['actions'] ?? '')).toContain('endFocus: () => endFocus()');
    expect(assignmentsTo('focusNow')).toEqual(['() => focusView(focus.status())']);
    expect(assignmentsTo('endFocus')).toEqual(["() => void focus.end('user')"]);
  });

  it('is in what an emergency stop reaches, and Esc is not what it answers to', () => {
    const registered = callsOf('stop.register').filter(
      (call) => call.arguments[0]?.getText(app) === 'focusStop(focus)',
    );
    expect(registered).toHaveLength(1);
  });

  it('is ended with the program', () => {
    expect(callsOf('hiveTools.dispose')).toHaveLength(1);
  });
});

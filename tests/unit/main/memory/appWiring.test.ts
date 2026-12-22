/**
 * `app.ts` is the one place where the memory is put into the application, and it is not run by any test: so what it must do is read from the file as it is,
 * and a line that is taken out (or that is given to nothing) stops the test. The memory itself, with the router, the service and the files, is run by
 * `compose.test.ts`; here is only that `app.ts` makes it from the right things and gives each of its parts to the one that uses it.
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

/** What each property of an object is given, as it is written. Shorthand properties are not there: they have no value of their own. */
function properties(object: ts.ObjectLiteralExpression): Record<string, string> {
  return Object.fromEntries(
    object.properties
      .filter(ts.isPropertyAssignment)
      .map((property) => [property.name.getText(app), property.initializer.getText(app)]),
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

describe('app.ts puts the memory in', () => {
  it('makes it once, in the folder of the user data, sealed by the cipher of Windows, and from the switch, read-only mode and the private session as they are when it is used', () => {
    const made = givenTo('createMemory');
    expect(made).toHaveLength(1);
    const [deps] = made;
    expect(deps).toMatchObject({
      dir: "join(paths.userData, 'memory')",
      secret: 'safeStorage',
      enabled: '() => settings.get().memory.enabled',
      readOnly: '() => settings.get().guardian.readOnly',
      isPrivate: '() => privateSession.isOn()',
      hideSecrets: '() => settings.get().guardian.hideSecrets',
    });
  });

  it('tells the page of the settings, and no other window, of every change', () => {
    const [deps] = givenTo('createMemory');
    expect(deps?.changed).toBe("(view) => windows.send('settings', 'memory:changed', view)");
  });

  it('gives the assistant the words that it asks first, so that what is said to the memory is answered by it', () => {
    const services = givenTo('AssistantService');
    expect(services).toHaveLength(1);
    expect(services[0]).toMatchObject({ memory: 'memory.assistant' });
  });

  it('tells the assistant whether a task of the Queen is under way, so that a stop is not given to the memory while one is (c-sec 181040 F1)', () => {
    const [service] = givenTo('AssistantService');
    expect(service?.queen).toContain('active: () => queen?.port.active() ?? false');
  });

  it('tells the assistant whether a confirmation waits, counts down or runs, a window of the workflows is open, a file of the palette is opening or a change is being put back, so that a stop is not given to the memory while one does: a restart that counts down is ended by it, and so are the window (c-sec 142849 F1), the opening (TO-01) and the putting back (c-cor 063119 F1)', () => {
    const [service] = givenTo('AssistantService');
    expect(service?.stoppable?.replace(/\s+/g, ' ')).toBe(
      "() => confirmations.activeCount() > 0 || workflows.stoppable() || paletteOpening() || rollback.list().some((one) => one.state === 'undoing')",
    );
  });

  it('gives the commands what they may know of it: the browser of the user, and nothing else', () => {
    expect(declaredAs('services')).toMatchObject({ memory: 'memory.commands' });
  });

  it('answers the four channels of the page of the settings through the router, once', () => {
    expect(callsOf('memory.handle')).toEqual([['router']]);
  });

  it('registers the memory with the emergency stop, so that Esc and "stop" reach a change that waits behind another (c-cor 183241 F2)', () => {
    expect(givenTo('stop.register')).toContainEqual({
      id: 'STOP_OPERATIONS.memory',
      cancel: '() => assistantService.cancelMemory()',
    });
  });

  it('gives the Queen the memories that match a task, from the memory that it made, so that the planner is given them before every turn (P5-C)', () => {
    const queens = givenTo('createQueen');
    expect(queens).toHaveLength(1);
    expect(queens[0]?.memory).toBe('(request) => memory.forPlanner(request)');
  });

  it('lets the runner give the memories to a model in the cloud only when the user allowed it, and the block only while the memory is as it was when the block was made: the filter reads the switch of the settings for each provider that is tried', () => {
    const runners = givenTo('createChatRunner');
    expect(runners).toHaveLength(1);
    expect(runners[0]?.memoryAllowed).toMatch(/^memoryFilter\(/);
    expect(givenTo('memoryFilter')).toEqual([
      { memory: '() => settings.get().memory', isLive: '(block) => memory.isLive(block)' },
    ]);
  });

  // c-adv 021346 F6 (P1): the memory looks at the switch and at the private session only when it is used, so a change that is undone before it is looked at again is missed, unless
  // the one who changes it says so.
  it('tells the memory of every start and end of a private session and of every change of its switch, so that a round trip between two looks at it is not missed (c-adv 021346 F6)', () => {
    // Others may listen to the private session as well (the register of what can be undone forgets what a private session changed when it ends): the memory is one of them.
    expect(callsOf('privateSession.onChange')).toContainEqual(['() => memory.modeChanged()']);
    const told = everyNode(app).filter(
      (node): node is ts.IfStatement =>
        ts.isIfStatement(node) &&
        within(node, 'settings.onChange') &&
        node.thenStatement.getText(app).includes('memory.modeChanged()'),
    );
    expect(told.map((node) => node.expression.getText(app))).toEqual([
      'next.memory.enabled !== previous.memory.enabled',
    ]);
  });
});

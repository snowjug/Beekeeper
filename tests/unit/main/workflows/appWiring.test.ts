/**
 * `app.ts` is the one place where the workflows are put into the application, and it is not run by any test: so what it must do is read from the file as it is, and a line that is taken out (or that
 * is given to nothing) stops the test. The workflows themselves, with the router, the service, the window and the files, are run by `compose.test.ts`; here is only that `app.ts` makes them from the
 * right things, in the right order, and gives each of their parts to the one that uses it.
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

function callsOf(callee: string): string[][] {
  return everyNode(app).flatMap((node) =>
    ts.isCallExpression(node) && node.expression.getText(app) === callee
      ? [node.arguments.map((argument) => argument.getText(app))]
      : [],
  );
}

/** Where, in the file, the call of this function begins (the first one), or -1. */
function positionOf(callee: string): number {
  const found = everyNode(app).find(
    (node): node is ts.CallExpression =>
      ts.isCallExpression(node) && node.expression.getText(app) === callee,
  );
  return found?.getStart(app) ?? -1;
}

/** Whether a node is inside an argument of a call of this function. */
function within(node: ts.Node, callee: string): boolean {
  for (let up: ts.Node | undefined = node.parent; up !== undefined; up = up.parent) {
    if (ts.isCallExpression(up) && up.expression.getText(app) === callee) return true;
  }
  return false;
}

describe('app.ts puts the workflows in', () => {
  it('tells them that the page of the settings is gone, so that a draft that it asked for is dropped', () => {
    const listeners = callsOf('windows.onGone').map(([listener]) => listener);
    expect(listeners.join('\n')).toContain("if (role === 'settings') workflows.settingsGone();");
  });

  it('makes them once, in a folder of their own in the folder of the user data, from the switches of the settings and the private session as they are when they are asked', () => {
    const made = givenTo('createWorkflows');
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      dir: "join(paths.userData, 'workflows')",
      enabled: '() => settings.get().workflows.enabled',
      history: '() => settings.get().workflows.history',
      isPrivate: '() => privateSession.isOn()',
    });
  });

  it('tells the page of the settings, and no other window, of every change', () => {
    const [deps] = givenTo('createWorkflows');
    expect(deps?.changed).toBe("(view) => windows.send('settings', 'workflows:changed', view)");
  });

  it('hands them the register of what can be put back, asked for when it is used (it is made after them), and tells them, in the listener of that register, whenever it changes', () => {
    const [deps] = givenTo('createWorkflows');
    expect(deps?.undo).toBe('() => rollback');
    expect(callsOf('workflows.undoChanged')).toEqual([[]]);
    const told = everyNode(app).find(
      (node): node is ts.CallExpression =>
        ts.isCallExpression(node) && node.expression.getText(app) === 'workflows.undoChanged',
    );
    expect(told).toBeDefined();
    expect(told !== undefined && within(told, 'rollback.onChange')).toBe(true);
  });

  it('asks the user in a window of Windows over the window that asks, lets them name the files of an export and an import in windows of Windows over the settings, and makes ids and tokens that cannot be guessed', () => {
    const [deps] = givenTo('createWorkflows');
    expect(deps?.confirm).toBe('createElectronConfirm((owner) => windows.get(owner))');
    expect(deps?.transfer).toBe("createElectronTransferPorts(() => windows.get('settings'))");
    expect(deps?.newId).toBe('randomUUID');
    expect(deps?.newToken).toBe("() => randomBytes(32).toString('base64url')");
  });

  it('puts the bar in front, pinned and without listening, when a run has begun, so that its card and its Cancel are seen (c-win 170855 F1)', () => {
    const [deps] = givenTo('createWorkflows');
    expect(deps?.reveal?.replace(/\s+/g, ' ')).toBe(
      "() => { if (!assistant.isVisible()) assistant.show({ listen: false, source: 'api' }); assistant.setPinned(true); }",
    );
  });

  it('gives the Queen what she needs of them in the one call that makes her', () => {
    const queens = givenTo('createQueen');
    expect(queens).toHaveLength(1);
    expect(queens[0]?.workflows).toBe('workflows.forQueen');
  });

  it('makes the service over the Queen after she is made, and answers the channels last: nothing is asked of the workflows before the Queen is there', () => {
    expect(callsOf('workflows.attach')).toEqual([['queen']]);
    expect(callsOf('workflows.handle')).toEqual([['router']]);
    const queen = positionOf('createQueen');
    const attach = positionOf('workflows.attach');
    const handle = positionOf('workflows.handle');
    expect(queen).toBeGreaterThan(0);
    expect(attach).toBeGreaterThan(queen);
    expect(handle).toBeGreaterThan(attach);
  });

  it('tells them of every start and end of a private session, so that a round trip between two looks is not missed', () => {
    expect(callsOf('privateSession.onChange')).toContainEqual(['() => workflows.modeChanged()']);
  });

  it('tells them of every change of the switch that lets them run, and tells only the history of a change of the switch of the history, whichever path made it: from the one place where settings are applied', () => {
    const told = everyNode(app).filter(
      (node): node is ts.IfStatement =>
        ts.isIfStatement(node) &&
        within(node, 'settings.onChange') &&
        node.thenStatement.getText(app).includes('workflows.modeChanged()'),
    );
    expect(told).toHaveLength(1);
    expect(told[0]?.expression.getText(app)).toBe(
      'next.workflows.enabled !== previous.workflows.enabled',
    );
    // c-cor 150024 F1 [P1]: the switch of the history is the other branch of the same statement, and it is told to the history alone.
    const other = told[0]?.elseStatement;
    if (other === undefined || !ts.isIfStatement(other)) {
      throw new Error('The switch of the history is not the other branch of the statement.');
    }
    expect(other.expression.getText(app)).toBe(
      'next.workflows.history !== previous.workflows.history',
    );
    expect(other.thenStatement.getText(app)).toContain('workflows.historyChanged()');
    expect(other.thenStatement.getText(app)).not.toContain('modeChanged');
  });

  it('registers them with the emergency stop, so that Esc and "stop" close the window in which a workflow is being confirmed, and tells them which stop it was', () => {
    expect(givenTo('stop.register')).toContainEqual({
      id: 'STOP_OPERATIONS.workflows',
      cancel: '(source, context) => workflows.stopped(source, context)',
    });
  });

  it('gives them the file of the times of their offers and its switch (LE-07), tells them when that changes and when the PC wakes, and ends them with the program', () => {
    const [deps] = givenTo('createWorkflows');
    expect(deps?.schedules).toBe('schedulesStore');
    expect(deps?.offersEnabled).toBe('() => settings.get().workflows.offers');
    expect(deps?.notify).toContain('notifier.notify(notice)');
    expect(givenTo('JsonStore').map((store) => store.filePath)).toContain(
      "join(paths.userData, 'workflow-schedules.json')",
    );
    expect(callsOf('powerMonitor.on')).toContainEqual(["'resume'", '() => workflows.woke()']);
    expect(callsOf('workflows.offersChanged')).toEqual([[]]);
    expect(callsOf('workflows.dispose')).toEqual([[]]);
    expect(callsOf('schedulesStore.flushSync')).toEqual([[]]);
  });

  it('gives them the file of the phrases in the folder of the user data, asks the assistant whether words are its own, and asks them, from the assistant, whether words are a phrase', () => {
    const [deps] = givenTo('createWorkflows');
    expect(deps?.phrases).toBe('phrasesStore');
    expect(deps?.reads).toBe('(words) => assistantService.readsAsRequest(words)');
    expect(givenTo('JsonStore').map((store) => store.filePath)).toContain(
      "join(paths.userData, 'workflow-phrases.json')",
    );
    const [assistant] = givenTo('AssistantService');
    expect(assistant?.workflowPhrase).toContain('workflows.askByPhrase(said)');
    expect(assistant?.workflowPhrase).toContain('phraseResult(ask,');
    // The bar stays up under the window that the phrase opens.
    expect(assistant?.workflowPhrase).toContain(
      'if (ask.refusal === null) assistant.setPinned(true);',
    );
  });
});

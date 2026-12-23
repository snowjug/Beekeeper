/**
 * `app.ts` is the one place where the PC doctor is put into the application, and it is not run by any test: so what it must do is read from the file as it is, and a
 * line that is taken out (or that is given to nothing) stops the test. The doctor itself, with the readers, the fixes and the tools, is run by `adapters.test.ts`; here is
 * only that `app.ts` makes it from the right things (the switch of Settings, the folder of the scripts), gives its tools to the Queen, lets the stop and the switch end what
 * it is doing, and lets go of what it offered to a task that is over.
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

/** What each property of an object is given, as it is written. */
function properties(object: ts.ObjectLiteralExpression): Record<string, string> {
  return Object.fromEntries(
    object.properties
      .filter(ts.isPropertyAssignment)
      .map((property) => [property.name.getText(app), property.initializer.getText(app)]),
  );
}

/** The objects that are the first argument of every call of this function, as the properties that they give. */
function givenTo(callee: string): Array<Record<string, string>> {
  return everyNode(app).flatMap((node) => {
    if (!ts.isCallExpression(node) || node.expression.getText(app) !== callee) return [];
    const [first] = node.arguments;
    return first !== undefined && ts.isObjectLiteralExpression(first) ? [properties(first)] : [];
  });
}

/** The function that is the first argument of every call of this function. */
function callbacksOf(callee: string): ts.FunctionLikeDeclaration[] {
  return everyNode(app).flatMap((node) => {
    if (!ts.isCallExpression(node) || node.expression.getText(app) !== callee) return [];
    const [first] = node.arguments;
    return first !== undefined && (ts.isArrowFunction(first) || ts.isFunctionExpression(first))
      ? [first]
      : [];
  });
}

/** The statements `if (condition) statement` in a node, as the condition and the statement are written. */
function conditions(node: ts.Node): Array<[string, string]> {
  return everyNode(node).flatMap((inner) =>
    ts.isIfStatement(inner)
      ? [[inner.expression.getText(app), inner.thenStatement.getText(app)] as [string, string]]
      : [],
  );
}

describe('app.ts puts the PC doctor in', () => {
  it('makes it once, from the switch of Settings as it is when it is used, the folder of the scripts, and the processes of this program', () => {
    const made = givenTo('createDoctor');
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      resourcesDir: 'paths.resourcesDir',
      enabled: '() => settings.get().doctor.enabled',
      // The internet checks are the user's own switch, asked as it is when it is used: not a copy of it, and not a default that is on.
      internetChecks: '() => settings.get().doctor.internetChecks',
      selfName: "basename(process.execPath, '.exe')",
    });
    // The processes of this program are those that it has now, and not those that it had when it was made.
    expect(made[0]?.['selfPids']).toContain('app.getAppMetrics()');
    expect(made[0]?.['selfPids']).toContain('process.pid');
  });

  it('hands its tools to the Queen as one family, in the one list of families that she is given, and to no other place', () => {
    const queens = givenTo('createQueen');
    expect(queens).toHaveLength(1);
    // The list holds the families of every part that gives the Queen tools (the everyday tools of this PC are another): the doctor's is in it once.
    const families = (queens[0]?.['families'] ?? '').replace(/[[\]\s]/g, '').split(',');
    expect(families.filter((family) => family === 'doctor.family')).toHaveLength(1);
    const uses = everyNode(app).filter(
      (node) => ts.isPropertyAccessExpression(node) && node.getText(app) === 'doctor.family',
    );
    expect(uses).toHaveLength(1);
  });

  it('lets a stop end what it is doing, as an operation of the stop of its own', () => {
    const registered = givenTo('stop.register').filter(
      (operation) => operation['id'] === 'STOP_OPERATIONS.doctor',
    );
    expect(registered).toHaveLength(1);
    expect(registered[0]?.['cancel']).toBe('() => doctor.service.cancelAll()');
  });

  it('gives it a notice that focus mode never holds back, for what a stop would keep from being said', () => {
    expect(givenTo('createDoctor')[0]?.['notify']).toContain("kind: 'essential'");
  });

  it('lets go of what a check of the Doctor page holds when a private session begins or ends, or a switch that deletes turns (c-cor 192159 F1)', () => {
    // At the end too: a check made during a private session is not kept after it.
    expect(app.text).toContain('privateSession.onChange(() => doctorPage.letGo());');
    const [change] = callbacksOf('settings.onChange');
    if (change === undefined) throw new Error('nothing is told of a change of the settings');
    const found = conditions(change).filter(([, statement]) =>
      statement.includes('doctorPage.letGo()'),
    );
    expect(found.map(([condition]) => condition.replace(/\s+/g, ' '))).toEqual([
      "previous.guardian.diagnosticsAccess !== 'deny' && next.guardian.diagnosticsAccess === 'deny'",
      'previous.doctor.enabled !== next.doctor.enabled || previous.doctor.remember !== next.doctor.remember || trendsWere !== trendsAre',
    ]);
  });

  it('tells the doctor of a private session that begins, so that what it is doing stays private after it ends', () => {
    expect(app.text).toContain('if (on) doctor.service.privateBegan();');
  });

  it('ends what it is doing, and voids what it offered, when it is switched off, and only then', () => {
    const [change] = callbacksOf('settings.onChange');
    if (change === undefined) throw new Error('nothing is told of a change of the settings');
    const found = conditions(change).filter(([, statement]) =>
      statement.includes('doctor.service.disable()'),
    );
    expect(found).toEqual([
      ['previous.doctor.enabled && !next.doctor.enabled', 'doctor.service.disable();'],
    ]);
  });

  it('ends the internet checks that are under way when the user switches them off, and only then, and does not touch the doctor for it', () => {
    const [change] = callbacksOf('settings.onChange');
    if (change === undefined) throw new Error('nothing is told of a change of the settings');
    const found = conditions(change).filter(([, statement]) =>
      statement.includes('doctor.service.stopInternet()'),
    );
    expect(found).toEqual([
      [
        'previous.doctor.internetChecks && !next.doctor.internetChecks',
        'doctor.service.stopInternet();',
      ],
    ]);
  });

  it('lets go of what it read, and stops what is under way, when Guardian is set to Never for what runs on this PC', () => {
    const [change] = callbacksOf('settings.onChange');
    if (change === undefined) throw new Error('nothing is told of a change of the settings');
    const found = conditions(change).filter(([, statement]) =>
      statement.includes('doctor.service.revoke()'),
    );
    expect(found).toHaveLength(1);
    expect(found[0]?.[0].replace(/\s+/g, ' ')).toBe(
      "previous.guardian.diagnosticsAccess !== 'deny' && next.guardian.diagnosticsAccess === 'deny'",
    );
  });

  it('watches the figures for the notices from the switches and Guardian as they are when it looks, tells the watcher of every change that matters, and stops it at quit', () => {
    const made = givenTo('createDoctorMonitor');
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      on: '() => doctorSwitches(settings.get().doctor).notify',
      allowed:
        "() => !privateSession.isOn() && settings.get().guardian.diagnosticsAccess !== 'deny'",
      locked: "() => powerMonitor.getSystemIdleState(60) === 'locked'",
      store: 'doctorNotices',
    });
    expect(givenTo('createNoticeStore')[0]).toMatchObject({
      enabled: '() => doctorSwitches(settings.get().doctor).notify',
      isPrivate: '() => privateSession.isOn()',
    });
    const [change] = callbacksOf('settings.onChange');
    if (change === undefined) throw new Error('nothing is told of a change of the settings');
    const found = conditions(change).filter(([, statement]) =>
      statement.includes('doctorMonitor.refresh()'),
    );
    expect(found).toHaveLength(1);
    expect(found[0]?.[0]).toContain('doctorSwitches(next.doctor).notify');
    expect(found[0]?.[0]).toContain('next.guardian.diagnosticsAccess');
    const statements = everyNode(app)
      .filter(ts.isExpressionStatement)
      .map((statement) => statement.getText(app));
    // Once at the start, and once when the settings change.
    expect(statements.filter((one) => one === 'doctorMonitor.refresh();')).toHaveLength(2);
    expect(statements).toContain('privateSession.onChange(() => doctorMonitor.refresh());');
    expect(statements).toContain('doctorMonitor.stop();');
  });

  it('keeps the history of the figures only while its switch is on: removed when it is turned, and told of every change of what may be looked at', () => {
    expect(givenTo('createTrendStore')).toEqual([
      expect.objectContaining({
        enabled: '() => doctorSwitches(settings.get().doctor).history',
        isPrivate: '() => privateSession.isOn()',
        days: '() => settings.get().doctor.historyDays',
      }),
    ]);
    expect(givenTo('createDoctorMonitor')[0]?.['history']).toBe(
      '{ on: () => doctorSwitches(settings.get().doctor).history, store: doctorTrends }',
    );
    expect(givenTo('createDoctor')[0]?.['trends']).toBe('doctorTrends');
    const statements = everyNode(app)
      .filter(ts.isExpressionStatement)
      .map((statement) => statement.getText(app));
    expect(statements).toContain('privateSession.onChange(() => doctorTrends.modeChanged());');
    // What is over is taken out of the file without a look: at the start, every hour, and when a private session ends.
    expect(statements).toContain('void doctorTrends.expire();');
    expect(statements).toContain(
      'setInterval(() => void doctorTrends.expire(), 60 * 60_000).unref();',
    );
    expect(app.text).toContain('if (!on) void doctorTrends.expire();');
    for (const event of ['lock-screen', 'unlock-screen', 'suspend', 'resume']) {
      expect(statements).toContain(`powerMonitor.on('${event}', () => doctorMonitor.refresh());`);
    }
    expect(conditions(app)).toContainEqual([
      '!doctorSwitches(settings.get().doctor).history',
      'void doctorTrends.forget();',
    ]);
    const [change] = callbacksOf('settings.onChange');
    if (change === undefined) throw new Error('nothing is told of a change of the settings');
    expect(conditions(change)).toContainEqual([
      'trendsWere !== trendsAre',
      'void doctorTrends.forget();',
    ]);
    const [refreshes] = conditions(change).filter(([, then]) => then.includes('doctorMonitor'));
    expect(refreshes?.[0]).toContain('trendsWere !== trendsAre');
  });

  it('lets go of what it offered to a task when the task is over, whichever way it ends, and of no other scope', () => {
    const ends = callbacksOf('queen.manager.onChange');
    expect(ends).toHaveLength(1);
    const [end] = ends;
    if (end === undefined) throw new Error('the manager of the Queen is not watched');
    expect(conditions(end)).toEqual([
      ['isTaskFinished(view.state)', 'doctor.service.forget(taskScope(view.id));'],
    ]);
  });

  // c-wire F1 (P1): a command that is sure of a request ("what is using my memory": the figure of the whole PC) is asked of the Queen whether it is for the tools of a family all the same, and
  // the doctor's family says yes. The composition root gave the assistant `takes`, `start` and `active` and no `claims`, so the question was never asked.
  it('gives the assistant what it asks of the Queen, and `claims` among it: a question of which program uses the memory is the doctor, and no command that is sure of it has it', () => {
    const made = everyNode(app).filter(
      (node): node is ts.NewExpression =>
        ts.isNewExpression(node) && node.expression.getText(app) === 'AssistantService',
    );
    expect(made).toHaveLength(1);
    const [first] = made[0]?.arguments ?? [];
    if (first === undefined || !ts.isObjectLiteralExpression(first)) {
      throw new Error('the assistant is not made from an object');
    }
    const queen = first.properties
      .filter(ts.isPropertyAssignment)
      .find((property) => property.name.getText(app) === 'queen')?.initializer;
    if (queen === undefined || !ts.isObjectLiteralExpression(queen)) {
      throw new Error('the assistant is given no Queen');
    }
    expect(properties(queen)).toMatchObject({
      takes: '(text) => queen?.port.takes(text) ?? false',
      claims: '(text, commandId) => queen?.port.claims(text, commandId) ?? false',
      active: '() => queen?.port.active() ?? false',
    });
  });
});

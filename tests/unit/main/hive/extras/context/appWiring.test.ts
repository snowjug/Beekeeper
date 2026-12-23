/**
 * `app.ts` puts the kept conversation (LV-14) into the application, and no unit test runs it: what it must do is read from the
 * file as it is, so that a line that is taken out stops the test. The keeper is run by `keeper.test.ts`; here is only that
 * `app.ts` makes it from the right things and tells it of the changes that it does not see by itself.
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

const calls = (callee: string): ts.CallExpression[] =>
  everyNode(app).filter(
    (node): node is ts.CallExpression =>
      ts.isCallExpression(node) && node.expression.getText(app) === callee,
  );

const argumentsOf = (callee: string): string[][] =>
  calls(callee).map((call) => call.arguments.map((argument) => argument.getText(app)));

describe('app.ts puts the kept conversation in', () => {
  it('over its own folder, on while the history is saved and the switch is on, never in a private session', () => {
    const [[made] = []] = argumentsOf('createContextKeeper');
    expect(made).toContain("dir: join(paths.userData, 'context')");
    expect(made).toContain(
      'enabled: () => settings.get().privacy.saveHistory && settings.get().privacy.keepConversation',
    );
    expect(made).toContain('isPrivate: () => privateSession.isOn()');
    expect(made).toContain('turns: () => assistantService.getTurns()');
  });

  it('brings it back from the saved requests, and writes it after each change of the turns and of the private session', () => {
    expect(argumentsOf('assistantService.restoreTurns')).toEqual([
      ['conversationKeeper.restore(history.list(), Date.now())'],
    ]);
    const [service] = everyNode(app).filter(
      (node): node is ts.NewExpression =>
        ts.isNewExpression(node) && node.expression.getText(app) === 'AssistantService',
    );
    expect(service?.arguments?.[0]?.getText(app)).toContain(
      'conversationChanged: () => void conversationKeeper.sync()',
    );
    expect(argumentsOf('privateSession.onChange')).toContainEqual([
      '() => void conversationKeeper.sync()',
    ]);
  });

  it('tells it of both switches: turned off, what was brought back is dropped and what was kept erased', () => {
    const told = everyNode(app).filter(
      (node): node is ts.IfStatement =>
        ts.isIfStatement(node) &&
        node.thenStatement.getText(app).includes('assistantService.forgetRestored()') &&
        node.thenStatement.getText(app).includes('conversationKeeper.sync()'),
    );
    expect(told[0]?.expression.getText(app)).toContain(
      'next.privacy.keepConversation !== previous.privacy.keepConversation',
    );
    expect(told[0]?.expression.getText(app)).toContain(
      'next.privacy.saveHistory !== previous.privacy.saveHistory',
    );
  });

  it('answers Settings > Privacy whether it could not be kept', () => {
    expect(argumentsOf('registerContextHandlers')).toEqual([['router', 'conversationKeeper']]);
  });

  it('tries a failed erase again, and holds the quit for it while it writes', () => {
    const [[hold] = []] = argumentsOf('holdQuit');
    expect(hold).toContain('conversationKeeper,');
    const [settle] = calls('conversationKeeper.settle');
    const [quit] = calls('holdQuit');
    expect(settle && quit && settle.getStart(app) < quit.getStart(app)).toBe(true);
  });
});

/**
 * `app.ts` is the one place where the register of what can be undone is put together, and no test runs it: so what it must do is read from the file as it is. The register is held to
 * read-only mode when an undo begins, and each call that an undo makes is held to it again as the call is made, by the same question: an undo that had begun before the mode came on
 * went on to change the PC (c-sec 155421 F4, c-win 161107 F2, c-wire 161032 F2, c-adv 161625 F4). The register and its handlers themselves are run by `rollback.test.ts` and
 * `undoHandlers.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const APP = join(resolve(__dirname, '..', '..', '..', '..'), 'src/main/app.ts');
const text = readFileSync(APP, 'utf8');
const app = ts.createSourceFile(APP, text, ts.ScriptTarget.Latest, true);

function everyNode(node: ts.Node): ts.Node[] {
  return [node, ...node.getChildren(app).flatMap(everyNode)];
}

/** What each property of the object that is the first argument of `new <callee>(...)` is given, as it is written (a property that is only named is given the thing of that name). */
function givenToNew(callee: string): Array<Record<string, string>> {
  return everyNode(app).flatMap((node) => {
    if (!ts.isNewExpression(node) || node.expression.getText(app) !== callee) return [];
    const [first] = node.arguments ?? [];
    if (first === undefined || !ts.isObjectLiteralExpression(first)) return [];
    return [
      Object.fromEntries(
        first.properties.flatMap((property): Array<[string, string]> => {
          if (ts.isPropertyAssignment(property)) {
            return [[property.name.getText(app), property.initializer.getText(app)]];
          }
          return ts.isShorthandPropertyAssignment(property)
            ? [[property.name.getText(app), property.name.getText(app)]]
            : [];
        }),
      ),
    ];
  });
}

describe('app.ts puts the register of what can be undone in', () => {
  it('makes it once, under the emergency stop', () => {
    const made = givenToNew('RollbackRegistry');
    expect(made).toHaveLength(1);
    expect(made[0]?.stop).toBe('stop');
  });

  it('asks read-only mode, for the register and for each call that an undo makes, as the settings have it at that moment', () => {
    const [deps] = givenToNew('RollbackRegistry');
    expect(text).toContain('const readOnlyNow = (): boolean => settings.get().guardian.readOnly;');
    expect(deps?.readOnly).toBe('readOnlyNow');
    expect(deps?.handlers).toBe('() => createUndoHandlers(() => services, readOnlyNow)');
  });
});

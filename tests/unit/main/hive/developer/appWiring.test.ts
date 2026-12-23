/**
 * `app.ts` is the one place where the reading of the project folder is put into the application, and no test runs it: so what it must do is read from the file as it is, and a line that is taken out
 * (or given to nothing) stops the test. The tools are run by the other tests of `src/main/hive/developer`; here is that `app.ts` makes them from the real disk, the drives of this PC, the places that
 * agents are kept out of and the settings as they are when a tool is used, and that the Queen is given them.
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

/** What each property of an object is given, as it is written (`drives,` is given `drives`). */
function properties(object: ts.ObjectLiteralExpression): Record<string, string> {
  return Object.fromEntries(
    object.properties.flatMap((property): Array<[string, string]> => {
      if (ts.isPropertyAssignment(property)) {
        return [
          [property.name.getText(app), property.initializer.getText(app).replace(/\s+/g, ' ')],
        ];
      }
      if (ts.isShorthandPropertyAssignment(property)) {
        return [[property.name.getText(app), property.name.getText(app)]];
      }
      return [];
    }),
  );
}

function givenTo(callee: string): Array<Record<string, string>> {
  return everyNode(app).flatMap((node) => {
    const called = ts.isCallExpression(node) && node.expression.getText(app) === callee;
    if (!called) return [];
    const [first] = node.arguments;
    return first !== undefined && ts.isObjectLiteralExpression(first) ? [properties(first)] : [];
  });
}

describe('app.ts puts the reading of the project folder in', () => {
  it('makes the reader once, over the real disk, the drives of this PC and the places that agents are kept out of', () => {
    const readers = givenTo('createProjectReader');
    expect(readers).toEqual([
      {
        disk: 'createNodeProjectDisk(createLazyFileFlagsPort(), undefined, createLazyPlaceFile())',
        drives: 'drives',
        protectedRoots: '() => protectedRoots',
        profile: "() => app.getPath('home')",
      },
    ]);
  });

  it('makes the tools once, from the switch and the folder of the settings as they are when they are used, and the switch of Guardian that hides secrets', () => {
    const made = givenTo('createDeveloperTools');
    expect(made).toHaveLength(1);
    const [tools] = made;
    expect(tools?.['enabled']).toBe('() => settings.get().ai.agentDeveloper');
    expect(tools?.['folder']).toBe('() => settings.get().ai.developerFolder');
    expect(tools?.['hide']).toBe('() => settings.get().guardian.hideSecrets');
    expect(tools?.['permitted']).toBe("() => settings.get().guardian.fileAccess !== 'deny'");
    expect(tools?.['editable']).toBe('() => settings.get().ai.agentDeveloperEdits');
    expect(tools?.['readOnly']).toBe('readOnlyNow');
    // AG-07c: the command of the tests is the user's, run by the runner of the system, which the tray shows.
    expect(tools?.['testCommand']).toBe('() => settings.get().ai.developerTestCommand');
    // A run under way ends at once when what allows it is switched off, though it is switched on again.
    expect(tools?.['changes']).toBe('(listener) => settings.onChange(listener)');
    expect(tools?.['runner']).toBe(
      'trackCommandRuns(createCommandRunner(), (running) => tray.setCommandRunning(running))',
    );
  });

  it('gives them to the Queen with the other families', () => {
    const [queen] = givenTo('createQueen');
    expect(queen?.['families']).toContain('projectFiles');
  });
});

/**
 * `app.ts` is the one place where the reading of web pages is put into the application, and no test runs it: so what it must do is read from the file as it is, and a line that is taken
 * out (or given to nothing) stops the test. The tool is run by the tests of `src/main/hive/web`, and the connection by those of `src/main/net`; here is only that `app.ts` makes the tool
 * from the real connection and from the switch of the settings as it is when the tool is used (and not as it was when the app began), and that the Queen is given it.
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
        return [[property.name.getText(app), property.initializer.getText(app)]];
      }
      if (ts.isShorthandPropertyAssignment(property)) {
        return [[property.name.getText(app), property.name.getText(app)]];
      }
      return [];
    }),
  );
}

/** The object literal that is the first argument of every call of this function, as the properties that it gives. */
function givenTo(callee: string): Array<Record<string, string>> {
  return everyNode(app).flatMap((node) => {
    const called = ts.isCallExpression(node) && node.expression.getText(app) === callee;
    if (!called) return [];
    const [first] = node.arguments;
    return first !== undefined && ts.isObjectLiteralExpression(first) ? [properties(first)] : [];
  });
}

describe('app.ts puts the reading of web pages in', () => {
  it('makes it once, from the connection that checks every address and from the switch of the settings as it is when it is used', () => {
    const made = givenTo('createWebTools');
    expect(made).toHaveLength(1);
    expect(made[0]).toEqual({
      fetcher: 'createPageFetcher()',
      enabled: '() => settings.get().ai.agentReadPages',
      // The title of a page is cut short before the executor hides what it hides: it is hidden first here, when the user asked for it, as the switch is when the page is read.
      hide: '(text) => (settings.get().guardian.hideSecrets ? hideSensitive(text).text : text)',
    });
    // Nothing else makes a connection for a task to a site that a model chose: the plug-ins' (AG-17), whose sites their approved manifests name, is the only other one, from the same checked connection.
    const fetchers = everyNode(app).filter(
      (node) => ts.isCallExpression(node) && node.expression.getText(app) === 'createPageFetcher',
    );
    expect(fetchers).toHaveLength(2);
    expect(givenTo('createPluginTools').map((given) => given['fetcher'])).toEqual([
      'createPageFetcher()',
    ]);
  });

  it('gives it to the Queen with the other families, in the one list', () => {
    const queens = givenTo('createQueen');
    expect(queens).toHaveLength(1);
    expect(queens[0]?.['families']).toBe(
      '[hiveTools.family, doctor.family, pageReader, projectFiles, pluginTools]',
    );
  });

  // c-wire F3: how a task ended is found among the tools that the Queen's box has, not among those that she is offered: the Scout reads the pages while the bees help, and she is not offered the tool then.
  it('gives the record of how tasks ended every tool that the Queen has, and not only those that she is offered at the moment', () => {
    const made = givenTo('createLearned');
    expect(made).toHaveLength(1);
    expect(made[0]?.['toolNames']).toBe('() => queen?.toolbox.registered() ?? []');
  });
});

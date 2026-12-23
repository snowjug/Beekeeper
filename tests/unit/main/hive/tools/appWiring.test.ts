/**
 * `app.ts` is the one place where the everyday tools of this PC are put into the application, and it is not run by any test: so what it must do is read from the file as it is, and a
 * line that is taken out (or that is given to nothing) stops the test. The tools themselves are run by the tests of `src/main/hive/tools`; here is only that `app.ts` makes them
 * from the right things: the files port and the disk that it reads with, the move that never replaces, the record of what was moved in a document of its own, the audit log, and
 * the private session, and that it gives them to the bar and to the Queen.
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

/** The object literal that is the first argument of every call of this function (or of `new` of this class), as the properties that it gives. */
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

describe('app.ts puts the everyday tools in', () => {
  it('reads the files of the user through one disk, for the port that every file step uses and for the engine that changes files', () => {
    const port = givenTo('createFilePort');
    expect(port).toHaveLength(1);
    expect(port[0]?.['fs']).toBe('diskFs');
    // The disk has what Windows says of a file that Node does not, and which drives are of this PC.
    const disks = everyNode(app).filter(
      (node) =>
        ts.isCallExpression(node) && node.expression.getText(app) === 'createDiskFileSystem',
    );
    expect(disks).toHaveLength(1);
    expect(disks[0]?.getText(app)).toContain('createLazyAttributesPort()');
    expect(disks[0]?.getText(app)).toContain('drives');
    const ops = givenTo('createDiskFileOps');
    expect(ops).toHaveLength(1);
    expect(ops[0]).toEqual({
      fs: 'diskFs',
      flags: 'createLazyFileFlagsPort()',
      move: 'createLazyNoReplaceMove()',
      drives: 'drives',
    });
  });

  it('makes them once, from the files port and the settings as they are when they are used, and gives the engine what touches the PC', () => {
    const made = givenTo('createHiveTools');
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ files: 'filePort', settings: '() => settings.get()' });
    const changes = made[0]?.['changes'] ?? '';
    // The disk operations of the changes are the ones of `createDiskFileOps`, which the test above holds to the disk and the drives.
    expect(changes).toContain('ops: fileOps');
    const fileOps = everyNode(app).filter(
      (node): node is ts.VariableDeclaration =>
        ts.isVariableDeclaration(node) && node.name.getText(app) === 'fileOps',
    );
    expect(fileOps).toHaveLength(1);
    expect(fileOps[0]?.initializer?.getText(app)).toMatch(/^createDiskFileOps\(\{/);
    expect(changes).toContain('protectedPaths: () => protectedRoots');
    expect(changes).toContain('storage: fileChanges');
    expect(changes).toContain('isPrivate: () => privateSession.isOn()');
    expect(changes).toContain('newId: randomUUID');
    // Finding and removing copies (TO-08) reads files and reaches the Recycle Bin through these, on fixed drives only.
    expect(changes).toContain('hashes: createDiskHashes()');
    expect(changes).toContain('trash: createElectronTrash()');
    expect(changes).toContain('isFixed: createLazyFixedDrives()');
  });

  it('gives the summaries (TO-13) the project disk, the drives, one model of the routing, the audit log and the private session', () => {
    const summaries = givenTo('createHiveTools')[0]?.['summaries'] ?? '';
    expect(summaries).toContain('disk: createNodeProjectDisk(createLazyFileFlagsPort())');
    expect(summaries).toContain('protectedPaths: () => protectedRoots');
    expect(summaries).toContain('isLocal: (path) => fileOps.isLocal(path)');
    expect(summaries).toContain('resolve: (path) => fileOps.realpath(path)');
    // The model that is chosen is one of the chat that asks it.
    expect(summaries).toContain('models: createSummaryModels({ chat })');
    expect(summaries).toContain('isPrivate: () => privateSession.isOn()');
    expect(summaries).toContain('audit: summaryAudit(');
  });

  it('tells them when "Keep questions on this PC" turns, so that a summary that a model in the cloud is writing ends at once', () => {
    const conditions = everyNode(app).flatMap((node) =>
      ts.isIfStatement(node) &&
      node.thenStatement.getText(app).replace(/\s+/g, '') === '{hiveTools.refresh();}'
        ? [node.expression.getText(app)]
        : [],
    );
    expect(conditions).toHaveLength(1);
    expect(conditions[0]).toContain('next.ai.localOnly !== previous.ai.localOnly');
  });

  it('writes the record of what was moved to a document of its own in the folder of the data of the user, which is checked as it is read', () => {
    const stores = givenTo('JsonStore').filter((store) =>
      (store['filePath'] ?? '').includes('file-changes.json'),
    );
    expect(stores).toHaveLength(1);
    expect(stores[0]).toMatchObject({
      filePath: "join(paths.userData, 'file-changes.json')",
      defaults: 'emptyJournal',
      parse: 'parseJournalFile',
      // Written ahead of every move, so the move that is on the disk when it returns.
      durable: '{ move: createDurableMove() }',
    });
  });

  it('writes to the audit log of Guardian, with the words left out in a private session', () => {
    const audits = givenTo('fileChangesAudit');
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      append: '(record) => guardianCore.audit().append(record)',
      isPrivate: '() => privateSession.isOn()',
    });
  });

  it('gives its commands to the bar, and its family to the Queen in the one list of families that she is given', () => {
    const assigned = everyNode(app).filter(
      (node) =>
        ts.isBinaryExpression(node) &&
        node.left.getText(app) === 'services.tools' &&
        node.right.getText(app) === 'hiveTools.services',
    );
    expect(assigned).toHaveLength(1);
    const queens = givenTo('createQueen');
    expect(queens).toHaveLength(1);
    const families = (queens[0]?.['families'] ?? '').replace(/[[\]\s]/g, '').split(',');
    expect(families.filter((family) => family === 'hiveTools.family')).toHaveLength(1);
    const uses = everyNode(app).filter(
      (node) => ts.isPropertyAccessExpression(node) && node.getText(app) === 'hiveTools.family',
    );
    expect(uses).toHaveLength(1);
  });

  it('lets go of what a private session kept, and of the plans that waited, when the session ends, and only then, told which tasks are private at that moment', () => {
    const ends = callbacksOf('privateSession.onChange').filter((callback) =>
      callback.getText(app).includes('hiveTools.endPrivateSession('),
    );
    expect(ends).toHaveLength(1);
    expect(ends[0]?.getText(app).replace(/\s+/g, ' ')).toBe(
      '(on) => { if (!on) hiveTools.endPrivateSession(queen?.manager.overview()); }',
    );
  });
});

describe('app.ts and arranging windows', () => {
  it('asks the bar to hold back its hiding while the placer changes a window in a way that gives it the focus: a window that takes the focus must not hide the answer that the person is to read', () => {
    const placers = givenTo('createLazyWindowPlacer');
    expect(placers).toHaveLength(1);
    expect(placers[0]).toEqual({ holdBar: '() => assistant.holdBlur()' });
  });

  it('gives the service that arranges windows the placer, and the table of the names that people know apps by', () => {
    const windows = givenTo('createHiveTools')[0]?.['windows'] ?? '';
    expect(windows).toContain('placer: windowPlacer');
    expect(windows).toContain('knownPrograms: programsOfKnownApp');
  });
});

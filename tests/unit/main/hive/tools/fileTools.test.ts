import { describe, expect, it, vi } from 'vitest';
import { allCommands } from '@main/commands';
import type { BeforeHandoff } from '@main/commands/types';
import { createFileTools, isOpenablePath, OPENABLE_EXTENSIONS } from '@main/hive/tools/fileTools';
import type { FoundFile, MailDraft } from '@main/hive/tools/ports';
import { COMMAND_TOOLS } from '@main/hive/tools/commandTools';
import { Toolbox } from '@main/hive/tools/toolbox';
import { toolDefinition, type HiveTool, type ToolPlan } from '@main/hive/tools/types';
import { NOW, runContext } from '../../commands/helpers';

const REPORT: FoundFile = {
  path: 'C:\\Users\\me\\Documents\\Work\\Q3 Report.docx',
  name: 'Q3 Report.docx',
  folder: 'Documents\\Work',
  modifiedAt: new Date(2026, 10, 3).getTime(),
  sizeBytes: 48_300,
};

const OLD_REPORT: FoundFile = {
  path: 'C:\\Users\\me\\Documents\\Old\\report-2024.pdf',
  name: 'report-2024.pdf',
  folder: 'Documents\\Old',
  modifiedAt: new Date(2024, 2, 9).getTime(),
  sizeBytes: 3_200_000,
};

const ROOTS = ['C:\\Users\\me\\Documents', 'C:\\Users\\me\\Desktop'];

function setup() {
  const find = vi.fn((_query: string, limit: number, _signal: AbortSignal) =>
    Promise.resolve([REPORT, OLD_REPORT].slice(0, limit)),
  );
  const roots = vi.fn((): readonly string[] => ROOTS);
  const open = vi.fn((_path: string, _signal: AbortSignal, _beforeHandoff?: BeforeHandoff) =>
    Promise.resolve(true),
  );
  const compose = vi.fn((_draft: MailDraft, _signal: AbortSignal, _beforeHandoff?: BeforeHandoff) =>
    Promise.resolve(true),
  );
  const built = createFileTools({ files: { roots, find, open }, mail: { compose } });
  const tool = (name: string): HiveTool => {
    const found = built.tools.find((candidate) => candidate.name === name);
    if (found === undefined) throw new Error(`no tool ${name}`);
    return found;
  };
  const module = (id: string) => {
    const found = built.modules.find((candidate) => candidate.id === id);
    if (found === undefined) throw new Error(`no module ${id}`);
    return found;
  };
  const planOf = (name: string, args: unknown): ToolPlan => {
    const chosen = tool(name);
    return chosen.plan(chosen.args.parse(args), { now: NOW });
  };
  return { built, find, roots, open, compose, tool, module, planOf };
}

describe('the paths a task may open', () => {
  it.each([
    'C:\\Users\\me\\Documents\\Report.docx',
    'D:/Work/budget.XLSX',
    'C:\\Users\\me\\Pictures\\holiday photo.JPG',
    'C:\\a\\b.pdf',
    // Windows can redirect Documents or Desktop to a share: the port still holds the file to the folders that are searched.
    '\\\\fileserver\\home$\\me\\Documents\\Report.docx',
    '\\\\fileserver\\Users\\me\\Pictures\\holiday photo.JPG',
    '//fileserver/home/me/Documents/budget.XLSX',
  ])('opens %s', (path) => {
    expect(isOpenablePath(path)).toBe(true);
  });

  it.each([
    ['a program', 'C:\\Windows\\System32\\cmd.exe'],
    ['a script', 'C:\\Users\\me\\run.bat'],
    ['a PowerShell script', 'C:\\Users\\me\\run.ps1'],
    ['a shortcut', 'C:\\Users\\me\\Desktop\\thing.lnk'],
    ['an installer', 'C:\\Users\\me\\Downloads\\setup.msi'],
    ['a screen saver', 'C:\\Users\\me\\x.scr'],
    ['a script host file', 'C:\\Users\\me\\x.vbs'],
    ['a program on a share', '\\\\server\\share\\tools\\run.exe'],
    ['a file with no extension', 'C:\\Users\\me\\Documents\\notes'],
    ['a file that is only an extension', 'C:\\Users\\me\\Documents\\.docx'],
    ['a document made to look like one', 'C:\\Users\\me\\Documents\\invoice.pdf.exe'],
    ['a relative path', 'Documents\\Report.docx'],
    ['a path without a drive', '\\Users\\me\\Report.docx'],
    ['a server with no share', '\\\\server\\Report.docx'],
    ['a share with no file in it', '\\\\server\\share\\'],
    ['a share that is called with an empty name', '\\\\server\\\\Report.docx'],
    ['a share with a dot name', '\\\\server\\..\\Report.docx'],
    ['three slashes', '\\\\\\server\\share\\Report.docx'],
    ['a device path', '\\\\.\\pipe\\Report.docx'],
    ['the long form of a path', '\\\\?\\C:\\Users\\me\\Report.docx'],
    ['the long form of a share', '\\\\?\\UNC\\server\\share\\Report.docx'],
    ['a path that climbs out of a share', '\\\\server\\share\\Docs\\..\\..\\x\\Report.docx'],
    ['a path that climbs out', 'C:\\Users\\me\\Documents\\..\\..\\Windows\\win.ini.txt'],
    ['a path with a dot step', 'C:\\Users\\me\\.\\Report.docx'],
    ['a path with an empty step', 'C:\\Users\\\\Report.docx'],
    ['a folder', 'C:\\Users\\me\\Documents\\'],
    ['a path that is too long', `C:\\${'a'.repeat(500)}.docx`],
    ['a web address', 'https://example.com/report.docx'],
  ])('refuses %s', (_name, path) => {
    expect(isOpenablePath(path)).toBe(false);
  });

  it('never lists a kind of file that can run', () => {
    for (const extension of [
      '.exe',
      '.bat',
      '.cmd',
      '.com',
      '.ps1',
      '.vbs',
      '.js',
      '.jar',
      '.msi',
      '.lnk',
      '.scr',
      '.reg',
      '.dll',
      '.hta',
    ]) {
      expect(OPENABLE_EXTENSIONS.has(extension), extension).toBe(false);
    }
  });
});

describe('the file tools', () => {
  it('are three, with names that no command tool has, and fit in one toolbox with them', () => {
    const { built } = setup();
    expect(built.tools.map((tool) => tool.name)).toEqual([
      'find_files',
      'open_file',
      'compose_email',
    ]);
    const toolbox = new Toolbox([...COMMAND_TOOLS, ...built.tools]);
    expect(toolbox.names()).toHaveLength(COMMAND_TOOLS.length + 3);
    for (const tool of built.tools) {
      const definition = toolDefinition(tool);
      expect(definition.parameters).toMatchObject({ type: 'object', additionalProperties: false });
      expect(definition.description.length).toBeGreaterThan(40);
    }
  });

  it('run hidden commands: the command engine can never be asked for them', () => {
    const { built } = setup();
    const known = new Set(allCommands.map((module) => module.id));
    for (const module of built.modules) {
      expect(known.has(module.id), module.id).toBe(false);
      expect(module.examples).toEqual([]);
      expect(
        module.match(
          {
            raw: 'find files report',
            text: 'find files report',
            tokens: ['find', 'files', 'report'],
          },
          { now: NOW, turns: [] },
        ),
      ).toBeNull();
    }
    expect(new Set(built.modules.map((module) => module.number)).size).toBe(built.modules.length);
    for (const module of built.modules) {
      expect(allCommands.some((command) => command.number === module.number)).toBe(false);
    }
  });
});

describe('find_files', () => {
  it('reads files, so Guardian is asked as for any look at the files, naming the folders it looks in', () => {
    const { planOf } = setup();
    expect(planOf('find_files', { query: 'Q3 report' })).toEqual({
      ok: true,
      command: 'find-files',
      slots: { query: 'Q3 report', limit: 5 },
      gate: {
        kind: 'file.list',
        summary: 'Look for files named "Q3 report"',
        detail: `Looks in: ${ROOTS.join(', ')}`,
        target: { path: ROOTS[0] },
      },
    });
    expect(planOf('find_files', { query: 'x', limit: 10 })).toMatchObject({ slots: { limit: 10 } });
  });

  it('cannot look anywhere when the port has no folder to look in', () => {
    const { tool, roots } = setup();
    roots.mockReturnValueOnce([]);
    const found = tool('find_files');
    expect(found.plan(found.args.parse({ query: 'x' }), { now: NOW })).toEqual({
      ok: false,
      message: 'There is no folder set up to look for files in.',
    });
  });

  it('takes a word or two and a small number, and nothing else', () => {
    const { tool } = setup();
    const args = tool('find_files').args;
    expect(args.safeParse({ query: 'report' }).success).toBe(true);
    for (const bad of [
      {},
      { query: '' },
      { query: 'a\nb' },
      { query: 'x'.repeat(101) },
      { query: 'x', limit: 0 },
      { query: 'x', limit: 11 },
      { query: 'x', folder: 'C:\\' },
    ]) {
      expect(args.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('lists what the port found with the full path of each, and says so when there is nothing', async () => {
    const { module, find } = setup();
    const result = await module('find-files').run({ query: 'report', limit: 5 }, runContext());
    expect(find).toHaveBeenCalledTimes(1);
    expect(find.mock.calls[0]?.[0]).toBe('report');
    expect(result.cards).toHaveLength(1);
    const card = result.cards[0];
    expect(card).toMatchObject({ kind: 'text', title: 'Files named "report"' });
    const markdown = card?.kind === 'text' ? card.markdown : '';
    expect(markdown).toContain('1. Q3 Report.docx (Documents\\Work; 47 KB; changed Nov 3, 2026)');
    expect(markdown).toContain(`   ${REPORT.path}`);
    expect(markdown).toContain('2. report-2024.pdf (Documents\\Old; 3.1 MB; changed Mar 9, 2024)');

    find.mockResolvedValueOnce([]);
    const none = await module('find-files').run({ query: 'zebra', limit: 5 }, runContext());
    expect(none.cards[0]).toMatchObject({ kind: 'status', title: 'No files named "zebra"' });
  });

  it('gives the port the signal of the task, so that a stop ends the search', async () => {
    const { module, find } = setup();
    const controller = new AbortController();
    await module('find-files').run(
      { query: 'report', limit: 3 },
      runContext({ signal: controller.signal }),
    );
    expect(find.mock.calls[0]?.[2]).toBe(controller.signal);
  });
});

describe('open_file', () => {
  it('is a small step on a named file, and is refused for anything that could run', () => {
    const { planOf, tool } = setup();
    expect(planOf('open_file', { path: REPORT.path })).toEqual({
      ok: true,
      command: 'open-file',
      slots: { path: REPORT.path },
      gate: { kind: 'app.open', summary: 'Open Q3 Report.docx', target: { path: REPORT.path } },
      // Windows opens it in the program that the user chose for that kind of file: that program is what the rules are
      // held to.
      opens: { kind: 'file', path: REPORT.path },
    });
    for (const path of [
      'C:\\Windows\\System32\\calc.exe',
      'report.docx',
      'C:\\a\\..\\b.txt',
      'C:\\a\\b.txt\u0000.exe',
    ]) {
      expect(tool('open_file').args.safeParse({ path }).success, path).toBe(false);
    }
  });

  it('gives the port the last word before the file is opened, when the run has one', async () => {
    const { module, open } = setup();
    const beforeHandoff = (): Promise<boolean> => Promise.resolve(true);
    await module('open-file').run({ path: REPORT.path }, { ...runContext(), beforeHandoff });
    expect(open.mock.calls[0]?.[2]).toBe(beforeHandoff);
  });

  it('tells what happened, both ways', async () => {
    const { module, open } = setup();
    const ctx = runContext();
    const done = await module('open-file').run({ path: REPORT.path }, ctx);
    // The port gets the signal of the task, so that a file is not opened after a cancel or the emergency stop.
    expect(open).toHaveBeenCalledWith(REPORT.path, ctx.signal);
    expect(done.cards[0]).toMatchObject({
      kind: 'status',
      tone: 'success',
      title: 'Opened Q3 Report.docx',
    });
    expect(done.failed).toBeUndefined();
    open.mockResolvedValueOnce(false);
    const failed = await module('open-file').run({ path: REPORT.path }, runContext());
    expect(failed.failed).toBe(true);
    expect(failed.cards[0]).toMatchObject({
      kind: 'status',
      tone: 'error',
      title: "I couldn't open Q3 Report.docx",
    });
  });
});

describe('compose_email', () => {
  const draft = {
    to: 'priya@example.com',
    subject: 'Q3 report',
    body: 'Hi Priya,\nThe report is ready.',
  };

  it('is a draft for one address, written for the user to look at, and the step says where it goes', () => {
    const { planOf } = setup();
    expect(planOf('compose_email', draft)).toEqual({
      ok: true,
      command: 'compose-email',
      slots: draft,
      gate: {
        kind: 'message.compose',
        summary: 'Write an e-mail to priya@example.com: "Q3 report"',
        detail: 'Hi Priya,\nThe report is ready.',
      },
      opens: { kind: 'address', scheme: 'mailto' },
    });
    const long = planOf('compose_email', { ...draft, body: `${'word '.repeat(150)}end` });
    expect(long.ok && long.gate?.detail?.length).toBe(300);
  });

  it('refuses an address that is not one, two addresses, a line break in the subject, and a body that will not fit a link', () => {
    const { tool, planOf } = setup();
    const args = tool('compose_email').args;
    for (const bad of [
      { ...draft, to: 'priya' },
      { ...draft, to: 'priya@example.com,eve@evil.com' },
      { ...draft, to: 'priya@example.com\nBcc: eve@evil.com' },
      { ...draft, subject: 'Q3\nBcc: eve@evil.com' },
      { ...draft, subject: '' },
      { ...draft, subject: 'Q3\u200b report' },
      { ...draft, body: '' },
      { ...draft, body: 'x'.repeat(1001) },
      { ...draft, cc: 'eve@evil.com' },
      { ...draft, body: 'a\u0000b' },
      { ...draft, body: 'Hi\u202e Priya' },
      { ...draft, body: '\u2764\u200d\u2764' },
    ]) {
      expect(args.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(
      args.safeParse({
        ...draft,
        subject: 'Q3 \u{1F468}\u200d\u{1F469}\u200d\u{1F467}',
        body: 'Salaam \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645',
      }).success,
    ).toBe(true);
    expect(planOf('compose_email', { ...draft, body: '&'.repeat(1000) })).toEqual({
      ok: false,
      message: 'That draft is too long. Make the body shorter.',
    });
  });

  it('gives the port the task signal and the last word before the draft is opened, when the run has one', async () => {
    const { module, compose } = setup();
    const beforeHandoff = (): Promise<boolean> => Promise.resolve(true);
    const context = { ...runContext(), beforeHandoff };
    await module('compose-email').run(draft, context);
    expect(compose.mock.calls[0]?.[1]).toBe(context.signal);
    expect(compose.mock.calls[0]?.[2]).toBe(beforeHandoff);
    // A run that has none gives the port no last word: the call is what it always was, with the signal.
    const plain = runContext();
    await module('compose-email').run(draft, plain);
    expect(compose).toHaveBeenLastCalledWith(draft, plain.signal);
  });

  it('opens the draft, never sends, and tells the user to look it over', async () => {
    const { module, compose } = setup();
    const context = runContext();
    const result = await module('compose-email').run(draft, context);
    expect(compose).toHaveBeenCalledWith(draft, context.signal);
    expect(result.cards[0]).toMatchObject({
      kind: 'status',
      tone: 'success',
      title: 'Draft to priya@example.com is open',
      detail: 'Look it over and press Send in your mail app.',
    });
    expect(result.failed).toBeUndefined();
    compose.mockResolvedValueOnce(false);
    const failed = await module('compose-email').run(draft, runContext());
    expect(failed.failed).toBe(true);
    expect(failed.cards[0]).toMatchObject({ tone: 'error', title: "I couldn't open a mail draft" });
  });
});

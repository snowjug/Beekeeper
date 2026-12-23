import { describe, expect, it } from 'vitest';
import {
  describeItem,
  MAX_ITEMS,
  MAX_NAME,
  MAX_WORKSPACES,
  WorkspaceItemSchema,
  WorkspaceSchema,
  WorkspacesFileSchema,
  workspaceKey,
  type Workspace,
} from '@shared/hive/tools/workspaces/model';
import { SNAPS } from '@shared/hive/tools/windows/types';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const workspace = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: ID,
  name: 'Writing',
  items: [{ kind: 'app', app: 'word' }],
  ...extra,
});
const ok = (value: unknown): boolean => WorkspaceSchema.safeParse(value).success;

describe('an item of a workspace', () => {
  it.each([
    { kind: 'app', app: 'word' },
    { kind: 'app', app: 'visual studio code', slot: 'left' },
    { kind: 'app', app: 'code.exe', slot: 'middle-third' },
    { kind: 'file', path: 'C:\\Users\\me\\Documents\\plan.docx' },
    { kind: 'file', path: 'D:/work/plan.docx' },
    { kind: 'url', url: 'https://docs.example.com/plan?tab=1#top' },
  ])('takes %j', (item) => {
    expect(WorkspaceItemSchema.parse(item)).toEqual(item);
  });

  it.each([
    ['an item of a kind that is none', { kind: 'script', app: 'x' }],
    ['an item with more than it says', { kind: 'app', app: 'word', title: 'Report' }],
    ['an app with no name', { kind: 'app', app: '   ' }],
    ['an app with a name of 61 characters', { kind: 'app', app: 'a'.repeat(61) }],
    ['an app that is a path', { kind: 'app', app: 'C:\\Windows\\System32\\cmd.exe' }],
    ['an app that is a path of another kind', { kind: 'app', app: '..\\cmd' }],
    ['an app with a switch for a program', { kind: 'app', app: 'cmd /c calc' }],
    ['an app with a control character', { kind: 'app', app: 'word\u0007' }],
    ['an app with a zero-width character', { kind: 'app', app: 'wo\u200brd' }],
    ['an app with a place that is none', { kind: 'app', app: 'word', slot: 'full' }],
    ['a place on a file', { kind: 'file', path: 'C:\\a.txt', slot: 'left' }],
    ['a file with no path', { kind: 'file', path: '' }],
    ['a file with a path that is not complete', { kind: 'file', path: 'Documents\\plan.docx' }],
    [
      'a file with a path that is on a network',
      { kind: 'file', path: '\\\\server\\share\\a.docx' },
    ],
    ['a file with a path with a control character', { kind: 'file', path: 'C:\\a\nb.txt' }],
    ['a file with a path of 401 characters', { kind: 'file', path: `C:\\${'a'.repeat(399)}` }],
    ['a web address that is not https', { kind: 'url', url: 'http://example.com' }],
    ['a web address of a script', { kind: 'url', url: `${'javascript'}:alert(1)` }],
    ['a web address of a file', { kind: 'url', url: 'file:///C:/Windows/win.ini' }],
    [
      'a web address with a name and a password',
      { kind: 'url', url: 'https://me:secret@example.com/' },
    ],
    ['a web address with no host', { kind: 'url', url: 'https:///path' }],
    ['a web address with a control character', { kind: 'url', url: 'https://example.com/\u0007' }],
    ['a web address that is not one', { kind: 'url', url: 'example.com' }],
    [
      'a web address of 2001 characters',
      { kind: 'url', url: `https://example.com/${'a'.repeat(1981)}` },
    ],
  ])('refuses %s', (_what, item) => {
    expect(WorkspaceItemSchema.safeParse(item).success).toBe(false);
  });

  it('takes every place that a window can be snapped to, and no other', () => {
    for (const slot of SNAPS) {
      expect(WorkspaceItemSchema.safeParse({ kind: 'app', app: 'word', slot }).success).toBe(true);
    }
    expect(SNAPS).toHaveLength(14);
  });

  it('takes the name of a program that is only letters and digits, spaces and a few marks', () => {
    for (const app of [
      'word',
      'visual studio code',
      'notepad++',
      'paint.net',
      'node-red',
      'ms_edge',
      '7-zip',
    ]) {
      expect(WorkspaceItemSchema.safeParse({ kind: 'app', app }).success, app).toBe(true);
    }
    for (const app of ['a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b']) {
      expect(WorkspaceItemSchema.safeParse({ kind: 'app', app }).success, app).toBe(false);
    }
  });
});

describe('a workspace', () => {
  it('has an id, a name of one line, and one to eight items', () => {
    expect(ok(workspace())).toBe(true);
    expect(MAX_ITEMS).toBe(8);
    expect(MAX_NAME).toBe(40);
    const many = (count: number) =>
      Array.from({ length: count }, (_unused, index) => ({
        kind: 'app',
        app: `app${String(index)}`,
      }));
    expect(ok(workspace({ items: many(8) }))).toBe(true);
    expect(ok(workspace({ items: many(9) }))).toBe(false);
    expect(ok(workspace({ items: [] }))).toBe(false);
  });

  it.each([
    ['no name', { name: '' }],
    ['a name that is only spaces', { name: '   ' }],
    ['a name of 41 characters', { name: 'a'.repeat(41) }],
    ['a name of two lines', { name: 'Writing\nAnd more' }],
    ['a name with a zero-width space', { name: 'Wri\u200bting' }],
    ['a name with a mark that turns the text round', { name: 'Writing\u202e' }],
    ['no id', { id: undefined }],
    ['an id that is not one', { id: 'writing' }],
    ['an id with a path in it', { id: '../../x' }],
    ['more than it says', { colour: 'red' }],
  ])('refuses %s', (_what, extra) => {
    expect(ok(workspace(extra))).toBe(false);
  });

  it('takes a name of 40 characters, and keeps what the person typed but the space around it', () => {
    const name = 'é'.repeat(40);
    expect(WorkspaceSchema.parse(workspace({ name })).name).toBe(name);
    expect(WorkspaceSchema.parse(workspace({ name: '  My  Writing ' })).name).toBe('My  Writing');
  });

  it('is told apart from another by the name in lower case with one space between the words', () => {
    expect(workspaceKey('My  Writing')).toBe('my writing');
    expect(workspaceKey('  WRITING\t')).toBe('writing');
    expect(workspaceKey('writing')).toBe(workspaceKey('Writing'));
    expect(workspaceKey('my writing')).not.toBe(workspaceKey('mywriting'));
  });

  it('takes a letter that is written in two ways for one letter, and a width that is only a width for none', () => {
    // "é" as one character, and as "e" with an accent after it; and a name typed in wide letters.
    expect(workspaceKey('caf\u00e9')).toBe(workspaceKey('cafe\u0301'));
    expect(workspaceKey('\uff37riting')).toBe(workspaceKey('writing'));
  });
});

describe('the file that holds the workspaces', () => {
  const file = (workspaces: readonly unknown[], version: unknown = 1) => ({ version, workspaces });
  const named = (name: string, id: string): Workspace =>
    WorkspaceSchema.parse(workspace({ name, id }));

  it('is of version 1 and holds none, or up to twenty', () => {
    expect(WorkspacesFileSchema.safeParse(file([])).success).toBe(true);
    expect(MAX_WORKSPACES).toBe(20);
    const many = (count: number) =>
      Array.from({ length: count }, (_unused, index) =>
        workspace({
          name: `Space ${String(index)}`,
          id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        }),
      );
    expect(WorkspacesFileSchema.safeParse(file(many(20))).success).toBe(true);
    expect(WorkspacesFileSchema.safeParse(file(many(21))).success).toBe(false);
  });

  it('is refused when it is of another version, has more than it says, or holds a workspace that is not one', () => {
    expect(WorkspacesFileSchema.safeParse(file([], 2)).success).toBe(false);
    expect(WorkspacesFileSchema.safeParse(file([], '1')).success).toBe(false);
    expect(WorkspacesFileSchema.safeParse({ ...file([]), extra: true }).success).toBe(false);
    expect(WorkspacesFileSchema.safeParse(file([workspace({ items: [] })])).success).toBe(false);
    expect(WorkspacesFileSchema.safeParse({ version: 1 }).success).toBe(false);
  });

  it('is refused when two workspaces have the same id or the same name', () => {
    const one = named('Writing', ID);
    const other = named('Reading', '1f8fad5b-d9cb-469f-a165-70867728950e');
    expect(WorkspacesFileSchema.safeParse(file([one, other])).success).toBe(true);
    expect(WorkspacesFileSchema.safeParse(file([one, { ...other, id: ID }])).success).toBe(false);
    expect(
      WorkspacesFileSchema.safeParse(file([one, { ...other, name: ' WRITING ' }])).success,
    ).toBe(false);
    expect(
      WorkspacesFileSchema.safeParse(file([one, { ...other, name: 'my  writing' }])).success,
    ).toBe(true);
  });

  it('keeps a workspace that was kept under a name that cannot be said, which is not given any more: what the person has is not dropped', () => {
    const old = workspace({ name: 'Work (client A)' });
    expect(WorkspaceSchema.safeParse(old).success).toBe(false);
    const other = workspace({ name: 'Reading', id: '1f8fad5b-d9cb-469f-a165-70867728950e' });
    const read = WorkspacesFileSchema.parse(file([old, other]));
    expect(read.workspaces.map((one) => one.name)).toEqual(['Work (client A)', 'Reading']);
    // What a name may never be, it is not in a file either.
    for (const name of ['', 'a\nb', 'wri\u200bting', 'a'.repeat(41)]) {
      expect(WorkspacesFileSchema.safeParse(file([workspace({ name })])).success, name).toBe(false);
    }
  });
});

describe('what an item is called to the person who sees it', () => {
  it('names a program, and the place that it goes to', () => {
    expect(describeItem({ kind: 'app', app: 'word' })).toBe('word');
    expect(describeItem({ kind: 'app', app: 'code.exe' })).toBe('code');
    expect(describeItem({ kind: 'app', app: 'word', slot: 'left' })).toBe('word, on the left half');
    expect(describeItem({ kind: 'app', app: 'word', slot: 'top-right' })).toBe(
      'word, on the top right corner',
    );
    expect(describeItem({ kind: 'app', app: 'word', slot: 'center' })).toBe('word, in the center');
  });

  it('names a file by its own name and not by the folders that it is in', () => {
    expect(describeItem({ kind: 'file', path: 'C:\\Users\\me\\Documents\\plan.docx' })).toBe(
      'the file plan.docx',
    );
    expect(describeItem({ kind: 'file', path: 'D:/work/a/b.txt' })).toBe('the file b.txt');
  });

  it('names a web address by its site and not by what comes after it', () => {
    expect(describeItem({ kind: 'url', url: 'https://docs.example.com/plan?tab=1#top' })).toBe(
      'the page docs.example.com',
    );
    expect(describeItem({ kind: 'url', url: 'https://example.com:8443/' })).toBe(
      'the page example.com:8443',
    );
  });

  it('puts the name that it holds through what is asked of it, and not the words around the name', () => {
    const quote = (text: string): string => `<${text}>`;
    expect(describeItem({ kind: 'app', app: 'code.exe', slot: 'left' }, quote)).toBe(
      '<code>, on the left half',
    );
    expect(describeItem({ kind: 'file', path: 'D:/work/a/b.txt' }, quote)).toBe('the file <b.txt>');
    expect(describeItem({ kind: 'url', url: 'https://example.com/a?b=1' }, quote)).toBe(
      'the page <example.com>',
    );
  });

  it('never says more than a line can hold', () => {
    expect(
      describeItem({ kind: 'file', path: `C:\\${'a'.repeat(200)}.txt` }).length,
    ).toBeLessThanOrEqual(90);
    expect(
      describeItem({ kind: 'url', url: `https://${'a'.repeat(100)}.example.com/` }).length,
    ).toBeLessThanOrEqual(90);
  });
});

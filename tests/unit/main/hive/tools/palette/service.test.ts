import { describe, expect, it, vi } from 'vitest';
import { SettingsSchema, type Settings } from '@shared/settings';
import type { PaletteItem } from '@shared/hive/tools/palette';
import { createPalette, type PaletteDeps } from '@main/hive/tools/palette/service';
import type { FoundFile } from '@main/hive/tools/ports';
import { rankApps } from '@main/system/appRanking';
import type { InstalledApp } from '@main/system/types';

const file = (name: string, kind: 'file' | 'folder' = 'file'): FoundFile => ({
  path: `C:\\Users\\me\\Documents\\${name}`,
  name,
  folder: 'Documents',
  modifiedAt: 0,
  sizeBytes: 1,
  kind,
});

const COMMANDS = [
  { id: 'search-files', number: 40, title: 'Find files', examples: ['Find PDFs about taxes'] },
  { id: 'open-app', number: 1, title: 'Open apps', examples: ['Open Notepad', 'Launch Paint'] },
  { id: 'lock', number: 20, title: 'Lock the PC', examples: ['Lock my PC'] },
  { id: 'hidden', number: 120, title: 'Hidden find', examples: [] },
];

/** The routing that the palette asks: what "open X" and "start my X workspace" would do. */
function routes(text: string): { commandId: string; slots: unknown } | null {
  const start = /^start my (.+) workspace$/.exec(text);
  if (start?.[1] !== undefined) {
    return { commandId: 'workspace', slots: { action: 'start', name: start[1] } };
  }
  const open = /^open (.+)$/.exec(text);
  if (open?.[1] === undefined) return null;
  // "Paint.NET" reads as a website, and "Dashboard" as Beekeeper's own.
  if (open[1].includes('.')) return { commandId: 'open-website', slots: {} };
  return { commandId: 'open-app', slots: { query: open[1] } };
}

interface World {
  settings: Settings;
  state: {
    private: boolean;
    unavailable: 'off' | 'denied' | null;
    refused: 'read-only' | null;
    works: boolean;
    found: FoundFile[];
    apps: { app: { name: string }; score: number }[];
  };
  opened: string[];
  revealed: string[];
  asked: string[];
  signals: AbortSignal[];
  deps: PaletteDeps;
}

function world(tools: Partial<Settings['tools']> = {}): World {
  const settings: Settings = SettingsSchema.parse({
    tools: { palette: true, paletteFiles: true, files: true, workspaces: true, ...tools },
  });
  const state: World['state'] = {
    private: false,
    unavailable: null,
    refused: null,
    works: true,
    found: [file('budget.xlsx'), file('budget plans', 'folder'), file('budget.exe')],
    apps: [
      { app: { name: 'Budget Buddy' }, score: 0.9 },
      { app: { name: 'Bud Light' }, score: 0.5 },
      { app: { name: 'budget.net' }, score: 0.95 },
    ],
  };
  const opened: string[] = [];
  const revealed: string[] = [];
  const asked: string[] = [];
  const signals: AbortSignal[] = [];
  let id = 0;
  const handoff = (into: string[], path: string) =>
    Promise.resolve(
      state.refused !== null
        ? { ok: false as const, reason: state.refused }
        : (into.push(path), { ok: true as const, value: state.works }),
    );
  const deps: PaletteDeps = {
    settings: () => settings,
    isPrivate: () => state.private,
    commands: () => COMMANDS,
    routes,
    files: {
      unavailable: () => state.unavailable,
      search: (query, _limit, signal) => {
        asked.push(query.words.join(' '));
        signals.push(signal);
        return Promise.resolve({
          ok: true,
          value: {
            query,
            description: '',
            found: state.found,
            truncated: false,
            searched: ['Documents'],
            places: [],
          },
        });
      },
      open: (path) => handoff(opened, path),
      reveal: (path) => handoff(revealed, path),
    },
    apps: { findApps: () => Promise.resolve(state.apps) },
    workspaces: {
      ready: () => true,
      list: () => [
        { id: 'w1', name: 'Budget week', items: [] },
        { id: 'w2', name: 'My reading list', items: [] },
      ],
    },
    newId: () => `ref${(id += 1)}`,
    timeoutMs: 30,
  };
  return { settings, state, opened, revealed, asked, signals, deps };
}

const ids = (items: readonly PaletteItem[]): string[] => items.map((item) => item.id);

describe('the palette', () => {
  it('lists nothing while it is off, and nothing for a letter or a sentence too long', async () => {
    const off = createPalette(world({ palette: false }).deps);
    await expect(off.query('budget', 'quick')).resolves.toEqual({ items: [] });
    await expect(off.query('budget', 'slow')).resolves.toEqual({ items: [] });
    await expect(off.open('ref1')).resolves.toEqual({ ok: false, why: 'off' });
    const on = createPalette(world().deps);
    for (const text of ['b', '  ', 'budget '.repeat(20)]) {
      await expect(on.query(text, 'quick'), text).resolves.toEqual({ items: [] });
    }
  });

  it('lists commands, pages of Settings and workspaces at once, each by words that every typed word begins', async () => {
    const palette = createPalette(world().deps);
    const commands = await palette.query('find', 'quick');
    // Hidden commands (no example) are never listed; the example is one that has the words.
    expect(commands.items).toEqual([
      {
        id: 'command:search-files',
        kind: 'command',
        title: 'Find files',
        example: 'Find PDFs about taxes',
      },
    ]);
    // The verb before a name is left out for everything but the commands: "pa" begins "palette", among the words of the Tools page.
    await expect(palette.query('launch pa', 'quick')).resolves.toEqual({
      items: [
        { id: 'command:open-app', kind: 'command', title: 'Open apps', example: 'Launch Paint' },
        { id: 'settings:tools', kind: 'settings', title: 'Tools', page: 'tools' },
      ],
    });
    expect(ids((await palette.query('open privacy', 'quick')).items)).toEqual(['settings:privacy']);
    expect(ids((await palette.query('keys', 'quick')).items)).toEqual([
      'settings:hotkeys',
      'settings:ai',
    ]);
    await expect(palette.query('budget', 'quick')).resolves.toEqual({
      items: [
        {
          id: 'workspace:w1',
          kind: 'workspace',
          title: 'Budget week',
          text: 'start my budget week workspace',
        },
      ],
    });
    // "My reading list" is found by its words, and started as the command looks it up.
    expect(ids((await palette.query('reading', 'quick')).items)).toEqual(['workspace:w2']);
    await expect(palette.query('zzz', 'quick')).resolves.toEqual({ items: [] });
  });

  it('lists no workspace that the words would not start, none in a private session and none while they are off', async () => {
    const w = world();
    const odd = createPalette({
      ...w.deps,
      routes: () => ({ commandId: 'open-app', slots: { query: 'x' } }),
    });
    await expect(odd.query('budget', 'quick')).resolves.toEqual({ items: [] });
    w.state.private = true;
    await expect(createPalette(w.deps).query('budget', 'quick')).resolves.toEqual({ items: [] });
    const off = createPalette(world({ workspaces: false }).deps);
    await expect(off.query('budget', 'quick')).resolves.toEqual({ items: [] });
  });

  it('lists apps that the words would open, and files by a ref that says open or show', async () => {
    const w = world();
    const { items } = await createPalette(w.deps).query('open budget', 'slow');
    expect(w.asked).toEqual(['budget']);
    expect(items).toEqual([
      { id: 'app:Budget Buddy', kind: 'app', title: 'Budget Buddy', text: 'open budget buddy' },
      {
        id: 'file:ref1',
        kind: 'file',
        title: 'budget.xlsx',
        folder: 'Documents',
        ref: 'ref1',
        action: 'open',
      },
      expect.objectContaining({ title: 'budget plans', action: 'reveal' }),
      expect.objectContaining({ title: 'budget.exe', action: 'reveal' }),
    ]);
    expect(JSON.stringify(items)).not.toContain('C:\\');
  });

  it('lists an app whose name the words begin, and gives a file its whole name, however long', async () => {
    const w = world();
    // "notep" scores under the line for a typo (0.743), and is the beginning of the name.
    w.state.apps = [
      { app: { name: 'Notepad' }, score: 0.743 },
      { app: { name: 'Nothing Like' }, score: 0.6 },
    ];
    const long = 'Q3 board report on the merger of the northern and southern offices, final';
    w.state.found = [file(`${long} APPROVED.docx`), file(`${long} DRAFT.docx`)];
    const { items } = await createPalette(w.deps).query('notep', 'slow');
    expect(items.map((item) => item.title)).toEqual([
      'Notepad',
      `${long} APPROVED.docx`,
      `${long} DRAFT.docx`,
    ]);
  });

  it('lists Notepad for "notep" by the real ranking of apps, as the checklist of Windows says', async () => {
    const w = world();
    const installed = ['Notepad', 'Notion', 'Paint'].map((name): InstalledApp => ({
      name,
      key: name.toLowerCase(),
      kind: 'builtin',
      target: `${name.toLowerCase()}.exe`,
    }));
    const palette = createPalette({
      ...w.deps,
      apps: { findApps: (query, limit) => Promise.resolve(rankApps(query, installed, limit)) },
    });
    expect(ids((await palette.query('notep', 'slow')).items)).toContain('app:Notepad');
    expect(ids((await palette.query('notep', 'slow')).items)).not.toContain('app:Notion');
  });

  it('lists what is listed by now while the packaged apps are being listed, and asks to be asked again', async () => {
    const w = world();
    const notepad = [{ app: { name: 'Notepad' }, score: 0.75 }];
    let listed = false;
    const late = new Promise<typeof notepad>(() => undefined);
    const palette = createPalette({
      ...w.deps,
      apps: {
        findApps: (_query, _limit, options) =>
          listed || options?.indexedOnly === true ? Promise.resolve(notepad) : late,
      },
    });
    const first = await palette.query('notep', 'slow');
    expect(first.again).toBe(true);
    expect(ids(first.items)).toContain('app:Notepad');
    listed = true;
    const again = await palette.query('notep', 'apps');
    expect(again).toEqual({ items: [expect.objectContaining({ id: 'app:Notepad' })] });
  });

  it('waits for the packaged apps when asked for the apps again, however late within the time that Windows takes', async () => {
    vi.useFakeTimers();
    try {
      const w = world();
      const late = new Promise<{ app: { name: string }; score: number }[]>((resolve) =>
        setTimeout(() => resolve([{ app: { name: 'Paint 3D' }, score: 0.75 }]), 6_000),
      );
      const palette = createPalette({ ...w.deps, apps: { findApps: () => late } });
      const asked = palette.query('paint', 'apps');
      await vi.advanceTimersByTimeAsync(6_000);
      expect(ids((await asked).items)).toEqual(['app:Paint 3D']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('looks for no app or file for a sentence, and for no file while its switch is off, in a private session or without permission', async () => {
    const w = world();
    const palette = createPalette(w.deps);
    for (const text of ['bu', 'what is my budget?', 'send the budget to sam today']) {
      await expect(palette.query(text, 'slow'), text).resolves.toEqual({ items: [] });
    }
    expect(w.asked).toEqual([]);
    for (const change of [
      (world_: World) => (world_.settings.tools.paletteFiles = false),
      (world_: World) => (world_.state.private = true),
      (world_: World) => (world_.state.unavailable = 'denied'),
    ]) {
      const other = world();
      change(other);
      expect(ids((await createPalette(other.deps).query('budget', 'slow')).items)).toEqual([
        'app:Budget Buddy',
      ]);
      expect(other.asked).toEqual([]);
    }
  });

  it('waits no longer than its time for an app list that is being read', async () => {
    const w = world();
    const palette = createPalette({
      ...w.deps,
      apps: { findApps: () => new Promise(() => undefined) },
    });
    expect(ids((await palette.query('budget', 'slow')).items)).toEqual([
      'file:ref1',
      'file:ref2',
      'file:ref3',
    ]);
  });

  it('gives nothing for an ask that a newer one overtook, and starts no walk before the one before has ended', async () => {
    const w = world();
    const walks: Array<() => void> = [];
    const search = w.deps.files.search;
    const palette = createPalette({
      ...w.deps,
      // The walk before is waited for, and this test lets it end only after a while: a short time would give up on it under load.
      timeoutMs: 10_000,
      files: {
        ...w.deps.files,
        search: (query, limit, signal) =>
          new Promise((resolve) => {
            walks.push(() => resolve(search(query, limit, signal)));
          }),
      },
    });
    const first = palette.query('budget', 'slow');
    await vi.waitFor(() => expect(walks).toHaveLength(1));
    const second = palette.query('budget plans', 'slow');
    // The walk of the first ask is told to stop; the second waits for it to end.
    await new Promise((done) => setTimeout(done, 5));
    expect(walks).toHaveLength(1);
    walks[0]?.();
    await expect(first).resolves.toEqual({ items: [] });
    await vi.waitFor(() => expect(walks).toHaveLength(2));
    expect(w.signals[0]?.aborted).toBe(true);
    walks[1]?.();
    expect((await second).items.map((item) => item.kind)).toContain('file');
  });

  it('opens what it listed last, and nothing else, and says why when it may not', async () => {
    const w = world();
    const palette = createPalette(w.deps);
    await palette.query('budget', 'slow');
    await expect(palette.open('ref1')).resolves.toEqual({ ok: true });
    await expect(palette.open('ref2')).resolves.toEqual({ ok: true });
    expect(w.opened).toEqual(['C:\\Users\\me\\Documents\\budget.xlsx']);
    expect(w.revealed).toEqual(['C:\\Users\\me\\Documents\\budget plans']);
    await expect(palette.open('ref9')).resolves.toEqual({ ok: false, why: 'gone' });
    w.state.refused = 'read-only';
    await expect(palette.open('ref1')).resolves.toEqual({ ok: false, why: 'read-only' });
    w.state.refused = null;
    w.state.works = false;
    await expect(palette.open('ref1')).resolves.toEqual({ ok: false, why: 'failed' });
    w.state.works = true;
    await palette.query('budget plans', 'slow');
    await expect(palette.open('ref1')).resolves.toEqual({ ok: false, why: 'gone' });
    palette.end();
    await expect(palette.open('ref4')).resolves.toEqual({ ok: false, why: 'gone' });
  });

  it('does not hand a file to Windows that a stop or a switch reached first, but one that the bar left behind', async () => {
    const w = world();
    const handed: string[] = [];
    let release: () => void = () => undefined;
    // As the file port does it: after everything that it awaited, the signal and then the last word.
    const slowly = async (
      path: string,
      signal: AbortSignal,
      beforeHandoff?: () => Promise<boolean>,
    ) => {
      await new Promise<void>((resolve) => (release = resolve));
      if (signal.aborted || (await beforeHandoff?.()) === false) {
        return { ok: true as const, value: false };
      }
      handed.push(path);
      return { ok: true as const, value: true };
    };
    const palette = createPalette({
      ...w.deps,
      files: { ...w.deps.files, open: slowly, reveal: slowly },
    });
    const opened = async (ref: string, meanwhile: () => void) => {
      await palette.query('budget', 'slow');
      const opening = palette.open(ref);
      meanwhile();
      release();
      return opening;
    };
    // A stop, of a file and of a folder to show.
    for (const ref of ['ref1', 'ref5']) {
      await expect(opened(ref, () => expect(palette.end()).toBe(1))).resolves.toEqual({
        ok: false,
        why: 'failed',
      });
    }
    await expect(opened('ref7', () => (w.settings.tools.paletteFiles = false))).resolves.toEqual({
      ok: false,
      why: 'failed',
    });
    w.settings.tools.paletteFiles = true;
    expect(handed).toEqual([]);
    await expect(opened('ref10', () => palette.hide())).resolves.toEqual({ ok: true });
    expect(handed).toEqual(['C:\\Users\\me\\Documents\\budget.xlsx']);
    expect(palette.end()).toBe(0);
  });

  it('forgets everything when it is told that the bar has gone, also what was still being looked for', async () => {
    const w = world();
    let answer: () => void = () => undefined;
    const palette = createPalette({
      ...w.deps,
      apps: {
        findApps: () =>
          new Promise((resolve) => {
            answer = () => resolve(w.state.apps);
          }),
      },
    });
    const asking = palette.query('budget', 'slow');
    await vi.waitFor(() => expect(w.asked).toHaveLength(1));
    palette.end();
    answer();
    await expect(asking).resolves.toEqual({ items: [] });
    await expect(palette.open('ref1')).resolves.toEqual({ ok: false, why: 'gone' });
  });
});

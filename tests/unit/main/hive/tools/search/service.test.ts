import { describe, expect, it } from 'vitest';
import { SettingsSchema, type Settings } from '@shared/settings';
import type { HistoryEntry } from '@shared/cards';
import {
  createUniversalSearch,
  type SearchPorts,
  type UniversalSearchDeps,
} from '@main/hive/tools/search/service';
import type { FoundFile } from '@main/hive/tools/ports';

const signal = new AbortController().signal;

const FILE: FoundFile = {
  path: 'C:\\Users\\me\\Documents\\budget.xlsx',
  name: 'budget.xlsx',
  folder: 'Documents',
  modifiedAt: 0,
  sizeBytes: 1,
  kind: 'file',
};

const asked = (commandId: string | null, text: string): HistoryEntry => ({
  id: text,
  at: 0,
  text,
  source: 'text',
  commandId,
  summary: '',
});

const app = (name: string, score: number) => ({ app: { name }, score });

function world(switches: Partial<Settings['tools']> = {}) {
  const settings: Settings = SettingsSchema.parse({ tools: switches });
  const state = {
    locked: false,
    historyLocked: false,
    filesHeld: null as 'denied' | null,
    searched: ['Documents'],
    stalledFiles: false,
    clipboard: null as 'off' | 'private' | null,
    truncated: false,
    workspacesReady: true,
    slowApps: false,
    findApps: null as (() => Promise<{ app: { name: string }; score: number }[]>) | null,
  };
  const queries: unknown[] = [];
  const deps: UniversalSearchDeps = {
    settings: () => settings,
    files: {
      unavailable: () => state.filesHeld,
      search: (query) => {
        queries.push(query);
        if (state.stalledFiles) return new Promise(() => undefined);
        return Promise.resolve({
          ok: true,
          value: {
            query,
            description: '',
            found: state.searched.length === 0 ? [] : [FILE],
            truncated: state.truncated,
            searched: state.searched,
            places: [],
          },
        });
      },
    },
    workspaces: {
      ready: () => state.workspacesReady,
      list: () => [
        { id: 'w1', name: 'Budget week', items: [] },
        { id: 'w2', name: 'Writing', items: [] },
      ],
    },
    clipboard: { unavailable: () => state.clipboard },
    timeoutMs: 20,
  };
  const ports: SearchPorts = {
    notes: {
      assertReadable: () => {
        if (state.locked) throw new Error('locked');
      },
      list: () => ({
        notes: [
          { id: '1', text: 'Budget review on Friday', createdAt: 0 },
          { id: '2', text: 'Buy milk', createdAt: 0 },
        ],
        total: 2,
      }),
    },
    timers: {
      list: () => [
        {
          id: 't',
          type: 'reminder',
          label: 'send the budget',
          durationMs: 1,
          startedAt: 0,
          endsAt: 5,
          state: 'running',
        },
      ],
    },
    history: {
      assertReadable: () => {
        if (state.historyLocked) throw new Error('locked');
      },
      list: () => [
        asked('search-everything', 'search everything for budget'),
        asked('clipboard-history', 'search my clipboard history for budget'),
        asked('notes', 'take a note budget review on friday'),
        asked('reminder', 'remind me to send the budget'),
        asked(null, 'what is a budget'),
        asked(null, 'What is a budget'),
        asked('search-files', 'find budget files'),
      ],
    },
    apps: {
      findApps: () =>
        state.findApps !== null
          ? state.findApps()
          : state.slowApps
            ? new Promise(() => undefined)
            : Promise.resolve([app('Budget Buddy', 0.9), app('Bud Light', 0.6)]),
    },
  };
  return { settings, state, queries, ports, search: createUniversalSearch(deps) };
}

const EVERY = {
  files: true,
  workspaces: true,
  searchFiles: true,
  searchNotes: true,
  searchReminders: true,
  searchHistory: true,
  searchApps: true,
  searchWorkspaces: true,
  searchClipboard: true,
};

describe('searching everything', () => {
  it('looks in none of the places until the user chooses them, and in those only', async () => {
    const none = world();
    expect(none.search.chosen()).toEqual([]);
    const nothing = await none.search.search('budget', none.ports, signal);
    expect(nothing.skipped.map((skipped) => skipped.why)).toEqual(Array(7).fill('not-chosen'));
    expect(none.queries).toEqual([]);

    const notes = world({ searchNotes: true });
    const found = await notes.search.search('budget', notes.ports, signal);
    expect(found).toMatchObject({ notes: ['Budget review on Friday'], files: [], apps: [] });
    expect(notes.queries).toEqual([]);
  });

  it('finds what holds every word, in each place, and offers the clipboard without reading it', async () => {
    const w = world(EVERY);
    const found = await w.search.search('Budget', w.ports, signal);
    expect(found).toMatchObject({
      files: [FILE],
      notes: ['Budget review on Friday'],
      reminders: [{ label: 'send the budget', endsAt: 5 }],
      apps: ['Budget Buddy'],
      workspaces: ['Budget week'],
      clipboard: true,
      partial: false,
      skipped: [],
    });
    expect(w.queries).toEqual([{ words: ['budget'], kinds: [], extensions: [], include: 'both' }]);
    // The searches themselves are never hits, and the same words asked twice are one.
    expect(found.history).toEqual([
      'take a note budget review on friday',
      'remind me to send the budget',
      'what is a budget',
      'find budget files',
    ]);
  });

  it('gives no words of notes or reminders through the history when those places are not searched', async () => {
    const w = world({ searchHistory: true });
    const found = await w.search.search('budget', w.ports, signal);
    expect(found.history).toEqual(['what is a budget', 'find budget files']);
  });

  it('waits no longer for a disk that does not answer, and says when it looked in no folder or could not read the history', async () => {
    const stalled = world(EVERY);
    stalled.state.stalledFiles = true;
    stalled.state.historyLocked = true;
    const found = await stalled.search.search('budget', stalled.ports, signal);
    expect(found).toMatchObject({ files: [], notes: ['Budget review on Friday'], history: [] });
    expect(found.skipped).toEqual([
      { source: 'files', why: 'slow' },
      { source: 'history', why: 'locked' },
    ]);
    const nowhere = world(EVERY);
    nowhere.state.searched = [];
    const none = await nowhere.search.search('budget', nowhere.ports, signal);
    expect(none.skipped).toEqual([{ source: 'files', why: 'failed' }]);
  });

  it('shows nothing of a place that was taken back while something slow was looked at', async () => {
    const w = world(EVERY);
    let answer: (found: { app: { name: string }; score: number }[]) => void = () => undefined;
    w.state.findApps = () => new Promise((resolve) => (answer = resolve));
    const searching = w.search.search('budget', w.ports, signal);
    await Promise.resolve();
    w.state.filesHeld = 'denied';
    w.settings.tools.searchNotes = false;
    answer([app('Budget Buddy', 0.9)]);
    const found = await searching;
    expect(found).toMatchObject({ files: [], notes: [], apps: ['Budget Buddy'] });
    expect(found.skipped).toEqual([
      { source: 'files', why: 'denied' },
      { source: 'notes', why: 'off' },
    ]);
    // A request in the history that was about notes is not shown either.
    expect(found.history).not.toContain('take a note budget review on friday');
  });

  it('says what it did not look at and why, never "nothing" for what it could not read', async () => {
    const w = world(EVERY);
    w.state.locked = true;
    w.state.clipboard = 'private';
    w.state.workspacesReady = false;
    w.state.slowApps = true;
    w.state.truncated = true;
    const found = await w.search.search('budget', w.ports, signal);
    expect(found.partial).toBe(true);
    expect(found.skipped).toEqual([
      { source: 'notes', why: 'locked' },
      { source: 'apps', why: 'slow' },
      { source: 'workspaces', why: 'locked' },
      { source: 'clipboard', why: 'private' },
    ]);
    expect(found.clipboard).toBe(false);
    w.settings.tools.workspaces = false;
    w.state.slowApps = false;
    const off = await w.search.search('budget', w.ports, signal);
    expect(off.skipped).toContainEqual({ source: 'workspaces', why: 'off' });
  });
});

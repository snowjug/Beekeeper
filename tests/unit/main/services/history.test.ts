import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '@shared/cards';
import { StoreLockedError } from '@shared/storeLocked';
import {
  MAX_HISTORY_ENTRIES,
  createHistoryService,
  emptyHistoryFile,
  openHistoryStore,
  parseHistoryFile,
} from '@main/services/history';
import { memoryStore } from '../commands/productivity/fakes';

type NewEntry = Omit<HistoryEntry, 'id'>;

function entry(text: string, overrides: Partial<NewEntry> = {}): NewEntry {
  return { at: 1_000, text, source: 'text', commandId: null, summary: '', ...overrides };
}

function setup() {
  let counter = 0;
  const history = createHistoryService({
    store: memoryStore(emptyHistoryFile),
    now: () => 99_000,
    newId: () => {
      counter += 1;
      return `h${counter}`;
    },
  });
  return history;
}

describe('history service', () => {
  it('adds entries and lists them newest first', () => {
    const history = setup();
    expect(
      history.add(entry('what time is it', { commandId: 'time', summary: '3:42 PM' })),
    ).toEqual({
      id: 'h1',
      at: 1_000,
      text: 'what time is it',
      source: 'text',
      commandId: 'time',
      summary: '3:42 PM',
    });
    history.add(entry('open notepad', { at: 2_000, source: 'voice' }));
    expect(history.list().map((item) => item.text)).toEqual(['open notepad', 'what time is it']);
  });

  it('trims, clamps and falls back to the clock when the time is invalid', () => {
    const history = setup();
    const added = history.add(
      entry('  hello  ', { at: Number.NaN, summary: `  ${'s'.repeat(500)} ` }),
    );
    expect(added.text).toBe('hello');
    expect(added.at).toBe(99_000);
    expect(added.summary).toHaveLength(300);
    expect(history.add(entry('y'.repeat(5_000))).text).toHaveLength(1_000);
  });

  it('keeps the last 200 interactions', () => {
    const history = setup();
    for (let index = 0; index < MAX_HISTORY_ENTRIES + 5; index += 1) {
      history.add(entry(`question ${index}`));
    }
    const all = history.list();
    expect(all).toHaveLength(MAX_HISTORY_ENTRIES);
    expect(all[0]?.text).toBe(`question ${MAX_HISTORY_ENTRIES + 4}`);
    expect(all[all.length - 1]?.text).toBe('question 5');
  });

  it('searches text and summary case-insensitively, requiring every word', () => {
    const history = setup();
    history.add(entry('Set a timer for 5 minutes', { summary: 'Timer set' }));
    history.add(entry('weather in Paris', { summary: 'Sunny, 21 degrees' }));
    history.add(entry('what is the weather', { summary: 'Rain tomorrow' }));

    expect(history.list('WEATHER').map((item) => item.text)).toEqual([
      'what is the weather',
      'weather in Paris',
    ]);
    expect(history.list('sunny paris')).toHaveLength(1);
    expect(history.list('timer minutes')).toHaveLength(1);
    expect(history.list('weather timer')).toEqual([]);
    expect(history.list('')).toHaveLength(3);
  });

  it('applies the limit', () => {
    const history = setup();
    for (let index = 0; index < 5; index += 1) history.add(entry(`q${index}`));
    expect(history.list(undefined, 2).map((item) => item.text)).toEqual(['q4', 'q3']);
    expect(history.list(undefined, 0)).toEqual([]);
    expect(history.list(undefined, -1)).toEqual([]);
  });

  it('clears the history and reports how many entries were removed', () => {
    const history = setup();
    history.add(entry('a'));
    history.add(entry('b'));
    expect(history.clear()).toBe(2);
    expect(history.clear()).toBe(0);
    expect(history.list()).toEqual([]);
  });

  it('hands out copies', () => {
    const history = setup();
    history.add(entry('original'));
    const [first] = history.list();
    if (first === undefined) throw new Error('expected an entry');
    first.text = 'tampered';
    expect(history.list()[0]?.text).toBe('original');
  });
});

describe('history remove: a request, or the requests of a conversation (ME-03)', () => {
  function filled() {
    const history = setup();
    for (const text of ['a', 'b', 'c', 'd', 'e']) history.add(entry(text, { at: 1_000 }));
    return history;
  }

  it('takes the named requests out, says how many there were, and keeps the others in their order', () => {
    const history = filled();
    const ids = history.list().map((item) => item.id);
    // h5 is the newest: e, d, c, b, a.
    expect(ids).toEqual(['h5', 'h4', 'h3', 'h2', 'h1']);
    expect(history.remove(['h4', 'h2'])).toBe(2);
    expect(history.list().map((item) => item.text)).toEqual(['e', 'c', 'a']);
    expect(history.remove(['h5'])).toBe(1);
    expect(history.list().map((item) => item.text)).toEqual(['c', 'a']);
  });

  it('says none for names that are not there, for none, and for a name that was removed; a name given twice is one', () => {
    const history = filled();
    expect(history.remove([])).toBe(0);
    expect(history.remove(['nobody', 'h99'])).toBe(0);
    expect(history.list()).toHaveLength(5);
    expect(history.remove(['h3', 'h3', 'h3'])).toBe(1);
    expect(history.remove(['h3'])).toBe(0);
    expect(history.list()).toHaveLength(4);
  });

  it('does not touch a request by the text that it has, and finds the search as it did', () => {
    const history = filled();
    history.remove(['h1']);
    expect(history.list('a')).toEqual([]);
    expect(history.list('b').map((item) => item.id)).toEqual(['h2']);
  });

  it('is kept: what was removed does not come back when the file is read again, and the rest does', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'beekeeper-history-remove-'));
    try {
      const filePath = join(dir, 'history.json');
      const store = openHistoryStore(filePath);
      let counter = 0;
      const history = createHistoryService({ store, newId: () => `h${(counter += 1)}` });
      for (const text of ['one', 'two', 'three']) history.add(entry(text));
      expect(history.remove(['h2'])).toBe(1);
      // What `flush` says is what the file holds when it comes back.
      expect(await history.flush()).toBe(true);
      const reloaded = createHistoryService({ store: openHistoryStore(filePath) });
      expect(reloaded.list().map((item) => item.text)).toEqual(['three', 'one']);
      expect(readFileSync(filePath, 'utf8')).not.toContain('two');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the note of a task (UX-15)', () => {
  const running = { state: 'running' as const, steps: 0 };
  const failed = { state: 'failed' as const, steps: 2 };

  it('is kept with the request that started it, written over once the task is over, and taken away when nothing is to be said of it', () => {
    const history = setup();
    const first = history.add(entry('sort out my desk', { task: running }));
    const other = history.add(entry('open notepad'));
    expect(history.list().map((item) => item.task)).toEqual([undefined, running]);

    expect(history.noteTask(first.id, failed)).toBe(true);
    expect(history.list().map((item) => item.task)).toEqual([undefined, failed]);

    expect(history.noteTask(first.id, null)).toBe(true);
    const [, plain] = history.list();
    expect(plain).toEqual({ ...first, task: undefined });
    expect(plain).not.toHaveProperty('task');
    expect(history.list().find((item) => item.id === other.id)).toEqual(other);
  });

  it('is not written for a request that is not there, nor to a file that cannot be written now', () => {
    const history = setup();
    history.add(entry('open notepad'));
    expect(history.noteTask('h9', failed)).toBe(false);
    const store = memoryStore(emptyHistoryFile);
    const locked = createHistoryService({ store, newId: () => 'x' });
    locked.add(entry('sort out my desk', { task: running }));
    vi.spyOn(store, 'update').mockImplementation(() => {
      throw new StoreLockedError();
    });
    expect(locked.noteTask('x', failed)).toBe(false);
  });

  it('cannot be changed by whoever is given the list', () => {
    const history = setup();
    const added = history.add(entry('sort out my desk', { task: running }));
    added.task!.steps = 7;
    history.list()[0]!.task!.steps = 9;
    expect(history.list()[0]?.task).toEqual(running);
  });

  it('is read back from the file, and a task that the file holds as running counts as stopped', () => {
    const good = { id: 'a', at: 1, text: 'hi', source: 'voice', commandId: null, summary: 's' };
    const read = (task: unknown) =>
      parseHistoryFile({ version: 1, entries: [{ ...good, task }] }).entries[0];
    expect(read({ state: 'done', steps: 3 })?.task).toEqual({ state: 'done', steps: 3 });
    expect(read({ state: 'running', steps: 1 })?.task).toEqual({ state: 'stopped', steps: 1 });
    expect(read({ state: 'failed', steps: 1e9 })?.task).toEqual({ state: 'failed', steps: 1000 });
    for (const damaged of [
      'done',
      null,
      { state: 'won', steps: 1 },
      { state: 'done', steps: -1 },
      { state: 'done', steps: 1.5 },
      { state: 'done' },
      { state: 'done', steps: 1, answer: 'secret' },
    ]) {
      const entry = read(damaged);
      expect(entry, JSON.stringify(damaged)).toBeDefined();
      if (typeof damaged === 'object' && damaged !== null && 'answer' in damaged) {
        expect(entry?.task).toEqual({ state: 'done', steps: 1 });
      } else {
        expect(entry).not.toHaveProperty('task');
      }
    }
  });
});

describe('history recall (Up arrow)', () => {
  it('walks back through the most recent user texts', () => {
    const history = setup();
    ['one', 'two', 'three'].forEach((text) => history.add(entry(text)));
    expect([0, 1, 2, 3].map((offset) => history.recall(offset))).toEqual([
      'three',
      'two',
      'one',
      null,
    ]);
  });

  it('collapses consecutive repeats but not distant ones', () => {
    const history = setup();
    ['a', 'a', 'b', 'a', 'a', 'a'].forEach((text) => history.add(entry(text)));
    expect([0, 1, 2, 3].map((offset) => history.recall(offset))).toEqual(['a', 'b', 'a', null]);
  });

  it('skips blank texts and treats different spellings as different lines', () => {
    const history = setup();
    ['Hello', '   ', 'hello', ''].forEach((text) => history.add(entry(text)));
    expect([0, 1, 2].map((offset) => history.recall(offset))).toEqual(['hello', 'Hello', null]);
  });

  it('rejects offsets that make no sense', () => {
    const history = setup();
    history.add(entry('one'));
    expect(history.recall(-1)).toBeNull();
    expect(history.recall(0.5)).toBeNull();
    expect(history.recall(Number.NaN)).toBeNull();
    expect(setup().recall(0)).toBeNull();
  });
});

describe('history persistence', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'beekeeper-history-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // c-wire 104955 F1: a task that is under way when the app quits is written as running by the flush of the quit (no finished view comes), and is read as stopped at the next start.
  it('reads a task that was still under way when the program ended as stopped', () => {
    const filePath = join(dir, 'history.json');
    const store = openHistoryStore(filePath);
    createHistoryService({ store }).add(
      entry('sort out my desk', { task: { state: 'running', steps: 0 } }),
    );
    store.flushSync();
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toMatchObject({
      entries: [{ task: { state: 'running' } }],
    });
    const reloaded = createHistoryService({ store: openHistoryStore(filePath) });
    expect(reloaded.list()[0]?.task).toEqual({ state: 'stopped', steps: 0 });
  });

  it('is stored as JSON and reloaded', async () => {
    const filePath = join(dir, 'history.json');
    const store = openHistoryStore(filePath);
    createHistoryService({ store }).add(entry('open notepad', { commandId: 'open-app' }));
    await store.flush();
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toMatchObject({
      version: 1,
      entries: [{ text: 'open notepad', commandId: 'open-app' }],
    });
    const reloaded = createHistoryService({ store: openHistoryStore(filePath) });
    expect(reloaded.list()[0]?.text).toBe('open notepad');
    expect(reloaded.recall(0)).toBe('open notepad');
  });
});

describe('parseHistoryFile', () => {
  const good = { id: 'a', at: 1, text: 'hi', source: 'voice', commandId: null, summary: 's' };

  it('keeps valid entries and drops damaged ones', () => {
    const parsed = parseHistoryFile({
      version: 1,
      entries: [
        good,
        { ...good, id: '' },
        { ...good, id: 'b', source: 'fax' },
        { ...good, id: 'c', at: 'now' },
        { ...good, id: 'd', commandId: 7 },
        { ...good, id: 'e', text: 5 },
        { ...good, id: 'f', commandId: 'timer', text: 'x'.repeat(2_000), summary: 'y'.repeat(900) },
        'junk',
      ],
    });
    expect(parsed.entries.map((item) => item.id)).toEqual(['a', 'f']);
    expect(parsed.entries[1]?.text).toHaveLength(1_000);
    expect(parsed.entries[1]?.summary).toHaveLength(300);
  });

  it('limits the number of entries', () => {
    const entries = Array.from({ length: MAX_HISTORY_ENTRIES + 10 }, (_, index) => ({
      ...good,
      id: `h${index}`,
    }));
    expect(parseHistoryFile({ version: 1, entries }).entries).toHaveLength(MAX_HISTORY_ENTRIES);
  });

  it('rejects files that are not history documents', () => {
    expect(() => parseHistoryFile(null)).toThrow();
    expect(() => parseHistoryFile({ version: 2, entries: [] })).toThrow();
    expect(() => parseHistoryFile({ version: 1, entries: {} })).toThrow();
  });
});

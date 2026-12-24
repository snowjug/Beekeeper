/**
 * The conversation kept across a restart (LV-14): what is written of the turns, what is brought back from it and the saved
 * requests, and that it is erased as soon as nothing of it may be kept, over a folder of files that can fail.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ConversationTurn, HistoryEntry } from '@shared/cards';
import {
  createContextKeeper,
  owedMarkFile,
  removeContextFiles,
} from '@main/hive/extras/context/compose';
import { earlierRequests } from '@main/ai/prompt';
import { contextCodec } from '@main/hive/extras/context/codec';
import { restoredFrom, type OwedMark } from '@main/hive/extras/context/keeper';
import { MemoryWriteError } from '@main/memory/ports';
import type { SecretCipher } from '@main/services/secureKeys';
import { createFakeLogger } from '../../../commands/helpers';
import { FakeFiles } from '../support/fakes';

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;

function secret(): SecretCipher & { signedIn: boolean } {
  const cipher = {
    signedIn: true,
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from([...plain].reverse().join(''), 'utf8'),
    decryptString: (sealed: Buffer) => {
      if (!cipher.signedIn) throw new Error('sealed for another user');
      return [...sealed.toString('utf8')].reverse().join('');
    },
  };
  return cipher;
}

const turn = (id: string, over: Partial<ConversationTurn> = {}): ConversationTurn => ({
  id: `turn-${id}`,
  at: NOW,
  text: `request ${id}`,
  commandId: null,
  historyId: id,
  keep: true,
  ...over,
});

const row = (id: string, over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id,
  at: NOW,
  text: `request ${id}`,
  source: 'text',
  commandId: null,
  summary: 'done',
  ...over,
});

const WEATHER = turn('a', {
  commandId: 'weather',
  slots: { question: 'rain', day: 1 },
  context: { place: 'London, England', focusDay: 1 },
});

/** What outlives the program of the erases that are owed, as the disk would keep it: each in a mark of its own. */
function fakeMark(): OwedMark {
  const marks = new Set<string>();
  return {
    set: (token) => {
      marks.add(token);
    },
    clear: () => {
      marks.clear();
    },
    read: () => (marks.size === 0 ? null : [...marks]),
  };
}

function setup(files = new FakeFiles(), mark = fakeMark()) {
  const state = {
    turns: [] as ConversationTurn[],
    enabled: true,
    isPrivate: false,
    removeFails: false,
    removed: 0,
  };
  const cipher = secret();
  const logger = createFakeLogger();
  const keeper = createContextKeeper({
    dir: '/nowhere',
    secret: cipher,
    files,
    mark,
    remove: () => {
      if (state.removeFails) throw new Error('EPERM');
      state.removed += 1;
      files.stored.clear();
    },
    enabled: () => state.enabled,
    isPrivate: () => state.isPrivate,
    turns: () => state.turns,
    logger,
  });
  return { keeper, files, state, cipher, logger, mark };
}

/** What a program that starts over these files brings back, with these saved requests (newest first). */
async function restart(
  files: FakeFiles,
  rows: HistoryEntry[],
  now = NOW + MINUTE,
  mark = fakeMark(),
) {
  const next = setup(files, mark);
  const turns = next.keeper.restore(rows, now);
  await next.keeper.idle();
  return turns;
}

describe('the kept conversation', () => {
  it('brings back the turns with their words from the history, their order and the follow-ups that still hold', async () => {
    const w = setup();
    w.state.turns = [
      WEATHER,
      turn('b', { commandId: 'organize-files', context: { found: ['C:/x'] } }),
      turn('c', { commandId: 'timer', context: { awaiting: 'duration' } }),
    ];
    await w.keeper.sync();
    const rows = [
      row('c', { commandId: 'timer' }),
      row('b', { commandId: 'organize-files' }),
      row('a', { commandId: 'weather', text: 'will it rain in London tomorrow' }),
    ];
    expect(await restart(w.files, rows)).toEqual([
      {
        id: 'restored-a',
        at: NOW,
        text: 'will it rain in London tomorrow',
        commandId: 'weather',
        slots: { question: 'rain' },
        context: { place: 'London, England', focusDay: 1 },
        historyId: 'a',
        keep: true,
        restored: true,
      },
      {
        id: 'restored-b',
        at: NOW,
        text: 'request b',
        commandId: 'organize-files',
        historyId: 'b',
        keep: true,
        restored: true,
      },
      {
        id: 'restored-c',
        at: NOW,
        text: 'request c',
        commandId: null,
        historyId: 'c',
        keep: true,
        restored: true,
      },
    ]);
  });

  it('gives no model, after restarts either, the words that a lookup of the user’s own things was asked (c-sec 000539 F1)', async () => {
    const w = setup();
    const words = 'show my notes about the acquisition';
    w.state.turns = [turn('a', { commandId: 'notes', text: words })];
    await w.keeper.sync();
    const rows = [row('a', { commandId: 'notes', text: words })];
    const once = await restart(w.files, rows);
    expect(once).toHaveLength(1);
    expect(earlierRequests(once)).toBe('');
    // Kept again from what was brought back, and brought back once more.
    const again = setup(w.files);
    again.state.turns = once;
    await again.keeper.sync();
    expect(earlierRequests(await restart(w.files, rows))).toBe('');
  });

  it('gives no model, after restarts either, the words of a timer that was named before "timer" (c-wire 234819 F1)', async () => {
    const w = setup();
    const words = 'start a 10 minute blood test timer';
    const slots = { action: 'start', durationMs: 600_000, label: 'Blood test' };
    w.state.turns = [turn('a', { commandId: 'timer', text: words, slots })];
    await w.keeper.sync();
    const rows = [row('a', { commandId: 'timer', text: words })];
    const once = await restart(w.files, rows);
    expect(once).toHaveLength(1);
    expect(earlierRequests(once)).toBe('');
    // Kept again from what was brought back, which has no slots any more.
    const again = setup(w.files);
    again.state.turns = once;
    await again.keeper.sync();
    expect(earlierRequests(await restart(w.files, rows))).toBe('');
  });

  it('keeps the weather follow-up only when all of what it asked is kept as it was', async () => {
    const w = setup();
    w.state.turns = [turn('a', { ...WEATHER, context: { place: 'x\ny', focusDay: 1 } })];
    await w.keeper.sync();
    const [restored] = await restart(w.files, [row('a', { commandId: 'weather' })]);
    expect(restored).toMatchObject({ commandId: null });
    expect(restored).not.toHaveProperty('context');
  });

  it('holds no words of a request in what it writes', async () => {
    const w = setup();
    w.state.turns = [turn('a', { text: 'zebra crossing words' })];
    await w.keeper.sync();
    // The fake cipher reverses the key, not the document: the document is sealed with AES under it.
    expect(Buffer.from(w.files.stored.get('memory.bin') ?? []).toString('utf8')).not.toContain(
      'zebra',
    );
    expect((await restart(w.files, [row('a', { text: 'from the history' })]))[0]?.text).toBe(
      'from the history',
    );
  });

  it('keeps nothing when the newest turn is not one to keep, or an older one would stand for it', async () => {
    const w = setup();
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    expect(w.files.stored.size).toBe(2);
    w.state.turns = [turn('a'), turn('b', { keep: false })];
    await w.keeper.sync();
    expect(w.files.stored.size).toBe(0);
    w.state.turns = [turn('a'), turn('b', { historyId: undefined })];
    await w.keeper.sync();
    expect(w.files.stored.size).toBe(0);
  });

  it.each([
    ['a private session', (state: ReturnType<typeof setup>['state']) => (state.isPrivate = true)],
    ['the switch off', (state: ReturnType<typeof setup>['state']) => (state.enabled = false)],
    ['a clear', (state: ReturnType<typeof setup>['state']) => (state.turns = [])],
  ])('is erased by %s, and a restart brings nothing back', async (_name, change) => {
    const w = setup();
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    change(w.state);
    await w.keeper.sync();
    expect(w.files.stored.size).toBe(0);
    expect(await restart(w.files, [row('a')])).toEqual([]);
  });

  it('writes an empty document in place of one whose files cannot be removed', async () => {
    const w = setup();
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    w.state.removeFails = true;
    w.state.isPrivate = true;
    await w.keeper.sync();
    expect(w.files.stored.size).toBe(2);
    expect(await restart(w.files, [row('a')])).toEqual([]);
    expect(w.logger.warn).not.toHaveBeenCalledWith(
      'The kept conversation could not be erased: it is tried again',
    );
  });

  it('erases what a write could not replace, which may hold what was deleted since', async () => {
    const w = setup();
    w.state.turns = [turn('a'), turn('b')];
    await w.keeper.sync();
    w.state.turns = [turn('b')];
    w.files.plan('memory.bin', { fail: new Error('EPERM') });
    await w.keeper.sync();
    expect(w.files.stored.size).toBe(0);
  });

  it('makes no file and writes nothing for one who never switched it on', async () => {
    const w = setup();
    w.state.enabled = false;
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    await w.keeper.sync();
    expect(w.files.writes()).toEqual([]);
    expect(w.state.removed).toBe(1);
  });

  it('is erased at the start when the switch is off, or when it cannot be opened', async () => {
    const w = setup();
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    const locked = setup(w.files);
    locked.cipher.signedIn = false;
    expect(locked.keeper.restore([row('a')], NOW)).toEqual([]);
    await locked.keeper.idle();
    expect(w.files.stored.size).toBe(0);

    w.state.turns = [turn('a')];
    await w.keeper.sync();
    const off = setup(w.files);
    off.state.enabled = false;
    expect(off.keeper.restore([row('a')], NOW)).toEqual([]);
    await off.keeper.idle();
    expect(w.files.stored.size).toBe(0);
  });

  it('erases at the next change, or at the end of the program, what it could not erase when it should', async () => {
    const w = setup();
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    w.state.removeFails = true;
    w.files.plan('memory.bin', { fail: new Error('EPERM') });
    w.state.isPrivate = true;
    await w.keeper.sync();
    expect(w.files.stored.size).toBe(2);
    expect(w.logger.warn).toHaveBeenCalledWith(
      'The kept conversation could not be erased: it is tried again',
    );
    w.state.isPrivate = false;
    w.state.turns = [];
    w.state.removeFails = false;
    w.keeper.settle();
    await w.keeper.idle();
    expect(w.files.stored.size).toBe(0);
    w.keeper.settle();
    expect(w.keeper.busy()).toBe(false);
  });

  it('brings back nothing that it could not erase, in a program that starts later either, and erases it then', async () => {
    const w = setup();
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    w.state.removeFails = true;
    w.files.plan('memory.bin', { fail: new Error('EPERM') });
    w.state.isPrivate = true;
    await w.keeper.sync();
    expect(w.files.stored.size).toBe(2);
    // The program ends here: the private session was in its memory only, and the files are still there for the next one.
    const locked = setup(w.files, w.mark);
    locked.state.removeFails = true;
    locked.files.plan('memory.bin', { fail: new Error('EPERM') });
    expect(locked.keeper.restore([row('a')], NOW)).toEqual([]);
    await locked.keeper.idle();
    expect(w.mark.read()).not.toBeNull();

    const freed = setup(w.files, w.mark);
    expect(freed.keeper.restore([row('a')], NOW)).toEqual([]);
    await freed.keeper.idle();
    expect(w.files.stored.size).toBe(0);
    expect(w.mark.read()).toBeNull();
    // What is kept after that is brought back as ever.
    freed.state.turns = [turn('b')];
    await freed.keeper.sync();
    expect(await restart(w.files, [row('b')], NOW + MINUTE, w.mark)).toHaveLength(1);
  });

  it('forgets that an erase was owed once what is kept has been written again in place of it', async () => {
    const w = setup();
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    w.state.removeFails = true;
    w.files.plan('memory.bin', { fail: new Error('EPERM') });
    w.state.isPrivate = true;
    await w.keeper.sync();
    w.state.isPrivate = false;
    w.state.turns = [turn('b')];
    await w.keeper.sync();
    expect(w.mark.read()).toBeNull();
    expect(await restart(w.files, [row('b'), row('a')], NOW + MINUTE, w.mark)).toHaveLength(1);
  });

  it('brings back what was kept after an erase whose mark could not be taken away, and takes it away when it can (c-cor 155835 F1)', async () => {
    const mark = fakeMark();
    const takeAway = mark.clear.bind(mark);
    let held = true;
    mark.clear = () => {
      if (held) throw new Error('EBUSY');
      takeAway();
    };
    const w = setup(new FakeFiles(), mark);
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    w.state.isPrivate = true;
    await w.keeper.sync();
    w.state.isPrivate = false;
    w.state.turns = [turn('b')];
    await w.keeper.sync();
    expect(mark.read()).not.toBeNull();

    expect(await restart(w.files, [row('b'), row('a')], NOW + MINUTE, mark)).toHaveLength(1);
    expect(w.files.stored.size).toBe(2);
    held = false;
    expect(await restart(w.files, [row('b'), row('a')], NOW + MINUTE, mark)).toHaveLength(1);
    expect(mark.read()).toBeNull();
  });

  it('brings back what was written after an erase of an unsaved change, also the turns that the older document held (c-adv 171426 F2)', async () => {
    const mark = fakeMark();
    mark.clear = () => {
      throw new Error('EBUSY');
    };
    const w = setup(new FakeFiles(), mark);
    w.state.turns = [turn('a'), turn('b')];
    await w.keeper.sync();
    w.state.turns = [turn('b')];
    w.files.plan('memory.bin', { fail: new Error('EPERM') });
    await w.keeper.sync();
    w.state.turns = [turn('b'), turn('c')];
    await w.keeper.sync();
    const back = await restart(w.files, [row('c'), row('b')], NOW + MINUTE, mark);
    expect(back.map((one) => one.historyId)).toEqual(['b', 'c']);
  });

  it('erases what was written after an earlier erase when a later one is owed, though the earlier mark stayed (c-adv 190728 F2, c-sec 192018 F1)', async () => {
    const mark = fakeMark();
    mark.clear = () => {
      throw new Error('EBUSY');
    };
    const w = setup(new FakeFiles(), mark);
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    w.state.isPrivate = true;
    await w.keeper.sync();
    w.state.isPrivate = false;
    w.state.turns = [turn('b')];
    await w.keeper.sync();
    w.state.removeFails = true;
    w.files.plan('memory.bin', { fail: new Error('EPERM') });
    w.state.isPrivate = true;
    await w.keeper.sync();
    expect(w.files.stored.size).toBe(2);
    expect(await restart(w.files, [row('b')], NOW + MINUTE, mark)).toEqual([]);
    expect(w.files.stored.size).toBe(0);
  });

  it('erases at the next start when the mark of the owed erase cannot be read', async () => {
    const w = setup();
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    w.mark.set('');
    expect(await restart(w.files, [row('a')], NOW + MINUTE, w.mark)).toEqual([]);
    expect(w.files.stored.size).toBe(0);
  });

  it('says that what was to be kept is not, after a write that did not happen, until one does (c-wire 151620 F4)', async () => {
    const w = setup();
    w.state.turns = [turn('a')];
    w.files.plan('memory.bin', { fail: new Error('EPERM') });
    await w.keeper.sync();
    expect(await w.keeper.unkept()).toBe(true);

    await w.keeper.sync();
    expect(await w.keeper.unkept()).toBe(false);

    // A write that a private session stops is no failure, and what is not to be kept is not missed.
    let release = (): void => undefined;
    w.files.plan('memory.bin', { wait: new Promise<void>((resolve) => (release = resolve)) });
    void w.keeper.sync();
    await vi.waitFor(() => expect(w.files.active).toBe(1));
    w.state.isPrivate = true;
    release();
    expect(await w.keeper.unkept()).toBe(false);
    w.state.isPrivate = false;
    w.files.plan('memory.bin', { fail: new Error('EPERM') });
    await w.keeper.sync();
    w.state.enabled = false;
    await w.keeper.sync();
    expect(await w.keeper.unkept()).toBe(false);
  });

  it.each([
    [
      'the data without its key, left by an erase that went half way',
      (files: FakeFiles) => files.stored.delete('memory.key'),
    ],
    [
      'data that is damaged',
      (files: FakeFiles) => files.stored.set('memory.bin', new Uint8Array([1, 2, 3])),
    ],
  ])('keeps the next request in place of %s', async (_what, leftBehind) => {
    const w = setup();
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    leftBehind(w.files);
    const next = setup(w.files, w.mark);
    next.state.turns = [turn('b')];
    await next.keeper.sync();
    expect(await next.keeper.unkept()).toBe(false);
    expect(await restart(w.files, [row('b'), row('a')], NOW + MINUTE, w.mark)).toHaveLength(1);
  });

  it('tries once more, at the end of the program, an erase that fails while the program waits for it', async () => {
    const w = setup();
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    w.state.removeFails = true;
    w.files.plan('memory.bin', { fail: new Error('EPERM') });
    w.state.isPrivate = true;
    const erasing = w.keeper.sync();
    w.keeper.settle();
    await erasing;
    w.state.removeFails = false;
    expect(w.keeper.busy()).toBe(true);
    await w.keeper.idle();
    expect(w.files.stored.size).toBe(0);
    expect(w.mark.read()).toBeNull();
  });

  it('brings back no follow-up of a window arrangement: what "undo" would put back is gone with the program (c-wire 151620 F1)', async () => {
    const w = setup();
    w.state.turns = [turn('a', { commandId: 'arrange-windows' })];
    await w.keeper.sync();
    const [back] = await restart(w.files, [row('a', { commandId: 'arrange-windows' })]);
    expect(back?.commandId).toBeNull();
  });

  it('keeps the calendar day that a weather answer was about (c-cor 144220 F2)', async () => {
    const w = setup();
    const context = { place: 'London, England', focusDay: 1, focusDate: '2027-01-16' };
    w.state.turns = [turn('a', { ...WEATHER, context })];
    await w.keeper.sync();
    const [back] = await restart(w.files, [row('a', { commandId: 'weather' })]);
    expect(back?.context).toEqual(context);
  });

  it('leaves no mark and writes nothing for who never switched it on', async () => {
    const w = setup();
    w.state.enabled = false;
    expect(w.keeper.restore([row('a')], NOW)).toEqual([]);
    await w.keeper.idle();
    expect(w.mark.read()).toBeNull();
    expect(w.files.stored.size).toBe(0);
  });

  /** Marks that are read in order, of which the last `stuck` cannot be taken away: the `others` before them fill what a document names. */
  function fullOfMarks(stuck: number, others = 16) {
    const tokens = new Set<string>();
    const held = Array.from({ length: stuck }, (_, at) => `ffff-${String(at).padStart(2, '0')}`);
    const mark: OwedMark = {
      set: (token) => tokens.add(token),
      clear: () => {
        for (const token of tokens) if (!held.includes(token)) tokens.delete(token);
        if (tokens.size > 0) throw new Error('EBUSY');
      },
      read: () => (tokens.size === 0 ? null : [...tokens].sort()),
    };
    for (const token of held) mark.set(token);
    for (let at = 0; at < others; at += 1) mark.set(`0000-${String(at).padStart(2, '0')}`);
    return mark;
  }

  it.each([
    ['one mark is held', 1, false],
    ['more marks are held than a document names', 17, true],
  ])(
    'names the marks that stay after a write, also when those before them filled the document: %s (c-adv 205228 F2)',
    async (_what, stuck, unkept) => {
      const mark = fullOfMarks(stuck);
      const w = setup(new FakeFiles(), mark);
      w.state.turns = [turn('b')];
      await w.keeper.sync();
      expect(await w.keeper.unkept()).toBe(unkept);
      const back = await restart(w.files, [row('b'), row('a')], NOW + MINUTE, mark);
      expect(back.map((one) => one.historyId)).toEqual(unkept ? [] : ['b']);
    },
  );

  it.each([
    ['could not be made', { fail: new Error('EBUSY') }, []],
    [
      'may or may not have been made',
      { replaceThenFail: new MemoryWriteError('unknown-outcome', 'the flush failed') },
      ['b'],
    ],
  ])(
    'keeps what it wrote when the write that names the mark that stayed %s (c-win 223349 F1)',
    async (_how, second, back) => {
      const mark = fullOfMarks(1);
      const w = setup(new FakeFiles(), mark);
      w.state.turns = [turn('b')];
      w.files.plan('memory.bin', 'ok', second);
      await w.keeper.sync();
      expect(w.state.removed).toBe(0);
      expect(w.files.stored.has('memory.bin')).toBe(true);
      expect(await w.keeper.unkept()).toBe(true);
      const restored = await restart(w.files, [row('b'), row('a')], NOW + MINUTE, mark);
      expect(restored.map((one) => one.historyId)).toEqual(back);
    },
  );

  it('erases what it wrote when a private session begins while a mark that stayed is being named', async () => {
    const mark = fullOfMarks(1);
    const w = setup(new FakeFiles(), mark);
    w.state.turns = [turn('b')];
    let release = (): void => undefined;
    w.files.plan('memory.bin', 'ok', { wait: new Promise<void>((done) => (release = done)) });
    void w.keeper.sync();
    await vi.waitFor(() => expect(w.files.active).toBe(1));
    w.state.isPrivate = true;
    release();
    expect(await w.keeper.unkept()).toBe(false);
    expect(w.files.stored.size).toBe(0);
  });

  it.each([
    ['right after it was written', 0, 0],
    ['while the mark that stayed is being named', 16, 1],
  ])(
    'keeps the marks named in what it wrote when the folder of the marks cannot be listed %s (c-win 223349 F2)',
    async (_when, others, listed) => {
      const stuck = fullOfMarks(1, others);
      // After the marks were cleared the folder is listed `listed` times, and then another program holds it.
      let listings: number | null = null;
      const mark: OwedMark = {
        ...stuck,
        clear: () => {
          listings = 0;
          stuck.clear();
        },
        read: () => {
          if (listings === null) return stuck.read();
          listings += 1;
          return listings > listed ? [''] : stuck.read();
        },
      };
      const w = setup(new FakeFiles(), mark);
      w.state.turns = [turn('b')];
      await w.keeper.sync();
      const restored = await restart(w.files, [row('b')], NOW + MINUTE, stuck);
      expect(restored.map((one) => one.historyId)).toEqual(['b']);
    },
  );

  it('erases what it should even when the mark of the erase cannot be written', async () => {
    const mark = fakeMark();
    mark.set = () => {
      throw new Error('ENOSPC');
    };
    const w = setup(new FakeFiles(), mark);
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    w.state.isPrivate = true;
    await w.keeper.sync();
    expect(w.files.stored.size).toBe(0);
  });

  it('keeps each mark of an owed erase in a file of its own beside its folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bk-context-'));
    const mark = owedMarkFile(join(dir, 'context'));
    expect(mark.read()).toBeNull();
    mark.set('one');
    mark.set('two');
    expect([...(mark.read() ?? [])].sort()).toEqual(['one', 'two']);
    expect(readdirSync(dir).sort()).toEqual(['context.erase.one', 'context.erase.two']);
    mark.clear();
    expect(mark.read()).toBeNull();
    expect(() => mark.clear()).not.toThrow();
    // A mark with no token, or a longer one than any made here, names none, and so is owed; other files are no marks.
    writeFileSync(join(dir, 'context.erase'), '');
    writeFileSync(join(dir, `context.erase.${'x'.repeat(65)}`), '');
    writeFileSync(join(dir, 'context.erased'), '');
    expect(mark.read()).toEqual(['', '']);
    // One that cannot be removed stays, and the others go.
    mkdirSync(join(dir, 'context.erase.held'));
    expect(() => mark.clear()).toThrow();
    expect(mark.read()).toEqual(['held']);
    // A folder that cannot be listed does not say that no erase is owed; one that is not there owes none.
    expect(owedMarkFile(join(dir, 'context.erased', 'context')).read()).toEqual(['']);
    expect(owedMarkFile(join(dir, 'missing', 'context')).read()).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });

  it('leaves a document that cannot be read now as it is, and brings nothing back', async () => {
    const w = setup();
    w.state.turns = [turn('a')];
    await w.keeper.sync();
    w.files.readFails.set('memory.bin', new Error('EBUSY'));
    const busy = setup(w.files);
    expect(busy.keeper.restore([row('a')], NOW)).toEqual([]);
    busy.keeper.settle();
    await busy.keeper.idle();
    expect(w.files.stored.size).toBe(2);
    w.files.readFails.clear();
    expect(await restart(w.files, [row('a')])).toHaveLength(1);
  });

  it('removes its folder, the key and whatever a write left in it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bk-context-'));
    const folder = join(dir, 'context');
    mkdirSync(folder);
    for (const name of ['memory.key', 'memory.bin', 'memory.bin.tmp']) {
      writeFileSync(join(folder, name), 'x');
    }
    removeContextFiles(folder);
    expect(existsSync(folder)).toBe(false);
    expect(() => removeContextFiles(folder)).not.toThrow();
    rmSync(dir, { recursive: true, force: true });
  });

  it('says that it is busy until what was asked is done', async () => {
    const w = setup();
    w.state.turns = [turn('a')];
    const done = w.keeper.sync();
    expect(w.keeper.busy()).toBe(true);
    await done;
    expect(w.keeper.busy()).toBe(false);
  });
});

describe('what is brought back', () => {
  const file = (...turns: Array<{ id: string; at?: number; commandId?: string | null }>) =>
    contextCodec.parse({
      version: 1,
      turns: turns.map((one) => ({ at: NOW, commandId: null, ...one })),
    })!;
  const ids = (turns: ConversationTurn[] | null) => turns?.map((one) => one.historyId) ?? null;

  it('is nothing unless the newest saved request is one that was kept', () => {
    expect(restoredFrom(file({ id: 'a' }), [row('b'), row('a')], NOW)).toBeNull();
    expect(restoredFrom(file({ id: 'a' }), [], NOW)).toBeNull();
    expect(restoredFrom(file(), [row('a')], NOW)).toEqual([]);
  });

  it('leaves out a turn whose row is gone or is another request, and nothing at all when the newest is one', () => {
    const rows = [row('c'), row('b', { commandId: 'timer' }), row('a', { at: NOW + 1 })];
    const kept = file({ id: 'a' }, { id: 'b', commandId: 'weather' }, { id: 'c' }, { id: 'd' });
    expect(ids(restoredFrom(kept, rows, NOW))).toEqual(['c']);
    expect(restoredFrom(file({ id: 'c' }), [row('c', { text: '' })], NOW)).toBeNull();
  });

  it('is what was made in the last 30 minutes, not later than now, in the order of the history', () => {
    const rows = [row('new', { at: NOW - 5 }), row('old', { at: NOW - 31 * MINUTE }), row('first')];
    const kept = file(
      { id: 'first' },
      { id: 'old', at: NOW - 31 * MINUTE },
      { id: 'new', at: NOW - 5 },
    );
    expect(ids(restoredFrom(kept, rows, NOW))).toEqual(['first', 'new']);
    expect(restoredFrom(kept, rows, NOW - 10)).toBeNull();
    // Exactly 30 minutes old is still used; a millisecond older is not, and then nothing is.
    expect(ids(restoredFrom(kept, rows, NOW + 30 * MINUTE - 5))).toEqual(['first', 'new']);
    expect(restoredFrom(kept, rows, NOW + 30 * MINUTE - 4)).toBeNull();
  });

  it('leaves out words that look like a secret', () => {
    const rows = [row('a', { text: 'remember my wifi password is Tr0ub4dor&3' })];
    expect(restoredFrom(file({ id: 'a' }), rows, NOW)?.[0]?.text).toBe('');
  });

  it('gives no model the words of a timer that an older build kept without judging its name (c-docs 001218 F1)', () => {
    const words = 'start a 10 minute blood test timer';
    const rows = [row('a', { commandId: 'timer', text: words })];
    const [restored] = restoredFrom(file({ id: 'a', commandId: 'timer' }), rows, NOW) ?? [];
    expect(restored?.text).toBe('');
  });
});

describe('the kept document', () => {
  it.each([
    [
      'more than five turns',
      { version: 1, turns: Array.from({ length: 6 }, () => ({ id: 'a', at: 1, commandId: null })) },
    ],
    ['another version', { version: 2, turns: [] }],
    [
      'words beside the ids',
      { version: 1, turns: [{ id: 'a', at: 1, commandId: null, text: 'x' }] },
    ],
    [
      'a place of two lines',
      {
        version: 1,
        turns: [
          {
            id: 'a',
            at: 1,
            commandId: 'weather',
            weather: { question: 'rain', place: 'a\nb', focusDay: 1 },
          },
        ],
      },
    ],
    [
      'a day out of the week',
      {
        version: 1,
        turns: [
          { id: 'a', at: 1, commandId: 'weather', weather: { question: 'rain', focusDay: 7 } },
        ],
      },
    ],
  ])('is not read with %s', (_name, raw) => {
    expect(contextCodec.parse(raw)).toBeNull();
  });
});

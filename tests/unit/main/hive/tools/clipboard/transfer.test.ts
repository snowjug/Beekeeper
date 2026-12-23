/**
 * The engine of TO-18 (pasting what was copied into another app) over fakes of the clipboard, the windows and the keys: which window is taken, what is asked, and what is looked at again before a key is sent.
 */
import { describe, expect, it } from 'vitest';
import type { AppRef } from '@shared/hive/tools/clipboard/capture';
import type { ProbedWindow } from '@main/hive/drive/windows';
import {
  createClipboardTransfer,
  type ClipboardTransfer,
  type PasteOutcome,
  type PasteVerdict,
  type PreparedTransfer,
  type TransferNote,
  type TransferSource,
} from '@main/hive/tools/clipboard/transfer';
import {
  ITEM_LEFT,
  transferQuestion,
  transferRefusalCard,
} from '@main/hive/tools/clipboard/transferPresent';
import type { RunContext } from '@main/commands/types';

const signal = new AbortController().signal;

const window = (id: string, app: string, title: string): ProbedWindow => ({
  id,
  pid: Number(id) * 10,
  app,
  title,
  bounds: { x: 0, y: 0, width: 800, height: 600 },
  own: false,
});
const CHROME = window('1', 'chrome.exe', 'Reset your password - Google Chrome');
const NOTEPAD = window('2', 'notepad.exe', 'Untitled - Notepad');

function pc(items: string[] = []) {
  const world = {
    windows: [CHROME, NOTEPAD] as ProbedWindow[],
    away: [] as ProbedWindow[],
    front: CHROME,
    classes: new Map<string, string | null>(),
    elevated: false,
    activates: true,
    /** Whether the native module of the clipboard is loaded: until it is, the lazy probe tells nothing. */
    loaded: true,
    sequence: 7,
    clipboard: 'Hello from Beekeeper',
    owner: { pid: 100, app: 'winword.exe' } as AppRef | null,
    items,
    verdict: { allowed: true, warnings: [] } as PasteVerdict,
    enabled: true,
    private: false,
    logged: true,
    /** What happens between the window coming to the front and the keys. */
    beforeKeys: () => undefined as void,
    written: [] as string[],
    keys: 0,
    notes: [] as TransferNote[],
    /** Another program copies this while an item is being written. */
    rival: null as string | null,
    /** What is selected in the window in front; null when nothing is. */
    selection: 'the selected words' as string | null,
    /** Who the copy that Ctrl+C brings is from, when it is not the window in front. */
    copiedBy: null as AppRef | null,
    beforeCopy: () => undefined as void,
    /** What happens while the engine waits for the copy. */
    duringWait: () => undefined as void,
    /** What happens while the engine waits for the window that it brought forward. */
    duringSettle: () => undefined as void,
    /** How long the history was told to record nothing. */
    hushed: [] as number[],
    /** The processes whose copies the history was told are owed. */
    disowned: [] as number[],
    copies: 0,
    held: 0,
    now: 0,
    /** How long a program takes to put its focus back once its window is in front: keys that come sooner are lost. */
    focusLag: 0,
    activatedAt: 0,
    clock: 0,
    lost: 0,
  };
  /** Windows takes the keys either way; the program gets them only once its focus is back. */
  const unheard = (): boolean => {
    if (world.clock - world.activatedAt >= world.focusLag) return false;
    world.lost += 1;
    return true;
  };
  const transfer = createClipboardTransfer({
    probe: {
      // The probe says null while its module is not loaded, and for Windows' 0: nothing copied in the session yet.
      sequence: () => (world.loaded && world.sequence !== 0 ? world.sequence : null),
      owner: () => world.owner,
      excluded: () => false,
      ready: () =>
        Promise.resolve().then(() => {
          world.loaded = true;
        }),
    },
    text: {
      read: () => Promise.resolve(world.clipboard),
      write: (text) => {
        world.written.push(text);
        world.clipboard = text;
        world.owner = { pid: 1, app: 'beekeeper.exe' };
        world.sequence += 1;
        if (world.rival !== null) {
          world.clipboard = world.rival;
          world.owner = { pid: 100, app: 'winword.exe' };
          world.sequence += 1;
        }
        return Promise.resolve();
      },
    },
    selfPid: 1,
    history: {
      textOf: (ref) => {
        const text = 'number' in ref ? world.items[ref.number - 1] : undefined;
        return text === undefined ? { ok: false, reason: 'not-found' } : { ok: true, value: text };
      },
      hush: (ms) => void world.hushed.push(ms),
      disown: (copy) => void world.disowned.push(copy.pid),
    },
    windows: {
      visible: () => Promise.resolve(world.windows),
      notShown: (_signal, wanted) =>
        Promise.resolve(world.away.filter((one) => wanted?.(one.app ?? '') !== false)),
      activate: (target) => {
        if (world.activates) {
          world.front = target;
          world.activatedAt = world.clock;
        }
        return Promise.resolve(world.activates);
      },
      foregroundNow: () => world.front,
      classOf: (target) => (world.classes.has(target.id) ? world.classes.get(target.id)! : 'X'),
      blocksInput: () => world.elevated,
    },
    pasteKeys: (guard): Promise<PasteOutcome> => {
      world.beforeKeys();
      if (!guard()) return Promise.resolve({ status: 'failed', reason: 'interrupted' });
      if (!unheard()) world.keys += 1;
      return Promise.resolve({ status: 'ok' });
    },
    // Ctrl+C: the program in front puts what is selected in it on the clipboard.
    copyKeys: (guard): Promise<PasteOutcome> => {
      world.beforeCopy();
      if (!guard()) return Promise.resolve({ status: 'failed', reason: 'interrupted' });
      world.copies += 1;
      if (world.selection !== null && !unheard()) {
        world.clipboard = world.selection;
        world.owner = world.copiedBy ?? { pid: world.front.pid, app: world.front.app };
        world.sequence += 1;
      }
      return Promise.resolve({ status: 'ok' });
    },
    holdBar: () => {
      world.held += 1;
      return () => void (world.held -= 1);
    },
    sleep: (ms) => {
      world.clock += ms;
      // A wait after Ctrl+C is a wait for the copy; any other is for the window that was brought forward.
      if (world.copies > 0) world.duringWait();
      else world.duringSettle();
      return Promise.resolve();
    },
    now: () => world.now,
    programsOfName: (name) => (name === 'word' ? ['winword'] : []),
    // A rule of the user's for a title, asked about the window as it stands.
    mayPaste: (target) =>
      target.title.includes('Secret') ? { allowed: false, message: 'Never.' } : world.verdict,
    enabled: () => world.enabled,
    isPrivate: () => world.private,
    audit: (note) => {
      world.notes.push(note);
      return world.logged;
    },
  });
  const prepare = async (
    app = 'notepad',
    source: TransferSource = { kind: 'current' },
  ): Promise<PreparedTransfer> => {
    const ready = await transfer.prepare(app, source, signal);
    if (!ready.ok) throw new Error(`refused: ${ready.reason}`);
    return ready.prepared;
  };
  return { world, transfer, prepare };
}

describe('pasting what was copied into another app (TO-18)', () => {
  it('pastes the copy with Ctrl+V into the window of the program, without writing the clipboard again', async () => {
    const { world, transfer, prepare } = pc();
    const prepared = await prepare();
    expect(prepared.window).toBe(NOTEPAD);
    expect(world.keys).toBe(0);
    expect(await transfer.run(prepared, signal)).toEqual({
      ok: true,
      app: 'notepad',
      chars: world.clipboard.length,
      source: { kind: 'current' },
    });
    expect(world.front).toBe(NOTEPAD);
    expect(world.keys).toBe(1);
    expect(world.written).toEqual([]);
    expect(world.notes).toEqual([
      { phase: 'begin', app: 'notepad', chars: world.clipboard.length },
      { phase: 'end', app: 'notepad', chars: world.clipboard.length, ok: true },
    ]);
  });

  it('puts an item of the history on the clipboard and pastes it there, by the program that a name stands for', async () => {
    const { world, transfer, prepare } = pc(['First item', 'Second item']);
    world.windows = [window('3', 'winword.exe', 'Report - Word')];
    const prepared = await prepare('word', { kind: 'item', number: 2 });
    expect(await transfer.run(prepared, signal)).toMatchObject({ ok: true });
    expect(world.written).toEqual(['Second item']);
    expect(world.keys).toBe(1);
  });

  it('finds a window by its program only: a title that holds the name is not the app', async () => {
    const { world, transfer } = pc();
    expect(await transfer.prepare('word', { kind: 'current' }, signal)).toEqual({
      ok: false,
      reason: 'not-open',
      app: 'word',
    });
    world.away = [window('4', 'winword.exe', 'Report - Word')];
    expect(await transfer.prepare('word', { kind: 'current' }, signal)).toMatchObject({
      reason: 'minimized',
    });
  });

  it.each([
    [
      'a console window, whatever runs in it',
      'python.exe',
      'ConsoleWindowClass',
      'text',
      'terminal',
    ],
    ['a terminal of another name', 'mintty.exe', 'X', 'text', 'terminal'],
    ['a remote desktop', 'mstsc.exe', 'X', 'text', 'remote'],
    ['File Explorer', 'explorer.exe', 'CabinetWClass', 'text', 'launcher'],
    ['a password manager', 'keepass.exe', 'X', 'text', 'protected'],
    ['several lines into an editor with a terminal', 'code.exe', 'X', 'one\ntwo', 'multiline'],
    ['a window whose class cannot be told', 'notepad.exe', null, 'text', 'unknown'],
  ] as const)('does not paste into %s', async (_what, app, windowClass, text, reason) => {
    const { world, transfer } = pc();
    world.windows = [window('5', app, 'A window')];
    world.classes.set('5', windowClass);
    world.clipboard = text;
    expect(
      await transfer.prepare(app.replace('.exe', ''), { kind: 'current' }, signal),
    ).toMatchObject({ ok: false, reason });
  });

  it('says what Guardian says, and warns about the address bar of a browser', async () => {
    const { world, transfer, prepare } = pc();
    world.windows = [window('6', 'chrome.exe', 'News - Google Chrome')];
    expect((await prepare('chrome')).warnings.join(' ')).toContain('address bar');
    world.verdict = { allowed: false, message: 'Read-only mode is on.' };
    expect(await transfer.prepare('chrome', { kind: 'current' }, signal)).toEqual({
      ok: false,
      reason: 'denied',
      detail: 'Read-only mode is on.',
      app: 'chrome',
    });
  });

  it.each([
    ['the tab of the window was switched', 'window-changed'],
    ['something else was copied', 'changed'],
    ['a rule was added', 'denied'],
    ['the switch was turned off', 'off'],
    ['the program runs as administrator', 'elevated'],
    ['Windows did not bring it to the front', 'not-activated'],
    ['the log could not be written', 'no-record'],
  ] as const)('sends nothing when %s after the question', async (what, reason) => {
    const { world, transfer, prepare } = pc();
    const prepared = await prepare();
    if (what.startsWith('the tab')) world.windows = [{ ...NOTEPAD, title: 'Secret.txt - Notepad' }];
    if (what.startsWith('something')) world.sequence += 1;
    if (what.startsWith('a rule')) world.verdict = { allowed: false, message: 'Never.' };
    if (what.startsWith('the switch')) world.enabled = false;
    if (what.startsWith('the program')) world.elevated = true;
    if (what.startsWith('Windows')) world.activates = false;
    if (what.startsWith('the log')) world.logged = false;
    expect(await transfer.run(prepared, signal)).toMatchObject({ ok: false, reason });
    expect(world.keys).toBe(0);
    expect(world.written).toEqual([]);
  });

  it.each([
    [
      'another window came to the front',
      (world: ReturnType<typeof pc>['world']) => (world.front = CHROME),
    ],
    ['the clipboard changed', (world: ReturnType<typeof pc>['world']) => (world.sequence += 1)],
    [
      'a rule came',
      (world: ReturnType<typeof pc>['world']) =>
        (world.verdict = { allowed: false, message: 'No.' }),
    ],
  ])('holds the keys back when %s right before them', async (_what, change) => {
    const { world, transfer, prepare } = pc();
    world.beforeKeys = () => void change(world);
    expect(await transfer.run(await prepare(), signal)).toMatchObject({ reason: 'moved' });
    expect(world.keys).toBe(0);
    expect(world.notes.at(-1)).toMatchObject({ phase: 'end', ok: false });
  });

  it.each([
    ['the person says stop', 'stopped'],
    ['the switch is turned off', 'off'],
    ['a rule is made', 'denied'],
    ['the item is deleted', 'no-item'],
  ])(
    'writes no item to the clipboard when %s while the window comes forward (c-sec 222744 F1, c-adv 223423 F2)',
    async (what, reason) => {
      const { world, transfer, prepare } = pc(['Kept item']);
      const prepared = await prepare('notepad', { kind: 'item', number: 1 });
      const stop = new AbortController();
      world.duringSettle = () => {
        if (what === 'the person says stop') stop.abort();
        if (what === 'the switch is turned off') world.enabled = false;
        if (what === 'a rule is made') world.verdict = { allowed: false, message: 'Never.' };
        if (what === 'the item is deleted') world.items = [];
      };
      expect(await transfer.run(prepared, stop.signal)).toMatchObject({ ok: false, reason });
      expect(world).toMatchObject({ written: [], keys: 0 });
      expect(world.notes.at(-1)).toMatchObject({ phase: 'end', ok: false });
    },
  );

  it('asks about the window as it stands right before the keys, and pastes nothing over a copy made while an item was written', async () => {
    const tabbed = pc();
    tabbed.world.beforeKeys = () =>
      void (tabbed.world.front = { ...NOTEPAD, title: 'Secret.txt - Notepad' });
    expect(await tabbed.transfer.run(await tabbed.prepare(), signal)).toMatchObject({
      reason: 'moved',
    });
    expect(tabbed.world.keys).toBe(0);

    const reused = pc();
    reused.world.beforeKeys = () => void reused.world.classes.set('2', 'ConsoleWindowClass');
    expect(await reused.transfer.run(await reused.prepare(), signal)).toMatchObject({
      reason: 'moved',
    });
    expect(reused.world.keys).toBe(0);

    const rival = pc(['Kept item']);
    const prepared = await rival.prepare('notepad', { kind: 'item', number: 1 });
    rival.world.rival = 'Something else that was copied';
    expect(await rival.transfer.run(prepared, signal)).toMatchObject({ reason: 'moved' });
    expect(rival.world.keys).toBe(0);
  });

  it('does not paste characters that the question would not show, nor anything of a private session that ended while the keys waited', async () => {
    for (const hidden of ['\u202e', '\u200b', '\u001b']) {
      const marked = pc();
      marked.world.clipboard = `report${hidden}txt.exe`;
      expect(await marked.transfer.prepare('notepad', { kind: 'current' }, signal)).toEqual({
        ok: false,
        reason: 'hidden',
      });
    }
    const privately = pc();
    privately.world.private = true;
    const asked = await privately.prepare();
    privately.world.beforeKeys = () => {
      privately.world.private = false;
      privately.transfer.endPrivateSession();
    };
    expect(await privately.transfer.run(asked, signal)).toMatchObject({ reason: 'session-ended' });
    expect(privately.world.keys).toBe(0);
  });

  it('does not paste a secret, and drops what was asked in a private session that ended', async () => {
    const secret = pc();
    secret.world.clipboard = `api_key=sk-proj-${'0123456789abcdef'.repeat(2)}`;
    expect(await secret.transfer.prepare('notepad', { kind: 'current' }, signal)).toEqual({
      ok: false,
      reason: 'secret',
    });
    const privately = pc();
    privately.world.private = true;
    const asked = await privately.prepare();
    privately.transfer.endPrivateSession();
    expect(await privately.transfer.run(asked, signal)).toEqual({
      ok: false,
      reason: 'session-ended',
    });
    expect(privately.world.keys).toBe(0);
  });

  it('says that an item may be on the clipboard when its private session ends after it was put there (c-cor 090433 F1)', async () => {
    const { world, transfer, prepare } = pc(['Kept item']);
    world.private = true;
    const prepared = await prepare('notepad', { kind: 'item', number: 1 });
    world.beforeKeys = () => {
      world.private = false;
      transfer.endPrivateSession();
    };
    const done = await transfer.run(prepared, signal);
    expect(done).toMatchObject({ reason: 'session-ended', put: true });
    if (done.ok) return;
    const ctx = { newId: () => 'card', now: new Date(0) } as unknown as RunContext;
    expect(transferRefusalCard(ctx, done)).toMatchObject({ detail: ITEM_LEFT });
  });
});

const WORD = window('7', 'winword.exe', 'Report - Word');

describe('pasting what is selected in one app into another (TO-18)', () => {
  const selection = (from: string | null): TransferSource => ({ kind: 'selection', from });

  it('gives a program that puts its focus back after its window comes to the front the time to do so', async () => {
    const { world, transfer } = pc();
    world.windows = [WORD, NOTEPAD];
    world.focusLag = 80;
    const ready = await transfer.prepare('notepad', selection('word'), signal);
    expect(ready).toMatchObject({ ok: true, prepared: { original: 'the selected words' } });
    if (!ready.ok) return;
    expect(await transfer.run(ready.prepared, signal)).toMatchObject({ ok: true });
    expect(world).toMatchObject({ lost: 0, copies: 1, keys: 1 });
  });

  it('copies what is selected in the window that was in front when the bar was opened, and pastes it after the yes', async () => {
    const { world, transfer } = pc();
    world.windows = [WORD, NOTEPAD];
    world.front = WORD;
    transfer.noteForeground();
    const ready = await transfer.prepare('notepad', selection(null), signal);
    expect(ready).toMatchObject({
      ok: true,
      prepared: { original: 'the selected words', from: 'winword', window: NOTEPAD },
    });
    expect(world).toMatchObject({ copies: 1, keys: 0, held: 0 });
    if (!ready.ok) return;
    expect(await transfer.run(ready.prepared, signal)).toMatchObject({
      ok: true,
      from: 'winword',
      app: 'notepad',
    });
    expect(world.keys).toBe(1);
    expect(world.notes.map((note) => [note.copy, note.phase, note.app, note.ok])).toEqual([
      [true, 'begin', 'winword', undefined],
      [true, 'end', 'winword', true],
      [undefined, 'begin', 'notepad', undefined],
      [undefined, 'end', 'notepad', true],
    ]);
  });

  it('loads the module of the clipboard before it counts, so that the first selection after a start is copied (c-cor 173828 F1)', async () => {
    const { world, transfer } = pc();
    world.loaded = false;
    world.windows = [WORD, NOTEPAD];
    expect(await transfer.prepare('notepad', selection('word'), signal)).toMatchObject({
      ok: true,
      prepared: { original: 'the selected words' },
    });
  });

  it('copies the first selection of a session, when Windows has no number to tell yet (c-win 012448 F1)', async () => {
    const first = pc();
    first.world.windows = [WORD, NOTEPAD];
    first.world.sequence = 0;
    expect(await first.transfer.prepare('notepad', selection('word'), signal)).toMatchObject({
      ok: true,
      prepared: { original: 'the selected words' },
    });
    // Nothing came: the keys were pressed all the same, and what was on the clipboard before is not taken for a copy.
    const nothing = pc();
    nothing.world.windows = [WORD, NOTEPAD];
    nothing.world.sequence = 0;
    nothing.world.selection = null;
    expect(await nothing.transfer.prepare('notepad', selection('word'), signal)).toEqual({
      ok: false,
      reason: 'nothing-selected',
      app: 'winword',
    });
    expect(nothing.world.copies).toBe(1);
  });

  it('copies from the app that is named, and pastes into another window than that one', async () => {
    const { world, transfer } = pc();
    world.windows = [NOTEPAD, WORD];
    expect(await transfer.prepare('notepad', selection('word'), signal)).toMatchObject({
      ok: true,
      prepared: { from: 'winword' },
    });
    expect(await transfer.prepare('word', selection('word'), signal)).toEqual({
      ok: false,
      reason: 'same-window',
      app: 'word',
    });
  });

  it.each([
    ['a terminal', 'cmd.exe', 'ConsoleWindowClass', 'source-terminal'],
    ['an editor with a terminal inside', 'code.exe', 'X', 'source-terminal'],
    ['a password manager', 'keepass.exe', 'X', 'source-left-alone'],
  ])('presses no Ctrl+C in %s', async (_what, app, windowClass, reason) => {
    const { world, transfer } = pc();
    world.windows = [window('8', app, 'A window'), NOTEPAD];
    world.classes.set('8', windowClass);
    expect(
      await transfer.prepare('notepad', selection(app.replace('.exe', '')), signal),
    ).toMatchObject({ ok: false, reason });
    expect(world.copies).toBe(0);
  });

  it('takes only the copy of the window that Ctrl+C went to, and says when nothing was copied', async () => {
    const nothing = pc();
    nothing.world.windows = [WORD, NOTEPAD];
    nothing.world.selection = null;
    expect(await nothing.transfer.prepare('notepad', selection('word'), signal)).toEqual({
      ok: false,
      reason: 'nothing-selected',
      app: 'winword',
    });
    const other = pc();
    other.world.windows = [WORD, NOTEPAD];
    other.world.copiedBy = { pid: 555, app: 'chrome.exe' };
    expect(await other.transfer.prepare('notepad', selection('word'), signal)).toMatchObject({
      reason: 'moved',
    });
    const titled = pc();
    titled.world.windows = [WORD, NOTEPAD];
    titled.world.beforeCopy = () =>
      void (titled.world.front = { ...WORD, title: 'Secret plan - Word' });
    expect(await titled.transfer.prepare('notepad', selection('word'), signal)).toMatchObject({
      reason: 'moved',
    });
    expect([nothing.world.held, other.world.held, titled.world.copies]).toEqual([0, 0, 0]);
  });

  it('has no "this window" when the bar was opened long ago, or with the switch off', async () => {
    const late = pc();
    late.world.front = WORD;
    late.world.windows = [WORD, NOTEPAD];
    late.transfer.noteForeground();
    late.world.now = 11 * 60 * 1000;
    expect(await late.transfer.prepare('notepad', selection(null), signal)).toEqual({
      ok: false,
      reason: 'no-source',
    });
    const off = pc();
    off.world.front = WORD;
    off.world.windows = [WORD, NOTEPAD];
    off.world.enabled = false;
    off.transfer.noteForeground();
    off.world.enabled = true;
    expect(await off.transfer.prepare('notepad', selection(null), signal)).toMatchObject({
      reason: 'no-source',
    });
    expect([late.world.copies, off.world.copies]).toEqual([0, 0]);
  });

  describe('a private session that ends while the copy is made (c-sec 173752 F1, c-adv 184342 F1, c-cor 173828 F2)', () => {
    /** A private session that was on ends: the app tells the engine, and the switch is off. */
    const end = (world: { private: boolean }, transfer: ClipboardTransfer): void => {
      world.private = false;
      transfer.endPrivateSession();
    };
    const wordless = (notes: readonly TransferNote[]): boolean =>
      notes.length > 0 && notes.every((note) => note.private === true);

    it('presses no Ctrl+C once it has ended, and writes no words of the request', async () => {
      const { world, transfer } = pc();
      world.windows = [WORD, NOTEPAD];
      world.private = true;
      world.beforeCopy = () => end(world, transfer);
      expect(await transfer.prepare('notepad', selection('word'), signal)).toMatchObject({
        ok: false,
        reason: 'session-ended',
      });
      expect(world.copies).toBe(0);
      expect(wordless(world.notes)).toBe(true);
    });

    it('takes no preview of a copy that arrives after it has ended, and writes no words of it', async () => {
      const { world, transfer } = pc();
      world.windows = [WORD, NOTEPAD];
      world.private = true;
      world.duringWait = () => end(world, transfer);
      expect(await transfer.prepare('notepad', selection('word'), signal)).toMatchObject({
        ok: false,
        reason: 'session-ended',
      });
      expect(world.copies).toBe(1);
      expect(wordless(world.notes)).toBe(true);
    });

    it('keeps owing the copy of a private request whoever gives one, and settles a plain one by the window (c-sec 231540 F1, 000927 F1)', async () => {
      for (const [privately, copiedBy, owed] of [
        [true, { pid: 999, app: 'winword.exe' }, [WORD.pid]],
        [true, null, [WORD.pid]],
        [false, null, []],
      ] as const) {
        const { world, transfer } = pc();
        world.windows = [WORD, NOTEPAD];
        world.private = privately;
        world.copiedBy = copiedBy;
        expect(await transfer.prepare('notepad', selection('word'), signal)).toMatchObject({
          ok: true,
        });
        world.private = true;
        end(world, transfer);
        expect(world.disowned).toEqual(owed);
      }
    });

    it('keeps a copy owed when a later request of the same process is answered (c-adv 001358 F1)', async () => {
      const { world, transfer } = pc();
      world.windows = [WORD, NOTEPAD];
      world.selection = null;
      expect(await transfer.prepare('notepad', selection('word'), signal)).toMatchObject({
        reason: 'nothing-selected',
      });
      world.selection = 'the second selection';
      expect(await transfer.prepare('notepad', selection('word'), signal)).toMatchObject({
        ok: true,
      });
      world.private = true;
      end(world, transfer);
      expect(world.disowned).toEqual([WORD.pid]);
    });

    it('has the history hush when a copy that it asked for may still land after it has ended (c-cor 200540 F1 F3)', async () => {
      const { world, transfer } = pc();
      world.windows = [WORD, NOTEPAD];
      world.private = true;
      world.selection = null;
      world.duringWait = () => end(world, transfer);
      expect(await transfer.prepare('notepad', selection('word'), signal)).toMatchObject({
        reason: 'session-ended',
      });
      expect(world.hushed).toHaveLength(1);
      expect(world.hushed[0]).toBeGreaterThan(1_600);
      world.now += 60_000;
      transfer.endPrivateSession();
      expect(world.hushed).toHaveLength(1);
    });

    it('holds a request that a session began in the middle of to that session, and drops one that a whole session passed', async () => {
      const during = pc();
      during.world.windows = [WORD, NOTEPAD];
      during.world.beforeCopy = () => void (during.world.private = true);
      const ready = await during.transfer.prepare('notepad', selection('word'), signal);
      expect(ready).toMatchObject({ ok: true, prepared: { private: true } });
      if (!ready.ok) return;
      end(during.world, during.transfer);
      expect(await during.transfer.run(ready.prepared, signal)).toMatchObject({
        reason: 'session-ended',
      });
      const passed = pc();
      passed.world.windows = [WORD, NOTEPAD];
      passed.world.duringWait = () => end(passed.world, passed.transfer);
      expect(await passed.transfer.prepare('notepad', selection('word'), signal)).toMatchObject({
        reason: 'session-ended',
      });
      expect([during.world.keys, passed.world.keys]).toEqual([0, 0]);
    });
  });

  it('makes no question of a copy that was stopped while it was waited for (c-adv 184342 F3)', async () => {
    const { world, transfer } = pc();
    world.windows = [WORD, NOTEPAD];
    const stop = new AbortController();
    world.duringWait = () => stop.abort();
    expect(await transfer.prepare('notepad', selection('word'), stop.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });
  });
});

describe('what the question of a paste shows', () => {
  // The half-space of Persian and a full-width letter are pasted as they are, so they are shown as they are.
  it('is the text as it is pasted, with the joiners that writing needs (c-adv 184342 F4)', async () => {
    const { world, prepare } = pc();
    world.clipboard = 'Save \u0645\u06cc\u200c\u0631\u0648\u0645 \uff26ile.txt';
    expect(transferQuestion(await prepare()).detail).toContain(world.clipboard);
  });
});

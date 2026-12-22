/**
 * The engine of TO-18 (pasting what was copied into another app) over fakes of the clipboard, the windows and the keys: which window is taken, what is asked, and what is looked at again before a key is sent.
 */
import { describe, expect, it } from 'vitest';
import type { AppRef } from '@shared/hive/tools/clipboard/capture';
import type { ProbedWindow } from '@main/hive/drive/windows';
import {
  createClipboardTransfer,
  type PasteOutcome,
  type PasteVerdict,
  type PreparedTransfer,
  type TransferNote,
  type TransferSource,
} from '@main/hive/tools/clipboard/transfer';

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
  };
  const transfer = createClipboardTransfer({
    probe: {
      sequence: () => world.sequence,
      owner: () => world.owner,
      excluded: () => false,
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
    },
    windows: {
      visible: () => Promise.resolve(world.windows),
      notShown: (_signal, wanted) =>
        Promise.resolve(world.away.filter((one) => wanted?.(one.app ?? '') !== false)),
      activate: (target) => {
        if (world.activates) world.front = target;
        return Promise.resolve(world.activates);
      },
      foregroundNow: () => world.front,
      classOf: (target) => (world.classes.has(target.id) ? world.classes.get(target.id)! : 'X'),
      blocksInput: () => world.elevated,
    },
    pasteKeys: (guard): Promise<PasteOutcome> => {
      world.beforeKeys();
      if (!guard()) return Promise.resolve({ status: 'failed', reason: 'interrupted' });
      world.keys += 1;
      return Promise.resolve({ status: 'ok' });
    },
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
});

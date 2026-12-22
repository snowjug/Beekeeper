import { describe, expect, it, vi } from 'vitest';
import {
  canonicalJson,
  parseWorkflowFile,
  workflowDigest,
  workflowFileText,
  type Param,
} from '@shared/hive/workflow';
import type { SaveOutcome } from '@shared/hive/workflowStore';
import { commandToolbox } from '@main/hive/tools/toolbox';
import { toolboxDescriber } from '@main/hive/workflows/describe';
import type { ConfirmPage } from '@main/workflows/confirmation';
import { Confirmer, type ConfirmOwner, type ConfirmPort } from '@main/workflows/confirmer';
import { WorkflowFile } from '@main/workflows/file';
import {
  fileNameOf,
  valuesForReview,
  WorkflowTransfer,
  type TransferPorts,
} from '@main/workflows/transfer';
import { createFakeLogger, loggedText } from '../commands/helpers';
import {
  FakeWorkflowFiles,
  flush,
  gate,
  idOf,
  NOW,
  PageStore,
  sha256,
  workflowOf,
} from './support';

// Phase 6, LE-12: a workflow goes out to a file that the user names in a window of Windows, and a file that the user names there comes in, and is kept only when the user confirms every step.

const toolbox = commandToolbox();
const describeStep = toolboxDescriber({ toolbox, now: () => new Date(NOW) });

/** The windows of confirmation: held open until the test presses a button or the signal closes them. */
function fakeWindows() {
  const opened: Array<{ page: ConfirmPage; owner: ConfirmOwner; signal: AbortSignal }> = [];
  const presses: Array<(pressed: boolean) => void> = [];
  const port: ConfirmPort = {
    ask: (page, owner, signal) =>
      new Promise<boolean>((resolve) => {
        opened.push({ page, owner, signal });
        presses.push(resolve);
        signal.addEventListener('abort', () => resolve(false), { once: true });
      }),
  };
  return { port, opened, press: (index: number, pressed: boolean) => presses[index]?.(pressed) };
}

interface Chooser {
  proposed?: string;
  signal: AbortSignal;
  choose: (path: string | null) => void;
}

function world(start: { enabled?: boolean; isPrivate?: boolean } = {}) {
  const mode = { enabled: start.enabled ?? true, isPrivate: start.isPrivate ?? false };
  const files = new FakeWorkflowFiles();
  let ids = 0;
  const store = new PageStore({
    file: new WorkflowFile({ files, sha256, pause: () => undefined }),
    sha256,
    newId: () => idOf((ids += 1)),
    now: () => NOW,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
  });
  const windows = fakeWindows();
  const confirmer = new Confirmer(windows.port);
  const saving: { override: (() => Promise<SaveOutcome>) | null } = { override: null };
  const saves: Chooser[] = [];
  const opens: Chooser[] = [];
  const read = vi.fn(
    (
      _path: string,
      _max: number,
    ): Promise<{ ok: true; text: string } | { ok: false; reason: 'too-large' | 'unreadable' }> =>
      Promise.resolve({ ok: false, reason: 'unreadable' }),
  );
  const write = vi.fn((_path: string, _text: string, _stopped?: () => boolean): Promise<boolean> =>
    Promise.resolve(true),
  );
  const ports: TransferPorts = {
    chooseToSave: (proposed, signal) =>
      new Promise((resolve) => saves.push({ proposed, signal, choose: resolve })),
    chooseToOpen: (signal) => new Promise((resolve) => opens.push({ signal, choose: resolve })),
    read,
    write,
  };
  const logger = createFakeLogger();
  const transfer = new WorkflowTransfer({
    store: {
      get: (id) => store.get(id),
      get generation() {
        return store.generation;
      },
      save: (workflow) => (saving.override === null ? store.save(workflow) : saving.override()),
    },
    describe: describeStep,
    confirmer,
    ports,
    sha256,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    logger,
  });
  const keep = async (n: number): Promise<string> => {
    const outcome = await store.save(workflowOf(n));
    if (outcome.outcome !== 'saved') throw new Error(`not saved: ${outcome.outcome}`);
    return outcome.id;
  };
  /** A file that the open window will hand over: its text and the answer of the read. */
  const file = (text: string): void => {
    read.mockResolvedValueOnce({ ok: true, text });
  };
  return {
    transfer,
    store,
    mode,
    windows,
    confirmer,
    saves,
    opens,
    read,
    write,
    saving,
    logger,
    keep,
    file,
    files,
  };
}

const textOf = (n: number, change?: Parameters<typeof workflowOf>[1]): string =>
  workflowFileText(workflowOf(n, change), sha256);

describe('the name of the file that is proposed', () => {
  it.each([
    ['Start my day', 'Start my day.workflow.json'],
    ['a/b\\c:d*e?f"g<h>i|j', 'a b c d e f g h i j.workflow.json'],
    ['..\\..\\Windows\\System32', 'Windows System32.workflow.json'],
    ['Start /\\: day', 'Start day.workflow.json'],
    [`${'a'.repeat(59)} bcd`, `${'a'.repeat(59)}.workflow.json`],
    ['   ...   ', 'workflow.workflow.json'],
    ['', 'workflow.workflow.json'],
    ['Café été', 'Café été.workflow.json'],
    ['x'.repeat(200), `${'x'.repeat(60)}.workflow.json`],
    ['a\u202eb\u200bc\nd', 'a b c d.workflow.json'],
    ['\u{1F600}\u{1F600}', 'workflow.workflow.json'],
    // A name that Windows reads as a device whatever follows it is never proposed as it is.
    ['Con', '_Con.workflow.json'],
    ['nul', '_nul.workflow.json'],
    ['COM1', '_COM1.workflow.json'],
    ['Lpt9.txt', '_Lpt9.txt.workflow.json'],
    ['aux .x', '_aux .x.workflow.json'],
    ['Console', 'Console.workflow.json'],
    ['com10', 'com10.workflow.json'],
    ['Con artist', 'Con artist.workflow.json'],
    ['a.con', 'a.con.workflow.json'],
  ])('is made of %j: %j', (name, expected) => {
    expect(fileNameOf(name)).toBe(expected);
  });
});

describe('the values that a workflow with parameters is shown with before it is kept', () => {
  const params: Param[] = [
    { type: 'text', name: 'who', label: 'Whom', default: 'Maya' },
    { type: 'text', name: 'what', label: 'What to say' },
    { type: 'number', name: 'times', label: 'Times', min: 2, max: 9 },
    { type: 'number', name: 'odd', label: 'Odd', min: 5, max: 3 },
    { type: 'number', name: 'plain', label: 'Plain' },
    { type: 'boolean', name: 'loud', label: 'Loud' },
    { type: 'choice', name: 'app', label: 'App', options: ['notepad', 'calc'] },
    { type: 'text', name: 'short', label: 'A very long label', maxChars: 8 },
    { type: 'number', name: 'chosen', label: 'Chosen', default: 4 },
  ];

  it('are the default of a parameter, or what it asks for in the place of one', () => {
    expect(valuesForReview(params)).toEqual({
      who: 'Maya',
      what: '<What to say>',
      times: 2,
      odd: 3,
      plain: 0,
      loud: false,
      app: 'notepad',
      short: '<A very ',
      chosen: 4,
    });
  });
});

describe('taking a workflow out to a file', () => {
  it('writes the text of its file, and only that, to the path that the user chose in the window, with the name of the workflow proposed', async () => {
    const w = world();
    const id = await w.keep(1);
    const exported = w.transfer.exportWorkflow(id);
    await flush();
    expect(w.saves).toHaveLength(1);
    expect(w.saves[0]?.proposed).toBe('Workflow 1.workflow.json');
    expect(w.write).not.toHaveBeenCalled();
    w.saves[0]?.choose('C:\\Users\\me\\Documents\\day.workflow.json');
    await expect(exported).resolves.toEqual({ ok: true });
    expect(w.write).toHaveBeenCalledTimes(1);
    const [path, text] = w.write.mock.calls[0] ?? [];
    expect(path).toBe('C:\\Users\\me\\Documents\\day.workflow.json');
    expect(text).toBe(textOf(1));
    // What is written is a file that reads back as the same workflow, with no source of its own.
    expect(text).not.toContain('"source"');
    const back = parseWorkflowFile(text as string, sha256);
    expect(back.ok && workflowDigest(back.workflow, sha256)).toBe(w.store.get(id)?.digest);
    expect(back.ok && back.workflow.source).toBe('imported');
    expect(w.confirmer.busy).toBe(false);
  });

  it('writes nothing when the user closes the window, and does not say so', async () => {
    const w = world();
    const id = await w.keep(1);
    const exported = w.transfer.exportWorkflow(id);
    await flush();
    w.saves[0]?.choose(null);
    await expect(exported).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.write).not.toHaveBeenCalled();
  });

  it('answers off, with no window, when workflows are off, and missing for a workflow that is not there or an id that is none', async () => {
    const w = world();
    const id = await w.keep(1);
    for (const bad of ['wf-999999', '../x', `${id}\u200b`, 42 as unknown as string]) {
      await expect(w.transfer.exportWorkflow(bad)).resolves.toEqual({
        ok: false,
        reason: 'missing',
      });
    }
    w.mode.enabled = false;
    await expect(w.transfer.exportWorkflow(id)).resolves.toEqual({ ok: false, reason: 'off' });
    expect(w.saves).toHaveLength(0);
  });

  it('is busy while a window of the workflows is open, and shows no second window', async () => {
    const w = world();
    const id = await w.keep(1);
    const first = w.transfer.exportWorkflow(id);
    await flush();
    await expect(w.transfer.exportWorkflow(id)).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(w.saves).toHaveLength(1);
    w.saves[0]?.choose(null);
    await first;
    const second = w.transfer.exportWorkflow(id);
    await flush();
    expect(w.saves).toHaveLength(2);
    w.saves[1]?.choose(null);
    await second;
  });

  it('answers failed when the file could not be written, and unavailable, with no word of why, when something throws', async () => {
    const w = world();
    const id = await w.keep(1);
    w.write.mockResolvedValueOnce(false);
    const failing = w.transfer.exportWorkflow(id);
    await flush();
    w.saves[0]?.choose('C:\\x.json');
    await expect(failing).resolves.toEqual({ ok: false, reason: 'failed' });

    w.write.mockRejectedValueOnce(new Error('disk full: C:\\Users\\Priya\\x.json'));
    const throwing = w.transfer.exportWorkflow(id);
    await flush();
    w.saves[1]?.choose('C:\\x.json');
    await expect(throwing).resolves.toEqual({ ok: false, reason: 'unavailable' });
    expect(loggedText(w.logger)).toContain('could not be exported');
    expect(loggedText(w.logger)).not.toContain('Priya');
  });

  it('writes nothing when the switch was turned off while the window was open', async () => {
    const w = world();
    const id = await w.keep(1);
    const exported = w.transfer.exportWorkflow(id);
    await flush();
    w.mode.enabled = false;
    w.saves[0]?.choose('C:\\x.json');
    await expect(exported).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.write).not.toHaveBeenCalled();
    await expect(w.transfer.exportWorkflow(id)).resolves.toEqual({ ok: false, reason: 'off' });
  });

  it('answers changed, and not declined, when the window was closed because the switch was turned off', async () => {
    const w = world();
    const id = await w.keep(1);
    const exported = w.transfer.exportWorkflow(id);
    await flush();
    w.mode.enabled = false;
    w.confirmer.abort();
    w.saves[0]?.choose(null);
    await expect(exported).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.write).not.toHaveBeenCalled();
  });

  it('gives the window a signal that a stop or a change of the mode ends', async () => {
    const w = world();
    const id = await w.keep(1);
    const exported = w.transfer.exportWorkflow(id);
    await flush();
    expect(w.saves[0]?.signal.aborted).toBe(false);
    expect(w.confirmer.abort()).toBe(true);
    expect(w.saves[0]?.signal.aborted).toBe(true);
    w.saves[0]?.choose(null);
    await expect(exported).resolves.toEqual({ ok: false, reason: 'declined' });
  });
});

describe('a stop between the stages of a transfer (c-adv 074652 F1)', () => {
  /** A stop that comes as the window, or the file picker, has just closed: before what waits for it goes on. */
  const stopAfter = (w: ReturnType<typeof world>, method: 'hold' | 'ask'): void => {
    const original = w.confirmer[method].bind(w.confirmer) as unknown as (
      ...args: unknown[]
    ) => Promise<unknown>;
    vi.spyOn(w.confirmer, method).mockImplementationOnce((async (...args: unknown[]) => {
      const result = await original(...args);
      w.transfer.stopped();
      w.store.stopped();
      return result;
    }) as never);
  };

  it('writes no file when the stop comes after the file was named', async () => {
    const w = world();
    const id = await w.keep(1);
    stopAfter(w, 'hold');
    const exporting = w.transfer.exportWorkflow(id);
    await flush();
    w.saves[0]?.choose('C:\\out.json');
    await expect(exporting).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.write).not.toHaveBeenCalled();
  });

  it('tells the writer of a stop that comes while it writes, and says declined, not failed', async () => {
    const w = world();
    const id = await w.keep(1);
    const asked: boolean[] = [];
    w.write.mockImplementationOnce((_path, _text, stopped) => {
      asked.push(stopped?.() ?? false);
      w.transfer.stopped();
      asked.push(stopped?.() ?? false);
      return Promise.resolve(false);
    });
    const exporting = w.transfer.exportWorkflow(id);
    await flush();
    w.saves[0]?.choose('C:\\out.json');
    await expect(exporting).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(asked).toEqual([false, true]);
  });

  it('tells the writer that the switch was turned off while it writes, and says changed, not failed', async () => {
    const w = world();
    const id = await w.keep(1);
    const asked: boolean[] = [];
    w.write.mockImplementationOnce((_path, _text, stopped) => {
      w.mode.enabled = false;
      asked.push(stopped?.() ?? false);
      return Promise.resolve(false);
    });
    const exporting = w.transfer.exportWorkflow(id);
    await flush();
    w.saves[0]?.choose('C:\\out.json');
    await expect(exporting).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(asked).toEqual([true]);
  });

  it('writes nothing once the workflows were switched off while it writes, though they are on again (c-win 203320 F2)', async () => {
    const w = world();
    const id = await w.keep(1);
    const asked: boolean[] = [];
    w.write.mockImplementationOnce((_path, _text, stopped) => {
      // As between two tries of a move that another program holds up.
      w.mode.enabled = false;
      w.transfer.modeChanged();
      w.mode.enabled = true;
      w.transfer.modeChanged();
      asked.push(stopped?.() ?? false);
      return Promise.resolve(false);
    });
    const exporting = w.transfer.exportWorkflow(id);
    await flush();
    w.saves[0]?.choose('C:\\out.json');
    await expect(exporting).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(asked).toEqual([true]);
  });

  it('shows no window of the steps when the stop comes after the file was read', async () => {
    const w = world();
    w.file(textOf(5));
    stopAfter(w, 'hold');
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose('C:\\x.json');
    await expect(brought).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.windows.opened).toHaveLength(0);
  });

  it('keeps nothing when the stop comes after the yes, or while the file of the workflows is waited for', async () => {
    const w = world();
    w.file(textOf(5));
    stopAfter(w, 'ask');
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose('C:\\x.json');
    await flush();
    w.windows.press(0, true);
    await expect(brought).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.store.list()).toHaveLength(0);

    w.file(textOf(6));
    const held = gate();
    const again = w.transfer.importWorkflow();
    await flush();
    w.opens[1]?.choose('C:\\y.json');
    await flush();
    w.files.plan('workflows.json', { wait: held.promise });
    w.windows.press(1, true);
    await flush();
    w.transfer.stopped();
    w.store.stopped();
    held.open();
    await expect(again).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.store.list()).toHaveLength(0);
  });
});

describe('bringing a file in', () => {
  it('reads the file that the user chose, shows every step in a window of Windows and keeps it as an imported workflow on the yes', async () => {
    const w = world();
    w.file(textOf(5));
    const brought = w.transfer.importWorkflow();
    await flush();
    expect(w.opens).toHaveLength(1);
    w.opens[0]?.choose('C:\\Users\\me\\Downloads\\day.workflow.json');
    await flush();
    expect(w.read).toHaveBeenCalledWith('C:\\Users\\me\\Downloads\\day.workflow.json', 256 * 1024);
    expect(w.windows.opened).toHaveLength(1);
    expect(w.windows.opened[0]?.owner).toBe('settings');
    expect(w.windows.opened[0]?.page).toMatchObject({
      message: 'Keep this workflow from a file?',
      ok: 'Keep workflow',
    });
    expect(w.windows.opened[0]?.page.detail).toContain('| Workflow 5');
    expect(w.windows.opened[0]?.page.detail).toContain('| Open app-5');
    // Every text and number of an imported workflow is listed to be checked, whatever the file says.
    expect(w.windows.opened[0]?.page.detail).toContain('is in the file: check it.');
    // Nothing is left to be asked for, so nothing is a stand-in.
    expect(w.windows.opened[0]?.page.detail).not.toContain('stand-in');
    expect(w.store.list()).toHaveLength(0);
    w.windows.press(0, true);
    const answer = await brought;
    expect(answer).toMatchObject({ ok: true, kept: 'saved' });
    expect(Object.keys(answer).sort()).toEqual(['id', 'kept', 'ok']);
    expect(w.store.list()).toMatchObject([
      { name: 'Workflow 5', source: 'imported', stepCount: 1 },
    ]);
  });

  it('keeps nothing when the user does not go on in the window of confirmation, and does not say so', async () => {
    const w = world();
    w.file(textOf(5));
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose('C:\\x.json');
    await flush();
    w.windows.press(0, false);
    await expect(brought).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.store.list()).toHaveLength(0);
  });

  it('reads nothing when the user closes the window that names the file', async () => {
    const w = world();
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose(null);
    await expect(brought).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.read).not.toHaveBeenCalled();
    expect(w.windows.opened).toHaveLength(0);
  });

  it('reads nothing, and says nothing, when a stop comes while the window that names the file is open, though a file is named in it afterwards', async () => {
    const w = world();
    const brought = w.transfer.importWorkflow();
    await flush();
    expect(w.confirmer.abort()).toBe(true);
    w.opens[0]?.choose('C:\\x.json');
    await expect(brought).resolves.toEqual({ ok: false, reason: 'declined' });
    expect(w.read).not.toHaveBeenCalled();
    expect(w.windows.opened).toHaveLength(0);
  });

  it.each([
    ['workflows are off', { enabled: false }, 'off'],
    ['a private session is on', { isPrivate: true }, 'private'],
  ] as const)('opens no window when %s', async (_what, mode, reason) => {
    const w = world();
    Object.assign(w.mode, mode);
    await expect(w.transfer.importWorkflow()).resolves.toEqual({ ok: false, reason });
    expect(w.opens).toHaveLength(0);
  });

  it.each([
    ['the switch is turned off', { enabled: false }],
    ['a private session begins', { isPrivate: true }],
  ] as const)(
    'answers changed, reads nothing and shows nothing when %s while the window that names the file is open, whether the user named a file or closed it',
    async (_what, change) => {
      for (const path of ['C:\\x.json', null]) {
        const w = world();
        const brought = w.transfer.importWorkflow();
        await flush();
        Object.assign(w.mode, change);
        w.opens[0]?.choose(path);
        await expect(brought).resolves.toEqual({ ok: false, reason: 'changed' });
        expect(w.read).not.toHaveBeenCalled();
        expect(w.windows.opened).toHaveLength(0);
      }
    },
  );

  it('keeps the one slot while the file is read, so that nothing else opens a window then, and goes on', async () => {
    const w = world();
    let other: Promise<unknown> = Promise.resolve(null);
    w.read.mockImplementationOnce(() => {
      other = w.confirmer.ask([{ message: 'A run', detail: 'x', ok: 'Run workflow' }], 'settings');
      return Promise.resolve({ ok: true, text: textOf(5) });
    });
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose('C:\\x.json');
    await flush();
    await expect(other).resolves.toBe('busy');
    expect(w.windows.opened).toHaveLength(1);
    expect(w.windows.opened[0]?.page.message).toBe('Keep this workflow from a file?');
    w.windows.press(0, true);
    await expect(brought).resolves.toMatchObject({ ok: true, kept: 'saved' });
  });

  it('says that another window is open when the window that keeps the workflow cannot be shown for one, and keeps nothing', async () => {
    const w = world();
    vi.spyOn(w.confirmer, 'ask').mockResolvedValueOnce('busy');
    w.file(textOf(5));
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose('C:\\x.json');
    await expect(brought).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(w.store.list()).toHaveLength(0);
  });

  const comingWhileRead: Array<
    [
      string,
      (mode: { enabled: boolean; isPrivate: boolean }) => void,
      boolean,
      'declined' | 'changed',
    ]
  > = [
    ['a stop', () => undefined, true, 'declined'],
    [
      'the switch turned off, and the stop of the window that the app makes of it,',
      (mode) => {
        mode.enabled = false;
      },
      true,
      'changed',
    ],
    [
      'the switch turned off, with no stop of the window,',
      (mode) => {
        mode.enabled = false;
      },
      false,
      'changed',
    ],
    [
      'a private session, and the stop of the window that the app makes of it,',
      (mode) => {
        mode.isPrivate = true;
      },
      true,
      'changed',
    ],
    [
      'a private session, with no stop of the window,',
      (mode) => {
        mode.isPrivate = true;
      },
      false,
      'changed',
    ],
  ];

  it.each(comingWhileRead)(
    'shows no window of confirmation, and keeps nothing, when %s comes while the file is being read',
    async (_what, change, aborts, reason) => {
      const w = world();
      const reading: { release: () => void } = { release: () => undefined };
      w.read.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            reading.release = () => resolve({ ok: true, text: textOf(5) });
          }),
      );
      const brought = w.transfer.importWorkflow();
      await flush();
      w.opens[0]?.choose('C:\\x.json');
      await flush();
      expect(w.read).toHaveBeenCalledTimes(1);
      change(w.mode);
      if (aborts) expect(w.confirmer.abort()).toBe(true);
      reading.release();
      await expect(brought).resolves.toEqual({ ok: false, reason });
      expect(w.windows.opened).toHaveLength(0);
      expect(w.store.list()).toHaveLength(0);
    },
  );

  it('is busy while a window of the workflows is open', async () => {
    const w = world();
    const id = await w.keep(1);
    const exporting = w.transfer.exportWorkflow(id);
    await flush();
    await expect(w.transfer.importWorkflow()).resolves.toEqual({ ok: false, reason: 'busy' });
    expect(w.opens).toHaveLength(0);
    w.saves[0]?.choose(null);
    await exporting;
  });

  it.each([
    [
      'a file that is larger than a file of a workflow may be',
      { ok: false, reason: 'too-large' },
      'too-large',
    ],
    ['a file that cannot be read', { ok: false, reason: 'unreadable' }, 'unreadable'],
  ] as const)('answers for %s, and shows no window', async (_what, result, reason) => {
    const w = world();
    w.read.mockResolvedValueOnce(result);
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose('C:\\x.json');
    await expect(brought).resolves.toEqual({ ok: false, reason });
    expect(w.windows.opened).toHaveLength(0);
  });

  const BASE = (): Record<string, unknown> =>
    JSON.parse(canonicalJson(JSON.parse(textOf(5)))) as Record<string, unknown>;

  const BAD: ReadonlyArray<readonly [string, () => string, 'not-a-workflow' | 'too-large']> = [
    ['text that is not JSON', () => 'this is not a workflow', 'not-a-workflow'],
    ['JSON that is not an object', () => '[1,2,3]', 'not-a-workflow'],
    [
      'a file with a source of its own',
      () => JSON.stringify({ ...BASE(), source: 'written' }),
      'not-a-workflow',
    ],
    [
      'a file with a field that a workflow does not have',
      () => JSON.stringify({ ...BASE(), extra: 1 }),
      'not-a-workflow',
    ],
    [
      'a digest that is not the digest of what it holds',
      () => JSON.stringify({ ...BASE(), digest: 'a'.repeat(64) }),
      'not-a-workflow',
    ],
    ['a digest that is none', () => JSON.stringify({ ...BASE(), digest: 'xyz' }), 'not-a-workflow'],
    [
      'a workflow without steps',
      () => JSON.stringify({ ...BASE(), steps: [], digest: undefined }),
      'not-a-workflow',
    ],
    ['a file that is too big for a workflow', () => ' '.repeat(256 * 1024 + 1), 'too-large'],
  ];

  it.each(BAD)(
    'answers not-a-workflow, and nothing of the file, for %s',
    async (_what, make, reason) => {
      const w = world();
      w.file(make());
      const brought = w.transfer.importWorkflow();
      await flush();
      w.opens[0]?.choose('C:\\x.json');
      await expect(brought).resolves.toEqual({ ok: false, reason });
      expect(w.windows.opened).toHaveLength(0);
      expect(w.store.list()).toHaveLength(0);
    },
  );

  it('accepts a file that has no digest (written by hand), and shows it for the user to confirm like any other', async () => {
    const w = world();
    const { digest: _digest, ...rest } = BASE();
    void _digest;
    w.file(JSON.stringify(rest));
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose('C:\\x.json');
    await flush();
    expect(w.windows.opened).toHaveLength(1);
    w.windows.press(0, false);
    await brought;
  });

  it('does not run, and does not ask about, a workflow that has a step that a workflow may not have', async () => {
    const w = world();
    w.file(
      textOf(6, (draft) => {
        draft['steps'] = [
          {
            id: 's1',
            tool: 'close_app',
            args: { name: 'x' },
            intent: '',
            maxRisk: 'low',
            derived: [],
          },
        ];
      }),
    );
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose('C:\\x.json');
    await expect(brought).resolves.toEqual({ ok: false, reason: 'not-runnable' });
    expect(w.windows.opened).toHaveLength(0);
  });

  it('answers too-long when it would take more windows than are shown', async () => {
    const w = world();
    w.file(
      textOf(7, (draft) => {
        draft['steps'] = Array.from({ length: 12 }, (_, index) => ({
          id: `s${index + 1}`,
          tool: 'add_note',
          args: { text: `${'word '.repeat(196)}${index}` },
          intent: '',
          maxRisk: 'low',
          derived: [],
        }));
      }),
    );
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose('C:\\x.json');
    await expect(brought).resolves.toEqual({ ok: false, reason: 'too-long' });
    expect(w.windows.opened).toHaveLength(0);
  });

  it('shows a workflow with parameters with their defaults, and with what each asks for where it has none, and keeps it with the parameters', async () => {
    const w = world();
    w.file(
      textOf(8, (draft) => {
        draft['params'] = [
          { name: 'who', label: 'Whom', type: 'text' },
          { name: 'times', label: 'How many', type: 'number', default: 3 },
        ];
        draft['steps'] = [
          {
            id: 's1',
            tool: 'add_note',
            args: { text: { param: 'who' } },
            intent: '',
            maxRisk: 'low',
            derived: [],
          },
          {
            id: 's2',
            tool: 'set_volume',
            args: { action: 'set', percent: { param: 'times' } },
            intent: '',
            maxRisk: 'low',
            derived: [],
          },
        ];
      }),
    );
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose('C:\\x.json');
    await flush();
    // The review is longer than one window: every page is read and pressed, for the next one opens only after the one before was answered.
    for (let page = 0; page < w.windows.opened.length; page += 1) {
      w.windows.press(page, true);
      await flush();
    }
    const shown = w.windows.opened.map((one) => one.page.detail).join('\n');
    expect(shown).toContain('| <Whom>');
    expect(shown).toContain('percent: 3');
    // A parameter that has no default is shown as a stand-in, and the window says so.
    expect(shown.replace(/\s+/g, ' ')).toContain(
      'A value that the file leaves to be asked for when the workflow runs is shown as a stand-in here',
    );
    await expect(brought).resolves.toMatchObject({ ok: true });
    expect(w.store.list()[0]).toMatchObject({ paramCount: 2, source: 'imported' });
  });

  it('says that the same workflow is already kept, and writes nothing again', async () => {
    const w = world();
    for (let round = 0; round < 2; round += 1) {
      w.file(textOf(5));
      const brought = w.transfer.importWorkflow();
      await flush();
      w.opens[round]?.choose('C:\\x.json');
      await flush();
      w.windows.press(round, true);
      const answer = await brought;
      expect(answer).toMatchObject({ ok: true, kept: round === 0 ? 'saved' : 'unchanged' });
    }
    expect(w.store.list()).toHaveLength(1);
  });

  it.each([
    ['the switch is turned off', { enabled: false }],
    ['a private session begins', { isPrivate: true }],
  ] as const)(
    'keeps nothing when %s while the window of confirmation is open',
    async (_what, change) => {
      const w = world();
      w.file(textOf(5));
      const brought = w.transfer.importWorkflow();
      await flush();
      w.opens[0]?.choose('C:\\x.json');
      await flush();
      Object.assign(w.mode, change);
      w.confirmer.abort();
      await expect(brought).resolves.toEqual({ ok: false, reason: 'changed' });
      expect(w.store.list()).toHaveLength(0);
    },
  );

  it('keeps nothing when the workflows were changed while the window was open, whatever the user pressed', async () => {
    const w = world();
    const other = await w.keep(1);
    w.file(textOf(5));
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose('C:\\x.json');
    await flush();
    await w.store.delete(other);
    w.windows.press(0, true);
    await expect(brought).resolves.toEqual({ ok: false, reason: 'changed' });
    expect(w.store.list()).toHaveLength(0);
  });

  it.each([
    ['private', 'private'],
    ['full', 'full'],
    ['unreadable', 'failed'],
    ['failed', 'failed'],
    ['unknown', 'unknown'],
    ['invalid', 'not-a-workflow'],
  ] as const)(
    'says %s, as %s, when the store says that it did not keep it',
    async (outcome, reason) => {
      const w = world();
      w.saving.override = () => Promise.resolve({ outcome } as SaveOutcome);
      w.file(textOf(5));
      const brought = w.transfer.importWorkflow();
      await flush();
      w.opens[0]?.choose('C:\\x.json');
      await flush();
      w.windows.press(0, true);
      await expect(brought).resolves.toEqual({ ok: false, reason });
    },
  );

  it('never throws, answers unavailable, and logs by the kind of failure, never by its words', async () => {
    const w = world();
    w.read.mockRejectedValueOnce(new Error('cannot read C:\\Users\\Priya\\x.json'));
    const brought = w.transfer.importWorkflow();
    await flush();
    w.opens[0]?.choose('C:\\Users\\Priya\\x.json');
    await expect(brought).resolves.toEqual({ ok: false, reason: 'unavailable' });
    expect(loggedText(w.logger)).toContain('could not be brought in');
    expect(loggedText(w.logger)).not.toContain('Priya');
  });
});

import type { BrowserWindow } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfirmPage } from '@main/workflows/confirmation';
import { Confirmer, type ConfirmPort } from '@main/workflows/confirmer';
import { createElectronConfirm } from '@main/workflows/electronConfirm';

// Phase 6, P6-F: one native window at a time, for the whole app; yes only for the button that does the thing, in every window of a series, and never after an abort.

const world = vi.hoisted(() => ({
  shown: [] as Array<{ parent: unknown; options: Record<string, unknown> }>,
  next: (): Promise<{ response: number }> => Promise.resolve({ response: 1 }),
}));

vi.mock('electron', () => ({
  dialog: {
    showMessageBox: (...args: unknown[]) => {
      const options = (args.length === 2 ? args[1] : args[0]) as Record<string, unknown>;
      world.shown.push({ parent: args.length === 2 ? args[0] : undefined, options });
      return world.next();
    },
  },
}));

const page = (n: number, ok = 'Run workflow'): ConfirmPage => ({
  message: `Message ${n}`,
  detail: `Detail ${n}`,
  ok,
});

/** A port whose windows stay open until the test presses a button or the signal closes them, as a real window does. */
function fakePort() {
  const opened: Array<{ page: ConfirmPage; owner: string; signal: AbortSignal }> = [];
  const presses: Array<(pressed: boolean) => void> = [];
  const port: ConfirmPort = {
    ask: (shown, owner, signal) =>
      new Promise<boolean>((resolve) => {
        opened.push({ page: shown, owner, signal });
        presses.push(resolve);
        signal.addEventListener('abort', () => resolve(false), { once: true });
      }),
  };
  const press = (index: number, pressed: boolean): void => {
    const resolve = presses[index];
    if (resolve === undefined) throw new Error(`no window ${index}`);
    resolve(pressed);
  };
  return { port, opened, press };
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('the one window of the workflows', () => {
  it('asks the windows of a series one after the other and answers yes only when the user went on in each', async () => {
    const { port, opened, press } = fakePort();
    const confirmer = new Confirmer(port);
    const answer = confirmer.ask([page(1, 'Next'), page(2)], 'settings');
    await settle();
    expect(opened.map((one) => one.page.message)).toEqual(['Message 1']);
    expect(confirmer.busy).toBe(true);
    press(0, true);
    await settle();
    expect(opened.map((one) => one.page.message)).toEqual(['Message 1', 'Message 2']);
    expect(opened[1]?.owner).toBe('settings');
    press(1, true);
    await expect(answer).resolves.toBe('yes');
    expect(confirmer.busy).toBe(false);
  });

  it('answers no at the first window that the user does not go on in, and shows no more of the series', async () => {
    const { port, opened, press } = fakePort();
    const confirmer = new Confirmer(port);
    const answer = confirmer.ask([page(1, 'Next'), page(2, 'Next'), page(3)], 'assistant');
    await settle();
    press(0, true);
    await settle();
    press(1, false);
    await expect(answer).resolves.toBe('no');
    expect(opened).toHaveLength(2);
    expect(confirmer.busy).toBe(false);
  });

  it('is busy for a second question while one is open, shows nothing for it, and is free for the next one when the first is over', async () => {
    const { port, opened, press } = fakePort();
    const confirmer = new Confirmer(port);
    const first = confirmer.ask([page(1)], 'settings');
    await settle();
    await expect(confirmer.ask([page(2)], 'assistant')).resolves.toBe('busy');
    expect(opened).toHaveLength(1);
    press(0, true);
    await expect(first).resolves.toBe('yes');
    const second = confirmer.ask([page(3)], 'assistant');
    await settle();
    expect(opened).toHaveLength(2);
    press(1, false);
    await expect(second).resolves.toBe('no');
  });

  it('closes the window that is open when it is aborted, and a yes that comes after it is a no', async () => {
    const { port, opened, press } = fakePort();
    const confirmer = new Confirmer(port);
    const answer = confirmer.ask([page(1, 'Next'), page(2)], 'settings');
    await settle();
    confirmer.abort();
    expect(opened[0]?.signal.aborted).toBe(true);
    // An adapter that did not close its window: what is pressed in it is no longer an answer.
    press(0, true);
    await expect(answer).resolves.toBe('no');
    expect(opened).toHaveLength(1);
    expect(confirmer.busy).toBe(false);
  });

  it('is free for a question at once after an abort, even when the window of the one before has not closed', async () => {
    const stuck: Array<(pressed: boolean) => void> = [];
    let opened = 0;
    const port: ConfirmPort = {
      ask: () =>
        new Promise<boolean>((resolve) => {
          opened += 1;
          stuck.push(resolve);
        }),
    };
    const confirmer = new Confirmer(port);
    const first = confirmer.ask([page(1)], 'settings');
    await settle();
    confirmer.abort();
    const second = confirmer.ask([page(2)], 'settings');
    await settle();
    expect(opened).toBe(2);
    stuck[0]?.(true);
    await expect(first).resolves.toBe('no');
    // The window of the second question is open still, and the first one that ended does not free it.
    expect(confirmer.busy).toBe(true);
    stuck[1]?.(true);
    await expect(second).resolves.toBe('yes');
    expect(confirmer.busy).toBe(false);
  });

  it('answers no when the window cannot be shown, and is free again', async () => {
    const confirmer = new Confirmer({
      ask: () => Promise.reject(new Error('no window')),
    });
    await expect(confirmer.ask([page(1)], 'settings')).resolves.toBe('no');
    expect(confirmer.busy).toBe(false);
  });

  it('asks nothing of a series with no window', async () => {
    const { port, opened } = fakePort();
    await expect(new Confirmer(port).ask([], 'settings')).resolves.toBe('no');
    expect(opened).toEqual([]);
  });

  it('does not ask a window of the series after the abort that came between two of them', async () => {
    const { port, opened, press } = fakePort();
    const confirmer = new Confirmer(port);
    const answer = confirmer.ask([page(1, 'Next'), page(2)], 'settings');
    await settle();
    press(0, true);
    confirmer.abort();
    await expect(answer).resolves.toBe('no');
    expect(opened).toHaveLength(1);
  });
});

describe('the one window of the workflows, when the page is to know of it', () => {
  it('tells that a question opened and that it is over, and says whether an abort closed a window', async () => {
    const { port, press } = fakePort();
    const told: boolean[] = [];
    const confirmer = new Confirmer(port, () => told.push(confirmer.busy));
    expect(confirmer.abort()).toBe(false);
    expect(told).toEqual([]);
    const answer = confirmer.ask([page(1)], 'settings');
    await settle();
    expect(told).toEqual([true]);
    press(0, true);
    await expect(answer).resolves.toBe('yes');
    expect(told).toEqual([true, false]);
    // Busy and an empty series open nothing, and say nothing.
    const second = confirmer.ask([page(2)], 'settings');
    await settle();
    await expect(confirmer.ask([page(3)], 'assistant')).resolves.toBe('busy');
    await expect(new Confirmer(port, () => told.push(true)).ask([], 'settings')).resolves.toBe(
      'no',
    );
    expect(told).toEqual([true, false, true]);
    expect(confirmer.abort()).toBe(true);
    // The window is free, and the page is told so at once.
    expect(told).toEqual([true, false, true, false]);
    await expect(second).resolves.toBe('no');
  });

  it('is not changed by a page that cannot be told', async () => {
    const { port, press } = fakePort();
    const confirmer = new Confirmer(port, () => {
      throw new Error('the page is gone');
    });
    const answer = confirmer.ask([page(1)], 'settings');
    await settle();
    expect(confirmer.busy).toBe(true);
    press(0, true);
    await expect(answer).resolves.toBe('yes');
    expect(confirmer.busy).toBe(false);
  });
});

describe('the one window of the workflows, when work that is not a question holds it', () => {
  it('is busy while the work goes on and free when it is over, tells the page both times, and gives the answer of the work back as it is', async () => {
    const told: boolean[] = [];
    const confirmer = new Confirmer(fakePort().port, () => told.push(confirmer.busy));
    let finish: (path: string | null) => void = () => undefined;
    const held = confirmer.hold(() => new Promise<string | null>((resolve) => (finish = resolve)));
    await settle();
    expect(confirmer.busy).toBe(true);
    expect(told).toEqual([true]);
    finish('C:\\x.json');
    await expect(held).resolves.toEqual({ held: true, value: 'C:\\x.json' });
    expect(confirmer.busy).toBe(false);
    expect(told).toEqual([true, false]);
    const none = confirmer.hold(() => Promise.resolve(null));
    await expect(none).resolves.toEqual({ held: true, value: null });
  });

  it('is not held, and runs nothing, while a window is open, and a question is busy while the work goes on', async () => {
    const { port, press } = fakePort();
    const confirmer = new Confirmer(port);
    const question = confirmer.ask([page(1)], 'settings');
    await settle();
    const work = vi.fn(() => Promise.resolve(1));
    await expect(confirmer.hold(work)).resolves.toEqual({ held: false });
    expect(work).not.toHaveBeenCalled();
    press(0, true);
    await question;
    let finish: () => void = () => undefined;
    const held = confirmer.hold(() => new Promise<void>((resolve) => (finish = resolve)));
    await settle();
    await expect(confirmer.ask([page(2)], 'settings')).resolves.toBe('busy');
    await expect(confirmer.hold(work)).resolves.toEqual({ held: false });
    expect(work).not.toHaveBeenCalled();
    finish();
    await held;
  });

  it('ends the signal that the work is given on an abort, frees the window at once, and says that one was open', async () => {
    const confirmer = new Confirmer(fakePort().port);
    let given: AbortSignal | undefined;
    let finish: (path: string | null) => void = () => undefined;
    const held = confirmer.hold((signal) => {
      given = signal;
      return new Promise<string | null>((resolve) => (finish = resolve));
    });
    await settle();
    expect(given?.aborted).toBe(false);
    expect(confirmer.abort()).toBe(true);
    expect(given?.aborted).toBe(true);
    expect(confirmer.busy).toBe(false);
    finish(null);
    await expect(held).resolves.toEqual({ held: true, value: null });
  });

  it('is not freed by the end of the work of a window that an abort had closed, when another window has opened since', async () => {
    const confirmer = new Confirmer(fakePort().port);
    let finishFirst: (value: string) => void = () => undefined;
    let finishSecond: (value: string) => void = () => undefined;
    const first = confirmer.hold(() => new Promise<string>((resolve) => (finishFirst = resolve)));
    await settle();
    confirmer.abort();
    const second = confirmer.hold(() => new Promise<string>((resolve) => (finishSecond = resolve)));
    await settle();
    finishFirst('a');
    await first;
    expect(confirmer.busy).toBe(true);
    finishSecond('b');
    await second;
    expect(confirmer.busy).toBe(false);
  });

  it('frees the window when the work throws, and lets the error through', async () => {
    const confirmer = new Confirmer(fakePort().port);
    await expect(
      confirmer.hold(() => Promise.reject(new Error('the window failed'))),
    ).rejects.toThrow('the window failed');
    expect(confirmer.busy).toBe(false);
  });
});

describe('the native window through Electron', () => {
  const parent = (destroyed = false): BrowserWindow =>
    ({ isDestroyed: () => destroyed }) as unknown as BrowserWindow;

  beforeEach(() => {
    world.shown.length = 0;
    world.next = () => Promise.resolve({ response: 1 });
  });

  it('is a question with Cancel first, that Enter and Esc press and that the close box is, and the button that does the thing second', async () => {
    const owner = parent();
    const port = createElectronConfirm(() => owner);
    const controller = new AbortController();
    await expect(port.ask(page(1), 'settings', controller.signal)).resolves.toBe(true);
    expect(world.shown).toHaveLength(1);
    expect(world.shown[0]?.parent).toBe(owner);
    expect(world.shown[0]?.options).toMatchObject({
      type: 'question',
      message: 'Message 1',
      detail: 'Detail 1',
      buttons: ['Cancel', 'Run workflow'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal: controller.signal,
    });
  });

  it('answers false for Cancel, for the close box and for an error, and true only for the second button', async () => {
    const port = createElectronConfirm(() => parent());
    const signal = new AbortController().signal;
    world.next = () => Promise.resolve({ response: 0 });
    await expect(port.ask(page(1), 'settings', signal)).resolves.toBe(false);
    world.next = () => Promise.resolve({ response: 2 });
    await expect(port.ask(page(1), 'settings', signal)).resolves.toBe(false);
    world.next = () => Promise.reject(new Error('the window failed'));
    await expect(port.ask(page(1), 'settings', signal)).resolves.toBe(false);
    world.next = () => Promise.resolve({ response: 1 });
    await expect(port.ask(page(1), 'settings', signal)).resolves.toBe(true);
  });

  it('shows no window for a signal that already ended, and answers false for a button pressed after the signal ended', async () => {
    const port = createElectronConfirm(() => parent());
    const ended = new AbortController();
    ended.abort();
    await expect(port.ask(page(1), 'settings', ended.signal)).resolves.toBe(false);
    expect(world.shown).toHaveLength(0);
    const later = new AbortController();
    world.next = () => {
      later.abort();
      return Promise.resolve({ response: 1 });
    };
    await expect(port.ask(page(1), 'settings', later.signal)).resolves.toBe(false);
  });

  it('is shown with no owner when the window that it belongs to is gone', async () => {
    const gone = createElectronConfirm(() => parent(true));
    await gone.ask(page(1), 'settings', new AbortController().signal);
    const none = createElectronConfirm(() => undefined);
    await none.ask(page(1), 'assistant', new AbortController().signal);
    expect(world.shown.map((one) => one.parent)).toEqual([undefined, undefined]);
  });
});

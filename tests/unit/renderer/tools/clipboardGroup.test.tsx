import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClipboardStatus } from '@shared/hive/tools/clipboard/status';
import { applyPatch } from '@renderer/settings/lib/patch';
import { ToolsSection } from '@renderer/tools/ToolsSection';
import {
  asPatch,
  clearToasts,
  gate,
  makeView,
  renderWithController,
  startController,
  toastTitles,
  type StartOptions,
} from '../settings/support';

const OFF: ClipboardStatus = {
  enabled: false,
  recording: false,
  paused: false,
  count: 0,
  keepOnDisk: false,
  diskProblem: false,
  saveProblem: false,
};

const SWITCH = 'Remember what I copy';

async function mount(options: StartOptions = {}) {
  const h = await startController(options);
  const ui = renderWithController(<ToolsSection />, h.controller);
  return { h, ...ui };
}

afterEach(() => {
  vi.restoreAllMocks();
  clearToasts();
});

describe('Settings > Tools > Clipboard history > keeping it over a restart', () => {
  const KEEP = 'Keep it when Beekeeper closes';

  it('is off in a fresh install, and cannot be turned on while the history is off', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    const keep = screen.getByRole('switch', { name: KEEP });
    expect(keep).toHaveAttribute('aria-checked', 'false');
    expect(keep).toBeDisabled();
    await user.click(keep);
    expect(h.inputsOf('settings:update')).toEqual([]);
    await user.click(screen.getByRole('switch', { name: SWITCH }));
    expect(screen.getByRole('switch', { name: KEEP })).toBeEnabled();
    h.stop();
  });

  it('turns on with one minimal patch of its own, and does not turn the history on', async () => {
    const user = userEvent.setup();
    const { h } = await mount({
      view: makeView((view) => (view.tools.clipboardHistory = true)),
    });
    await user.click(screen.getByRole('switch', { name: KEEP }));
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { clipboardKeepOnDisk: true } }]);
    expect(h.main.view.tools.clipboardKeepOnDisk).toBe(true);
    expect(screen.getByRole('switch', { name: KEEP })).toHaveAttribute('aria-checked', 'true');
    h.stop();
  });

  it('says that what it keeps is sealed on the disk when it is, and says nothing of a failure then', async () => {
    const { h } = await mount({
      view: makeView((view) => {
        view.tools.clipboardHistory = true;
        view.tools.clipboardKeepOnDisk = true;
      }),
      handlers: {
        'clipboard:status': () => ({
          ...OFF,
          enabled: true,
          recording: true,
          keepOnDisk: true,
          count: 2,
        }),
      },
    });
    expect(
      await screen.findByText('2 items kept on this PC, sealed on its disk.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/could not keep the list on your disk/)).not.toBeInTheDocument();
    h.stop();
  });

  it('says that saving failed, not that the list is sealed on the disk or only in memory, when it could not be kept there (c-adv 034159 F1)', async () => {
    const { h } = await mount({
      view: makeView((view) => {
        view.tools.clipboardHistory = true;
        view.tools.clipboardKeepOnDisk = true;
      }),
      handlers: {
        'clipboard:status': () => ({
          ...OFF,
          enabled: true,
          recording: true,
          keepOnDisk: true,
          count: 2,
          saveProblem: true,
        }),
      },
    });
    expect(
      await screen.findByText(
        '2 items kept in memory on this PC. Saving them failed, and a file on its disk may hold copies.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/may still hold earlier copies/)).toBeInTheDocument();
    expect(screen.queryByText(/sealed on its disk|memory only|not on its disk/)).toBeNull();
    h.stop();
  });

  it('claims nothing about what is not on the disk while a file may hold copies (c-ui 012047 F1, c-cor 023350 F2)', async () => {
    const { h } = await mount({
      view: makeView((view) => {
        view.tools.clipboardHistory = true;
        view.tools.clipboardKeepOnDisk = true;
      }),
      handlers: {
        'clipboard:status': () => ({
          ...OFF,
          enabled: true,
          recording: true,
          keepOnDisk: true,
          count: 2,
          saveProblem: true,
          diskProblem: true,
        }),
      },
    });
    expect(
      await screen.findByText(
        '2 items kept in memory on this PC. Saving them failed, and a file on its disk may hold copies.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/may hold copies, the newest or earlier ones/)).toBeInTheDocument();
    expect(screen.queryByText(/memory only|not on its disk/)).not.toBeInTheDocument();
    h.stop();
  });

  it('says nothing of the disk when it is not asked to keep the list there', async () => {
    const { h } = await mount({
      view: makeView((view) => (view.tools.clipboardHistory = true)),
      handlers: {
        'clipboard:status': () => ({ ...OFF, enabled: true, recording: true, count: 2 }),
      },
    });
    expect(await screen.findByText('2 items kept in memory on this PC.')).toBeInTheDocument();
    expect(screen.queryByText(/could not save the list on your disk/)).not.toBeInTheDocument();
    h.stop();
  });

  it('says why when the change could not be written to the disk, next to its own switch', async () => {
    const user = userEvent.setup();
    let view = makeView((value) => (value.tools.clipboardHistory = true));
    const { h } = await mount({
      handlers: {
        'settings:get': () => view,
        'settings:update': (patch) => {
          view = applyPatch(view, asPatch(patch));
          throw new Error('Beekeeper could not save that setting to your disk.');
        },
      },
    });
    await user.click(screen.getByRole('switch', { name: KEEP }));
    const notice = await screen.findByRole('alert');
    expect(
      within(notice).getByText(/could not save that setting to your disk/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: KEEP })).toHaveAttribute('aria-checked', 'true');
    h.stop();
  });
});

describe('Settings > Tools > Clipboard history', () => {
  it('is off in a fresh install, says so, and has nothing to clear', async () => {
    const { h } = await mount();
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('heading', { name: 'Clipboard history' })).toBeInTheDocument();
    expect(screen.getByText('The history is off. Nothing is being recorded.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear now' })).toBeDisabled();
    h.stop();
  });

  it('turns on with one minimal patch, and the switch follows what main says', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(screen.getByRole('switch', { name: SWITCH }));
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { clipboardHistory: true } }]);
    expect(h.main.view.tools.clipboardHistory).toBe(true);
    expect(h.main.view.tools.clipboardKeepOnDisk).toBe(false);
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('switch', { name: SWITCH }));
    expect(h.inputsOf('settings:update')).toEqual([
      { tools: { clipboardHistory: true } },
      { tools: { clipboardHistory: false } },
    ]);
    h.stop();
  });

  it('says how many items it keeps, and never what they are', async () => {
    const { h } = await mount({
      view: makeView((view) => (view.tools.clipboardHistory = true)),
      handlers: {
        'clipboard:status': () => ({ ...OFF, enabled: true, recording: true, count: 3 }),
      },
    });
    expect(await screen.findByText('3 items kept in memory on this PC.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear now' })).toBeEnabled();
    h.stop();
  });

  it('says in the words of the consent how long it keeps what it keeps: a day, and a week for what is pinned', async () => {
    const { h } = await mount();
    const consent = screen.getByText(/Keeps the text you copied lately/);
    expect(consent).toHaveTextContent('up to 50 items for a day');
    expect(consent).toHaveTextContent('up to 5 pinned items for a week');
    h.stop();
  });

  it('says that a private session pauses it', async () => {
    const { h } = await mount({
      view: makeView((view) => (view.tools.clipboardHistory = true)),
      handlers: { 'clipboard:status': () => ({ ...OFF, enabled: true, paused: true }) },
    });
    expect(
      await screen.findByText('A private session is on, so nothing is being recorded or shown.'),
    ).toBeInTheDocument();
    h.stop();
  });

  it('forgets everything after a second press, and says how many items it forgot', async () => {
    const user = userEvent.setup();
    let count = 2;
    const { h } = await mount({
      view: makeView((view) => (view.tools.clipboardHistory = true)),
      handlers: {
        'clipboard:status': () => ({ ...OFF, enabled: true, recording: true, count }),
        'clipboard:clear': () => {
          const cleared = count;
          count = 0;
          return { cleared, diskCleared: true };
        },
      },
    });
    await screen.findByText('2 items kept in memory on this PC.');
    await user.click(screen.getByRole('button', { name: 'Clear now' }));
    expect(h.inputsOf('clipboard:clear')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Yes, forget 2 items' }));
    expect(h.inputsOf('clipboard:clear')).toEqual([{ confirm: true }]);
    await waitFor(() => expect(toastTitles()).toEqual(['Cleared 2 items']));
    expect(await screen.findByText(/Nothing is kept yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear now' })).toBeDisabled();
    h.stop();
  });

  it('says so when what it kept could not be removed, and lets the user try again', async () => {
    const user = userEvent.setup();
    let diskProblem = true;
    const { h } = await mount({
      handlers: {
        'clipboard:status': () => ({ ...OFF, diskProblem }),
        'clipboard:clear': () => {
          diskProblem = false;
          return { cleared: 0, diskCleared: true };
        },
      },
    });
    expect(await screen.findByText(/could not remove everything that it kept/)).toBeInTheDocument();
    const clear = screen.getByRole('button', { name: 'Clear now' });
    expect(clear).toBeEnabled();
    await user.click(clear);
    await user.click(screen.getByRole('button', { name: 'Yes, forget 1 item' }));
    await waitFor(() => expect(toastTitles()).toEqual(['Nothing to clear']));
    expect(screen.queryByText(/could not remove everything that it kept/)).not.toBeInTheDocument();
    h.stop();
  });

  it('can clear what is on the disk though it counts nothing, when the list could not be kept there as it is', async () => {
    const user = userEvent.setup();
    const { h } = await mount({
      view: makeView((view) => {
        view.tools.clipboardHistory = true;
        view.tools.clipboardKeepOnDisk = true;
      }),
      handlers: {
        'clipboard:status': () => ({
          ...OFF,
          enabled: true,
          recording: true,
          keepOnDisk: true,
          saveProblem: true,
        }),
        'clipboard:clear': () => ({ cleared: 0, diskCleared: true }),
      },
    });
    await screen.findByText(/could not save the list on your disk/);
    await user.click(screen.getByRole('button', { name: 'Clear now' }));
    await user.click(screen.getByRole('button', { name: 'Yes, forget all' }));
    expect(h.inputsOf('clipboard:clear')).toEqual([{ confirm: true }]);
    h.stop();
  });

  it('keeps the words of a clear that failed in a toast, and keeps what it shows', async () => {
    const user = userEvent.setup();
    const { h } = await mount({
      view: makeView((view) => (view.tools.clipboardHistory = true)),
      handlers: {
        'clipboard:status': () => ({ ...OFF, enabled: true, recording: true, count: 4 }),
        'clipboard:clear': () => {
          throw new Error('The history could not be reached.');
        },
      },
    });
    await screen.findByText('4 items kept in memory on this PC.');
    await user.click(screen.getByRole('button', { name: 'Clear now' }));
    await user.click(screen.getByRole('button', { name: 'Yes, forget 4 items' }));
    await waitFor(() => expect(toastTitles()).toEqual(['Could not clear the clipboard history']));
    expect(screen.getByText('4 items kept in memory on this PC.')).toBeInTheDocument();
    h.stop();
  });

  it('says so when what it holds could not be asked, offers to ask again, and keeps Clear now to be pressed', async () => {
    const user = userEvent.setup();
    let answer: 'broken' | 'held' | 'ok' = 'broken';
    let release: () => void = () => undefined;
    const { h } = await mount({
      view: makeView((view) => (view.tools.clipboardHistory = true)),
      handlers: {
        'clipboard:status': () => {
          if (answer === 'broken') throw new Error('The history could not be reached.');
          const status = { ...OFF, enabled: true, recording: true, count: 3 };
          if (answer === 'ok') return status;
          return new Promise<ClipboardStatus>((resolve) => (release = () => resolve(status)));
        },
      },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Beekeeper could not ask about the clipboard history just now.',
    );
    expect(screen.queryByText('Looking at the history...')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear now' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    // It failed again: the button is there to be pressed once more.
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    answer = 'held';
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('button', { name: 'Trying again...' })).toBeInTheDocument();
    await act(async () => {
      release();
      await Promise.resolve();
    });
    expect(await screen.findByText('3 items kept in memory on this PC.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // The button that was pressed is gone: the focus is on what it brought back.
    expect(screen.getByRole('group', { name: 'What the history keeps' })).toHaveFocus();
    h.stop();
  });

  it.each([
    ['typing in another field', () => screen.getByLabelText('Program to keep minimized')],
    ['a press elsewhere on the page', () => screen.getByRole('heading', { name: 'Workspaces' })],
  ])(
    'leaves the focus where the person has taken it while the answer to Try again is awaited: %s',
    async (_what, elsewhere) => {
      const user = userEvent.setup();
      let broken = true;
      const answer = gate();
      const { h } = await mount({
        view: makeView((view) => (view.tools.clipboardHistory = true)),
        handlers: {
          'clipboard:status': async () => {
            if (broken) throw new Error('The history could not be reached.');
            await answer.promise;
            return { ...OFF, enabled: true, recording: true };
          },
        },
      });
      await screen.findByRole('alert');
      broken = false;
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      const target = elsewhere();
      await user.click(target);
      if (target instanceof HTMLInputElement) await user.keyboard('note');
      const taken = document.activeElement;
      await act(async () => {
        answer.open();
        await answer.promise;
      });
      expect(await screen.findByText(/Nothing is kept yet/)).toBeInTheDocument();
      expect(taken).toHaveFocus();
      if (target instanceof HTMLInputElement) {
        await user.keyboard('pad');
        expect(target).toHaveValue('notepad');
      }
      h.stop();
    },
  );

  it('can be cleared while what it holds cannot be asked, and asks again after it', async () => {
    const user = userEvent.setup();
    let broken = true;
    const { h } = await mount({
      view: makeView((view) => (view.tools.clipboardHistory = true)),
      handlers: {
        'clipboard:status': () => {
          if (broken) throw new Error('The history could not be reached.');
          return { ...OFF, enabled: true, recording: true };
        },
        'clipboard:clear': () => {
          broken = false;
          return { cleared: 2, diskCleared: true };
        },
      },
    });
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Clear now' }));
    await user.click(screen.getByRole('button', { name: 'Yes, forget all' }));
    await waitFor(() => expect(toastTitles()).toEqual(['Cleared 2 items']));
    expect(await screen.findByText(/Nothing is kept yet/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    h.stop();
  });

  it('says that what it could not remove is still on the disk, although it cannot ask what it holds before or after', async () => {
    const user = userEvent.setup();
    let broken = true;
    const { h } = await mount({
      view: makeView((view) => (view.tools.clipboardHistory = true)),
      handlers: {
        'clipboard:status': () => {
          if (broken) throw new Error('The history could not be reached.');
          return { ...OFF, enabled: true, recording: true };
        },
        'clipboard:clear': () => ({ cleared: 2, diskCleared: false }),
      },
    });
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Clear now' }));
    await user.click(screen.getByRole('button', { name: 'Yes, forget all' }));
    expect(await screen.findByText(/could not remove everything that it kept/)).toBeInTheDocument();
    // The files are still there, so it is not said to be done: a warning, and the notice is told to a screen reader.
    expect(toastTitles()).toEqual(['Cleared, but a file is still there']);
    expect(
      screen.getByText(/could not remove everything that it kept/).closest('[role="status"]'),
    ).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Clear now' })).toBeEnabled();
    // Once main can be asked again, what it says of the disk is the word that counts: the files are gone by now.
    broken = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Nothing is kept yet/)).toBeInTheDocument();
    expect(screen.queryByText(/could not remove everything that it kept/)).not.toBeInTheDocument();
    h.stop();
  });

  it('keeps what it knows when a later ask fails, with no word of a failure', async () => {
    const ticks: (() => void)[] = [];
    const realSet = window.setInterval.bind(window);
    vi.spyOn(window, 'setInterval').mockImplementation(((
      handler: TimerHandler,
      ms?: number,
      ...args: unknown[]
    ) => {
      if (ms !== 5000) return realSet(handler, ms, ...args);
      ticks.push(handler as () => void);
      return 5000 + ticks.length;
    }) as typeof window.setInterval);
    let broken = false;
    const { h } = await mount({
      view: makeView((view) => (view.tools.clipboardHistory = true)),
      handlers: {
        'clipboard:status': () => {
          if (broken) throw new Error('The history could not be reached.');
          return { ...OFF, enabled: true, recording: true, count: 2 };
        },
      },
    });
    await screen.findByText('2 items kept in memory on this PC.');
    broken = true;
    await act(async () => {
      ticks.at(-1)?.();
      await Promise.resolve();
    });
    expect(h.inputsOf('clipboard:status')).toHaveLength(2);
    expect(screen.getByText('2 items kept in memory on this PC.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    h.stop();
  });

  it('asks again now and then while it is on, so that what is copied meanwhile is counted, and stops when the page is left', async () => {
    const ticks: (() => void)[] = [];
    const cleared: unknown[] = [];
    const realSet = window.setInterval.bind(window);
    const realClear = window.clearInterval.bind(window);
    vi.spyOn(window, 'setInterval').mockImplementation(((
      handler: TimerHandler,
      ms?: number,
      ...args: unknown[]
    ) => {
      if (ms !== 5000) return realSet(handler, ms, ...args);
      ticks.push(handler as () => void);
      return 5000 + ticks.length;
    }) as typeof window.setInterval);
    vi.spyOn(window, 'clearInterval').mockImplementation((id) => {
      if (typeof id === 'number' && id > 5000) cleared.push(id);
      else realClear(id);
    });
    let count = 0;
    const { h, unmount } = await mount({
      view: makeView((view) => (view.tools.clipboardHistory = true)),
      handlers: {
        'clipboard:status': () => ({ ...OFF, enabled: true, recording: true, count }),
      },
    });
    await screen.findByText(/Nothing is kept yet/);
    expect(ticks).toHaveLength(1);
    count = 1;
    act(() => ticks[0]?.());
    expect(await screen.findByText('1 item kept in memory on this PC.')).toBeInTheDocument();
    unmount();
    expect(cleared).toEqual([5001]);
    h.stop();
  });

  it('does not ask again and again while it is off', async () => {
    const intervals: (number | undefined)[] = [];
    const realSet = window.setInterval.bind(window);
    vi.spyOn(window, 'setInterval').mockImplementation(((
      handler: TimerHandler,
      ms?: number,
      ...args: unknown[]
    ) => {
      intervals.push(ms);
      return realSet(handler, ms, ...args);
    }) as typeof window.setInterval);
    const { h } = await mount();
    await screen.findByText('The history is off. Nothing is being recorded.');
    expect(h.inputsOf('clipboard:status')).toHaveLength(1);
    expect(intervals).not.toContain(5000);
    h.stop();
  });

  it('says why when the change could not be written to the disk, and shows what the app has', async () => {
    const user = userEvent.setup();
    let view = makeView();
    const { h } = await mount({
      handlers: {
        'settings:get': () => view,
        'settings:update': (patch) => {
          view = applyPatch(view, asPatch(patch));
          throw new Error('Beekeeper could not save that setting to your disk.');
        },
      },
    });
    await user.click(screen.getByRole('switch', { name: SWITCH }));
    const notice = await screen.findByRole('alert');
    expect(
      within(notice).getByText(/could not save that setting to your disk/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true');
    h.stop();
  });
});

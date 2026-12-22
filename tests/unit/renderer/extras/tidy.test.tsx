import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  emptyLearned,
  learnedViewOf,
  type LearnedFile,
  type LearnedView,
  type TidyResult,
} from '@shared/hive/extras/learned';
import type { LogEntry, Rollup } from '@shared/hive/extras/tidy';
import { LearnedSection } from '@renderer/extras/learned/LearnedSection';
import { LEFTOVER } from '@renderer/extras/learned/words';
import {
  clearToasts,
  gate,
  makeView,
  renderWithController,
  startController,
  type Handlers,
} from '../settings/support';

afterEach(() => {
  clearToasts();
  vi.restoreAllMocks();
});

const HOUR = 3_600_000;
/** A moment `span` ago, a few seconds inside the bucket of its words. */
const ago = (span: number): number => Date.now() - span - 5_000;

const month = (name: string, changes: Partial<Rollup> = {}): Rollup => ({
  month: name,
  succeeded: 1,
  failed: 0,
  cancelled: 0,
  kinds: [{ kind: 'launch', succeeded: 1, failed: 0, cancelled: 0 }],
  ...changes,
});

const line = (action: LogEntry['action'], count: number, at = ago(2 * HOUR)): LogEntry => ({
  at,
  action,
  count,
});

type Shown = Pick<LearnedView, 'state' | 'enabled' | 'private'> &
  Pick<Partial<LearnedView>, 'problem' | 'leftover'>;

function viewOf(file: Partial<LearnedFile> = {}, shown: Partial<Shown> = {}): LearnedView {
  return learnedViewOf(
    { state: 'ready', enabled: true, private: false, ...shown },
    { ...emptyLearned(), ...file },
  );
}

const ZERO = { folded: 0, apps: 0, picks: 0, folders: 0, months: 0 };

/** A main process that holds the view, answers a tidying with what the test says and forgets the log when it is asked to. */
function holding(file: Partial<LearnedFile> = {}, shown: Partial<Shown> = {}) {
  const main = {
    view: viewOf(file, shown),
    tidied: 0,
    answer: { ok: true, did: { ...ZERO, folded: 3, apps: 2 } } as TidyResult,
    forgot: [] as unknown[],
  };
  const handlers: Handlers = {
    'learned:view': () => main.view,
    'learned:tidy': () => {
      main.tidied += 1;
      return main.answer;
    },
    'learned:forget': (input) => {
      main.forgot.push(input);
      if (input.what === 'log') main.view = { ...main.view, tidy: { ...main.view.tidy, log: [] } };
      return { ok: true };
    },
  };
  return { main, handlers };
}

async function mount(options: { on?: boolean; handlers?: Handlers } = {}) {
  const h = await startController({
    view: makeView((draft) => {
      draft.memory.learn = options.on ?? true;
    }),
    handlers: options.handlers ?? holding().handlers,
  });
  renderWithController(<LearnedSection />, h.controller);
  return h;
}

const region = async () => screen.findByRole('region', { name: 'Tidying up' });
/** The element whose whole text is this: for a sentence that has a time of its own in it. */
const wholly = (text: string) => (_content: string, node: Element | null) =>
  node?.textContent === text;
const TIDY_BUTTON = 'Tidy up now';

describe('Settings > Memory: what was folded into months (ME-13)', () => {
  it('counts the tasks that were folded with the others and lists the months, the newest first', async () => {
    const { handlers } = holding({
      outcomes: [
        {
          id: 'task-000001',
          at: ago(HOUR),
          result: 'succeeded',
          kinds: ['launch'],
          tools: ['open_app'],
          steps: 1,
          problems: 0,
          asked: false,
          screen: false,
          bees: 0,
          seconds: 2,
        },
      ],
      rollups: [
        month('2026-09', { succeeded: 1 }),
        month('2026-10', {
          succeeded: 2,
          failed: 1,
          kinds: [{ kind: 'launch', succeeded: 2, failed: 1, cancelled: 0 }],
        }),
      ],
    });
    await mount({ handlers });
    expect(
      await screen.findByText('5 tasks: 4 worked, 1 did not work, 0 were stopped.'),
    ).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Earlier months, as totals' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'October 2026: 3 tasks: 2 worked, 1 did not work.',
      'September 2026: 1 task: 1 worked.',
    ]);
  });

  it('shows the six newest months, and all of them when the user asks', async () => {
    const user = userEvent.setup();
    const { handlers } = holding({
      rollups: Array.from({ length: 8 }, (_, n) =>
        month(`2026-${String(12 - n).padStart(2, '0')}`),
      ),
    });
    await mount({ handlers });
    const list = await screen.findByRole('list', { name: 'Earlier months, as totals' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(6);
    await user.click(screen.getByRole('button', { name: 'Show all 8 months' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(8);
    await user.click(screen.getByRole('button', { name: 'Show fewer months' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(6);
  });

  it('names a month as UTC has it, whatever the time zone of the PC is', async () => {
    const zone = process.env['TZ'];
    process.env['TZ'] = 'Pacific/Pago_Pago';
    try {
      const { handlers } = holding({ rollups: [month('2026-10')] });
      await mount({ handlers });
      const list = await screen.findByRole('list', { name: 'Earlier months, as totals' });
      expect(list).toHaveTextContent('October 2026: 1 task: 1 worked.');
    } finally {
      if (zone === undefined) delete process.env['TZ'];
      else process.env['TZ'] = zone;
    }
  });

  it('shows no list of months when nothing was folded', async () => {
    await mount();
    await screen.findByText('No task has ended since Beekeeper began to learn.');
    expect(screen.queryByRole('list', { name: 'Earlier months, as totals' })).toBeNull();
  });
});

describe('Settings > Memory: Tidying up (ME-13)', () => {
  it('says what the tidying is and when it was last made, and lists what it did in fixed words, the newest first', async () => {
    const { handlers } = holding({
      consolidatedAt: ago(2 * HOUR),
      log: [
        line('folded', 3),
        line('expired-apps', 1),
        line('expired-picks', 2, ago(50 * HOUR)),
        line('expired-folders', 1, ago(50 * HOUR)),
        line('expired-months', 2, ago(60 * HOUR)),
      ],
    });
    await mount({ handlers });
    const tidying = await region();
    expect(within(tidying).getByText(/Once a day, while learning is on/)).toBeInTheDocument();
    expect(
      within(tidying).getByText(/more than 30 days before the newest thing that it kept/),
    ).toBeInTheDocument();
    expect(within(tidying).getByText(/more than 90 days before it\./)).toBeInTheDocument();
    expect(
      within(tidying).getByText(/never changes a memory that you asked it to keep/),
    ).toBeInTheDocument();
    expect(within(tidying).getByText(wholly('Last tidied 2 hours ago.'))).toBeInTheDocument();
    const lines = within(within(tidying).getByRole('list', { name: 'What was tidied' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(lines).toEqual([
      'Folded 3 tasks into the totals of their months. 2 hours ago',
      'Forgot 1 app that was used more than 90 days before the latest thing that was counted. 2 hours ago',
      'Forgot 2 picks of an app for some words that were made more than 90 days before the latest thing that was counted. 2 days ago',
      'Forgot 1 folder that was used more than 90 days before the latest thing that was counted. 2 days ago',
      'Dropped the totals of 2 months that were more than 2 years older than the latest. 2 days ago',
    ]);
  });

  it('says that it was never made, and that it did nothing yet, when that is so', async () => {
    await mount();
    const tidying = await region();
    expect(within(tidying).getByText('Not tidied yet.')).toBeInTheDocument();
    expect(within(tidying).getByText('Nothing has been tidied yet.')).toBeInTheDocument();
    expect(within(tidying).queryByRole('button', { name: 'Clear this list' })).toBeNull();
  });

  it('offers no more lines when there are no more than are shown', async () => {
    const { handlers } = holding({
      log: Array.from({ length: 8 }, (_, n) => line('expired-apps', n + 1, ago((n + 2) * HOUR))),
    });
    await mount({ handlers });
    const tidying = await region();
    expect(within(tidying).getAllByRole('listitem')).toHaveLength(8);
    expect(within(tidying).queryByRole('button', { name: /Show all/ })).toBeNull();
  });

  it('shows the first lines and all of them when the user asks', async () => {
    const user = userEvent.setup();
    const { handlers } = holding({
      log: Array.from({ length: 12 }, (_, n) => line('expired-apps', n + 1, ago((n + 2) * HOUR))),
    });
    await mount({ handlers });
    const tidying = await region();
    const items = () => within(tidying).getAllByRole('listitem');
    expect(items()).toHaveLength(8);
    await user.click(within(tidying).getByRole('button', { name: 'Show all 12 lines' }));
    expect(items()).toHaveLength(12);
    await user.click(within(tidying).getByRole('button', { name: 'Show fewer lines' }));
    expect(items()).toHaveLength(8);
  });

  describe('Tidy up now', () => {
    it('asks first, does nothing when the user gives it up, and tidies once when the user confirms', async () => {
      const user = userEvent.setup();
      const held = holding();
      await mount({ handlers: held.handlers });
      const tidying = await region();
      await user.click(within(tidying).getByRole('button', { name: TIDY_BUTTON }));
      expect(within(tidying).getByText(/This cannot be undone\./)).toBeInTheDocument();
      // The question says the rule that is made, which is relative to the newest thing that was kept (a task, an app, a folder or a pick) and not to the clock (c-cor F4, c-docs 001230 F1).
      expect(
        within(tidying).getByText(
          'Tidy up now? Tasks that ended more than 30 days before the newest thing that Beekeeper kept (a task, an app, a folder or a pick) are folded into totals, and apps, folders and picks that you used more than 90 days before it are forgotten. This cannot be undone.',
        ),
      ).toBeInTheDocument();
      expect(held.main.tidied).toBe(0);
      await user.click(within(tidying).getByRole('button', { name: 'Cancel' }));
      expect(held.main.tidied).toBe(0);
      await user.click(within(tidying).getByRole('button', { name: TIDY_BUTTON }));
      await user.click(within(tidying).getByRole('button', { name: 'Tidy up' }));
      await waitFor(() => expect(held.main.tidied).toBe(1));
    });

    it('says what it did in a status of its own under the button, keeps the focus on the button, and does not take it to the heading', async () => {
      const user = userEvent.setup();
      const held = holding();
      const h = await mount({ handlers: held.handlers });
      const tidying = await region();
      await user.click(within(tidying).getByRole('button', { name: TIDY_BUTTON }));
      await user.click(within(tidying).getByRole('button', { name: 'Tidy up' }));
      const status = await within(tidying).findByRole('status');
      expect(status).toHaveTextContent(
        'Tidied: 3 tasks folded into monthly totals; 2 apps forgotten.',
      );
      expect(within(tidying).getByRole('button', { name: TIDY_BUTTON })).toHaveFocus();
      expect(screen.getByRole('heading', { name: 'What Beekeeper learned' })).not.toHaveFocus();
      // It asked again what was learned, to show what it came to.
      await waitFor(() => expect(h.inputsOf('learned:view')).toHaveLength(2));
    });

    it.each([
      ['nothing was to do', { ok: true, did: ZERO }, 'Nothing needed tidying.'],
      [
        'a month, a folder and a pick went',
        { ok: true, did: { ...ZERO, months: 1, folders: 1, picks: 1 } },
        'Tidied: 1 pick forgotten; 1 folder forgotten; the totals of 1 month dropped.',
      ],
      [
        'an older copy of the file stands',
        { ok: true, did: { ...ZERO, folded: 1 }, leftover: true },
        /Tidied: 1 task folded into monthly totals\. Forgotten, but an older copy is still on this PC/,
      ],
      [
        'learning is off',
        { ok: false, reason: 'off' },
        'Learning is off, so nothing is tidied now.',
      ],
      [
        'a private session is on',
        { ok: false, reason: 'private' },
        'A private session is on, so nothing is tidied now. End the private session first.',
      ],
      [
        'something changed while it waited',
        { ok: false, reason: 'stale' },
        'Something changed while Beekeeper was getting to it, so nothing was tidied. Try again.',
      ],
      [
        'the file could not be written',
        { ok: false, reason: 'write-failed' },
        'Beekeeper could not save that. Nothing was changed.',
      ],
    ] as Array<[string, TidyResult, string | RegExp]>)(
      'says in words what came of it when %s',
      async (_why, answer, words) => {
        const user = userEvent.setup();
        const held = holding();
        held.main.answer = answer;
        await mount({ handlers: held.handlers });
        const tidying = await region();
        await user.click(within(tidying).getByRole('button', { name: TIDY_BUTTON }));
        await user.click(within(tidying).getByRole('button', { name: 'Tidy up' }));
        expect(await within(tidying).findByRole('status')).toHaveTextContent(words);
      },
    );

    it('says in words that it could not ask, when the question itself fails, and shows nothing of the failure', async () => {
      const user = userEvent.setup();
      const held = holding();
      held.handlers['learned:tidy'] = () => {
        throw new Error('C:\\Users\\Someone\\secret.docx');
      };
      await mount({ handlers: held.handlers });
      const tidying = await region();
      await user.click(within(tidying).getByRole('button', { name: TIDY_BUTTON }));
      await user.click(within(tidying).getByRole('button', { name: 'Tidy up' }));
      expect(await within(tidying).findByRole('status')).toHaveTextContent(
        'Beekeeper could not ask for that just now. Nothing was changed.',
      );
      expect(document.body.textContent).not.toContain('secret.docx');
    });

    it('is not offered in a private session, and nor is clearing the list', async () => {
      const { handlers } = holding({ log: [line('folded', 3)] }, { private: true });
      await mount({ handlers });
      const tidying = await region();
      expect(within(tidying).getByRole('button', { name: TIDY_BUTTON })).toBeDisabled();
      expect(within(tidying).getByRole('button', { name: 'Clear this list' })).toBeDisabled();
    });

    it('holds every other request of the page while it is under way', async () => {
      const user = userEvent.setup();
      const slow = gate();
      const busy = holding({ rollups: [month('2026-10')], log: [line('folded', 1)] });
      busy.handlers['learned:tidy'] = async () => {
        await slow.promise;
        return busy.main.answer;
      };
      await mount({ handlers: busy.handlers });
      const tidying = await region();
      await user.click(within(tidying).getByRole('button', { name: TIDY_BUTTON }));
      await user.click(within(tidying).getByRole('button', { name: 'Tidy up' }));
      expect(screen.getByRole('button', { name: 'Forget how my tasks ended' })).toBeDisabled();
      expect(within(tidying).getByRole('button', { name: 'Clear this list' })).toBeDisabled();
      slow.open();
      await within(tidying).findByRole('status');
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Forget how my tasks ended' })).toBeEnabled(),
      );
    });
  });

  describe('Clear this list', () => {
    it('asks first, forgets the log, says so under the button, and the list is empty after', async () => {
      const user = userEvent.setup();
      const held = holding({ log: [line('folded', 3)] });
      await mount({ handlers: held.handlers });
      const tidying = await region();
      await user.click(within(tidying).getByRole('button', { name: 'Clear this list' }));
      expect(held.main.forgot).toEqual([]);
      await user.click(within(tidying).getByRole('button', { name: 'Clear' }));
      await waitFor(() => expect(held.main.forgot).toEqual([{ what: 'log', confirm: true }]));
      expect(await within(tidying).findByRole('status')).toHaveTextContent('Cleared the list.');
      await within(tidying).findByText('Nothing has been tidied yet.');
      expect(within(tidying).queryByRole('button', { name: 'Clear this list' })).toBeNull();
    });

    it('keeps the keyboard in Tidying up when the list is cleared: the button that was pressed goes with the list, and the focus is on the words that say that it was cleared (c-ui 235558 F3)', async () => {
      const user = userEvent.setup();
      const held = holding({ log: [line('folded', 3)] });
      await mount({ handlers: held.handlers });
      const tidying = await region();
      within(tidying).getByRole('button', { name: 'Clear this list' }).focus();
      await user.keyboard('{Enter}');
      // The question holds the focus on its safe answer first: the keyboard goes on to "Clear" and confirms.
      const confirm = within(tidying).getByRole('button', { name: 'Clear' });
      confirm.focus();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(held.main.forgot).toEqual([{ what: 'log', confirm: true }]));

      const status = await within(tidying).findByRole('status');
      await waitFor(() => expect(status).toHaveTextContent('Cleared the list.'));
      await waitFor(() => expect(status).toHaveFocus());
      expect(tidying.contains(document.activeElement)).toBe(true);
    });

    it('keeps the keyboard on the words when the list is cleared though an older copy of the file remains (c-adv 035847 F2)', async () => {
      const user = userEvent.setup();
      const held = holding({ log: [line('folded', 3)] });
      const forget = held.handlers['learned:forget'];
      held.handlers['learned:forget'] = (input) => {
        void forget?.(input);
        return { ok: true, leftover: true };
      };
      await mount({ handlers: held.handlers });
      const tidying = await region();
      await user.click(within(tidying).getByRole('button', { name: 'Clear this list' }));
      within(tidying).getByRole('button', { name: 'Clear' }).focus();
      await user.keyboard('{Enter}');
      const status = within(tidying).getByRole('status');
      await waitFor(() => expect(status).toHaveTextContent(LEFTOVER));
      await waitFor(() => expect(status).toHaveFocus());
    });

    it('does not move the focus to the status when the list could not be cleared: the button is there still', async () => {
      const user = userEvent.setup();
      const held = holding({ log: [line('folded', 3)] });
      held.handlers['learned:forget'] = () => {
        throw new Error('The file is in use');
      };
      await mount({ handlers: held.handlers });
      const tidying = await region();
      // The focus is never put on the status, not even for a moment: the button that was pressed is there still, and the words are read out as they come (a live region).
      const focused = vi.fn();
      within(tidying).getByRole('status').addEventListener('focus', focused);
      await user.click(within(tidying).getByRole('button', { name: 'Clear this list' }));
      await user.click(within(tidying).getByRole('button', { name: 'Clear' }));
      // The words of what went wrong are in the status. The page is let settle first (what moves the focus is a tick behind the words).
      await waitFor(() => expect(within(tidying).getByRole('status')).toHaveTextContent(/\S/));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      expect(within(tidying).getByRole('status')).not.toHaveTextContent('Cleared the list.');
      expect(focused).not.toHaveBeenCalled();
      expect(within(tidying).getByRole('status')).not.toHaveFocus();
      expect(within(tidying).getByRole('button', { name: 'Clear this list' })).toBeInTheDocument();
    });
  });

  it('says that learning is off, and offers no tidying with it off, while what was learned can still be looked at', async () => {
    const user = userEvent.setup();
    const { handlers } = holding({}, { enabled: false });
    await mount({ on: false, handlers });
    await user.click(await screen.findByRole('button', { name: 'Show what was learned' }));
    const tidying = await region();
    expect(within(tidying).getByText(/Learning is off, so nothing is tidied/)).toBeInTheDocument();
    expect(within(tidying).getByRole('button', { name: TIDY_BUTTON })).toBeDisabled();
  });

  it('asks again when the main process says that something changed, and shows the new log', async () => {
    const held = holding();
    const h = await mount({ handlers: held.handlers });
    const tidying = await region();
    await within(tidying).findByText('Nothing has been tidied yet.');
    held.main.view = viewOf({ consolidatedAt: ago(HOUR), log: [line('folded', 4, ago(HOUR))] });
    act(() => h.emit('learned:changed', null));
    await waitFor(() =>
      expect(within(tidying).getByRole('list', { name: 'What was tidied' })).toHaveTextContent(
        'Folded 4 tasks into the totals of their months. 1 hour ago',
      ),
    );
  });
});

describe('Settings > Memory: what is tidied can still be forgotten (ME-13)', () => {
  it('lets the user forget what was counted when only the lines about the counters that went are left', async () => {
    const { handlers } = holding({ log: [line('expired-apps', 4)] });
    await mount({ handlers });
    await region();
    expect(screen.getByRole('button', { name: 'Forget what Beekeeper counted' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Forget how my tasks ended' })).toBeDisabled();
  });

  it.each([['expired-apps'], ['expired-picks'], ['expired-folders']] as const)(
    'lets the user forget what was counted when the log still says that %s',
    async (action) => {
      const { handlers } = holding({ log: [line(action, 2)] });
      await mount({ handlers });
      await region();
      expect(screen.getByRole('button', { name: 'Forget what Beekeeper counted' })).toBeEnabled();
    },
  );

  it('lets the user forget how tasks ended when the log still says that the totals of months went, and no task is left', async () => {
    const { handlers } = holding({ log: [line('expired-months', 2)] });
    await mount({ handlers });
    await region();
    expect(screen.getByRole('button', { name: 'Forget how my tasks ended' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Forget what Beekeeper counted' })).toBeDisabled();
  });

  it('lets the user forget how tasks ended when only totals of months are left', async () => {
    const { handlers } = holding({ rollups: [month('2026-10')] });
    await mount({ handlers });
    await region();
    expect(screen.getByRole('button', { name: 'Forget how my tasks ended' })).toBeEnabled();
  });

  it('says that an older copy of the file stands, for as long as it does', async () => {
    const held = holding({}, { leftover: true });
    const h = await mount({ handlers: held.handlers });
    expect(await screen.findByText(/an older copy is still on this PC/)).toBeInTheDocument();
    held.main.view = viewOf({}, { leftover: false });
    act(() => h.emit('learned:changed', null));
    await waitFor(() => expect(screen.queryByText(/an older copy is still on this PC/)).toBeNull());
  });
});

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  emptyLearned,
  outcomesViewOf,
  type LearnedFile,
  type LearnedResult,
  type LearnedView,
  type Outcome,
} from '@shared/hive/extras/learned';
import { LearnedSection } from '@renderer/extras/learned/LearnedSection';
import {
  clearToasts,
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

function outcome(n: number, changes: Partial<Outcome> = {}): Outcome {
  return {
    id: `task-${String(n).padStart(6, '0')}`,
    at: ago(2 * HOUR),
    result: 'succeeded',
    kinds: ['launch'],
    tools: ['open_app'],
    steps: 2,
    problems: 0,
    asked: false,
    screen: false,
    bees: 0,
    seconds: 4,
    ...changes,
  };
}

function viewOf(outcomes: readonly Outcome[], changes: Partial<LearnedView> = {}): LearnedView {
  const file: LearnedFile = { ...emptyLearned(), outcomes: [...outcomes] };
  return {
    state: 'ready',
    enabled: true,
    private: false,
    outcomes: outcomesViewOf(file),
    ...changes,
  };
}

const SWITCH = 'Learn from how I use Beekeeper';

/** A main process that holds what was learned and forgets on request, so that the page and the main process agree as they do for real. */
function holding(outcomes: Outcome[], changes: Partial<LearnedView> = {}) {
  const main = {
    view: viewOf(outcomes, changes),
    forgot: 0,
    answer: { ok: true } as LearnedResult,
  };
  const handlers: Handlers = {
    'learned:view': () => main.view,
    'learned:forget': () => {
      main.forgot += 1;
      if (main.answer.ok) main.view = viewOf([], { enabled: main.view.enabled });
      return main.answer;
    },
    'learned:startFresh': () => {
      main.view = viewOf([], { state: 'absent' });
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
    handlers: options.handlers ?? holding([]).handlers,
  });
  renderWithController(<LearnedSection />, h.controller);
  return h;
}

const switchNamed = () => screen.getByRole('switch', { name: SWITCH });

describe('Settings > Memory: what Beekeeper learns', () => {
  it('is off by default, does not read what was kept, and sends one minimal patch when it is turned on', async () => {
    const user = userEvent.setup();
    const held = holding([outcome(1)]);
    const h = await mount({ on: false, handlers: held.handlers });
    expect(switchNamed()).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText(/Learning is off\. Nothing is learned/)).toBeInTheDocument();
    expect(h.inputsOf('learned:view')).toEqual([]);

    await user.click(switchNamed());

    expect(h.inputsOf('settings:update')).toEqual([{ memory: { learn: true } }]);
    await waitFor(() => expect(switchNamed()).toHaveAttribute('aria-checked', 'true'));
    expect(h.main.view.memory).toMatchObject({ learn: true, enabled: false });
    h.stop();
  });

  it('reads what was kept only when the user asks, while learning is off, and says that none of it is used', async () => {
    const user = userEvent.setup();
    const h = await mount({ on: false, handlers: holding([outcome(1), outcome(2)]).handlers });
    await user.click(screen.getByRole('button', { name: 'Show what was learned' }));
    expect(await screen.findByText(/2 tasks: 2 worked/)).toBeInTheDocument();
    expect(
      screen.getByText(/Learning is off\. What was learned before is listed here/),
    ).toBeInTheDocument();
    expect(h.inputsOf('learned:view')).toHaveLength(1);
    h.stop();
  });

  it('shows how tasks ended, by kind of work and the latest of them, in words and with no word of what was asked', async () => {
    const outcomes = [
      outcome(3, { kinds: ['launch', 'screen'], result: 'failed', steps: 1, at: ago(5 * 60_000) }),
      outcome(2, { kinds: [], result: 'cancelled', steps: 0 }),
      outcome(1, { kinds: ['notes'], result: 'succeeded', steps: 3 }),
    ];
    const h = await mount({ handlers: holding(outcomes).handlers });
    expect(
      await screen.findByText('3 tasks: 1 worked, 1 did not work, 1 was stopped.'),
    ).toBeInTheDocument();
    const kinds = within(screen.getByRole('list', { name: 'How each kind of work went' }));
    expect(kinds.getByText(/Opening apps, sites, settings and files/)).toBeInTheDocument();
    expect(kinds.getByText(/Looking at the screen and working it/)).toBeInTheDocument();
    const latest = within(screen.getByRole('list', { name: 'The latest tasks' })).getAllByRole(
      'listitem',
    );
    expect(latest).toHaveLength(3);
    expect(latest[0]).toHaveTextContent(
      'Opening apps, sites, settings and files; looking at the screen and working it did not work, 1 step, 5 minutes ago.',
    );
    expect(latest[1]).toHaveTextContent('No tool was used was stopped, 0 steps, 2 hours ago.');
    expect(latest[2]).toHaveTextContent(
      'Writing a note and deleting the latest one worked, 3 steps, 2 hours ago.',
    );
    h.stop();
  });

  it('says "something else" for a kind that it has no words for, and shows nothing that is not in its closed words', async () => {
    const h = await mount({
      handlers: holding([outcome(1, { kinds: ['constructor', 'a-later-kit'] })]).handlers,
    });
    const latest = await screen.findByRole('list', { name: 'The latest tasks' });
    expect(within(latest).getByRole('listitem')).toHaveTextContent(
      /^Something else; something else worked, 2 steps/,
    );
    h.stop();
  });

  it('says that nothing has ended yet, and does not offer to forget nothing', async () => {
    const h = await mount();
    expect(
      await screen.findByText('No task has ended since Beekeeper began to learn.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Forget how my tasks ended' })).toBeDisabled();
    h.stop();
  });

  it('forgets what it learned when the user confirms, says so, and shows the list that is left', async () => {
    const user = userEvent.setup();
    const held = holding([outcome(1), outcome(2)]);
    const h = await mount({ handlers: held.handlers });
    await screen.findByText(/2 tasks/);

    await user.click(screen.getByRole('button', { name: 'Forget how my tasks ended' }));
    // The question first, with the focus on the answer that does nothing.
    expect(
      screen.getByText('Forget how your tasks ended? This cannot be undone.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(held.main.forgot).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Forget' }));

    await waitFor(() =>
      expect(h.inputsOf('learned:forget')).toEqual([{ what: 'outcomes', confirm: true }]),
    );
    expect(
      await screen.findByText('No task has ended since Beekeeper began to learn.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Forgotten.');
    h.stop();
  });

  it('does not forget when the user gives the question up', async () => {
    const user = userEvent.setup();
    const held = holding([outcome(1)]);
    const h = await mount({ handlers: held.handlers });
    await screen.findByText(/1 task:/);
    await user.click(screen.getByRole('button', { name: 'Forget how my tasks ended' }));
    await user.keyboard('{Escape}');
    expect(held.main.forgot).toBe(0);
    expect(screen.getByRole('button', { name: 'Forget how my tasks ended' })).toBeInTheDocument();
    h.stop();
  });

  it.each([
    [
      'private',
      'A private session is on, so nothing is forgotten now. End the private session first.',
    ],
    ['write-failed', 'Beekeeper could not save that. Nothing was changed.'],
    ['unknown-outcome', 'It is not known whether that was forgotten. Look at the list again.'],
  ] as const)(
    'says what was refused when it cannot forget (%s), in words that repeat nothing that was kept',
    async (reason, words) => {
      const user = userEvent.setup();
      const held = holding([outcome(1)]);
      held.main.answer = { ok: false, reason };
      const h = await mount({ handlers: held.handlers });
      await screen.findByText(/1 task:/);
      await user.click(screen.getByRole('button', { name: 'Forget how my tasks ended' }));
      await user.click(screen.getByRole('button', { name: 'Forget' }));
      expect(await screen.findByText(words)).toBeInTheDocument();
      h.stop();
    },
  );

  it('says that an older copy of the file could not be removed yet when the main process says so', async () => {
    const user = userEvent.setup();
    const held = holding([outcome(1)]);
    held.main.answer = { ok: true, leftover: true };
    const h = await mount({ handlers: held.handlers });
    await screen.findByText(/1 task:/);
    await user.click(screen.getByRole('button', { name: 'Forget how my tasks ended' }));
    await user.click(screen.getByRole('button', { name: 'Forget' }));
    expect(
      await screen.findByText(/Forgotten, but an older copy is still on this PC/),
    ).toBeInTheDocument();
    h.stop();
  });

  it('says that a private session is on, and does not offer to forget, from the view and from what guardian:state says later', async () => {
    const h = await mount({ handlers: holding([outcome(1)], { private: true }).handlers });
    await screen.findByText(/1 task:/);
    expect(screen.getByText(/A private session is on: nothing is learned/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Forget how my tasks ended' })).toBeDisabled();
    h.emit('guardian:state', { privateSession: false });
    await waitFor(() =>
      expect(
        screen.queryByText(/A private session is on: nothing is learned/),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Forget how my tasks ended' })).toBeEnabled();
    h.stop();
  });

  it('takes the news that something changed from the main process', async () => {
    const h = await mount();
    await screen.findByText('No task has ended since Beekeeper began to learn.');
    h.emit('learned:changed', viewOf([outcome(1)]));
    expect(await screen.findByText(/1 task: 1 worked/)).toBeInTheDocument();
    h.stop();
  });

  it.each([
    ['locked', 'It was made for another user of Windows or on another PC, so it is left as it is.'],
    ['damaged', 'The file is damaged, so it is left as it is.'],
  ] as const)(
    'says that a file that is %s is left as it is, and puts it aside only when the user confirms',
    async (state, words) => {
      const user = userEvent.setup();
      const held = holding([], { state });
      const h = await mount({ handlers: held.handlers });
      expect(
        await screen.findByText(new RegExp(`Beekeeper cannot open what it learned. ${words}`)),
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Start fresh' }));
      expect(h.inputsOf('learned:startFresh')).toEqual([]);
      await user.click(screen.getAllByRole('button', { name: 'Start fresh' })[0] as HTMLElement);
      await waitFor(() => expect(h.inputsOf('learned:startFresh')).toEqual([{ confirm: true }]));
      expect(await screen.findByRole('status')).toHaveTextContent(
        'Started fresh. The old file was put aside, not deleted.',
      );
      h.stop();
    },
  );

  it('says that the file cannot be opened just now, and asks again when the user presses Try again', async () => {
    const user = userEvent.setup();
    const held = holding([], { state: 'unavailable' });
    const h = await mount({ handlers: held.handlers });
    expect(await screen.findByText(/cannot open what it learned just now/)).toBeInTheDocument();
    held.main.view = viewOf([outcome(1)]);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/1 task:/)).toBeInTheDocument();
    h.stop();
  });

  it('says that it could not ask at all when the request fails, and tries again', async () => {
    const user = userEvent.setup();
    let fail = true;
    const handlers: Handlers = {
      'learned:view': () => {
        if (fail) throw new Error('no answer');
        return viewOf([outcome(1)]);
      },
    };
    const h = await mount({ handlers });
    expect(
      await screen.findByText('Beekeeper could not ask for what it learned just now.'),
    ).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/1 task:/)).toBeInTheDocument();
    h.stop();
  });

  it('is told of nothing by a window that is gone: a change after the page was left is not shown', async () => {
    const h = await mount();
    await screen.findByText('No task has ended since Beekeeper began to learn.');
    act(() => h.stop());
    expect(
      screen.getByText('No task has ended since Beekeeper began to learn.'),
    ).toBeInTheDocument();
  });
});

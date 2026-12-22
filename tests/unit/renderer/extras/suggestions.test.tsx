import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  emptyLearned,
  learnedViewOf,
  type LearnedResult,
  type LearnedView,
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

const DAY = 86_400_000;
const SWITCH = 'Suggest things based on what Beekeeper learned';
type Suggested = LearnedView['suggestions'];

function viewOf(suggestions: Suggested, changes: Partial<LearnedView> = {}): LearnedView {
  const view = learnedViewOf({ state: 'ready', enabled: true, private: false }, emptyLearned());
  return { ...view, suggestions, ...changes };
}

/** A main process that holds what is kept of the pointing out, and forgets it on request as the real one does. */
function holding(suggestions: Suggested, changes: Partial<LearnedView> = {}) {
  const main = { view: viewOf(suggestions, changes), answer: { ok: true } as LearnedResult };
  const handlers: Handlers = {
    'learned:view': () => main.view,
    'learned:forget': (input) => {
      if (!main.answer.ok) return main.answer;
      if (input.what === 'suggestions') {
        main.view = { ...main.view, suggestions: { kept: false, never: false, until: null } };
      }
      return main.answer;
    },
  };
  return { main, handlers };
}

async function mount(
  held: ReturnType<typeof holding>,
  options: { learning?: boolean; suggesting?: boolean } = {},
) {
  const h = await startController({
    view: makeView((draft) => {
      draft.memory.learn = options.learning ?? true;
      draft.memory.suggestions = options.suggesting ?? true;
    }),
    handlers: held.handlers,
  });
  renderWithController(<LearnedSection />, h.controller);
  return h;
}

const area = () => screen.findByRole('region', { name: 'Suggestions in the bar' });

describe('Settings > Memory: the suggestions in the bar (ME-14)', () => {
  it('has a switch that is off until the user turns it on, says what it does and what it does not, and sends one minimal patch', async () => {
    const user = userEvent.setup();
    const held = holding({ kept: false, never: false, until: null });
    const h = await mount(held, { suggesting: false });
    const toggle = screen.getByRole('switch', { name: SWITCH });
    expect(toggle).not.toBeChecked();
    expect(
      screen.getByText(/It says nothing of what it noticed \(no app, no word, no number\)/),
    ).toBeInTheDocument();
    expect(screen.getByText(/at most once a day/)).toBeInTheDocument();
    await user.click(toggle);
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ memory: { suggestions: true } }]),
    );
    h.stop();
  });

  it('says what is the state of it, in words that name nothing that was learned', async () => {
    const waiting = await mount(
      holding({ kept: true, never: false, until: Date.now() + 3 * DAY - 60_000 }),
    );
    expect(
      await within(await area()).findByText(/may point something out again in 3 days/),
    ).toBeInTheDocument();
    waiting.stop();
  });

  it.each([
    [
      'it was never shown',
      { kept: false, never: false, until: null },
      /now and then, at most once a day/,
    ],
    [
      'the user said Not again',
      { kept: true, never: true, until: null },
      /You said Not again, so Beekeeper does not point things out in the bar any more/,
    ],
  ] as const)('tells that %s', async (_why, state, words) => {
    const h = await mount(holding(state));
    expect(await within(await area()).findByText(words)).toBeInTheDocument();
    h.stop();
  });

  it('says that they are off, and what to do, while the switch is off, and still lets what is kept be shown again', async () => {
    const h = await mount(holding({ kept: true, never: true, until: null }), {
      suggesting: false,
    });
    const shown = await area();
    expect(within(shown).getByText(/Suggestions in the bar are off\./)).toBeInTheDocument();
    expect(within(shown).getByRole('button', { name: 'Show suggestions again' })).toBeEnabled();
    h.stop();
  });

  it.each([
    ['it was never shown', { kept: false, never: false, until: null }],
    ['it waits', { kept: true, never: false, until: Date.now() + 3 * DAY }],
  ] as const)(
    'does not say that the bar will point things out while learning is off, when %s: it will not until learning is on (c-cor 002123 F2)',
    async (_why, state) => {
      const user = userEvent.setup();
      const h = await mount(holding(state), { learning: false });
      await user.click(await screen.findByRole('button', { name: 'Show what was learned' }));
      const shown = await area();
      expect(
        within(shown).getByText(/does not point things out in the bar while it does not learn/),
      ).toBeInTheDocument();
      expect(within(shown).queryByText(/now and then, at most once a day/)).not.toBeInTheDocument();
      expect(within(shown).queryByText(/may point something out again/)).not.toBeInTheDocument();
      h.stop();
    },
  );

  it('says what the user decided, whether or not learning is on: Not again is Not again', async () => {
    const user = userEvent.setup();
    const h = await mount(holding({ kept: true, never: true, until: null }), { learning: false });
    await user.click(await screen.findByRole('button', { name: 'Show what was learned' }));
    expect(
      await within(await area()).findByText(
        /You said Not again, so Beekeeper does not point things out in the bar any more/,
      ),
    ).toBeInTheDocument();
    h.stop();
  });

  it('is off when nothing is kept: there is nothing to show again', async () => {
    const h = await mount(holding({ kept: false, never: false, until: null }));
    expect(
      within(await area()).getByRole('button', { name: 'Show suggestions again' }),
    ).toBeDisabled();
    h.stop();
  });

  it('forgets what is kept of them when the user asks, says so where they asked, and keeps the focus there', async () => {
    const user = userEvent.setup();
    const held = holding({ kept: true, never: true, until: null });
    const h = await mount(held);
    const shown = await area();
    await user.click(within(shown).getByRole('button', { name: 'Show suggestions again' }));
    await waitFor(() =>
      expect(h.inputsOf('learned:forget')).toEqual([{ what: 'suggestions', confirm: true }]),
    );
    expect(await within(shown).findByText('Suggestions can come again.')).toBeInTheDocument();
    // What is kept is gone, so the button is off and the words are the ones of a state that was never used; the focus is on the heading of the area, where the words are.
    await waitFor(() =>
      expect(within(shown).getByRole('button', { name: 'Show suggestions again' })).toBeDisabled(),
    );
    await waitFor(() =>
      expect(within(shown).getByRole('heading', { name: 'Suggestions in the bar' })).toHaveFocus(),
    );
    expect(screen.getByRole('heading', { name: 'What Beekeeper learned' })).not.toHaveFocus();
    expect(screen.getByRole('status', { name: 'What was done' })).toHaveTextContent(
      'Suggestions can come again.',
    );
    h.stop();
  });

  it('says what was refused, in words that name what was asked, and changes nothing', async () => {
    const user = userEvent.setup();
    const held = holding({ kept: true, never: true, until: null });
    held.main.answer = { ok: false, reason: 'stale' };
    const h = await mount(held);
    const shown = await area();
    await user.click(within(shown).getByRole('button', { name: 'Show suggestions again' }));
    expect(
      await within(shown).findByText(
        'Something changed while Beekeeper was getting to it, so nothing was forgotten. Try again.',
      ),
    ).toBeInTheDocument();
    expect(within(shown).getByRole('button', { name: 'Show suggestions again' })).toBeEnabled();
    h.stop();
  });

  it('is off in a private session, as every button of the page is', async () => {
    const h = await mount(holding({ kept: true, never: true, until: null }, { private: true }));
    expect(
      within(await area()).getByRole('button', { name: 'Show suggestions again' }),
    ).toBeDisabled();
    h.stop();
  });
});

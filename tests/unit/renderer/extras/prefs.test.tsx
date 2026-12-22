import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  emptyLearned,
  learnedViewOf,
  type LearnedResult,
  type LearnedView,
} from '@shared/hive/extras/learned';
import type { AppPrefView, BrowserPrefView, PrefView } from '@shared/hive/extras/prefs';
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

type Shown = Pick<LearnedView, 'state' | 'enabled' | 'private'>;

const CODE = { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut' } as const;
const BLOCKS = { key: 'code blocks', name: 'Code Blocks', kind: 'shortcut' } as const;

function appPref(state: AppPrefView['state'], changes: Partial<AppPrefView> = {}): AppPrefView {
  return {
    id: 'app:code',
    kind: 'app',
    subject: 'code',
    state,
    app: CODE,
    evidence: { picked: 4, of: 5 },
    candidates: [
      { ...CODE, picked: 4 },
      { ...BLOCKS, picked: 1 },
    ],
    ...changes,
  };
}

function browserPref(
  state: BrowserPrefView['state'],
  changes: Partial<BrowserPrefView> = {},
): BrowserPrefView {
  return {
    id: 'browser',
    kind: 'browser',
    state,
    browser: 'Edge',
    evidence: { opened: 9, of: 10 },
    ...changes,
  };
}

function viewOf(prefs: readonly PrefView[], changes: Partial<Shown> = {}): LearnedView {
  const view = learnedViewOf(
    { state: 'ready', enabled: true, private: false, ...changes },
    emptyLearned(),
  );
  return { ...view, prefs: [...prefs] };
}

/** A main process that answers what the page asks about the preferences, and changes what it shows as the real one does. */
function holding(prefs: PrefView[], changes: Partial<Shown> = {}) {
  const main = { view: viewOf(prefs, changes), answer: { ok: true } as LearnedResult };
  const handlers: Handlers = {
    'learned:view': () => main.view,
    'learned:prefer': (input) => {
      if (!main.answer.ok) return main.answer;
      const rest = main.view.prefs.filter((pref) => {
        if (input.op === 'forget') return pref.id !== input.id;
        if (input.op === 'rememberBrowser') return pref.kind !== 'browser';
        return true;
      });
      const next = rest.map((pref): PrefView => {
        if (input.op === 'use' || input.op === 'decline') {
          if (pref.kind !== 'app' || pref.subject !== input.subject) return pref;
          const app = pref.candidates.find((one) => one.key === input.key) ?? pref.app;
          return {
            ...pref,
            app: { key: app.key, name: app.name, kind: app.kind },
            state: input.op === 'use' ? 'on' : 'off',
          };
        }
        if (input.op === 'declineBrowser' && pref.kind === 'browser')
          return { ...pref, state: 'off' };
        return pref;
      });
      main.view = { ...main.view, prefs: next };
      return main.answer;
    },
    'learned:forget': (input) => {
      if (!main.answer.ok) return main.answer;
      if (input.what === 'prefs') main.view = { ...main.view, prefs: [] };
      return main.answer;
    },
  };
  return { main, handlers };
}

async function mount(
  held: ReturnType<typeof holding>,
  options: { learning?: boolean; memory?: boolean } = {},
) {
  const h = await startController({
    view: makeView((draft) => {
      draft.memory.learn = options.learning ?? true;
      draft.memory.enabled = options.memory ?? true;
    }),
    handlers: held.handlers,
  });
  renderWithController(<LearnedSection />, h.controller);
  return h;
}

const list = () => screen.findByRole('list', { name: 'What Beekeeper noticed' });

describe('Settings > Memory: what Beekeeper noticed of how the user likes things done', () => {
  it('says that nothing is worth a suggestion yet, tells the rules, and offers to forget nothing', async () => {
    const h = await mount(holding([]));
    expect(await screen.findByText(/Nothing has been noticed yet/)).toBeInTheDocument();
    expect(screen.getByText(/at least 4 of every 5/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing is used until you say so/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Forget what I decided' })).toBeDisabled();
    h.stop();
  });

  it('suggests an app for some words with the evidence in words, and keeps it when the user says so, by one request that names the words and the app', async () => {
    const user = userEvent.setup();
    const held = holding([appPref('suggested')]);
    const h = await mount(held);
    const rows = within(await list()).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent(
      /^When you say \u201Ccode\u201D, you pick Visual Studio Code \(4 of the 5 times that you were asked\)\./,
    );
    await user.click(
      screen.getByRole('button', { name: 'Use Visual Studio Code for \u201Ccode\u201D' }),
    );

    await waitFor(() =>
      expect(h.inputsOf('learned:prefer')).toEqual([
        { op: 'use', subject: 'code', key: 'visual studio code', kind: 'shortcut' },
      ]),
    );
    expect(await screen.findByRole('status', { name: 'What was done' })).toHaveTextContent(
      'Kept. Beekeeper opens that app without asking when you say those words.',
    );
    expect(
      await within(await list()).findByText(/you picked it 4 of the 5 times/),
    ).toHaveTextContent(
      'When you say \u201Ccode\u201D, Beekeeper opens Visual Studio Code without asking (you picked it 4 of the 5 times that you were asked).',
    );
    h.stop();
  });

  it('says no to a suggestion, and the row says so and offers to forget it', async () => {
    const user = userEvent.setup();
    const h = await mount(holding([appPref('suggested')]));
    await user.click(
      await screen.findByRole('button', { name: 'Not Visual Studio Code for \u201Ccode\u201D' }),
    );
    await waitFor(() =>
      expect(h.inputsOf('learned:prefer')).toEqual([
        { op: 'decline', subject: 'code', key: 'visual studio code', kind: 'shortcut' },
      ]),
    );
    expect(await screen.findByText(/You said no to/)).toHaveTextContent(
      'You said no to Visual Studio Code for \u201Ccode\u201D.',
    );
    expect(
      screen.getByRole('button', { name: 'Forget what you decided for \u201Ccode\u201D' }),
    ).toBeEnabled();
    expect(screen.queryByRole('button', { name: /^Not Visual/ })).not.toBeInTheDocument();
    h.stop();
  });

  it('changes what is kept to another of the apps that the words were picked for: the button says what it will do, and sends that app', async () => {
    const user = userEvent.setup();
    const h = await mount(holding([appPref('on')]));
    expect(await within(await list()).findByText(/without asking/)).toBeInTheDocument();
    // Nothing is to change while the app that is shown is the one that is chosen.
    expect(screen.queryByRole('button', { name: /^Change to/ })).not.toBeInTheDocument();
    const choose = screen.getByRole('combobox', { name: 'The app to open for \u201Ccode\u201D' });
    expect(
      within(choose)
        .getAllByRole('option')
        .map((one) => one.textContent),
    ).toEqual(['Visual Studio Code', 'Code Blocks']);
    await user.selectOptions(choose, 'shortcut:code blocks');
    await user.click(
      screen.getByRole('button', { name: 'Change to Code Blocks for \u201Ccode\u201D' }),
    );
    await waitFor(() =>
      expect(h.inputsOf('learned:prefer')).toEqual([
        { op: 'use', subject: 'code', key: 'code blocks', kind: 'shortcut' },
      ]),
    );
    h.stop();
  });

  it('keeps the page where it is after a request, puts the focus on the line that was changed, and says what was done in that line (c-ui F2)', async () => {
    const user = userEvent.setup();
    const mail = appPref('suggested', { id: 'app:mail', subject: 'mail' });
    const h = await mount(holding([appPref('suggested'), mail]));
    const lines = () => within(screen.getByRole('list', { name: 'What Beekeeper noticed' }));
    const second = (await within(await list()).findAllByRole('listitem'))[1] as HTMLElement;
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    await user.click(
      within(second).getByRole('button', { name: 'Use Visual Studio Code for \u201Cmail\u201D' }),
    );
    await waitFor(() => expect(h.inputsOf('learned:prefer')).toHaveLength(1));
    // The line that was changed has the focus (not the heading of the section, which scrolls the page to the top), and it says what was done.
    await waitFor(() => expect(lines().getAllByRole('listitem')[1]).toHaveFocus());
    expect(screen.getByRole('heading', { name: 'What Beekeeper learned' })).not.toHaveFocus();
    expect(
      within(lines().getAllByRole('listitem')[1] as HTMLElement).getByText(
        'Kept. Beekeeper opens that app without asking when you say those words.',
      ),
    ).toBeInTheDocument();
    // It is put there without scrolling the page to it.
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    // The other line says nothing of it, and it is said once in the list: not again under the heading, which is for a line that is gone.
    expect(
      within(lines().getAllByRole('listitem')[0] as HTMLElement).queryByText(/^Kept\./),
    ).not.toBeInTheDocument();
    const area = screen.getByRole('heading', { name: 'What Beekeeper noticed' }).parentElement;
    expect(
      within(area as HTMLElement).getAllByText(/^Kept\. Beekeeper opens that app/),
    ).toHaveLength(1);
    h.stop();
  });

  it('keeps the focus on the line, and says in that line what went wrong, when a request is refused (c-ui F2)', async () => {
    const user = userEvent.setup();
    const held = holding([
      appPref('suggested'),
      appPref('suggested', { id: 'app:mail', subject: 'mail' }),
    ]);
    held.main.answer = { ok: false, reason: 'write-failed' };
    const h = await mount(held);
    const lines = () => within(screen.getByRole('list', { name: 'What Beekeeper noticed' }));
    const second = (await within(await list()).findAllByRole('listitem'))[1] as HTMLElement;
    await user.click(
      within(second).getByRole('button', { name: 'Use Visual Studio Code for \u201Cmail\u201D' }),
    );
    await waitFor(() => expect(lines().getAllByRole('listitem')[1]).toHaveFocus());
    expect(screen.getByRole('heading', { name: 'What Beekeeper learned' })).not.toHaveFocus();
    expect(
      within(lines().getAllByRole('listitem')[1] as HTMLElement).getByText(
        'Beekeeper could not save that. Nothing was changed.',
      ),
    ).toBeInTheDocument();
    h.stop();
  });

  it('puts the focus on the heading of the list when the line that was acted on is gone, and says what was done under it, not at the end of the page (c-ui F2)', async () => {
    const user = userEvent.setup();
    const h = await mount(holding([appPref('off')]));
    await user.click(
      await screen.findByRole('button', { name: 'Forget what you decided for \u201Ccode\u201D' }),
    );
    await waitFor(() => expect(h.inputsOf('learned:prefer')).toHaveLength(1));
    const heading = screen.getByRole('heading', { name: 'What Beekeeper noticed' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByRole('heading', { name: 'What Beekeeper learned' })).not.toHaveFocus();
    // Said in the list that the user acted in (the status of the whole page is at the end of it, where the user is not looking).
    expect(
      within(heading.parentElement as HTMLElement).getByText('Forgotten.'),
    ).toBeInTheDocument();
    h.stop();
  });

  it('lets the box of apps shrink to the card, whatever the name of an app is: a name of 80 letters pushed it out of the window at 780 px (c-ui F1)', async () => {
    const long = 'W'.repeat(80);
    const wide = appPref('on', {
      candidates: [
        { ...CODE, picked: 4 },
        { key: 'w'.repeat(80), name: long, kind: 'shortcut', picked: 1 },
      ],
    });
    const h = await mount(holding([wide]));
    const box = await screen.findByRole('combobox', {
      name: 'The app to open for \u201Ccode\u201D',
    });
    // A box that is as wide as its widest name cannot go inside a card that is narrower: these two let it be as narrow as the card is.
    expect(box).toHaveClass('min-w-0', 'max-w-full');
    expect(within(box).getByRole('option', { name: long })).toBeInTheDocument();
    h.stop();
  });

  it('stops using the app that is kept and says no to the app that is suggested, whichever app the box shows: only Use it and Change take the app of the box (c-cor F3)', async () => {
    const user = userEvent.setup();
    const kept = await mount(holding([appPref('on')]));
    const choose = await screen.findByRole('combobox', {
      name: 'The app to open for \u201Ccode\u201D',
    });
    await user.selectOptions(choose, 'shortcut:code blocks');
    // The button names the app that is kept, and the one that would be put in its place has its own button.
    expect(
      screen.getByRole('button', { name: 'Change to Code Blocks for \u201Ccode\u201D' }),
    ).toBeEnabled();
    await user.click(
      screen.getByRole('button', { name: 'Stop using Visual Studio Code for \u201Ccode\u201D' }),
    );
    await waitFor(() =>
      expect(kept.inputsOf('learned:prefer')).toEqual([
        { op: 'decline', subject: 'code', key: 'visual studio code', kind: 'shortcut' },
      ]),
    );
    expect(await screen.findByRole('status', { name: 'What was done' })).toHaveTextContent(
      'Stopped. Beekeeper asks which app you mean when you say those words, and does not suggest that app for them again.',
    );
    kept.stop();
    cleanup();

    const suggested = await mount(holding([appPref('suggested')]));
    const box = await screen.findByRole('combobox', {
      name: 'The app to open for \u201Ccode\u201D',
    });
    await user.selectOptions(box, 'shortcut:code blocks');
    expect(
      screen.getByRole('button', { name: 'Use Code Blocks for \u201Ccode\u201D' }),
    ).toBeEnabled();
    await user.click(
      screen.getByRole('button', { name: 'Not Visual Studio Code for \u201Ccode\u201D' }),
    );
    await waitFor(() =>
      expect(suggested.inputsOf('learned:prefer')).toEqual([
        { op: 'decline', subject: 'code', key: 'visual studio code', kind: 'shortcut' },
      ]),
    );
    expect(await screen.findByText(/You said no to/)).toHaveTextContent(
      'You said no to Visual Studio Code for \u201Ccode\u201D.',
    );
    expect(screen.getByRole('status', { name: 'What was done' })).toHaveTextContent(
      'Noted. It is not suggested again.',
    );
    suggested.stop();
  });

  it('stops using what was kept, and forgets what was decided, by the words that it was decided for', async () => {
    const user = userEvent.setup();
    const h = await mount(holding([appPref('on')]));
    await user.click(
      await screen.findByRole('button', {
        name: 'Stop using Visual Studio Code for \u201Ccode\u201D',
      }),
    );
    await waitFor(() => expect(h.inputsOf('learned:prefer')).toHaveLength(1));
    expect(h.inputsOf('learned:prefer')[0]).toMatchObject({ op: 'decline', subject: 'code' });
    await user.click(
      await screen.findByRole('button', { name: 'Forget what you decided for \u201Ccode\u201D' }),
    );
    await waitFor(() =>
      expect(h.inputsOf('learned:prefer')[1]).toEqual({ op: 'forget', id: 'app:code' }),
    );
    expect(await screen.findByText(/Nothing has been noticed yet/)).toBeInTheDocument();
    h.stop();
  });

  it('says that what was kept is not used while learning is off, and does not offer an app that has no other to change to', async () => {
    const user = userEvent.setup();
    const alone = appPref('on', { candidates: [{ ...CODE, picked: 4 }] });
    const h = await mount(holding([alone]), { learning: false });
    await user.click(screen.getByRole('button', { name: 'Show what was learned' }));
    expect(await screen.findByText(/It is not used while learning is off\./)).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    h.stop();
  });

  it('shows a kept preference whose evidence is gone with none, and a name as text of its own and never as markup', async () => {
    const hostile = '<img src=x onerror=alert(1)> **bold** \u202Eevil';
    const pref = appPref('on', {
      evidence: null,
      app: { ...CODE, name: hostile },
      candidates: [{ ...CODE, name: hostile, picked: 0 }],
    });
    const h = await mount(holding([pref]));
    const row = within(await list()).getByRole('listitem');
    expect(row).toHaveTextContent(
      `When you say \u201Ccode\u201D, Beekeeper opens ${hostile} without asking.`,
    );
    expect(within(row).getByText(hostile).tagName).toBe('BDI');
    expect(row.querySelector('img, a, strong, b, script')).toBeNull();
    h.stop();
  });

  it('suggests the browser, and remembers it only when the user presses the button, as the memory remembers what they say', async () => {
    const user = userEvent.setup();
    const h = await mount(holding([browserPref('suggested')]));
    const row = within(await list()).getByRole('listitem');
    expect(row).toHaveTextContent(
      'The browser that you open most seems to be Edge (9 of the 10 times that you opened a browser), and Beekeeper does not know which browser is yours.',
    );
    expect(h.inputsOf('learned:prefer')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Remember Edge as my browser' }));
    await waitFor(() =>
      expect(h.inputsOf('learned:prefer')).toEqual([{ op: 'rememberBrowser', value: 'Edge' }]),
    );
    expect(await screen.findByRole('status', { name: 'What was done' })).toHaveTextContent(
      'Remembered as your browser. It is in the list of memories above.',
    );
    expect(await screen.findByText(/Nothing has been noticed yet/)).toBeInTheDocument();
    h.stop();
  });

  it('says no to a browser, and forgets that again', async () => {
    const user = userEvent.setup();
    const h = await mount(holding([browserPref('suggested')]));
    await user.click(await screen.findByRole('button', { name: 'Not Edge as my browser' }));
    await waitFor(() =>
      expect(h.inputsOf('learned:prefer')).toEqual([{ op: 'declineBrowser', value: 'Edge' }]),
    );
    expect(await screen.findByText(/You said no to/)).toHaveTextContent(
      'You said no to Edge as your browser.',
    );
    await user.click(
      screen.getByRole('button', { name: 'Forget that you said no to Edge as your browser' }),
    );
    await waitFor(() =>
      expect(h.inputsOf('learned:prefer')[1]).toEqual({ op: 'forget', id: 'browser' }),
    );
    h.stop();
  });

  it('says what remembering a browser does before the button is pressed: it adds a memory like any other', async () => {
    const h = await mount(holding([browserPref('suggested')]));
    const words = await screen.findByText(/Remembering it adds a memory like any other/);
    expect(words).toHaveTextContent(
      'Remembering it adds a memory like any other: the assistant may use it, and you can forget it in the list of memories above.',
    );
    h.stop();
  });

  it('cannot remember a browser while the memory is off, and says where to turn it on', async () => {
    const h = await mount(holding([browserPref('suggested')]), { memory: false });
    expect(
      await screen.findByText(/Turn on the memory above to remember it\./),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remember Edge as my browser' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Not Edge as my browser' })).toBeEnabled();
    h.stop();
  });

  it.each([
    ['full', 'Beekeeper keeps no more of your decisions. Forget one first.'],
    [
      'memory-off',
      'The memory is off, so it cannot be remembered. Turn the memory on above first.',
    ],
    ['read-only', 'Read-only mode is on in Settings > Guardian, so nothing is changed now.'],
    [
      'memory-refused',
      'The memory did not keep it: it may be full, or it may hold a browser already. Look at the list of memories above.',
    ],
    ['not-found', 'That is not there any more.'],
    ['private', 'A private session is on, so nothing is kept now. End the private session first.'],
    [
      'stale',
      'Something changed while Beekeeper was getting to it, so nothing was kept. Try again.',
    ],
  ] as const)(
    'says what was refused (%s) in words that repeat nothing that was kept',
    async (reason, words) => {
      const user = userEvent.setup();
      const held = holding([browserPref('suggested')]);
      held.main.answer = { ok: false, reason };
      const h = await mount(held);
      await user.click(await screen.findByRole('button', { name: 'Remember Edge as my browser' }));
      expect(await screen.findByRole('status', { name: 'What was done' })).toHaveTextContent(words);
      // And in the line of the browser, where the user acted.
      const row = within(await list()).getAllByRole('listitem')[0] as HTMLElement;
      expect(within(row).getByText(words)).toBeInTheDocument();
      h.stop();
    },
  );

  it('says that it could not ask, and changes nothing, when the request fails', async () => {
    const user = userEvent.setup();
    const held = holding([appPref('suggested')]);
    const handlers: Handlers = {
      ...held.handlers,
      'learned:prefer': () => {
        throw new Error('no answer');
      },
    };
    const h = await mount({ ...held, handlers });
    await user.click(
      await screen.findByRole('button', { name: 'Use Visual Studio Code for \u201Ccode\u201D' }),
    );
    expect(await screen.findByRole('status', { name: 'What was done' })).toHaveTextContent(
      'Beekeeper could not ask for that just now. Nothing was changed.',
    );
    expect(
      screen.getByRole('button', { name: 'Use Visual Studio Code for \u201Ccode\u201D' }),
    ).toBeEnabled();
    h.stop();
  });

  it('forgets all that was decided, and only that, when the user confirms', async () => {
    const user = userEvent.setup();
    const held = holding([appPref('on'), browserPref('suggested')]);
    const h = await mount(held);
    await screen.findByRole('list', { name: 'What Beekeeper noticed' });
    await user.click(screen.getByRole('button', { name: 'Forget what I decided' }));
    expect(
      screen.getByText('Forget what you decided of these suggestions? This cannot be undone.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Forget' }));
    await waitFor(() =>
      expect(h.inputsOf('learned:forget')).toEqual([{ what: 'prefs', confirm: true }]),
    );
    h.stop();
  });

  it('changes nothing while a private session is on, and again when it ends', async () => {
    const h = await mount(
      holding([appPref('suggested'), browserPref('suggested')], { private: true }),
    );
    await list();
    expect(
      screen.getByRole('button', { name: 'Use Visual Studio Code for \u201Ccode\u201D' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Not Edge as my browser' })).toBeDisabled();
    act(() => h.emit('guardian:state', { privateSession: false }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Use Visual Studio Code for \u201Ccode\u201D' }),
      ).toBeEnabled(),
    );
    h.stop();
  });
});

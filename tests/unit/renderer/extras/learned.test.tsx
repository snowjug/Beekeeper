import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  emptyLearned,
  learnedViewOf,
  type LearnedFile,
  type LearnedResult,
  type LearnedView,
  type Outcome,
} from '@shared/hive/extras/learned';
import {
  folderIdOf,
  type AppUse,
  type Choice,
  type FolderUse,
  type UsageParts,
} from '@shared/hive/extras/usage';
import { LearnedSection } from '@renderer/extras/learned/LearnedSection';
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

type Shown = Pick<LearnedView, 'state' | 'enabled' | 'private'> &
  Pick<Partial<LearnedView>, 'problem'>;

function app(key: string, count: number, changes: Partial<AppUse> = {}): AppUse {
  return {
    key,
    name: key,
    kind: 'shortcut',
    count,
    first: ago(48 * HOUR),
    last: ago(2 * HOUR),
    ...changes,
  };
}

function pick(query: string, key: string, count: number): Choice {
  return { query, key, kind: 'shortcut', count, last: ago(HOUR) };
}

function folder(parts: string[], count: number, changes: Partial<FolderUse> = {}): FolderUse {
  return { root: 'documents', parts, count, last: ago(3 * HOUR), ...changes };
}

function viewOf(
  outcomes: readonly Outcome[],
  changes: Partial<Shown> = {},
  usage: Partial<UsageParts> = {},
): LearnedView {
  const file: LearnedFile = { ...emptyLearned(), outcomes: [...outcomes], ...usage };
  return learnedViewOf({ state: 'ready', enabled: true, private: false, ...changes }, file);
}

const SWITCH = 'Learn from how I use Beekeeper';

/** A main process that holds what was learned and forgets on request, so that the page and the main process agree as they do for real. */
function holding(
  outcomes: Outcome[],
  changes: Partial<Shown> = {},
  usage: Partial<UsageParts> = {},
) {
  const main = {
    view: viewOf(outcomes, changes, usage),
    forgot: 0,
    answer: { ok: true } as LearnedResult,
  };
  const handlers: Handlers = {
    'learned:view': () => main.view,
    'learned:forget': (input) => {
      main.forgot += 1;
      if (!main.answer.ok) return main.answer;
      const emptied = viewOf([], { enabled: main.view.enabled });
      main.view = {
        ...main.view,
        outcomes: input.what === 'usage' ? main.view.outcomes : emptied.outcomes,
        usage: input.what === 'outcomes' ? main.view.usage : emptied.usage,
      };
      return main.answer;
    },
    'learned:forgetItem': (input) => {
      if (!main.answer.ok) return main.answer;
      const { apps, folders } = main.view.usage;
      const left = {
        apps: apps.filter(
          (one) => !(input.part === 'app' && one.key === input.key && one.kind === input.kind),
        ),
        folders: folders.filter(
          (one) => !(input.part === 'folder' && folderIdOf(one) === folderIdOf(input)),
        ),
      };
      const choices = main.view.usage.choices.filter((one) =>
        left.apps.some((app) => app.key === one.key && app.kind === one.kind),
      );
      main.view = {
        ...main.view,
        usage: { ...left, choices, appTotal: left.apps.length, folderTotal: left.folders.length },
      };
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
  it('says in the words of the switch, before it is turned on, that what was learned is tidied once a day and that what was done is listed', async () => {
    await mount({ on: false });
    expect(
      screen.getByText(
        /Once a day it folds the records of old tasks into totals for their month and forgets the counts of apps and folders that you used more than 90 days before the latest thing that it counted, and it lists what it did\./,
      ),
    ).toBeInTheDocument();
  });

  it('is off by default, does not read what was kept, and sends one minimal patch when it is turned on', async () => {
    const user = userEvent.setup();
    const held = holding([outcome(1)]);
    const h = await mount({ on: false, handlers: held.handlers });
    expect(switchNamed()).toHaveAttribute('aria-checked', 'false');
    expect(
      screen.getByText('Learning is off, and this page does not read what was kept.'),
    ).toBeInTheDocument();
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
    expect(screen.getByRole('status', { name: 'What was done' })).toHaveTextContent('Forgotten.');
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
    ['unknown-outcome', 'It is not known whether that was done. Look at the list again.'],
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

  it('asks again when the main process says that something changed, and shows what it is told then', async () => {
    const held = holding([]);
    const h = await mount({ handlers: held.handlers });
    await screen.findByText('No task has ended since Beekeeper began to learn.');
    held.main.view = viewOf([outcome(1)]);
    h.emit('learned:changed', null);
    expect(await screen.findByText(/1 task: 1 worked/)).toBeInTheDocument();
    expect(h.inputsOf('learned:view')).toHaveLength(2);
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
      expect(await screen.findByRole('status', { name: 'What was done' })).toHaveTextContent(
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

  it('shows what it was told after the news, and not an older answer to a question that was asked before it and came after', async () => {
    const late = gate();
    let asked = 0;
    const handlers: Handlers = {
      'learned:view': async () => {
        asked += 1;
        if (asked > 1) return viewOf([outcome(1), outcome(2)]);
        await late.promise;
        return viewOf([outcome(1)]);
      },
    };
    const h = await mount({ handlers });
    await waitFor(() => expect(h.inputsOf('learned:view')).toHaveLength(1));
    // The main process says that something changed while the answer is still on its way: the page asks again, and the answer to that is the newer.
    h.emit('learned:changed', null);
    expect(await screen.findByText(/2 tasks: 2 worked/)).toBeInTheDocument();

    late.open();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByText(/2 tasks: 2 worked/)).toBeInTheDocument();
    expect(screen.queryByText(/1 task: 1 worked/)).not.toBeInTheDocument();
    h.stop();
  });

  it('shows the answer to the latest question when two were asked and the first one comes last', async () => {
    const user = userEvent.setup();
    const slow = gate();
    let asked = 0;
    const handlers: Handlers = {
      'learned:view': async () => {
        asked += 1;
        // The page opens when the file cannot be opened just now, and the user presses Try again twice.
        if (asked === 1) return viewOf([], { state: 'unavailable' });
        if (asked === 2) {
          await slow.promise;
          return viewOf([outcome(1)]);
        }
        return viewOf([outcome(1), outcome(2), outcome(3)]);
      },
    };
    const h = await mount({ handlers });
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/3 tasks: 3 worked/)).toBeInTheDocument();

    slow.open();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(asked).toBe(3);
    expect(screen.getByText(/3 tasks: 3 worked/)).toBeInTheDocument();
    expect(screen.queryByText(/1 task: 1 worked/)).not.toBeInTheDocument();
    h.stop();
  });

  it.each([
    ['write-failed', /Beekeeper could not save what it learned just now\./],
    [
      'unknown-outcome',
      /It is not known whether the last change of what Beekeeper learned was saved\./,
    ],
  ] as const)(
    'says that the last change could not be kept (%s), in words that say nothing of it, and not when it could (c-wire F2)',
    async (problem, words) => {
      const held = holding([outcome(1)], { problem });
      const h = await mount({ handlers: held.handlers });
      const notice = await screen.findByText(words);
      expect(notice).toBeInTheDocument();
      expect(screen.getByText(/1 task: 1 worked/)).toBeInTheDocument();
      // A view that comes after says that it is well again.
      held.main.view = viewOf([outcome(1)]);
      h.emit('learned:changed', null);
      await waitFor(() => expect(screen.queryByText(words)).not.toBeInTheDocument());
      h.stop();
    },
  );

  it('says nothing of a problem when there is none', async () => {
    const h = await mount({ handlers: holding([outcome(1)]).handlers });
    await screen.findByText(/1 task: 1 worked/);
    expect(screen.queryByText(/could not save what it learned/)).not.toBeInTheDocument();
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

const FORGET_ALL_USAGE = 'Forget what Beekeeper counted';

describe('Settings > Memory: what Beekeeper counts of the apps and the folders', () => {
  it('lists the apps that are opened and the folders that are used, the most used first, in words and with no path of the PC', async () => {
    const h = await mount({
      handlers: holding(
        [],
        {},
        {
          apps: [app('notes', 1), app('visual studio code', 14, { name: 'Visual Studio Code' })],
          folders: [folder(['Clients'], 1), folder(['Clients', 'Acme'], 2)],
        },
      ).handlers,
    });
    const apps = within(
      await screen.findByRole('list', { name: 'Apps that you open' }),
    ).getAllByRole('listitem');
    expect(apps).toHaveLength(2);
    expect(apps[0]).toHaveTextContent(/^Visual Studio Code: 14 times, last 2 hours ago\./);
    expect(apps[1]).toHaveTextContent(/^notes: once, last 2 hours ago\./);
    expect(apps[0]).not.toHaveTextContent('Picked when');
    expect(apps[1]).not.toHaveTextContent('Picked when');
    const folders = within(screen.getByRole('list', { name: 'Folders that you use' })).getAllByRole(
      'listitem',
    );
    expect(folders[0]).toHaveTextContent(
      /^Documents \u203A Clients \u203A Acme: 2 times, last 3 hours ago\./,
    );
    expect(folders[1]).toHaveTextContent(/^Documents \u203A Clients: once, last 3 hours ago\./);
    expect(document.body.textContent).not.toMatch(/[A-Za-z]:\\|\/Users\//);
    h.stop();
  });

  it('says, with the app, the words that it was picked for when Beekeeper asked which one was meant, as text and in the order of how often', async () => {
    const h = await mount({
      handlers: holding(
        [],
        {},
        {
          apps: [app('visual studio code', 5, { name: 'Visual Studio Code' }), app('notes', 2)],
          choices: [
            pick('vs', 'visual studio code', 1),
            pick('code', 'visual studio code', 3),
            pick('<b>x</b>', 'notes', 2),
          ],
        },
      ).handlers,
    });
    const apps = within(
      await screen.findByRole('list', { name: 'Apps that you open' }),
    ).getAllByRole('listitem');
    expect(apps[0]).toHaveTextContent(
      /^Visual Studio Code: 5 times, last 2 hours ago\.Picked when you said \u201Ccode\u201D: 3 times; \u201Cvs\u201D: once\./,
    );
    expect(apps[1]).toHaveTextContent(/Picked when you said \u201C<b>x<\/b>\u201D: 2 times\./);
    expect(apps[1]?.querySelector('b')).toBeNull();
    h.stop();
  });

  it('says what is not counted yet, and does not offer to forget nothing', async () => {
    const h = await mount();
    expect(
      await screen.findByText(/No app has been counted yet\. Apps that you ask Beekeeper to open/),
    ).toBeInTheDocument();
    expect(screen.getByText('No folder has been counted yet.')).toBeInTheDocument();
    expect(
      screen.getByText(/Folders of your documents, desktop, downloads and pictures are counted/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Apps that you open' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: FORGET_ALL_USAGE })).toBeDisabled();
    h.stop();
  });

  it('says how many it shows of how many are counted, when there are more than it shows', async () => {
    const many = Array.from({ length: 40 }, (_, n) =>
      app(`app ${String(n).padStart(2, '0')}`, 40 - n),
    );
    const places = Array.from({ length: 35 }, (_, n) => folder([`Project ${n}`], 35 - n));
    const h = await mount({
      handlers: holding([], {}, { apps: many, folders: places }).handlers,
    });
    const list = await screen.findByRole('list', { name: 'Apps that you open' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(30);
    expect(screen.getByText('The 30 that you open most, of 40.')).toBeInTheDocument();
    const folders = screen.getByRole('list', { name: 'Folders that you use' });
    expect(within(folders).getAllByRole('listitem')).toHaveLength(30);
    expect(screen.getByText('The 30 that you use most, of 35.')).toBeInTheDocument();
    h.stop();
  });

  it('shows all that is counted when the user asks, so that the least used can be forgotten one by one (c-wire F3)', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 40 }, (_, n) =>
      app(`app ${String(n).padStart(2, '0')}`, 40 - n),
    );
    const places = Array.from({ length: 35 }, (_, n) => folder([`Project ${n}`], 35 - n));
    const held = holding([], {}, { apps: many, folders: places });
    const h = await mount({ handlers: held.handlers });
    const apps = await screen.findByRole('list', { name: 'Apps that you open' });
    expect(within(apps).getAllByRole('listitem')).toHaveLength(30);
    expect(
      screen.queryByRole('button', { name: 'Forget the count of app 39' }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show all 40 apps' }));
    expect(within(apps).getAllByRole('listitem')).toHaveLength(40);
    expect(screen.getByText('All 40 that are counted.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Forget the count of app 39' }));
    await waitFor(() =>
      expect(h.inputsOf('learned:forgetItem')).toEqual([
        { part: 'app', key: 'app 39', kind: 'shortcut' },
      ]),
    );
    await waitFor(() => expect(within(apps).getAllByRole('listitem')).toHaveLength(39));
    // The others are all there.
    expect(screen.getByRole('button', { name: 'Forget the count of app 38' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show fewer apps' }));
    expect(within(apps).getAllByRole('listitem')).toHaveLength(30);

    const folders = screen.getByRole('list', { name: 'Folders that you use' });
    expect(within(folders).getAllByRole('listitem')).toHaveLength(30);
    await user.click(screen.getByRole('button', { name: 'Show all 35 folders' }));
    expect(within(folders).getAllByRole('listitem')).toHaveLength(35);
    h.stop();
  });

  it('shows two folders that differ by their spaces as two, with their spaces, and forgets one of them by its own name (c-win F2)', async () => {
    const user = userEvent.setup();
    const held = holding([], {}, { folders: [folder(['Acme  Ltd'], 3), folder(['Acme Ltd'], 2)] });
    const h = await mount({ handlers: held.handlers });
    const rows = within(
      await screen.findByRole('list', { name: 'Folders that you use' }),
    ).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.querySelector('bdi')?.textContent).toBe('Documents \u203A Acme  Ltd');
    expect(rows[0]?.querySelector('bdi')).toHaveClass('whitespace-pre-wrap');
    expect(rows[1]?.querySelector('bdi')?.textContent).toBe('Documents \u203A Acme Ltd');
    await user.click(
      within(rows[0] as HTMLElement).getByRole('button', { name: /^Forget the count of/ }),
    );
    await waitFor(() =>
      expect(h.inputsOf('learned:forgetItem')).toEqual([
        { part: 'folder', root: 'documents', parts: ['Acme  Ltd'] },
      ]),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Folders that you use' })).getAllByRole('listitem'),
      ).toHaveLength(1),
    );
    h.stop();
  });

  it('puts the focus on a row that is left, and in view, when a count is forgotten: the next one, or the one before it when it was the last, and never the heading of a list that is far away (c-ui 235558 F2)', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 40 }, (_, n) =>
      app(`app ${String(n).padStart(2, '0')}`, 40 - n),
    );
    const held = holding([], {}, { apps: many });
    const h = await mount({ handlers: held.handlers });
    const apps = await screen.findByRole('list', { name: 'Apps that you open' });
    await user.click(screen.getByRole('button', { name: 'Show all 40 apps' }));
    const rowOf = (name: string): HTMLElement =>
      within(apps)
        .getByRole('button', { name: `Forget the count of ${name}` })
        .closest('li') as HTMLElement;
    const scroll = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      value: scroll,
      configurable: true,
      writable: true,
    });
    try {
      // One in the middle: the one that comes after it.
      await user.click(screen.getByRole('button', { name: 'Forget the count of app 10' }));
      await waitFor(() => expect(rowOf('app 11')).toHaveFocus());
      expect(screen.getByRole('heading', { name: 'Apps that you open' })).not.toHaveFocus();
      // It is brought into view when it is not (`nearest` moves the page by no more than that, and not at all when it is there).
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });

      // The last of the list: the one before it.
      await user.click(screen.getByRole('button', { name: 'Forget the count of app 39' }));
      await waitFor(() => expect(rowOf('app 38')).toHaveFocus());
      expect(screen.getByRole('heading', { name: 'Apps that you open' })).not.toHaveFocus();
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
    h.stop();
  });

  it('puts the focus on a row of the folders that is left when the count of a folder is forgotten: the next one, or the one before it when it was the last, and not the apps (c-ui 235558 F2)', async () => {
    const user = userEvent.setup();
    const held = holding(
      [],
      {},
      {
        apps: [app('notes', 5)],
        folders: [folder(['Alpha'], 3), folder(['Beta'], 2), folder(['Gamma'], 1)],
      },
    );
    const h = await mount({ handlers: held.handlers });
    const places = await screen.findByRole('list', { name: 'Folders that you use' });
    const rowOf = (name: string): HTMLElement =>
      within(places)
        .getByRole('button', { name: `Forget the count of Documents \u203A ${name}` })
        .closest('li') as HTMLElement;
    await user.click(
      within(places).getByRole('button', { name: 'Forget the count of Documents \u203A Beta' }),
    );
    await waitFor(() => expect(rowOf('Gamma')).toHaveFocus());
    expect(
      screen.getByRole('heading', { name: 'Folders that hold the files that you open' }),
    ).not.toHaveFocus();

    await user.click(
      within(places).getByRole('button', { name: 'Forget the count of Documents \u203A Gamma' }),
    );
    await waitFor(() => expect(rowOf('Alpha')).toHaveFocus());
    h.stop();
  });

  it('puts the focus on the heading of the list when the last count of it is forgotten: there is no row left (c-ui 235558 F2)', async () => {
    const user = userEvent.setup();
    const held = holding([], {}, { apps: [app('notes', 3)] });
    const h = await mount({ handlers: held.handlers });
    await user.click(await screen.findByRole('button', { name: 'Forget the count of notes' }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Apps that you open' })).toHaveFocus(),
    );
    h.stop();
  });

  it('forgets one app when the user asks, by the key and the kind that the list holds, and shows the list without it', async () => {
    const user = userEvent.setup();
    const held = holding(
      [],
      {},
      { apps: [app('notes', 3), app('edge', 2, { name: 'Edge', kind: 'uwp' })] },
    );
    const h = await mount({ handlers: held.handlers });
    await user.click(await screen.findByRole('button', { name: 'Forget the count of Edge' }));

    await waitFor(() =>
      expect(h.inputsOf('learned:forgetItem')).toEqual([{ part: 'app', key: 'edge', kind: 'uwp' }]),
    );
    expect(await screen.findByRole('status', { name: 'What was done' })).toHaveTextContent(
      'Forgotten.',
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Forget the count of Edge' }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Forget the count of notes' })).toBeInTheDocument();
    h.stop();
  });

  it('forgets one folder when the user asks, by its place and the names below it, and never by a path', async () => {
    const user = userEvent.setup();
    const held = holding(
      [],
      {},
      { folders: [folder(['Clients', 'Acme'], 2, { root: 'downloads' })] },
    );
    const h = await mount({ handlers: held.handlers });
    await user.click(
      await screen.findByRole('button', {
        name: 'Forget the count of Downloads \u203A Clients \u203A Acme',
      }),
    );

    await waitFor(() =>
      expect(h.inputsOf('learned:forgetItem')).toEqual([
        { part: 'folder', root: 'downloads', parts: ['Clients', 'Acme'] },
      ]),
    );
    expect(await screen.findByText(/No folder has been counted yet/)).toBeInTheDocument();
    h.stop();
  });

  it('forgets all that was counted, and only that, when the user confirms; the question comes first with the focus on the answer that does nothing', async () => {
    const user = userEvent.setup();
    const held = holding(
      [outcome(1)],
      {},
      { apps: [app('notes', 3)], folders: [folder(['Home'], 1)] },
    );
    const h = await mount({ handlers: held.handlers });
    await screen.findByRole('list', { name: 'Apps that you open' });

    await user.click(screen.getByRole('button', { name: FORGET_ALL_USAGE }));
    expect(
      screen.getByText('Forget the counts of your apps and folders? This cannot be undone.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(held.main.forgot).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Forget' }));

    await waitFor(() =>
      expect(h.inputsOf('learned:forget')).toEqual([{ what: 'usage', confirm: true }]),
    );
    expect(await screen.findByText(/No app has been counted yet/)).toBeInTheDocument();
    expect(screen.getByText(/No folder has been counted yet/)).toBeInTheDocument();
    expect(screen.getByText(/1 task: 1 worked/)).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'What was done' })).toHaveTextContent('Forgotten.');
    h.stop();
  });

  it('forgets how the tasks ended without forgetting what was counted', async () => {
    const user = userEvent.setup();
    const held = holding([outcome(1)], {}, { apps: [app('notes', 3)] });
    const h = await mount({ handlers: held.handlers });
    await screen.findByText(/1 task: 1 worked/);
    await user.click(screen.getByRole('button', { name: 'Forget how my tasks ended' }));
    await user.click(screen.getByRole('button', { name: 'Forget' }));
    await waitFor(() =>
      expect(h.inputsOf('learned:forget')).toEqual([{ what: 'outcomes', confirm: true }]),
    );
    expect(
      await screen.findByText('No task has ended since Beekeeper began to learn.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Forget the count of notes' })).toBeInTheDocument();
    h.stop();
  });

  it('shows a name that a program chose as text of its own, never as markup, as a link or in the direction that the name asks for', async () => {
    const hostile = '<img src=x onerror=alert(1)> **bold** [here](javascript:alert(1)) \u202Eevil';
    const h = await mount({
      handlers: holding([], {}, { apps: [app('x', 2, { name: hostile })] }).handlers,
    });
    const list = await screen.findByRole('list', { name: 'Apps that you open' });
    expect(within(list).getByText(hostile).tagName).toBe('BDI');
    expect(list.querySelector('img, a, strong, b, script')).toBeNull();
    h.stop();
  });

  it('says that nothing can be forgotten while a private session is on, and again when it ends', async () => {
    const h = await mount({
      handlers: holding(
        [],
        { private: true },
        { apps: [app('notes', 3)], folders: [folder(['Home'], 1)] },
      ).handlers,
    });
    await screen.findByRole('list', { name: 'Apps that you open' });
    expect(screen.getByRole('button', { name: 'Forget the count of notes' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Forget the count of Documents/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: FORGET_ALL_USAGE })).toBeDisabled();
    h.emit('guardian:state', { privateSession: false });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Forget the count of notes' })).toBeEnabled(),
    );
    expect(screen.getByRole('button', { name: FORGET_ALL_USAGE })).toBeEnabled();
    h.stop();
  });

  it('says that what is to be forgotten is not counted any more, when the main process says so, and shows the list again', async () => {
    const user = userEvent.setup();
    const held = holding([], {}, { apps: [app('notes', 3)] });
    held.main.answer = { ok: false, reason: 'not-found' };
    const h = await mount({ handlers: held.handlers });
    await user.click(await screen.findByRole('button', { name: 'Forget the count of notes' }));
    expect(await screen.findByRole('status', { name: 'What was done' })).toHaveTextContent(
      'That is not there any more.',
    );
    // It is said under the heading of the list that the user acted in, where the focus is put, and not only at the end of the page (c-ui F2).
    const apps = screen.getByRole('heading', { name: 'Apps that you open' });
    expect(apps.nextElementSibling).toHaveTextContent('That is not there any more.');
    await waitFor(() => expect(apps).toHaveFocus());
    expect(screen.getByRole('heading', { name: 'What Beekeeper learned' })).not.toHaveFocus();
    expect(h.inputsOf('learned:view').length).toBeGreaterThanOrEqual(2);
    h.stop();
  });

  it('says that it could not ask, and changes nothing, when the request to forget one fails', async () => {
    const user = userEvent.setup();
    const held = holding([], {}, { apps: [app('notes', 3)] });
    const handlers: Handlers = {
      ...held.handlers,
      'learned:forgetItem': () => {
        throw new Error('no answer');
      },
    };
    const h = await mount({ handlers });
    await user.click(await screen.findByRole('button', { name: 'Forget the count of notes' }));
    expect(await screen.findByRole('status', { name: 'What was done' })).toHaveTextContent(
      'Beekeeper could not ask for that just now. Nothing was changed.',
    );
    expect(screen.getByRole('button', { name: 'Forget the count of notes' })).toBeEnabled();
    h.stop();
  });
});

/**
 * The list of the saved requests in the bar as a timeline (ME-03, ME-09): the requests by day and, in a day, by conversation (a conversation is the requests with no more than half an hour between them, made
 * of the whole list before anything is searched for or filtered), found by words that are marked as text and never as markup, filtered by how they were said, and deleted one by one or a conversation at a time.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '@shared/cards';
import { ControllerContext } from '@renderer/assistant/context';
import { AssistantController } from '@renderer/assistant/controller';
import { HistoryPanel } from '@renderer/assistant/HistoryPanel';
import { useAssistantStore } from '@renderer/assistant/store';
import { useToastStore } from '@renderer/components/Toast';
import { clockOf, rangeOf } from '@renderer/assistant/history/words';
import { baseHandlers, createBridge, voice } from './support';

const NOW = new Date(2026, 11, 22, 12, 0).getTime();
const when = (day: number, hour: number, minute = 0): number =>
  new Date(2026, 11, day, hour, minute).getTime();
const row = (
  id: string,
  at: number,
  text: string,
  source: HistoryEntry['source'] = 'text',
  summary = '',
): HistoryEntry => ({ id, at, text, source, commandId: null, summary });

/** The newest first, as the history keeps them: three requests of one conversation today, one yesterday evening, one a week ago. */
const LIST: HistoryEntry[] = [
  row('e', when(22, 9, 40), 'open calculator', 'voice', 'Opened Calculator'),
  row('d', when(22, 9, 20), 'what time is it', 'text', 'It is 9:20'),
  row('c', when(22, 9, 0), 'open notepad', 'text', 'Opened Notepad'),
  row('b', when(21, 22, 0), 'turn on dark mode', 'circle'),
  row('a', when(15, 8, 0), 'weather in Paris', 'text'),
];

/** Two conversations today (three requests, and one alone earlier) and one of two requests yesterday: more than one conversation with a line of its own. */
const BUSY: HistoryEntry[] = [
  row('e', when(22, 9, 40), 'open calculator', 'voice'),
  row('d', when(22, 9, 20), 'what time is it', 'text'),
  row('c', when(22, 9, 0), 'open notepad', 'text'),
  row('x', when(22, 7, 0), 'good morning', 'text'),
  row('g', when(21, 22, 10), 'set a timer', 'voice'),
  row('f', when(21, 21, 55), 'weather in Paris', 'text'),
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  act(() => useAssistantStore.getState().reset());
  act(() => useToastStore.getState().clear());
});

afterEach(() => {
  vi.useRealTimers();
});

interface Options {
  list?: HistoryEntry[];
  saved?: boolean;
  deleteFails?: string;
  clearFails?: string;
  /** The failure comes AFTER the requests were taken out (a copy of the file that could not be taken away): they are gone, and the words say so. */
  failsAfter?: boolean;
  /** The history cannot be asked again after the page was opened. */
  historyGoesAway?: boolean;
  /** The next ask of the list after the page was opened is answered when this is released, with the list as it was when it was asked. */
  slowNextLoad?: Promise<void>;
  /** The first delete is made when it is asked, and said to be made when this is released (the file is being written). */
  slowDelete?: Promise<void>;
  /** What the bar asks for when it is shown (the tasks that are on) is answered when this is released. */
  slowTasks?: Promise<void>;
  /** The clear takes the requests out when it is asked (and then fails, when `clearFails` and `failsAfter` say so), and is answered when this is released. */
  slowClear?: Promise<void>;
}

/** What `start` of the controller gave back: the listeners of the page are let go after a test. */
const ending: Array<() => void> = [];

afterEach(() => {
  for (const off of ending.splice(0)) off();
});

/** The panel over a controller whose main process keeps the list as the history does, and takes requests out of it as it is asked to. */
async function open(options: Options = {}) {
  let entries = [...(options.list ?? LIST)];
  let asked = 0;
  let slow = options.slowNextLoad;
  let slowDelete = options.slowDelete;
  const fake = createBridge(
    baseHandlers({
      'assistant:history': () => {
        if (options.historyGoesAway === true && asked > 0) throw new Error('gone');
        asked += 1;
        const was = { entries: [...entries], total: entries.length };
        if (asked > 1 && slow !== undefined) {
          const waiting = slow;
          slow = undefined;
          return waiting.then(() => was);
        }
        return { entries, total: entries.length };
      },
      'assistant:deleteHistory': (input) => {
        if (options.deleteFails !== undefined && options.failsAfter !== true) {
          throw new Error(options.deleteFails);
        }
        const { ids } = input as { ids: string[] };
        const before = entries.length;
        entries = entries.filter((one) => !ids.includes(one.id));
        if (options.deleteFails !== undefined) throw new Error(options.deleteFails);
        const done = { removed: before - entries.length, saved: options.saved ?? true };
        if (slowDelete !== undefined) {
          const waiting = slowDelete;
          slowDelete = undefined;
          return waiting.then(() => done);
        }
        return done;
      },
      'assistant:hidden': () => undefined,
      'hive:tasks': () => (options.slowTasks === undefined ? [] : options.slowTasks.then(() => [])),
      'assistant:clearHistory': () => {
        if (options.clearFails !== undefined && options.failsAfter !== true) {
          throw new Error(options.clearFails);
        }
        const count = entries.length;
        entries = [];
        if (options.slowClear !== undefined) {
          return options.slowClear.then(() => {
            if (options.clearFails !== undefined) throw new Error(options.clearFails);
            return count;
          });
        }
        if (options.clearFails !== undefined) throw new Error(options.clearFails);
        return count;
      },
    }),
  );
  const controller = new AssistantController(fake.bridge, voice());
  ending.push(await controller.start());
  await controller.openHistory();
  /** A request is made while the page is open: the history holds it, and the page does not know of it until it asks again. */
  const add = (entry: HistoryEntry): void => {
    entries = [entry, ...entries];
  };
  /** The requests are cleared by another window (Settings): the history holds nothing, and the bar is told, or not, by the test. */
  const clearBehind = (): void => {
    entries = [];
  };
  /** Requests are deleted by another window: the history does not hold them, and the bar is told, or not, by the test. */
  const removeBehind = (...ids: string[]): void => {
    entries = entries.filter((one) => !ids.includes(one.id));
  };
  render(
    <MotionConfig reducedMotion="always">
      <ControllerContext.Provider value={controller}>
        <HistoryPanel />
      </ControllerContext.Provider>
    </MotionConfig>,
  );
  return { fake, controller, add, clearBehind, removeBehind, user: userEvent.setup() };
}

const requestList = () => screen.getByRole('group', { name: 'Saved requests' });
/** The names of the requests that are on the page, from the top. */
const shownIds = (): Array<string | null> =>
  [...requestList().querySelectorAll('[data-request]')].map((one) =>
    one.getAttribute('data-request'),
  );
const status = () => screen.getByRole('status');
const day = (name: string) => screen.getByRole('region', { name });
const dateOf = (days: number): string =>
  new Date(2026, 11, 22 - days).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

describe('the days and the conversations', () => {
  it('shows the requests by day, the newest day first, with Today and Yesterday in words and the date of the others', async () => {
    await open();
    const names = within(requestList())
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent);
    expect(names).toEqual(['Today', 'Yesterday', dateOf(7)]);
    expect(within(day('Today')).getByText('open calculator')).toBeInTheDocument();
    expect(within(day('Today')).queryByText('turn on dark mode')).toBeNull();
    expect(within(day('Yesterday')).getByText('turn on dark mode')).toBeInTheDocument();
    expect(within(day(dateOf(7))).getByText('weather in Paris')).toBeInTheDocument();
  });

  it('puts the requests that follow each other closely in one conversation, with a header that says how many; a request that is alone has none', async () => {
    await open();
    const today = day('Today');
    expect(within(today).getByText('3 requests')).toBeInTheDocument();
    expect(within(today).getAllByRole('button', { name: /^Delete these 3 requests/ })).toHaveLength(
      1,
    );
    expect(within(day('Yesterday')).queryByText(/request/i)).toBeNull();
    expect(within(day('Yesterday')).queryByRole('button', { name: /^Delete these/ })).toBeNull();
    // The header says when the conversation began and when it ended.
    expect(within(today).getByText(rangeOf(when(22, 9, 0), when(22, 9, 40)))).toBeInTheDocument();
  });

  it('says when each request was made, and how, for those who do not see the icon', async () => {
    await open();
    const rowOf = (id: string): HTMLElement => {
      const found = requestList().querySelector<HTMLElement>(`[data-request="${id}"]`);
      if (found === null) throw new Error(`no row for ${id}`);
      return found;
    };
    expect(rowOf('e').textContent).toContain(clockOf(when(22, 9, 40)));
    expect(within(rowOf('e')).getByText(/, voice$/)).toBeInTheDocument();
    expect(within(rowOf('d')).getByText(/, typed$/)).toBeInTheDocument();
    expect(within(rowOf('b')).getByText(/, circle$/)).toBeInTheDocument();
  });

  it('says in a line, that is a polite status, how many requests and conversations there are', async () => {
    await open();
    expect(status()).toHaveTextContent('5 requests in 3 conversations');
    expect(status()).toHaveAttribute('aria-live', 'polite');
  });

  it('counts the conversations and not the days, and gives a conversation of two requests its line', async () => {
    await open({ list: BUSY });
    // Two days, and three conversations in them: one of three requests and one alone today, one of two yesterday.
    expect(status()).toHaveTextContent('6 requests in 3 conversations.');
    expect(within(day('Today')).getByText('3 requests')).toBeInTheDocument();
    expect(within(day('Yesterday')).getByText('2 requests')).toBeInTheDocument();
    expect(within(day('Today')).getAllByRole('button', { name: /^Delete these/ })).toHaveLength(1);
    expect(
      within(day('Yesterday')).getByRole('button', { name: 'Delete these 2 requests' }),
    ).toBeInTheDocument();
  });

  it('says that nothing is there yet when the history is empty, and has no filter or status of a list', async () => {
    await open({ list: [] });
    expect(
      screen.getByText('Nothing here yet. Your requests will show up here.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Show' })).toBeNull();
    expect(status()).toHaveTextContent('No requests.');
  });

  it('asks for the whole history once, and never passes the words of a search on: the search is done on the page', async () => {
    const { fake, user } = await open();
    await user.type(screen.getByRole('textbox', { name: 'Search history' }), 'note');
    expect(fake.inputsOf('assistant:history')).toEqual([{ limit: 200 }]);
  });

  it('takes no more than 200 letters in the search box: what is pasted is not looked for letter by letter in every request', async () => {
    const { user } = await open();
    const field = screen.getByRole('textbox', { name: 'Search history' });
    expect(field).toHaveAttribute('maxlength', '200');
    await user.click(field);
    await user.paste('a'.repeat(300));
    expect((field as HTMLInputElement).value).toHaveLength(200);
  });
});

describe('the search', () => {
  it('finds the requests that have every word, in the text or in the summary, in any case', async () => {
    const { user } = await open();
    const field = screen.getByRole('textbox', { name: 'Search history' });
    await user.type(field, 'OPEN');
    expect(shownIds()).toEqual(['e', 'c']);
    await user.clear(field);
    // `calculator` is in the text of one request and `Opened` in its summary: every word has to be somewhere in the request.
    await user.type(field, 'calculator opened');
    expect(shownIds()).toEqual(['e']);
    await user.clear(field);
    await user.type(field, 'calculator notepad');
    expect(shownIds()).toEqual([]);
    await user.clear(field);
    expect(shownIds()).toEqual(['e', 'd', 'c', 'b', 'a']);
  });

  it('makes the conversations of the whole list, so that a search does not split one: the header says how many of its requests are shown', async () => {
    const { user } = await open();
    await user.type(screen.getByRole('textbox', { name: 'Search history' }), 'open');
    const today = day('Today');
    // 9:00 and 9:40 are forty minutes apart, and the request between them is what keeps them one conversation.
    expect(within(today).getByText('2 of 3 requests')).toBeInTheDocument();
    expect(status()).toHaveTextContent('2 requests in 1 conversation');
    expect(within(today).queryByText('what time is it')).toBeNull();
  });

  it('marks the words that matched as text, in the request and in the summary, and never turns the words of a request into markup', async () => {
    const list = [
      row(
        'x',
        when(22, 9, 0),
        'open <img src=x onerror=alert(1)> Notepad',
        'text',
        'Opened NOTEPAD',
      ),
    ];
    const { user } = await open({ list });
    await user.type(screen.getByRole('textbox', { name: 'Search history' }), 'notepad img');
    const marks = [...document.querySelectorAll('mark')].map((mark) => mark.textContent);
    expect(marks).toEqual(['img', 'Notepad', 'NOTEPAD']);
    expect(requestList().querySelector('img')).toBeNull();
    expect(requestList().textContent).toContain('open <img src=x onerror=alert(1)> Notepad');
  });

  it('marks nothing when there is nothing to find, and says that nothing matches when nothing does', async () => {
    const { user } = await open();
    expect(document.querySelectorAll('mark')).toHaveLength(0);
    await user.type(screen.getByRole('textbox', { name: 'Search history' }), 'zzz');
    expect(screen.getByText('Nothing matches your search.')).toBeInTheDocument();
    expect(status()).toHaveTextContent('No requests.');
  });

  it('keeps the search box that it is when the status changes: the box is not made again, and what was typed is in it', async () => {
    const { user } = await open();
    const field = screen.getByRole('textbox', { name: 'Search history' });
    await user.type(field, 'note');
    expect(screen.getByRole('textbox', { name: 'Search history' })).toBe(field);
    expect(field).toHaveFocus();
    expect(field).toHaveValue('note');
    expect(status()).toHaveTextContent('1 request');
  });
});

describe('the requests that started a task (UX-15)', () => {
  const task = (
    entry: HistoryEntry,
    state: NonNullable<HistoryEntry['task']>['state'],
    steps: number,
  ): HistoryEntry => ({ ...entry, task: { state, steps } });
  const TASKS: HistoryEntry[] = [
    task(row('t3', when(22, 9, 40), 'sort out my desk', 'text', 'Started a task'), 'done', 3),
    task(row('t2', when(22, 9, 20), 'tidy my downloads', 'text', 'Started a task'), 'failed', 1),
    row('t1', when(22, 9, 0), 'what time is it', 'text', 'It is 9:00'),
  ];

  it('say how their task went in place of the answer, and are found by those words', async () => {
    const { user } = await open({ list: TASKS });
    expect(shownIds()).toEqual(['t3', 't2', 't1']);
    expect(screen.getByText('Task done in 3 steps')).toBeInTheDocument();
    expect(screen.getByText('Task failed after 1 step')).toBeInTheDocument();
    expect(screen.queryByText('Started a task')).toBeNull();

    await user.type(screen.getByRole('textbox', { name: 'Search history' }), 'failed');
    expect(shownIds()).toEqual(['t2']);
  });

  it('can be shown on their own, when there are others besides', async () => {
    const { user } = await open({ list: TASKS });
    const filter = screen.getByRole('group', { name: 'Show' });
    expect(
      within(filter)
        .getAllByRole('button')
        .map((one) => one.textContent),
    ).toEqual(['All', 'Tasks']);
    await user.click(within(filter).getByRole('button', { name: 'Tasks' }));
    expect(shownIds()).toEqual(['t3', 't2']);
    expect(within(day('Today')).getByText('2 of 3 requests')).toBeInTheDocument();
  });

  it('are offered on their own only when there are others besides', async () => {
    await open({ list: TASKS.slice(0, 2) });
    expect(screen.queryByRole('group', { name: 'Show' })).toBeNull();
  });
});

describe('the filter by how a request was said', () => {
  it('shows only the requests that were said so, and the status and the headers say so', async () => {
    const { user } = await open();
    const filter = screen.getByRole('group', { name: 'Show' });
    expect(
      within(filter)
        .getAllByRole('button')
        .map((one) => [one.textContent, one.getAttribute('aria-pressed')]),
    ).toEqual([
      ['All', 'true'],
      ['Typed', 'false'],
      ['Voice', 'false'],
      ['Circle', 'false'],
    ]);

    await user.click(within(filter).getByRole('button', { name: 'Voice' }));

    expect(within(filter).getByRole('button', { name: 'Voice' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(filter).getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(within(day('Today')).getByText('open calculator')).toBeInTheDocument();
    expect(screen.queryByText('open notepad')).toBeNull();
    // The conversation is what it was: the filter does not make a conversation of a request that was in one.
    expect(within(day('Today')).getByText('1 of 3 requests')).toBeInTheDocument();
    expect(status()).toHaveTextContent('1 request');
    expect(screen.queryByRole('region', { name: 'Yesterday' })).toBeNull();

    await user.click(within(filter).getByRole('button', { name: 'All' }));
    expect(screen.getByText('open notepad')).toBeInTheDocument();
  });

  it('is not there when every request was said in one way: there is nothing to choose', async () => {
    await open({
      list: [row('p', when(22, 9, 0), 'one', 'text'), row('q', when(21, 9, 0), 'two', 'text')],
    });
    expect(screen.queryByRole('group', { name: 'Show' })).toBeNull();
  });

  it('shows only the ways that there are requests of', async () => {
    await open({
      list: [row('p', when(22, 9, 0), 'one', 'text'), row('q', when(21, 9, 0), 'two', 'voice')],
    });
    expect(
      within(screen.getByRole('group', { name: 'Show' }))
        .getAllByRole('button')
        .map((one) => one.textContent),
    ).toEqual(['All', 'Typed', 'Voice']);
  });

  it('goes back to all when the last request of the way that was chosen is deleted', async () => {
    const { user } = await open({
      list: [row('p', when(22, 9, 0), 'one', 'text'), row('q', when(21, 9, 0), 'two', 'voice')],
    });
    await user.click(screen.getByRole('button', { name: 'Voice' }));
    expect(screen.queryByText('one')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Delete "two"' }));
    await waitFor(() => expect(screen.queryByText('two')).toBeNull());
    expect(screen.getByText('one')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Show' })).toBeNull();
  });

  it('goes back to all when the last request of the way that was chosen is deleted and others ways are left, which still have a filter', async () => {
    const { user } = await open({
      list: [
        row('p', when(22, 9, 0), 'one', 'text'),
        row('q', when(21, 9, 0), 'two', 'voice'),
        row('r', when(20, 9, 0), 'three', 'circle'),
      ],
    });
    await user.click(screen.getByRole('button', { name: 'Circle' }));
    expect(shownIds()).toEqual(['r']);
    await user.click(screen.getByRole('button', { name: 'Delete "three"' }));
    await waitFor(() => expect(shownIds()).toEqual(['p', 'q']));
    const filter = screen.getByRole('group', { name: 'Show' });
    expect(within(filter).getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(filter).queryByRole('button', { name: 'Circle' })).toBeNull();
  });

  it('is a page of its own each time it is opened: what was searched for and the way that was chosen are not kept', async () => {
    const { controller, user } = await open();
    const field = screen.getByRole('textbox', { name: 'Search history' });
    await user.type(field, 'open');
    await user.click(screen.getByRole('button', { name: 'Voice' }));
    expect(shownIds()).toEqual(['e']);

    controller.closeHistory();
    await controller.openHistory();

    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Search history' })).toHaveValue(''),
    );
    expect(shownIds()).toEqual(['e', 'd', 'c', 'b', 'a']);
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('deleting one request', () => {
  it('deletes the one request of a conversation that is meant, and not the conversation', async () => {
    const { fake, user } = await open();
    await user.click(screen.getByRole('button', { name: 'Delete "what time is it"' }));
    await waitFor(() => expect(shownIds()).toEqual(['e', 'c', 'b', 'a']));
    expect(fake.inputsOf('assistant:deleteHistory')).toEqual([{ ids: ['d'] }]);
  });

  it('takes it out at once, by the name that the history gave it, says it in the status with the count of what is left, and puts the focus on the list and not on a button that would run a request', async () => {
    const { fake, user } = await open();

    await user.click(screen.getByRole('button', { name: 'Delete "turn on dark mode"' }));

    await waitFor(() => expect(screen.queryByText('turn on dark mode')).toBeNull());
    expect(fake.inputsOf('assistant:deleteHistory')).toEqual([{ ids: ['b'] }]);
    expect(status()).toHaveTextContent('Deleted 1 request. 4 requests in 2 conversations.');
    expect(requestList()).toHaveFocus();
    expect(screen.queryByRole('region', { name: 'Yesterday' })).toBeNull();
    // The list was asked for again, so that what is drawn is what the history holds.
    expect(fake.inputsOf('assistant:history')).toHaveLength(2);
  });

  it('reads out what was done until the search or the filter changes, and then only the count', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Delete "weather in Paris"' }));
    await waitFor(() => expect(status()).toHaveTextContent('Deleted 1 request.'));

    await user.type(screen.getByRole('textbox', { name: 'Search history' }), 'o');
    expect(status().textContent).not.toMatch(/Deleted/);

    await user.clear(screen.getByRole('textbox', { name: 'Search history' }));
    await user.click(screen.getByRole('button', { name: 'Delete "turn on dark mode"' }));
    await waitFor(() => expect(status()).toHaveTextContent('Deleted 1 request.'));
    await user.click(screen.getByRole('button', { name: 'Voice' }));
    expect(status().textContent).not.toMatch(/Deleted/);
  });

  it('does not draw again what was deleted when the history cannot be asked after it', async () => {
    const { user } = await open({ historyGoesAway: true });
    await user.click(screen.getByRole('button', { name: 'Delete "weather in Paris"' }));
    await waitFor(() => expect(status()).toHaveTextContent('Deleted 1 request.'));
    expect(shownIds()).toEqual(['e', 'd', 'c', 'b']);
    // And it is not said that it could not be done: it was.
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it('names the request in the button, in no more than a short line', async () => {
    const long = `${'very long request '.repeat(20)}end`;
    await open({ list: [row('l', when(22, 9, 0), long)] });
    const button = screen.getByRole('button', { name: /^Delete "very long request/ });
    expect((button.getAttribute('aria-label') ?? '').length).toBeLessThan(80);
    expect(button.getAttribute('aria-label')).toMatch(/…"$/);
  });

  it('does not say deleted when the file on this PC does not hold it yet', async () => {
    const { user } = await open({ saved: false });
    await user.click(screen.getByRole('button', { name: 'Delete "weather in Paris"' }));
    await waitFor(() =>
      expect(status()).toHaveTextContent(
        'Removed 1 request from the list, but the file on this PC has not been updated yet. Beekeeper tries again by itself.',
      ),
    );
    expect(status().textContent).not.toMatch(/Deleted/);
  });

  it('tells it when it could not delete, with the words that it was given, and shows the list as the history holds it', async () => {
    const { fake, user } = await open({
      deleteFails:
        'Beekeeper could not clear that: the file that holds it is in use by another program, so nothing was deleted. Try again in a moment.',
    });
    await user.click(screen.getByRole('button', { name: 'Delete "weather in Paris"' }));
    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      title: 'Could not finish deleting',
      tone: 'warning',
      message: expect.stringContaining('nothing was deleted') as string,
    });
    expect(status().textContent).not.toMatch(/Deleted|Removed/);
    expect(screen.getByText('weather in Paris')).toBeInTheDocument();
    expect(fake.inputsOf('assistant:history')).toHaveLength(2);
    // The list is not what is at hand now: the button that was pressed is still there.
    expect(requestList()).not.toHaveFocus();
  });

  it('puts the focus on the list when the delete says that a copy of the file is left, since the requests are gone and the button that was pressed with them', async () => {
    const { user } = await open({
      deleteFails:
        'The requests that you deleted are gone, but a copy of them that Beekeeper made when it last closed is still on your disk: history.json.exit.tmp is in use by another program.',
      failsAfter: true,
    });
    await user.click(screen.getByRole('button', { name: 'Delete "weather in Paris"' }));
    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      title: 'Could not finish deleting',
      message: expect.stringContaining('are gone') as string,
    });
    expect(screen.queryByText('weather in Paris')).toBeNull();
    expect(shownIds()).toEqual(['e', 'd', 'c', 'b']);
    expect(requestList()).toHaveFocus();
  });
});

describe('deleting a conversation', () => {
  it('asks about one conversation at a time: the question of one is not the question of the others', async () => {
    const { fake, user } = await open({ list: BUSY });
    await user.click(within(day('Today')).getByRole('button', { name: 'Delete these 3 requests' }));

    expect(screen.getAllByText(/^Delete the \d requests of this conversation\?/)).toHaveLength(1);
    expect(
      within(day('Today')).getByText('Delete the 3 requests of this conversation?'),
    ).toBeInTheDocument();
    expect(
      within(day('Yesterday')).getByRole('button', { name: 'Delete these 2 requests' }),
    ).toBeInTheDocument();
    expect(fake.inputsOf('assistant:deleteHistory')).toEqual([]);

    // Asking about the other closes the first: there is one question at a time.
    await user.click(
      within(day('Yesterday')).getByRole('button', { name: 'Delete these 2 requests' }),
    );
    expect(screen.getAllByText(/^Delete the \d requests of this conversation\?/)).toHaveLength(1);
    expect(
      within(day('Yesterday')).getByText('Delete the 2 requests of this conversation?'),
    ).toBeInTheDocument();
    expect(
      within(day('Today')).getByRole('button', { name: 'Delete these 3 requests' }),
    ).toBeInTheDocument();
  });

  it('puts the focus on the list when a request of a conversation whose question is open is deleted with its own button: the question closes, and the focus is not sent back to the button of the conversation, that is there still', async () => {
    const { user } = await open({
      list: [
        row('z', when(22, 9, 40), 'open calculator'),
        row('y', when(22, 9, 30), 'what time is it'),
        row('x', when(22, 9, 20), 'open notepad'),
      ],
    });
    await user.click(
      within(day('Today')).getByRole('button', { name: /^Delete these 3 requests/ }),
    );
    expect(within(day('Today')).getByRole('button', { name: 'Keep' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Delete "what time is it"' }));

    await waitFor(() => expect(shownIds()).toEqual(['z', 'x']));
    expect(within(day('Today')).queryByRole('button', { name: 'Keep' })).toBeNull();
    expect(
      within(day('Today')).getByRole('button', { name: 'Delete these 2 requests' }),
    ).toBeInTheDocument();
    expect(requestList()).toHaveFocus();
  });

  it('does not take an earlier answer into a later close: the question that was answered with Keep, opened again, and closed by the delete of one of its requests leaves the focus on the list', async () => {
    const { user } = await open({
      list: [
        row('z', when(22, 9, 40), 'open calculator'),
        row('y', when(22, 9, 30), 'what time is it'),
        row('x', when(22, 9, 20), 'open notepad'),
      ],
    });
    await user.click(
      within(day('Today')).getByRole('button', { name: /^Delete these 3 requests/ }),
    );
    await user.click(within(day('Today')).getByRole('button', { name: 'Keep' }));
    expect(
      within(day('Today')).getByRole('button', { name: /^Delete these 3 requests/ }),
    ).toHaveFocus();
    await user.click(
      within(day('Today')).getByRole('button', { name: /^Delete these 3 requests/ }),
    );

    await user.click(screen.getByRole('button', { name: 'Delete "what time is it"' }));

    await waitFor(() => expect(shownIds()).toEqual(['z', 'x']));
    expect(requestList()).toHaveFocus();
  });

  it('keeps the focus on the question that was opened last when another was open: the question of an older conversation, then of a newer one (c-cor 013234 F3)', async () => {
    const { user } = await open({ list: BUSY });
    await user.click(
      within(day('Yesterday')).getByRole('button', { name: 'Delete these 2 requests' }),
    );
    expect(within(day('Yesterday')).getByRole('button', { name: 'Keep' })).toHaveFocus();

    await user.click(within(day('Today')).getByRole('button', { name: 'Delete these 3 requests' }));

    expect(within(day('Today')).getByRole('button', { name: 'Keep' })).toHaveFocus();
    expect(
      within(day('Yesterday')).getByRole('button', { name: 'Delete these 2 requests' }),
    ).not.toHaveFocus();
  });

  it('does not bring back a question for a conversation that a search hid, and does not take the focus from the search box when the conversation comes back', async () => {
    const { user } = await open({ list: BUSY });
    await user.click(within(day('Today')).getByRole('button', { name: 'Delete these 3 requests' }));
    expect(
      within(day('Today')).getByText('Delete the 3 requests of this conversation?'),
    ).toBeInTheDocument();
    const field = screen.getByRole('textbox', { name: 'Search history' });
    await user.click(field);
    await user.type(field, 'timer');
    expect(screen.queryByRole('region', { name: 'Today' })).toBeNull();

    await user.clear(field);

    expect(day('Today')).toBeInTheDocument();
    expect(within(day('Today')).queryByText(/^Delete the 3 requests/)).toBeNull();
    expect(
      within(day('Today')).getByRole('button', { name: 'Delete these 3 requests' }),
    ).toBeInTheDocument();
    expect(field).toHaveFocus();
  });

  it('names the question for a screen reader: its buttons are in a group that has the question for a name, so that it is read when the focus is put on Keep', async () => {
    const { user } = await open();
    await user.click(
      within(day('Today')).getByRole('button', { name: /^Delete these 3 requests/ }),
    );
    const question = screen.getByRole('group', {
      name: 'Delete the 3 requests of this conversation?',
    });
    expect(
      within(question)
        .getAllByRole('button')
        .map((one) => one.textContent),
    ).toEqual(['Delete', 'Keep']);
    expect(within(question).getByRole('button', { name: 'Keep' })).toHaveFocus();
  });

  it('asks first, about all of its requests, and Keep leaves it as it was and the focus on the button that was pressed', async () => {
    const { fake, user } = await open();
    const today = day('Today');
    const button = within(today).getByRole('button', { name: /^Delete these 3 requests/ });

    await user.click(button);

    expect(
      within(today).getByText('Delete the 3 requests of this conversation?'),
    ).toBeInTheDocument();
    expect(within(today).getByRole('button', { name: 'Keep' })).toHaveFocus();
    expect(fake.inputsOf('assistant:deleteHistory')).toEqual([]);

    await user.click(within(today).getByRole('button', { name: 'Keep' }));

    expect(within(today).queryByText(/Delete the 3 requests/)).toBeNull();
    expect(within(today).getByRole('button', { name: /^Delete these 3 requests/ })).toHaveFocus();
    expect(fake.inputsOf('assistant:deleteHistory')).toEqual([]);
    expect(within(today).getByText('open notepad')).toBeInTheDocument();
  });

  it('sends the names of all of its requests, also the ones that a filter hides, and says so in the question', async () => {
    const { fake, user } = await open();
    await user.click(screen.getByRole('button', { name: 'Voice' }));
    const today = day('Today');

    await user.click(within(today).getByRole('button', { name: /^Delete these 3 requests/ }));

    expect(
      within(today).getByText(
        'Delete the 3 requests of this conversation? 2 are hidden by the search or the filter.',
      ),
    ).toBeInTheDocument();

    await user.click(within(today).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(fake.inputsOf('assistant:deleteHistory')).toHaveLength(1));
    const [sent] = fake.inputsOf('assistant:deleteHistory') as Array<{ ids: string[] }>;
    expect([...(sent?.ids ?? [])].sort()).toEqual(['c', 'd', 'e']);
  });

  it('is gone from the page when it is deleted, and the status says how many, and the focus is on the list', async () => {
    const { user } = await open();
    const today = day('Today');
    await user.click(within(today).getByRole('button', { name: /^Delete these 3 requests/ }));
    await user.click(within(today).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(screen.queryByRole('region', { name: 'Today' })).toBeNull());
    expect(status()).toHaveTextContent('Deleted 3 requests. 2 requests.');
    expect(requestList()).toHaveFocus();
  });

  it('closes the question when it could not delete, tells why, keeps the conversation, and puts the focus back on the button that opened the question', async () => {
    const { user } = await open({ deleteFails: 'the file is in use, so nothing was deleted' });
    const today = day('Today');
    await user.click(within(today).getByRole('button', { name: /^Delete these 3 requests/ }));
    await user.click(within(today).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
    expect(within(day('Today')).queryByText(/^Delete the 3 requests/)).toBeNull();
    expect(shownIds()).toEqual(['e', 'd', 'c', 'b', 'a']);
    expect(
      within(day('Today')).getByRole('button', { name: /^Delete these 3 requests/ }),
    ).toHaveFocus();
  });

  it('deletes the requests that were drawn, and not one that came into the conversation since, which is there when the page asks again', async () => {
    const { fake, add, user } = await open();
    const today = day('Today');
    // A newer request joined the conversation after the page was drawn: the page does not know of it.
    add(row('f', when(22, 9, 55), 'and what is the date', 'text'));

    await user.click(within(today).getByRole('button', { name: /^Delete these 3 requests/ }));
    await user.click(within(today).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(fake.inputsOf('assistant:deleteHistory')).toHaveLength(1));
    const [sent] = fake.inputsOf('assistant:deleteHistory') as Array<{ ids: string[] }>;
    expect([...(sent?.ids ?? [])].sort()).toEqual(['c', 'd', 'e']);
    await waitFor(() => expect(shownIds()).toEqual(['f', 'b', 'a']));
    expect(status()).toHaveTextContent('Deleted 3 requests. 3 requests.');
  });
});

describe('Clear', () => {
  it('asks first, then clears every request, and says so', async () => {
    const { fake, user } = await open();
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByText('Clear everything?')).toBeInTheDocument();
    expect(fake.inputsOf('assistant:clearHistory')).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Clear' }));

    await waitFor(() => expect(fake.inputsOf('assistant:clearHistory')).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen.getByText('Nothing here yet. Your requests will show up here.'),
      ).toBeInTheDocument(),
    );
    expect(useToastStore.getState().toasts.map((toast) => toast.title)).toContain(
      'History cleared',
    );
  });

  it('tells it when it could not clear, and leaves the list as it was', async () => {
    const { user } = await open({ clearFails: 'nothing was deleted' });
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await user.click(screen.getByRole('button', { name: 'Clear' }));

    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      title: 'Could not finish clearing',
      tone: 'warning',
      message: 'nothing was deleted',
    });
    expect(screen.getByText('open notepad')).toBeInTheDocument();
  });

  it('draws the list as the history holds it when the clear says that a copy of the file is left: the requests are gone, and the page does not list them', async () => {
    const { user } = await open({
      clearFails:
        'Your saved conversations were cleared, but a copy of them is still on your disk.',
      failsAfter: true,
    });
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await user.click(screen.getByRole('button', { name: 'Clear' }));

    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      title: 'Could not finish clearing',
      message: expect.stringContaining('were cleared') as string,
    });
    await waitFor(() => expect(shownIds()).toEqual([]));
    expect(
      screen.getByText('Nothing here yet. Your requests will show up here.'),
    ).toBeInTheDocument();
  });

  // c-wire F3: the words of a copy that is left say "clear again", and by then nothing is listed.
  it('keeps Clear on when nothing is listed, so that a clear that left a copy of the file behind can be made again', async () => {
    const options: Options = {
      clearFails:
        'Your saved conversations were cleared, but a copy of them is still on your disk.',
      failsAfter: true,
    };
    const { fake, user } = await open(options);
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(shownIds()).toEqual([]));
    expect(screen.getByRole('button', { name: 'Clear' })).toBeEnabled();

    // The other program lets go of the copy.
    delete options.clearFails;
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await user.click(screen.getByRole('button', { name: 'Clear' }));

    await waitFor(() => expect(fake.inputsOf('assistant:clearHistory')).toHaveLength(2));
    await waitFor(() =>
      expect(useToastStore.getState().toasts.map((toast) => toast.title)).toContain(
        'History cleared',
      ),
    );
  });

  it('says Cleared, and not what a delete before it said, with nothing left', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Delete "weather in Paris"' }));
    await waitFor(() => expect(status()).toHaveTextContent('Deleted 1 request.'));
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(status()).toHaveTextContent('Cleared. No requests.'));
    expect(status().textContent).not.toMatch(/Deleted/);
  });
});

describe('what the page holds of the requests', () => {
  it('lets go of them when the page is closed, and when the bar is shown again, so that the words of requests that were cleared or deleted elsewhere are not kept in the page', async () => {
    const { controller } = await open();
    expect(useAssistantStore.getState().history).toHaveLength(5);

    controller.closeHistory();
    expect(useAssistantStore.getState().history).toEqual([]);

    await controller.openHistory();
    expect(useAssistantStore.getState().history).toHaveLength(5);
    act(() => useAssistantStore.getState().reset());
    expect(useAssistantStore.getState().history).toEqual([]);
  });

  it('asks again when it is told that the saved requests changed (they were cleared in Settings while the bar was open on its History): the requests that were cleared, and their buttons, are gone from the page', async () => {
    const { fake, clearBehind } = await open();
    expect(shownIds()).toHaveLength(5);
    expect(screen.getAllByRole('button', { name: /^Run "/ })).toHaveLength(5);

    clearBehind();
    fake.emit('assistant:historyChanged', null);

    await waitFor(() => expect(shownIds()).toEqual([]));
    expect(screen.queryAllByRole('button', { name: /^Run "/ })).toHaveLength(0);
    expect(
      screen.getByText('Nothing here yet. Your requests will show up here.'),
    ).toBeInTheDocument();
  });

  it('does not draw a list that was asked for before the requests changed: the answer that comes late is of what was', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, controller, clearBehind } = await open({ slowNextLoad });
    // The page asks for the list (the next ask is the slow one) ...
    const loading = controller.loadHistory();
    // ... the requests are cleared elsewhere, and the bar is told, and asks again (the answer is quick) ...
    clearBehind();
    fake.emit('assistant:historyChanged', null);
    await waitFor(() => expect(shownIds()).toEqual([]));
    // ... and then the slow answer comes, of the list as it was when it was asked for.
    release();
    await loading;
    expect(shownIds()).toEqual([]);
    expect(useAssistantStore.getState().history).toEqual([]);
  });

  it('opens on the list that the history holds when the requests change while the page is being opened: the list that was on its way is dropped, and asked for again, and the page is not empty for it', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, controller, removeBehind } = await open({ slowNextLoad });
    controller.closeHistory();
    // The page is opened (the next ask is the slow one) ...
    const opening = controller.openHistory();
    // ... a request is deleted in another window, and the bar is told ...
    removeBehind('a');
    fake.emit('assistant:historyChanged', null);
    // ... and then the slow answer comes, of the list as it was when it was asked for.
    release();
    await opening;

    expect(useAssistantStore.getState().view).toBe('history');
    expect(useAssistantStore.getState().history.map((one) => one.id)).toEqual(['e', 'd', 'c', 'b']);
  });

  it('does not draw a list that was asked for before the bar was hidden: it comes when nobody looks, and the bar holds none of its words', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { controller } = await open({ slowNextLoad });
    const loading = controller.loadHistory();
    act(() => useAssistantStore.getState().setVisible(false));
    await controller.acknowledgeHidden();
    expect(useAssistantStore.getState().history).toEqual([]);

    release();
    await loading;

    expect(useAssistantStore.getState().history).toEqual([]);
  });

  it('does not draw a list that was asked for before the bar was shown again: it is of the showing before', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, controller } = await open({ slowNextLoad });
    const loading = controller.loadHistory();
    fake.emit('assistant:show', { listen: false, source: 'hotkey' });

    release();
    await loading;

    expect(useAssistantStore.getState().history).toEqual([]);
  });

  it('does not draw an older list when a newer one was drawn: the list that was asked for first and comes last is of what was', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { controller, removeBehind } = await open({ slowNextLoad });
    const first = controller.loadHistory();
    removeBehind('a');
    await controller.loadHistory();
    expect(useAssistantStore.getState().history.map((one) => one.id)).toEqual(['e', 'd', 'c', 'b']);

    release();
    await first;

    expect(useAssistantStore.getState().history.map((one) => one.id)).toEqual(['e', 'd', 'c', 'b']);
  });

  it('does not draw a list that was asked for before a delete when it comes after the list that the delete asked for', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { controller } = await open({ slowNextLoad });
    const first = controller.loadHistory();
    expect(await controller.deleteHistory(['a'])).toBe(true);
    expect(useAssistantStore.getState().history.map((one) => one.id)).toEqual(['e', 'd', 'c', 'b']);

    release();
    await first;

    expect(useAssistantStore.getState().history.map((one) => one.id)).toEqual(['e', 'd', 'c', 'b']);
  });

  it('tells what a delete did even when the list that it asked for comes after a newer one, and draws the newer one: the words are of the delete, and the list is of what the history holds now', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, controller, removeBehind } = await open({ slowNextLoad });
    // The delete asks for the list again (the slow ask) ...
    const deleting = controller.deleteHistory(['a']);
    await waitFor(() => expect(fake.inputsOf('assistant:history')).toHaveLength(2));
    // ... another request is deleted elsewhere meanwhile, the bar is told, and the page asks again (the quick ask) ...
    removeBehind('b');
    fake.emit('assistant:historyChanged', null);
    await waitFor(() =>
      expect(useAssistantStore.getState().history.map((one) => one.id)).toEqual(['e', 'd', 'c']),
    );
    // ... and the slow list, of what the history held after the first delete, comes last.
    release();
    expect(await deleting).toBe(true);

    expect(useAssistantStore.getState().history.map((one) => one.id)).toEqual(['e', 'd', 'c']);
    expect(useAssistantStore.getState().historySaid).toMatch(/^Deleted 1 request/);
  });

  it('does not draw a list that was asked for before the page was closed: the bar holds none of its words', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { controller } = await open({ slowNextLoad });
    const loading = controller.loadHistory();
    controller.closeHistory();

    release();
    await loading;

    expect(useAssistantStore.getState().history).toEqual([]);
  });

  it('does not draw a list that was on its way when the requests changed while the page was not open', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, controller } = await open({ slowNextLoad });
    controller.closeHistory();
    const loading = controller.loadHistory();
    fake.emit('assistant:historyChanged', null);

    release();
    await loading;

    expect(useAssistantStore.getState().history).toEqual([]);
  });

  it('does not draw anything for a delete that is told after the page was closed: the requests that it took out are not asked for again for a page that nobody looks at', async () => {
    let release: () => void = () => undefined;
    const slowDelete = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, controller } = await open({ slowDelete });
    const deleting = controller.deleteHistory(['a']);
    controller.closeHistory();

    release();
    expect(await deleting).toBe(true);

    expect(useAssistantStore.getState().history).toEqual([]);
    expect(fake.inputsOf('assistant:history')).toHaveLength(1);
  });

  it('does not tell the words of a delete over the words of a clear that was made after the delete was asked: the clear is the last that was told', async () => {
    let release: () => void = () => undefined;
    const slowDelete = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { controller } = await open({ slowDelete });
    const deleting = controller.deleteHistory(['a']);
    await controller.clearHistory();
    expect(useAssistantStore.getState().historySaid).toBe('Cleared.');

    release();
    await deleting;

    expect(useAssistantStore.getState().historySaid).toBe('Cleared.');
    expect(useAssistantStore.getState().history).toEqual([]);
  });

  it('tells what a delete came to when the user typed in the search box since it was asked: a delete that is not in the file yet must be told', async () => {
    let release: () => void = () => undefined;
    const slowDelete = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { controller } = await open({ slowDelete, saved: false });
    const deleting = controller.deleteHistory(['a']);
    controller.setHistoryQuery('note');

    release();
    await deleting;

    expect(useAssistantStore.getState().historySaid).toMatch(/has not been updated yet/);
    expect(useAssistantStore.getState().history.map((one) => one.id)).toEqual(['e', 'd', 'c', 'b']);
  });

  it('does not open the page of a bar that was shown again while the list was on its way: what the new showing shows is not put on an empty page', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, controller } = await open({ slowNextLoad });
    controller.closeHistory();
    const opening = controller.openHistory();
    fake.emit('assistant:show', { listen: false, source: 'hotkey' });

    release();
    await opening;

    expect(useAssistantStore.getState().view).toBe('home');
    expect(useAssistantStore.getState().history).toEqual([]);
  });

  it('does not open the page of a bar that was hidden while the list was on its way', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { controller } = await open({ slowNextLoad });
    controller.closeHistory();
    const opening = controller.openHistory();
    act(() => useAssistantStore.getState().setVisible(false));
    await controller.acknowledgeHidden();

    release();
    await opening;

    expect(useAssistantStore.getState().view).toBe('home');
  });

  it('does not open the page of a bar that was closed while the list was on its way and the requests changed: it does not ask again for a page that nobody looks at', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, controller } = await open({ slowNextLoad });
    controller.closeHistory();
    const opening = controller.openHistory();
    fake.emit('assistant:historyChanged', null);
    controller.closeHistory();

    release();
    await opening;

    expect(useAssistantStore.getState().history).toEqual([]);
    expect(useAssistantStore.getState().view).toBe('home');
    // The page that was opened asked once (the slow ask) and was told of the change; nothing asked again for it after it was let go.
    expect(fake.inputsOf('assistant:history')).toHaveLength(2);
  });

  it('tells nothing of a delete whose list was on its way when the page was closed: the words are not held for a page that is not there', async () => {
    let release: () => void = () => undefined;
    const slowNextLoad = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, controller } = await open({ slowNextLoad });
    const deleting = controller.deleteHistory(['a']);
    await waitFor(() => expect(fake.inputsOf('assistant:history')).toHaveLength(2));
    controller.closeHistory();

    release();
    expect(await deleting).toBe(true);

    expect(useAssistantStore.getState().history).toEqual([]);
    expect(useAssistantStore.getState().historySaid).toBeNull();
  });

  it('does not ask for the list again after a clear that failed when the page was closed while it was made: it may have been cleared all the same, and nobody looks', async () => {
    let release: () => void = () => undefined;
    const slowClear = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, controller } = await open({
      slowClear,
      clearFails: 'a copy of the file is left',
      failsAfter: true,
    });
    const clearing = controller.clearHistory();
    controller.closeHistory();

    release();
    await clearing;

    expect(useAssistantStore.getState().history).toEqual([]);
    expect(fake.inputsOf('assistant:history')).toHaveLength(1);
  });

  it('does not tell "Cleared." on a page that was closed while the clear was made', async () => {
    let release: () => void = () => undefined;
    const slowClear = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { controller } = await open({ slowClear });
    const clearing = controller.clearHistory();
    controller.closeHistory();

    release();
    await clearing;

    expect(useAssistantStore.getState().historySaid).toBeNull();
  });

  it('does not open the History that an older showing was to open when a newer showing came while it waited for the tasks: the bar that is shown now is not put on that page', async () => {
    let release: () => void = () => undefined;
    const slowTasks = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fake, controller } = await open({ slowTasks });
    controller.closeHistory();
    fake.emit('assistant:show', { listen: false, source: 'hotkey', view: 'history' });
    fake.emit('assistant:show', { listen: false, source: 'hotkey' });

    release();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(useAssistantStore.getState().view).toBe('home');
    expect(useAssistantStore.getState().history).toEqual([]);
  });

  it('opens the History that a showing was asked to open', async () => {
    const { fake } = await open();
    act(() => useAssistantStore.getState().setView('home'));
    fake.emit('assistant:show', { listen: false, source: 'hotkey', view: 'history' });

    await waitFor(() => expect(useAssistantStore.getState().view).toBe('history'));
    expect(useAssistantStore.getState().history).toHaveLength(5);
  });

  it('holds nothing of the requests when it is told that they changed while the page is not open', async () => {
    const { fake, controller } = await open();
    controller.closeHistory();
    act(() => useAssistantStore.getState().setHistory([LIST[0] as HistoryEntry]));
    expect(useAssistantStore.getState().history).toHaveLength(1);

    fake.emit('assistant:historyChanged', null);

    expect(useAssistantStore.getState().history).toEqual([]);
    expect(fake.inputsOf('assistant:history')).toHaveLength(1);
  });

  it('lets go of the requests when it is told that they changed and the list cannot be asked for again: stale words are not kept for want of a fresh list', async () => {
    const { fake } = await open({ historyGoesAway: true });
    expect(shownIds()).toHaveLength(5);
    fake.emit('assistant:historyChanged', null);
    await waitFor(() => expect(shownIds()).toEqual([]));
  });
});

describe('what a request can still be used for', () => {
  it('runs a request again with the words that it had, and copies them', async () => {
    const { controller, user } = await open();
    const submit = vi.spyOn(controller, 'submit').mockResolvedValue({ speech: null });
    await user.click(screen.getByRole('button', { name: 'Run "open notepad" again' }));
    expect(submit).toHaveBeenCalledWith('open notepad', 'chip');
  });
});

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
  /** The history cannot be asked again after the page was opened. */
  historyGoesAway?: boolean;
}

/** The panel over a controller whose main process keeps the list as the history does, and takes requests out of it as it is asked to. */
async function open(options: Options = {}) {
  let entries = [...(options.list ?? LIST)];
  let asked = 0;
  const fake = createBridge(
    baseHandlers({
      'assistant:history': () => {
        if (options.historyGoesAway === true && asked > 0) throw new Error('gone');
        asked += 1;
        return { entries, total: entries.length };
      },
      'assistant:deleteHistory': (input) => {
        if (options.deleteFails !== undefined) throw new Error(options.deleteFails);
        const { ids } = input as { ids: string[] };
        const before = entries.length;
        entries = entries.filter((one) => !ids.includes(one.id));
        return { removed: before - entries.length, saved: options.saved ?? true };
      },
      'assistant:clearHistory': () => {
        if (options.clearFails !== undefined) throw new Error(options.clearFails);
        const count = entries.length;
        entries = [];
        return count;
      },
    }),
  );
  const controller = new AssistantController(fake.bridge, voice());
  await controller.openHistory();
  /** A request is made while the page is open: the history holds it, and the page does not know of it until it asks again. */
  const add = (entry: HistoryEntry): void => {
    entries = [entry, ...entries];
  };
  render(
    <MotionConfig reducedMotion="always">
      <ControllerContext.Provider value={controller}>
        <HistoryPanel />
      </ControllerContext.Provider>
    </MotionConfig>,
  );
  return { fake, controller, add, user: userEvent.setup() };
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
      title: 'Could not delete',
      tone: 'warning',
      message: expect.stringContaining('nothing was deleted') as string,
    });
    expect(status().textContent).not.toMatch(/Deleted|Removed/);
    expect(screen.getByText('weather in Paris')).toBeInTheDocument();
    expect(fake.inputsOf('assistant:history')).toHaveLength(2);
    // The list is not what is at hand now: the button that was pressed is still there.
    expect(requestList()).not.toHaveFocus();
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
      title: 'Could not clear the history',
      tone: 'warning',
      message: 'nothing was deleted',
    });
    expect(screen.getByText('open notepad')).toBeInTheDocument();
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

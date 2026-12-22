/** The dashboard (UX-10) and full screen: what each card reads and when it reads nothing, where its button leads, and how full screen is entered and left. */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ActivitySnapshot, LiveTask } from '@shared/hive/activity';
import type { HistoryEntry } from '@shared/cards';
import type { MemoryView } from '@shared/memory/types';
import type { WorkflowsView } from '@shared/hive/workflowPage';
import type { SettingsView } from '@shared/settings';
import { App } from '@renderer/settings/App';
import { clearToasts, makeView, renderWithController, startController } from './support';
import type { StartOptions } from './support';

const task = (id: string, state: LiveTask['state']): LiveTask => ({
  private: false,
  id,
  instruction: 'sort out my desk',
  state,
  startedAt: 1_000,
  stepCount: 0,
  steps: [],
  agents: [],
});

const activity = (over: Partial<ActivitySnapshot> = {}): ActivitySnapshot => ({
  revision: 1,
  recording: true,
  private: false,
  tasks: [task('t1', 'running'), task('t2', 'succeeded')],
  recent: [],
  roles: [],
  kept: 4,
  ...over,
});

const entries: HistoryEntry[] = [
  {
    id: 'h2',
    at: new Date(2026, 11, 22, 9, 40).getTime(),
    text: 'sort out my desk',
    source: 'text',
    commandId: null,
    summary: 'Started a task',
    task: { state: 'done', steps: 3 },
  },
  {
    id: 'h1',
    at: new Date(2026, 11, 22, 9, 0).getTime(),
    text: 'what time is it',
    source: 'voice',
    commandId: 'time',
    summary: 'It is 9:00',
  },
];

const memory: MemoryView = {
  state: 'ready',
  enabled: true,
  private: false,
  snapshot: '0'.repeat(32),
  items: [1, 2, 3].map((n) => ({
    id: `m${n}`,
    version: 1,
    kind: 'note' as const,
    text: 'Zq7 a memory',
    createdAt: 1,
    updatedAt: 1,
  })),
};

const workflows = {
  state: 'ready',
  enabled: true,
  private: false,
  dropped: 0,
  revision: 1,
  workflows: [{}, {}],
  history: { state: 'ready', enabled: false, dropped: 0, total: 0, runs: [], trouble: [] },
  confirming: false,
} as unknown as WorkflowsView;

const LIVE = {
  ok: true as const,
  health: {
    cpuPercent: 17,
    memory: { usedBytes: 12 * 2 ** 30, totalBytes: 16 * 2 ** 30 },
    systemDrive: { name: 'C:', freeBytes: 40 * 2 ** 30, totalBytes: 200 * 2 ** 30 },
    uptimeSeconds: 3 * 86_400,
  },
};

const ON = (view: SettingsView): void => {
  view.doctor.enabled = true;
  view.memory.enabled = true;
  view.workflows.enabled = true;
  view.tools.focus = true;
  view.general.accent = 'green';
  view.general.theme = 'dark';
};

async function mount(configure: (view: SettingsView) => void = ON, extra: StartOptions = {}) {
  let recent = entries;
  const h = await startController({
    ...extra,
    view: makeView(configure),
    section: 'dashboard',
    handlers: {
      'hive:activity': () => activity(),
      'doctor:live': () => LIVE,
      'memory:view': () => memory,
      'workflows:view': () => workflows,
      'focus:status': () => ({ active: true, endsAt: Date.now() + 60_000, keeping: 'none' }),
      'assistant:history': () => ({ entries: recent, total: 12 }),
      ...extra.handlers,
    },
  });
  const ui = renderWithController(<App />, h.controller);
  return {
    h,
    ...ui,
    setRecent: (next: HistoryEntry[]) => {
      recent = next;
    },
  };
}

const card = (name: string) => screen.getByRole('group', { name });

beforeEach(() => clearToasts());

describe('the dashboard', () => {
  it('says at a glance what the bees do, how the PC is and what is kept, each in a card of its own', async () => {
    const { h } = await mount();
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    await waitFor(() => expect(card('Bees')).toHaveTextContent('1 task is running.'));
    expect(card('Bees')).toHaveTextContent('4 tasks recorded since Beekeeper started.');
    await waitFor(() => expect(card('PC health')).toHaveTextContent('Processor17%'));
    await waitFor(() => expect(card('Memory')).toHaveTextContent('3 things remembered.'));
    expect(card('Memory')).not.toHaveTextContent('Zq7');
    await waitFor(() => expect(card('Workflows')).toHaveTextContent('2 workflows kept.'));
    await waitFor(() => expect(card('Focus')).toHaveTextContent('Focus is on until'));
    expect(card('Appearance')).toHaveTextContent('Theme: Dark. Accent color: Green.');
    const recent = within(card('Recent requests')).getByRole('list', { name: 'Recent requests' });
    expect(
      within(recent)
        .getAllByRole('listitem')
        .map((one) => one.textContent),
    ).toEqual([
      expect.stringContaining('sort out my desk'),
      expect.stringContaining('what time is it'),
    ]);
    expect(recent).toHaveTextContent('Task done in 3 steps');
    expect(recent).toHaveTextContent('It is 9:00');
    expect(card('Recent requests')).toHaveTextContent('12 requests saved.');
    expect(h.inputsOf('assistant:history')).toEqual([{ limit: 5 }]);
    h.stop();
  });

  it('reads nothing of the memory, the PC or the workflows while they are off', async () => {
    const { h } = await mount((view) => {
      view.privacy.saveHistory = false;
    });
    await waitFor(() => expect(card('Bees')).toHaveTextContent('task is running'));
    expect(card('Memory')).toHaveTextContent('The memory is off.');
    expect(card('PC health')).toHaveTextContent('The PC doctor is off.');
    expect(card('Workflows')).toHaveTextContent('Workflows are off.');
    expect(card('Focus')).toHaveTextContent('Focus mode is off.');
    expect(card('Recent requests')).toHaveTextContent(
      'Nothing new is saved while “Save conversation history” is off.',
    );
    for (const channel of ['memory:view', 'doctor:live', 'workflows:view', 'focus:status']) {
      expect(h.inputsOf(channel as never), channel).toEqual([]);
    }
    h.stop();
  });

  it('keeps the figures of a refused reading apart from the doctor being off, and says when the bees are not recorded', async () => {
    const { h } = await mount(ON, {
      handlers: {
        'doctor:live': () => ({ ok: false, reason: 'not-allowed' }),
        'hive:activity': () => activity({ private: true, recording: false, tasks: [] }),
      },
    });
    await waitFor(() => expect(card('PC health')).toHaveTextContent('set to Never'));
    await waitFor(() => expect(card('Bees')).toHaveTextContent('No task is running.'));
    expect(card('Bees')).toHaveTextContent('A private session is on: nothing is recorded.');
    h.stop();
  });

  it('says that focus could not be asked about, and asks again from the card', async () => {
    let asks = 0;
    const { h } = await mount(ON, {
      handlers: {
        'focus:status': () => {
          asks += 1;
          return asks === 1 ? Promise.reject(new Error('no')) : { active: false };
        },
      },
    });
    expect(await within(card('Focus')).findByRole('alert')).toHaveTextContent(
      'Beekeeper could not say whether focus is on.',
    );
    await userEvent.setup().click(within(card('Focus')).getByRole('button', { name: 'Try again' }));
    // The button went with the failure: the focus is on the answer, and not lost.
    await waitFor(() => expect(within(card('Focus')).getByText('Focus is not on.')).toHaveFocus());
    expect(within(card('Focus')).queryByRole('alert')).toBeNull();
    h.stop();
  });

  it('follows the tasks and focus as they change, and reads the requests again when the window is looked at again', async () => {
    const { h, setRecent } = await mount();
    await waitFor(() => expect(card('Focus')).toHaveTextContent('Focus is on'));
    act(() => h.emit('focus:changed', { active: false }));
    expect(card('Focus')).toHaveTextContent('Focus is not on.');
    act(() => h.emit('hive:activityChanged', activity({ revision: 2, tasks: [] })));
    expect(card('Bees')).toHaveTextContent('No task is running.');
    setRecent([]);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(card('Recent requests')).toHaveTextContent('No saved requests.'));
    // A task that is over is told while the dashboard is looked at (c-wire 104955 F2).
    setRecent(entries);
    act(() => h.emit('assistant:historyChanged', null));
    await waitFor(() => expect(card('Recent requests')).toHaveTextContent('sort out my desk'));
    h.stop();
  });

  it('opens the page of a card, and the focus goes to the tab of that page', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(await screen.findByRole('button', { name: 'Open Memory' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Memory' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Memory' })).toHaveFocus();
    h.stop();
  });
});

describe('full screen', () => {
  const answers = (): StartOptions => {
    let on = false;
    return {
      handlers: {
        'window:fullScreen': (input) => {
          on = input.on ?? on;
          return { fullScreen: on };
        },
      },
    };
  };

  it('is entered with the button and left with it, and the page is told of it however it came about', async () => {
    const user = userEvent.setup();
    const { h } = await mount(ON, answers());
    await user.click(screen.getByRole('button', { name: 'Full screen' }));
    await user.click(await screen.findByRole('button', { name: 'Exit full screen' }));
    expect(await screen.findByRole('button', { name: 'Full screen' })).toBeInTheDocument();
    expect(h.inputsOf('window:fullScreen')).toEqual([{}, { on: true }, { on: false }]);
    act(() => h.emit('window:fullScreenChanged', { fullScreen: true }));
    expect(screen.getByRole('button', { name: 'Exit full screen' })).toBeInTheDocument();
    h.stop();
  });

  it('is left with Esc, unless what Esc was pressed on took it, and Esc does nothing outside it', async () => {
    const user = userEvent.setup();
    const { h } = await mount(ON, answers());
    await user.keyboard('{Escape}');
    act(() => h.emit('window:fullScreenChanged', { fullScreen: true }));

    // Whatever takes Esc says so on the event, in whatever order the listeners run: a listener added after the page's own is such a one.
    const taker = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') event.preventDefault();
    };
    window.addEventListener('keydown', taker);
    await user.keyboard('{Escape}');
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(h.inputsOf('window:fullScreen')).toEqual([{}]);

    window.removeEventListener('keydown', taker);
    await user.keyboard('{Control>}{Escape}{/Control}');
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(h.inputsOf('window:fullScreen')).toEqual([{}]);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(h.inputsOf('window:fullScreen')).toEqual([{}, { on: false }]));
    expect(await screen.findByRole('button', { name: 'Full screen' })).toBeInTheDocument();
    h.stop();
  });

  it('is shown as it is when the page opens in it', async () => {
    const { h } = await mount(ON, {
      handlers: { 'window:fullScreen': () => ({ fullScreen: true }) },
    });
    expect(await screen.findByRole('button', { name: 'Exit full screen' })).toBeInTheDocument();
    h.stop();
  });
});

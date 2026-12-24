import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { PrivacySection } from '@renderer/settings/sections/PrivacySection';
import { AboutSection } from '@renderer/settings/sections/AboutSection';
import { CircleSection } from '@renderer/settings/sections/CircleSection';
import { UpdatesSection } from '@renderer/settings/sections/UpdatesSection';
import { ISSUES_URL, RELEASES_URL, REPO_URL } from '@renderer/settings/lib/links';
import { THIRD_PARTY_NOTICES } from '@renderer/settings/sections/about/notices';
import {
  clearToasts,
  makeInfo,
  makeView,
  renderWithController,
  startController,
  toastTitles,
  type StartOptions,
} from './support';

afterEach(clearToasts);

async function mount(ui: ReactElement, options: StartOptions = {}) {
  const h = await startController(options);
  const rendered = renderWithController(ui, h.controller);
  return { h, ...rendered };
}

describe('Privacy section', () => {
  const history = () => ({ entries: [], total: 3 });

  it('states there is no telemetry and lists what can use the network', async () => {
    const { h } = await mount(<PrivacySection />, { handlers: { 'assistant:history': history } });
    expect(screen.getByText('No telemetry. Nothing about you is collected.')).toBeInTheDocument();
    // The page says that it lists all of it, so it must not call the list a few things (c-docs 112251 F2).
    expect(
      screen.getByText(/It works offline; everything that can use the internet is listed below\./),
    ).toBeInTheDocument();
    expect(screen.queryByText(/the few things/)).not.toBeInTheDocument();

    const network = screen.getByRole('group', { name: 'What can use the internet' });
    for (const name of [
      'Weather',
      'Dictionary',
      'Voice model download',
      'Natural voice download',
      'Whisper speech models',
      'Azure (optional)',
      'ElevenLabs (optional)',
      'Update check',
    ]) {
      expect(within(network).getByText(name)).toBeInTheDocument();
    }
    expect(within(network).getByText(/Open-Meteo/)).toBeInTheDocument();
    expect(within(network).getByText(/dictionaryapi\.dev/)).toBeInTheDocument();
    expect(within(network).getByText(/ccoreilly\.github\.io/)).toBeInTheDocument();
    expect(within(network).getByText(/GitHub Releases/)).toBeInTheDocument();
    h.stop();
  });

  it('names the hosts of the speech downloads and what ElevenLabs receives', async () => {
    const { h } = await mount(<PrivacySection />, { handlers: { 'assistant:history': history } });
    const network = screen.getByRole('group', { name: 'What can use the internet' });
    expect(
      within(network).getByText(/Only when you download the natural voice.*from github\.com/),
    ).toBeInTheDocument();
    expect(
      within(network).getByText(/Only when you download Whisper.*from huggingface\.co/),
    ).toBeInTheDocument();
    expect(
      within(network).getByText(/the text of Beekeeper's replies is sent to api\.elevenlabs\.io/),
    ).toBeInTheDocument();
    h.stop();
  });

  it('save history is a one-key patch', async () => {
    const user = userEvent.setup();
    const { h } = await mount(<PrivacySection />, { handlers: { 'assistant:history': history } });
    await user.click(screen.getByRole('switch', { name: 'Save conversation history' }));
    expect(h.inputsOf('settings:update')).toEqual([{ privacy: { saveHistory: false } }]);
    h.stop();
  });

  it('keeping the last conversation is off, says where it goes, and needs the history to be saved', async () => {
    const user = userEvent.setup();
    const { h } = await mount(<PrivacySection />, { handlers: { 'assistant:history': history } });
    const keeping = screen.getByRole('switch', {
      name: 'Keep the last conversation after a restart',
    });
    expect(keeping).not.toBeChecked();
    expect(screen.getByText(/to your AI model, also one in the cloud/)).toBeInTheDocument();
    await user.click(keeping);
    expect(h.inputsOf('settings:update')).toEqual([{ privacy: { keepConversation: true } }]);
    await user.click(screen.getByRole('switch', { name: 'Save conversation history' }));
    await waitFor(() => expect(keeping).toBeDisabled());
    expect(keeping).not.toBeChecked();
    h.stop();
  });

  it('says that the last conversation could not be kept, while keeping it is on (c-wire 151620 F4)', async () => {
    const user = userEvent.setup();
    let unkept = true;
    const { h } = await mount(<PrivacySection />, {
      view: makeView((view) => {
        view.privacy.keepConversation = true;
      }),
      handlers: { 'assistant:history': history, 'context:status': () => ({ unkept }) },
    });
    expect(
      await screen.findByText(/could not keep the last conversation on this PC/),
    ).toBeInTheDocument();
    // Not only the disk: a file that another program holds, or a damaged one, fails the same way (c-cor 115734 F3).
    expect(screen.getByText(/another program may be using its files/)).toBeInTheDocument();
    // Off, and nothing is to be kept: no word of the failure, also while the app still says it of the last write.
    const keeping = screen.getByRole('switch', {
      name: 'Keep the last conversation after a restart',
    });
    await user.click(keeping);
    await waitFor(() => expect(keeping).not.toBeChecked());
    expect(screen.queryByText(/could not keep the last conversation/)).not.toBeInTheDocument();
    // On again: it is asked again, and what is true now is said.
    unkept = false;
    await user.click(keeping);
    await waitFor(() => expect(keeping).toBeChecked());
    await waitFor(() => expect(h.inputsOf('context:status').length).toBeGreaterThan(1));
    expect(screen.queryByText(/could not keep the last conversation/)).not.toBeInTheDocument();
    h.stop();
  });

  it.each([
    [
      'after a clear',
      async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(screen.getByRole('button', { name: 'Clear history' }));
        await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));
      },
    ],
    ['when the window is looked at again', () => Promise.resolve(fireEvent.focus(window))],
  ])(
    'asks again whether the last conversation was kept %s, so that an old warning goes (c-ui 173833 F2)',
    async (_when, look) => {
      const user = userEvent.setup();
      let unkept = true;
      const { h } = await mount(<PrivacySection />, {
        view: makeView((view) => {
          view.privacy.keepConversation = true;
        }),
        handlers: {
          'assistant:history': history,
          'assistant:clearHistory': () => 3,
          'context:status': () => ({ unkept }),
        },
      });
      await screen.findByText(/could not keep the last conversation/);
      unkept = false;
      await look(user);
      await waitFor(() =>
        expect(screen.queryByText(/could not keep the last conversation/)).not.toBeInTheDocument(),
      );
      h.stop();
    },
  );

  it('clearing history needs a second press, then reports how many items went', async () => {
    const user = userEvent.setup();
    const { h } = await mount(<PrivacySection />, {
      handlers: { 'assistant:history': history, 'assistant:clearHistory': () => 3 },
    });
    expect(
      await screen.findByText('Deletes 3 saved conversations from this PC.'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(h.inputsOf('assistant:clearHistory')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));
    await waitFor(() => expect(toastTitles()).toEqual(['Cleared 3 items']));
    expect(h.inputsOf('assistant:clearHistory')).toHaveLength(1);
    expect(
      await screen.findByText('Deletes 0 saved conversations from this PC.'),
    ).toBeInTheDocument();
    h.stop();
  });

  // AG-16: how the tasks went is kept for the session, follows the history switch and goes with "Clear history".
  describe('with the record of how the tasks went', () => {
    const kept =
      (n: number, held = 0) =>
      () => ({ kept: n, held });

    it('says in the words of the switch that the record follows it', async () => {
      const { h } = await mount(<PrivacySection />, {
        handlers: { 'assistant:history': history, 'hive:kept': kept(0) },
      });
      expect(
        screen.getByText(/the numbers of how each task went, until Beekeeper closes/),
      ).toBeInTheDocument();
      h.stop();
    });

    it('says that the record goes with the history when there is one, and counts it among what the clear took', async () => {
      const user = userEvent.setup();
      const { h } = await mount(<PrivacySection />, {
        handlers: {
          'assistant:history': history,
          'hive:kept': kept(2),
          'assistant:clearHistory': () => 5,
        },
      });
      expect(
        await screen.findByText(
          'Deletes 3 saved conversations from this PC, and how 2 tasks went (Settings > Hive).',
        ),
      ).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Clear history' }));
      await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));
      await waitFor(() => expect(toastTitles()).toEqual(['Cleared 5 items']));
      expect(
        await screen.findByText('Deletes 0 saved conversations from this PC.'),
      ).toBeInTheDocument();
      h.stop();
    });

    it('can clear when only the record is there: no conversation is saved and the button is not disabled for it', async () => {
      const { h } = await mount(<PrivacySection />, {
        handlers: {
          'assistant:history': () => ({ entries: [], total: 0 }),
          'hive:kept': kept(4),
        },
      });
      expect(
        await screen.findByText(
          'Deletes 0 saved conversations from this PC, and how 4 tasks went (Settings > Hive).',
        ),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Clear history' })).toBeEnabled();
      h.stop();
    });

    it('can clear when no record was made but tasks that ended are still listed (the history is off): the words say so, and it clears them', async () => {
      const user = userEvent.setup();
      const { h } = await mount(<PrivacySection />, {
        handlers: {
          'assistant:history': () => ({ entries: [], total: 0 }),
          'hive:kept': kept(0, 2),
          'assistant:clearHistory': () => 0,
        },
      });
      expect(
        await screen.findByText(
          'Deletes 0 saved conversations from this PC, and 2 ended tasks that Settings > Hive lists.',
        ),
      ).toBeInTheDocument();
      const button = screen.getByRole('button', { name: 'Clear history' });
      expect(button).toBeEnabled();

      await user.click(button);
      await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));
      await waitFor(() => expect(h.inputsOf('assistant:clearHistory')).toHaveLength(1));
      expect(
        await screen.findByText('Deletes 0 saved conversations from this PC.'),
      ).toBeInTheDocument();
      h.stop();
    });

    // c-ui F2: the counts were asked for once, when the page opened, so a task that ended while it was open left the button off until the page was opened again.
    describe('while the page stays open', () => {
      const task = (id: string, state: 'running' | 'succeeded' = 'succeeded') => ({
        private: false as const,
        id,
        instruction: 'Check the weather',
        state,
        startedAt: 1_000,
        ...(state === 'running' ? {} : { endedAt: 2_000 }),
        stepCount: 0,
        steps: [],
        agents: [],
      });
      const told = (revision: number, tasks: ReturnType<typeof task>[], recorded = 0) => ({
        revision,
        recording: false,
        private: false,
        tasks,
        recent: [],
        roles: [],
        kept: recorded,
      });
      const nothing = {
        'assistant:history': () => ({ entries: [], total: 0 }),
        'hive:kept': kept(0, 0),
      };

      it('says why when a task ends, with the history off, and no longer when the Hive says that there is none', async () => {
        const { h } = await mount(<PrivacySection />, { handlers: nothing });
        expect(
          await screen.findByText('Deletes 0 saved conversations from this PC.'),
        ).toBeInTheDocument();

        act(() => h.emit('hive:activityChanged', told(1, [task('task-1', 'running')])));
        // A task that runs is not held: it is not cleared.
        expect(screen.getByText('Deletes 0 saved conversations from this PC.')).toBeInTheDocument();

        act(() => h.emit('hive:activityChanged', told(2, [task('task-1')])));
        expect(
          await screen.findByText(
            'Deletes 0 saved conversations from this PC, and 1 ended task that Settings > Hive lists.',
          ),
        ).toBeInTheDocument();

        act(() => h.emit('hive:activityChanged', told(3, [])));
        expect(
          await screen.findByText('Deletes 0 saved conversations from this PC.'),
        ).toBeInTheDocument();
        h.stop();
      });

      it('says how the tasks went when a record is made, and does not take an older snapshot that comes late for the newer', async () => {
        const { h } = await mount(<PrivacySection />, { handlers: nothing });
        await screen.findByText('Deletes 0 saved conversations from this PC.');

        act(() => h.emit('hive:activityChanged', told(5, [task('task-1')], 1)));
        expect(
          await screen.findByText(
            'Deletes 0 saved conversations from this PC, and how 1 task went (Settings > Hive).',
          ),
        ).toBeInTheDocument();
        act(() => h.emit('hive:activityChanged', told(4, [], 0)));
        expect(
          screen.getByText(
            'Deletes 0 saved conversations from this PC, and how 1 task went (Settings > Hive).',
          ),
        ).toBeInTheDocument();
        h.stop();
      });

      it('does not let the answer to the first question, which comes late, take back what a snapshot said', async () => {
        let release: (counts: { kept: number; held: number }) => void = () => undefined;
        const late = new Promise<{ kept: number; held: number }>((resolve) => {
          release = resolve;
        });
        const { h } = await mount(<PrivacySection />, {
          handlers: {
            'assistant:history': () => ({ entries: [], total: 0 }),
            'hive:kept': () => late,
          },
        });
        act(() => {
          h.emit('hive:activityChanged', told(2, [task('task-1')]));
        });
        expect(
          await screen.findByText(
            'Deletes 0 saved conversations from this PC, and 1 ended task that Settings > Hive lists.',
          ),
        ).toBeInTheDocument();

        await act(async () => {
          release({ kept: 0, held: 0 });
          await late;
        });

        expect(
          screen.getByText(
            'Deletes 0 saved conversations from this PC, and 1 ended task that Settings > Hive lists.',
          ),
        ).toBeInTheDocument();
        h.stop();
      });
    });

    it('says how the tasks went, and not the tasks that ended, when there are records of them: they are the same tasks', async () => {
      const { h } = await mount(<PrivacySection />, {
        handlers: {
          'assistant:history': () => ({ entries: [], total: 0 }),
          'hive:kept': kept(3, 3),
        },
      });
      expect(
        await screen.findByText(
          'Deletes 0 saved conversations from this PC, and how 3 tasks went (Settings > Hive).',
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/ended tasks? that/)).toBeNull();
      h.stop();
    });

    it('says nothing of the record when there is none, and is not stopped by a record that cannot be read', async () => {
      const { h } = await mount(<PrivacySection />, {
        handlers: {
          'assistant:history': history,
          'hive:kept': () => {
            throw new Error('busy');
          },
        },
      });
      expect(
        await screen.findByText('Deletes 3 saved conversations from this PC.'),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Clear history' })).toBeEnabled();
      h.stop();
    });
  });

  it('cancelling the confirmation does nothing', async () => {
    const user = userEvent.setup();
    const { h } = await mount(<PrivacySection />, {
      handlers: { 'assistant:history': history, 'privacy:clearNotes': () => 2 },
    });
    await user.click(screen.getByRole('button', { name: 'Clear notes' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Clear notes' })).toBeInTheDocument();
    expect(h.inputsOf('privacy:clearNotes')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Clear notes' }));
    await user.click(screen.getByRole('button', { name: 'Yes, clear them' }));
    await waitFor(() => expect(toastTitles()).toEqual(['Cleared 2 notes']));
    h.stop();
  });

  // c-wire F3: a clear that left a copy of the file behind says "clear again", and the page, opened again, counts nothing.
  it('keeps "Clear history" on when nothing is listed, so that a copy of the file that was left behind can be cleared away', async () => {
    const user = userEvent.setup();
    let copyIsHeld = true;
    const { h } = await mount(<PrivacySection />, {
      handlers: {
        'assistant:history': () => ({ entries: [], total: 0 }),
        'assistant:clearHistory': () => {
          if (copyIsHeld) throw new Error('A copy of them is still on your disk.');
          return 0;
        },
      },
    });
    await screen.findByText('Deletes 0 saved conversations from this PC.');
    const press = async (): Promise<void> => {
      await user.click(screen.getByRole('button', { name: 'Clear history' }));
      await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));
    };

    expect(screen.getByRole('button', { name: 'Clear history' })).toBeEnabled();
    await press();
    await waitFor(() => expect(toastTitles()).toEqual(['Could not finish clearing the history']));

    copyIsHeld = false;
    await press();

    await waitFor(() => expect(toastTitles()).toContain('Cleared 0 items'));
    expect(h.inputsOf('assistant:clearHistory')).toHaveLength(2);
    h.stop();
  });

  it('reports a failure to clear instead of claiming success, and opens the logs folder', async () => {
    const user = userEvent.setup();
    const { h } = await mount(<PrivacySection />, {
      handlers: {
        'assistant:history': history,
        'assistant:clearHistory': () => {
          throw new Error('The history file is in use');
        },
        'privacy:openLogs': () => undefined,
      },
    });
    await user.click(screen.getByRole('button', { name: 'Clear history' }));
    await user.click(screen.getByRole('button', { name: 'Yes, clear it' }));
    await waitFor(() => expect(toastTitles()).toEqual(['Could not finish clearing the history']));

    await user.click(screen.getByRole('button', { name: 'Open logs folder' }));
    expect(h.inputsOf('privacy:openLogs')).toHaveLength(1);
    h.stop();
  });
});

describe('Updates section', () => {
  it('shows the version and status, and checks on demand', async () => {
    const user = userEvent.setup();
    const { h } = await mount(<UpdatesSection />, {
      handlers: { 'updates:check': () => ({ status: 'none' as const }) },
    });
    expect(screen.getByText('Beekeeper 1.0.0')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restart to update' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText('Up to date')).toBeInTheDocument();
    expect(h.inputsOf('updates:check')).toHaveLength(1);
    h.stop();
  });

  it('shows download progress from update events and offers a restart only when ready', async () => {
    const user = userEvent.setup();
    const { h } = await mount(<UpdatesSection />, {
      handlers: { 'updates:install': () => undefined },
    });

    h.emit('updates:state', { status: 'downloading', version: '1.1.0', progress: 42 });
    expect(await screen.findByRole('progressbar', { name: 'Update download' })).toHaveAttribute(
      'aria-valuenow',
      '42',
    );
    expect(screen.getByText('Downloading version 1.1.0 (42%).')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Restart to update' })).toBeNull();

    h.emit('updates:state', { status: 'ready', version: '1.1.0' });
    await user.click(await screen.findByRole('button', { name: 'Restart to update' }));
    expect(h.inputsOf('updates:install')).toHaveLength(1);
    expect(screen.queryByRole('progressbar')).toBeNull();
    h.stop();
  });

  it('auto-update is a one-key patch', async () => {
    const user = userEvent.setup();
    const { h } = await mount(<UpdatesSection />);
    await user.click(screen.getByRole('switch', { name: 'Update automatically' }));
    expect(h.inputsOf('settings:update')).toEqual([{ updates: { autoUpdate: false } }]);
    h.stop();
  });

  it('explains that the portable build does not self-update and links to the releases page', async () => {
    const user = userEvent.setup();
    const { h } = await mount(<UpdatesSection />, {
      info: makeInfo({ portable: true }),
      handlers: {
        'updates:state': () => ({
          status: 'disabled' as const,
          message: 'The portable build does not update itself.',
        }),
        'app:openExternal': () => true,
      },
    });
    expect(await screen.findByText('Updates off')).toBeInTheDocument();
    expect(screen.getByText('Get new versions from GitHub.')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Update automatically' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Open the releases page' }));
    expect(h.inputsOf('app:openExternal')).toEqual([{ url: RELEASES_URL }]);
    expect(RELEASES_URL).toBe('https://github.com/snowjug/Beekeeper/releases');
    h.stop();
  });
});

describe('About section', () => {
  it('shows version details, the licence excerpt and third-party notices', async () => {
    const { h } = await mount(<AboutSection />);
    expect(screen.getByRole('img', { name: 'Beekeeper logo' })).toBeInTheDocument();
    expect(screen.getByText('Your voice assistant.')).toBeInTheDocument();
    expect(screen.getByText('45.2.1')).toBeInTheDocument();
    expect(screen.getByText('140.0.0.0')).toBeInTheDocument();
    expect(screen.getByText('26100')).toBeInTheDocument();
    expect(screen.getByText('MIT License')).toBeInTheDocument();

    const notices = screen.getByRole('group', { name: 'Third-party notices' });
    expect(within(notices).getAllByRole('listitem')).toHaveLength(THIRD_PARTY_NOTICES.length);
    expect(within(notices).getByText('Vosk (vosk-browser)')).toBeInTheDocument();
    expect(within(notices).getAllByText('Apache-2.0')).toHaveLength(
      THIRD_PARTY_NOTICES.filter((notice) => notice.license === 'Apache-2.0').length,
    );
    h.stop();
  });

  it('credits the speech models and the optional online voice with their licenses', async () => {
    const { h } = await mount(<AboutSection />);
    const notices = screen.getByRole('group', { name: 'Third-party notices' });
    const row = (name: string) => within(notices).getByText(name).closest('li') as HTMLElement;

    expect(
      within(row('Supertonic 3 (Supertone Inc.)')).getByText('OpenRAIL-M'),
    ).toBeInTheDocument();
    expect(
      within(row('Supertonic sample code (Supertone Inc.)')).getByText('MIT'),
    ).toBeInTheDocument();
    expect(within(row('OpenAI Whisper')).getByText('MIT')).toBeInTheDocument();
    expect(within(row('sherpa-onnx (k2-fsa)')).getByText('Apache-2.0')).toBeInTheDocument();
    expect(within(row('ElevenLabs')).getByText('Online service')).toBeInTheDocument();
    h.stop();
  });

  it('opens the repository and the issue form, and copies the data folder', async () => {
    const user = userEvent.setup();
    const { h } = await mount(<AboutSection />, {
      handlers: { 'app:openExternal': () => true, 'app:copyText': () => undefined },
    });

    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));
    await user.click(screen.getByRole('button', { name: 'Report an issue' }));
    expect(h.inputsOf('app:openExternal')).toEqual([{ url: REPO_URL }, { url: ISSUES_URL }]);
    expect(ISSUES_URL).toBe('https://github.com/snowjug/Beekeeper/issues/new/choose');

    expect(screen.getByText('C:\\Users\\tester\\AppData\\Roaming\\Beekeeper')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy path' }));
    await waitFor(() =>
      expect(h.inputsOf('app:copyText')).toEqual([
        { text: 'C:\\Users\\tester\\AppData\\Roaming\\Beekeeper' },
      ]),
    );
    expect(toastTitles()).toContain('Path copied');
    h.stop();
  });
});

describe('Circle to Search section', () => {
  it('saves the default action and jumps to the Hotkeys section from the shortcut reminder', async () => {
    const user = userEvent.setup();
    const { h } = await mount(<CircleSection />, {
      view: makeView((view) => {
        view.hotkeys.circle = 'Ctrl+Alt+C';
      }),
    });
    expect(screen.getByText('Alt')).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Default action' }), 'translate');
    expect(h.inputsOf('settings:update')).toEqual([{ circle: { defaultAction: 'translate' } }]);

    await user.click(screen.getByRole('button', { name: /Change shortcut/ }));
    expect(h.controller.store.getState().section).toBe('hotkeys');

    for (const gesture of ['Circle', 'Scribble', 'Tap', 'Esc']) {
      expect(screen.getByText(gesture)).toBeInTheDocument();
    }
    h.stop();
  });
});

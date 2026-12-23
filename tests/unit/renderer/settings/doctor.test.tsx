import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LlmProvider } from '@shared/ai/settings';
import { registerDoctorHandlers } from '@main/doctor/handlers';
import type { DiagnoseResult } from '@main/hive/doctor/service';
import { DoctorSection } from '@renderer/settings/sections/DoctorSection';
import { createFakeLogger } from '../../main/commands/helpers';
import {
  asPatch,
  clearToasts,
  makeView,
  renderWithController,
  startController,
  type StartOptions,
} from './support';

afterEach(clearToasts);

const TOOL_MODEL: LlmProvider = {
  id: 'ollama',
  label: 'Ollama',
  baseUrl: 'http://localhost:11434/v1',
  model: 'llama3.1',
  tier: 'fast',
  tools: true,
  vision: false,
  price: null,
  enabled: true,
};

type View = Parameters<NonNullable<Parameters<typeof makeView>[0]>>[0];

const LIVE = {
  ok: true as const,
  health: {
    cpuPercent: 17,
    memory: { usedBytes: 12 * 2 ** 30, totalBytes: 16 * 2 ** 30 },
    systemDrive: { name: 'C:', freeBytes: 40 * 2 ** 30, totalBytes: 200 * 2 ** 30 },
    uptimeSeconds: 3 * 86_400 + 2 * 3600,
  },
};

async function mount(configure: (view: View) => void = () => undefined, extra: StartOptions = {}) {
  const h = await startController({
    ...extra,
    view: makeView(configure),
    section: 'doctor',
    handlers: {
      'doctor:live': () => LIVE,
      'doctor:memory': () => ({ state: 'off', problems: [], helped: [] }),
      'doctor:history': () => ({ left: false }),
      'doctor:checkUnderWay': () => false,
      'doctor:pendingCheck': () => null,
      ...extra.handlers,
    },
  });
  const ui = renderWithController(<DoctorSection />, h.controller);
  return { h, ...ui };
}

/** The channels of the check as the main process answers them (its real handlers), with a PC that is read when the test says so. */
function mainCheck() {
  const handlers = new Map<string, () => unknown>();
  const looks: Array<(result: DiagnoseResult) => void> = [];
  const page = registerDoctorHandlers({
    router: {
      handle: (channel, handler) => {
        handlers.set(channel, handler as () => unknown);
      },
    },
    enabled: () => true,
    allowed: () => true,
    look: () => new Promise((resolve) => looks.push(resolve)),
    sample: () => Promise.reject(new Error('not asked')),
    logger: createFakeLogger(),
  });
  const ask = (channel: string) => () => Promise.resolve(handlers.get(channel)?.());
  const finding = (summary: string) => ({
    id: 'memory-full',
    rule: 'memory-full' as const,
    severity: 'warning' as const,
    title: 'Memory',
    summary,
    spoken: summary,
    evidence: [],
    fixes: [],
  });
  return {
    page,
    finish: (summary: string) =>
      looks.shift()?.({
        ok: true,
        diagnosis: {
          id: 'd1',
          takenAt: Date.now(),
          findings: [finding(summary)],
          evidence: [],
          proposals: [],
          gaps: [],
        },
      }),
    handlers: {
      'doctor:check': ask('doctor:check'),
      'doctor:checkUnderWay': ask('doctor:checkUnderWay'),
      'doctor:pendingCheck': ask('doctor:pendingCheck'),
    } as StartOptions['handlers'],
  };
}

const toggle = () => screen.getByRole('switch', { name: 'Let tasks check this PC' });

describe('PC doctor page', () => {
  it('is off at a fresh install, and says in plain words what it reads, what it asks, how it checks and what it never touches', async () => {
    const { h } = await mount();
    expect(toggle()).not.toBeChecked();
    expect(screen.getByRole('heading', { level: 1, name: 'PC doctor' })).toBeInTheDocument();
    for (const title of [
      'What it reads',
      'What it asks first',
      'How it checks',
      'What it never touches',
      'Where what it finds goes',
    ]) {
      expect(screen.getByText(title)).toBeInTheDocument();
    }
    // The page does not promise what the doctor does not do: it says that it does not read files, the screen, the names of networks or what is typed,
    // and it says that the connection is something that it reads.
    expect(
      screen.getByText(
        /does not read your files, your screen, your browsing, the name of your network, your addresses or anything that you type/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/how this PC is connected to the network/)).toBeInTheDocument();
    expect(
      screen.getByText(/which programs start when you sign in \(the name of each/),
    ).toBeInTheDocument();
    expect(screen.getByText(/never the command or the path/)).toBeInTheDocument();
    expect(
      screen.getByText(
        /whether each of a short list of about thirty services of Windows is running/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /never what one runs, the account that it runs as or any service that is not on that list/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /says so in plain words from a table inside Beekeeper, and reads nothing of your PC for that/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/cloud it leaves this PC/)).toBeInTheDocument();
    // Nothing is said of a thing that is switched on while it is off.
    expect(screen.queryByText(/Tasks are off, so this does nothing yet/)).toBeNull();
    h.stop();
  });

  it('turns on with one key of one section, and nothing else is changed', async () => {
    const { h } = await mount();
    await userEvent.setup().click(toggle());
    expect(h.inputsOf('settings:update').map(asPatch)).toEqual([{ doctor: { enabled: true } }]);
    expect(h.main.view.doctor.enabled).toBe(true);
    expect(toggle()).toBeChecked();
    h.stop();
  });

  it('turns off the same way', async () => {
    const { h } = await mount((view) => {
      view.doctor.enabled = true;
      view.ai.agentEnabled = true;
      view.ai.llmProviders = [TOOL_MODEL];
    });
    expect(toggle()).toBeChecked();
    await userEvent.setup().click(toggle());
    expect(h.inputsOf('settings:update').map(asPatch)).toEqual([{ doctor: { enabled: false } }]);
    h.stop();
  });

  describe('the internet checks', () => {
    const internet = () =>
      screen.getByRole('switch', { name: 'Let the check test the internet too' });

    it('are not offered while the doctor is off, and say nothing of themselves', async () => {
      const { h } = await mount();
      expect(
        screen.queryByRole('switch', { name: 'Let the check test the internet too' }),
      ).toBeNull();
      h.stop();
    });

    it('are off when the doctor is turned on, and are one key of the same section when they are turned on', async () => {
      const { h } = await mount((view) => {
        view.doctor.enabled = true;
      });
      expect(internet()).not.toBeChecked();
      await userEvent.setup().click(internet());
      expect(h.inputsOf('settings:update').map(asPatch)).toEqual([
        { doctor: { internetChecks: true } },
      ]);
      expect(h.main.view.doctor.internetChecks).toBe(true);
      expect(internet()).toBeChecked();
      expect(h.main.view.doctor.enabled).toBe(true);
      h.stop();
    });

    it('turn off the same way, and say what they would ask before they are turned on: the router, one Microsoft address, nothing of yours', async () => {
      const { h } = await mount((view) => {
        view.doctor.enabled = true;
        view.doctor.internetChecks = true;
      });
      expect(internet()).toBeChecked();
      // The address is said where the switch is, and among what the doctor asks, and nowhere else.
      expect(screen.getAllByText(/www\.msftconnecttest\.com/)).toHaveLength(2);
      expect(screen.getByText(/nothing of yours is sent/i)).toBeInTheDocument();
      await userEvent.setup().click(internet());
      expect(h.inputsOf('settings:update').map(asPatch)).toEqual([
        { doctor: { internetChecks: false } },
      ]);
      h.stop();
    });

    it('are said on the page among what the doctor asks, as nothing unless they are on', async () => {
      const { h } = await mount();
      expect(screen.getByText('What it asks on the internet')).toBeInTheDocument();
      expect(screen.getByText(/Nothing, unless you switch on/)).toBeInTheDocument();
      h.stop();
    });
  });

  it('says that it does nothing while tasks are off, with the way to turn them on', async () => {
    const { h } = await mount((view) => {
      view.doctor.enabled = true;
      view.ai.agentEnabled = false;
    });
    expect(screen.getByText(/Tasks are off, so this does nothing yet/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Open AI' }));
    expect(h.controller.store.getState().section).toBe('ai');
    h.stop();
  });

  it('says that there is no model to plan with when tasks are on and no model can use tools', async () => {
    const { h } = await mount((view) => {
      view.doctor.enabled = true;
      view.ai.agentEnabled = true;
      view.ai.llmProviders = [];
    });
    expect(screen.getByText(/No model that can use tools is switched on/)).toBeInTheDocument();
    expect(screen.queryByText(/Tasks are off/)).toBeNull();
    h.stop();
  });

  it('says nothing of tasks or of models when all is in order, and the doctor is on', async () => {
    const { h } = await mount((view) => {
      view.doctor.enabled = true;
      view.ai.agentEnabled = true;
      view.ai.llmProviders = [TOOL_MODEL];
    });
    expect(screen.queryByText(/Tasks are off/)).toBeNull();
    expect(screen.queryByText(/No model that can use tools/)).toBeNull();
    expect(screen.queryByText(/Guardian is set to Never/)).toBeNull();
    expect(screen.queryByText(/Read-only mode is on/)).toBeNull();
    h.stop();
  });

  it('says that a task cannot look at the PC when Guardian is set to Never for what runs on it, and goes to Guardian', async () => {
    const { h } = await mount((view) => {
      view.doctor.enabled = true;
      view.ai.agentEnabled = true;
      view.ai.llmProviders = [TOOL_MODEL];
      view.guardian.diagnosticsAccess = 'deny';
    });
    expect(
      screen.getByText(/Guardian is set to Never for “What runs on this PC”/),
    ).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Open Guardian' }));
    expect(h.controller.store.getState().section).toBe('guardian');
    h.stop();
  });

  it('says that nothing will be closed when read-only mode is on, or when Guardian only suggests', async () => {
    const readOnly = await mount((view) => {
      view.doctor.enabled = true;
      view.ai.agentEnabled = true;
      view.ai.llmProviders = [TOOL_MODEL];
      view.guardian.readOnly = true;
    });
    expect(screen.getByText(/Read-only mode is on in Guardian/)).toBeInTheDocument();
    expect(screen.getByText(/it will not\s+close anything for you/)).toBeInTheDocument();
    readOnly.h.stop();
    readOnly.unmount();

    const suggest = await mount((view) => {
      view.doctor.enabled = true;
      view.ai.agentEnabled = true;
      view.ai.llmProviders = [TOOL_MODEL];
      view.guardian.autonomy = 'suggest';
    });
    expect(screen.getByText(/“Suggest only” is on in Guardian/)).toBeInTheDocument();
    suggest.h.stop();
  });

  it('shows none of these notices while it is off, whatever else is set', async () => {
    const { h } = await mount((view) => {
      view.doctor.enabled = false;
      view.ai.agentEnabled = false;
      view.guardian.diagnosticsAccess = 'deny';
      view.guardian.readOnly = true;
    });
    for (const text of [/Tasks are off/, /Guardian is set to Never/, /Read-only mode is on/]) {
      expect(screen.queryByText(text)).toBeNull();
    }
    h.stop();
  });

  it('turns the notices on and off with one switch that sets both keys, and is offered only while the doctor is on', async () => {
    const off = await mount();
    expect(
      screen.queryByRole('switch', { name: 'Tell me when something needs attention' }),
    ).toBeNull();
    off.h.stop();
    off.unmount();

    const { h } = await mount((view) => {
      view.doctor.enabled = true;
    });
    const notices = screen.getByRole('switch', { name: 'Tell me when something needs attention' });
    expect(notices).not.toBeChecked();
    await userEvent.setup().click(notices);
    expect(h.inputsOf('settings:update').map(asPatch)).toEqual([
      { doctor: { monitor: true, notify: true } },
    ]);
    h.stop();
  });

  it('keeps a history only when it is turned on, with one key, and says for how long and that turning it off deletes it', async () => {
    const off = await mount();
    const name = 'Keep a history of how busy this PC is';
    expect(screen.queryByRole('switch', { name })).toBeNull();
    off.h.stop();
    off.unmount();

    const { h } = await mount((view) => {
      view.doctor.enabled = true;
      view.doctor.historyDays = 3;
    });
    const history = screen.getByRole('switch', { name });
    expect(history).not.toBeChecked();
    expect(screen.getByText(/for 3 days\. .*deletes the history/)).toBeInTheDocument();
    await userEvent.setup().click(history);
    expect(h.inputsOf('settings:update').map(asPatch)).toEqual([{ doctor: { history: true } }]);
    h.stop();
  });

  // c-ui 123422 F1: a history that could not be deleted is said, also with the doctor off, and can be tried again.
  it('says when the history of the figures could not be deleted, and tries again when asked', async () => {
    let left = true;
    const { h } = await mount(undefined, {
      handlers: {
        'doctor:history': () => ({ left }),
        'doctor:removeHistory': () => {
          left = false;
          return { ok: true };
        },
      },
    });
    const again = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getByText(/could not be deleted/)).toBeInTheDocument();
    await userEvent.setup().click(again);
    await waitFor(() => expect(screen.queryByText(/could not be deleted/)).toBeNull());
    expect(h.inputsOf('doctor:removeHistory')).toHaveLength(1);
    h.stop();
  });

  // c-ui 173820 F2: a deletion that fails is said to a screen reader too.
  it('announces that a history switched off could not be deleted', async () => {
    let left = false;
    const { h } = await mount(
      (view) => {
        view.doctor.enabled = true;
        view.doctor.history = true;
      },
      { handlers: { 'doctor:history': () => ({ left }) } },
    );
    await userEvent
      .setup()
      .click(screen.getByRole('switch', { name: 'Keep a history of how busy this PC is' }));
    left = true;
    h.emit('doctor:memoryChanged', {});
    await waitFor(() =>
      expect(screen.getAllByRole('status').map((node) => node.textContent)).toContain(
        'Deleting the history did not finish.',
      ),
    );
    h.stop();
  });

  describe('what the doctor remembers', () => {
    const on = (view: View) => {
      view.doctor.enabled = true;
      view.doctor.remember = true;
    };

    it('turns on with one key, and nothing is shown while it is off and nothing is kept', async () => {
      const { h } = await mount(
        (view) => {
          view.doctor.enabled = true;
        },
        { handlers: { 'doctor:memory': () => ({ state: 'off', problems: [], helped: [] }) } },
      );
      expect(screen.queryByText('What the doctor remembers')).toBeNull();
      await userEvent
        .setup()
        .click(screen.getByRole('switch', { name: 'Remember what the doctor finds' }));
      expect(h.inputsOf('settings:update').map(asPatch)).toEqual([{ doctor: { remember: true } }]);
      h.stop();
    });

    it('lists the kinds of problem with their days and the fix that helped, and forgets them only after a second click', async () => {
      let kept = [{ label: 'Memory almost full', days: 3, lastDay: '2026-12-21' }];
      let helped = [
        { label: 'Memory almost full', program: 'chrome', forced: false, day: '2026-12-21' },
      ];
      const { h } = await mount(on, {
        handlers: {
          'doctor:memory': () => ({ state: 'ready', problems: kept, helped }),
          'doctor:forgetMemory': () => {
            kept = [];
            helped = [];
            return { ok: true };
          },
        },
      });
      expect(await screen.findByText('Memory almost full')).toBeInTheDocument();
      expect(screen.getByText('Found on 3 days, last on 2026-12-21.')).toBeInTheDocument();
      expect(
        screen.getByText('It got better after chrome was closed, on 2026-12-21.'),
      ).toBeInTheDocument();
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Forget' }));
      expect(h.inputsOf('doctor:forgetMemory')).toEqual([]);
      await user.click(screen.getByRole('button', { name: 'Yes, forget it' }));
      expect(await screen.findByText('Nothing yet')).toBeInTheDocument();
      h.stop();
    });

    // c-ui 173820 F4: what cannot be read is deleted when it is forgotten, and no copy is put aside.
    it('says that what cannot be read is deleted by forgetting it', async () => {
      const { h } = await mount(on, {
        handlers: {
          'doctor:memory': () => ({ state: 'unreadable', problems: [], helped: [] }),
        },
      });
      expect(await screen.findByText(/deletes it for good/)).toBeInTheDocument();
      expect(screen.queryByText(/aside/)).toBeNull();
      h.stop();
    });

    // c-adv 100525 F5, c-cor 094732 F5, c-wire 095747 F1, c-ui 100918 F1: the page stayed as it was.
    it('hides the list the moment a private session begins, and asks again when it ends or what is kept changes', async () => {
      let secret = false;
      let program = 'OldBrowser';
      const { h } = await mount(on, {
        handlers: {
          'doctor:memory': () =>
            secret
              ? { state: 'private', problems: [], helped: [] }
              : {
                  state: 'ready',
                  problems: [],
                  helped: [
                    { label: 'Memory almost full', program, forced: false, day: '2026-12-21' },
                  ],
                },
        },
      });
      expect(await screen.findByText(/after OldBrowser was closed/)).toBeInTheDocument();

      secret = true;
      h.emit('guardian:state', { privateSession: true });
      // Gone at once; the notice is waited for while the group of the page fades in.
      expect(screen.queryByText(/OldBrowser/)).toBeNull();
      await waitFor(() =>
        expect(screen.getByText(/Nothing is shown or noted in a private session/)).toBeVisible(),
      );

      secret = false;
      h.emit('guardian:state', { privateSession: false });
      expect(await screen.findByText(/after OldBrowser was closed/)).toBeInTheDocument();

      program = 'Chatter';
      h.emit('doctor:memoryChanged', {});
      expect(await screen.findByText(/after Chatter was closed/)).toBeInTheDocument();
      h.stop();
    });
  });

  describe('the health of this PC', () => {
    const on = (view: View) => {
      view.doctor.enabled = true;
    };

    it('is not there, and nothing is asked, while the doctor is off', async () => {
      const { h } = await mount();
      expect(screen.queryByText('Health now')).toBeNull();
      expect(h.inputsOf('doctor:live')).toEqual([]);
      h.stop();
    });

    it('shows the figures while the doctor is on, and what a check found when it is asked for', async () => {
      const { h } = await mount(on, {
        handlers: {
          'doctor:check': () => ({
            ok: true,
            takenAt: Date.now(),
            headline: 'I found a problem',
            findings: [
              { severity: 'problem', title: 'Memory is almost full', summary: '96% is in use.' },
            ],
            figures: [{ label: 'Memory in use', value: '96%' }],
            unread: ['your drives (it failed)'],
          }),
        },
      });
      expect(await screen.findByText('17%')).toBeInTheDocument();
      expect(screen.getByText('75% (12.0 GB of 16.0 GB)')).toBeInTheDocument();
      expect(screen.getByText('40.0 GB free of 200 GB')).toBeInTheDocument();
      expect(screen.getByText('3 days 2 hr')).toBeInTheDocument();
      expect(h.inputsOf('doctor:check')).toEqual([]);

      await userEvent.setup().click(screen.getByRole('button', { name: 'Check now' }));
      expect(await screen.findByText(/Problem: Memory is almost full/)).toBeInTheDocument();
      expect(screen.getByText('96%')).toBeInTheDocument();
      expect(screen.getByText(/Could not read: your drives/)).toBeInTheDocument();
      h.stop();
    });

    it('says why, and shows nothing that was found before, when nothing may be shown', async () => {
      const { h } = await mount(on, {
        handlers: {
          'doctor:live': () => ({ ok: false, reason: 'not-allowed' }),
          'doctor:check': () => ({ ok: false, reason: 'not-allowed' }),
        },
      });
      expect(await screen.findByText(/so nothing is read/)).toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Check now' }));
      expect(screen.getAllByText(/so nothing is read/)).toHaveLength(1);
      h.stop();
    });

    // c-sec 141535 F2, c-adv 144934 F3: what a check found may hold what kept happening and what was remembered; it goes with them, and an answer on its way does too.
    it('lets go of what a check found when a private session begins or ends, also while it is under way', async () => {
      let answers: Array<(value: unknown) => void> = [];
      const found = {
        ok: true,
        takenAt: Date.now(),
        headline: '1 warning or note',
        findings: [
          {
            severity: 'warning',
            title: 'Memory is often almost full',
            summary: 'Over 6 hours that Beekeeper watched.',
          },
        ],
        figures: [],
        unread: [],
      };
      const { h } = await mount(on, {
        handlers: {
          'doctor:check': () => new Promise((resolve) => answers.push(resolve as never)),
        },
      });
      const user = userEvent.setup();
      const check = () => screen.getByRole('button', { name: /Check now|Checking/ });

      await user.click(check());
      answers.shift()?.(found);
      expect(await screen.findByText(/6 hours that Beekeeper watched/)).toBeInTheDocument();
      h.emit('guardian:state', { privateSession: true });
      expect(screen.queryByText(/6 hours that Beekeeper watched/)).toBeNull();

      await user.click(check());
      h.emit('guardian:state', { privateSession: false });
      h.emit('guardian:state', { privateSession: true });
      answers.shift()?.(found);
      await waitFor(() => expect(check()).toHaveTextContent('Check now'));
      expect(screen.queryByText(/6 hours that Beekeeper watched/)).toBeNull();

      // c-cor 003640 F1: what was checked in the private session goes when it ends, an answer that is on its way too.
      await user.click(check());
      answers.shift()?.(found);
      expect(await screen.findByText(/6 hours that Beekeeper watched/)).toBeInTheDocument();
      h.emit('guardian:state', { privateSession: false });
      expect(screen.queryByText(/6 hours that Beekeeper watched/)).toBeNull();
      h.emit('guardian:state', { privateSession: true });
      await user.click(check());
      h.emit('guardian:state', { privateSession: false });
      answers.shift()?.(found);
      await waitFor(() => expect(check()).toHaveTextContent('Check now'));
      expect(screen.queryByText(/6 hours that Beekeeper watched/)).toBeNull();
      answers = [];
      h.stop();
    });

    // The answer that a page is given back after a private session began or ended is not taken either.
    it('takes nothing from before a private session of what the page is given back', async () => {
      let answer: (value: unknown) => void = () => undefined;
      const { h } = await mount(on, {
        handlers: {
          'doctor:pendingCheck': () => new Promise((resolve) => (answer = resolve as never)),
        },
      });
      await waitFor(() => expect(h.inputsOf('doctor:pendingCheck')).toHaveLength(1));
      h.emit('guardian:state', { privateSession: true });
      await act(async () => {
        answer({
          ok: true,
          takenAt: Date.now(),
          headline: '1 warning or note',
          findings: [{ severity: 'warning', title: 'Memory', summary: 'From before.' }],
          figures: [],
          unread: [],
        });
        await new Promise(setImmediate);
      });
      expect(screen.queryByText(/From before/)).toBeNull();
      h.stop();
    });

    // c-cor 192159 F1: switching the history off and on again does not bring back what a check found with it.
    it('lets go of what a check found when the history is switched off and on again', async () => {
      const main = mainCheck();
      const { h } = await mount(
        (view) => {
          view.doctor.enabled = true;
          view.doctor.history = true;
        },
        { handlers: main.handlers },
      );
      const user = userEvent.setup();
      // A switch turns, and the main process lets go of what a check under way holds, as app.ts tells it to.
      const turn = async () => {
        await user.click(
          screen.getByRole('switch', { name: 'Keep a history of how busy this PC is' }),
        );
        main.page.letGo();
      };
      const check = () => screen.getByRole('button', { name: /Check now|Checking/ });

      await user.click(check());
      main.finish('Often full, watched.');
      // What was found is a title, with the words about it behind a closed "More".
      expect(await screen.findByText(/Often full, watched/)).not.toBeVisible();
      await turn();
      await turn();
      expect(screen.queryByText(/Often full, watched/)).toBeNull();

      // Also an answer that was on its way while the switch turned.
      await user.click(check());
      await turn();
      await turn();
      // The main process runs one check at a time: the button stays busy until that one ends, and asks for no second one (c-cor 200833 F1).
      await waitFor(() => expect(check()).toBeDisabled());
      expect(check()).toHaveTextContent('Checking…');
      await user.click(check());
      expect(h.inputsOf('doctor:check')).toHaveLength(2);
      main.finish('Often full, watched.');
      await waitFor(() => expect(check()).toHaveTextContent('Check now'));
      expect(check()).toBeEnabled();
      expect(screen.queryByText(/Often full, watched/)).toBeNull();
      h.stop();
    });

    it('lets go of what a check found when the memory is forgotten', async () => {
      const { h } = await mount(
        (view) => {
          view.doctor.enabled = true;
          view.doctor.remember = true;
        },
        {
          handlers: {
            'doctor:memory': () => ({
              state: 'ready',
              problems: [{ label: 'Memory almost full', days: 2, lastDay: '2026-12-21' }],
              helped: [],
            }),
            'doctor:forgetMemory': () => ({ ok: true }),
            'doctor:check': () => ({
              ok: true,
              takenAt: Date.now(),
              headline: '1 warning or note',
              findings: [{ severity: 'warning', title: 'Memory', summary: 'Before, chrome.' }],
              figures: [],
              unread: [],
            }),
          },
        },
      );
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Check now' }));
      expect(await screen.findByText(/Before, chrome/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Forget' }));
      await user.click(screen.getByRole('button', { name: 'Yes, forget it' }));
      await waitFor(() => expect(screen.queryByText(/Before, chrome/)).toBeNull());
      h.stop();
    });

    // c-adv 202553 F2: turned off and on again before the page draws, a switch leaves no trace in what is drawn, though what it deletes is gone.
    it.each(['history', 'remember', 'enabled'] as const)(
      'lets go of what a check found when %s is turned off and on again at once',
      async (key) => {
        const all = (view: View): void => {
          view.doctor.enabled = true;
          view.doctor.history = true;
          view.doctor.remember = true;
        };
        const { h } = await mount(all, {
          handlers: {
            'doctor:check': () => ({
              ok: true,
              takenAt: Date.now(),
              headline: '1 warning or note',
              findings: [{ severity: 'warning', title: 'Memory', summary: 'Before the switch.' }],
              figures: [],
              unread: [],
            }),
          },
        });
        await userEvent.setup().click(screen.getByRole('button', { name: 'Check now' }));
        expect(await screen.findByText(/Before the switch/)).toBeInTheDocument();
        const view = makeView(all);
        act(() => {
          h.emit('settings:changed', { ...view, doctor: { ...view.doctor, [key]: false } });
          h.emit('settings:changed', view);
        });
        expect(screen.queryByText(/Before the switch/)).toBeNull();
        h.stop();
      },
    );

    // PRIVACY says that Never drops a check: it must not come back when the permission does.
    it('lets go of what a check found when what runs on this PC is set to Never, also after it is allowed again', async () => {
      const { h } = await mount(on, {
        handlers: {
          'doctor:check': () => ({
            ok: true,
            takenAt: Date.now(),
            headline: '1 warning or note',
            findings: [{ severity: 'warning', title: 'Memory', summary: 'Before Never.' }],
            figures: [],
            unread: [],
          }),
        },
      });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Check now' }));
      expect(await screen.findByText(/Before Never/)).toBeInTheDocument();
      const view = makeView(on);
      act(() =>
        h.emit('settings:changed', {
          ...view,
          guardian: { ...view.guardian, diagnosticsAccess: 'deny' },
        }),
      );
      act(() => h.emit('settings:changed', view));
      expect(screen.queryByText(/Before Never/)).toBeNull();
      h.stop();
    });

    // c-wire 211304 F2, c-cor 215416 F1: leaving the page does not end the check in the main process, so the page that comes back waits for it and shows what it found.
    it('stays busy with a check under way when the page is left and opened again, and shows what it found', async () => {
      const main = mainCheck();
      const { h, unmount } = await mount(on, { handlers: main.handlers });
      const user = userEvent.setup();
      const check = () => screen.getByRole('button', { name: /Check now|Checking/ });
      await user.click(check());
      unmount();
      renderWithController(<DoctorSection />, h.controller);

      await waitFor(() => expect(check()).toBeDisabled());
      expect(check()).toHaveTextContent('Checking…');
      expect(h.inputsOf('doctor:check')).toHaveLength(1);
      main.finish('Still full after all.');
      expect(await screen.findByText(/Still full after all/)).toBeInTheDocument();
      expect(check()).toBeEnabled();
      h.stop();
    });

    // c-ui 000740 F1: the page does not show a check for longer than the half hour that it says it is kept, one given back to it too.
    it('drops what a check found from the open page when the half hour is over', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const main = mainCheck();
        const { h, unmount } = await mount(on, { handlers: main.handlers });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        await user.click(screen.getByRole('button', { name: 'Check now' }));
        main.finish('Found before the half hour.');
        expect(await screen.findByText(/Found before the half hour/)).toBeInTheDocument();
        await act(() => vi.advanceTimersByTimeAsync(29 * 60_000));
        unmount();
        renderWithController(<DoctorSection />, h.controller);
        expect(await screen.findByText(/Found before the half hour/)).toBeInTheDocument();
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(screen.queryByText(/Found before the half hour/)).toBeNull();
        h.stop();
      } finally {
        vi.useRealTimers();
      }
    });

    // c-cor 225536 F1: a check that ends while its page is closed is still shown when the page comes back.
    it('shows what a check found when the page comes back after it ended', async () => {
      const main = mainCheck();
      const { h, unmount } = await mount(on, { handlers: main.handlers });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Check now' }));
      unmount();
      await act(async () => {
        main.finish('Found while away.');
        await new Promise(setImmediate);
      });
      renderWithController(<DoctorSection />, h.controller);
      expect(await screen.findByText(/Found while away/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Check now' })).toBeEnabled();
      h.stop();
    });

    // c-cor 234035 F1: a click made before the page knew of the check under way is answered "busy", and waits for that one instead.
    it('shows what the check under way finds to a click made before the page knew of it', async () => {
      const main = mainCheck();
      const { h, unmount } = await mount(on, { handlers: main.handlers });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Check now' }));
      unmount();
      renderWithController(<DoctorSection />, h.controller);
      fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
      await act(async () => {
        await new Promise(setImmediate);
      });
      main.finish('Found despite the click.');
      expect(await screen.findByText(/Found despite the click/)).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Check now' })).toBeEnabled());
      expect(screen.queryByText('A check is already running.')).toBeNull();
      h.stop();
    });

    // c-adv 221155 F2: a closed window forgets everything, so the one that is opened later asks the main process.
    it('stays busy with a check that a window which was closed asked for, and shows what it found', async () => {
      const main = mainCheck();
      const first = await mount(on, { handlers: main.handlers });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Check now' }));
      first.unmount();
      first.h.stop();

      const second = await mount(on, { handlers: main.handlers });
      const check = () => screen.getByRole('button', { name: /Check now|Checking/ });
      await waitFor(() => expect(check()).toBeDisabled());
      main.finish('Found for the next window.');
      expect(await screen.findByText(/Found for the next window/)).toBeInTheDocument();
      expect(check()).toBeEnabled();
      second.h.stop();
    });

    it('announces what came of a check, also when it failed', async () => {
      const { h } = await mount(on, {
        handlers: { 'doctor:check': () => ({ ok: false, reason: 'failed' }) },
      });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Check now' }));

      await waitFor(() =>
        expect(screen.getAllByRole('status').map((node) => node.textContent)).toContain(
          'Your PC could not be read just now.',
        ),
      );
      h.stop();
    });
  });
});

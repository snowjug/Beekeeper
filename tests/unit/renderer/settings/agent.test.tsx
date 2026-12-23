import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { LlmProvider } from '@shared/ai/settings';
import type { ProjectFolderChoice } from '@shared/hive/developer/ipc';
import type { PluginApproval, PluginRow } from '@shared/hive/plugins/view';
import { AiSection } from '@renderer/settings/sections/AiSection';
import { applyPatch } from '@renderer/settings/lib/patch';
import {
  hasToolModel,
  minuteOptions,
  stepOptions,
  wholeNumber,
} from '@renderer/settings/lib/agent';
import {
  asPatch,
  clearToasts,
  makeView,
  renderWithController,
  startController,
  type Harness,
} from './support';

afterEach(clearToasts);

const OLLAMA: LlmProvider = {
  id: 'ollama',
  label: 'Ollama',
  baseUrl: 'http://localhost:11434/v1',
  model: 'llama3.2',
  tier: 'fast',
  tools: true,
  vision: false,
  price: null,
  enabled: true,
};

type View = Parameters<NonNullable<Parameters<typeof makeView>[0]>>[0];

const withAi =
  (patch: Partial<View['ai']>) =>
  (view: View): void => {
    Object.assign(view.ai, patch);
  };

async function mount(configure: (view: View) => void = withAi({ llmProviders: [OLLAMA] })) {
  const h = await startController({ view: makeView(configure) });
  const ui = renderWithController(<AiSection />, h.controller);
  return { h, ...ui };
}

const card = (): HTMLElement => screen.getByRole('group', { name: 'Tasks with several steps' });

describe('Tasks with several steps: when the card is there', () => {
  it('is not shown while there is no model to plan with', async () => {
    const { h } = await mount(withAi({}));
    expect(screen.queryByRole('group', { name: 'Tasks with several steps' })).toBeNull();
    h.stop();
  });

  it('is shown once a model was added, off, with the default limits, and says Guardian still decides', async () => {
    const { h } = await mount();
    const group = within(card());
    expect(group.getByRole('switch', { name: 'Plan tasks' })).not.toBeChecked();
    expect(group.getByRole('combobox', { name: 'Most steps in a task' })).toHaveValue('24');
    expect(group.getByRole('combobox', { name: 'Most time for a task' })).toHaveValue('10');
    expect(group.getByText(/Every step still goes through Guardian/)).toBeInTheDocument();
    expect(group.getByText(/It never sends an e-mail/)).toBeInTheDocument();
    h.stop();
  });
});

describe('Plan tasks', () => {
  it('is saved as that setting alone when it is switched on, and again when it is switched off', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    const toggle = within(card()).getByRole('switch', { name: 'Plan tasks' });

    await user.click(toggle);
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { agentEnabled: true } }]),
    );
    expect(toggle).toBeChecked();

    await user.click(toggle);
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(2));
    expect(h.inputsOf('settings:update')[1]).toEqual({ ai: { agentEnabled: false } });
    h.stop();
  });

  it('shows what is saved', async () => {
    const { h } = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: true }));
    expect(within(card()).getByRole('switch', { name: 'Plan tasks' })).toBeChecked();
    h.stop();
  });

  it('warns, when it is on, that no model that can use tools is switched on', async () => {
    const without = await mount(
      withAi({ llmProviders: [{ ...OLLAMA, tools: false }], agentEnabled: true }),
    );
    expect(
      within(card()).getByText(/No model that can use tools is switched on/),
    ).toBeInTheDocument();
    without.h.stop();
  });

  it('does not warn when a model can use tools, when it is off, or when Azure is on', async () => {
    const fine = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: true }));
    expect(within(card()).queryByText(/No model that can use tools/)).toBeNull();
    fine.h.stop();
    fine.unmount();

    const off = await mount(withAi({ llmProviders: [{ ...OLLAMA, tools: false }] }));
    expect(within(card()).queryByText(/No model that can use tools/)).toBeNull();
    off.h.stop();
    off.unmount();

    const azure = await mount(withAi({ useAzureOpenAi: true, agentEnabled: true }));
    expect(within(card()).queryByText(/No model that can use tools/)).toBeNull();
    azure.h.stop();
  });
});

describe('Let bees help', () => {
  it('is not offered while tasks are not planned, and is off, with its own words, once they are', async () => {
    const before = await mount();
    expect(within(card()).queryByRole('switch', { name: 'Let bees help' })).toBeNull();
    before.h.stop();
    before.unmount();

    const { h } = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: true }));
    const toggle = within(card()).getByRole('switch', { name: 'Let bees help' });
    expect(toggle).not.toBeChecked();
    expect(within(card()).getByText(/Each bee has only the tools of its job/)).toBeInTheDocument();
    h.stop();
  });

  it('is saved as that setting alone when it is switched on, and again when it is switched off', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: true }));
    const toggle = within(card()).getByRole('switch', { name: 'Let bees help' });

    await user.click(toggle);
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { agentTeamEnabled: true } }]),
    );
    expect(toggle).toBeChecked();

    await user.click(toggle);
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(2));
    expect(h.inputsOf('settings:update')[1]).toEqual({ ai: { agentTeamEnabled: false } });
    h.stop();
  });

  it('can always be switched off, and says that it does nothing without planned tasks', async () => {
    const { h } = await mount(
      withAi({ llmProviders: [OLLAMA], agentEnabled: false, agentTeamEnabled: true }),
    );
    expect(within(card()).getByRole('switch', { name: 'Let bees help' })).toBeChecked();
    expect(within(card()).getByText(/switch on “Plan tasks” too/)).toBeInTheDocument();
    h.stop();
  });
});

describe('Let tasks read web pages', () => {
  it('is not offered while tasks are not planned, and is off, with what it does and what it sends, once they are', async () => {
    const before = await mount();
    expect(within(card()).queryByRole('switch', { name: 'Let tasks read web pages' })).toBeNull();
    before.h.stop();
    before.unmount();

    const { h } = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: true }));
    const toggle = within(card()).getByRole('switch', { name: 'Let tasks read web pages' });
    expect(toggle).not.toBeChecked();
    expect(within(card()).getByText(/with the whole address in the question/)).toBeInTheDocument();
    expect(within(card()).getByText(/The address is sent to the site/)).toBeInTheDocument();
    h.stop();
  });

  it('is saved as that setting alone when it is switched on, and again when it is switched off', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: true }));
    const toggle = within(card()).getByRole('switch', { name: 'Let tasks read web pages' });

    await user.click(toggle);
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { agentReadPages: true } }]),
    );
    expect(toggle).toBeChecked();

    await user.click(toggle);
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(2));
    expect(h.inputsOf('settings:update')[1]).toEqual({ ai: { agentReadPages: false } });
    h.stop();
  });

  it('can always be switched off, and says that it does nothing without planned tasks', async () => {
    const { h } = await mount(
      withAi({ llmProviders: [OLLAMA], agentEnabled: false, agentReadPages: true }),
    );
    expect(within(card()).getByRole('switch', { name: 'Let tasks read web pages' })).toBeChecked();
    expect(within(card()).getByText(/switch on “Plan tasks” too/)).toBeInTheDocument();
    h.stop();
  });
});

describe('Let tasks read a project folder', () => {
  const PLANNING = withAi({ llmProviders: [OLLAMA], agentEnabled: true });
  const toggle = (): HTMLElement =>
    within(card()).getByRole('switch', { name: 'Let tasks read a project folder' });
  const button = (name: string): HTMLElement => within(card()).getByRole('button', { name });

  /** The main process answers the folder dialog with `answer`, and tells the page of the settings that it kept, as it does. */
  async function withDialog(answer: ProjectFolderChoice, folder: string) {
    const h: Harness = await startController({
      view: makeView(withAi({ llmProviders: [OLLAMA], agentEnabled: true, agentDeveloper: true })),
      handlers: {
        'developer:chooseFolder': () => {
          if (answer.state === 'chosen') {
            h.main.view = applyPatch(h.main.view, { ai: { developerFolder: folder } });
            h.emit('settings:changed', h.main.view);
          }
          return answer;
        },
      },
    });
    renderWithController(<AiSection />, h.controller);
    return h;
  }

  it('is off, and says what is read, what is not, and where it goes', async () => {
    const { h } = await mount(PLANNING);

    expect(toggle()).not.toBeChecked();
    expect(within(card()).getByText(/Nothing in the folder is changed or run/)).toBeInTheDocument();
    expect(within(card()).getByText(/passwords or keys/)).toBeInTheDocument();
    expect(within(card()).getByText(/goes to the language models that plan/)).toBeInTheDocument();
    expect(within(card()).queryByText('Project folder')).toBeNull();
    h.stop();
  });

  it('is saved as that setting alone, and then asks for the folder, without which nothing is read', async () => {
    const user = userEvent.setup();
    const { h } = await mount(PLANNING);

    await user.click(toggle());

    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { agentDeveloper: true } }]),
    );
    expect(within(card()).getByText(/until then nothing is read/)).toBeInTheDocument();
    expect(within(card()).getByText('No folder is chosen.')).toBeInTheDocument();
    h.stop();
  });

  it('shows the folder that the main process chose, and takes it away when asked', async () => {
    const user = userEvent.setup();
    const h = await withDialog({ state: 'chosen' }, 'C:\\Users\\Ana\\code\\shop');

    await user.click(button('Choose folder'));

    expect(await within(card()).findByText('C:\\Users\\Ana\\code\\shop')).toBeInTheDocument();
    expect(h.inputsOf('developer:chooseFolder')).toEqual([undefined]);
    // The page names no folder: it only takes one away.
    await user.click(button('Remove folder'));
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { developerFolder: '' } }]),
    );
    expect(button('Choose folder')).toBeInTheDocument();
    h.stop();
  });

  it('says why a folder cannot be the project', async () => {
    const user = userEvent.setup();
    const h = await withDialog({ state: 'refused', message: 'That folder is too broad.' }, '');

    await user.click(button('Choose folder'));

    const refusal = await within(card()).findByText('That folder is too broad.');
    // c-ui 090132 F3: the answer to the press is announced.
    expect(refusal.closest('[role="status"]')).not.toBeNull();
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('keeps the card, without a model, while a folder is chosen, so that it can be taken away', async () => {
    const { h } = await mount(withAi({ developerFolder: 'C:\\Users\\Ana\\code\\shop' }));

    expect(button('Remove folder')).toBeInTheDocument();
    h.stop();
  });

  const edits = (): HTMLElement | null =>
    within(card()).queryByRole('switch', { name: 'Let tasks change files of that folder' });

  it('offers changes only with reading on and a folder chosen', async () => {
    const noFolder = await mount(
      withAi({ llmProviders: [OLLAMA], agentEnabled: true, agentDeveloper: true }),
    );
    expect(edits()).toBeNull();
    noFolder.h.stop();
    noFolder.unmount();

    const notReading = await mount(
      withAi({
        llmProviders: [OLLAMA],
        agentEnabled: true,
        developerFolder: 'C:\\Users\\Ana\\code\\shop',
      }),
    );
    expect(edits()).toBeNull();
    notReading.h.stop();
  });

  it('keeps changes off, saves that switch alone, and says that each change is confirmed first', async () => {
    const user = userEvent.setup();
    const { h } = await mount(
      withAi({
        llmProviders: [OLLAMA],
        agentEnabled: true,
        agentDeveloper: true,
        developerFolder: 'C:\\Users\\Ana\\code\\shop',
      }),
    );
    const change = edits() as HTMLElement;

    expect(change).not.toBeChecked();
    expect(within(card()).getByText(/confirmed it in a window of Windows/)).toBeInTheDocument();
    expect(within(card()).getByText(/Nothing in the folder is changed or run/)).toBeInTheDocument();
    await user.click(change);

    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { agentDeveloperEdits: true } }]),
    );
    expect(change).toBeChecked();
    expect(
      within(card()).getByText(/a file is changed only after you confirmed it\./),
    ).toBeInTheDocument();
    expect(within(card()).queryByText(/Nothing in the folder is changed or run/)).toBeNull();
    h.stop();
  });

  // AG-07c: the command is the user's own words; empty, nothing is run.
  it('takes the test command of the folder, says what it means to set one, and saves nothing until it is left', async () => {
    const user = userEvent.setup();
    const { h } = await mount(
      withAi({
        llmProviders: [OLLAMA],
        agentEnabled: true,
        agentDeveloper: true,
        developerFolder: 'C:\\Users\\Ana\\code\\shop',
      }),
    );
    const field = within(card()).getByRole('textbox', { name: 'Test command of the project' });

    expect(field).toHaveValue('');
    expect(
      within(card()).getByText(/It runs the code of the project with your rights/),
    ).toBeInTheDocument();
    await user.type(field, 'npm test');
    expect(h.inputsOf('settings:update')).toEqual([]);
    await user.tab();

    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { developerTestCommand: 'npm test' } }]),
    );
    expect(
      within(card()).getByText(/the test command below is run only after you confirmed it\./),
    ).toBeInTheDocument();
    h.stop();
  });

  // c-ui 190153 F2: a command that was too long to keep emptied the saved one, which switched the tests off with a tick beside it.
  it('refuses a test command that is too long to keep, and keeps the saved one', async () => {
    const user = userEvent.setup();
    const { h } = await mount(
      withAi({
        llmProviders: [OLLAMA],
        agentEnabled: true,
        agentDeveloper: true,
        developerFolder: 'C:\\Users\\Ana\\code\\shop',
        developerTestCommand: 'npm test',
      }),
    );
    const field = within(card()).getByRole('textbox', { name: 'Test command of the project' });

    await user.clear(field);
    await user.click(field);
    await user.paste(`npm test -- ${'x'.repeat(200)}`);
    await user.keyboard('{Enter}');

    expect(within(card()).getByRole('alert')).toHaveTextContent('At most 200 characters.');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });
});

describe('The Guardian Bee', () => {
  it('is off, with the other choices listed, once tasks are planned, and says what it does and what it sends', async () => {
    const { h } = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: true }));
    const pick = within(card()).getByRole('combobox', { name: 'Guardian Bee' });
    expect(pick).toHaveValue('off');
    expect(
      within(pick)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Off (default)', 'Steps that change something that matters', 'Every step']);
    expect(within(card()).getByText(/can only say no/)).toBeInTheDocument();
    expect(within(card()).getByText(/go to the model that you chose/)).toBeInTheDocument();
    h.stop();
  });

  it('is not shown while nothing plans tasks and it is off, and is always there to switch off once it is on', async () => {
    const before = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: false }));
    expect(within(card()).queryByRole('combobox', { name: 'Guardian Bee' })).toBeNull();
    before.h.stop();
    before.unmount();

    const { h } = await mount(
      withAi({ llmProviders: [OLLAMA], agentEnabled: false, guardianReview: 'risky' }),
    );
    expect(within(card()).getByRole('combobox', { name: 'Guardian Bee' })).toHaveValue('risky');
    h.stop();
  });

  it('is saved as that setting alone', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: true }));

    await user.selectOptions(
      within(card()).getByRole('combobox', { name: 'Guardian Bee' }),
      'every',
    );

    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { guardianReview: 'every' } }]),
    );
    h.stop();
  });

  it('offers to be required only once it is on, off to begin with, and saves that as one setting', async () => {
    const user = userEvent.setup();
    const before = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: true }));
    expect(
      within(card()).queryByRole('switch', {
        name: 'Do nothing the Guardian Bee could not look at',
      }),
    ).toBeNull();
    before.h.stop();
    before.unmount();

    const { h } = await mount(
      withAi({ llmProviders: [OLLAMA], agentEnabled: true, guardianReview: 'risky' }),
    );
    const required = within(card()).getByRole('switch', {
      name: 'Do nothing the Guardian Bee could not look at',
    });
    expect(required).not.toBeChecked();

    await user.click(required);

    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { guardianReviewRequired: true } }]),
    );
    expect(required).toBeChecked();
    h.stop();
  });
});

describe('Thinking', () => {
  it('is careful by default, once tasks are planned, with the other choices listed and the three said in words', async () => {
    const { h } = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: true }));
    const pick = within(card()).getByRole('combobox', { name: 'Thinking' });
    expect(pick).toHaveValue('deliberate');
    expect(
      within(pick)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Careful (default)', 'Quick', 'Automatic']);
    expect(within(card()).getByText(/Which language models plan a task first/)).toBeInTheDocument();
    expect(
      within(card()).getByText(/Guardian looks at each step in the same way/),
    ).toBeInTheDocument();
    h.stop();
  });

  it('is not shown while nothing plans tasks and it is as it was, and is always there to change back once it is not', async () => {
    const before = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: false }));
    expect(within(card()).queryByRole('combobox', { name: 'Thinking' })).toBeNull();
    before.h.stop();
    before.unmount();

    const { h } = await mount(
      withAi({ llmProviders: [OLLAMA], agentEnabled: false, agentMode: 'auto' }),
    );
    expect(within(card()).getByRole('combobox', { name: 'Thinking' })).toHaveValue('auto');
    h.stop();
  });

  it('is saved as that setting alone', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OLLAMA], agentEnabled: true }));

    await user.selectOptions(within(card()).getByRole('combobox', { name: 'Thinking' }), 'fast');

    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { agentMode: 'fast' } }]),
    );
    h.stop();
  });
});

describe('The limits of a task', () => {
  it('lists the numbers of steps and minutes, marks the defaults, and saves the pick as one number', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    const steps = within(card()).getByRole('combobox', { name: 'Most steps in a task' });
    expect(
      within(steps)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['6 steps', '12 steps', '24 steps (default)', '40 steps']);

    await user.selectOptions(steps, '12');
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { agentMaxSteps: 12 } }]),
    );

    const minutes = within(card()).getByRole('combobox', { name: 'Most time for a task' });
    expect(
      within(minutes)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['2 minutes', '5 minutes', '10 minutes (default)', '20 minutes', '30 minutes']);
    await user.selectOptions(minutes, '30');
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(2));
    expect(h.inputsOf('settings:update')[1]).toEqual({ ai: { agentMaxMinutes: 30 } });
    h.stop();
  });

  it('keeps a saved number that is not one of the round ones in the list, in its place', async () => {
    const { h } = await mount(
      withAi({ llmProviders: [OLLAMA], agentMaxSteps: 18, agentMaxMinutes: 1 }),
    );
    const steps = within(card()).getByRole('combobox', { name: 'Most steps in a task' });
    expect(steps).toHaveValue('18');
    expect(
      within(steps)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['6 steps', '12 steps', '18 steps', '24 steps (default)', '40 steps']);
    expect(within(card()).getByRole('combobox', { name: 'Most time for a task' })).toHaveValue('1');
    expect(
      within(within(card()).getByRole('combobox', { name: 'Most time for a task' })).getAllByRole(
        'option',
      )[0]?.textContent,
    ).toBe('1 minute');
    h.stop();
  });
});

describe('Let tasks use plug-ins', () => {
  const PLANNING = withAi({ llmProviders: [OLLAMA], agentEnabled: true });
  const ON = withAi({ llmProviders: [OLLAMA], agentEnabled: true, agentPlugins: true });
  const weather = (status: 'new' | 'changed' | 'approved'): PluginRow => ({
    id: 'weather',
    status,
    name: 'Weather',
    description: 'The weather of a town.',
    hosts: ['api.example.org'],
    tools: ['today'],
  });
  const BROKEN: PluginRow = { id: 'broken', status: 'invalid', problem: 'It has no plugin.json.' };

  /** The main process says what is in the folder, and answers an approval with `approval`, after which it says what `after` says. */
  async function withFolder(
    plugins: PluginRow[],
    approval: PluginApproval = { state: 'approved' },
    after: PluginRow[] = plugins,
    configure: (view: View) => void = ON,
  ) {
    let listed = plugins;
    const h = await startController({
      view: makeView(configure),
      handlers: {
        'plugins:list': () => ({ folder: 'C:\\Users\\Ana\\plugins', plugins: listed }),
        'plugins:approve': () => {
          listed = after;
          return approval;
        },
        'plugins:revoke': () => {
          listed = after;
          return undefined;
        },
        'plugins:openFolder': () => undefined,
      },
    });
    renderWithController(<AiSection />, h.controller);
    return h;
  }

  it('is off, asks nothing about the plug-ins while it is, and says that nothing of them runs', async () => {
    const { h } = await mount(PLANNING);

    const toggle = within(card()).getByRole('switch', { name: 'Let tasks use plug-ins' });
    expect(toggle).not.toBeChecked();
    expect(within(card()).getByText(/no program of it runs/)).toBeInTheDocument();
    expect(within(card()).queryByText('Plug-ins folder')).toBeNull();
    expect(h.inputsOf('plugins:list')).toEqual([]);
    h.stop();
  });

  // c-ui 145934 F3: a list that could not be read left nothing on the page to try again with once the toast had gone.
  it('says that the plug-ins could not be read, and reads them again when asked', async () => {
    const user = userEvent.setup();
    let asked = 0;
    const h = await startController({
      view: makeView(ON),
      handlers: {
        'plugins:list': () => {
          asked += 1;
          if (asked === 1) throw new Error('EBUSY');
          return { folder: 'C:\\Users\\Ana\\plugins', plugins: [weather('new')] };
        },
      },
    });
    renderWithController(<AiSection />, h.controller);

    await user.click(await within(card()).findByRole('button', { name: 'Try again' }));

    expect(await within(card()).findByText('Plug-ins folder')).toBeInTheDocument();
    expect(within(card()).queryByText('Beekeeper could not read the plug-ins folder.')).toBeNull();
    h.stop();
  });

  it('lists them when on, and approves one through the main process by the name of its folder alone', async () => {
    const user = userEvent.setup();
    const h = await withFolder([BROKEN, weather('new')], { state: 'approved' }, [
      BROKEN,
      weather('approved'),
    ]);

    expect(await within(card()).findByText('Weather (weather)')).toBeInTheDocument();
    expect(within(card()).getByText(/Not approved yet\..*api\.example\.org/)).toBeInTheDocument();
    expect(within(card()).getByText('Cannot be used: It has no plugin.json.')).toBeInTheDocument();
    expect(within(card()).queryByRole('button', { name: /broken/ })).toBeNull();

    await user.click(within(card()).getByRole('button', { name: 'Approve Weather' }));

    expect(
      await within(card()).findByRole('button', { name: 'Remove the approval of Weather' }),
    ).toBeInTheDocument();
    expect(h.inputsOf('plugins:approve')).toEqual([{ id: 'weather' }]);
    h.stop();
  });

  it('says why one was not approved, and opens the folder', async () => {
    const user = userEvent.setup();
    const h = await withFolder(
      [weather('changed')],
      { state: 'refused', message: 'It was changed while you looked.' },
      [weather('changed')],
    );

    await user.click(await within(card()).findByRole('button', { name: 'Approve Weather' }));
    expect(await within(card()).findByText('It was changed while you looked.')).toBeInTheDocument();

    await user.click(within(card()).getByRole('button', { name: 'Open folder' }));
    await waitFor(() => expect(h.inputsOf('plugins:openFolder')).toEqual([undefined]));
    h.stop();
  });

  // c-cor 144116 F2, c-ui 145934 F1: the planning hint took the place of the refusal, which was far above the row that it was about.
  it('says why beside the plug-in that was refused, announced, also while tasks are not planned', async () => {
    const user = userEvent.setup();
    const h = await withFolder(
      [weather('new')],
      { state: 'refused', message: 'Another window is open.' },
      [weather('new')],
      withAi({ llmProviders: [OLLAMA], agentEnabled: false, agentPlugins: true }),
    );

    await user.click(await within(card()).findByRole('button', { name: 'Approve Weather' }));

    const said = await within(card()).findByText('Another window is open.');
    expect(said.closest('[role="status"]')).not.toBeNull();
    const row = within(card()).getByText('Weather (weather)');
    expect(row.compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    h.stop();
  });

  // c-wire 145740 F1: switching them off was answered before it was on the disk, and nothing was said when it did not get there.
  it('says next to the switch that switching them off did not reach the disk', async () => {
    const user = userEvent.setup();
    const h = await startController({
      view: makeView(ON),
      handlers: {
        'plugins:list': () => ({ folder: 'C:\\Users\\Ana\\plugins', plugins: [] }),
        'settings:update': () => {
          throw new Error(
            "Error invoking remote method 'settings:update': Error: Beekeeper could not save that setting to your disk.",
          );
        },
      },
    });
    renderWithController(<AiSection />, h.controller);

    await user.click(within(card()).getByRole('switch', { name: 'Let tasks use plug-ins' }));

    expect(await within(card()).findByRole('alert')).toHaveTextContent(
      'Beekeeper could not save that setting to your disk.',
    );
    h.stop();
  });

  it('takes an approval back by the name of the folder, and lists them again', async () => {
    const user = userEvent.setup();
    const h = await withFolder([weather('approved')], { state: 'approved' }, [weather('new')]);

    await user.click(
      await within(card()).findByRole('button', { name: 'Remove the approval of Weather' }),
    );

    expect(
      await within(card()).findByRole('button', { name: 'Approve Weather' }),
    ).toBeInTheDocument();
    expect(h.inputsOf('plugins:revoke')).toEqual([{ id: 'weather' }]);
    h.stop();
  });
});

describe('the helpers of the card', () => {
  it('know a model that can use tools from one that cannot', () => {
    expect(hasToolModel({ useAzureOpenAi: false, llmProviders: [] })).toBe(false);
    expect(hasToolModel({ useAzureOpenAi: true, llmProviders: [] })).toBe(true);
    expect(hasToolModel({ useAzureOpenAi: false, llmProviders: [OLLAMA] })).toBe(true);
    expect(
      hasToolModel({ useAzureOpenAi: false, llmProviders: [{ ...OLLAMA, tools: false }] }),
    ).toBe(false);
    expect(
      hasToolModel({ useAzureOpenAi: false, llmProviders: [{ ...OLLAMA, enabled: false }] }),
    ).toBe(false);
  });

  it('turn the text of a select into a whole number, or nothing', () => {
    expect(wholeNumber('24')).toBe(24);
    expect(wholeNumber('2.5')).toBeNull();
    expect(wholeNumber('many')).toBeNull();
    expect(stepOptions(24).map((option) => option.value)).toEqual(['6', '12', '24', '40']);
    expect(minuteOptions(7).map((option) => option.value)).toEqual([
      '2',
      '5',
      '7',
      '10',
      '20',
      '30',
    ]);
  });
});

// c-adv 181305 F2, c-cor 183957 F1: the main process keeps what restricts in memory though the disk refused it, so the row that held the only word that it comes back on went with the new value.
describe('a restriction of the tasks that could not be saved', () => {
  const FOLDER = 'C:\\Users\\Ana\\code\\shop';
  const FAILED = 'Beekeeper could not save that setting to your disk.';
  type User = ReturnType<typeof userEvent.setup>;

  it.each<[string, Partial<View['ai']>, (user: User) => Promise<void>]>([
    [
      'reading web pages',
      { agentReadPages: true },
      (user) => user.click(screen.getByRole('switch', { name: 'Let tasks read web pages' })),
    ],
    [
      'reading the project folder',
      { agentDeveloper: true },
      (user) => user.click(screen.getByRole('switch', { name: 'Let tasks read a project folder' })),
    ],
    [
      'the project folder',
      { developerFolder: FOLDER },
      (user) => user.click(screen.getByRole('button', { name: 'Remove folder' })),
    ],
    [
      'the Guardian Bee',
      { guardianReview: 'every' },
      (user) => user.selectOptions(screen.getByRole('combobox', { name: 'Guardian Bee' }), 'off'),
    ],
    [
      'the plug-ins',
      { agentPlugins: true },
      (user) => user.click(screen.getByRole('switch', { name: 'Let tasks use plug-ins' })),
    ],
  ])(
    'says so where it was made, though nothing else keeps it there: %s',
    async (_what, ai, off) => {
      const user = userEvent.setup();
      let view = makeView(withAi(ai));
      const h = await startController({
        view,
        handlers: {
          'settings:get': () => view,
          'settings:update': (patch) => {
            view = applyPatch(view, asPatch(patch));
            throw new Error(`Error invoking remote method 'settings:update': Error: ${FAILED}`);
          },
          'plugins:list': () => ({ folder: 'C:\\Users\\Ana\\plugins', plugins: [] }),
        },
      });
      renderWithController(<AiSection />, h.controller);

      await off(user);

      expect(await screen.findByText(FAILED)).toBeInTheDocument();
      h.stop();
    },
  );
});

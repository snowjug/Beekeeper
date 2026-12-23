import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_LLM_PROVIDERS, type LlmProvider } from '@shared/ai/settings';
import { AiSection } from '@renderer/settings/sections/AiSection';
import {
  clearToasts,
  makeView,
  renderWithController,
  startController,
  toastTitles,
  type Handlers,
} from './support';

afterEach(clearToasts);

const HINT = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u20221a2b';
const SECRET = 'sk-' + 'x'.repeat(24);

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

const OPENAI: LlmProvider = {
  id: 'openai',
  label: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  tier: 'fast',
  tools: true,
  vision: true,
  price: { inputPerMillion: 0.15, outputPerMillion: 0.6 },
  enabled: true,
};

async function mount(configure?: Parameters<typeof makeView>[0], handlers: Handlers = {}) {
  const h = await startController({ view: makeView(configure), handlers });
  const ui = renderWithController(<AiSection />, h.controller);
  return { h, ...ui };
}

function group(title: string): HTMLElement {
  return screen.getByRole('group', { name: title });
}

const withProviders =
  (...providers: LlmProvider[]) =>
  (view: Parameters<NonNullable<Parameters<typeof makeView>[0]>>[0]): void => {
    view.ai.llmProviders = providers;
  };

describe('Language models: adding', () => {
  // c-docs e18f05a..373a55d F3: an Azure deployment answers too, and is not in this list.
  it('does not say that other questions go to the web search while Azure may answer them', async () => {
    const { h } = await mount((view) => {
      view.ai.openAiEndpoint = 'https://mine.openai.azure.com';
      view.ai.openAiDeployment = 'gpt-4o-mini';
      view.secrets.openAiKey = HINT;
    });
    const models = group('Language models');
    expect(
      within(models).getByText('Without Azure, other questions are searched on the web.'),
    ).toBeInTheDocument();
    h.stop();
  });

  it('starts with no models and the controls to add one', async () => {
    const { h } = await mount();
    const models = group('Language models');
    expect(within(models).getByText('No models added yet')).toBeInTheDocument();
    const kinds = within(models).getByRole('combobox', { name: 'Kind of model to add' });
    expect(
      within(kinds)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Ollama (on this PC)', 'LM Studio (on this PC)', 'OpenAI', 'Another server']);
    expect(within(models).getByRole('button', { name: 'Add model' })).toBeEnabled();
    h.stop();
  });

  it('adds a model from the preset, switched off, as one patch, and shows its card', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(within(group('Language models')).getByRole('button', { name: 'Add model' }));

    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([
        {
          ai: {
            llmProviders: [
              {
                id: 'ollama',
                label: 'Ollama',
                baseUrl: 'http://localhost:11434/v1',
                model: 'llama3.2',
                tier: 'fast',
                tools: true,
                vision: false,
                price: null,
                enabled: false,
              },
            ],
          },
        },
      ]),
    );
    const card = await screen.findByRole('group', { name: 'Ollama' });
    expect(within(card).getByRole('switch', { name: 'Use this model' })).not.toBeChecked();
    expect(within(card).getByText('On this PC')).toBeInTheDocument();
    expect(within(card).getByText(/It is switched off/)).toBeInTheDocument();
    expect(within(group('Language models')).queryByText('No models added yet')).toBeNull();
    h.stop();
  });

  it('uses the name it is given for the label and the id, with the kind that was chosen', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    const models = group('Language models');
    await user.selectOptions(
      within(models).getByRole('combobox', { name: 'Kind of model to add' }),
      'other',
    );
    await user.type(within(models).getByLabelText('Name of the new model (optional)'), 'My Server');
    await user.click(within(models).getByRole('button', { name: 'Add model' }));

    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(1));
    expect(h.inputsOf('settings:update')[0]).toMatchObject({
      ai: {
        llmProviders: [
          {
            id: 'my-server',
            label: 'My Server',
            baseUrl: 'https://example.com/v1',
            model: 'model',
            enabled: false,
          },
        ],
      },
    });
    expect(await screen.findByRole('group', { name: 'My Server' })).toBeInTheDocument();
    h.stop();
  });

  it('gives a second model of the same kind an id of its own, and keeps the first', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders(OLLAMA));
    await user.click(within(group('Language models')).getByRole('button', { name: 'Add model' }));

    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(1));
    const patch = h.inputsOf('settings:update')[0] as { ai: { llmProviders: LlmProvider[] } };
    expect(patch.ai.llmProviders.map((provider) => provider.id)).toEqual(['ollama', 'ollama-2']);
    expect(patch.ai.llmProviders[0]).toEqual(OLLAMA);
    h.stop();
  });

  it('stops at the number of models the settings allow, and says so', async () => {
    const six = Array.from({ length: MAX_LLM_PROVIDERS }, (_, index) => ({
      ...OLLAMA,
      id: `model-${index}`,
      label: `Model ${index}`,
    }));
    const { h } = await mount(withProviders(...six));
    const models = group('Language models');
    expect(within(models).getByRole('button', { name: 'Add model' })).toBeDisabled();
    expect(within(models).getByRole('combobox', { name: 'Kind of model to add' })).toBeDisabled();
    expect(within(models).getByText(/up to 6 models/)).toBeInTheDocument();
    h.stop();
  });
});

describe('Language models: what a card says', () => {
  it('says where the questions go: on this PC, or in the cloud', async () => {
    const { h } = await mount(withProviders(OLLAMA, OPENAI));
    expect(within(group('Ollama')).getByText('On this PC')).toBeInTheDocument();
    expect(within(group('OpenAI')).getByText('In the cloud')).toBeInTheDocument();
    h.stop();
  });

  it('warns that a model in the cloud needs a key, and stops warning once there is one', async () => {
    const without = await mount(withProviders(OPENAI));
    expect(within(group('OpenAI')).getByText(/needs your key/)).toBeInTheDocument();
    without.h.stop();
    without.unmount();

    const withKey = await mount((view) => {
      withProviders(OPENAI)(view);
      view.secrets.llmKeys['openai'] = HINT;
    });
    const card = group('OpenAI');
    expect(within(card).queryByText(/needs your key/)).toBeNull();
    expect(within(card).queryByText(/switched off/)).toBeNull();
    expect(within(card).getByText(HINT)).toBeInTheDocument();
    withKey.h.stop();
  });

  it('needs no key for a model on this PC that is switched on', async () => {
    const { h } = await mount(withProviders(OLLAMA));
    const card = group('Ollama');
    expect(within(card).queryByText(/needs your key/)).toBeNull();
    expect(within(card).queryByText(/switched off/)).toBeNull();
    expect(within(card).getByText(/Only if your server asks for one/)).toBeInTheDocument();
    h.stop();
  });

  it('shows every setting of the model in its fields', async () => {
    const { h } = await mount(withProviders(OPENAI));
    const card = group('OpenAI');
    expect(within(card).getByRole('textbox', { name: 'Name of OpenAI' })).toHaveValue('OpenAI');
    expect(within(card).getByRole('textbox', { name: 'Address of OpenAI' })).toHaveValue(
      'https://api.openai.com/v1',
    );
    expect(within(card).getByRole('textbox', { name: 'Model of OpenAI' })).toHaveValue(
      'gpt-4o-mini',
    );
    expect(within(card).getByRole('combobox', { name: 'What OpenAI is best for' })).toHaveValue(
      'fast',
    );
    expect(within(card).getByRole('switch', { name: 'Can use tools' })).toBeChecked();
    expect(within(card).getByRole('switch', { name: 'Can see pictures' })).toBeChecked();
    expect(within(card).getByRole('textbox', { name: 'Price of OpenAI' })).toHaveValue(
      '0.15 / 0.6',
    );
    h.stop();
  });

  it('says what the tool and picture switches are needed for now: tasks, and the screen, and not a later version', async () => {
    const { h } = await mount(withProviders(OPENAI));
    const card = group('OpenAI');
    expect(
      within(card).getByText(/Needed for tasks with several steps: only a model that can call/),
    ).toBeInTheDocument();
    expect(within(card).queryByText(/later version/i)).toBeNull();
    expect(
      within(card).getByText(
        /Needed to answer questions about what you circle with Circle to Search, and for tasks that use the screen/,
      ),
    ).toBeInTheDocument();
    h.stop();
  });
});

describe('Language models: editing a model', () => {
  it('switches a model on and off with one minimal patch', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders({ ...OLLAMA, enabled: false }));
    await user.click(within(group('Ollama')).getByRole('switch', { name: 'Use this model' }));
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([
        { ai: { llmProviders: [{ ...OLLAMA, enabled: true }] } },
      ]),
    );
    h.stop();
  });

  it('refuses an address a key must not be sent to, with an example, and sends a good one', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders(OLLAMA));
    const address = within(group('Ollama')).getByRole('textbox', { name: 'Address of Ollama' });

    await user.clear(address);
    await user.type(address, 'http://api.example.com/v1');
    await user.tab();
    expect(await screen.findByText(/for example http:\/\/localhost:11434\/v1/)).toBeInTheDocument();
    expect(h.inputsOf('settings:update')).toHaveLength(0);

    await user.clear(address);
    await user.type(address, 'http://127.0.0.1:1234/v1');
    await user.tab();
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([
        { ai: { llmProviders: [{ ...OLLAMA, baseUrl: 'http://127.0.0.1:1234/v1' }] } },
      ]),
    );
    h.stop();
  });

  it('renames a model, and the card takes the new name', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders(OLLAMA));
    const name = within(group('Ollama')).getByRole('textbox', { name: 'Name of Ollama' });
    await user.clear(name);
    await user.type(name, 'Llama at home');
    await user.tab();

    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([
        { ai: { llmProviders: [{ ...OLLAMA, label: 'Llama at home' }] } },
      ]),
    );
    expect(await screen.findByRole('group', { name: 'Llama at home' })).toBeInTheDocument();
    h.stop();
  });

  it('refuses an empty name and a model name with spaces', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders(OLLAMA));
    const card = group('Ollama');
    const name = within(card).getByRole('textbox', { name: 'Name of Ollama' });
    await user.clear(name);
    await user.tab();
    expect(await screen.findByText('Give it a name, up to 60 characters.')).toBeInTheDocument();

    const model = within(card).getByRole('textbox', { name: 'Model of Ollama' });
    await user.clear(model);
    await user.type(model, 'two words');
    await user.tab();
    expect(await screen.findByText(/Use the model name the server knows/)).toBeInTheDocument();
    expect(h.inputsOf('settings:update')).toHaveLength(0);
    h.stop();
  });

  it('changes what a model is best for, and what it can do', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders(OLLAMA));
    const card = group('Ollama');
    await user.selectOptions(
      within(card).getByRole('combobox', { name: 'What Ollama is best for' }),
      'deliberate',
    );
    await user.click(within(card).getByRole('switch', { name: 'Can see pictures' }));
    await user.click(within(card).getByRole('switch', { name: 'Can use tools' }));

    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(3));
    expect(h.inputsOf('settings:update')).toEqual([
      { ai: { llmProviders: [{ ...OLLAMA, tier: 'deliberate' }] } },
      { ai: { llmProviders: [{ ...OLLAMA, tier: 'deliberate', vision: true }] } },
      { ai: { llmProviders: [{ ...OLLAMA, tier: 'deliberate', vision: true, tools: false }] } },
    ]);
    h.stop();
  });

  it('reads a price as two numbers, forgets it when it is emptied, and says how to write it when it is wrong', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders(OLLAMA));
    const price = within(group('Ollama')).getByRole('textbox', { name: 'Price of Ollama' });

    await user.type(price, 'cheap');
    await user.tab();
    expect(await screen.findByText(/for example 0\.15 \/ 0\.60/)).toBeInTheDocument();
    expect(h.inputsOf('settings:update')).toHaveLength(0);

    await user.clear(price);
    await user.type(price, '1.5 / 6');
    await user.tab();
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([
        {
          ai: {
            llmProviders: [{ ...OLLAMA, price: { inputPerMillion: 1.5, outputPerMillion: 6 } }],
          },
        },
      ]),
    );

    await user.clear(price);
    await user.tab();
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(2));
    expect(h.inputsOf('settings:update')[1]).toEqual({
      ai: { llmProviders: [{ ...OLLAMA, price: null }] },
    });
    h.stop();
  });

  it('touches only the model that was edited when there are several', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders(OLLAMA, OPENAI));
    await user.click(within(group('OpenAI')).getByRole('switch', { name: 'Use this model' }));
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(1));
    expect(h.inputsOf('settings:update')[0]).toEqual({
      ai: { llmProviders: [OLLAMA, { ...OPENAI, enabled: false }] },
    });
    h.stop();
  });
});

describe('Language models: the key of a model', () => {
  it('is saved under the name of the model, through the password field, and never shown again', async () => {
    const user = userEvent.setup();
    const { h, container } = await mount(withProviders(OPENAI), {
      'ai:setKey': () =>
        makeView((view) => {
          view.ai.llmProviders = [OPENAI];
          view.secrets.llmKeys['openai'] = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022CRET';
        }),
    });
    const card = group('OpenAI');
    const input = within(card).getByLabelText('API key of OpenAI');
    expect(input).toHaveAttribute('type', 'password');
    await user.type(input, SECRET);
    await user.click(within(card).getByRole('button', { name: 'Save key' }));

    await waitFor(() =>
      expect(h.inputsOf('ai:setKey')).toEqual([{ name: 'llm:openai', value: SECRET }]),
    );
    await waitFor(() => expect(within(card).queryByLabelText('API key of OpenAI')).toBeNull());
    expect(
      within(card).getByText('\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022CRET'),
    ).toBeInTheDocument();
    expect(container.innerHTML).not.toContain(SECRET);
    expect(JSON.stringify(h.controller.store.getState())).not.toContain(SECRET);
    h.stop();
  });

  it('is removed on its own, without removing the model', async () => {
    const user = userEvent.setup();
    const { h } = await mount(
      (view) => {
        withProviders(OPENAI)(view);
        view.secrets.llmKeys['openai'] = HINT;
      },
      { 'ai:clearKey': () => makeView(withProviders(OPENAI)) },
    );
    const card = group('OpenAI');
    await user.click(within(card).getByRole('button', { name: 'Remove' }));
    await user.click(within(card).getByRole('button', { name: 'Yes, remove' }));

    await waitFor(() => expect(h.inputsOf('ai:clearKey')).toEqual([{ name: 'llm:openai' }]));
    expect(h.inputsOf('settings:update')).toHaveLength(0);
    expect(screen.getByRole('group', { name: 'OpenAI' })).toBeInTheDocument();
    h.stop();
  });
});

describe('Language models: testing a model', () => {
  it('can be done by following the card of a new model in the order that it says: switch it on, then press Test connection', async () => {
    const user = userEvent.setup();
    const { h } = await mount(undefined, {
      'ai:testProvider': () => ({ ok: true, message: 'Connected to llama3.2.', latencyMs: 80 }),
    });
    await user.click(within(group('Language models')).getByRole('button', { name: 'Add model' }));
    const card = await screen.findByRole('group', { name: 'Ollama' });

    // What the card says to do first is what it lets be done first: the test waits for the switch.
    expect(
      within(card).getByText(
        'It is switched off. Check the address and the model name, switch it on, then press Test connection.',
      ),
    ).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Test connection' })).toBeDisabled();

    await user.click(within(card).getByRole('switch', { name: 'Use this model' }));
    await waitFor(() =>
      expect(within(card).getByRole('button', { name: 'Test connection' })).toBeEnabled(),
    );
    expect(within(card).queryByText(/It is switched off/)).toBeNull();

    await user.click(within(card).getByRole('button', { name: 'Test connection' }));
    expect(await within(card).findByText('Connected')).toBeInTheDocument();
    expect(h.inputsOf('ai:testProvider')).toEqual([{ id: 'ollama' }]);
    h.stop();
  });

  it('cannot be done while a model is switched off, or while a cloud model has no key', async () => {
    const { h } = await mount((view) => {
      withProviders(
        { ...OLLAMA, enabled: false },
        { ...OPENAI, id: 'cloud', label: 'Cloud' },
      )(view);
    });
    for (const title of ['Ollama', 'Cloud']) {
      const card = group(title);
      expect(within(card).getByRole('button', { name: 'Test connection' }), title).toBeDisabled();
      expect(
        within(card).getByText(
          'Switch the model on, and add its key if it is in the cloud, to test it.',
        ),
        title,
      ).toBeInTheDocument();
    }
    h.stop();
  });

  it('can be done for a model that a server on this PC passes on to the cloud, with no key', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders({ ...OLLAMA, model: 'gpt-oss:120b-cloud' }), {
      'ai:testProvider': () => ({ ok: true, message: 'Connected.', latencyMs: 90 }),
    });
    const card = group('Ollama');
    expect(within(card).getByText('In the cloud')).toBeInTheDocument();
    expect(within(card).getByText(/^Only if your server asks for one\./)).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'Test connection' }));
    expect(await within(card).findByText('Connected')).toBeInTheDocument();
    expect(h.inputsOf('ai:testProvider')).toEqual([{ id: 'ollama' }]);
    h.stop();
  });

  it('can be done for a model on this PC that is on, and shows the result with its latency', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders(OLLAMA), {
      'ai:testProvider': () => ({ ok: true, message: 'Connected to llama3.2.', latencyMs: 240 }),
    });
    const card = group('Ollama');
    await user.click(within(card).getByRole('button', { name: 'Test connection' }));

    expect(await within(card).findByText('Connected')).toBeInTheDocument();
    expect(within(card).getByText(/in 240 ms/)).toBeInTheDocument();
    expect(h.inputsOf('ai:testProvider')).toEqual([{ id: 'ollama' }]);
    h.stop();
  });

  it('can be done for a cloud model once it has a key, and shows why it failed in words', async () => {
    const user = userEvent.setup();
    const { h } = await mount(
      (view) => {
        withProviders(OPENAI)(view);
        view.secrets.llmKeys['openai'] = HINT;
      },
      {
        'ai:testProvider': () => ({
          ok: false,
          message: 'OpenAI rejected the API key. Check the key in Settings > AI.',
        }),
      },
    );
    const card = group('OpenAI');
    await user.click(within(card).getByRole('button', { name: 'Test connection' }));

    expect(await within(card).findByText('Connection failed')).toBeInTheDocument();
    expect(within(card).getByText(/OpenAI rejected the API key/)).toBeInTheDocument();
    h.stop();
  });

  it('forgets an old result when what it tested has changed', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders(OLLAMA), {
      'ai:testProvider': () => ({ ok: true, message: 'Connected to llama3.2.', latencyMs: 90 }),
    });
    const card = group('Ollama');
    await user.click(within(card).getByRole('button', { name: 'Test connection' }));
    expect(await within(card).findByText('Connected')).toBeInTheDocument();

    const model = within(card).getByRole('textbox', { name: 'Model of Ollama' });
    await user.clear(model);
    await user.type(model, 'qwen2.5:7b');
    await user.tab();

    await waitFor(() => expect(within(card).queryByText('Connected')).toBeNull());
    h.stop();
  });

  it('reads as a friendly failure when the main process cannot run it', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders(OLLAMA), {
      'ai:testProvider': () => {
        throw new Error('No handler registered for ai:testProvider');
      },
    });
    const card = group('Ollama');
    await user.click(within(card).getByRole('button', { name: 'Test connection' }));
    expect(await within(card).findByText(/Could not run the test/)).toBeInTheDocument();
    h.stop();
  });
});

describe('Language models: removing a model', () => {
  const callOrder = (h: Awaited<ReturnType<typeof mount>>['h']): string[] =>
    h.calls
      .map((call) => call.channel)
      .filter((channel) => channel === 'ai:clearKey' || channel === 'settings:update');

  it('asks twice, deletes its key first and then forgets its settings', async () => {
    const user = userEvent.setup();
    const { h } = await mount(
      (view) => {
        withProviders(OLLAMA, OPENAI)(view);
        view.secrets.llmKeys['openai'] = HINT;
      },
      { 'ai:clearKey': () => makeView(withProviders(OLLAMA, OPENAI)) },
    );
    const card = group('OpenAI');
    await user.click(within(card).getByRole('button', { name: 'Remove model' }));
    expect(h.inputsOf('ai:clearKey')).toHaveLength(0);
    expect(h.inputsOf('settings:update')).toHaveLength(0);
    await user.click(within(card).getByRole('button', { name: 'Yes, remove the model' }));

    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(1));
    expect(h.inputsOf('ai:clearKey')).toEqual([{ name: 'llm:openai' }]);
    expect(h.inputsOf('settings:update')[0]).toEqual({ ai: { llmProviders: [OLLAMA] } });
    expect(callOrder(h)).toEqual(['ai:clearKey', 'settings:update']);
    await waitFor(() => expect(screen.queryByRole('group', { name: 'OpenAI' })).toBeNull());
    expect(screen.getByRole('group', { name: 'Ollama' })).toBeInTheDocument();
    h.stop();
  });

  it('has no key to delete for a model that never had one', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withProviders(OLLAMA));
    const card = group('Ollama');
    await user.click(within(card).getByRole('button', { name: 'Remove model' }));
    await user.click(within(card).getByRole('button', { name: 'Yes, remove the model' }));

    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(1));
    expect(h.inputsOf('ai:clearKey')).toHaveLength(0);
    expect(h.inputsOf('settings:update')[0]).toEqual({ ai: { llmProviders: [] } });
    h.stop();
  });

  it('forgets a pick of that model for quick or careful answers, in the same patch', async () => {
    const user = userEvent.setup();
    const { h } = await mount((view) => {
      withProviders(OLLAMA, OPENAI)(view);
      view.ai.preferredFast = 'ollama';
      view.ai.preferredDeliberate = 'openai';
    });
    const card = group('Ollama');
    await user.click(within(card).getByRole('button', { name: 'Remove model' }));
    await user.click(within(card).getByRole('button', { name: 'Yes, remove the model' }));

    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(1));
    expect(h.inputsOf('settings:update')[0]).toEqual({
      ai: { llmProviders: [OPENAI], preferredFast: '' },
    });
    h.stop();
  });

  it('keeps the model, and says why, when its key could not be deleted', async () => {
    const user = userEvent.setup();
    const { h } = await mount(
      (view) => {
        withProviders(OPENAI)(view);
        view.secrets.llmKeys['openai'] = HINT;
      },
      {
        'ai:clearKey': () => {
          throw new Error('Secure storage is busy');
        },
      },
    );
    const card = group('OpenAI');
    await user.click(within(card).getByRole('button', { name: 'Remove model' }));
    await user.click(within(card).getByRole('button', { name: 'Yes, remove the model' }));

    await waitFor(() => expect(toastTitles()).toEqual(['Could not remove the key']));
    expect(h.inputsOf('settings:update')).toHaveLength(0);
    expect(screen.getByRole('group', { name: 'OpenAI' })).toBeInTheDocument();
    h.stop();
  });
});

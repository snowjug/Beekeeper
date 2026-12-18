import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { LlmProvider } from '@shared/ai/settings';
import { emptyUsage, type UsageCounts, type UsageSummary } from '@shared/ai/usage';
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

type View = Parameters<NonNullable<Parameters<typeof makeView>[0]>>[0];

const withAi =
  (patch: Partial<View['ai']>) =>
  (view: View): void => {
    Object.assign(view.ai, patch);
  };

const counts = (overrides: Partial<UsageCounts> = {}): UsageCounts => ({
  ...emptyUsage(),
  ...overrides,
});

const USED: UsageSummary = {
  month: '2026-12',
  total: counts({ requests: 5, inputTokens: 2000, outputTokens: 800, costUsd: 0.5 }),
  byProvider: [
    {
      id: 'openai',
      counts: counts({ requests: 3, inputTokens: 1500, outputTokens: 500, costUsd: 0.5 }),
    },
    { id: 'ollama', counts: counts({ requests: 2, inputTokens: 500, outputTokens: 300 }) },
  ],
  limitUsd: null,
  remainingUsd: null,
};

const NOTHING: UsageSummary = {
  month: '2026-12',
  total: counts(),
  byProvider: [],
  limitUsd: null,
  remainingUsd: null,
};

async function mount(
  configure: (view: View) => void = () => undefined,
  options: { used?: UsageSummary; handlers?: Handlers } = {},
) {
  const month = { used: options.used ?? NOTHING };
  const h = await startController({
    view: makeView(configure),
    handlers: {
      'ai:usage': () => month.used,
      'ai:clearUsage': () => {
        month.used = NOTHING;
        return month.used;
      },
      ...options.handlers,
    },
  });
  const ui = renderWithController(<AiSection />, h.controller);
  return { h, month, ...ui };
}

const group = (title: string): HTMLElement => screen.getByRole('group', { name: title });

describe('Choosing a model and Spending: when they are there', () => {
  it('are not shown while there is no model, and nothing is asked of the main process for them', async () => {
    const { h } = await mount();
    expect(screen.getByRole('group', { name: 'Language models' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Choosing a model' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Spending and usage' })).toBeNull();
    expect(h.inputsOf('ai:usage')).toHaveLength(0);
    h.stop();
  });

  it('are shown once a model was added, even one that is switched off', async () => {
    const { h } = await mount(withAi({ llmProviders: [{ ...OLLAMA, enabled: false }] }));
    expect(group('Choosing a model')).toBeInTheDocument();
    expect(await screen.findByRole('group', { name: 'Spending and usage' })).toBeInTheDocument();
    h.stop();
  });

  it('are shown when only Azure OpenAI is on', async () => {
    const { h } = await mount(withAi({ useAzureOpenAi: true }));
    expect(group('Choosing a model')).toBeInTheDocument();
    expect(group('Spending and usage')).toBeInTheDocument();
    h.stop();
  });
});

describe('Choosing a model', () => {
  it('starts with quick answers, and a click on careful thinking saves only that', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OLLAMA] }));
    const choosing = group('Choosing a model');
    const modes = within(choosing).getByRole('radiogroup', { name: 'How Beekeeper answers' });
    expect(within(modes).getByRole('radio', { name: 'Quick answers' })).toBeChecked();

    await user.click(within(modes).getByRole('radio', { name: 'Careful thinking' }));
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { answerMode: 'deliberate' } }]),
    );
    expect(within(modes).getByRole('radio', { name: 'Careful thinking' })).toBeChecked();
    h.stop();
  });

  it('lets each kind of answer have its own favourite, among the models that are set up', async () => {
    const user = userEvent.setup();
    const { h } = await mount(
      withAi({
        useAzureOpenAi: true,
        llmProviders: [OLLAMA, { ...OPENAI, enabled: false }],
      }),
    );
    const choosing = group('Choosing a model');
    const quick = within(choosing).getByRole('combobox', {
      name: 'Favourite model for quick answers',
    });
    expect(
      within(quick)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Choose for me', 'Azure OpenAI', 'Ollama', 'OpenAI (switched off)']);
    expect(quick).toHaveValue('');

    await user.selectOptions(quick, 'ollama');
    await user.selectOptions(
      within(choosing).getByRole('combobox', { name: 'Favourite model for careful thinking' }),
      'azure',
    );
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(2));
    expect(h.inputsOf('settings:update')).toEqual([
      { ai: { preferredFast: 'ollama' } },
      { ai: { preferredDeliberate: 'azure' } },
    ]);

    await user.selectOptions(quick, 'Choose for me');
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(3));
    expect(h.inputsOf('settings:update')[2]).toEqual({ ai: { preferredFast: '' } });
    h.stop();
  });

  it('reads a favourite that is no longer there as "Choose for me"', async () => {
    const { h } = await mount(withAi({ llmProviders: [OLLAMA], preferredFast: 'long-gone' }));
    const quick = within(group('Choosing a model')).getByRole('combobox', {
      name: 'Favourite model for quick answers',
    });
    expect(quick).toHaveValue('');
    h.stop();
  });

  it('keeps questions on this PC with one switch, and warns when no model on this PC is on', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OPENAI] }));
    const choosing = group('Choosing a model');
    const keep = within(choosing).getByRole('switch', { name: 'Keep questions on this PC' });
    expect(keep).not.toBeChecked();
    expect(within(choosing).queryByText(/No model on this PC is switched on/)).toBeNull();

    await user.click(keep);
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { localOnly: true } }]),
    );
    expect(
      await within(choosing).findByText(/No model on this PC is switched on/),
    ).toBeInTheDocument();
    h.stop();
  });

  it('does not warn when a model on this PC is switched on', async () => {
    const { h } = await mount(withAi({ llmProviders: [OLLAMA, OPENAI], localOnly: true }));
    const choosing = group('Choosing a model');
    expect(
      within(choosing).getByRole('switch', { name: 'Keep questions on this PC' }),
    ).toBeChecked();
    expect(within(choosing).queryByText(/No model on this PC is switched on/)).toBeNull();
    h.stop();
  });
});

describe('Azure OpenAI as one of the models', () => {
  it('says what it is best for, whether it sees pictures and what it costs, like any other model', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ useAzureOpenAi: true }));
    const azure = group('Azure OpenAI');
    const best = within(azure).getByRole('combobox', { name: 'What Azure OpenAI is best for' });
    expect(best).toHaveValue('balanced');
    expect(within(azure).getByRole('switch', { name: 'Can see pictures' })).toBeChecked();
    expect(within(azure).queryByRole('switch', { name: 'Can use tools' })).toBeNull();

    await user.selectOptions(best, 'deliberate');
    await user.click(within(azure).getByRole('switch', { name: 'Can see pictures' }));
    const price = within(azure).getByRole('textbox', { name: 'Price of Azure OpenAI' });
    await user.type(price, '2.5 / 10');
    await user.tab();

    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(3));
    expect(h.inputsOf('settings:update')).toEqual([
      { ai: { azureTier: 'deliberate' } },
      { ai: { azureVision: false } },
      { ai: { azurePrice: { inputPerMillion: 2.5, outputPerMillion: 10 } } },
    ]);
    h.stop();
  });

  it('refuses a price that is not two numbers, and forgets the price when it is emptied', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ azurePrice: { inputPerMillion: 5, outputPerMillion: 15 } }));
    const price = within(group('Azure OpenAI')).getByRole('textbox', {
      name: 'Price of Azure OpenAI',
    });
    expect(price).toHaveValue('5 / 15');

    await user.clear(price);
    await user.type(price, 'free');
    await user.tab();
    expect(await screen.findByText(/for example 0\.15 \/ 0\.60/)).toBeInTheDocument();
    expect(h.inputsOf('settings:update')).toHaveLength(0);

    await user.clear(price);
    await user.tab();
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { azurePrice: null } }]),
    );
    h.stop();
  });
});

describe('The monthly limit', () => {
  it('starts empty, which is no limit, and takes an amount in dollars', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OPENAI] }), { used: USED });
    const spending = await screen.findByRole('group', { name: 'Spending and usage' });
    const limit = within(spending).getByRole('textbox', {
      name: 'Monthly spending limit in US dollars',
    });
    expect(limit).toHaveValue('');
    expect(limit).toHaveAttribute('placeholder', 'No limit');

    await user.type(limit, '$12.5');
    await user.tab();
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { monthlyLimitUsd: 12.5 } }]),
    );
    await waitFor(() => expect(limit).toHaveValue('12.50'));
    h.stop();
  });

  it('refuses what is not an amount, saying how to write one, and saves nothing', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OPENAI] }));
    const limit = within(
      await screen.findByRole('group', { name: 'Spending and usage' }),
    ).getByRole('textbox', { name: 'Monthly spending limit in US dollars' });
    await user.type(limit, 'a lot');
    await user.tab();
    expect(await screen.findByText(/for example 5 or 12\.50/)).toBeInTheDocument();
    expect(h.inputsOf('settings:update')).toHaveLength(0);
    h.stop();
  });

  it('is forgotten when the field is emptied, and zero is a limit of its own', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OPENAI], monthlyLimitUsd: 5 }));
    const limit = within(
      await screen.findByRole('group', { name: 'Spending and usage' }),
    ).getByRole('textbox', { name: 'Monthly spending limit in US dollars' });
    expect(limit).toHaveValue('5');

    await user.clear(limit);
    await user.tab();
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { monthlyLimitUsd: null } }]),
    );
    await user.type(limit, '0');
    await user.tab();
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(2));
    expect(h.inputsOf('settings:update')[1]).toEqual({ ai: { monthlyLimitUsd: 0 } });
    h.stop();
  });

  it('says how much is left of the month, at once when the limit changes and without asking again', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OPENAI] }), { used: USED });
    const spending = await screen.findByRole('group', { name: 'Spending and usage' });
    await within(spending).findByText('This month: December 2026');
    expect(within(spending).queryByText(/left of/)).toBeNull();
    const reads = h.inputsOf('ai:usage').length;

    const limit = within(spending).getByRole('textbox', {
      name: 'Monthly spending limit in US dollars',
    });
    await user.type(limit, '10');
    await user.tab();
    expect(
      await within(spending).findByText('$9.50 left of $10.00 this month.'),
    ).toBeInTheDocument();

    await user.clear(limit);
    await user.type(limit, '0.5');
    await user.tab();
    expect(await within(spending).findByText(/The limit is reached/)).toBeInTheDocument();
    expect(within(spending).queryByText(/left of/)).toBeNull();
    expect(h.inputsOf('ai:usage')).toHaveLength(reads);
    h.stop();
  });

  it('saves the limit when the field is left, never while it is being typed', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OPENAI] }));
    const limit = within(
      await screen.findByRole('group', { name: 'Spending and usage' }),
    ).getByRole('textbox', { name: 'Monthly spending limit in US dollars' });
    await user.type(limit, '5');
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(h.inputsOf('settings:update')).toHaveLength(0);

    await user.type(limit, '00{Enter}');
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { monthlyLimitUsd: 500 } }]),
    );
    h.stop();
  });

  it('warns about the cloud models it cannot count, naming them, and only while a limit is set', async () => {
    const user = userEvent.setup();
    const { h } = await mount(
      withAi({
        useAzureOpenAi: true,
        llmProviders: [OLLAMA, OPENAI, { ...OPENAI, id: 'other', label: 'Other', price: null }],
      }),
    );
    const spending = await screen.findByRole('group', { name: 'Spending and usage' });
    expect(within(spending).queryByText(/cannot be counted against the limit/)).toBeNull();

    const limit = within(spending).getByRole('textbox', {
      name: 'Monthly spending limit in US dollars',
    });
    await user.type(limit, '20');
    await user.tab();
    const warning = await within(spending).findByText(/cannot be counted against the limit/);
    expect(warning).toHaveTextContent(/^Azure OpenAI, Other have no price/);
    h.stop();
  });
});

describe('Usage this month', () => {
  it('lists what each model used, by the name it has here, and the total above', async () => {
    const { h } = await mount(withAi({ llmProviders: [OLLAMA, OPENAI] }), { used: USED });
    const spending = await screen.findByRole('group', { name: 'Spending and usage' });
    expect(await within(spending).findByText('This month: December 2026')).toBeInTheDocument();
    expect(
      within(spending).getByText('5 requests, 2,000 tokens in, 800 tokens out; about $0.50.'),
    ).toBeInTheDocument();
    expect(within(spending).getByText('OpenAI')).toBeInTheDocument();
    expect(
      within(spending).getByText('3 requests, 1,500 tokens in, 500 tokens out; about $0.50.'),
    ).toBeInTheDocument();
    expect(within(spending).getByText('Ollama')).toBeInTheDocument();
    expect(
      within(spending).getByText('2 requests, 500 tokens in, 300 tokens out; free, on this PC.'),
    ).toBeInTheDocument();
    h.stop();
  });

  it('says so when nothing has been used, and offers nothing to clear', async () => {
    const { h } = await mount(withAi({ llmProviders: [OLLAMA] }));
    const spending = await screen.findByRole('group', { name: 'Spending and usage' });
    expect(await within(spending).findByText('Nothing has been used yet.')).toBeInTheDocument();
    expect(within(spending).getByRole('button', { name: 'Clear usage' })).toBeDisabled();
    h.stop();
  });

  it('reads it again on request', async () => {
    const user = userEvent.setup();
    const { h, month } = await mount(withAi({ llmProviders: [OLLAMA] }));
    const spending = await screen.findByRole('group', { name: 'Spending and usage' });
    await within(spending).findByText('Nothing has been used yet.');

    month.used = USED;
    await user.click(within(spending).getByRole('button', { name: 'Refresh' }));
    expect(await within(spending).findByText(/^5 requests, 2,000 tokens in/)).toBeInTheDocument();
    h.stop();
  });

  it('clears it after a second click, and says so', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OLLAMA, OPENAI] }), { used: USED });
    const spending = await screen.findByRole('group', { name: 'Spending and usage' });
    await within(spending).findByText('This month: December 2026');

    await user.click(within(spending).getByRole('button', { name: 'Clear usage' }));
    expect(h.inputsOf('ai:clearUsage')).toHaveLength(0);
    await user.click(within(spending).getByRole('button', { name: 'Yes, clear it' }));

    expect(await within(spending).findByText('Nothing has been used yet.')).toBeInTheDocument();
    expect(h.inputsOf('ai:clearUsage')).toHaveLength(1);
    expect(within(spending).queryByText('OpenAI')).toBeNull();
    expect(toastTitles()).toContain('Usage cleared');
    h.stop();
  });

  it('says that it could not be read, when the main process does not answer', async () => {
    const { h } = await mount(withAi({ llmProviders: [OLLAMA] }), {
      handlers: {
        'ai:usage': () => {
          throw new Error('No handler registered for ai:usage');
        },
      },
    });
    const spending = await screen.findByRole('group', { name: 'Spending and usage' });
    expect(
      await within(spending).findByText('The usage could not be read right now.'),
    ).toBeInTheDocument();
    h.stop();
  });

  it('names a model that was removed since by its id, without a price for the cost', async () => {
    const { h } = await mount(withAi({ llmProviders: [OLLAMA] }), {
      used: {
        ...NOTHING,
        total: counts({ requests: 2, inputTokens: 10, outputTokens: 20, unpricedRequests: 2 }),
        byProvider: [
          {
            id: 'old-one',
            counts: counts({ requests: 2, inputTokens: 10, outputTokens: 20, unpricedRequests: 2 }),
          },
        ],
      },
    });
    const spending = await screen.findByRole('group', { name: 'Spending and usage' });
    expect(await within(spending).findByText('old-one (removed)')).toBeInTheDocument();
    expect(
      within(spending).getAllByText(
        '2 requests, 10 tokens in, 20 tokens out; no price entered, so no estimate.',
      ),
    ).toHaveLength(2);
    h.stop();
  });
});

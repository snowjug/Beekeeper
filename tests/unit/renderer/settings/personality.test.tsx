import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { LlmProvider } from '@shared/ai/settings';
import { MAX_INSTRUCTIONS, PERSONALITIES, PERSONALITY_INFO } from '@shared/ai/style';
import { AiSection } from '@renderer/settings/sections/AiSection';
import { clearToasts, makeView, renderWithController, startController } from './support';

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

const card = (): HTMLElement => screen.getByRole('group', { name: 'Personality and instructions' });

describe('Personality and instructions: when they are there', () => {
  it('are not shown while there is no model to answer', async () => {
    const { h } = await mount(withAi({}));
    expect(screen.queryByRole('group', { name: 'Personality and instructions' })).toBeNull();
    h.stop();
  });

  it('are shown once a model was added', async () => {
    const { h } = await mount();
    expect(card()).toBeInTheDocument();
    h.stop();
  });
});

describe('The personality', () => {
  it('lists every personality by name and starts on the balanced one, saying what it does', async () => {
    const { h } = await mount();
    const select = within(card()).getByRole('combobox', { name: 'Personality' });
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(PERSONALITIES.map((personality) => PERSONALITY_INFO[personality].label));
    expect(select).toHaveValue('balanced');
    expect(within(card()).getByText(PERSONALITY_INFO.balanced.description)).toBeInTheDocument();
    h.stop();
  });

  it('saves the one that is chosen, as that setting alone, and says what the new one does', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    const select = within(card()).getByRole('combobox', { name: 'Personality' });

    await user.selectOptions(select, 'teacher');
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { personality: 'teacher' } }]),
    );
    expect(select).toHaveValue('teacher');
    expect(
      await within(card()).findByText(PERSONALITY_INFO.teacher.description),
    ).toBeInTheDocument();
    expect(within(card()).queryByText(PERSONALITY_INFO.balanced.description)).toBeNull();
    h.stop();
  });

  it('shows the one that is saved', async () => {
    const { h } = await mount(withAi({ llmProviders: [OLLAMA], personality: 'formal' }));
    expect(within(card()).getByRole('combobox', { name: 'Personality' })).toHaveValue('formal');
    h.stop();
  });
});

describe('The instructions', () => {
  const box = (): HTMLElement => within(card()).getByRole('textbox', { name: 'Your instructions' });

  it('start empty, with a hint of what to write and how much is allowed', async () => {
    const { h } = await mount();
    expect(box()).toHaveValue('');
    expect(box()).toHaveAttribute(
      'placeholder',
      expect.stringContaining('Answer in simple English'),
    );
    expect(box()).toHaveAttribute('maxlength', String(MAX_INSTRUCTIONS));
    expect(within(card()).getByText(`0 / ${MAX_INSTRUCTIONS}`)).toBeInTheDocument();
    h.stop();
  });

  it('are saved when the box is left, trimmed, in one patch, and the count follows the text', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    const typed = '  Answer in French.\nI live in Pune.  ';
    await user.click(box());
    await user.paste(typed);
    expect(within(card()).getByText(`${typed.length} / ${MAX_INSTRUCTIONS}`)).toBeInTheDocument();
    expect(h.inputsOf('settings:update')).toHaveLength(0);

    await user.tab();
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([
        { ai: { instructions: 'Answer in French.\nI live in Pune.' } },
      ]),
    );
    expect(box()).toHaveValue('Answer in French.\nI live in Pune.');
    expect(
      within(card()).getByText(`${typed.trim().length} / ${MAX_INSTRUCTIONS}`),
    ).toBeInTheDocument();
    expect(await within(card()).findByText('Saved')).toBeInTheDocument();
    h.stop();
  });

  it('are not saved again when the box is left without a change, or with only blanks added', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OLLAMA], instructions: 'Be brief.' }));
    expect(box()).toHaveValue('Be brief.');
    await user.click(box());
    await user.tab();
    await user.click(box());
    await user.keyboard('   ');
    await user.tab();
    expect(h.inputsOf('settings:update')).toHaveLength(0);
    expect(box()).toHaveValue('Be brief.');
    h.stop();
  });

  it('are forgotten when the box is emptied', async () => {
    const user = userEvent.setup();
    const { h } = await mount(withAi({ llmProviders: [OLLAMA], instructions: 'Be brief.' }));
    await user.clear(box());
    await user.tab();
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ ai: { instructions: '' } }]),
    );
    expect(within(card()).getByText(`0 / ${MAX_INSTRUCTIONS}`)).toBeInTheDocument();
    h.stop();
  });

  it('cannot be longer than the limit', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(box());
    await user.paste('x'.repeat(MAX_INSTRUCTIONS + 100));
    expect((box() as HTMLTextAreaElement).value).toHaveLength(MAX_INSTRUCTIONS);
    expect(
      within(card()).getByText(`${MAX_INSTRUCTIONS} / ${MAX_INSTRUCTIONS}`),
    ).toBeInTheDocument();
    h.stop();
  });

  it('warn, where they are written, that they go to the model with every question', async () => {
    const { h } = await mount();
    expect(
      within(card()).getByText(/sent with every question to the model that answers/),
    ).toBeInTheDocument();
    expect(within(card()).getByText(/do not use them/)).toBeInTheDocument();
    h.stop();
  });
});

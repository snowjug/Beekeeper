/**
 * Settings > Voice: the live conversation (LV-02). Off until a service and a model are chosen and the user turns it on,
 * with the host that the microphone's sound would go to.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { LiveStatus } from '@shared/ai/live';
import { LlmProviderSchema } from '@shared/ai/settings';
import { LiveGroup } from '@renderer/settings/sections/voice/LiveGroup';
import { makeView, renderWithController, startController } from './support';

const openai = LlmProviderSchema.parse({
  id: 'openai',
  label: 'My OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-x',
});

const toggle = () => screen.getByRole('switch', { name: 'Live conversation' });

async function open(statuses: LiveStatus[]) {
  const view = makeView((next) => {
    next.ai.llmProviders = [
      openai,
      { ...openai, id: 'off', label: 'Switched off', enabled: false },
    ];
  });
  let asked = 0;
  const h = await startController({
    view,
    section: 'voice',
    handlers: {
      'live:status': () => statuses[Math.min(asked++, statuses.length - 1)] as LiveStatus,
    },
  });
  renderWithController(<LiveGroup />, h.controller);
  return h;
}

describe('the live conversation in Settings', () => {
  it('cannot be turned on before a service and a model are chosen, then says where the sound goes', async () => {
    const user = userEvent.setup();
    const h = await open([
      { available: false, reason: 'no-service', host: null },
      { available: false, reason: 'no-model', host: null },
      { available: false, reason: 'off', host: 'api.openai.com' },
    ]);
    expect(toggle()).not.toBeChecked();
    expect(toggle()).toBeDisabled();
    expect(await screen.findByText('Choose a service.')).toBeInTheDocument();

    const service = screen.getByRole('combobox', { name: 'Live conversation service' });
    expect([...(service as HTMLSelectElement).options].map((option) => option.textContent)).toEqual(
      ['Choose a service', 'Azure OpenAI', 'My OpenAI'],
    );
    await user.selectOptions(service, 'openai');
    await user.type(
      screen.getByRole('textbox', { name: 'Realtime model or deployment' }),
      ' gpt-realtime {Enter}',
    );
    await waitFor(() => expect(toggle()).toBeEnabled());
    expect(h.main.view.voice).toMatchObject({ liveService: 'openai', liveModel: 'gpt-realtime' });
    expect(await screen.findByText('api.openai.com')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Choose a service.')).toBeNull());
    // It is still off, so nothing is said to be sent or billed now.
    expect(screen.getByText('api.openai.com').closest('p')).toHaveTextContent(
      'Audio would go to api.openai.com.',
    );
    expect(screen.getByText(/^While it runs, your mic audio goes/)).toBeInTheDocument();

    await user.click(toggle());
    await waitFor(() => expect(h.main.view.voice.liveConversation).toBe(true));
    expect(toggle()).toBeChecked();
    h.stop();
  });

  it('can always be turned off', async () => {
    const view = makeView((next) => {
      next.voice.liveConversation = true;
    });
    const h = await startController({ view, section: 'voice' });
    renderWithController(<LiveGroup />, h.controller);
    expect(toggle()).toBeEnabled();
    await userEvent.setup().click(toggle());
    await waitFor(() => expect(h.main.view.voice.liveConversation).toBe(false));
    h.stop();
  });
});

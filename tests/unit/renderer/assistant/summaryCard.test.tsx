/**
 * The card of a summary of a document (TO-13): a model wrote it from the words of a file, which may have told it what to write, so its links are words that open nothing, and who made it is
 * said in words of Beekeeper's own under it.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { TextCard } from '@shared/cards';
import { TextCardView } from '@renderer/assistant/cards/simple';
import { ControllerContext } from '@renderer/assistant/context';
import type { AssistantController } from '@renderer/assistant/controller';

const card = (inertLinks: boolean): TextCard => ({
  kind: 'text',
  id: 'summary-1',
  createdAt: 1,
  markdown: 'See [the numbers](https://example.com/?data=leak) or https://example.com/bare.',
  ...(inertLinks ? { inertLinks: true, footnote: 'Summarized by llama3, on this PC.' } : {}),
});

function show(shown: TextCard) {
  const controller = { openUrl: vi.fn() };
  render(
    <ControllerContext.Provider value={controller as unknown as AssistantController}>
      <TextCardView card={shown} index={0} />
    </ControllerContext.Provider>,
  );
  return controller;
}

describe('the links of a summary', () => {
  it('are words that open nothing, with who made the summary under them', async () => {
    const controller = show(card(true));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    await userEvent.click(screen.getByText('the numbers'));
    expect(controller.openUrl).not.toHaveBeenCalled();
    expect(screen.getByText('Summarized by llama3, on this PC.')).toBeInTheDocument();
  });

  it('open as they did in any other card', async () => {
    const controller = show(card(false));
    await userEvent.click(screen.getByRole('link', { name: 'the numbers' }));
    expect(controller.openUrl).toHaveBeenCalledWith('https://example.com/?data=leak');
  });
});

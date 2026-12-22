/**
 * The card of what was copied, rewritten or translated (TO-05): the answer is shown as it was written, line breaks and markers and all, nothing in it can be clicked, and an excerpt of it can be selected (the
 * bar does not let text be selected by default).
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { TextCard } from '@shared/cards';
import { TextCardView } from '@renderer/assistant/cards/simple';
import { ControllerContext } from '@renderer/assistant/context';
import type { AssistantController } from '@renderer/assistant/controller';

const card: TextCard = {
  kind: 'text',
  id: 'written-1',
  createdAt: 1,
  title: 'Translated into Hindi',
  markdown: '**not bold** [not a link](https://example.com)\nsecond line',
  plain: true,
  inertLinks: true,
};

describe('the card of what was rewritten', () => {
  it('shows the words as they are, selectable, with no link', () => {
    render(
      <ControllerContext.Provider value={{} as AssistantController}>
        <TextCardView card={card} index={0} />
      </ControllerContext.Provider>,
    );
    const shown = screen.getByText(/not bold/);
    expect(shown.textContent).toBe(card.markdown);
    expect(shown).toHaveAttribute('data-selectable', 'true');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

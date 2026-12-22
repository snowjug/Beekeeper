import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ReadError } from '@renderer/tools/ReadError';

describe('what a page of Settings > Tools shows of a read that failed', () => {
  it('says what could not be read as an alert, and asks again by a button that the keyboard presses', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(
      <ReadError
        title="Beekeeper could not ask for the history just now."
        description="Nothing here can be changed until it can."
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Beekeeper could not ask for the history just now. Nothing here can be changed until it can.',
    );
    const button = screen.getByRole('button', { name: 'Try again' });
    await user.click(button);
    button.focus();
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onRetry).toHaveBeenCalledTimes(3);
  });

  it('says only what it was given, when it was given no more than the title', () => {
    render(<ReadError title="The history could not be read." onRetry={() => undefined} />);
    expect(screen.getByRole('alert').textContent).toBe('The history could not be read.');
  });

  it('says that it is trying again while the answer is awaited, keeps the focus on the button, and does not ask twice', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(<ReadError title="The history could not be read." onRetry={onRetry} retrying />);
    const button = screen.getByRole('button', { name: 'Trying again...' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    button.focus();
    await user.click(button);
    await user.keyboard('{Enter}');
    expect(onRetry).not.toHaveBeenCalled();
    expect(button).toHaveFocus();
  });
});

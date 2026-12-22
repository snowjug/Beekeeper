import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ConfirmCard } from '@shared/cards';
import { ConfirmCardView } from '@renderer/assistant/cards/lists';
import { ControllerContext } from '@renderer/assistant/context';
import type { AssistantController } from '@renderer/assistant/controller';

function card(overrides: Partial<ConfirmCard>): ConfirmCard {
  return {
    kind: 'confirm',
    id: 'card-1',
    createdAt: 1,
    confirmId: 'confirm-1',
    action: 'agent-action',
    title: 'Click "Send" in Mail',
    detail: 'This kind of step always needs your click.',
    confirmLabel: 'Allow',
    danger: true,
    ...overrides,
  };
}

function show(value: ConfirmCard) {
  const controller = { confirm: vi.fn(), cancelConfirm: vi.fn() };
  render(
    <ControllerContext.Provider value={controller as unknown as AssistantController}>
      <ConfirmCardView card={value} index={0} />
    </ControllerContext.Provider>,
  );
  return controller;
}

describe('the confirmation card of an agent step', () => {
  it('says who is asking and what for', () => {
    show(card({}));
    expect(screen.getByRole('heading', { name: 'Beekeeper asks permission' })).toBeInTheDocument();
    expect(screen.getByText('Click "Send" in Mail')).toBeInTheDocument();
    expect(screen.getByText('This kind of step always needs your click.')).toBeInTheDocument();
  });

  it('starts on Cancel, so Enter cannot allow anything by accident', () => {
    show(card({}));
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('sends the answer of each button with the id of the question', async () => {
    const user = userEvent.setup();
    const controller = show(card({}));
    await user.click(screen.getByRole('button', { name: 'Allow' }));
    expect(controller.confirm).toHaveBeenCalledWith('confirm-1');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(controller.cancelConfirm).toHaveBeenCalledWith('confirm-1');
  });

  it('warns about the countdown of a power step', () => {
    show(card({ title: 'Shut down the PC', countdownSeconds: 10 }));
    expect(
      screen.getByText('You will have 10 seconds to cancel after confirming.'),
    ).toBeInTheDocument();
  });

  it('keeps the old heading for the power and recycle bin cards', () => {
    show(card({ action: 'shutdown', title: 'Shut down your PC?', confirmLabel: 'Shut down' }));
    expect(screen.getByRole('heading', { name: 'Please confirm' })).toBeInTheDocument();
  });

  it('asks a change of files in the same way: please confirm, a plain button, and Cancel first', async () => {
    const user = userEvent.setup();
    const controller = show(
      card({
        action: 'file-changes',
        title: 'Move 37 files into 6 folders in Downloads?',
        detail: 'Nothing is replaced or deleted. You can say "undo" afterwards.',
        confirmLabel: 'Move the files',
        danger: false,
      }),
    );
    expect(screen.getByRole('heading', { name: 'Please confirm' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Move the files' }));
    expect(controller.confirm).toHaveBeenCalledWith('confirm-1');
  });

  it('shows every line that a change of a file would write, as it is, in a field that cannot be typed in and can be scrolled with the keyboard', () => {
    show(
      card({
        title: 'Change price.ts in your project shop',
        preview: ['- const price = 1;', '+ const price = 2;', '+ \tconst <b>tag</b> = 3;'],
      }),
    );
    const block = screen.getByRole('textbox', { name: 'What will be changed' });
    expect(block).toHaveValue('- const price = 1;\n+ const price = 2;\n+ \tconst <b>tag</b> = 3;');
    expect(block).toHaveAttribute('readonly');
  });

  it('breaks a file name and a path that have no space to break at, so that the bar does not cut off the end the user has to read before allowing', () => {
    const name = `${'AnnualReportFinal2026'.repeat(6)}.docx`;
    const path = `C:\\Users\\priya\\Documents\\${name}`;
    show(card({ title: `Delete ${name}`, detail: path }));
    // The bar hides what runs over its side: the only way to read the whole name is to wrap it.
    expect(screen.getByText(`Delete ${name}`)).toHaveClass('[overflow-wrap:anywhere]');
    expect(screen.getByText(path)).toHaveClass('[overflow-wrap:anywhere]');
  });
});

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { RollbackView, UndoResult } from '@shared/guardian/rollback';
import { RollbackGroup } from '@renderer/settings/sections/guardian/RollbackGroup';
import { useToastStore } from '@renderer/components/Toast';
import {
  clearToasts,
  gate,
  renderWithController,
  startController,
  toastTitles,
  type Handlers,
} from './support';

afterEach(clearToasts);

function view(id: string, overrides: Partial<RollbackView> = {}): RollbackView {
  return {
    id,
    kind: 'volume',
    label: 'The volume was changed from 65% to 40%',
    taskId: 'task-1',
    at: new Date(2026, 11, 21, 12, 0, 0).getTime(),
    expiresAt: new Date(2026, 11, 21, 13, 0, 0).getTime(),
    state: 'ready',
    ...overrides,
  };
}

function handlers(list: RollbackView[], extra: Handlers = {}): Handlers {
  return { 'guardian:rollbacks': () => list, ...extra };
}

describe('Changes you can undo', () => {
  it('says that there is nothing to put back, in words that say when something will be', async () => {
    const h = await startController({ section: 'guardian', handlers: handlers([]) });
    renderWithController(<RollbackGroup />, h.controller);
    expect(await screen.findByText('Nothing to put back')).toBeInTheDocument();
    expect(screen.getByText(/the change is listed here for a while/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
    h.stop();
  });

  it('lists each change in its words, with a button that is named after it', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: handlers([
        view('r2', { label: 'A note was added', kind: 'note-added' }),
        view('r1'),
      ]),
    });
    renderWithController(<RollbackGroup />, h.controller);
    const list = await screen.findByRole('list', { name: 'Changes that can be put back' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0] as HTMLElement).getByText('A note was added')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Undo: The volume was changed from 65% to 40%' }),
    ).toBeEnabled();
    h.stop();
  });

  it('puts one change back and says what it put back, and asks for nothing else', async () => {
    const answer: UndoResult = {
      ok: true,
      entry: view('r1', { state: 'undone' }),
      said: 'The volume was put back to 65%',
    };
    const h = await startController({
      section: 'guardian',
      handlers: handlers([view('r1')], { 'guardian:undo': () => answer }),
    });
    renderWithController(<RollbackGroup />, h.controller);
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: /Undo: The volume was changed/ }));
    await waitFor(() => expect(toastTitles()).toContain('Put back'));
    expect(h.inputsOf('guardian:undo')).toEqual([{ id: 'r1' }]);
    expect(useToastStore.getState().toasts[0]?.message).toBe('The volume was put back to 65%');
    h.stop();
  });

  it('says why a change was left as it is, with the words that the register gave', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: handlers([view('r1')], {
        'guardian:undo': () => ({
          ok: false,
          reason: 'stale',
          message: 'It was changed again since, so it was left as it is.',
        }),
      }),
    });
    renderWithController(<RollbackGroup />, h.controller);
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Undo:/ }));
    await waitFor(() => expect(toastTitles()).toContain('Left as it is'));
    expect(useToastStore.getState().toasts[0]?.message).toBe(
      'It was changed again since, so it was left as it is.',
    );
    h.stop();
  });

  it('offers a button only for a change that can still be put back, and says what became of the others', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: handlers([
        view('a', { state: 'ready' }),
        view('b', { state: 'undone' }),
        view('c', { state: 'stale', note: 'It was changed again since, so it was left as it is.' }),
        view('d', { state: 'expired' }),
        view('e', { state: 'failed', note: 'It could not be put back.' }),
        view('f', { state: 'undoing' }),
      ]),
    });
    renderWithController(<RollbackGroup />, h.controller);
    const buttons = await screen.findAllByRole('button', { name: /^Undo:/ });
    expect(buttons.map((button) => (button as HTMLButtonElement).disabled)).toEqual([
      false,
      true,
      true,
      true,
      false,
      true,
    ]);
    for (const words of [
      'Undone',
      'Changed again since',
      'Too old',
      'Could not be put back',
      'Putting it back',
    ]) {
      expect(screen.getAllByText(words).length, words).toBeGreaterThan(0);
    }
    expect(
      screen.getByText(/It was changed again since, so it was left as it is\./),
    ).toBeInTheDocument();
    h.stop();
  });

  it('follows what the main process tells it, and trusts that over a slower first answer', async () => {
    const answer = gate();
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:rollbacks': async () => {
          await answer.promise;
          return [view('old')];
        },
      },
    });
    renderWithController(<RollbackGroup />, h.controller);
    expect(await screen.findByText('Reading...')).toBeInTheDocument();
    h.emit('guardian:rollbacksChanged', [
      view('new', { label: 'A timer, alarm or reminder was set' }),
    ]);
    expect(await screen.findByText('A timer, alarm or reminder was set')).toBeInTheDocument();
    answer.open();
    await waitFor(() => expect(h.inputsOf('guardian:rollbacks')).toHaveLength(1));
    expect(screen.getByText('A timer, alarm or reminder was set')).toBeInTheDocument();
    expect(screen.queryByText('The volume was changed from 65% to 40%')).toBeNull();
    h.emit('guardian:rollbacksChanged', []);
    expect(await screen.findByText('Nothing to put back')).toBeInTheDocument();
    h.stop();
  });
});

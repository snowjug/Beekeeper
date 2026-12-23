import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ToolsSection } from '@renderer/tools/ToolsSection';
import {
  clearToasts,
  makeView,
  renderWithController,
  startController,
  type StartOptions,
} from '../settings/support';

async function mount(options: StartOptions = {}) {
  const h = await startController(options);
  const ui = renderWithController(<ToolsSection />, h.controller);
  return { h, ...ui };
}

afterEach(clearToasts);

describe('Settings > Tools', () => {
  it('shows the switch of the files tools off, as it is in a fresh install, and says what it does', async () => {
    const { h } = await mount();
    const files = screen.getByRole('switch', { name: 'Look for files and folders' });
    expect(files).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('heading', { name: 'Everyday tools' })).toBeInTheDocument();
    expect(screen.getByText(/Asking in the bar stays on this PC\./)).toBeInTheDocument();
    // What a task gets is told as it is: the names and paths of what was found go to the model that plans the task, and nothing is promised that is not so.
    expect(
      screen.getByText(
        /the names and paths that it finds are given to the AI model that plans the task/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Nothing leaves this PC/)).not.toBeInTheDocument();
    // Sorting and renaming too: a task is told the names that the plan shows, before the user is asked.
    expect(
      screen.getByText(
        /the names of files and folders that the plan shows are given to the AI model that plans the task, before you are asked/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Everything on this page is off until you turn it on/),
    ).toBeInTheDocument();
    h.stop();
  });

  it('sends one minimal patch for a click, and the switch follows what main says', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(screen.getByRole('switch', { name: 'Look for files and folders' }));
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { files: true } }]);
    expect(h.main.view.tools.files).toBe(true);
    expect(screen.getByRole('switch', { name: 'Look for files and folders' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await user.click(screen.getByRole('switch', { name: 'Look for files and folders' }));
    expect(h.inputsOf('settings:update')).toEqual([
      { tools: { files: true } },
      { tools: { files: false } },
    ]);
    h.stop();
  });

  it('shows a switch that the user turned on in an earlier session as on', async () => {
    const { h } = await mount({ view: makeView((view) => (view.tools.files = true)) });
    expect(screen.getByRole('switch', { name: 'Look for files and folders' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    h.stop();
  });

  it('says what a task may do with what was copied, under each of those switches', async () => {
    const { h } = await mount();
    expect(
      screen.getByText(/a task can do it too, with a model on this PC only/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/it always asks you first, without showing you the text/),
    ).toBeInTheDocument();
    expect(screen.getByText(/a task can list what is there, never its text/)).toBeInTheDocument();
    h.stop();
  });

  it('has a switch of its own for changing files, off in a fresh install, that does not turn the one for looking on', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    const changes = screen.getByRole('switch', { name: 'Organize files and folders' });
    expect(changes).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText(/never replaces, copies or deletes one/)).toBeInTheDocument();
    await user.click(changes);
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { fileChanges: true } }]);
    expect(h.main.view.tools.fileChanges).toBe(true);
    expect(h.main.view.tools.files).toBe(false);
    expect(screen.getByRole('switch', { name: 'Look for files and folders' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    h.stop();
  });
});

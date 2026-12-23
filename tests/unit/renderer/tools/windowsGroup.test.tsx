import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPatch } from '@renderer/settings/lib/patch';
import { ToolsSection } from '@renderer/tools/ToolsSection';
import {
  asPatch,
  clearToasts,
  makeView,
  renderWithController,
  startController,
  type StartOptions,
} from '../settings/support';

const SWITCH = 'Arrange my windows';

async function mount(options: StartOptions = {}) {
  const h = await startController(options);
  const ui = renderWithController(<ToolsSection />, h.controller);
  return { h, ...ui };
}

afterEach(clearToasts);

describe('Settings > Tools > Windows', () => {
  it('is off in a fresh install, and says what it does and what it keeps', async () => {
    const { h } = await mount();
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('heading', { name: 'Windows' })).toBeInTheDocument();
    expect(screen.getByText(/it never closes one/)).toBeInTheDocument();
    expect(
      screen.getByText(/in memory, for ten minutes, also while this is off/),
    ).toBeInTheDocument();
    h.stop();
  });

  it('turns on with one minimal patch of its own, and nothing else changes', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(screen.getByRole('switch', { name: SWITCH }));
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { windows: true } }]);
    expect(h.main.view.tools.windows).toBe(true);
    expect(h.main.view.tools.clipboardHistory).toBe(false);
    expect(h.main.view.tools.files).toBe(false);
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true');
    h.stop();
  });

  it('shows a switch that was turned on in an earlier session as on', async () => {
    const { h } = await mount({ view: makeView((view) => (view.tools.windows = true)) });
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true');
    h.stop();
  });

  it('says why when the change could not be written to the disk, next to its own switch', async () => {
    const user = userEvent.setup();
    let view = makeView();
    const { h } = await mount({
      handlers: {
        'settings:get': () => view,
        'settings:update': (patch) => {
          view = applyPatch(view, asPatch(patch));
          throw new Error('Beekeeper could not save that setting to your disk.');
        },
      },
    });
    await user.click(screen.getByRole('switch', { name: SWITCH }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not save that setting/i);
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true');
    h.stop();
  });
});

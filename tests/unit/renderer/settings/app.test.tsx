import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '@renderer/settings/App';
import { SettingsController } from '@renderer/settings/controller';
import { SECTIONS } from '@renderer/settings/lib/nav';
import { createSettingsStore } from '@renderer/settings/store';
import {
  clearToasts,
  createFakeBridge,
  HOTKEY_STATUS,
  makeInfo,
  makeModel,
  makeSpeech,
  makeView,
  renderWithController,
  startController,
} from './support';

afterEach(clearToasts);

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });

describe('Settings window', () => {
  it('shows a skeleton while settings load, then the first section', async () => {
    let open: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      open = resolve;
    });
    const fake = createFakeBridge({
      'settings:get': async () => {
        await pending;
        return makeView();
      },
      'app:info': () => makeInfo(),
      'hotkeys:status': () => HOTKEY_STATUS,
      'voice:modelStatus': () => makeModel(),
      'speech:status': () => makeSpeech(),
      'updates:state': () => ({ status: 'idle' }),
      'app:log': () => undefined,
    });
    const controller = new SettingsController(fake.bridge, createSettingsStore());
    const stop = controller.start();
    renderWithController(<App />, controller);

    expect(screen.getByRole('status', { name: 'Loading settings' })).toBeInTheDocument();
    // One tab for each page that the settings have (the pages are counted in nav.test.ts): a page that is added must not need this line changed.
    expect(screen.getAllByRole('tab')).toHaveLength(SECTIONS.length);
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();

    open();
    expect(await heading('General')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading settings' })).toBeNull();
    stop();
  });

  it('explains a failed load and retries', async () => {
    const user = userEvent.setup();
    let healthy = false;
    const fake = createFakeBridge({
      'settings:get': () => {
        if (!healthy) throw new Error('Error: The settings file is locked');
        return makeView();
      },
      'app:info': () => makeInfo(),
      'hotkeys:status': () => HOTKEY_STATUS,
      'voice:modelStatus': () => makeModel(),
      'speech:status': () => makeSpeech(),
      'updates:state': () => ({ status: 'idle' }),
      'app:log': () => undefined,
    });
    const controller = new SettingsController(fake.bridge, createSettingsStore());
    const stop = controller.start();
    renderWithController(<App />, controller);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load your settings');
    expect(alert).toHaveTextContent('The settings file is locked');

    healthy = true;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await heading('General')).toBeInTheDocument();
    stop();
  });

  it('opens the section from the query string, follows navigate events and the nav tabs', async () => {
    const user = userEvent.setup();
    const h = await startController({ section: 'about' });
    renderWithController(<App />, h.controller);
    expect(await heading('About')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'About' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'settings-tab-about');

    h.emit('settings:navigate', { section: 'privacy' });
    expect(await heading('Privacy')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Hotkeys' }));
    expect(await heading('Hotkeys')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Hotkeys' })).toHaveAttribute('aria-selected', 'true');
    h.stop();
  });

  it('renders every section without errors', async () => {
    const user = userEvent.setup();
    const h = await startController();
    renderWithController(<App />, h.controller);
    await heading('General');

    for (const [tab, title] of [
      ['Voice', 'Voice'],
      ['Hotkeys', 'Hotkeys'],
      ['Circle to Search', 'Circle to Search'],
      ['Capture Studio', 'Capture Studio'],
      ['Dictation', 'Dictation'],
      ['AI', 'AI (optional)'],
      ['Memory', 'Memory'],
      ['Privacy', 'Privacy'],
      ['Guardian', 'Guardian'],
      ['Updates', 'Updates'],
      ['About', 'About'],
      ['General', 'General'],
    ] as const) {
      await user.click(screen.getByRole('tab', { name: tab }));
      expect(await heading(title)).toBeInTheDocument();
    }
    h.stop();
  }, 20_000);

  it('reaches the Memory page, and its switches, with the keyboard alone', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'privacy',
      handlers: {
        'memory:view': () => ({
          state: 'absent',
          enabled: false,
          private: false,
          snapshot: '0'.repeat(32),
          items: [],
        }),
      },
    });
    renderWithController(<App />, h.controller);
    await heading('Privacy');

    // The arrow keys walk the tabs one by one, whatever pages lie between the two.
    const memory = screen.getByRole('tab', { name: 'Memory' });
    screen.getByRole('tab', { name: 'Privacy' }).focus();
    for (
      let presses = 0;
      presses < SECTIONS.length && document.activeElement !== memory;
      presses += 1
    ) {
      await user.keyboard('{ArrowUp}');
    }
    expect(memory).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await heading('Memory')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Memory' })).toHaveAttribute('aria-selected', 'true');

    // Each row's "More" comes before its switch, as on the screen.
    await user.tab();
    expect(document.activeElement).toHaveAccessibleName(
      'More about Remember what I ask Beekeeper to remember',
    );
    await user.tab();
    const remember = screen.getByRole('switch', {
      name: 'Remember what I ask Beekeeper to remember',
    });
    expect(remember).toHaveFocus();
    await user.keyboard(' ');
    expect(h.inputsOf('settings:update')).toEqual([{ memory: { enabled: true } }]);
    await waitFor(() => expect(remember).toHaveAttribute('aria-checked', 'true'));

    await user.tab();
    await user.tab();
    expect(
      screen.getByRole('switch', { name: 'Use my memories when a task is planned in the cloud' }),
    ).toHaveFocus();
    h.stop();
  }, 20_000);

  it('uses a solid background only when the window has no system material', async () => {
    const h = await startController({ info: makeInfo({ material: 'none' }) });
    const { container } = renderWithController(<App />, h.controller);
    await heading('General');
    await waitFor(() => expect(container.firstElementChild).toHaveClass('bg-surface-solid'));
    h.stop();

    const mica = await startController({ info: makeInfo({ material: 'mica' }) });
    const second = renderWithController(<App />, mica.controller);
    await waitFor(() =>
      expect(second.container.firstElementChild).not.toHaveClass('bg-surface-solid'),
    );
    mica.stop();
  });
});

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { GeneralSection } from '@renderer/settings/sections/GeneralSection';
import {
  clearToasts,
  makeInfo,
  makeView,
  renderWithController,
  startController,
  toastTitles,
} from './support';

afterEach(clearToasts);

describe('General section', () => {
  it('a toggle change sends exactly one minimal patch and shows the change at once', async () => {
    const user = userEvent.setup();
    const h = await startController();
    renderWithController(<GeneralSection />, h.controller);

    const toggle = screen.getByRole('switch', { name: 'Start with Windows' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(toggle);

    expect(h.inputsOf('settings:update')).toEqual([{ general: { startWithWindows: true } }]);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(h.main.view.general.startWithWindows).toBe(true);
    h.stop();
  });

  it('rolls the toggle back and says why when saving fails', async () => {
    const user = userEvent.setup();
    const h = await startController({
      handlers: {
        'settings:update': () => {
          throw new Error('Settings file is read-only');
        },
      },
    });
    renderWithController(<GeneralSection />, h.controller);

    const toggle = screen.getByRole('switch', { name: 'Start with Windows' });
    await user.click(toggle);

    await waitFor(() => expect(toastTitles()).toEqual(['Could not save that setting']));
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    h.stop();
  });

  it('theme, units and location use segmented controls with one-key patches', async () => {
    const user = userEvent.setup();
    const h = await startController();
    renderWithController(<GeneralSection />, h.controller);

    await user.click(screen.getByRole('radio', { name: 'Dark' }));
    await user.click(screen.getByRole('radio', { name: 'Imperial' }));
    await user.click(screen.getByRole('radio', { name: 'Manual' }));

    expect(h.inputsOf('settings:update')).toEqual([
      { general: { theme: 'dark' } },
      { general: { units: 'imperial' } },
      { general: { weatherLocation: { mode: 'manual', city: '' } } },
    ]);
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
    h.stop();
  });

  it('shows the city field only for a manual location and commits it on blur', async () => {
    const user = userEvent.setup();
    const h = await startController();
    renderWithController(<GeneralSection />, h.controller);
    expect(screen.queryByRole('textbox', { name: 'City' })).toBeNull();

    await user.click(screen.getByRole('radio', { name: 'Manual' }));
    const city = await screen.findByRole('textbox', { name: 'City' });
    await user.type(city, '  Seattle ');
    await user.tab();

    await waitFor(() =>
      expect(h.inputsOf('settings:update').at(-1)).toEqual({
        general: { weatherLocation: { mode: 'manual', city: 'Seattle' } },
      }),
    );
    expect(h.inputsOf('settings:update')).toHaveLength(2);
    h.stop();
  });

  it('commits typing after a pause, and never sends invalid text', async () => {
    const user = userEvent.setup();
    const h = await startController({
      view: makeView((view) => {
        view.general.weatherLocation = { mode: 'manual', city: '' };
      }),
    });
    renderWithController(<GeneralSection />, h.controller);

    const city = screen.getByRole('textbox', { name: 'City' });
    await user.type(city, 'Berlin');
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(1), { timeout: 2000 });

    fireEvent.change(city, { target: { value: 'x'.repeat(81) } });
    fireEvent.blur(city);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'City names can be up to 80 characters.',
    );
    expect(city).toHaveAttribute('aria-invalid', 'true');
    expect(h.inputsOf('settings:update')).toHaveLength(1);
    h.stop();
  });

  it('keeps the display language visible but fixed, and replays the welcome tour', async () => {
    const user = userEvent.setup();
    const h = await startController({ handlers: { 'window:openOnboarding': () => undefined } });
    renderWithController(<GeneralSection />, h.controller);

    const language = screen.getByRole('combobox', { name: 'Display language' });
    expect(language).toHaveAttribute('aria-disabled', 'true');
    expect(language).toHaveDisplayValue('English (United States)');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByText(/Choose the language you speak under Voice/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Replay' }));
    expect(h.inputsOf('window:openOnboarding')).toHaveLength(1);
    h.stop();
  });

  it('chooses an accent color from the palette, each by its name, and sends one patch for it', async () => {
    const user = userEvent.setup();
    const h = await startController();
    renderWithController(<GeneralSection />, h.controller);

    const group = screen.getByRole('radiogroup', { name: 'Accent color' });
    expect(group).toHaveAccessibleDescription(
      'Colors the buttons, switches and highlights. Warnings stay amber.',
    );
    const names = within(group)
      .getAllByRole('radio')
      .map((radio) => (radio.closest('label') as HTMLElement).textContent);
    expect(names).toEqual([
      'Honey',
      'Coral',
      'Violet',
      'Cyan',
      'Blue',
      'Green',
      'Pink',
      'Graphite',
      'Custom',
    ]);
    expect(within(group).getByRole('radio', { name: 'Honey' })).toBeChecked();
    expect(screen.queryByRole('textbox', { name: 'Custom accent color' })).toBeNull();

    await user.click(within(group).getByRole('radio', { name: 'Green' }));

    expect(h.inputsOf('settings:update')).toEqual([{ general: { accent: 'green' } }]);
    await waitFor(() => expect(within(group).getByRole('radio', { name: 'Green' })).toBeChecked());
    expect(h.main.view.general.accent).toBe('green');
    h.stop();
  });

  it('marks the chosen accent with a check as well as its color', async () => {
    const h = await startController({
      view: makeView((view) => {
        view.general.accent = 'coral';
      }),
    });
    renderWithController(<GeneralSection />, h.controller);
    const swatch = (id: string): HTMLElement => screen.getByTestId(`swatch-${id}`);
    expect(swatch('coral').querySelector('svg')).not.toBeNull();
    expect(swatch('honey').querySelector('svg')).toBeNull();
    expect(swatch('coral')).toHaveStyle({ backgroundColor: '#ff5a5f' });
    h.stop();
  });

  it('takes a typed accent color when the field is left, writes it in the form that is kept, and refuses what is no color', async () => {
    const user = userEvent.setup();
    const h = await startController({
      view: makeView((view) => {
        view.general.accent = 'custom';
      }),
    });
    renderWithController(<GeneralSection />, h.controller);

    const field = screen.getByRole('textbox', { name: 'Custom accent color' });
    expect(field).toHaveValue('#3b82f6');
    await user.clear(field);
    await user.type(field, '#12A');
    // Nothing is sent while the digits are being typed.
    expect(h.inputsOf('settings:update')).toEqual([]);
    await user.type(field, 'B34');
    await user.tab();
    await waitFor(() =>
      expect(h.inputsOf('settings:update')).toEqual([{ general: { accentCustom: '#12ab34' } }]),
    );

    await user.clear(field);
    await user.type(field, 'blue');
    await user.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent('for example #3b82f6');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(h.inputsOf('settings:update')).toHaveLength(1);
    h.stop();
  });

  it('paints the accent that app:info says when the window starts', async () => {
    const h = await startController({ info: makeInfo({ accent: '#ff5a5f' }) });
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue('--bk-accent')).toBe('#ff5a5f'),
    );
    h.stop();
    document.documentElement.removeAttribute('style');
  });

  it('paints the accent that the main process says when the choice is made, over the colors of the theme', async () => {
    const h = await startController();
    renderWithController(<GeneralSection />, h.controller);
    h.emit('theme:changed', { theme: 'dark', accent: '#2ea96b', seq: 2 });
    expect(document.documentElement.style.getPropertyValue('--bk-accent')).toBe('#2ea96b');
    h.emit('theme:changed', { theme: 'dark', accent: '#ffb300', seq: 3 });
    expect(document.documentElement.style.getPropertyValue('--bk-accent')).toBe('');
    h.stop();
  });

  it('cannot start the portable build with Windows', async () => {
    const h = await startController({ info: makeInfo({ portable: true }) });
    renderWithController(<GeneralSection />, h.controller);
    expect(screen.getByRole('switch', { name: 'Start with Windows' })).toBeDisabled();
    expect(screen.getByText(/portable build cannot start with Windows/i)).toBeInTheDocument();
    h.stop();
  });
});

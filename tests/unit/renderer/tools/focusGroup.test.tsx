/**
 * Settings > Tools > Focus (TO-16): the switch of focus mode, the programs that it keeps minimized (a list that the person edits, with a picker of the programs that have a window), and where focus stands while
 * it is on, with a button to end it. Everything is off until it is turned on, and the page says what focus mode does and what it does not do.
 */
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FocusProgramsListing, FocusView } from '@shared/hive/tools/focus/ipc';
import { applyPatch } from '@renderer/settings/lib/patch';
import { ToolsSection } from '@renderer/tools/ToolsSection';
import {
  asPatch,
  clearToasts,
  gate,
  makeView,
  renderWithController,
  startController,
  toastTitles,
  type StartOptions,
} from '../settings/support';

const SWITCH = 'Focus mode';
const MINUTE = 60_000;
const OFF: FocusView = { active: false };
const timeOf = (ms: number): string =>
  new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

async function mount(options: StartOptions = {}) {
  const h = await startController(options);
  const ui = renderWithController(<ToolsSection />, h.controller);
  return { h, ...ui };
}

const withApps = (...apps: string[]) =>
  makeView((view) => {
    view.tools.focusApps = apps;
  });

afterEach(clearToasts);

describe('Settings > Tools > Focus, the switch', () => {
  it('is off in a fresh install, and says what focus mode does and what it does not do', async () => {
    const { h } = await mount();
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('heading', { name: 'Focus' })).toBeInTheDocument();
    expect(
      screen.getByText(/holds back the notices of its own that arrive by themselves/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/does not switch on the Do Not Disturb of Windows/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Settings > System > Notifications/)).toBeInTheDocument();
    expect(screen.getByText(/at most 8 hours/)).toBeInTheDocument();
    h.stop();
  });

  it('turns on with one minimal patch of its own, and nothing else changes', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(screen.getByRole('switch', { name: SWITCH }));
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { focus: true } }]);
    expect(h.main.view.tools.focus).toBe(true);
    expect(h.main.view.tools.windows).toBe(false);
    expect(h.main.view.tools.workspaces).toBe(false);
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true');
    h.stop();
  });

  it('shows a switch that was turned on in an earlier session as on', async () => {
    const { h } = await mount({ view: makeView((view) => (view.tools.focus = true)) });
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
    h.stop();
  });
});

describe('Settings > Tools > Focus, the programs that are kept out of the way', () => {
  it('says that none is named in a fresh install, and that a change applies the next time that focus starts', async () => {
    const { h } = await mount();
    expect(screen.getByText('No programs named')).toBeInTheDocument();
    expect(screen.getByText(/applies the next time that focus starts/)).toBeInTheDocument();
    h.stop();
  });

  it('lists the programs that are named, and removes one with a patch that holds the rest of the list', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ view: withApps('slack', 'Discord', 'winword') });
    expect(screen.getByText('Discord')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove Discord from the list' }));
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { focusApps: ['slack', 'winword'] } }]);
    expect(h.main.view.tools.focusApps).toEqual(['slack', 'winword']);
    expect(screen.queryByText('Discord')).not.toBeInTheDocument();
    h.stop();
  });

  it('adds a program by its name, as it was typed without the spaces around it, and empties the field', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ view: withApps('slack') });
    const field = screen.getByRole('textbox', { name: 'Program to keep minimized' });
    await user.type(field, '  winword ');
    await user.click(screen.getByRole('button', { name: 'Add program' }));
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { focusApps: ['slack', 'winword'] } }]);
    expect(field).toHaveValue('');
    expect(screen.getByText('winword')).toBeInTheDocument();
    h.stop();
  });

  it('adds a program that differs from one in the list by a mark: "notepad++" is not "notepad"', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ view: withApps('notepad') });
    await user.type(
      screen.getByRole('textbox', { name: 'Program to keep minimized' }),
      'notepad++',
    );
    await user.click(screen.getByRole('button', { name: 'Add program' }));
    expect(h.inputsOf('settings:update')).toEqual([
      { tools: { focusApps: ['notepad', 'notepad++'] } },
    ]);
    h.stop();
  });

  it('adds with the Enter key too', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.type(
      screen.getByRole('textbox', { name: 'Program to keep minimized' }),
      'discord{Enter}',
    );
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { focusApps: ['discord'] } }]);
    h.stop();
  });

  it.each([
    ['nothing', '', 'Type the name of a program.'],
    ['a path', 'C:\\Windows\\notepad.exe', /not the name of a program/],
    ['a switch', 'slack --flag?', /not the name of a program/],
    ['a name with no letter and no digit', '...', /needs a letter or a digit/],
    ['a program that is in the list, however it is written', 'Slack.EXE', /is in the list already/],
  ])(
    'refuses %s, in words, next to the field, and changes nothing',
    async (_why, typed, message) => {
      const user = userEvent.setup();
      const { h } = await mount({ view: withApps('slack') });
      if (typed !== '')
        await user.type(screen.getByRole('textbox', { name: 'Program to keep minimized' }), typed);
      await user.click(screen.getByRole('button', { name: 'Add program' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      expect(h.inputsOf('settings:update')).toEqual([]);
      expect(h.main.view.tools.focusApps).toEqual(['slack']);
      h.stop();
    },
  );

  it('refuses an eleventh program, and says how many the list holds', async () => {
    const user = userEvent.setup();
    const ten = Array.from({ length: 10 }, (_unused, index) => `app${String(index)}`);
    const { h } = await mount({ view: withApps(...ten) });
    await user.type(screen.getByRole('textbox', { name: 'Program to keep minimized' }), 'one-more');
    await user.click(screen.getByRole('button', { name: 'Add program' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/holds 10 programs at the most/);
    expect(h.inputsOf('settings:update')).toEqual([]);
    // What was typed stays, to be mended.
    expect(screen.getByRole('textbox', { name: 'Program to keep minimized' })).toHaveValue(
      'one-more',
    );
    h.stop();
  });

  it('says that the name must be the one of the program, and not a part of it: "word" is not "winword"', async () => {
    const { h } = await mount();
    expect(screen.getByText(/winword for Word/)).toBeInTheDocument();
    expect(screen.getByText(/It must be the whole name/)).toBeInTheDocument();
    h.stop();
  });
});

describe('Settings > Tools > Focus, the programs that have a window', () => {
  const listing = (programs: string[]): FocusProgramsListing => ({ ok: true, programs });

  it('offers the programs that have a window, leaves out the ones that are named, and adds the one that is pressed', async () => {
    const user = userEvent.setup();
    const { h } = await mount({
      view: withApps('slack'),
      handlers: { 'focus:programs': () => listing(['discord', 'notepad', 'slack']) },
    });
    expect(screen.queryByRole('group', { name: 'Open programs' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Choose from open programs' }));
    const open = await screen.findByRole('group', { name: 'Open programs' });
    expect(
      within(open)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['discord', 'notepad']);
    await user.click(within(open).getByRole('button', { name: 'Add notepad' }));
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { focusApps: ['slack', 'notepad'] } }]);
    expect(within(open).queryByRole('button', { name: 'Add notepad' })).not.toBeInTheDocument();
    expect(within(open).getByRole('button', { name: 'Add discord' })).toBeInTheDocument();
    h.stop();
  });

  it('refuses an eleventh program that is picked from the open ones, as it refuses one that is typed', async () => {
    const user = userEvent.setup();
    const ten = Array.from({ length: 10 }, (_unused, index) => `app${String(index)}`);
    const { h } = await mount({
      view: withApps(...ten),
      handlers: { 'focus:programs': () => listing(['zoom']) },
    });
    await user.click(screen.getByRole('button', { name: 'Choose from open programs' }));
    await user.click(await screen.findByRole('button', { name: 'Add zoom' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/holds 10 programs at the most/);
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('says that every program that is open is named already', async () => {
    const user = userEvent.setup();
    const { h } = await mount({
      view: withApps('slack'),
      handlers: { 'focus:programs': () => listing(['slack']) },
    });
    await user.click(screen.getByRole('button', { name: 'Choose from open programs' }));
    expect(await screen.findByText(/in the list already/)).toBeInTheDocument();
    h.stop();
  });

  it.each([
    ['windows-off', /Turn on "Arrange my windows"/],
    ['unavailable', /cannot look at the windows/],
    ['cannot-look', /cannot be looked at now/],
    ['no-windows', /No program has a window/],
    ['stopped', /was stopped/],
  ] as const)('says why there is no list when %s', async (reason, message) => {
    const user = userEvent.setup();
    const { h } = await mount({ handlers: { 'focus:programs': () => ({ ok: false, reason }) } });
    await user.click(screen.getByRole('button', { name: 'Choose from open programs' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    h.stop();
  });

  it('keeps the field, and says that the windows could not be asked, when main does not answer', async () => {
    const user = userEvent.setup();
    const { h } = await mount({
      handlers: {
        'focus:programs': () => {
          throw new Error('main did not answer');
        },
      },
    });
    await user.click(screen.getByRole('button', { name: 'Choose from open programs' }));
    expect(await screen.findByText(/could not be asked/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Program to keep minimized' })).toBeInTheDocument();
    h.stop();
  });
});

describe('Settings > Tools > Focus, while focus is on', () => {
  it('says nothing of a focus that is not on', async () => {
    const { h } = await mount({ handlers: { 'focus:status': () => OFF } });
    expect(screen.queryByText('Focus is on')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End focus' })).not.toBeInTheDocument();
    h.stop();
  });

  it('says until when and how long is left, what it does of the windows, and ends with the button', async () => {
    const user = userEvent.setup();
    const endsAt = Date.now() + 12 * MINUTE - 5_000;
    let view: FocusView = { active: true, endsAt, keeping: 'keeping' };
    const { h } = await mount({
      handlers: {
        'focus:status': () => view,
        'focus:end': () => {
          view = OFF;
          return OFF;
        },
      },
    });
    expect(await screen.findByText('Focus is on')).toBeInTheDocument();
    expect(
      screen.getByText(new RegExp(`Until ${timeOf(endsAt)}, 12 minutes left`)),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /The programs that were in the list when this focus began are kept minimized/,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'End focus' }));
    expect(h.inputsOf('focus:end')).toHaveLength(1);
    await vi.waitFor(() => expect(screen.queryByText('Focus is on')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'End focus' })).not.toBeInTheDocument();
    h.stop();
  });

  it('follows what main tells of focus: it begins, is extended, and ends', async () => {
    const { h } = await mount({ handlers: { 'focus:status': () => OFF } });
    const endsAt = Date.now() + 25 * MINUTE;
    h.emit('focus:changed', { active: true, endsAt, keeping: 'none' });
    expect(await screen.findByText('Focus is on')).toBeInTheDocument();
    h.emit('focus:changed', { active: true, endsAt: endsAt + 10 * MINUTE, keeping: 'none' });
    expect(
      await screen.findByText(new RegExp(`Until ${timeOf(endsAt + 10 * MINUTE)}`)),
    ).toBeInTheDocument();
    h.emit('focus:changed', OFF);
    await vi.waitFor(() => expect(screen.queryByText('Focus is on')).not.toBeInTheDocument());
    h.stop();
  });

  it('takes a change that main tells of while its first answer is on its way as the newer one', async () => {
    const waiting = gate();
    const endsAt = Date.now() + 25 * MINUTE;
    const h = await startController({
      handlers: {
        'focus:status': async () => {
          await waiting.promise;
          return OFF;
        },
      },
    });
    renderWithController(<ToolsSection />, h.controller);
    h.emit('focus:changed', { active: true, endsAt, keeping: 'none' });
    expect(await screen.findByText('Focus is on')).toBeInTheDocument();
    waiting.open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('Focus is on')).toBeInTheDocument();
    h.stop();
  });

  it('says how long is left again once a minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const endsAt = Date.now() + 3 * MINUTE;
      const { h } = await mount({
        handlers: { 'focus:status': () => ({ active: true, endsAt, keeping: 'none' }) },
      });
      expect(await screen.findByText(/3 minutes left/)).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(MINUTE);
      });
      expect(screen.getByText(/2 minutes left/)).toBeInTheDocument();
      h.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('looks at the clock again when the end that it is told moves, as when the clock of the PC is set back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.setSystemTime(new Date(2026, 10, 10, 15, 0, 0));
      const endsAt = Date.now() + 30 * MINUTE;
      const { h } = await mount({
        handlers: { 'focus:status': () => ({ active: true, endsAt, keeping: 'none' }) },
      });
      expect(await screen.findByText(/30 minutes left/)).toBeInTheDocument();
      vi.setSystemTime(new Date(2026, 10, 10, 14, 0, 0));
      h.emit('focus:changed', { active: true, endsAt: Date.now() + 30 * MINUTE, keeping: 'none' });
      expect(screen.getByText(/30 minutes left/)).toBeInTheDocument();
      h.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['windows-off', /Arranging windows is off, so no program is kept minimized/],
    ['stopped', /Keeping windows out of the way was stopped/],
    ['cannot-look', /The windows cannot be looked at now/],
    ['unavailable', /arranging windows is not there/],
  ] as const)('says what it does of the windows when it is %s', async (keeping, message) => {
    const { h } = await mount({
      handlers: {
        'focus:status': () => ({ active: true, endsAt: Date.now() + 25 * MINUTE, keeping }),
      },
    });
    expect(await screen.findByText(message)).toBeInTheDocument();
    h.stop();
  });

  it('says that it could not end focus, and shows it as it was, when main does not answer', async () => {
    const user = userEvent.setup();
    const { h } = await mount({
      handlers: {
        'focus:status': () => ({ active: true, endsAt: Date.now() + 25 * MINUTE, keeping: 'none' }),
        'focus:end': () => {
          throw new Error('main did not answer');
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'End focus' }));
    await vi.waitFor(() => expect(toastTitles()).toContain('Could not end focus mode'));
    expect(screen.getByText('Focus is on')).toBeInTheDocument();
    h.stop();
  });
});

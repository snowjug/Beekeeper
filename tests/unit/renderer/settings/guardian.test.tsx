import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { Decision } from '@shared/guardian/policy';
import { useToastStore } from '@renderer/components/Toast';
import { applyPatch } from '@renderer/settings/lib/patch';
import { GuardianSection } from '@renderer/settings/sections/GuardianSection';
import {
  asPatch,
  clearToasts,
  gate,
  makeView,
  renderWithController,
  startController,
  toastTitles,
  type Harness,
} from './support';

afterEach(clearToasts);

const ASK: Decision = {
  verdict: 'ask',
  code: 'ask-every-time',
  message: 'Your autonomy level is "Ask every time".',
  risk: 'medium',
  warnings: [],
};

const DENY: Decision = {
  verdict: 'deny',
  code: 'read-only',
  message: 'Read-only mode is on: Beekeeper answers but does not act.',
  risk: 'high',
  warnings: ['Careful.'],
};

const lastPreview = (inputs: unknown[]): unknown => inputs.at(-1);

describe('Guardian page: autonomy', () => {
  it('offers the four levels, with "Ask every time" chosen and marked as the default', async () => {
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    const radios = screen.getAllByRole('radio');
    expect(radios.map((radio) => radio.getAttribute('value'))).toEqual([
      'suggest',
      'ask',
      'ask-risky',
      'allow-list',
    ]);
    expect(screen.getByRole('radio', { name: /Ask every time/ })).toBeChecked();
    expect(screen.getByText('Default')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Suggest only/ })).not.toBeChecked();
    h.stop();
  });

  it('sends exactly one minimal patch when another level is chosen', async () => {
    const user = userEvent.setup();
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    await user.click(screen.getByRole('radio', { name: /Ask for risky steps/ }));

    expect(h.inputsOf('settings:update')).toEqual([{ guardian: { autonomy: 'ask-risky' } }]);
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /Ask for risky steps/ })).toBeChecked(),
    );
    expect(h.main.view.guardian.autonomy).toBe('ask-risky');
    h.stop();
  });

  it('warns that the allow-list is empty until a program is allowed', async () => {
    const user = userEvent.setup();
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);
    expect(screen.queryByText(/No program is allowed yet/)).toBeNull();

    await user.click(screen.getByRole('radio', { name: /Autonomous inside my allow-list/ }));
    expect(await screen.findByText(/No program is allowed yet/)).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Program' }), 'notepad');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Access for the new rule' }),
      'allow',
    );
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    await waitFor(() => expect(screen.queryByText(/No program is allowed yet/)).toBeNull());
    h.stop();
  });
});

describe('Guardian page: read-only and what agents may look at', () => {
  it('switches read-only mode with one patch', async () => {
    const user = userEvent.setup();
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    const toggle = screen.getByRole('switch', { name: 'Observe and answer, never act' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(toggle);

    expect(h.inputsOf('settings:update')).toEqual([{ guardian: { readOnly: true } }]);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    h.stop();
  });

  it('says that the commands that are spoken or typed are held to it too: those that look work, those that change are refused', async () => {
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    const description = screen.getByText(/every step that would change something is refused/);
    expect(description).toHaveTextContent(/The commands you speak or type follow the same rule/);
    expect(description).toHaveTextContent(/only look or answer .* still work/);
    expect(description).toHaveTextContent(/change something .* are refused/);
    expect(description).not.toHaveTextContent(/not affected/);
    h.stop();
  });

  it('starts with the clipboard off and the screen, the files and what runs on the PC on request, and changes one at a time', async () => {
    const user = userEvent.setup();
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    const screenSelect = screen.getByRole('combobox', { name: 'Your screen: what agents may do' });
    const clipboard = screen.getByRole('combobox', { name: 'Your clipboard: what agents may do' });
    const files = screen.getByRole('combobox', { name: 'Your files: what agents may do' });
    const pc = screen.getByRole('combobox', { name: 'What runs on this PC: what agents may do' });
    expect(screenSelect).toHaveValue('ask');
    expect(clipboard).toHaveValue('deny');
    expect(files).toHaveValue('ask');
    expect(pc).toHaveValue('ask');

    await user.selectOptions(clipboard, 'ask');
    await user.selectOptions(files, 'allow');
    await user.selectOptions(pc, 'deny');

    expect(h.inputsOf('settings:update')).toEqual([
      { guardian: { clipboardAccess: 'ask' } },
      { guardian: { fileAccess: 'allow' } },
      { guardian: { diagnosticsAccess: 'deny' } },
    ]);
    h.stop();
  });

  it('rolls a change back and says why when saving fails', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: {
        'settings:update': () => {
          throw new Error('Settings file is read-only');
        },
      },
    });
    renderWithController(<GuardianSection />, h.controller);

    const toggle = screen.getByRole('switch', { name: 'Observe and answer, never act' });
    await user.click(toggle);

    await waitFor(() => expect(toastTitles()).toEqual(['Could not save that setting']));
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    h.stop();
  });
});

describe('Guardian page: what agents read', () => {
  it('starts off, says what is hidden and what is not, and is saved as that setting alone', async () => {
    const user = userEvent.setup();
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    const toggle = screen.getByRole('switch', {
      name: 'Hide passwords and card numbers from tasks',
    });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    const description = screen.getByText(/replaced by a label such as/);
    expect(description).toHaveTextContent(/passwords, card numbers, keys and ID numbers/);
    expect(description).toHaveTextContent(
      /e-mail addresses and phone numbers are left as they are/,
    );
    expect(description).toHaveTextContent(
      /On a picture of the screen that a task takes, the lines where one was read are painted over/,
    );
    expect(description).toHaveTextContent(/what the reading misses or misreads stays on it/);

    await user.click(toggle);

    expect(h.inputsOf('settings:update')).toEqual([{ guardian: { hideSecrets: true } }]);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    h.stop();
  });
});

describe('Guardian page: the microphone', () => {
  it('is allowed as it always was, says what uses it, and is saved as that setting alone', async () => {
    const user = userEvent.setup();
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    const toggle = screen.getByRole('switch', { name: 'Allow the microphone' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/The wake word, push to talk, dictation/)).toHaveTextContent(
      /Reading answers aloud still works/,
    );

    await user.click(toggle);

    expect(h.inputsOf('settings:update')).toEqual([{ voice: { microphoneAllowed: false } }]);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    h.stop();
  });
});

describe('Guardian page: pictures you take', () => {
  it('starts off, says what is painted over and that no picture is taken where that cannot be told, and is saved as that setting alone', async () => {
    const user = userEvent.setup();
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    const toggle = screen.getByRole('switch', { name: 'Black out sensitive programs' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    const description = screen.getByText(/paint over the windows of the programs/);
    expect(description).toHaveTextContent(/Screenshots, Capture Studio and Circle to Search/);
    expect(description).toHaveTextContent(/no picture is taken/);

    await user.click(toggle);

    expect(h.inputsOf('settings:update')).toEqual([{ guardian: { coverInCaptures: true } }]);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    h.stop();
  });
});

describe('Guardian page: app rules', () => {
  it('says there are no rules yet, and lists the programs that are always off limits', async () => {
    const user = userEvent.setup();
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    expect(screen.getByText('No rules yet')).toBeInTheDocument();
    expect(screen.getByText('Always off limits')).toBeInTheDocument();
    await user.click(screen.getByText('Show the list'));
    const list = screen.getByText(/1password, bitwarden/);
    expect(list).toHaveTextContent('keepass');
    expect(list).toHaveTextContent('powershell');
    expect(list).toHaveTextContent('taskmgr');
    h.stop();
  });

  it('says that the rules are for what a task does, and not for a command the user gives', async () => {
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    expect(screen.getByText(/^These rules are for what a task does/)).toHaveTextContent(
      '“open Notepad”, is your own order and is not held to them',
    );
    expect(screen.getByText(/are never touched or captured by a task/)).toBeInTheDocument();
    h.stop();
  });

  it('adds a rule for a program, empties the form and shows the rule', async () => {
    const user = userEvent.setup();
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    await user.type(screen.getByRole('textbox', { name: 'Program' }), '  Notepad.exe ');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Access for the new rule' }),
      'allow',
    );
    await user.click(screen.getByRole('button', { name: 'Add rule' }));

    expect(h.inputsOf('settings:update')).toEqual([
      { guardian: { appRules: [{ app: 'Notepad.exe', access: 'allow' }] } },
    ]);
    expect(await screen.findByRole('combobox', { name: 'Access for Notepad.exe' })).toHaveValue(
      'allow',
    );
    expect(screen.queryByText('No rules yet')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Program' })).toHaveValue('');
    h.stop();
  });

  it('limits a rule to windows whose title contains some text', async () => {
    const user = userEvent.setup();
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    await user.type(screen.getByRole('textbox', { name: 'Program' }), 'chrome');
    await user.type(
      screen.getByRole('textbox', { name: 'Window title contains (optional)' }),
      'bank',
    );
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Access for the new rule' }),
      'never',
    );
    await user.click(screen.getByRole('button', { name: 'Add rule' }));

    expect(h.inputsOf('settings:update')).toEqual([
      { guardian: { appRules: [{ app: 'chrome', title: 'bank', access: 'never' }] } },
    ]);
    expect(
      await screen.findByText('Only windows whose title contains "bank".'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('combobox', { name: 'Access for chrome, window title contains "bank"' }),
    ).toHaveValue('never');
    h.stop();
  });

  it('changes the access of a rule, and removes it', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      view: makeView((view) => {
        view.guardian.appRules = [
          { app: 'notepad', access: 'allow' },
          { app: 'chrome', access: 'ask' },
        ];
      }),
    });
    renderWithController(<GuardianSection />, h.controller);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Access for chrome' }), 'never');
    expect(h.inputsOf('settings:update')).toEqual([
      {
        guardian: {
          appRules: [
            { app: 'notepad', access: 'allow' },
            { app: 'chrome', access: 'never' },
          ],
        },
      },
    ]);

    await user.click(screen.getByRole('button', { name: 'Remove the rule for notepad' }));
    expect(h.inputsOf('settings:update').at(-1)).toEqual({
      guardian: { appRules: [{ app: 'chrome', access: 'never' }] },
    });
    await waitFor(() =>
      expect(screen.queryByRole('combobox', { name: 'Access for notepad' })).toBeNull(),
    );
    h.stop();
  });

  it('replaces the rule of a program that is already listed instead of adding a second one', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      view: makeView((view) => {
        view.guardian.appRules = [{ app: 'notepad', access: 'allow' }];
      }),
    });
    renderWithController(<GuardianSection />, h.controller);

    await user.type(screen.getByRole('textbox', { name: 'Program' }), 'NOTEPAD.EXE');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Access for the new rule' }),
      'never',
    );
    await user.click(screen.getByRole('button', { name: 'Add rule' }));

    expect(h.inputsOf('settings:update')).toEqual([
      { guardian: { appRules: [{ app: 'NOTEPAD.EXE', access: 'never' }] } },
    ]);
    h.stop();
  });

  it.each([
    ['', 'Enter the program name, for example notepad.'],
    ['a/b', 'Use the program name only: letters, digits, spaces and . ( ) + & -'],
    ['KeePass.exe', 'That program is always off limits, so it needs no rule.'],
  ])('refuses the program %j and says why', async (program, message) => {
    const user = userEvent.setup();
    const h = await startController({ section: 'guardian' });
    renderWithController(<GuardianSection />, h.controller);

    const input = screen.getByRole('textbox', { name: 'Program' });
    if (program !== '') await user.type(input, program);
    await user.click(screen.getByRole('button', { name: 'Add rule' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(h.inputsOf('settings:update')).toHaveLength(0);
    h.stop();
  });

  it('refuses a rule beyond the limit of one hundred', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      view: makeView((view) => {
        view.guardian.appRules = Array.from({ length: 100 }, (_, index) => ({
          app: `app${index}`,
          access: 'ask' as const,
        }));
      }),
    });
    renderWithController(<GuardianSection />, h.controller);

    await user.type(screen.getByRole('textbox', { name: 'Program' }), 'one-too-many');
    await user.click(screen.getByRole('button', { name: 'Add rule' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('You can have up to 100 rules.');
    expect(h.inputsOf('settings:update')).toHaveLength(0);
    h.stop();
  });
});

describe('Guardian page: try it', () => {
  it('asks Guardian about a click as soon as the page opens, and shows the answer', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: { 'guardian:preview': () => ASK },
    });
    renderWithController(<GuardianSection />, h.controller);

    expect(await screen.findByText('Asks you first')).toBeInTheDocument();
    expect(
      screen.getByText(/Your autonomy level is "Ask every time"\. Risk: medium\./),
    ).toBeInTheDocument();
    expect(h.inputsOf('guardian:preview')).toEqual([{ kind: 'input.click' }]);
    h.stop();
  });

  it('sends what the step touches, and shows refusals and warnings', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: { 'guardian:preview': () => DENY },
    });
    renderWithController(<GuardianSection />, h.controller);

    await user.type(screen.getByRole('textbox', { name: 'Program it touches' }), 'mail');
    await user.type(screen.getByRole('textbox', { name: 'Window title' }), 'Inbox');
    await user.type(screen.getByRole('textbox', { name: 'Button or control text' }), 'Send');
    await user.click(screen.getByRole('checkbox', { name: 'It is a password field' }));

    await waitFor(() =>
      expect(lastPreview(h.inputsOf('guardian:preview'))).toEqual({
        kind: 'input.click',
        target: { app: 'mail', title: 'Inbox', label: 'Send', passwordField: true },
      }),
    );
    expect(await screen.findByText('Refused')).toBeInTheDocument();
    expect(
      screen.getByText(
        /Read-only mode is on: Beekeeper answers but does not act\. Careful\. Risk: high\./,
      ),
    ).toBeInTheDocument();
    h.stop();
  });

  it('asks for a file or folder only for steps on files, and leaves the path out for the others', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: { 'guardian:preview': () => ASK },
    });
    renderWithController(<GuardianSection />, h.controller);
    expect(screen.queryByRole('textbox', { name: 'File or folder' })).toBeNull();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Kind of step' }), 'file.delete');
    const path = await screen.findByRole('textbox', { name: 'File or folder' });
    await user.type(path, 'C:\\Users\\me\\a.txt');
    await waitFor(() =>
      expect(lastPreview(h.inputsOf('guardian:preview'))).toEqual({
        kind: 'file.delete',
        target: { path: 'C:\\Users\\me\\a.txt' },
      }),
    );

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Kind of step' }),
      'input.scroll',
    );
    await waitFor(() =>
      expect(lastPreview(h.inputsOf('guardian:preview'))).toEqual({ kind: 'input.scroll' }),
    );
    expect(screen.queryByRole('textbox', { name: 'File or folder' })).toBeNull();
    h.stop();
  });

  it('lists every kind of step with its risk', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: { 'guardian:preview': () => ASK },
    });
    renderWithController(<GuardianSection />, h.controller);
    const options = within(screen.getByRole('combobox', { name: 'Kind of step' })).getAllByRole(
      'option',
    );
    expect(options.length).toBeGreaterThan(25);
    expect(options.map((option) => option.textContent)).toEqual(
      expect.arrayContaining([
        'Click (medium)',
        'Delete a file (high)',
        'Shut down the PC (critical)',
      ]),
    );
    h.stop();
  });

  it('shows only the answer to the latest question when answers arrive out of order', async () => {
    const user = userEvent.setup();
    const slow = gate();
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:preview': async (input) => {
          if (input.kind === 'input.click') {
            await slow.promise;
            return ASK;
          }
          return DENY;
        },
      },
    });
    renderWithController(<GuardianSection />, h.controller);
    await waitFor(() => expect(h.inputsOf('guardian:preview')).toHaveLength(1));

    await user.selectOptions(screen.getByRole('combobox', { name: 'Kind of step' }), 'file.delete');
    expect(await screen.findByText('Refused')).toBeInTheDocument();
    slow.open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText('Refused')).toBeInTheDocument();
    expect(screen.queryByText('Asks you first')).toBeNull();
    h.stop();
  });

  it('says so when Guardian cannot answer', async () => {
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:preview': () => {
          throw new Error('boom');
        },
      },
    });
    renderWithController(<GuardianSection />, h.controller);
    expect(
      await screen.findByText('Guardian could not answer right now. Try again in a moment.'),
    ).toBeInTheDocument();
    h.stop();
  });

  it('asks again when the settings change, though nothing about the step was touched', async () => {
    const user = userEvent.setup();
    const held: { main?: Harness['main'] } = {};
    const h = await startController({
      section: 'guardian',
      handlers: { 'guardian:preview': () => (held.main?.view.guardian.readOnly ? DENY : ASK) },
    });
    held.main = h.main;
    renderWithController(<GuardianSection />, h.controller);
    expect(await screen.findByText('Asks you first')).toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Observe and answer, never act' }));
    expect(await screen.findByText('Refused')).toBeInTheDocument();
    expect(screen.queryByText('Asks you first')).toBeNull();
    expect(lastPreview(h.inputsOf('guardian:preview'))).toEqual({ kind: 'input.click' });

    await user.click(screen.getByRole('switch', { name: 'Observe and answer, never act' }));
    expect(await screen.findByText('Asks you first')).toBeInTheDocument();
    expect(screen.queryByText('Refused')).toBeNull();
    h.stop();
  });

  it('asks again for a new level and for a new rule, and not for a setting that is none of Guardian’s', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: { 'guardian:preview': () => ASK },
    });
    renderWithController(<GuardianSection />, h.controller);
    await waitFor(() => expect(h.inputsOf('guardian:preview')).toHaveLength(1));

    await user.click(screen.getByRole('radio', { name: /Ask for risky steps/ }));
    await waitFor(() => expect(h.inputsOf('guardian:preview')).toHaveLength(2));

    await user.type(screen.getByRole('textbox', { name: 'Program' }), 'notepad');
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    await waitFor(() => expect(h.inputsOf('guardian:preview')).toHaveLength(3));

    await h.controller.update({ general: { units: 'imperial' } });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(h.inputsOf('guardian:preview')).toHaveLength(3);
    h.stop();
  });

  it('waits until the change is confirmed, since Guardian answers from what it holds, and not from what is being saved', async () => {
    const user = userEvent.setup();
    const hold = gate();
    const held: { main?: Harness['main'] } = {};
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:preview': () => (held.main?.view.guardian.readOnly ? DENY : ASK),
        'settings:update': async (patch) => {
          await hold.promise;
          if (held.main === undefined) throw new Error('not started');
          held.main.view = applyPatch(held.main.view, asPatch(patch));
          return held.main.view;
        },
      },
    });
    held.main = h.main;
    renderWithController(<GuardianSection />, h.controller);
    expect(await screen.findByText('Asks you first')).toBeInTheDocument();
    const asked = h.inputsOf('guardian:preview').length;

    await user.click(screen.getByRole('switch', { name: 'Observe and answer, never act' }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(h.inputsOf('guardian:preview')).toHaveLength(asked);

    hold.open();
    expect(await screen.findByText('Refused')).toBeInTheDocument();
    h.stop();
  });

  it('does not show the answer to the old settings while the new ones are asked, though the answer to them is slow (c-ui 014240 F1)', async () => {
    const user = userEvent.setup();
    const slow = gate();
    const held: { main?: Harness['main'] } = {};
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:preview': async () => {
          if (held.main?.view.guardian.readOnly) {
            await slow.promise;
            return DENY;
          }
          return ASK;
        },
      },
    });
    held.main = h.main;
    renderWithController(<GuardianSection />, h.controller);
    expect(await screen.findByText('Asks you first')).toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Observe and answer, never act' }));
    await waitFor(() => expect(h.inputsOf('guardian:preview')).toHaveLength(2));
    // Read-only mode is confirmed and Guardian is being asked again: what it said before is not what it says now.
    expect(screen.queryByText('Asks you first')).toBeNull();
    expect(screen.getByText('Asking...')).toBeInTheDocument();

    slow.open();
    expect(await screen.findByText('Refused')).toBeInTheDocument();
    expect(screen.queryByText('Asking...')).toBeNull();
    h.stop();
  });

  it('does not show the answer to another step while the one that was typed is asked', async () => {
    const user = userEvent.setup();
    const slow = gate();
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:preview': async (input) => {
          if (input.target?.app === 'mail') {
            await slow.promise;
            return DENY;
          }
          return ASK;
        },
      },
    });
    renderWithController(<GuardianSection />, h.controller);
    expect(await screen.findByText('Asks you first')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Program it touches' }), 'mail');
    expect(screen.queryByText('Asks you first')).toBeNull();
    expect(screen.getByText('Asking...')).toBeInTheDocument();

    slow.open();
    expect(await screen.findByText('Refused')).toBeInTheDocument();
    h.stop();
  });

  it('drops the answer that was asked under settings that have changed since, if it comes late', async () => {
    const user = userEvent.setup();
    const slow = gate();
    const held: { main?: Harness['main'] } = {};
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:preview': async () => {
          const guardian = held.main?.view.guardian;
          if (guardian?.readOnly) return DENY;
          if (guardian?.autonomy === 'ask-risky') await slow.promise;
          return ASK;
        },
      },
    });
    held.main = h.main;
    renderWithController(<GuardianSection />, h.controller);
    expect(await screen.findByText('Asks you first')).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: /Ask for risky steps/ }));
    await waitFor(() => expect(h.inputsOf('guardian:preview')).toHaveLength(2));
    await user.click(screen.getByRole('switch', { name: 'Observe and answer, never act' }));
    expect(await screen.findByText('Refused')).toBeInTheDocument();

    slow.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText('Refused')).toBeInTheDocument();
    expect(screen.queryByText('Asks you first')).toBeNull();
    h.stop();
  });
});

describe('Guardian page: emergency stop', () => {
  it('stops everything and says what it reached', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:preview': () => ASK,
        'guardian:stop': () => ({ cancelled: 2, incomplete: false, durationMs: 3 }),
      },
    });
    renderWithController(<GuardianSection />, h.controller);

    await user.click(screen.getByRole('button', { name: 'Stop now' }));

    await waitFor(() => expect(toastTitles()).toEqual(['Stopped: 2 things cancelled in 3 ms']));
    expect(useToastStore.getState().toasts[0]?.tone).toBe('success');
    expect(h.inputsOf('guardian:stop')).toHaveLength(1);
    h.stop();
  });

  it('says when nothing was running', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:preview': () => ASK,
        'guardian:stop': () => ({ cancelled: 0, incomplete: false, durationMs: 0 }),
      },
    });
    renderWithController(<GuardianSection />, h.controller);
    await user.click(screen.getByRole('button', { name: 'Stop now' }));
    await waitFor(() => expect(toastTitles()).toEqual(['Nothing was running']));
    h.stop();
  });

  // c-wire 222913 F2: a stop that reached something and could not end all of it (the programs of the screen engine, when what they started could not be
  // ended) is not a success: what it reached was asked to stop, and some of it may run still. It is said as a warning that stays long enough to be read,
  // and says what to do, since the next stop tries again.
  it.each([
    [
      'cancelled something',
      { cancelled: 2, incomplete: true, durationMs: 3 },
      '2 things cancelled in 3 ms, but something may still be running. Press Stop now again, and if it stays, restart Beekeeper.',
    ],
    [
      'cancelled nothing that it could count',
      { cancelled: 0, incomplete: true, durationMs: 1 },
      'Something may still be running. Press Stop now again, and if it stays, restart Beekeeper.',
    ],
  ])(
    'warns that not all of it could be stopped, and does not say that it stopped or that nothing was running, when it %s',
    async (_what, answer, message) => {
      const user = userEvent.setup();
      const h = await startController({
        section: 'guardian',
        handlers: { 'guardian:preview': () => ASK, 'guardian:stop': () => answer },
      });
      renderWithController(<GuardianSection />, h.controller);

      await user.click(screen.getByRole('button', { name: 'Stop now' }));

      await waitFor(() => expect(toastTitles()).toEqual(['Not everything could be stopped']));
      const toast = useToastStore.getState().toasts[0];
      expect(toast?.tone).toBe('warning');
      expect(toast?.message).toBe(message);
      expect(toast?.durationMs).toBeGreaterThan(4_000);
      h.stop();
    },
  );

  it('reports a stop that could not be issued', async () => {
    const user = userEvent.setup();
    const h = await startController({
      section: 'guardian',
      handlers: {
        'guardian:preview': () => ASK,
        'guardian:stop': () => {
          throw new Error('The main process is busy');
        },
      },
    });
    renderWithController(<GuardianSection />, h.controller);
    await user.click(screen.getByRole('button', { name: 'Stop now' }));
    await waitFor(() => expect(toastTitles()).toEqual(['Could not stop']));
    h.stop();
  });
});

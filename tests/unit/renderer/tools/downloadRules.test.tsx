import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { RULES_GROUP_TITLE, type DownloadRule } from '@shared/hive/tools/downloadRules';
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

const INVOICES: DownloadRule = {
  folder: 'Invoices',
  extensions: ['pdf'],
  nameContains: ['invoice', 'receipt'],
};
const SLIDES: DownloadRule = { folder: 'Slides', extensions: ['pptx', 'key'], nameContains: [] };
const PAPERS: DownloadRule = { folder: 'Papers', extensions: ['pdf'], nameContains: [] };

const withRules = (...rules: DownloadRule[]) =>
  makeView((view) => {
    view.tools.downloadRules = rules;
  });

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  fields: { folder?: string; extensions?: string; words?: string },
) {
  // user.type refuses an empty string, and an empty field is the point of some cases
  if (fields.folder) {
    await user.type(screen.getByRole('textbox', { name: 'Folder' }), fields.folder);
  }
  if (fields.extensions) {
    await user.type(
      screen.getByRole('textbox', { name: 'Kinds of file (optional)' }),
      fields.extensions,
    );
  }
  if (fields.words) {
    await user.type(
      screen.getByRole('textbox', { name: 'Words in the name (optional)' }),
      fields.words,
    );
  }
}

describe('Settings > Tools > Rules for Downloads', () => {
  it('has no rule in a fresh install, and says how the rules are used', async () => {
    const { h } = await mount();
    expect(screen.getByRole('heading', { name: RULES_GROUP_TITLE })).toBeInTheDocument();
    expect(screen.getByText('No rules yet')).toBeInTheDocument();
    expect(screen.getByText(/the first rule that it fits/)).toBeInTheDocument();
    expect(screen.getByText(/by type” to leave the rules out/)).toBeInTheDocument();
    h.stop();
  });

  it('lists the rules that there are, in order, in words that say which files go where', async () => {
    const { h } = await mount({ view: withRules(INVOICES, SLIDES) });
    expect(screen.getByText('1. Invoices')).toBeInTheDocument();
    expect(screen.getByText('.pdf files with invoice or receipt in the name')).toBeInTheDocument();
    expect(screen.getByText('2. Slides')).toBeInTheDocument();
    expect(screen.getByText('.pptx and .key files')).toBeInTheDocument();
    expect(screen.queryByText('No rules yet')).not.toBeInTheDocument();
    h.stop();
  });

  it('adds a rule from what is typed with one patch that holds the whole list, and clears the fields', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await fill(user, { folder: ' Invoices ', extensions: '.PDF', words: 'invoice, receipt' });
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { downloadRules: [INVOICES] } }]);
    expect(h.main.view.tools.downloadRules).toEqual([INVOICES]);
    expect(screen.getByText('1. Invoices')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Folder' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Kinds of file (optional)' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Words in the name (optional)' })).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await fill(user, { folder: 'Slides', extensions: 'pptx key' });
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(h.main.view.tools.downloadRules).toEqual([INVOICES, SLIDES]);
    h.stop();
  });

  it.each([
    [{ folder: '', extensions: 'pdf' }, 'Give the folder a name.'],
    [{ folder: 'Work\\Invoices', extensions: 'pdf' }, 'A folder name cannot have any of these'],
    [
      { folder: 'Invoices' },
      'Say which files: an extension such as pdf, or words that the name holds.',
    ],
    [{ folder: 'Invoices', extensions: 'p d f!' }, '“f!” is not an extension.'],
  ])(
    'says why it cannot make a rule of %j, and sends nothing, and keeps what was typed',
    async (fields, message) => {
      const user = userEvent.setup();
      const { h } = await mount();
      await fill(user, fields);
      await user.click(screen.getByRole('button', { name: 'Add rule' }));
      expect(screen.getByRole('alert')).toHaveTextContent(message);
      expect(h.inputsOf('settings:update')).toEqual([]);
      expect(screen.getByRole('textbox', { name: 'Folder' })).toHaveValue(fields.folder);
      h.stop();
    },
  );

  it('refuses a rule that is there already, however its letters are cased or its words are ordered', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ view: withRules(INVOICES) });
    await fill(user, { folder: 'invoices', extensions: 'PDF', words: 'Receipt, invoice' });
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(screen.getByRole('alert')).toHaveTextContent('That rule is there already.');
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('refuses the twenty-first rule', async () => {
    const user = userEvent.setup();
    const twenty = Array.from({ length: 20 }, (_, n) => ({
      ...SLIDES,
      folder: `Folder ${String(n)}`,
    }));
    const { h } = await mount({ view: withRules(...twenty) });
    await fill(user, { folder: 'One more', extensions: 'txt' });
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'You can have 20 rules at most. Remove one first.',
    );
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('removes a rule, and the list that is sent is the one without it', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ view: withRules(INVOICES, SLIDES) });
    await user.click(screen.getByRole('button', { name: 'Remove the rule for Invoices' }));
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { downloadRules: [SLIDES] } }]);
    expect(screen.queryByText('Invoices', { exact: false })).not.toBeInTheDocument();
    expect(screen.getByText('1. Slides')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove the rule for Slides' }));
    expect(h.main.view.tools.downloadRules).toEqual([]);
    expect(screen.getByText('No rules yet')).toBeInTheDocument();
    h.stop();
  });

  it('moves a rule up, since the first rule that a file fits is the one that counts, and cannot move the first', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ view: withRules(INVOICES, SLIDES) });
    expect(screen.getByRole('button', { name: 'Move the rule for Invoices up' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Move the rule for Slides up' }));
    expect(h.inputsOf('settings:update')).toEqual([
      { tools: { downloadRules: [SLIDES, INVOICES] } },
    ]);
    expect(screen.getByText('1. Slides')).toBeInTheDocument();
    expect(screen.getByText('2. Invoices')).toBeInTheDocument();
    h.stop();
  });

  it('keeps the keyboard focus on a rule that is moved, so that the same key moves it again', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ view: withRules(INVOICES, SLIDES, PAPERS) });
    screen.getByRole('button', { name: 'Move the rule for Papers up' }).focus();
    await user.keyboard(' ');
    expect(screen.getByRole('button', { name: 'Move the rule for Papers up' })).toHaveFocus();
    await user.keyboard(' ');
    expect(h.main.view.tools.downloadRules).toEqual([PAPERS, INVOICES, SLIDES]);
    // At the top there is nowhere to go: the button keeps the focus, which a disabled one would drop, and moves nothing.
    const top = screen.getByRole('button', { name: 'Move the rule for Papers up' });
    expect(top).toHaveFocus();
    expect(top).toBeEnabled();
    expect(top).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard(' ');
    expect(h.main.view.tools.downloadRules).toEqual([PAPERS, INVOICES, SLIDES]);
    // Once the focus has gone elsewhere it is the first rule's button as any other time.
    await user.tab();
    expect(top).toBeDisabled();
    h.stop();
  });

  it('follows one of two equal rules up, past its twin and on', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ view: withRules(INVOICES, SLIDES, SLIDES) });
    const ups = () => screen.getAllByRole('button', { name: 'Move the rule for Slides up' });
    ups()[1]?.focus();
    await user.keyboard(' ');
    expect(ups()[0]).toHaveFocus();
    await user.keyboard(' ');
    expect(h.main.view.tools.downloadRules).toEqual([SLIDES, INVOICES, SLIDES]);
    expect(ups()[0]).toHaveFocus();
    h.stop();
  });

  it('takes the message back once the next rule that is typed is a good one', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Give the folder a name.');
    await fill(user, { folder: 'Slides', extensions: 'pptx key' });
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(h.main.view.tools.downloadRules).toEqual([SLIDES]);
    h.stop();
  });

  it('lists two rules that are the same, as a hand-written file may have them, and removes only the one that was asked for', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ view: withRules(SLIDES, INVOICES, SLIDES) });
    expect(screen.getByText('1. Slides')).toBeInTheDocument();
    expect(screen.getByText('3. Slides')).toBeInTheDocument();
    const removers = screen.getAllByRole('button', { name: 'Remove the rule for Slides' });
    expect(removers).toHaveLength(2);
    // The second of the two buttons is the one of rule 3.
    const last = removers.at(-1);
    if (last === undefined) throw new Error('no button that removes the last rule');
    await user.click(last);
    expect(h.main.view.tools.downloadRules).toEqual([SLIDES, INVOICES]);
    h.stop();
  });

  it('says that the rules are used only when organizing files is on, and not once it is', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    expect(
      screen.getByText(/They are used when “Organize files and folders” is on\./),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Organize files and folders' }));
    expect(
      screen.queryByText(/They are used when “Organize files and folders” is on\./),
    ).not.toBeInTheDocument();
    h.stop();
  });
});

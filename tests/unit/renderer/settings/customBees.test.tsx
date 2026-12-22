import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { CustomBee } from '@shared/hive/agents/custom';
import { AiSection } from '@renderer/settings/sections/AiSection';
import { applyPatch } from '@renderer/settings/lib/patch';
import {
  asPatch,
  clearToasts,
  gate,
  makeView,
  renderWithController,
  startController,
  type Handlers,
  type Harness,
} from './support';

afterEach(clearToasts);

/** The harness of the test that is being run, for a handler that is made before the harness is. */
const pending: { h?: Harness } = {};

// AG-14: the page of the bees that the user makes: a list, a form, and nothing that the user cannot see before it is saved.

const STANDUP: CustomBee = {
  id: 'bk3j9x',
  name: 'Standup',
  purpose: 'Writes my daily standup note.',
  prompt: 'Keep it to three lines.',
  kits: ['notes'],
  maxSteps: 4,
  enabled: true,
};
const UMBRELLA: CustomBee = {
  id: 'bk3j9y',
  name: 'Umbrella',
  purpose: 'Says whether I need an umbrella.',
  prompt: '',
  kits: ['web-lookup'],
  maxSteps: 3,
  enabled: false,
};

type View = Parameters<NonNullable<Parameters<typeof makeView>[0]>>[0];

const configured =
  (ai: Partial<View['ai']>) =>
  (view: View): void => {
    Object.assign(view.ai, ai);
  };

const TEAM = { agentEnabled: true, agentTeamEnabled: true };

async function mount(ai: Partial<View['ai']> = TEAM, handlers: Handlers = {}) {
  const h = await startController({ view: makeView(configured(ai)), handlers });
  const ui = renderWithController(<AiSection />, h.controller);
  return { h, ...ui };
}

const card = (): HTMLElement => screen.getByRole('group', { name: 'Your own bees' });
const editor = (name: string): HTMLElement => screen.getByRole('group', { name });
const saved = (h: Harness): CustomBee[] => h.main.view.ai.customBees;

async function fill(
  form: HTMLElement,
  fields: { name?: string; purpose?: string; prompt?: string },
) {
  const user = userEvent.setup();
  if (fields.name !== undefined) {
    await user.type(within(form).getByRole('textbox', { name: 'Name' }), fields.name);
  }
  if (fields.purpose !== undefined) {
    await user.type(within(form).getByRole('textbox', { name: 'What it is for' }), fields.purpose);
  }
  if (fields.prompt !== undefined) {
    await user.type(
      within(form).getByRole('textbox', { name: 'Instructions (optional)' }),
      fields.prompt,
    );
  }
}

describe('when the page of the bees of the user is there', () => {
  it('is not shown while the bees do not help and there is none', async () => {
    const { h } = await mount({ agentEnabled: true });
    expect(screen.queryByRole('group', { name: 'Your own bees' })).toBeNull();
    h.stop();
  });

  it('is shown when the bees help, and says that there is none yet, and how many may be made', async () => {
    const { h } = await mount();
    const group = within(card());
    expect(group.getByText('No bees of your own yet')).toBeInTheDocument();
    expect(group.getByRole('button', { name: 'Add a bee' })).toBeEnabled();
    expect(group.getByText(/up to 6 bees/i)).toBeInTheDocument();
    h.stop();
  });

  it('is shown when there are bees, though the bees do not help, so that they can be changed, and says that none is asked for then', async () => {
    const { h } = await mount({ customBees: [STANDUP] });
    const group = within(card());
    expect(group.getByText('Standup')).toBeInTheDocument();
    expect(group.getByText(/only asked for while/i)).toBeInTheDocument();
    h.stop();
  });

  it('does not say that none is asked for when the bees help', async () => {
    const { h } = await mount({ ...TEAM, customBees: [STANDUP] });
    expect(within(card()).queryByText(/only asked for while/i)).toBeNull();
    h.stop();
  });

  it('does not speak of bees that are not asked for when there is none, though the bees help and the tasks are not planned', async () => {
    const { h } = await mount({ agentTeamEnabled: true });
    expect(within(card()).getByText('No bees of your own yet')).toBeInTheDocument();
    expect(within(card()).queryByText(/only asked for while/i)).toBeNull();
    h.stop();
  });

  it('says what a bee of the user is, what it can and cannot do, and where its words go, as it is', async () => {
    const { h } = await mount();
    const text = card().parentElement?.textContent ?? '';
    expect(text).toMatch(/only the tools that you choose/i);
    expect(text).toMatch(/Guardian looks at every step/i);
    expect(text).toMatch(
      /reads this PC .* never gets the internet, your browser or your mail app/i,
    );
    expect(text).toMatch(/stays? in your settings on this PC/i);
    expect(text).toMatch(/not shared or exported/i);
    expect(text).toMatch(/language model that you chose/i);
    expect(text).toMatch(/may repeat them in an answer/i);
    expect(text).toMatch(/stops a task that has that bee at work/i);
    h.stop();
  });
});

describe('the list of the bees', () => {
  it('shows each bee with what it is for, its tools and what they do, and a switch that says whether it is on', async () => {
    const { h } = await mount({ ...TEAM, customBees: [STANDUP, UMBRELLA] });
    const group = within(card());
    expect(group.getByText('Writes my daily standup note.')).toBeInTheDocument();
    expect(group.getByText('Tools: Notes')).toBeInTheDocument();
    expect(group.getByText('Tools: Weather and dictionary')).toBeInTheDocument();
    expect(group.getByText('Does things on this PC')).toBeInTheDocument();
    expect(group.getByText('Reads this PC')).toBeInTheDocument();
    expect(group.getByText('Uses the internet, your browser or your mail app')).toBeInTheDocument();
    expect(group.getByRole('switch', { name: 'Use Standup' })).toBeChecked();
    expect(group.getByRole('switch', { name: 'Use Umbrella' })).not.toBeChecked();
    expect(group.getByRole('button', { name: 'Edit Standup' })).toBeInTheDocument();
    expect(group.getByRole('button', { name: 'Remove Umbrella' })).toBeInTheDocument();
    h.stop();
  });

  it('is saved as the list alone, with only the bee that was switched changed, when a bee is switched off and on again', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ ...TEAM, customBees: [STANDUP, UMBRELLA] });
    const toggle = within(card()).getByRole('switch', { name: 'Use Standup' });

    await user.click(toggle);
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(1));
    expect(h.inputsOf('settings:update')[0]).toEqual({
      ai: { customBees: [{ ...STANDUP, enabled: false }, UMBRELLA] },
    });
    expect(toggle).not.toBeChecked();

    await user.click(toggle);
    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(2));
    expect(h.inputsOf('settings:update')[1]).toEqual({
      ai: { customBees: [STANDUP, UMBRELLA] },
    });
    h.stop();
  });

  it('removes a bee after a second press, and only that bee', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ ...TEAM, customBees: [STANDUP, UMBRELLA] });

    await user.click(within(card()).getByRole('button', { name: 'Remove Standup' }));
    expect(h.inputsOf('settings:update')).toEqual([]);
    await user.click(within(card()).getByRole('button', { name: 'Yes, remove Standup' }));

    await waitFor(() => expect(saved(h)).toEqual([UMBRELLA]));
    expect(h.inputsOf('settings:update')).toEqual([{ ai: { customBees: [UMBRELLA] } }]);
    expect(within(card()).queryByText('Standup')).toBeNull();
    h.stop();
  });

  it('does not offer a seventh bee, and says so', async () => {
    const six = ['bk3j91', 'bk3j92', 'bk3j93', 'bk3j94', 'bk3j95', 'bk3j96'].map(
      (id, at): CustomBee => ({ ...STANDUP, id, name: `Bee ${at + 1}` }),
    );
    const { h } = await mount({ ...TEAM, customBees: six });
    const group = within(card());
    expect(group.getByRole('button', { name: 'Add a bee' })).toBeDisabled();
    expect(group.getByText(/Remove one to make another/i)).toBeInTheDocument();
    h.stop();
  });
});

describe('making a bee', () => {
  it('opens a form on the name, and saves the bee with an id of its own and its tools in the order that they are offered', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));

    const form = editor('New bee');
    expect(within(form).getByRole('textbox', { name: 'Name' })).toHaveFocus();
    await fill(form, {
      name: 'Standup',
      purpose: 'Writes my daily standup note.',
      prompt: 'Keep it to three lines.',
    });
    await user.click(within(form).getByRole('checkbox', { name: 'Notes' }));
    await user.click(within(form).getByRole('checkbox', { name: 'Timers, alarms and reminders' }));
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(1));
    expect(h.inputsOf('settings:update')[0]).toEqual({
      ai: {
        customBees: [
          {
            id: expect.stringMatching(/^b[a-z0-9]{5}$/) as unknown,
            name: 'Standup',
            purpose: 'Writes my daily standup note.',
            prompt: 'Keep it to three lines.',
            kits: ['timers', 'notes'],
            maxSteps: 4,
            enabled: true,
          },
        ],
      },
    });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'New bee' })).toBeNull());
    expect(within(card()).getByText('Standup')).toBeInTheDocument();
    expect(within(card()).getByRole('button', { name: 'Edit Standup' })).toHaveFocus();
    h.stop();
  });

  it('takes the number of steps that was chosen', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = editor('New bee');
    await fill(form, { name: 'Sums', purpose: 'Works things out.' });
    await user.click(within(form).getByRole('checkbox', { name: 'Sums, units and the time' }));
    const steps = within(form).getByRole('combobox', { name: 'Most steps for one part of a task' });
    expect(steps).toHaveValue('4');
    await user.selectOptions(steps, '7');
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    await waitFor(() => expect(saved(h)).toHaveLength(1));
    expect(saved(h)[0]).toMatchObject({ name: 'Sums', kits: ['calc'], maxSteps: 7 });
    h.stop();
  });

  it('says what is wrong, field by field, and sends nothing, and puts the cursor on the first field that is wrong', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = editor('New bee');

    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    expect(within(form).getByText('Give the bee a name.')).toBeInTheDocument();
    expect(within(form).getByText(/Say in one line what the bee is for/)).toBeInTheDocument();
    expect(within(form).getByText('Choose at least one tool.')).toBeInTheDocument();
    expect(within(form).getByRole('textbox', { name: 'Name' })).toHaveFocus();
    expect(within(form).getByRole('textbox', { name: 'Name' })).toBeInvalid();
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('tells a person who uses a screen reader, with each field, what it is for and what is wrong with it', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = within(editor('New bee'));
    const name = form.getByRole('textbox', { name: 'Name' });
    const prompt = form.getByRole('textbox', { name: 'Instructions (optional)' });

    expect(name).toHaveAccessibleDescription(/2 to 24 letters, digits, spaces or hyphens/);
    expect(prompt).toHaveAccessibleDescription(/Do not write a password or a key here/);
    expect(prompt).toHaveAccessibleDescription(/0 of 800 characters/);
    expect(form.getByRole('group', { name: 'Tools of the bee' })).toHaveAccessibleDescription(
      /these tools and no other/,
    );

    await user.click(form.getByRole('button', { name: 'Save bee' }));
    expect(name).toHaveAccessibleDescription(/2 to 24 letters.*Give the bee a name\./);
    expect(form.getByRole('group', { name: 'Tools of the bee' })).toHaveAccessibleDescription(
      /Choose at least one tool\./,
    );
    h.stop();
  });

  it('says that a password or a key is not to be written there, and sends nothing', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = editor('New bee');
    await fill(form, { name: 'Keeper', purpose: 'Keeps my password: hunter2swordfish' });
    await user.click(within(form).getByRole('checkbox', { name: 'Sums, units and the time' }));
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    expect(within(form).getByText(/looks like a password or a key/i)).toBeInTheDocument();
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('says it on the name too, when a key was written there: the name goes to the models', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = editor('New bee');
    // Made here, so that no literal that looks like a secret is committed.
    await fill(form, {
      name: ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
      purpose: 'Tells me the time.',
    });
    await user.click(within(form).getByRole('checkbox', { name: 'Sums, units and the time' }));
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    expect(within(form).getByRole('textbox', { name: 'Name' })).toHaveAccessibleDescription(
      /looks like a password or a key/i,
    );
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('says that a name is taken, whatever the capitals, and keeps the form', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ ...TEAM, customBees: [STANDUP] });
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = editor('New bee');
    await fill(form, { name: 'STANDUP', purpose: 'Another one.' });
    await user.click(within(form).getByRole('checkbox', { name: 'Notes' }));
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    expect(within(form).getByText('You already have a bee called that.')).toBeInTheDocument();
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('counts the characters of the instructions, and says when there are too many', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = editor('New bee');
    const box = within(form).getByRole('textbox', { name: 'Instructions (optional)' });
    expect(within(form).getByText('0 / 800')).toBeInTheDocument();
    await user.click(box);
    await user.paste('x'.repeat(801));
    expect(within(form).getByText('801 / 800')).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));
    expect(within(form).getByText('Keep the instructions to 800 characters.')).toBeInTheDocument();
    h.stop();
  });
});

describe('the tools of a bee, and the wall', () => {
  async function open() {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = within(editor('New bee'));
    return { user, h, form };
  }

  it('offers each tool that a bee of the user may have, with what it does and what it touches, and no other', async () => {
    const { h, form } = await open();
    expect(form.getAllByRole('checkbox')).toHaveLength(9);
    expect(form.getByRole('checkbox', { name: 'What is on this PC' })).toHaveAccessibleDescription(
      /Reads this PC/,
    );
    expect(form.getByRole('checkbox', { name: 'Web pages' })).toHaveAccessibleDescription(
      /Uses the internet, your browser or your mail app/,
    );
    expect(form.getByRole('checkbox', { name: 'Notes' })).toHaveAccessibleDescription(
      /told what the note said.*Reads this PC.*Does things on this PC/,
    );
    expect(form.queryByRole('checkbox', { name: /close|erase|power|screen|memory/i })).toBeNull();
    h.stop();
  });

  it('does not let a tool that reads this PC be chosen with one that can carry words out, and says why', async () => {
    const { user, h, form } = await open();
    const local = form.getByRole('checkbox', { name: 'What is on this PC' });
    const out = [
      form.getByRole('checkbox', { name: 'Web pages' }),
      form.getByRole('checkbox', { name: 'Weather and dictionary' }),
      form.getByRole('checkbox', { name: 'Open apps, sites and files' }),
      form.getByRole('checkbox', { name: 'E-mail drafts' }),
    ];

    await user.click(local);
    expect(local).toBeChecked();
    for (const box of out) {
      expect(box).toBeDisabled();
      expect(box).toHaveAccessibleDescription(/reads this PC cannot also use the internet/i);
    }
    // The tools that touch nothing of the user, and the ones that read as much, may stay beside it.
    expect(form.getByRole('checkbox', { name: 'Sums, units and the time' })).toBeEnabled();
    expect(form.getByRole('checkbox', { name: 'Notes' })).toBeEnabled();
    expect(form.getByRole('checkbox', { name: 'Timers, alarms and reminders' })).toBeEnabled();

    await user.click(local);
    expect(local).not.toBeChecked();
    for (const box of out) expect(box).toBeEnabled();
    h.stop();
  });

  it.each(['Notes', 'Timers, alarms and reminders'])(
    'counts %s as a tool that reads this PC, since it tells the bee what it deletes or cancels: it is not offered beside the internet, the browser or the mail app',
    async (title) => {
      const { user, h, form } = await open();
      const mine = form.getByRole('checkbox', { name: title });
      const out = [
        'Web pages',
        'Weather and dictionary',
        'Open apps, sites and files',
        'E-mail drafts',
      ];

      await user.click(mine);
      for (const name of out) {
        const box = form.getByRole('checkbox', { name });
        expect(box, name).toBeDisabled();
        expect(box, name).toHaveAccessibleDescription(
          /reads this PC cannot also use the internet/i,
        );
      }

      await user.click(mine);
      await user.click(form.getByRole('checkbox', { name: 'E-mail drafts' }));
      expect(mine).toBeDisabled();
      expect(mine).toHaveAccessibleDescription(/your mail app cannot also read this PC/i);
      h.stop();
    },
  );

  it('does not let a tool that carries words out be chosen with one that reads this PC, and lets the others stay', async () => {
    const { user, h, form } = await open();
    const local = form.getByRole('checkbox', { name: 'What is on this PC' });
    const web = form.getByRole('checkbox', { name: 'Web pages' });

    await user.click(web);
    expect(local).toBeDisabled();
    expect(local).toHaveAccessibleDescription(
      /uses the internet, your browser or your mail app cannot also read this PC/i,
    );
    expect(form.getByRole('checkbox', { name: 'Weather and dictionary' })).toBeEnabled();
    expect(form.getByRole('checkbox', { name: 'E-mail drafts' })).toBeEnabled();
    expect(form.getByRole('checkbox', { name: 'Sums, units and the time' })).toBeEnabled();
    await user.click(form.getByRole('checkbox', { name: 'Open apps, sites and files' }));
    expect(local).toBeDisabled();
    await user.click(web);
    expect(local).toBeDisabled();
    await user.click(form.getByRole('checkbox', { name: 'Open apps, sites and files' }));
    expect(local).toBeEnabled();
    h.stop();
  });

  it('says in words what a tool does, in the form, for a person who reads it with a screen reader', async () => {
    const { h, form } = await open();
    expect(
      form.getByRole('checkbox', { name: 'Open apps, sites and files' }),
    ).toHaveAccessibleDescription(/handed to your browser/i);
    expect(form.getByRole('checkbox', { name: 'E-mail drafts' })).toHaveAccessibleDescription(
      /never sends it/i,
    );
    h.stop();
  });
});

describe('changing a bee', () => {
  it('opens the form with what the bee holds, and saves the one bee, with the same id and in the same place in the list', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ ...TEAM, customBees: [STANDUP, UMBRELLA] });
    await user.click(within(card()).getByRole('button', { name: 'Edit Standup' }));

    const form = editor('Change Standup');
    expect(within(form).getByRole('textbox', { name: 'Name' })).toHaveValue('Standup');
    expect(within(form).getByRole('textbox', { name: 'What it is for' })).toHaveValue(
      'Writes my daily standup note.',
    );
    expect(within(form).getByRole('textbox', { name: 'Instructions (optional)' })).toHaveValue(
      'Keep it to three lines.',
    );
    expect(within(form).getByRole('checkbox', { name: 'Notes' })).toBeChecked();
    expect(
      within(form).getByRole('combobox', { name: 'Most steps for one part of a task' }),
    ).toHaveValue('4');

    const purpose = within(form).getByRole('textbox', { name: 'What it is for' });
    await user.clear(purpose);
    await user.type(purpose, 'Writes my weekly report.');
    await user.click(within(form).getByRole('checkbox', { name: 'Timers, alarms and reminders' }));
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(1));
    expect(h.inputsOf('settings:update')[0]).toEqual({
      ai: {
        customBees: [
          { ...STANDUP, purpose: 'Writes my weekly report.', kits: ['timers', 'notes'] },
          UMBRELLA,
        ],
      },
    });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Change Standup' })).toBeNull());
    expect(within(card()).getByRole('button', { name: 'Edit Standup' })).toHaveFocus();
    h.stop();
  });

  it('may keep its own name, and a name that only differs in capitals from its own', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ ...TEAM, customBees: [STANDUP] });
    await user.click(within(card()).getByRole('button', { name: 'Edit Standup' }));
    const form = editor('Change Standup');
    const name = within(form).getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'STANDUP');
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    await waitFor(() => expect(saved(h)[0]?.name).toBe('STANDUP'));
    h.stop();
  });

  it('sends nothing when nothing was changed', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ ...TEAM, customBees: [STANDUP] });
    await user.click(within(card()).getByRole('button', { name: 'Edit Standup' }));
    await user.click(within(editor('Change Standup')).getByRole('button', { name: 'Save bee' }));

    await waitFor(() => expect(screen.queryByRole('group', { name: 'Change Standup' })).toBeNull());
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('gives up with Cancel and with Escape, sends nothing, and goes back to the button that opened the form', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ ...TEAM, customBees: [STANDUP] });

    await user.click(within(card()).getByRole('button', { name: 'Edit Standup' }));
    await user.type(within(editor('Change Standup')).getByRole('textbox', { name: 'Name' }), 'x');
    await user.click(within(editor('Change Standup')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Change Standup' })).toBeNull();
    expect(within(card()).getByRole('button', { name: 'Edit Standup' })).toHaveFocus();

    await user.click(within(card()).getByRole('button', { name: 'Edit Standup' }));
    await user.type(within(editor('Change Standup')).getByRole('textbox', { name: 'Name' }), 'y');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Change Standup' })).toBeNull();
    expect(within(card()).getByRole('button', { name: 'Edit Standup' })).toHaveFocus();

    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'New bee' })).toBeNull();
    expect(within(card()).getByRole('button', { name: 'Add a bee' })).toHaveFocus();

    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('does not give the form up for an Escape that is pressed in the list of steps, where it closes the list', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = within(editor('New bee'));

    form.getByRole('combobox', { name: 'Most steps for one part of a task' }).focus();
    await user.keyboard('{Escape}');
    expect(editor('New bee')).toBeInTheDocument();

    await user.click(form.getByRole('textbox', { name: 'Name' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'New bee' })).toBeNull();
    h.stop();
  });

  it('keeps to one form: while it is open the buttons that would open another wait, and they are there again when it is closed', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ ...TEAM, customBees: [STANDUP, UMBRELLA] });
    await user.click(within(card()).getByRole('button', { name: 'Edit Standup' }));

    expect(within(card()).getByRole('button', { name: 'Edit Umbrella' })).toBeDisabled();
    expect(within(card()).getByRole('button', { name: 'Edit Standup' })).toBeDisabled();
    expect(within(card()).getByRole('button', { name: 'Add a bee' })).toBeDisabled();
    // What is typed is not lost to a press on the wrong button.
    await user.type(within(editor('Change Standup')).getByRole('textbox', { name: 'Name' }), 'x');
    await user.click(within(card()).getByRole('button', { name: 'Edit Umbrella' }));
    expect(within(editor('Change Standup')).getByRole('textbox', { name: 'Name' })).toHaveValue(
      'Standupx',
    );

    await user.click(within(editor('Change Standup')).getByRole('button', { name: 'Cancel' }));
    expect(within(card()).getByRole('button', { name: 'Edit Umbrella' })).toBeEnabled();
    expect(within(card()).getByRole('button', { name: 'Add a bee' })).toBeEnabled();
    h.stop();
  });

  it('keeps the switch of the row: a form that was open while the bee was switched off does not switch it on again when it is saved', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ ...TEAM, customBees: [STANDUP] });
    await user.click(within(card()).getByRole('button', { name: 'Edit Standup' }));
    await user.click(within(card()).getByRole('switch', { name: 'Use Standup' }));
    await waitFor(() => expect(saved(h)[0]?.enabled).toBe(false));

    const purpose = within(editor('Change Standup')).getByRole('textbox', {
      name: 'What it is for',
    });
    await user.clear(purpose);
    await user.type(purpose, 'Writes my weekly report.');
    await user.click(within(editor('Change Standup')).getByRole('button', { name: 'Save bee' }));

    await waitFor(() => expect(saved(h)[0]?.purpose).toBe('Writes my weekly report.'));
    expect(saved(h)[0]?.enabled).toBe(false);
    h.stop();
  });

  it('says that there is no room, and keeps the form, when the sixth bee was made elsewhere while the form was open', async () => {
    const user = userEvent.setup();
    const five = ['bk3j91', 'bk3j92', 'bk3j93', 'bk3j94', 'bk3j95'].map((id, at): CustomBee => ({
      ...STANDUP,
      id,
      name: `Bee ${at + 1}`,
    }));
    const { h } = await mount({ ...TEAM, customBees: five });
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = editor('New bee');
    await fill(form, { name: 'Late one', purpose: 'Comes too late.' });
    await user.click(within(form).getByRole('checkbox', { name: 'Notes' }));

    h.main.view = applyPatch(
      h.main.view,
      asPatch({ ai: { customBees: [...five, { ...STANDUP, id: 'bk3j96', name: 'Bee 6' }] } }),
    );
    h.emit('settings:changed', h.main.view);
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    expect(await within(form).findByText(/up to 6 bees/i)).toBeInTheDocument();
    expect(editor('New bee')).toBeInTheDocument();
    expect(h.inputsOf('settings:update')).toEqual([]);
    h.stop();
  });

  it('closes the form of a bee that was removed from elsewhere', async () => {
    const user = userEvent.setup();
    const { h } = await mount({ ...TEAM, customBees: [STANDUP] });
    await user.click(within(card()).getByRole('button', { name: 'Edit Standup' }));
    expect(editor('Change Standup')).toBeInTheDocument();

    h.main.view = applyPatch(h.main.view, asPatch({ ai: { customBees: [] } }));
    h.emit('settings:changed', h.main.view);

    await waitFor(() => expect(screen.queryByRole('group', { name: 'Change Standup' })).toBeNull());
    // The card is not left waiting for a form that is gone: a new bee may be made.
    expect(within(card()).getByRole('button', { name: 'Add a bee' })).toBeEnabled();
    h.stop();
  });
});

describe('a bee that could not be saved', () => {
  const NOT_SAVED =
    'Beekeeper could not save that setting to your disk. It is changed for now, and it may go back when Beekeeper is started again. Try again in a moment.';

  /** A main process that takes the change and then cannot write it, as many times as `refusals` says. */
  async function refusing(refusals: number) {
    const holder: { h?: Harness } = {};
    let left = refusals;
    const mounted = await mount(TEAM, {
      'settings:update': (patch) => {
        const h = holder.h;
        if (h === undefined) throw new Error('not started');
        h.main.view = applyPatch(h.main.view, asPatch(patch));
        if (left > 0) {
          left -= 1;
          throw new Error(NOT_SAVED);
        }
        return h.main.view;
      },
    });
    holder.h = mounted.h;
    return mounted;
  }

  it('keeps the form, with the words of the refusal, and makes no second bee when it is saved again', async () => {
    const user = userEvent.setup();
    const { h } = await refusing(1);
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = editor('New bee');
    await fill(form, { name: 'Standup', purpose: 'Writes my daily standup note.' });
    await user.click(within(form).getByRole('checkbox', { name: 'Notes' }));
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    expect(await within(form).findByText(NOT_SAVED)).toBeInTheDocument();
    expect(editor('New bee')).toBeInTheDocument();
    // The words are said beside the buttons of the form that was refused, and not twice.
    expect(within(card()).queryByText(NOT_SAVED)).toBeNull();
    const firstId = saved(h)[0]?.id;

    await user.click(within(form).getByRole('button', { name: 'Save bee' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'New bee' })).toBeNull());
    expect(saved(h)).toHaveLength(1);
    expect(saved(h)[0]?.id).toBe(firstId);
    // The second request was sent, though the page showed the bee: it is what made the main process write it, and the words of the refusal are gone.
    expect(h.inputsOf('settings:update')).toHaveLength(2);
    expect(within(card()).queryByText(NOT_SAVED)).toBeNull();
    h.stop();
  });

  it('keeps the form, with the words, and does not close it as saved when the disk refuses the same bee again', async () => {
    const user = userEvent.setup();
    const { h } = await refusing(2);
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = editor('New bee');
    await fill(form, { name: 'Standup', purpose: 'Writes my daily standup note.' });
    await user.click(within(form).getByRole('checkbox', { name: 'Notes' }));
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));
    expect(await within(form).findByText(NOT_SAVED)).toBeInTheDocument();

    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    await waitFor(() => expect(h.inputsOf('settings:update')).toHaveLength(2));
    expect(await within(form).findByText(NOT_SAVED)).toBeInTheDocument();
    expect(editor('New bee')).toBeInTheDocument();
    expect(saved(h)).toHaveLength(1);
    h.stop();
  });

  it('says so beside the list when a switch could not be saved', async () => {
    const user = userEvent.setup();
    const holder: { h?: Harness } = {};
    const { h } = await mount(
      { ...TEAM, customBees: [STANDUP] },
      {
        'settings:update': (patch) => {
          const current = holder.h;
          if (current === undefined) throw new Error('not started');
          current.main.view = applyPatch(current.main.view, asPatch(patch));
          throw new Error(NOT_SAVED);
        },
      },
    );
    holder.h = h;

    await user.click(within(card()).getByRole('switch', { name: 'Use Standup' }));

    expect(await within(card()).findByText(NOT_SAVED)).toBeInTheDocument();
    h.stop();
  });

  it('says so beside the list when a switch could not be saved while a form is open, and keeps the form', async () => {
    const user = userEvent.setup();
    const holder: { h?: Harness } = {};
    const { h } = await mount(
      { ...TEAM, customBees: [STANDUP, UMBRELLA] },
      {
        'settings:update': (patch) => {
          const current = holder.h;
          if (current === undefined) throw new Error('not started');
          current.main.view = applyPatch(current.main.view, asPatch(patch));
          throw new Error(NOT_SAVED);
        },
      },
    );
    holder.h = h;
    await user.click(within(card()).getByRole('button', { name: 'Edit Standup' }));
    const form = editor('Change Standup');

    await user.click(within(card()).getByRole('switch', { name: 'Use Umbrella' }));

    // The words are said though the form is open (the page does not tell them anywhere else), and the form is still there.
    expect(await within(card()).findByText(NOT_SAVED)).toBeInTheDocument();
    expect(form).toBeInTheDocument();
    expect(within(form).queryByText(NOT_SAVED)).toBeNull();
    h.stop();
  });

  it('says the words of a refused form once, beside the form, and not beside the list', async () => {
    const user = userEvent.setup();
    const holder: { h?: Harness } = {};
    const { h } = await mount(
      { ...TEAM, customBees: [STANDUP, UMBRELLA] },
      {
        'settings:update': (patch) => {
          const current = holder.h;
          if (current === undefined) throw new Error('not started');
          current.main.view = applyPatch(current.main.view, asPatch(patch));
          throw new Error(NOT_SAVED);
        },
      },
    );
    holder.h = h;
    await user.click(within(card()).getByRole('button', { name: 'Edit Standup' }));
    const form = editor('Change Standup');
    await user.type(
      within(form).getByRole('textbox', { name: 'Instructions (optional)' }),
      ' More.',
    );
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    expect(await within(form).findByText(NOT_SAVED)).toBeInTheDocument();
    expect(within(card()).queryByText(NOT_SAVED)).toBeNull();
    h.stop();
  });

  it.each([
    [
      'a switch',
      async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(within(card()).getByRole('switch', { name: 'Use Umbrella' }));
      },
    ],
    [
      'Remove',
      async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(within(card()).getByRole('button', { name: 'Remove Umbrella' }));
        await user.click(within(card()).getByRole('button', { name: 'Yes, remove Umbrella' }));
      },
    ],
  ])(
    'says beside the list that %s could not be saved after the form was refused, and keeps the form with its own words',
    async (_control, press) => {
      const user = userEvent.setup();
      const holder: { h?: Harness } = {};
      const { h } = await mount(
        { ...TEAM, customBees: [STANDUP, UMBRELLA] },
        {
          'settings:update': (patch) => {
            const current = holder.h;
            if (current === undefined) throw new Error('not started');
            current.main.view = applyPatch(current.main.view, asPatch(patch));
            throw new Error(NOT_SAVED);
          },
        },
      );
      holder.h = h;
      await user.click(within(card()).getByRole('button', { name: 'Edit Standup' }));
      const form = editor('Change Standup');
      await user.type(
        within(form).getByRole('textbox', { name: 'Instructions (optional)' }),
        ' More.',
      );
      await user.click(within(form).getByRole('button', { name: 'Save bee' }));
      expect(await within(form).findByText(NOT_SAVED)).toBeInTheDocument();
      expect(within(card()).queryByText(NOT_SAVED)).toBeNull();

      await press(user);

      expect(await within(card()).findByText(NOT_SAVED)).toBeInTheDocument();
      expect(within(form).getByText(NOT_SAVED)).toBeInTheDocument();
      h.stop();
    },
  );

  it('keeps the words of a refusal when the page was left and came back, and a form is opened: they are not hidden by the form that was not there when they were said', async () => {
    const user = userEvent.setup();
    const holder: { h?: Harness } = {};
    const { h, unmount } = await mount(
      { ...TEAM, customBees: [STANDUP, UMBRELLA] },
      {
        'settings:update': (patch) => {
          const current = holder.h;
          if (current === undefined) throw new Error('not started');
          current.main.view = applyPatch(current.main.view, asPatch(patch));
          throw new Error(NOT_SAVED);
        },
      },
    );
    holder.h = h;
    await user.click(within(card()).getByRole('switch', { name: 'Use Umbrella' }));
    expect(await within(card()).findByText(NOT_SAVED)).toBeInTheDocument();

    unmount();
    renderWithController(<AiSection />, h.controller);
    await user.click(within(card()).getByRole('button', { name: 'Edit Standup' }));

    expect(editor('Change Standup')).toBeInTheDocument();
    expect(within(card()).getByText(NOT_SAVED)).toBeInTheDocument();
    h.stop();
  });

  it('keeps the card, with the words of the refusal, when the last bee was removed while the bees do not help: the words are not hidden with the bee', async () => {
    const user = userEvent.setup();
    const holder: { h?: Harness } = {};
    const { h } = await mount(
      { customBees: [STANDUP] },
      {
        'settings:update': (patch) => {
          const current = holder.h;
          if (current === undefined) throw new Error('not started');
          current.main.view = applyPatch(current.main.view, asPatch(patch));
          throw new Error(NOT_SAVED);
        },
      },
    );
    holder.h = h;

    await user.click(within(card()).getByRole('button', { name: 'Remove Standup' }));
    await user.click(within(card()).getByRole('button', { name: 'Yes, remove Standup' }));

    expect(await within(card()).findByText(NOT_SAVED)).toBeInTheDocument();
    expect(within(card()).getByText('No bees of your own yet')).toBeInTheDocument();
    h.stop();
  });
});

describe('a bee that is being saved', () => {
  it('cannot be changed while it is saved: the tools and the steps wait with the fields, so that nothing that is changed is lost when the form closes', async () => {
    const user = userEvent.setup();
    const held = gate();
    const { h } = await mount(TEAM, {
      'settings:update': async (patch) => {
        await held.promise;
        const holder = pending.h;
        if (holder === undefined) throw new Error('not started');
        holder.main.view = applyPatch(holder.main.view, asPatch(patch));
        return holder.main.view;
      },
    });
    pending.h = h;
    await user.click(within(card()).getByRole('button', { name: 'Add a bee' }));
    const form = editor('New bee');
    await fill(form, { name: 'Standup', purpose: 'Writes my daily standup note.' });
    await user.click(within(form).getByRole('checkbox', { name: 'Notes' }));
    await user.click(within(form).getByRole('button', { name: 'Save bee' }));

    const notes = within(form).getByRole('checkbox', { name: 'Notes' });
    const calc = within(form).getByRole('checkbox', { name: 'Sums, units and the time' });
    const steps = within(form).getByRole('combobox', { name: 'Most steps for one part of a task' });
    expect(notes).toBeDisabled();
    expect(calc).toBeDisabled();
    expect(steps).toBeDisabled();
    expect(within(form).getByRole('textbox', { name: 'Name' })).toHaveAttribute('readonly');

    held.open();
    await waitFor(() => expect(screen.queryByRole('group', { name: 'New bee' })).toBeNull());
    expect(saved(h)).toHaveLength(1);
    expect(saved(h)[0]).toMatchObject({ kits: ['notes'], maxSteps: 4 });
    h.stop();
  });
});

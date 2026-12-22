import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_WORKSPACES, type Workspace } from '@shared/hive/tools/workspaces/model';
import { SAYABLE_NAME_RULE } from '@shared/hive/tools/workspaces/sayable';
import type {
  WorkspaceDeleteResult,
  WorkspaceSaveResult,
  WorkspacesListing,
} from '@shared/hive/tools/workspaces/ipc';
import { ToolsSection } from '@renderer/tools/ToolsSection';
import { useToastStore } from '@renderer/components/Toast';
import {
  clearToasts,
  gate,
  renderWithController,
  startController,
  toastTitles,
  type StartOptions,
} from '../settings/support';

const ID = '00000000-0000-4000-8000-000000000001';
const SECOND_ID = '00000000-0000-4000-8000-000000000002';
const writing: Workspace = {
  id: ID,
  name: 'Writing',
  items: [
    { kind: 'app', app: 'word', slot: 'left' },
    { kind: 'file', path: 'C:\\Users\\me\\Documents\\plan.docx' },
    { kind: 'url', url: 'https://docs.example.com/plan' },
  ],
};

const SWITCH = 'Start workspaces';

async function mount(options: StartOptions = {}) {
  const h = await startController(options);
  const ui = renderWithController(<ToolsSection />, h.controller);
  return { h, ...ui };
}

/** The list that the page asks for, as a person with these workspaces has it. */
function listing(
  workspaces: Workspace[] = [],
  ready = true,
  onDisk = true,
): () => WorkspacesListing {
  return () => ({ ready, workspaces, onDisk });
}

afterEach(() => {
  vi.restoreAllMocks();
  clearToasts();
});

describe('Settings > Tools > Workspaces', () => {
  it('is off in a fresh install, says so, and has no workspace yet', async () => {
    const { h } = await mount();
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('heading', { name: 'Workspaces' })).toBeInTheDocument();
    expect(await screen.findByText('No workspaces yet')).toBeInTheDocument();
    h.stop();
  });

  it('turns on with one minimal patch of its own, and does not turn arranging windows on', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(screen.getByRole('switch', { name: SWITCH }));
    expect(h.inputsOf('settings:update')).toEqual([{ tools: { workspaces: true } }]);
    expect(h.main.view.tools.workspaces).toBe(true);
    expect(h.main.view.tools.windows).toBe(false);
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true');
    h.stop();
  });

  it('lists what is kept with what each holds, by the name of a file and the site of a page, and lets it be listed while the switch is off', async () => {
    const { h } = await mount({ handlers: { 'workspaces:list': listing([writing]) } });
    expect(await screen.findByText('Writing')).toBeInTheDocument();
    expect(
      screen.getByText('word, on the left half; the file plan.docx; the page docs.example.com'),
    ).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'false');
    h.stop();
  });

  it('says that the file cannot be read, and does not offer to add a workspace to it, nor say that a change is only in memory', async () => {
    // The file has nothing of what is listed while it cannot be read (`onDisk` is false then, as main says it).
    const { h } = await mount({ handlers: { 'workspaces:list': listing([], false, false) } });
    expect(await screen.findByText('Your workspaces cannot be read now')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New workspace' })).toBeDisabled();
    expect(screen.queryByText('Your latest change is only in memory')).not.toBeInTheDocument();
    h.stop();
  });

  it('says that the workspaces could not be asked for, instead of going on saying that it is looking, and shows them when it is asked again from the page', async () => {
    const user = userEvent.setup();
    let broken = true;
    const { h } = await mount({
      handlers: {
        'workspaces:list': () => {
          if (broken) throw new Error('the main process did not answer');
          return { ready: true, workspaces: [writing], onDisk: true };
        },
      },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Beekeeper could not ask for your workspaces just now.',
    );
    expect(screen.queryByText('Looking at your workspaces...')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New workspace' })).toBeDisabled();

    broken = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Writing')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // The button that was pressed is gone: the focus goes to the one that the group can be used by now.
    expect(screen.getByRole('button', { name: 'New workspace' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'New workspace' })).toHaveFocus();
    h.stop();
  });

  it('leaves the cursor in the field that the person went on to while the answer to Try again was awaited', async () => {
    const user = userEvent.setup();
    let broken = true;
    const answer = gate();
    const { h } = await mount({
      handlers: {
        'workspaces:list': async () => {
          if (broken) throw new Error('the main process did not answer');
          await answer.promise;
          return { ready: true, workspaces: [writing], onDisk: true };
        },
      },
    });
    await screen.findByRole('alert');
    broken = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    const field = screen.getByLabelText('Program to keep minimized');
    await user.type(field, 'note');
    answer.open();
    expect(await screen.findByText('Writing')).toBeInTheDocument();
    await user.keyboard('pad');
    expect(field).toHaveFocus();
    expect(field).toHaveValue('notepad');
    h.stop();
  });

  it('says that it is trying again while the answer is awaited, and says so again when it fails again', async () => {
    const user = userEvent.setup();
    const answer = gate();
    let asked = 0;
    const { h } = await mount({
      handlers: {
        'workspaces:list': async () => {
          asked += 1;
          if (asked === 2) await answer.promise;
          throw new Error('the main process did not answer');
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    const trying = await screen.findByRole('button', { name: 'Trying again...' });
    expect(trying).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByText('Looking at your workspaces...')).not.toBeInTheDocument();
    await user.click(trying);
    expect(asked).toBe(2);

    answer.open();
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('could not ask for your workspaces');
    expect(screen.getByRole('button', { name: 'New workspace' })).toBeDisabled();
    h.stop();
  });

  it('does not let an older answer take the place of a newer one', async () => {
    const user = userEvent.setup();
    const older = gate();
    let asked = 0;
    const { h } = await mount({
      handlers: {
        // The file does not have what is kept at the first and the second answer (the second is slow), and has it at the third.
        'workspaces:list': async (): Promise<WorkspacesListing> => {
          asked += 1;
          const mine = asked;
          if (mine === 2) await older.promise;
          return { ready: true, workspaces: [writing], onDisk: mine > 2 };
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(screen.queryByText('Your latest change is only in memory')).not.toBeInTheDocument(),
    );
    older.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toBe(3);
    expect(screen.queryByText('Your latest change is only in memory')).not.toBeInTheDocument();
    h.stop();
  });

  it('does not say that the workspaces could not be asked for because of an older read that failed after a newer one was answered', async () => {
    const user = userEvent.setup();
    const older = gate();
    let asked = 0;
    const { h } = await mount({
      handlers: {
        'workspaces:list': async (): Promise<WorkspacesListing> => {
          asked += 1;
          const mine = asked;
          if (mine === 2) {
            await older.promise;
            throw new Error('the main process did not answer');
          }
          return { ready: true, workspaces: [writing], onDisk: mine > 2 };
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(screen.queryByText('Your latest change is only in memory')).not.toBeInTheDocument(),
    );
    older.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toBe(3);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Writing')).toBeInTheDocument();
    h.stop();
  });

  it('shows what the bar keeps and deletes while the page is open, and stops asking when the page is gone', async () => {
    let kept: Workspace[] = [];
    const { h, unmount } = await mount({
      handlers: {
        'workspaces:list': () => ({ ready: true, workspaces: kept, onDisk: true }),
      },
    });
    expect(await screen.findByText('No workspaces yet')).toBeInTheDocument();
    kept = [writing];
    h.emit('workspaces:changed', null);
    expect(await screen.findByText('Writing')).toBeInTheDocument();
    kept = [];
    h.emit('workspaces:changed', null);
    expect(await screen.findByText('No workspaces yet')).toBeInTheDocument();

    unmount();
    const asked = h.inputsOf('workspaces:list').length;
    h.emit('workspaces:changed', null);
    expect(h.inputsOf('workspaces:list')).toHaveLength(asked);
    h.stop();
  });

  it('keeps what is being edited when the bar changes the list, and still says that it is gone when the workspace that is edited was deleted meanwhile', async () => {
    const user = userEvent.setup();
    let kept: Workspace[] = [writing];
    const { h } = await mount({
      handlers: {
        'workspaces:list': () => ({ ready: true, workspaces: kept, onDisk: true }),
        'workspaces:save': (input): WorkspaceSaveResult => {
          const sent = input as { id: string; name: string; items: Workspace['items'] };
          if (!kept.some((one) => one.id === sent.id)) return { ok: false, reason: 'unknown' };
          return {
            ok: true,
            workspace: { id: sent.id, name: sent.name, items: sent.items },
            replaced: true,
            onDisk: true,
          };
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Change the Writing workspace' }));
    const name = screen.getByRole('textbox', { name: 'Workspace name' });
    await user.type(name, ' desk');

    // The bar replaces it with the windows on the screen: the list shows what is kept now, the editor what was typed.
    kept = [{ ...writing, items: [{ kind: 'app', app: 'excel' }] }];
    h.emit('workspaces:changed', null);
    expect(await screen.findByText('excel')).toBeInTheDocument();
    expect(name).toHaveValue('Writing desk');
    expect(screen.getByRole('textbox', { name: 'Item 1' })).toHaveValue('word');

    // Then the bar deletes it: what was typed stays, and saving it says that it is not there.
    kept = [];
    h.emit('workspaces:changed', null);
    expect(await screen.findByText('No workspaces yet')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Workspace name' })).toHaveValue('Writing desk');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That workspace is not there any more.',
    );
    h.stop();
  });

  it('keeps a new workspace as it is typed, and lists it afterwards', async () => {
    const user = userEvent.setup();
    let kept: Workspace[] = [];
    const { h } = await mount({
      handlers: {
        'workspaces:list': () => ({ ready: true, workspaces: kept, onDisk: true }),
        'workspaces:save': (input): WorkspaceSaveResult => {
          const sent = input as { name: string; items: Workspace['items'] };
          const workspace: Workspace = { id: ID, name: sent.name, items: sent.items };
          kept = [workspace];
          return { ok: true, workspace, replaced: false, onDisk: true };
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'New workspace' }));
    await user.type(screen.getByRole('textbox', { name: 'Workspace name' }), '  Reading ');
    await user.type(screen.getByRole('textbox', { name: 'Item 1' }), ' kindle ');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Item 1 place' }), 'right');
    await user.click(screen.getByRole('button', { name: 'Add an item' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Item 2 kind' }), 'url');
    await user.type(screen.getByRole('textbox', { name: 'Item 2' }), 'https://example.com/a');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(h.inputsOf('workspaces:save')).toEqual([
      {
        name: 'Reading',
        items: [
          { kind: 'app', app: 'kindle', slot: 'right' },
          { kind: 'url', url: 'https://example.com/a' },
        ],
      },
    ]);
    expect(await screen.findByText('Reading')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Workspace name' })).not.toBeInTheDocument();
    expect(toastTitles()).toContain('Kept the Reading workspace');
    expect(screen.queryByText('Your latest change is only in memory')).not.toBeInTheDocument();
    h.stop();
  });

  it('says in a warning that a workspace is kept in memory only when the file does not have it yet, goes on saying it, and lets it be tried again', async () => {
    const user = userEvent.setup();
    let kept: Workspace[] = [];
    let onDisk = false;
    const { h } = await mount({
      handlers: {
        'workspaces:list': () => ({ ready: true, workspaces: kept, onDisk }),
        'workspaces:save': (input): WorkspaceSaveResult => {
          const sent = input as { name: string; items: Workspace['items'] };
          const workspace: Workspace = { id: ID, name: sent.name, items: sent.items };
          kept = [workspace];
          return { ok: true, workspace, replaced: false, onDisk };
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'New workspace' }));
    await user.type(screen.getByRole('textbox', { name: 'Workspace name' }), 'Reading');
    await user.type(screen.getByRole('textbox', { name: 'Item 1' }), 'kindle');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(await screen.findByText('Reading')).toBeInTheDocument();

    // The toast does not say that it was kept as it would of a workspace that is on the disk: it is a warning, and says what is the case.
    expect(toastTitles()).toEqual(['Kept the Reading workspace, but only in memory']);
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      tone: 'warning',
      message:
        'The file that holds your workspaces could not be written yet, so it will be gone if Beekeeper closes before it can. Beekeeper keeps trying.',
    });
    // The page goes on saying it, with a way to try again.
    expect(await screen.findByText('Your latest change is only in memory')).toBeInTheDocument();
    onDisk = true;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(screen.queryByText('Your latest change is only in memory')).not.toBeInTheDocument(),
    );
    expect(h.inputsOf('workspaces:list').length).toBeGreaterThanOrEqual(3);
    h.stop();
  });

  it('says next to the name which names are allowed, and refuses one that cannot be said before it asks main', async () => {
    const user = userEvent.setup();
    const { h } = await mount({
      handlers: {
        'workspaces:save': (input): WorkspaceSaveResult => {
          const sent = input as { name: string; items: Workspace['items'] };
          return {
            ok: true,
            workspace: { id: ID, name: sent.name, items: sent.items },
            replaced: false,
            onDisk: true,
          };
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'New workspace' }));
    const field = screen.getByRole('textbox', { name: 'Workspace name' });
    // The rule is read with the field before anything is typed, and is no complaint yet.
    expect(field).toHaveAccessibleDescription(SAYABLE_NAME_RULE);
    expect(field).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(SAYABLE_NAME_RULE)).not.toHaveAttribute('role', 'alert');

    await user.type(field, 'Work (client A)');
    await user.type(screen.getByRole('textbox', { name: 'Item 1' }), 'word');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(h.inputsOf('workspaces:save')).toEqual([]);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveFocus();
    expect(screen.getByText(SAYABLE_NAME_RULE)).toHaveAttribute('role', 'alert');

    // Writing the name again takes the complaint off, and a name that can be said is kept.
    await user.clear(field);
    expect(field).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(SAYABLE_NAME_RULE)).not.toHaveAttribute('role', 'alert');
    await user.type(field, 'Work client A');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(h.inputsOf('workspaces:save')).toEqual([
      { name: 'Work client A', items: [{ kind: 'app', app: 'word' }] },
    ]);
    h.stop();
  });

  it('says that a workspace that was kept under a name that cannot be said cannot be started by it from the bar, and what to do', async () => {
    const old: Workspace = { ...writing, name: 'Work (client A)' };
    const reading: Workspace = {
      ...writing,
      id: '00000000-0000-4000-8000-000000000002',
      name: 'Reading',
    };
    const { h } = await mount({ handlers: { 'workspaces:list': listing([old, reading]) } });
    expect(await screen.findByText('Work (client A)')).toBeInTheDocument();
    const notice = screen.getByText(
      /cannot be said to start it, so the bar cannot start this workspace/,
    );
    expect(notice).toHaveTextContent(SAYABLE_NAME_RULE);
    // Only that one says it.
    expect(screen.getAllByText(/cannot be said to start it/)).toHaveLength(1);
    expect(screen.getByText('Reading')).toBeInTheDocument();
    h.stop();
  });

  it('says what is wrong before it asks main, in words of ours, and asks nothing', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(await screen.findByRole('button', { name: 'New workspace' }));
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Give the workspace a name.');
    await user.type(screen.getByRole('textbox', { name: 'Workspace name' }), 'Bad');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Item 1 is empty: fill it in or remove it.',
    );
    await user.type(screen.getByRole('textbox', { name: 'Item 1' }), 'C:\\Windows\\evil.exe');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Item 1: a program is named, not found by a path.',
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'Item 1 kind' }), 'url');
    await user.type(screen.getByRole('textbox', { name: 'Item 1' }), 'http://example.com');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Item 1: a web address is https');
    await user.click(screen.getByRole('button', { name: 'Remove item 1' }));
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Add at least one program, file or web page.',
    );
    expect(h.inputsOf('workspaces:save')).toEqual([]);
    h.stop();
  });

  it('holds at most as many items as a workspace holds', async () => {
    const user = userEvent.setup();
    const { h } = await mount();
    await user.click(await screen.findByRole('button', { name: 'New workspace' }));
    for (let more = 0; more < 7; more += 1) {
      await user.click(screen.getByRole('button', { name: 'Add an item' }));
    }
    expect(screen.getAllByRole('textbox', { name: /^Item \d$/ })).toHaveLength(8);
    expect(screen.getByRole('button', { name: 'Add an item' })).toBeDisabled();
    h.stop();
  });

  it('brings the editor into view with the cursor in its name when Change or New workspace is pressed, however long the list above is, and leaves the cursor where it is otherwise', async () => {
    const user = userEvent.setup();
    const scrolled = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrolled,
    });
    try {
      const many = Array.from({ length: MAX_WORKSPACES }, (_unused, index) => ({
        ...writing,
        id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        name: `Work ${String(index)}`,
      }));
      const { h } = await mount({ handlers: { 'workspaces:list': listing(many) } });
      await user.click(await screen.findByRole('button', { name: 'Change the Work 0 workspace' }));
      const name = screen.getByRole('textbox', { name: 'Workspace name' });
      expect(name).toHaveFocus();
      expect(scrolled.mock.contexts).toEqual([name]);

      // Typing, and a change from the bar, leave the cursor and the page where they are.
      const item = screen.getByRole('textbox', { name: 'Item 1' });
      await user.type(item, ' 2');
      h.emit('workspaces:changed', null);
      await waitFor(() => expect(h.inputsOf('workspaces:list')).toHaveLength(2));
      expect(item).toHaveFocus();
      expect(scrolled).toHaveBeenCalledTimes(1);

      // Change, pressed for another one while the editor is open, goes to it again.
      await user.click(screen.getByRole('button', { name: 'Change the Work 1 workspace' }));
      expect(screen.getByRole('textbox', { name: 'Workspace name' })).toHaveFocus();
      expect(scrolled).toHaveBeenCalledTimes(2);

      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      await user.click(screen.getByRole('button', { name: 'New workspace' }));
      expect(screen.getByRole('textbox', { name: 'Workspace name' })).toHaveFocus();
      expect(scrolled).toHaveBeenCalledTimes(3);
      h.stop();
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('changes a workspace by its id, starting from what it holds', async () => {
    const user = userEvent.setup();
    const { h } = await mount({
      handlers: {
        'workspaces:list': listing([writing]),
        'workspaces:save': (input): WorkspaceSaveResult => {
          const sent = input as { id: string; name: string; items: Workspace['items'] };
          return {
            ok: true,
            workspace: { id: sent.id, name: sent.name, items: sent.items },
            replaced: true,
            onDisk: true,
          };
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Change the Writing workspace' }));
    expect(screen.getByRole('textbox', { name: 'Workspace name' })).toHaveValue('Writing');
    expect(screen.getByRole('textbox', { name: 'Item 1' })).toHaveValue('word');
    expect(screen.getByRole('combobox', { name: 'Item 1 place' })).toHaveValue('left');
    expect(screen.getByRole('textbox', { name: 'Item 2' })).toHaveValue(
      'C:\\Users\\me\\Documents\\plan.docx',
    );
    await user.clear(screen.getByRole('textbox', { name: 'Item 1' }));
    await user.type(screen.getByRole('textbox', { name: 'Item 1' }), 'notepad');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(h.inputsOf('workspaces:save')).toEqual([
      {
        id: ID,
        name: 'Writing',
        items: [
          { kind: 'app', app: 'notepad', slot: 'left' },
          { kind: 'file', path: 'C:\\Users\\me\\Documents\\plan.docx' },
          { kind: 'url', url: 'https://docs.example.com/plan' },
        ],
      },
    ]);
    h.stop();
  });

  it('says why main did not keep it, and leaves what was typed where it is', async () => {
    const user = userEvent.setup();
    const { h } = await mount({
      handlers: {
        'workspaces:save': (): WorkspaceSaveResult => ({ ok: false, reason: 'exists' }),
      },
    });
    await user.click(await screen.findByRole('button', { name: 'New workspace' }));
    await user.type(screen.getByRole('textbox', { name: 'Workspace name' }), 'Writing');
    await user.type(screen.getByRole('textbox', { name: 'Item 1' }), 'word');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByText('There is a workspace with that name already.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Item 1' })).toHaveValue('word');

    // The editor is given back to the person: it can be written in again and be saved again.
    const name = screen.getByRole('textbox', { name: 'Workspace name' });
    expect(name).not.toHaveAttribute('readonly');
    await user.type(name, ' desk');
    expect(name).toHaveValue('Writing desk');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    expect(h.inputsOf('workspaces:save')).toHaveLength(2);
    h.stop();
  });

  it('does not take what is typed while the workspace is being kept, so that nothing that was typed is thrown away when the answer comes', async () => {
    const user = userEvent.setup();
    const answer = gate();
    const { h } = await mount({
      handlers: {
        'workspaces:save': async (input): Promise<WorkspaceSaveResult> => {
          await answer.promise;
          const sent = input as { name: string; items: Workspace['items'] };
          const workspace: Workspace = { id: SECOND_ID, name: sent.name, items: sent.items };
          return { ok: true, workspace, replaced: false, onDisk: true };
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'New workspace' }));
    const name = screen.getByRole('textbox', { name: 'Workspace name' });
    await user.type(name, 'Reading');
    await user.type(screen.getByRole('textbox', { name: 'Item 1' }), 'kindle');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    await waitFor(() => expect(h.inputsOf('workspaces:save')).toHaveLength(1));

    // Typing is refused while the answer is awaited: what the editor shows is what is kept.
    await user.type(name, ' more');
    expect(name).toHaveValue('Reading');
    expect(name).toHaveAttribute('readonly');

    answer.open();
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Workspace name' })).not.toBeInTheDocument(),
    );
    expect(h.inputsOf('workspaces:save')).toEqual([
      { name: 'Reading', items: [{ kind: 'app', app: 'kindle' }] },
    ]);
    expect(toastTitles()).toEqual(['Kept the Reading workspace']);
    h.stop();
  });

  it('holds every control of the editor still while the workspace is being kept, and asks only once', async () => {
    const user = userEvent.setup();
    const answer = gate();
    const { h } = await mount({
      handlers: {
        'workspaces:list': listing([writing]),
        'workspaces:save': async (input): Promise<WorkspaceSaveResult> => {
          await answer.promise;
          const sent = input as { name: string; items: Workspace['items'] };
          const workspace: Workspace = { id: SECOND_ID, name: sent.name, items: sent.items };
          return { ok: true, workspace, replaced: false, onDisk: true };
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'New workspace' }));
    await user.type(screen.getByRole('textbox', { name: 'Workspace name' }), 'Reading');
    await user.type(screen.getByRole('textbox', { name: 'Item 1' }), 'kindle');
    await user.click(screen.getByRole('button', { name: 'Save workspace' }));
    const saving = await screen.findByRole('button', { name: 'Saving...' });
    expect(saving).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('form', { name: 'New workspace' })).toHaveAttribute(
      'aria-busy',
      'true',
    );

    const item = screen.getByRole('textbox', { name: 'Item 1' });
    await user.type(item, ' more');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Item 1 place' }), 'right');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Item 1 kind' }), 'url');
    await user.click(screen.getByRole('button', { name: 'Add an item' }));
    await user.click(screen.getByRole('button', { name: 'Remove item 1' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    // Another workspace cannot be opened over the one that is being kept either.
    await user.click(screen.getByRole('button', { name: 'Change the Writing workspace' }));
    expect(item).toHaveAttribute('readonly');
    expect(item).toHaveValue('kindle');
    expect(screen.getByRole('combobox', { name: 'Item 1 place' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Item 1 kind' })).toHaveValue('app');
    expect(screen.getAllByRole('textbox', { name: /^Item \d$/ })).toHaveLength(1);
    expect(screen.getByRole('textbox', { name: 'Workspace name' })).toHaveValue('Reading');

    // Enter in the field and a press of the button that says that it is saving ask nothing more.
    await user.type(screen.getByRole('textbox', { name: 'Workspace name' }), '{Enter}');
    await user.click(saving);
    expect(h.inputsOf('workspaces:save')).toHaveLength(1);

    answer.open();
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Workspace name' })).not.toBeInTheDocument(),
    );
    expect(h.inputsOf('workspaces:save')).toHaveLength(1);
    h.stop();
  });

  it('deletes a workspace after a second press, by its id, and says so when the file has it', async () => {
    const user = userEvent.setup();
    let kept = [writing];
    const { h } = await mount({
      handlers: {
        'workspaces:list': () => ({ ready: true, workspaces: kept, onDisk: true }),
        'workspaces:delete': (): WorkspaceDeleteResult => {
          kept = [];
          return { ok: true, onDisk: true };
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(h.inputsOf('workspaces:delete')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    await waitFor(() => expect(h.inputsOf('workspaces:delete')).toEqual([{ id: ID }]));
    expect(await screen.findByText('No workspaces yet')).toBeInTheDocument();
    expect(useToastStore.getState().toasts).toEqual([
      expect.objectContaining({ title: 'Deleted the Writing workspace', tone: 'success' }),
    ]);
    expect(screen.queryByText('Your latest change is only in memory')).not.toBeInTheDocument();
    h.stop();
  });

  it('does not say that a workspace was deleted when the file still has it: it says that it is gone from the list only and may come back, and lets it be tried again', async () => {
    const user = userEvent.setup();
    let kept = [writing];
    let onDisk = true;
    const { h } = await mount({
      handlers: {
        'workspaces:list': () => ({ ready: true, workspaces: kept, onDisk }),
        'workspaces:delete': (): WorkspaceDeleteResult => {
          kept = [];
          onDisk = false;
          return { ok: true, onDisk: false };
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    expect(await screen.findByText('Your latest change is only in memory')).toBeInTheDocument();
    expect(screen.getByText('No workspaces yet')).toBeInTheDocument();
    const [toast, ...others] = useToastStore.getState().toasts;
    expect(others).toEqual([]);
    expect(toast).toMatchObject({
      title: 'Removed the Writing workspace from the list, but not from the disk',
      tone: 'warning',
    });
    expect(toast?.message).toMatch(/may come back when Beekeeper starts again/);
    expect(toast?.message).toMatch(/Try again/);
    // A sentence of this length is not gone in the time of a plain notice.
    expect(toast?.durationMs).toBeGreaterThan(4000);
    expect(toastTitles().some((title) => /deleted/i.test(title))).toBe(false);

    // The file can be written now: asking again writes it, and nothing is said to be in memory any more.
    onDisk = true;
    const asked = h.inputsOf('workspaces:list').length;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(screen.queryByText('Your latest change is only in memory')).not.toBeInTheDocument(),
    );
    expect(h.inputsOf('workspaces:list').length).toBeGreaterThan(asked);
    h.stop();
  });

  it('says that a workspace was not there when there was nothing to delete', async () => {
    const user = userEvent.setup();
    const { h } = await mount({
      handlers: {
        'workspaces:list': listing([writing]),
        'workspaces:delete': (): WorkspaceDeleteResult => ({ ok: false, reason: 'unknown' }),
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Yes, delete it' }));
    await waitFor(() => expect(toastTitles()).toContain('That workspace is not there any more.'));
    h.stop();
  });
});

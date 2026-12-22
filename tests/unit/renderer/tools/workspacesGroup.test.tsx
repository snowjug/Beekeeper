import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Workspace } from '@shared/hive/tools/workspaces/model';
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
  renderWithController,
  startController,
  toastTitles,
  type StartOptions,
} from '../settings/support';

const ID = '00000000-0000-4000-8000-000000000001';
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

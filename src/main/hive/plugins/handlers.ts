/**
 * Settings > AI and the plug-ins of agent tools (AG-17). The page names a plug-in by its folder and nothing else: what is approved is read again here, shown whole in the one native window of the
 * app, and kept only when the user pressed the button that approves it there and the plugin.json is still the one that was shown.
 */
import type { PluginApproval, PluginList, PluginRow } from '@shared/hive/plugins/view';
import type { IpcRouter } from '../../ipc/router';
import { pluginConfirmation, type ConfirmPage } from '../../workflows/confirmation';
import type { Confirmed } from '../../workflows/confirmer';
import type { PluginEntry, PluginStore } from './store';

export interface PluginHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  store: Pick<PluginStore, 'scan' | 'approve' | 'revoke'>;
  /** The plug-ins folder, as the page says it. */
  folder: string;
  /** The switch of Settings > AI. */
  enabled: () => boolean;
  /** The native window, over Settings. */
  confirm: (pages: readonly ConfirmPage[]) => Promise<Confirmed>;
  /** Writes what was approved to the disk; false when it could not be. */
  saved: () => Promise<boolean>;
  /** Opens the plug-ins folder, made when it is not there; false when Windows could not. */
  openFolder: () => Promise<boolean>;
  /** What the page is told when a change could not be written to the disk. */
  notSaved: string;
}

const rowOf = (entry: PluginEntry): PluginRow =>
  entry.status === 'invalid'
    ? { id: entry.folder, status: entry.status, problem: entry.problem }
    : {
        id: entry.folder,
        status: entry.status,
        name: entry.manifest.name,
        description: entry.manifest.description,
        hosts: entry.manifest.hosts,
        tools: entry.manifest.tools.map((tool) => tool.name),
      };

const refused = (message: string): PluginApproval => ({ state: 'refused', message });

export function registerPluginHandlers(deps: PluginHandlerDeps): void {
  const { router, store, folder, enabled, confirm, saved } = deps;

  const approve = async (id: string): Promise<PluginApproval> => {
    if (!enabled()) return refused('Switch plug-ins on first.');
    const entry = (await store.scan()).find((found) => found.folder === id);
    if (entry === undefined) return refused('That plug-in is not there any more.');
    if (entry.status === 'invalid') return refused(entry.problem);
    if (entry.status === 'approved') return { state: 'approved' };
    const asked = pluginConfirmation(entry.manifest);
    if (!asked.ok) {
      return refused('This plug-in is too long to be shown whole, so it cannot be approved.');
    }
    const answer = await confirm(asked.pages);
    if (answer === 'busy') {
      return refused('Another question of Beekeeper is open: answer it first.');
    }
    if (answer === 'no') return { state: 'cancelled' };
    if (!enabled()) return refused('Plug-ins were switched off meanwhile.');
    if (!(await store.approve(id, entry.digest))) {
      return refused(
        'It was not approved: its plugin.json was changed while you looked at it, or as many plug-ins as can be are approved already.',
      );
    }
    if (!(await saved())) throw new Error(deps.notSaved);
    return { state: 'approved' };
  };

  router.handle('plugins:list', async (): Promise<PluginList> => ({
    folder,
    plugins: (await store.scan()).map(rowOf),
  }));
  router.handle('plugins:approve', ({ id }) => approve(id));
  router.handle('plugins:revoke', async ({ id }) => {
    store.revoke(id);
    // Taken back for this run at once; a failure to write it would bring the approval back at the next start, so the page says so.
    if (!(await saved())) throw new Error(deps.notSaved);
  });
  router.handle('plugins:openFolder', async () => {
    if (!(await deps.openFolder())) throw new Error('The plug-ins folder could not be opened.');
  });
}

/**
 * Choosing the project folder of agents (AG-07). The folder is named by the dialog of Windows and by nothing that a page sends: what the person picked is looked at with the reader's own rules
 * (a folder of this PC, no drive or profile or protected place, reached by no link) and only then kept in the settings. A folder that may not be one is said why and changes nothing.
 */
import type { SettingsPatch } from '@shared/settings';
import type { IpcRouter } from '../../ipc/router';
import type { ProjectReader } from './project';
import { describeRefusal } from './tools';

/** How long the look at the chosen folder may take. */
const CHECK_MS = 10_000;

export interface DeveloperHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  reader: Pick<ProjectReader, 'check'>;
  settings: { update(patch: SettingsPatch): unknown; flush(): Promise<boolean> };
  /** The folder dialog, over the settings window: what was chosen, or null when the person closed it. */
  pickFolder: () => Promise<string | null>;
  /** What the page is told when the choice could not be written to the disk (it holds for this run of the program). */
  notSaved: string;
}

export function registerDeveloperHandlers(deps: DeveloperHandlerDeps): void {
  // One dialog at a time: a page that asks again while it is open is answered that nothing was chosen.
  let open = false;
  deps.router.handle('developer:chooseFolder', async () => {
    if (open) return { state: 'cancelled' };
    open = true;
    try {
      const folder = await deps.pickFolder();
      if (folder === null) return { state: 'cancelled' };
      const checked = await deps.reader.check(folder, AbortSignal.timeout(CHECK_MS));
      if (!checked.ok) return { state: 'refused', message: describeRefusal(checked.reason) };
      deps.settings.update({ ai: { developerFolder: folder } });
      if (!(await deps.settings.flush())) throw new Error(deps.notSaved);
      return { state: 'chosen' };
    } finally {
      open = false;
    }
  });
}

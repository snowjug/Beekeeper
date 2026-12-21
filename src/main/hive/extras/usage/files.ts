/**
 * The files port with the folders that it opens and shows counted (ME-05). It only counts: what the port finds, opens and shows is what it was, in the order that it was, for the Queen's tools
 * and the bar alike (a model must not learn the user's preferences from the order of what comes back, so nothing is re-ranked). A folder is counted when a file in it was opened, or when it was
 * shown, and only below one of the places of the user's documents; the port has already judged the path, and a path that it refused is not counted.
 */
import { win32 } from 'node:path';
import type { FileSearchPort, FoundFile } from '../../tools/ports';
import type { UsageService } from './ports';

/** How many results of a search are remembered as files or folders, for the one that is shown later. */
const REMEMBERED = 200;

export function withFolderCounting(
  port: FileSearchPort,
  usage: Pick<UsageService, 'begin' | 'folderUsed'>,
): FileSearchPort {
  const kinds = new Map<string, 'file' | 'folder'>();
  const remember = (found: readonly FoundFile[]): void => {
    for (const file of found) {
      kinds.delete(file.path);
      kinds.set(file.path, file.kind ?? 'file');
    }
    while (kinds.size > REMEMBERED) {
      const oldest = kinds.keys().next();
      if (oldest.done === true) break;
      kinds.delete(oldest.value);
    }
  };
  const folderOf = (path: string, shownAs: 'file' | 'folder'): string =>
    shownAs === 'folder' ? path : win32.dirname(path);

  return {
    ...port,
    // A lookup by name finds files only.
    find: async (query, limit, signal) => {
      const found = await port.find(query, limit, signal);
      remember(found);
      return found;
    },
    search: async (query, limit, signal) => {
      const result = await port.search(query, limit, signal);
      remember(result.found);
      return result;
    },
    open: async (path, signal, beforeHandoff) => {
      const ticket = usage.begin();
      const opened = await port.open(path, signal, beforeHandoff);
      if (opened) usage.folderUsed(ticket, folderOf(path, 'file'));
      return opened;
    },
    reveal: async (path, signal) => {
      const ticket = usage.begin();
      const shown = await port.reveal(path, signal);
      if (shown) usage.folderUsed(ticket, folderOf(path, kinds.get(path) ?? 'file'));
      return shown;
    },
  };
}

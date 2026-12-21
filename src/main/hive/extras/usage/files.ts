/**
 * The files port with the folders that it opens and shows counted (ME-05). It only counts: what the port finds, opens and shows is what it was, in the order that it was, for the Queen's tools
 * and the bar alike (a model must not learn the user's preferences from the order of what comes back, so nothing is re-ranked). A folder is counted when a file in it was opened, or when it was
 * shown, and only below one of the places of the user's documents; the port has already judged the path, and a path that it refused is not counted.
 */
import { win32 } from 'node:path';
import type { FileSearchPort } from '../../tools/ports';
import type { UsageService } from './ports';

/** What a path is on the disk now: a file, a folder, or null when it is neither or cannot be told. */
export type KindOf = (path: string) => Promise<'file' | 'folder' | null>;

/** The kind of a path as the disk says it, through the same port of the disk that the file port looks at files with: a link, or what cannot be read, is none. */
export function kindThrough(fs: {
  stat(path: string): Promise<{ isFile: boolean } | null>;
}): KindOf {
  return async (path) => {
    try {
      const info = await fs.stat(path);
      return info === null ? null : info.isFile ? 'file' : 'folder';
    } catch {
      return null;
    }
  };
}

export function withFolderCounting(
  port: FileSearchPort,
  usage: Pick<UsageService, 'begin' | 'folderUsed'>,
  kindOf: KindOf,
): FileSearchPort {
  // Only what is handed to Windows is wrapped, and each hands on everything that it is given (`...args`), so that a parameter that the port takes after those that are known here (the last word of
  // the caller, `beforeHandoff`) can never be dropped by this stand-in: it would take the check that comes just before the file is handed to Windows with it (c-win F1, c-wire F1, P0). What a
  // search finds is the port's own.
  return {
    ...port,
    open: async (...args) => {
      const ticket = usage.begin();
      const opened = await port.open(...args);
      // A file was opened: the folder that holds it is the one that is used.
      if (opened) usage.folderUsed(ticket, win32.dirname(args[0]));
      return opened;
    },
    reveal: async (...args) => {
      const ticket = usage.begin();
      const shown = await port.reveal(...args);
      if (!shown) return shown;
      // What it is, is asked of the disk now: what a search found of it a while ago may not be what it is (a folder that became a file is not counted as a folder, and the name of a file is
      // never what is counted).
      const kind = await kindOf(args[0]).catch(() => null);
      if (kind !== null)
        usage.folderUsed(ticket, kind === 'folder' ? args[0] : win32.dirname(args[0]));
      return shown;
    },
  };
}

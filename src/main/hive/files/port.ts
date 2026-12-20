/**
 * The files and the mail a task may use, as the ports the tools ask for. Files: the folders where the user keeps
 * their documents and nowhere else, never a place Guardian protects, never through a link that leads out. Mail: a
 * draft that opens in the mail app of the user and is never sent. The disk and the shell are handed in, so the
 * rules are tested without either.
 */
import { win32 } from 'node:path';
import { buildMailDraftUrl } from '@shared/webLinks';
import { isOpenablePath } from '../tools/fileTools';
import type { FilePort, FoundFile, MailPort } from '../tools/ports';

export interface DirEntry {
  name: string;
  /** A link, a junction or anything else is `other`: it is never followed. */
  kind: 'file' | 'directory' | 'other';
}

export interface FileSystemPort {
  /** The entries of a folder; throws when it cannot be read. */
  readdir(path: string): Promise<readonly DirEntry[]>;
  /** Null when there is nothing at that path. */
  stat(path: string): Promise<{ isFile: boolean; sizeBytes: number; modifiedAt: number } | null>;
  /** The path with every link resolved, or null when there is nothing there. */
  realpath(path: string): Promise<string | null>;
  /**
   * Whether Windows keeps the file or folder out of sight (its hidden attribute, which the protected files of the system
   * have too), which an ordinary name does
   * not show. True too when that cannot be told: what is not known to be in sight is not shown.
   */
  isHidden(path: string): Promise<boolean>;
}

export interface FilePortDeps {
  fs: FileSystemPort;
  /** The folders where the user keeps documents, as full Windows paths. */
  roots: () => readonly string[];
  /** Places Guardian does not let an agent read or change. */
  protectedPaths: () => readonly string[];
  /** Opens a file with the app Windows uses for it. False when it could not. */
  openPath: (path: string) => Promise<boolean>;
}

const MAX_DEPTH = 5;
const MAX_VISITED = 20_000;
const MAX_MATCHES = 300;
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  'node_modules',
  '$recycle.bin',
  'appdata',
  'system volume information',
  'windows',
  'program files',
  'program files (x86)',
]);

/** Is `path` the folder `root` or something inside it? Case does not matter on Windows. */
function inside(root: string, path: string): boolean {
  const relative = win32.relative(root, path);
  return !relative.startsWith('..') && !win32.isAbsolute(relative);
}

/** Every word of the query: the tool that asks bounds its length, and a word that was left out would name another file. */
function wordsOf(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
}

export function createFilePort(deps: FilePortDeps): FilePort {
  const isProtected = (path: string): boolean =>
    deps.protectedPaths().some((place) => inside(place, path));
  const roots = (): string[] =>
    deps
      .roots()
      .filter((root) => win32.isAbsolute(root) && !isProtected(root))
      .map((root) => win32.normalize(root));

  /** The places Guardian protects as they are named and as they really are: a link can make them two places. */
  const protectedPlaces = async (): Promise<string[]> => {
    const named = deps
      .protectedPaths()
      .filter((place) => win32.isAbsolute(place))
      .map((place) => win32.normalize(place));
    const real = await Promise.all(named.map((place) => deps.fs.realpath(place)));
    return [...named, ...real.flatMap((place) => (place === null ? [] : [win32.normalize(place)]))];
  };
  const isProtectedBy = (places: readonly string[], path: string): boolean =>
    places.some((place) => inside(place, path));

  /** The folders to look in, as the user knows them and as they really are; one that leads into a protected place is out. */
  const searchRoots = async (
    places: readonly string[],
    signal: AbortSignal,
  ): Promise<{ shown: string; real: string }[]> => {
    const found: { shown: string; real: string }[] = [];
    for (const shown of roots()) {
      if (signal.aborted) return [];
      const real = await deps.fs.realpath(shown);
      if (signal.aborted) return [];
      if (real === null) continue;
      const canonical = win32.normalize(real);
      if (!isProtectedBy(places, canonical)) found.push({ shown, real: canonical });
    }
    return found;
  };

  return {
    roots,

    find: async (query, limit, signal) => {
      const words = wordsOf(query);
      if (words.length === 0 || signal.aborted) return [];
      const places = await protectedPlaces();
      const starts = await searchRoots(places, signal);
      const matches: FoundFile[] = [];
      const queue: { root: string; path: string; real: string; depth: number }[] = [];
      for (const { shown, real } of starts) {
        if (signal.aborted) break;
        // A folder of documents that Windows keeps out of sight is no more searched than a folder inside one.
        if (await deps.fs.isHidden(shown)) continue;
        queue.push({ root: shown, path: shown, real, depth: 0 });
      }
      let visited = 0;

      while (queue.length > 0 && visited < MAX_VISITED && matches.length < MAX_MATCHES) {
        if (signal.aborted) break;
        const folder = queue.shift();
        if (folder === undefined) break;
        let entries: readonly DirEntry[];
        try {
          entries = await deps.fs.readdir(folder.path);
        } catch {
          continue;
        }
        for (const entry of entries) {
          // A stop that came while Windows was asked something ends the search before it asks anything more, and so does
          // having all the matches that it may hold: a folder with more of them than that is not asked about further.
          if (signal.aborted || matches.length >= MAX_MATCHES) break;
          visited += 1;
          if (visited > MAX_VISITED) break;
          const { name } = entry;
          if (name.startsWith('.') || name.startsWith('~$')) continue;
          // Shown as the user knows it; judged by where it really is, since a folder is never entered through a link.
          const path = win32.join(folder.path, name);
          const real = win32.join(folder.real, name);
          if (isProtectedBy(places, real)) continue;
          if (entry.kind === 'directory') {
            if (folder.depth < MAX_DEPTH && !SKIPPED_FOLDERS.has(name.toLowerCase())) {
              // A folder that Windows keeps out of sight is not entered, and nothing in it is named.
              if (await deps.fs.isHidden(path)) continue;
              queue.push({ root: folder.root, path, real, depth: folder.depth + 1 });
            }
            continue;
          }
          if (entry.kind !== 'file') continue;
          const lower = name.toLowerCase();
          if (!words.every((word) => lower.includes(word))) continue;
          // Only what would be listed is asked about, which keeps a big folder quick. A file may be hidden by Windows
          // whatever its name looks like.
          if (await deps.fs.isHidden(path)) continue;
          if (signal.aborted) break;
          const info = await deps.fs.stat(path);
          // What was found after the stop is not handed on.
          if (signal.aborted) break;
          if (info === null || !info.isFile) continue;
          matches.push({
            path,
            name,
            folder: win32.relative(win32.dirname(folder.root), folder.path),
            modifiedAt: info.modifiedAt,
            sizeBytes: info.sizeBytes,
          });
        }
      }
      return matches.sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, limit);
    },

    open: async (path, signal, beforeHandoff) => {
      if (!win32.isAbsolute(path)) return false;
      // Before the disk is asked anything: a path that is not inside one of the folders, as they are named, is no place to
      // look at, and looking at a share that is not the user's own would make Windows contact that server.
      const named = win32.normalize(path);
      if (!roots().some((root) => inside(root, named))) return false;
      // What counts is where the path really leads, whatever links it goes through. It is asked as it was checked, with
      // the separators that Windows reads: a path written with `/` is the same path, and is not asked any other way.
      const real = await deps.fs.realpath(named);
      if (signal.aborted) return false;
      if (real === null || !isOpenablePath(real)) return false;
      // The program that opens a file is the one for its kind, which the end of the name tells. What the user was asked
      // about, and what the rules for programs were held to, is a file of the kind that the path says: a link that
      // leads to a file of another kind (a name that ends in .txt for a PDF, or one that was pointed there since) is not
      // opened, since it would open in another program than the one that was asked about.
      if (win32.extname(real).toLowerCase() !== win32.extname(path).toLowerCase()) return false;
      const places = await protectedPlaces();
      if (signal.aborted || isProtectedBy(places, real)) return false;
      const folders = await searchRoots(places, signal);
      if (signal.aborted) return false;
      if (!folders.some((folder) => inside(folder.real, real))) return false;
      const info = await deps.fs.stat(real);
      if (signal.aborted || info === null || !info.isFile) return false;
      // The caller's last word, after everything that was awaited here: what was allowed may have changed while the file
      // was looked at (the program that Windows opens this kind of file in, for one).
      if (beforeHandoff !== undefined && !(await beforeHandoff())) return false;
      // The last look, with nothing awaited between it and the call: a stop that came meanwhile is still in time.
      if (signal.aborted) return false;
      return deps.openPath(real);
    },
  };
}

export interface MailPortDeps {
  /** Opens an address with the program Windows uses for it. */
  openExternal: (url: string) => Promise<void>;
}

/** A draft in the mail app of the user: the address, subject and text are written for them, and nothing is sent. */
export function createMailPort(deps: MailPortDeps): MailPort {
  return {
    compose: async (draft, signal, beforeHandoff) => {
      const url = buildMailDraftUrl(draft);
      if (url === null || signal.aborted) return false;
      try {
        // The caller's last word, as the last thing before the draft is handed over.
        if (beforeHandoff !== undefined && !(await beforeHandoff())) return false;
        // The last look, with nothing awaited between it and the call: a stop that came meanwhile is still in time.
        if (signal.aborted) return false;
        await deps.openExternal(url);
        return true;
      } catch {
        return false;
      }
    },
  };
}

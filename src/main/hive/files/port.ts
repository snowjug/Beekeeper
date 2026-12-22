/**
 * The files and the mail a task may use, as the ports the tools ask for. Files: the folders where the user keeps
 * their documents and nowhere else, never a place Guardian protects, never through a link that leads out. Mail: a
 * draft that opens in the mail app of the user and is never sent. The disk and the shell are handed in, so the
 * rules are tested without either.
 */
import { win32 } from 'node:path';
import {
  emptyFileQuery,
  isEmptyFileQuery,
  matchesFileQuery,
  matchesName,
  rankName,
  type FileQuery,
} from '@shared/hive/tools/fileQuery';
import { buildMailDraftUrl } from '@shared/webLinks';
import { isOpenablePath } from '../tools/fileTools';
import type {
  FileSearchPort,
  FileSearchResult,
  FoundFile,
  MailPort,
  UserFolder,
} from '../tools/ports';
import { asUserFolder } from '../tools/userFolders';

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
  /** The folders where the user keeps documents, as full Windows paths, or with the name that Windows knows each by. */
  roots: () => readonly (string | UserFolder)[];
  /** Places Guardian does not let an agent read or change. */
  protectedPaths: () => readonly string[];
  /** Opens a file with the app Windows uses for it. False when it could not. */
  openPath: (path: string) => Promise<boolean>;
  /** Shows a file or a folder in File Explorer, selected. Without it nothing is shown. */
  revealPath?: (path: string) => void;
  /** How far a search goes, where a test needs it to be less. */
  limits?: Partial<{ depth: number; visited: number; matches: number }>;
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

export function createFilePort(deps: FilePortDeps): FileSearchPort {
  const isProtected = (path: string): boolean =>
    deps.protectedPaths().some((place) => inside(place, path));
  const folders = (): UserFolder[] =>
    deps
      .roots()
      .map(asUserFolder)
      .filter(({ path }) => win32.isAbsolute(path) && !isProtected(path))
      .map(({ name, path }) => ({ name, path: win32.normalize(path) }));
  const roots = (): string[] => folders().map((folder) => folder.path);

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
  ): Promise<{ name: string; shown: string; real: string }[]> => {
    const found: { name: string; shown: string; real: string }[] = [];
    for (const { name, path: shown } of folders()) {
      if (signal.aborted) return [];
      const real = await deps.fs.realpath(shown);
      if (signal.aborted) return [];
      if (real === null) continue;
      const canonical = win32.normalize(real);
      if (!isProtectedBy(places, canonical)) found.push({ name, shown, real: canonical });
    }
    return found;
  };

  const limits = {
    depth: deps.limits?.depth ?? MAX_DEPTH,
    visited: deps.limits?.visited ?? MAX_VISITED,
    matches: deps.limits?.matches ?? MAX_MATCHES,
  };

  /**
   * Every file and folder in the folders that the query asks for, in the order that they were met: never in a place that Guardian protects,
   * never one that Windows keeps out of sight, never through a link. It looks at no more than `limits` say, and says when that was not all.
   */
  const walk = async (
    query: FileQuery,
    signal: AbortSignal,
  ): Promise<{ matches: FoundFile[]; truncated: boolean; searched: string[] }> => {
    const wantsFolders = query.include !== 'files';
    const wantsFiles = query.include !== 'folders';
    const places = await protectedPlaces();
    const starts = await searchRoots(places, signal);
    const matches: FoundFile[] = [];
    const searched: string[] = [];
    const queue: { root: string; path: string; real: string; depth: number }[] = [];
    for (const { name, shown, real } of starts) {
      if (signal.aborted) break;
      // A request that names a folder looks in that one, by the name that the user knows it by.
      if (query.root !== undefined && name.toLowerCase() !== query.root) continue;
      // A folder of documents that Windows keeps out of sight is no more searched than a folder inside one.
      if (await deps.fs.isHidden(shown)) continue;
      queue.push({ root: shown, path: shown, real, depth: 0 });
      searched.push(name);
    }
    let visited = 0;

    while (queue.length > 0 && visited < limits.visited && matches.length < limits.matches) {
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
        if (signal.aborted || matches.length >= limits.matches) break;
        visited += 1;
        if (visited > limits.visited) break;
        const { name } = entry;
        if (name.startsWith('.') || name.startsWith('~$')) continue;
        // Shown as the user knows it; judged by where it really is, since a folder is never entered through a link.
        const path = win32.join(folder.path, name);
        const real = win32.join(folder.real, name);
        if (isProtectedBy(places, real)) continue;
        const where = win32.relative(win32.dirname(folder.root), folder.path);
        if (entry.kind === 'directory') {
          const skipped = SKIPPED_FOLDERS.has(name.toLowerCase());
          const enter = folder.depth < limits.depth && !skipped;
          const candidate = wantsFolders && !skipped && matchesName(query, name);
          if (!enter && !candidate) continue;
          // A folder that Windows keeps out of sight is not entered, nor named, and nothing in it is.
          if (await deps.fs.isHidden(path)) continue;
          if (enter) queue.push({ root: folder.root, path, real, depth: folder.depth + 1 });
          if (candidate) {
            if (signal.aborted) break;
            const info = await deps.fs.stat(path);
            // What was found after the stop is not handed on.
            if (signal.aborted) break;
            if (
              info !== null &&
              !info.isFile &&
              matchesFileQuery(query, {
                name,
                kind: 'folder',
                sizeBytes: 0,
                modifiedAt: info.modifiedAt,
              })
            ) {
              matches.push({
                path,
                name,
                folder: where,
                modifiedAt: info.modifiedAt,
                sizeBytes: 0,
                kind: 'folder',
              });
            }
          }
          continue;
        }
        if (entry.kind !== 'file' || !wantsFiles) continue;
        if (!matchesName(query, name)) continue;
        // Only what would be listed is asked about, which keeps a big folder quick. A file may be hidden by Windows
        // whatever its name looks like.
        if (await deps.fs.isHidden(path)) continue;
        if (signal.aborted) break;
        const info = await deps.fs.stat(path);
        // What was found after the stop is not handed on.
        if (signal.aborted) break;
        if (info === null || !info.isFile) continue;
        if (
          !matchesFileQuery(query, {
            name,
            kind: 'file',
            sizeBytes: info.sizeBytes,
            modifiedAt: info.modifiedAt,
          })
        ) {
          continue;
        }
        matches.push({
          path,
          name,
          folder: where,
          modifiedAt: info.modifiedAt,
          sizeBytes: info.sizeBytes,
          kind: 'file',
        });
      }
    }
    const truncated =
      !signal.aborted &&
      (queue.length > 0 || visited >= limits.visited || matches.length >= limits.matches);
    return { matches, truncated, searched };
  };

  return {
    roots,
    folders,

    find: async (query, limit, signal) => {
      const words = wordsOf(query);
      if (words.length === 0 || signal.aborted) return [];
      const { matches } = await walk({ ...emptyFileQuery(), words, include: 'files' }, signal);
      return matches
        .sort((a, b) => b.modifiedAt - a.modifiedAt)
        .slice(0, limit)
        .map(({ kind: _kind, ...file }) => file);
    },

    search: async (query, limit, signal): Promise<FileSearchResult> => {
      if (isEmptyFileQuery(query) || signal.aborted)
        return { found: [], truncated: false, searched: [] };
      const walked = await walk(query, signal);
      const found = walked.matches
        .map((file) => ({ file, score: rankName(query, file.name) }))
        .sort(
          (a, b) =>
            b.score - a.score ||
            b.file.modifiedAt - a.file.modifiedAt ||
            (a.file.name.toLowerCase() < b.file.name.toLowerCase() ? -1 : 1),
        )
        .slice(0, limit)
        .map(({ file }) => file);
      return { found, truncated: walked.truncated, searched: walked.searched };
    },

    reveal: async (path, signal, beforeHandoff) => {
      if (deps.revealPath === undefined || signal.aborted || !win32.isAbsolute(path)) return false;
      // Before the disk is asked anything: a path that is not inside one of the folders, as they are named, is no place to look at.
      const named = win32.normalize(path);
      if (!roots().some((root) => inside(root, named))) return false;
      const real = await deps.fs.realpath(named);
      if (signal.aborted || real === null) return false;
      const places = await protectedPlaces();
      if (signal.aborted || isProtectedBy(places, real)) return false;
      const folders = await searchRoots(places, signal);
      if (signal.aborted || !folders.some((folder) => inside(folder.real, real))) return false;
      const info = await deps.fs.stat(real);
      if (signal.aborted || info === null) return false;
      // What Windows keeps out of sight is no more shown than it is listed.
      if (await deps.fs.isHidden(real)) return false;
      // The caller's last word, after everything that was awaited here: what was allowed may have changed while the file was looked at.
      if (beforeHandoff !== undefined && !(await beforeHandoff())) return false;
      // The last look, with nothing awaited between it and the call: a stop that came meanwhile is still in time.
      if (signal.aborted) return false;
      deps.revealPath(real);
      return true;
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

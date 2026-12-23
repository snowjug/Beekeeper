/**
 * The files tools as one service, which the commands of the bar and the tools of the Queen both end in. It is the one place that knows whether the
 * feature may be used now (the switch of Settings > Tools, and the permission to read files of Settings > Guardian), so that no way in can forget to
 * ask: a caller that is refused is told why, and the disk is not asked anything.
 */
import type { CapabilityMode } from '@shared/guardian/policy';
import { describeFileQuery, type FileQuery } from '@shared/hive/tools/fileQuery';
import type { BeforeHandoff } from '../../../commands/types';
import type { FileSearchPort, UserFolder } from '../ports';
import { foldersOf } from '../userFolders';
import type { FilesRefusal, SearchOutcome } from './present';

export type { FilesRefusal, SearchOutcome } from './present';

/** What a call comes to: its answer, or why the feature cannot be used now. */
export type Attempt<T> = { ok: true; value: T } | { ok: false; reason: FilesRefusal };

export interface FileToolsService {
  /** Why the files tools cannot be used now, or null when they can. Read-only mode is not a reason here: a search changes nothing. */
  unavailable(): FilesRefusal | null;
  /** The folders that are looked in, as full paths. */
  roots(): readonly string[];
  /** The same folders, each under its name. Without it each goes by the name of its directory. */
  folders?(): readonly UserFolder[];
  search(query: FileQuery, limit: number, signal: AbortSignal): Promise<Attempt<SearchOutcome>>;
  /**
   * Opens a file that a search found, with the program that Windows opens it in. False when it may not be, or could not. Refused while read-only mode is on, and asked again, as the
   * last thing before the file is handed to Windows, whether the switch, the permission and read-only mode still allow it.
   */
  open(path: string, signal: AbortSignal, beforeHandoff?: BeforeHandoff): Promise<Attempt<boolean>>;
  /** Shows a file or a folder that a search found in File Explorer: held back by read-only mode and looked at again at the end, as `open` is. */
  reveal(
    path: string,
    signal: AbortSignal,
    beforeHandoff?: BeforeHandoff,
  ): Promise<Attempt<boolean>>;
}

export interface FileToolsDeps {
  files: FileSearchPort;
  /** The switch of Settings > Tools. */
  enabled: () => boolean;
  /** What Settings > Guardian says of reading files: "deny" is no. */
  fileAccess: () => CapabilityMode;
  /** Read-only mode of Settings > Guardian is on, as it is right now. Absent: it never is. */
  readOnly?: () => boolean;
}

export function createFileToolsService(deps: FileToolsDeps): FileToolsService {
  const unavailable = (): FilesRefusal | null =>
    !deps.enabled() ? 'off' : deps.fileAccess() === 'deny' ? 'denied' : null;
  // What holds back the handing of a file to Windows: the feature, and then read-only mode (a program that is started or a window that is opened is no read).
  const handoffBlocked = (): FilesRefusal | null =>
    unavailable() ?? (deps.readOnly?.() === true ? 'read-only' : null);
  /**
   * The last word, which the port asks as the last thing before it hands the file over, after everything that it awaited on the disk. The caller's own last word comes first (it may take time: a
   * question, a probe), and the settings are looked at after it, as the very last thing: the user can turn read-only mode on, or the switch off, or take the permission away, while the file is being
   * looked at, and while the caller's word is waited for.
   */
  const lastWord =
    (callers: BeforeHandoff | undefined): BeforeHandoff =>
    async () =>
      (callers === undefined || (await callers())) && handoffBlocked() === null;
  const names = (): string[] => foldersOf(deps.files).map((folder) => folder.name);

  return {
    unavailable,
    roots: () => deps.files.roots(),
    folders: () => foldersOf(deps.files),

    search: async (query, limit, signal) => {
      const reason = unavailable();
      if (reason !== null) return { ok: false, reason };
      const result = await deps.files.search(query, limit, signal);
      return {
        ok: true,
        value: {
          query,
          description: describeFileQuery(query),
          found: result.found,
          truncated: result.truncated,
          searched: result.searched,
          places: names(),
        },
      };
    },

    open: async (path, signal, beforeHandoff) => {
      const reason = handoffBlocked();
      if (reason !== null) return { ok: false, reason };
      return { ok: true, value: await deps.files.open(path, signal, lastWord(beforeHandoff)) };
    },

    reveal: async (path, signal, beforeHandoff) => {
      const reason = handoffBlocked();
      if (reason !== null) return { ok: false, reason };
      return { ok: true, value: await deps.files.reveal(path, signal, lastWord(beforeHandoff)) };
    },
  };
}

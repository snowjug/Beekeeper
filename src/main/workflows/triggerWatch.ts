/**
 * Watches for what the triggers of the workflows name (LE-08), while offers may be made: a folder, by the watch of the file system, so that its files are not polled (once a minute it is only asked whether
 * the folder at its path is still the watched one); and the windows of a program, by a look at the windows every few seconds, only while a trigger names a program. What was there when the watch began is
 * not new, and neither is a window that was seen once and was out of sight meanwhile. It says which workflow's trigger happened, at most once in ten minutes for a workflow. No name of a file and no title
 * of a window leaves this module.
 */
import { failureForLog } from '@shared/failure';
import type { Trigger } from '@shared/hive/workflowTrigger';
import type { Logger } from '@shared/logger';
import type { ClearTimer, SetTimer } from '../services/timers';

export const WINDOW_LOOK_MS = 3_000;
/** How long after the last change of a folder it is looked at, so that a file that is being written or renamed is looked at once. */
export const FOLDER_SETTLE_MS = 2_000;
/** The longest that changes that do not stop put off the look. */
export const FOLDER_SETTLE_MOST_MS = 30_000;
export const TRIGGER_QUIET_MS = 10 * 60 * 1000;
/** A folder that could not be watched is tried again after this long, then twice as long each time, up to the most. */
export const FOLDER_RETRY_MS = 5_000;
export const FOLDER_RETRY_MOST_MS = 5 * 60 * 1000;
/** How often a watched folder is asked whether it is still the one at its path. */
export const FOLDER_CHECK_MS = 60_000;
/** The ids of windows that are remembered: more than any desktop has open, the oldest dropped first. */
const MAX_SEEN_WINDOWS = 4_096;

/** A file that is not done yet, or that is not the user's: a download in progress, a lock of Office, a hidden name. */
const UNFINISHED = /\.(crdownload|part|partial|download|tmp|temp)$|^~\$|^\./i;

export interface SeenWindow {
  readonly id: string;
  /** The name of the file of its program, in lower case, or null when that cannot be told. */
  readonly app: string | null;
  /** A window of File Explorer that shows a folder. */
  readonly folder?: true;
}

/** The process of File Explorer runs the desktop and the taskbars as well: only a window that shows a folder is File Explorer opened. */
export function opensProgram(window: SeenWindow): window is SeenWindow & { readonly app: string } {
  return window.app !== null && (window.app !== 'explorer.exe' || window.folder === true);
}

export interface TriggerWatchDeps {
  /** Milliseconds that only go forward (not the clock of the PC, which may be set back). */
  monotonic: () => number;
  setTimer: SetTimer;
  clearTimer: ClearTimer;
  /** Watches a folder for what happens in it; the returned function ends the watch. Throws when the folder cannot be watched; `failed` is called when a watch stops working. */
  watchFolder: (folder: string, happened: () => void, failed: () => void) => () => void;
  /** The names of the files of a folder now, its folders left out; one of which it cannot be told now whether it is a file is given to `unsure` instead. */
  filesIn: (folder: string, unsure?: (name: string) => void) => Promise<readonly string[]>;
  /** What tells the folder at this path now from another that takes its place, or null when there is none; throws when that cannot be told. Without it a folder is watched as it was found. */
  folderAt?: (folder: string) => Promise<string | null>;
  /** The windows that there are now, those of the programs in `programs` that are out of sight included, or null when that cannot be told. */
  windows: (programs: ReadonlySet<string>) => Promise<readonly SeenWindow[] | null>;
  /** The trigger of this workflow happened. */
  happened: (workflowId: string) => void;
  /** Which folders cannot be watched changed (`unwatched`). */
  changed?: () => void;
  logger: Logger;
}

interface Folder {
  close: () => void;
  /** The files that were there at the last look; null until the first one is done. */
  known: Set<string> | null;
  /** The handle of the wait for the folder to be quiet, or null, and when the first change of it was heard. */
  settle: unknown;
  unquiet: number;
  /** A listing is under way, and a change was heard during it, so that the folder is listed once more. */
  listing: boolean;
  stale: boolean;
  /** While a new name cannot be asked about: the handle of the wait for the next look (or null), and how long the one after it is. */
  again: unknown;
  againMs: number;
  /** What told the folder apart when it was last asked (undefined before the first answer), whether it could not be asked before that, and the handle of the wait for the next asking. */
  identity: string | null | undefined;
  untold: boolean;
  check: unknown;
}

export class TriggerWatch {
  private triggers: ReadonlyArray<readonly [string, Trigger]> = [];
  private readonly folders = new Map<string, Folder>();
  /** The files of a folder that another took the place of, until the new one is watched: what is new in it is what was not in them. */
  private readonly carried = new Map<string, Set<string>>();
  /** The folders that are to be watched, the wait for the next try of those that are not, and how long the one after that is. */
  private wantedFolders: ReadonlySet<string> = new Set();
  private retry: unknown = null;
  private retryMs = FOLDER_RETRY_MS;
  /** The unwatched folders as they were last told. */
  private reported = '';
  private look: unknown = null;
  private looking = false;
  private seen: Set<string> | null = null;
  /** The programs whose windows out of sight were listed at the last look: what appears of another program then is not new. */
  private listed: ReadonlySet<string> = new Set();
  /** When the trigger of each workflow was last told. */
  private readonly told = new Map<string, number>();
  private disposed = false;

  constructor(private readonly deps: TriggerWatchDeps) {}

  /** The triggers as they are now, and whether offers may be made: nothing is watched while they may not. */
  set(triggers: ReadonlyArray<readonly [string, Trigger]>, active: boolean): void {
    if (this.disposed) return;
    this.triggers = active ? triggers : [];
    this.watchFolders(
      new Set(this.triggers.flatMap(([, t]) => (t.kind === 'folder' ? [t.folder] : []))),
    );
    if (this.programs().size === 0) {
      this.stopLooking();
    } else if (this.look === null && !this.looking) {
      void this.lookAtWindows();
    }
  }

  /** Ends the watching for good: what is saved while the program ends does not begin it again. */
  dispose(): void {
    this.set([], false);
    this.disposed = true;
  }

  /** The folders that are wanted and cannot be watched now. */
  unwatched(): ReadonlySet<string> {
    return new Set([...this.wantedFolders].filter((path) => !this.folders.has(path)));
  }

  private programs(): ReadonlySet<string> {
    return new Set(this.triggers.flatMap(([, t]) => (t.kind === 'program' ? [t.program] : [])));
  }

  private watchFolders(wanted: ReadonlySet<string>): void {
    this.wantedFolders = wanted;
    for (const [path, folder] of this.folders) {
      if (!wanted.has(path)) this.closeFolder(path, folder);
    }
    for (const path of this.carried.keys()) {
      if (!wanted.has(path)) this.carried.delete(path);
    }
    this.watchMissing();
  }

  /** Watches the wanted folders that are not watched, and arranges another try of those that cannot be. */
  private watchMissing(): void {
    for (const path of this.wantedFolders) {
      if (!this.folders.has(path)) this.watchOne(path);
    }
    this.tryLater();
  }

  private watchOne(path: string): void {
    const folder: Folder = {
      close: () => undefined,
      known: this.carried.get(path) ?? null,
      settle: null,
      unquiet: 0,
      listing: false,
      stale: false,
      again: null,
      againMs: FOLDER_RETRY_MS,
      identity: undefined,
      untold: false,
      check: null,
    };
    try {
      folder.close = this.open(path, folder);
    } catch (error) {
      this.deps.logger.warn('A folder of a trigger could not be watched', failureForLog(error));
      return;
    }
    this.folders.set(path, folder);
    this.carried.delete(path);
    // The first look, at what is there, takes its place in the queue of looks: a change that is heard meanwhile is looked at after it.
    void this.compare(path, folder);
    void this.checkFolder(path, folder);
  }

  private open(path: string, folder: Folder): () => void {
    return this.deps.watchFolder(
      path,
      () => this.changed(path, folder),
      () => {
        this.deps.logger.warn('The watch of a folder of a trigger failed');
        this.letGo(path, folder);
        this.tryLater();
      },
    );
  }

  /** Ends a watch that is to be made again, keeping the files that it knew, so that what is new for the next one is told. */
  private letGo(path: string, folder: Folder): void {
    if (this.folders.get(path) !== folder) return;
    if (folder.known !== null) this.carried.set(path, folder.known);
    this.closeFolder(path, folder);
  }

  /** Opens the watch of a folder again in its place. False when it cannot be, and it is tried again after a while. */
  private reopen(path: string, folder: Folder): boolean {
    const before = folder.close;
    try {
      folder.close = this.open(path, folder);
    } catch (error) {
      this.deps.logger.warn('A folder of a trigger could not be watched', failureForLog(error));
      this.letGo(path, folder);
      this.tryLater();
      return false;
    }
    before();
    void this.compare(path, folder);
    return true;
  }

  /** A folder that was renamed or moved goes on being watched where it went: every so often the one at its path is asked about, and one that took its place is watched instead. */
  private async checkFolder(path: string, folder: Folder): Promise<void> {
    if (this.deps.folderAt === undefined) return;
    // While it cannot be told, the watch goes on as it is.
    const at = await this.deps.folderAt(path).catch(() => undefined);
    if (this.folders.get(path) !== folder) return;
    if (at === undefined) {
      folder.untold = folder.identity === undefined;
    } else {
      // Not told at first, another may have taken its place before it was: the one there now is watched.
      if (folder.untold || (folder.identity !== undefined && at !== folder.identity)) {
        this.letGo(path, folder);
        this.watchMissing();
        return;
      }
      // The watch was opened before this was told, and another folder may have taken the place in between: it is opened again, after.
      if (folder.identity === undefined && !this.reopen(path, folder)) return;
      folder.identity = at;
    }
    folder.check = this.deps.setTimer(() => {
      folder.check = null;
      void this.checkFolder(path, folder);
    }, FOLDER_CHECK_MS);
  }

  /** While a wanted folder is not watched, it is tried again after a while; once all are, nothing waits. */
  private tryLater(): void {
    const missing = this.unwatched();
    this.report(missing);
    if (missing.size === 0) {
      if (this.retry !== null) this.deps.clearTimer(this.retry);
      this.retry = null;
      this.retryMs = FOLDER_RETRY_MS;
      return;
    }
    if (this.retry !== null) return;
    this.retry = this.deps.setTimer(() => {
      this.retry = null;
      this.watchMissing();
    }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, FOLDER_RETRY_MOST_MS);
  }

  private report(missing: ReadonlySet<string>): void {
    const told = [...missing].sort().join('\n');
    if (told === this.reported) return;
    this.reported = told;
    this.deps.changed?.();
  }

  private closeFolder(path: string, folder: Folder): void {
    if (this.folders.get(path) !== folder) return;
    this.folders.delete(path);
    if (folder.settle !== null) this.deps.clearTimer(folder.settle);
    if (folder.again !== null) this.deps.clearTimer(folder.again);
    if (folder.check !== null) this.deps.clearTimer(folder.check);
    folder.close();
  }

  private changed(path: string, folder: Folder): void {
    if (this.folders.get(path) !== folder) return;
    const now = this.deps.monotonic();
    if (folder.settle !== null) {
      // A folder that does not stay quiet is looked at all the same: a wait that has lasted long is not begun again.
      if (now - folder.unquiet >= FOLDER_SETTLE_MOST_MS - FOLDER_SETTLE_MS) return;
      this.deps.clearTimer(folder.settle);
    } else {
      folder.unquiet = now;
    }
    folder.settle = this.deps.setTimer(() => {
      folder.settle = null;
      void this.compare(path, folder);
    }, FOLDER_SETTLE_MS);
  }

  /** One listing at a time: an older one that ended after a newer one would undo what the newer saw, the looks that it asked for among it. */
  private async compare(path: string, folder: Folder): Promise<void> {
    if (folder.listing) {
      folder.stale = true;
      return;
    }
    folder.listing = true;
    try {
      do {
        folder.stale = false;
        await this.lookIn(path, folder);
      } while (folder.stale && this.folders.get(path) === folder);
    } finally {
      folder.listing = false;
    }
  }

  private async lookIn(path: string, folder: Folder): Promise<void> {
    const listed = await this.listOf(path);
    if (this.folders.get(path) !== folder) return;
    if (listed === null) {
      // The folder is listed again, so that what was heard of it, or the first look, is not lost.
      if (folder.again === null) this.lookAgain(path, folder, true);
      return;
    }
    const before = folder.known;
    // What cannot be asked about now stays as it was: there if it was there, and not if it was not.
    const kept = listed.unsure.filter((name) => before === null || before.has(name));
    folder.known = new Set([...listed.files, ...kept]);
    // A new name that cannot be asked about yet is looked at again: when it can be, the folder need not change.
    this.lookAgain(
      path,
      folder,
      before !== null && listed.unsure.some((name) => !before.has(name) && !UNFINISHED.test(name)),
    );
    // Without a first look, what was there before cannot be told from what is new.
    if (before === null) return;
    if (!listed.files.some((name) => !before.has(name) && !UNFINISHED.test(name))) return;
    this.tell((trigger) => trigger.kind === 'folder' && trigger.folder === path);
  }

  private lookAgain(path: string, folder: Folder, wanted: boolean): void {
    if (folder.again !== null) this.deps.clearTimer(folder.again);
    folder.again = null;
    if (!wanted) {
      folder.againMs = FOLDER_RETRY_MS;
      return;
    }
    folder.again = this.deps.setTimer(() => {
      folder.again = null;
      void this.compare(path, folder);
    }, folder.againMs);
    folder.againMs = Math.min(folder.againMs * 2, FOLDER_RETRY_MOST_MS);
  }

  private async listOf(
    path: string,
  ): Promise<{ files: readonly string[]; unsure: readonly string[] } | null> {
    try {
      const unsure: string[] = [];
      const files = await this.deps.filesIn(path, (name) => unsure.push(name));
      return { files, unsure };
    } catch (error) {
      this.deps.logger.warn('A folder of a trigger could not be read', failureForLog(error));
      return null;
    }
  }

  private stopLooking(): void {
    if (this.look !== null) this.deps.clearTimer(this.look);
    this.look = null;
    this.seen = null;
    this.listed = new Set();
  }

  private async lookAtWindows(): Promise<void> {
    this.looking = true;
    let windows: readonly SeenWindow[] | null = null;
    // Kept apart from the triggers, which may change while the windows are listed: a program that is asked for later has its windows listed at the next look.
    const asked = this.programs();
    try {
      windows = await this.deps.windows(asked);
    } catch (error) {
      this.deps.logger.warn(
        'The windows could not be looked at for a trigger',
        failureForLog(error),
      );
    }
    this.looking = false;
    const wanted = this.programs();
    if (wanted.size === 0) return;
    if (windows !== null) this.note(windows, wanted, asked);
    this.look = this.deps.setTimer(() => {
      this.look = null;
      void this.lookAtWindows();
    }, WINDOW_LOOK_MS);
  }

  private note(
    windows: readonly SeenWindow[],
    wanted: ReadonlySet<string>,
    asked: ReadonlySet<string>,
  ): void {
    const first = this.seen === null;
    const seen = this.seen ?? new Set<string>();
    const opened = new Set<string>();
    for (const window of windows) {
      if (seen.has(window.id)) continue;
      seen.add(window.id);
      // What was out of sight of a program that was not asked for before is only seen now.
      if (!first && opensProgram(window) && wanted.has(window.app) && this.listed.has(window.app)) {
        opened.add(window.app);
      }
    }
    for (const oldest of seen) {
      if (seen.size <= MAX_SEEN_WINDOWS) break;
      seen.delete(oldest);
    }
    this.seen = seen;
    this.listed = asked;
    if (opened.size > 0) {
      this.tell((trigger) => trigger.kind === 'program' && opened.has(trigger.program));
    }
  }

  private tell(matches: (trigger: Trigger) => boolean): void {
    const now = this.deps.monotonic();
    for (const [id, trigger] of this.triggers) {
      const last = this.told.get(id);
      if (!matches(trigger) || (last !== undefined && now - last < TRIGGER_QUIET_MS)) continue;
      this.told.set(id, now);
      this.deps.happened(id);
    }
  }
}

/**
 * Searching every place that the user let Beekeeper look in (TO-19): the names of their files, their notes, reminders and timers, what they asked before, the apps of the PC and their
 * workspaces. The clipboard history is only offered and never read, since a list of it renumbers its items. Each place has its own switch in Settings > Tools, and one that belongs to a
 * feature with a switch of its own needs that too. Nothing is indexed, kept or sent: each search looks at what is there now, and what it did not look at is named with why.
 */
import type { Settings } from '@shared/settings';
import type { ToolsSwitch } from '@shared/hive/tools/settings';
import { MAX_WORDS, type FileQuery } from '@shared/hive/tools/fileQuery';
import type { HistoryService, NotesService, TimersService } from '../../../commands/types';
import type { ClipboardHistory } from '../clipboard/history';
import type { FileToolsService } from '../files/service';
import type { FoundFile } from '../ports';
import type { Workspaces } from '../workspaces/service';

export const SEARCH_SOURCES = [
  'files',
  'notes',
  'reminders',
  'history',
  'apps',
  'workspaces',
  'clipboard',
] as const;
export type SearchSource = (typeof SEARCH_SOURCES)[number];

const SWITCH_OF: Readonly<Record<SearchSource, ToolsSwitch>> = {
  files: 'searchFiles',
  notes: 'searchNotes',
  reminders: 'searchReminders',
  history: 'searchHistory',
  apps: 'searchApps',
  workspaces: 'searchWorkspaces',
  clipboard: 'searchClipboard',
};

/** The most that is shown of each place. */
export const SEARCH_LIMIT = 5;
/** The most that one place that takes its time is waited for. */
export const SEARCH_TIMEOUT_MS = 5_000;
/** An app is a hit only when its name is this close to the words. */
const APP_SCORE = 0.75;
const MAX_NOTES_LOOKED = 1_000;
const MAX_HISTORY_LOOKED = 200;
/** What was asked of these is never a hit: the searches themselves. */
const NEVER_FROM_HISTORY: ReadonlySet<string> = new Set(['search-everything', 'clipboard-history']);
/** What was asked of these holds the words of the notes or the reminders: a hit only while that place is searched. */
const HISTORY_OF: Readonly<Record<string, SearchSource>> = {
  notes: 'notes',
  reminder: 'reminders',
  alarm: 'reminders',
  timer: 'reminders',
};

export type SkipWhy = 'not-chosen' | 'off' | 'private' | 'denied' | 'locked' | 'slow' | 'failed';

export interface Reminder {
  label: string;
  endsAt: number;
}

export interface SearchResults {
  files: FoundFile[];
  notes: string[];
  reminders: Reminder[];
  history: string[];
  apps: string[];
  workspaces: string[];
  /** The clipboard history can be searched, by its own command. */
  clipboard: boolean;
  /** Not all of the files were looked through. */
  partial: boolean;
  skipped: { source: SearchSource; why: SkipWhy }[];
}

export interface SearchPorts {
  notes: Pick<NotesService, 'list' | 'assertReadable'>;
  timers: Pick<TimersService, 'list' | 'assertReadable'>;
  history: Pick<HistoryService, 'list' | 'assertReadable'>;
  apps: AppSearch;
}

/** The apps of the PC that a name may mean, the closest first, as the system layer finds them (which the Hive does not import). */
export interface AppSearch {
  /** `indexedOnly`: do not wait for the packaged apps, answer from what is listed by now. */
  findApps(
    query: string,
    limit?: number,
    options?: { indexedOnly?: boolean },
  ): Promise<readonly { app: { name: string }; score: number }[]>;
  /** Waits (at most `waitMs`) until the packaged apps are listed; without it they are taken to be. */
  packagedAppsListed?(waitMs: number): Promise<boolean>;
}

export interface UniversalSearch {
  /** The places that the user chose. */
  chosen(): SearchSource[];
  search(query: string, ports: SearchPorts, signal: AbortSignal): Promise<SearchResults>;
}

export interface UniversalSearchDeps {
  settings: () => Settings;
  files: Pick<FileToolsService, 'search' | 'unavailable'>;
  workspaces?: Pick<Workspaces, 'list' | 'ready'>;
  clipboard?: Pick<ClipboardHistory, 'unavailable'>;
  timeoutMs?: number;
}

const folded = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'");

/** The words of a request: what is looked for in a name or a text, all of them. */
export const searchWords = (query: string): string[] =>
  folded(query)
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word !== '')
    .slice(0, MAX_WORDS);

const holds = (text: string, words: readonly string[]): boolean => {
  const where = folded(text);
  return words.every((word) => where.includes(word));
};

/** What the promise gives, or 'slow' when it takes longer than the time. */
export async function within<T>(promise: Promise<T>, ms: number): Promise<T | 'slow'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'slow'>((resolve) => {
    timer = setTimeout(() => resolve('slow'), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

export function createUniversalSearch(deps: UniversalSearchDeps): UniversalSearch {
  const timeoutMs = deps.timeoutMs ?? SEARCH_TIMEOUT_MS;
  const chosen = (): SearchSource[] => {
    const { tools } = deps.settings();
    return SEARCH_SOURCES.filter((source) => tools[SWITCH_OF[source]]);
  };

  return {
    chosen,
    async search(query, ports, signal) {
      const words = searchWords(query);
      const results: SearchResults = {
        files: [],
        notes: [],
        reminders: [],
        history: [],
        apps: [],
        workspaces: [],
        clipboard: false,
        partial: false,
        skipped: [],
      };
      const began = new Set(chosen());
      const skip = (source: SearchSource, why: SkipWhy): void => {
        results.skipped = results.skipped.filter((skipped) => skipped.source !== source);
        results.skipped.push({ source, why });
      };

      const look = async (
        source: SearchSource,
        from: ReadonlySet<SearchSource>,
        run: () => void | Promise<void>,
      ): Promise<void> => {
        if (!from.has(source)) return;
        try {
          await run();
        } catch {
          skip(source, 'failed');
        }
      };
      /** A store that a program holds open lists as empty: that is said, and not "nothing". */
      const readable = (source: SearchSource, store: { assertReadable?(): void }): boolean => {
        try {
          store.assertReadable?.();
          return true;
        } catch {
          skip(source, 'locked');
          return false;
        }
      };

      // The places that take their time first: what they gave is shown only while they may still be looked at.
      if (words.length > 0) {
        await Promise.all([
          look('files', began, async () => {
            const late = AbortSignal.timeout(timeoutMs);
            const asked: FileQuery = { words, kinds: [], extensions: [], include: 'both' };
            const search = deps.files.search(asked, SEARCH_LIMIT, AbortSignal.any([signal, late]));
            // A read of the disk that does not come back is not waited for past the time (a little more, for what an ended search gives).
            const attempt = await within(search, timeoutMs + Math.ceil(timeoutMs / 10));
            if (attempt === 'slow') return skip('files', 'slow');
            if (!attempt.ok) return skip('files', attempt.reason === 'denied' ? 'denied' : 'off');
            const { found, searched, truncated } = attempt.value;
            // No folder was looked in (none is there, or Windows keeps them out of sight): that is not "nothing found".
            if (searched.length === 0 && found.length === 0) return skip('files', 'failed');
            results.files = found.slice(0, SEARCH_LIMIT);
            results.partial = truncated || late.aborted;
          }),
          look('apps', began, async () => {
            const found = await within(
              ports.apps.findApps(words.join(' '), SEARCH_LIMIT),
              timeoutMs,
            );
            if (found === 'slow') return skip('apps', 'slow');
            results.apps = found
              .filter((match) => match.score >= APP_SCORE)
              .slice(0, SEARCH_LIMIT)
              .map((match) => match.app.name);
          }),
        ]);
      }

      // A switch or a permission taken back meanwhile: the rest is looked at as they are now, and what was taken back is dropped.
      const still = new Set(chosen().filter((source) => began.has(source)));
      const filesHeld = deps.files.unavailable();
      if (still.has('files') && filesHeld !== null) {
        still.delete('files');
        skip('files', filesHeld === 'denied' ? 'denied' : 'off');
      }
      if (!still.has('files')) {
        results.files = [];
        results.partial = false;
      }
      if (!still.has('apps')) results.apps = [];
      for (const source of SEARCH_SOURCES) {
        if (!began.has(source)) skip(source, 'not-chosen');
        else if (!still.has(source) && !results.skipped.some((s) => s.source === source)) {
          skip(source, 'off');
        }
      }

      if (words.length > 0) {
        await Promise.all([
          look('notes', still, () => {
            if (!readable('notes', ports.notes)) return;
            results.notes = ports.notes
              .list(undefined, MAX_NOTES_LOOKED)
              .notes.filter((note) => holds(note.text, words))
              .slice(0, SEARCH_LIMIT)
              .map((note) => note.text);
          }),
          look('reminders', still, () => {
            if (!readable('reminders', ports.timers)) return;
            results.reminders = ports.timers
              .list()
              .filter((record) => holds(record.label, words))
              .slice(0, SEARCH_LIMIT)
              .map(({ label, endsAt }) => ({ label, endsAt }));
          }),
          look('history', still, () => {
            if (!readable('history', ports.history)) return;
            const seen = new Set<string>();
            for (const entry of ports.history.list(undefined, MAX_HISTORY_LOOKED)) {
              if (results.history.length === SEARCH_LIMIT) break;
              const command = entry.commandId ?? '';
              const kept = HISTORY_OF[command];
              if (NEVER_FROM_HISTORY.has(command) || (kept !== undefined && !still.has(kept))) {
                continue;
              }
              const key = folded(entry.text).trim();
              if (seen.has(key) || !holds(entry.text, words)) continue;
              seen.add(key);
              results.history.push(entry.text);
            }
          }),
          look('workspaces', still, () => {
            const { workspaces } = deps;
            if (workspaces === undefined || !deps.settings().tools.workspaces) {
              return skip('workspaces', 'off');
            }
            if (!workspaces.ready()) return skip('workspaces', 'locked');
            results.workspaces = workspaces
              .list()
              .filter((workspace) => holds(workspace.name, words))
              .slice(0, SEARCH_LIMIT)
              .map((workspace) => workspace.name);
          }),
          look('clipboard', still, () => {
            const why = deps.clipboard === undefined ? 'off' : deps.clipboard.unavailable();
            if (why !== null) return skip('clipboard', why);
            results.clipboard = true;
          }),
        ]);
      }
      results.skipped.sort(
        (a, b) => SEARCH_SOURCES.indexOf(a.source) - SEARCH_SOURCES.indexOf(b.source),
      );
      return results;
    },
  };
}

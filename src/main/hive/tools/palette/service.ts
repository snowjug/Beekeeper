/**
 * The command palette (TO-01): what the bar lists while the person types. Commands, pages of Settings and workspaces come at once; apps and files, which take longer, come by a second ask.
 * A row is offered only when running it would do what it says: the words of an app or a workspace are read by the same rules as a request that is sent. A file is named to the bar by a
 * random ref, and its path stays here. Nothing is kept of what was typed, nothing leaves the PC, and everything is forgotten when the bar goes away.
 */
import type { Settings } from '@shared/settings';
import { MAX_WORDS, type FileQuery } from '@shared/hive/tools/fileQuery';
import {
  PALETTE_PAGES,
  paletteSlowTakes,
  paletteTakes,
  type PaletteAnswer,
  type PaletteItem,
  type PaletteOpenResult,
  type PalettePart,
  type PaletteSettingsPage,
} from '@shared/hive/tools/palette';
import { saysWorkspace } from '@shared/hive/tools/workspaces/names';
import { isOpenablePath } from '../fileTools';
import { shownText } from '../files/present';
import type { FileToolsService } from '../files/service';
import { within, type AppSearch } from '../search/service';
import type { Workspaces } from '../workspaces/service';

const MOST_COMMANDS = 3;
const MOST_PAGES = 3;
const MOST_WORKSPACES = 3;
const MOST_APPS = 4;
const MOST_FILES = 5;
/** An app is listed when its name is this close to the words (a typo), or has words that begin with each of them ("notep"). */
const APP_SCORE = 0.75;
/** The most that apps, and files, are waited for. */
export const PALETTE_SLOW_MS = 1_500;
/** How long the full list of apps is waited for before the palette answers with what is listed by now. */
const APPS_SOON_MS = 300;
/** How long the follow-up of that waits: longer than `findApps` itself waits for the packaged apps. */
const APPS_LATE_MS = 7_000;
/** The most that opening a file or showing it may take. */
const OPEN_MS = 10_000;

export interface PaletteCommand {
  id: string;
  number: number;
  title: string;
  examples: readonly string[];
}

export interface PaletteDeps {
  settings: () => Settings;
  isPrivate: () => boolean;
  commands: () => readonly PaletteCommand[];
  /** What the words would do if they were sent: the command and what it understood, or null. It runs nothing. */
  routes: (text: string) => { commandId: string; slots: unknown } | null;
  files: Pick<FileToolsService, 'search' | 'open' | 'reveal' | 'unavailable'>;
  apps: AppSearch;
  workspaces?: Pick<Workspaces, 'list' | 'ready'>;
  /** A random name that nobody can guess, for a row and the file it stands for. */
  newId: () => string;
  timeoutMs?: number;
}

export interface Palette {
  query(text: string, part: PalettePart): Promise<PaletteAnswer>;
  open(ref: string): Promise<PaletteOpenResult>;
  /** The bar went away: the walk stops and the files that were listed are forgotten. A file that is being opened is still opened, since what opens it takes the bar's place. */
  hide(): void;
  /** A stop, a change of the settings or the end of a private session: as `hide`, and what is being opened is not. Returns how many opens that ended. */
  end(): number;
  /** Whether a file that was picked is still being opened: a stop ends it, so "forget that" is that stop and not a question for the memory. */
  opening(): boolean;
}

/** The words of a text, as they are matched: lower case, by letters and digits. */
const wordsOf = (text: string): string[] =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word !== '');

/** A verb that is said before a name ("open budget"): the name is looked up without it, in everything but the commands. */
const VERBS: ReadonlySet<string> = new Set(['open', 'launch', 'start', 'show', 'run']);
const namedIn = (words: readonly string[]): readonly string[] =>
  words.length > 1 && VERBS.has(words[0] ?? '') ? words.slice(1) : words;

/** Every word that was typed begins a word of the text. */
const beginsAll = (words: readonly string[], text: string): boolean => {
  const there = wordsOf(text);
  return words.every((word) => there.some((other) => other.startsWith(word)));
};

/** The best first; of the same worth, in the order in which they were given. */
const best = <T extends { worth: number }>(found: readonly T[], most: number): T[] =>
  [...found].sort((a, b) => b.worth - a.worth).slice(0, most);

export function createPalette(deps: PaletteDeps): Palette {
  const timeoutMs = deps.timeoutMs ?? PALETTE_SLOW_MS;
  /** The files that the last slow answer listed, by ref. */
  let refs = new Map<string, { path: string; action: 'open' | 'reveal' }>();
  /** The number of the newest slow ask: an older one gives nothing. */
  let newest = 0;
  let walk = new AbortController();
  /** The walk that is under way; it never rejects. */
  let walking: Promise<void> | null = null;
  /** The opens that are under way: a stop or a change of the settings ends them. */
  const opening = new Set<AbortController>();

  const hide = (): void => {
    newest += 1;
    walk.abort();
    refs = new Map();
  };

  const commands = (words: readonly string[]): PaletteItem[] => {
    const found = deps.commands().flatMap((command) => {
      const inTitle = beginsAll(words, command.title);
      const example =
        command.examples.find((text) => beginsAll(words, text)) ??
        command.examples.find((text) => beginsAll(words, `${command.title} ${text}`));
      if (example === undefined) return [];
      const starts = command.title.toLowerCase().startsWith(words.join(' '));
      return [{ worth: starts ? 3 : inTitle ? 2 : 1, command, example }];
    });
    found.sort((a, b) => a.command.number - b.command.number);
    return best(found, MOST_COMMANDS).map(({ command, example }) => ({
      id: `command:${command.id}`,
      kind: 'command',
      title: command.title,
      example,
    }));
  };

  const pages = (words: readonly string[]): PaletteItem[] => {
    const found = (Object.keys(PALETTE_PAGES) as PaletteSettingsPage[]).flatMap((page) => {
      const { title, words: more } = PALETTE_PAGES[page];
      if (!beginsAll(words, `settings ${title} ${more}`)) return [];
      return [{ worth: beginsAll(words, `settings ${title}`) ? 2 : 1, page, title }];
    });
    return best(found, MOST_PAGES).map(({ page, title }) => ({
      id: `settings:${page}`,
      kind: 'settings',
      title,
      page,
    }));
  };

  const workspaces = (words: readonly string[]): PaletteItem[] => {
    const kept = deps.workspaces;
    if (kept === undefined || !deps.settings().tools.workspaces || deps.isPrivate()) return [];
    if (!kept.ready()) return [];
    const found: PaletteItem[] = [];
    for (const workspace of kept.list()) {
      if (found.length === MOST_WORKSPACES) break;
      if (!beginsAll(words, `workspace ${workspace.name}`)) continue;
      const text = `start my ${workspace.name.toLowerCase()} workspace`;
      const read = deps.routes(text);
      const slots = read?.slots as { action?: string; name?: string } | undefined;
      if (read?.commandId !== 'workspace' || slots?.action !== 'start') continue;
      if (slots.name === undefined || !saysWorkspace(slots.name, workspace.name)) continue;
      found.push({
        id: `workspace:${workspace.id}`,
        kind: 'workspace',
        title: shownText(workspace.name, 60),
        text,
      });
    }
    return found;
  };

  /**
   * The apps of the words. When the full list takes longer than `wait` (the packaged apps are still being listed), what is listed by now is given, and `early` says so.
   */
  const apps = async (
    words: readonly string[],
    wait = APPS_SOON_MS,
  ): Promise<{ items: PaletteItem[]; early: boolean }> => {
    const query = words.join(' ');
    try {
      let found = await within(deps.apps.findApps(query, MOST_APPS), wait);
      const early = found === 'slow';
      if (early) {
        const listed = deps.apps.findApps(query, MOST_APPS, { indexedOnly: true });
        found = await within(listed, timeoutMs);
      }
      if (found === 'slow') return { items: [], early };
      const items = found
        .filter((match) => match.score >= APP_SCORE || beginsAll(words, match.app.name))
        .slice(0, MOST_APPS)
        .flatMap((match): PaletteItem[] => {
          const name = match.app.name;
          const text = `open ${name.toLowerCase()}`;
          const read = deps.routes(text);
          const meant = (read?.slots as { query?: string } | undefined)?.query;
          if (read?.commandId !== 'open-app' || meant !== name.toLowerCase()) return [];
          return [{ id: `app:${name}`, kind: 'app', title: shownText(name, 60), text }];
        });
      return { items, early };
    } catch {
      return { items: [], early: false };
    }
  };

  /** The files with every word in their names, and the refs that open them; nothing when the walk before this one has not ended. */
  const files = async (
    words: readonly string[],
    turn: number,
  ): Promise<{ items: PaletteItem[]; refs: typeof refs }> => {
    const none = {
      items: [],
      refs: new Map<string, { path: string; action: 'open' | 'reveal' }>(),
    };
    const { tools } = deps.settings();
    if (!tools.paletteFiles || deps.isPrivate() || deps.files.unavailable() !== null) return none;
    if (walking !== null && (await within(walking, timeoutMs)) === 'slow') return none;
    if (turn !== newest) return none;
    walk = new AbortController();
    const query: FileQuery = {
      words: words.slice(0, MAX_WORDS),
      kinds: [],
      extensions: [],
      include: 'both',
    };
    try {
      const asking = deps.files.search(
        query,
        MOST_FILES,
        AbortSignal.any([walk.signal, AbortSignal.timeout(timeoutMs)]),
      );
      walking = asking.then(
        () => undefined,
        () => undefined,
      );
      const attempt = await within(asking, timeoutMs + Math.ceil(timeoutMs / 10));
      if (attempt === 'slow' || !attempt.ok) return none;
      const listed = new Map<string, { path: string; action: 'open' | 'reveal' }>();
      const items = attempt.value.found.slice(0, MOST_FILES).map((file): PaletteItem => {
        const ref = deps.newId();
        const action = file.kind === 'file' && isOpenablePath(file.path) ? 'open' : 'reveal';
        listed.set(ref, { path: file.path, action });
        return {
          id: `file:${ref}`,
          kind: 'file',
          // Whole: two names that begin alike may differ only at their ends.
          title: shownText(file.name, 255),
          folder: shownText(file.folder, 260),
          ref,
          action,
        };
      });
      return { items, refs: listed };
    } catch {
      return none;
    }
  };

  /** Whether the packaged apps are listed, waited for at most `wait`; a PC that cannot say is taken to have them. */
  const listed = async (wait: number): Promise<boolean> => {
    try {
      return (await deps.apps.packagedAppsListed?.(wait)) ?? true;
    } catch {
      return true;
    }
  };

  const slow = async (asked: string, words: readonly string[]): Promise<PaletteAnswer> => {
    const turn = ++newest;
    walk.abort();
    refs = new Map();
    if (!paletteSlowTakes(asked)) return { items: [] };
    const name = namedIn(words);
    const [named, found, complete] = await Promise.all([apps(name), files(name, turn), listed(0)]);
    // A newer ask, or the end of the bar, has taken its place; and a switch may have been turned off meanwhile.
    if (turn !== newest || !deps.settings().tools.palette) return { items: [] };
    refs = found.refs;
    return {
      items: [...named.items, ...found.items],
      ...(named.early || !complete ? { again: true as const } : {}),
    };
  };

  /** The apps alone, once Windows has listed them all, or with `again` when it has not yet. */
  const appsAgain = async (words: readonly string[]): Promise<PaletteAnswer> => {
    const complete = await listed(APPS_LATE_MS);
    const named = await apps(words, complete ? APPS_LATE_MS : APPS_SOON_MS);
    return { items: named.items, ...(complete && !named.early ? {} : { again: true as const }) };
  };

  return {
    async query(text, part) {
      const asked = text.trim();
      if (!deps.settings().tools.palette || !paletteTakes(asked)) return { items: [] };
      const words = wordsOf(asked).slice(0, MAX_WORDS);
      if (words.length === 0) return { items: [] };
      if (part === 'slow') return slow(asked, words);
      const name = namedIn(words);
      if (part === 'apps') {
        return paletteSlowTakes(asked) ? appsAgain(name) : { items: [] };
      }
      return { items: [...commands(words), ...pages(name), ...workspaces(name)] };
    },

    async open(ref) {
      const { tools } = deps.settings();
      if (!tools.palette || !tools.paletteFiles) return { ok: false, why: 'off' };
      const entry = refs.get(ref);
      if (entry === undefined) return { ok: false, why: 'gone' };
      const own = new AbortController();
      opening.add(own);
      const signal = AbortSignal.any([own.signal, AbortSignal.timeout(OPEN_MS)]);
      // The last word before Windows is handed the file: still wanted, and file names still to be listed.
      const wanted = (): Promise<boolean> => {
        const now = deps.settings().tools;
        return Promise.resolve(!signal.aborted && now.palette && now.paletteFiles);
      };
      try {
        const attempt =
          entry.action === 'open'
            ? await deps.files.open(entry.path, signal, wanted)
            : await deps.files.reveal(entry.path, signal, wanted);
        if (!attempt.ok) return { ok: false, why: attempt.reason };
        return attempt.value ? { ok: true } : { ok: false, why: 'failed' };
      } catch {
        return { ok: false, why: 'failed' };
      } finally {
        opening.delete(own);
      }
    },

    hide,

    opening: () => opening.size > 0,

    end() {
      hide();
      const ended = opening.size;
      for (const one of opening) one.abort();
      opening.clear();
      return ended;
    },
  };
}

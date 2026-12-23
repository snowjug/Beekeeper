/**
 * The smart clipboard history (TO-04): what the user copied lately, kept in memory (and, when the user asked for that, sealed on the disk), found again and put back on the clipboard
 * by a word of the user. It is the one place that decides what is kept, for the bar's commands, the page of the settings and, later, the Queen's tools, so that no way in can leave a rule out.
 *
 * It is opt-in, and it records nothing that it is not sure of: a copy is kept only when every question about where it came from and what it holds is answered (`decideCapture`), the
 * clipboard as it was when the history was switched on, or when a private session ended, is never recorded, and a read that was begun before either of those changed is dropped. What is
 * kept is deleted when the switch goes off, and a switch that cannot be deleted from the disk says so.
 */
import { createHash } from 'node:crypto';
import { failureForLog } from '@shared/failure';
import type { AppRule } from '@shared/guardian/policy';
import { silentLogger, type Logger } from '@shared/logger';
import { checkSource, checkText, type AppRef } from '@shared/hive/tools/clipboard/capture';
import {
  addItem,
  expireItems,
  mergeKept,
  pinItem,
  removeItem,
  searchItems,
} from '@shared/hive/tools/clipboard/history';
import {
  previewOf,
  type ClipboardItem,
  type ClipboardKind,
} from '@shared/hive/tools/clipboard/item';
import type { ClipboardClearResult, ClipboardStatus } from '@shared/hive/tools/clipboard/status';
import type { ClipboardProbe, ClipboardStorage, ClipboardText, Every, StorageLoad } from './ports';

/** How often the clipboard is looked at while the history is on. A copy that is replaced within this time is missed. */
export const POLL_MS = 750;
/** How long after a read of the file that could not be made the next one is tried: until one is made, nothing is written over what is there. */
export const LOAD_RETRY_MS = 30_000;
/** How long a list that was shown is still the list that "number 2" means. */
export const LIST_LIFETIME_MS = 10 * 60 * 1000;
/** How many times a copy that cannot be read is tried again, one poll after the other, before it is let go. */
const READ_TRIES = 3;
/** How many items a list shows at the most. */
export const MAX_LISTED = 10;

const digestOf = (text: string): string => createHash('sha256').update(text).digest('base64');

/** What the history needs of the settings, asked again at every look, so that a switch takes effect at once. */
export interface ClipboardPolicy {
  /** The history is switched on (Settings > Tools). */
  enabled: boolean;
  /** What is kept is kept over a restart too, sealed. */
  keepOnDisk: boolean;
  /** Read-only mode: the history may be looked at, and nothing is put on the clipboard or pinned. */
  readOnly: boolean;
  /** The rules of the user for apps. */
  rules: readonly AppRule[];
}

export interface ClipboardHistoryDeps {
  probe: ClipboardProbe;
  text: ClipboardText;
  /** The window in front. It never rejects; null when there is none or it cannot be told. */
  foreground: () => Promise<AppRef | null>;
  /** The process of Beekeeper itself. */
  selfPid: number;
  policy: () => ClipboardPolicy;
  /** A private session is on: nothing is recorded and nothing is shown. */
  isPrivate: () => boolean;
  every: Every;
  now: () => number;
  newId: () => string;
  /** Where the history is kept when the user asked for that. Without it nothing is ever written. */
  storage?: ClipboardStorage;
  logger?: Logger;
}

/** Why the history cannot be used now: it is off, a private session is on, or read-only mode refuses what changes the clipboard. */
export type HistoryRefusal = 'off' | 'private' | 'read-only';

export type ItemRef = { number: number } | { id: string };

/** One item as a command shows it. */
export interface ClipboardEntry {
  /** Its place in the list that was shown last, from 1: what the user says to name it. */
  number: number;
  id: string;
  preview: string;
  kind: ClipboardKind;
  app: string | null;
  at: number;
  pinned: boolean;
  chars: number;
}

/** An item without a word of it: what a tool is told of it, to name it by. */
export type ItemMeta = Omit<ClipboardEntry, 'number' | 'preview'>;

export interface Listing {
  entries: ClipboardEntry[];
  /** How many items hold the words (all of them when none were said). */
  matches: number;
  /** How many items are kept. */
  total: number;
  query: string;
}

export type Failure =
  HistoryRefusal | 'stale' | 'not-found' | 'too-many-pinned' | 'failed' | 'stopped';
export type Outcome<T> = { ok: true; value: T } | { ok: false; reason: Failure };

/** What deleting one item came to: `onDisk` is false when the disk still holds it (the file could not be written without it, or could not be removed while nothing is to be kept there, or has not been read, so that nothing is written over it). */
export type Removal =
  { ok: true; value: ClipboardEntry; onDisk: boolean } | { ok: false; reason: Failure };

export interface ClipboardHistory {
  /** Why the history cannot be looked at now, or null. */
  unavailable(): 'off' | 'private' | null;
  status(): ClipboardStatus;
  /** The items that hold the words (all of them for none), the pinned first, at most `MAX_LISTED`; the list that "number 2" means from now on. */
  list(query?: string): Outcome<Listing>;
  /** All that is kept, without a word of it, the pinned first. The list that "number 2" means is not changed. */
  metadata(): Outcome<readonly ItemMeta[]>;
  /** Puts an item on the clipboard again. */
  recopy(ref: ItemRef, signal: AbortSignal): Promise<Outcome<ClipboardEntry>>;
  /** The whole text of an item, for what is done with it when the user asks (TO-05). */
  textOf(ref: ItemRef): Outcome<string>;
  pin(ref: ItemRef, pinned: boolean): Outcome<ClipboardEntry>;
  /** What the user kept is theirs to delete: read-only mode does not hold it back (it is a deletion of what Beekeeper kept, not a step on the PC). It waits for the file on the disk to be written without the item. */
  remove(ref: ItemRef): Promise<Removal>;
  clear(): Promise<ClipboardClearResult>;
  /** Looks at the clipboard once: what the timer does. */
  poll(): Promise<void>;
  /** The settings or the private session changed: starts or stops what has to be, and deletes what has to go. */
  refresh(): void;
  /** For this long, a change of the clipboard is where the history begins again, and no copy: one that was asked for in a private session may land after it. */
  hush(ms: number): void;
  /** A copy that was asked of a program and has not come yet, however late it comes: it is not recorded (until the deadline). */
  disown(copy: OwedCopy): void;
  dispose(): void;
}

/** A copy that Ctrl+C asked of a program: the clipboard stood at `before` when it was pressed. */
export interface OwedCopy {
  pid: number;
  /** The program, as the name of its file; null when it could not be told. */
  app: string | null;
  /** The number of the clipboard then; null when nothing had been copied in the session yet. */
  before: number | null;
  until: number;
}

/**
 * Whether two processes run the same file, by the names that Windows gives for them: compared as they are but for their case. A rule for words that a person says (`sameProgram`) would take a
 * name of marks alone or one with a space for no program.
 */
export function sameImage(one: string, other: string | null): boolean {
  return other !== null && one.toLowerCase() === other.toLowerCase();
}

export function createClipboardHistory(deps: ClipboardHistoryDeps): ClipboardHistory {
  const logger = deps.logger ?? silentLogger;
  let items: readonly ClipboardItem[] = [];
  /** Goes up at every change of the switch or of the private session: a look that began under an older number is dropped. */
  let generation = 0;
  let lastSequence: number | null = null;
  /** The next look only remembers where the clipboard stands. */
  let baseline = true;
  let stopTimer: (() => void) | null = null;
  let busy = false;
  let loading: Promise<void> | null = null;
  /**
   * Whether what is kept on the disk is part of `items` (or was found not to be there, or was given up): until then nothing is written, because a write would put the list of this run in place of a file that
   * was never read, and what the user kept would be gone for good. A read that was dropped (a private session began, the history was cleared) or that could not be made leaves it false.
   */
  let loaded = false;
  /** When the file was last asked to be read: a read that could not be made is tried again after `LOAD_RETRY_MS`. */
  let lastLoadAt = 0;
  /**
   * What the user did that a later read of the file is to take as done: the texts that they deleted, and whether they left each that they pinned or unpinned pinned. By the digest of the text, so that
   * what was deleted is not held on to. The file may not have been read when they did it, and it holds what was there before.
   */
  const deletedTexts = new Set<string>();
  const pinsSaid = new Map<string, boolean>();
  let shown: { ids: string[]; at: number } | null = null;
  let failedRead: { sequence: number; tries: number } | null = null;
  let diskProblem = false;
  /** What was kept on the disk could not be looked at (nothing can be sealed here): the history is in memory only. */
  let loadFailed = false;
  let wasEnabled = false;
  let wasPrivate = false;
  let wasKeeping = false;
  let started = false;
  /** Until when a change of the clipboard is where the history begins again (`hush`). */
  let quietUntil = 0;
  /** The copies that are owed (`disown`). Until its deadline, nothing that the program of one copies is recorded: its owed copy cannot be told from its other ones. */
  let owed: OwedCopy[] = [];

  const recording = (): boolean => deps.policy().enabled && !deps.isPrivate();

  /**
   * Whether the clipboard holds a copy of a program that owes one, made since its keys: by that process, by another of its name (a program may copy through one), or by one that cannot be told. A copy that
   * changes while its maker is asked is weighed again, as the next one.
   */
  function isOwed(sequence: number): boolean {
    owed = owed.filter((copy) => deps.now() < copy.until);
    if (owed.length === 0) return false;
    const owner = deps.probe.owner();
    return owed.some(
      (copy) =>
        sequence !== copy.before &&
        (owner === null ||
          owner.pid === copy.pid ||
          (copy.app !== null && sameImage(copy.app, owner.app))),
    );
  }

  const persisting = (): boolean => {
    const policy = deps.policy();
    // What is switched off is not kept anywhere, whatever the setting for the disk says.
    return policy.enabled && policy.keepOnDisk;
  };

  /** Whether a write may be made now: the history is kept on the disk and what is there has been read, so that nothing that was kept is written over. */
  const mayWrite = (): boolean => persisting() && loaded;

  const persist = (): void => {
    if (mayWrite()) deps.storage?.save(items);
  };

  /** What the file holds, as the user has left it since: without what they deleted, and not pinned where they unpinned it. */
  const asLeft = (onFile: readonly ClipboardItem[]): ClipboardItem[] =>
    onFile
      .filter((item) => !deletedTexts.has(digestOf(item.text)))
      .map((item) =>
        pinsSaid.get(digestOf(item.text)) === false ? { ...item, pinned: false } : item,
      );

  const prune = (): void => {
    const kept = expireItems(items, deps.now());
    if (kept === items) return;
    items = kept;
    persist();
  };

  const erase = (): Promise<boolean> => {
    if (deps.storage === undefined) return Promise.resolve(true);
    return deps.storage.erase().then((done) => {
      diskProblem = !done;
      return done;
    });
  };

  /**
   * Writes what is kept and says whether the disk holds that and no more: it cannot be said to while what is there has not been read (nothing is written over it). When nothing is to be kept there, the files
   * are removed again and are not said to be gone until they are: a removal that failed (a program had the file open) is not made good by the setting that asked for it.
   */
  const persisted = (): Promise<boolean> => {
    if (deps.storage === undefined) return Promise.resolve(true);
    if (!persisting()) return erase();
    if (!loaded) return Promise.resolve(false);
    deps.storage.save(items);
    return deps.storage.flush();
  };

  const load = async (ticket: number): Promise<void> => {
    if (deps.storage === undefined) return;
    let found: StorageLoad;
    try {
      found = await deps.storage.load();
    } catch (error) {
      logger.warn('The clipboard history could not read what was kept', failureForLog(error));
      found = { state: 'unavailable' };
    }
    if (ticket !== generation || !persisting()) return;
    loadFailed = found.state === 'unavailable';
    // Not read: the file may well be good, and nothing is written over it until it is.
    if (found.state === 'unavailable') return;
    const onFile = found.state === 'ready' ? found.items : [];
    // Nothing is recorded until this is read (the look waits for it), so what was kept is all there is, or lies under what was copied while the file could not be read. What expired while the program was not
    // running is dropped here.
    items = mergeKept(items, asLeft(onFile), deps.now());
    loaded = true;
    // A file that cannot be opened is of no use, and holds what the user once copied: it goes.
    if (found.state === 'damaged') void erase();
    // What is not as the file holds it (what was copied, pinned or deleted while it could not be read, and what has expired) is written now: the page says that the list is sealed on the disk.
    if (items.length !== onFile.length || items.some((item, index) => item !== onFile[index]))
      persist();
  };

  /** Reads what is kept on the disk, to put it under what is in memory. A read that was made is not made again. */
  const startLoad = (): void => {
    if (deps.storage === undefined || loaded) return;
    const ticket = generation;
    lastLoadAt = deps.now();
    loading = load(ticket).finally(() => {
      if (ticket === generation) loading = null;
    });
  };

  const startTimer = (): void => {
    stopTimer ??= deps.every(POLL_MS, () => void poll());
  };

  const stopTimerNow = (): void => {
    stopTimer?.();
    stopTimer = null;
  };

  /** The copy that the clipboard holds now, looked at once; a copy that changed while it was read is left for the next look. */
  async function capture(sequence: number, ticket: number): Promise<void> {
    // Where the copy came from, and what the formats say of it, is asked before its text is read: the text of a copy that is not to be recorded is never read.
    const excluded = deps.probe.excluded();
    const owner = deps.probe.owner();
    const foreground = await deps.foreground();
    if (ticket !== generation) return;
    // What the copy came from is looked at again with the rules of the moment that the text has been read: a rule that was made meanwhile keeps the text out, as one that was there before would have.
    const facts = {
      owner,
      foreground,
      // A format that cannot be told is a format that may be there.
      excluded: excluded !== false,
      selfPid: deps.selfPid,
    };
    const source = checkSource({ ...facts, rules: deps.policy().rules });
    let text: string | null = null;
    if ('app' in source) {
      try {
        text = await deps.text.read();
      } catch {
        // The clipboard is open in another program: tried again at the next look, a few times.
        failedRead =
          failedRead?.sequence === sequence
            ? { sequence, tries: failedRead.tries + 1 }
            : { sequence, tries: 1 };
        if (failedRead.tries >= READ_TRIES) {
          lastSequence = sequence;
          failedRead = null;
        }
        return;
      }
      if (ticket !== generation) return;
    }
    // Owner, formats and text are of one copy only when the number did not change while they were read.
    if (deps.probe.sequence() !== sequence) return;
    lastSequence = sequence;
    failedRead = null;
    if ('why' in source) {
      logger.debug(`The clipboard history did not keep a copy (${source.why})`);
      return;
    }
    const allowed = checkSource({ ...facts, rules: deps.policy().rules });
    if ('why' in allowed) {
      logger.debug(`The clipboard history did not keep a copy (${allowed.why})`);
      return;
    }
    const checked = checkText(text === '' ? null : text);
    if ('why' in checked) {
      logger.debug(`The clipboard history did not keep a copy (${checked.why})`);
      return;
    }
    items = addItem(items, {
      id: deps.newId(),
      text: checked.text,
      at: deps.now(),
      app: allowed.app,
    }).items;
    persist();
  }

  async function look(): Promise<void> {
    if (!recording()) return;
    const ticket = generation;
    // What was kept on the disk is read before anything is recorded above it, and read again after a while when it could not be: until it is read, nothing is written over it.
    if (loading === null && persisting() && deps.now() - lastLoadAt >= LOAD_RETRY_MS) startLoad();
    if (loading !== null) await loading;
    prune();
    const sequence = deps.probe.sequence();
    // Windows saying nothing is a clipboard that cannot be told from one that did not change.
    if (sequence === null || sequence === 0) return;
    if (baseline) {
      // While it is hushed, and at the first look after that, the clipboard as it stands is the new beginning.
      baseline = deps.now() < quietUntil;
      lastSequence = sequence;
      return;
    }
    if (sequence === lastSequence) return;
    if (isOwed(sequence)) {
      lastSequence = sequence;
      logger.debug(
        'The clipboard history did not keep a copy that was asked for in a private session',
      );
      return;
    }
    await capture(sequence, ticket);
  }

  async function poll(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await look();
    } catch (error) {
      logger.warn('The clipboard history could not look at the clipboard', failureForLog(error));
    } finally {
      busy = false;
    }
  }

  const refusalToRead = (): 'off' | 'private' | null => {
    if (!deps.policy().enabled) return 'off';
    return deps.isPrivate() ? 'private' : null;
  };

  const metaOf = (item: ClipboardItem): ItemMeta => ({
    id: item.id,
    kind: item.kind,
    app: item.app,
    at: item.at,
    pinned: item.pinned,
    chars: item.text.length,
  });

  const entryOf = (item: ClipboardItem, number: number): ClipboardEntry => ({
    ...metaOf(item),
    number,
    preview: previewOf(item.text),
  });

  const fail = (reason: Failure): { ok: false; reason: Failure } => ({ ok: false, reason });

  /** The item that a reference names: a number of the list that was shown last, while that list is still the one that is meant, or an id. */
  function resolve(ref: ItemRef): { item: ClipboardItem; number: number } | Failure {
    if ('id' in ref) {
      const found = items.find((entry) => entry.id === ref.id);
      // An item that is not in the list that was shown has no number (0).
      return found === undefined
        ? 'not-found'
        : { item: found, number: (shown?.ids.indexOf(found.id) ?? -1) + 1 };
    }
    if (shown === null || deps.now() - shown.at > LIST_LIFETIME_MS) return 'stale';
    const id = shown.ids[ref.number - 1];
    const found = id === undefined ? undefined : items.find((entry) => entry.id === id);
    return found === undefined ? 'not-found' : { item: found, number: ref.number };
  }

  const refusalToChange = (): HistoryRefusal | null =>
    refusalToRead() ?? (deps.policy().readOnly ? 'read-only' : null);

  return {
    unavailable: refusalToRead,

    status() {
      const policy = deps.policy();
      const paused = policy.enabled && deps.isPrivate();
      const keeping = policy.enabled && policy.keepOnDisk;
      return {
        enabled: policy.enabled,
        recording: policy.enabled && !paused,
        paused,
        count: policy.enabled ? items.length : 0,
        keepOnDisk: keeping,
        diskProblem: diskProblem || deps.storage?.lingering?.() === true,
        saveProblem: keeping && (loadFailed || deps.storage?.failed() === true),
      };
    },

    list(query = '') {
      const refusal = refusalToRead();
      if (refusal !== null) return fail(refusal);
      prune();
      const matches = searchItems(items, query);
      const listed = matches.slice(0, MAX_LISTED);
      shown = { ids: listed.map((entry) => entry.id), at: deps.now() };
      return {
        ok: true,
        value: {
          entries: listed.map((entry, index) => entryOf(entry, index + 1)),
          matches: matches.length,
          total: items.length,
          query,
        },
      };
    },

    metadata() {
      const refusal = refusalToRead();
      if (refusal !== null) return fail(refusal);
      prune();
      return { ok: true, value: searchItems(items, '').map(metaOf) };
    },

    textOf(ref) {
      const refusal = refusalToRead();
      if (refusal !== null) return fail(refusal);
      prune();
      const found = resolve(ref);
      return typeof found === 'string' ? fail(found) : { ok: true, value: found.item.text };
    },

    async recopy(ref, signal) {
      const refusal = refusalToChange();
      if (refusal !== null) return fail(refusal);
      const found = resolve(ref);
      if (typeof found === 'string') return fail(found);
      if (signal.aborted) return fail('stopped');
      const ticket = generation;
      try {
        await deps.text.write(found.item.text);
      } catch (error) {
        logger.warn('The clipboard history could not put an item back', failureForLog(error));
        return fail('failed');
      }
      if (signal.aborted) return fail('stopped');
      // The history may have been cleared, switched off or made private, or the item deleted, while the clipboard was being written: the text is on the clipboard all the same, and nothing is put back into what was forgotten.
      if (ticket !== generation || !items.some((entry) => entry.id === found.item.id)) {
        return { ok: true, value: entryOf(found.item, found.number) };
      }
      // The copy of the moment again: it comes to the front.
      const added = addItem(items, {
        id: found.item.id,
        text: found.item.text,
        at: deps.now(),
        app: found.item.app,
      });
      items = added.items;
      persist();
      return { ok: true, value: entryOf(added.item, found.number) };
    },

    pin(ref, pinned) {
      const refusal = refusalToChange();
      if (refusal !== null) return fail(refusal);
      const found = resolve(ref);
      if (typeof found === 'string') return fail(found);
      const result = pinItem(items, found.item.id, pinned);
      if (!result.ok) return fail(result.reason);
      items = result.items;
      pinsSaid.set(digestOf(found.item.text), pinned);
      persist();
      const updated = items.find((entry) => entry.id === found.item.id) ?? found.item;
      return { ok: true, value: entryOf(updated, found.number) };
    },

    async remove(ref) {
      const refusal = refusalToRead();
      if (refusal !== null) return fail(refusal);
      const found = resolve(ref);
      if (typeof found === 'string') return fail(found);
      items = removeItem(items, found.item.id);
      deletedTexts.add(digestOf(found.item.text));
      // The person is told when the file could not be written without the item: it would be there again at the next start.
      const onDisk = await persisted();
      return { ok: true, value: entryOf(found.item, found.number), onDisk };
    },

    async clear() {
      const cleared = items.length;
      // What is under way (a look that is reading the clipboard, what is being read from the disk) is dropped, and the clipboard as it stands is where the history begins again: what is on it is what was cleared.
      generation += 1;
      items = [];
      shown = null;
      baseline = true;
      loading = null;
      // What was kept is being removed: there is nothing on the disk that has to be read first, and what is written next loses nothing.
      loaded = true;
      loadFailed = false;
      const diskCleared = await erase();
      return { cleared, diskCleared };
    },

    poll,

    refresh() {
      const policy = deps.policy();
      const isPrivate = deps.isPrivate();
      const enabled = policy.enabled;
      const keeping = enabled && policy.keepOnDisk;
      const first = !started;
      const becameEnabled = enabled && !wasEnabled;
      const becameDisabled = !enabled && (wasEnabled || !started);
      const privateChanged = isPrivate !== wasPrivate;
      const stoppedKeeping = !keeping && wasKeeping;
      const startedKeeping = keeping && !wasKeeping;
      wasEnabled = enabled;
      wasPrivate = isPrivate;
      wasKeeping = keeping;
      started = true;

      if (becameDisabled) {
        // Nothing is kept of what is switched off: not in memory, not on the disk, and what a look had begun is dropped.
        generation += 1;
        stopTimerNow();
        items = [];
        shown = null;
        loading = null;
        failedRead = null;
        loadFailed = false;
        void erase();
        return;
      }
      if (!enabled) return;
      if (privateChanged || becameEnabled) {
        // What is copied in a private session is never recorded, not even by a look that comes after it: where the clipboard stands is the new beginning.
        generation += 1;
        shown = null;
        baseline = true;
        lastSequence = null;
        failedRead = null;
        if (isPrivate) stopTimerNow();
        else startTimer();
      }
      if (becameEnabled && keeping) {
        loaded = false;
        startLoad();
      } else if (privateChanged && !isPrivate && keeping) {
        // A private session drops the read that was under way: it is made again when the session ends, and nothing is written before it is made.
        startLoad();
      }
      if (stoppedKeeping && !becameEnabled) {
        // What was being read is of a file that is being removed: it is dropped, and it is not read back if the user asks for the file again.
        generation += 1;
        loading = null;
        loadFailed = false;
        void erase();
      }
      // A run that was stopped before it could remove the files that it was told to stop keeping (or that could not) left them behind: the first look at the settings removes them, and says so when they stay.
      if (first && !keeping) void erase();
      if (startedKeeping && !becameEnabled) {
        // The list is written in the place of whatever was left: the user stopped keeping the file, and what they stopped keeping is not to be read back.
        loaded = true;
        deps.storage?.save(items);
      }
    },

    hush(ms) {
      quietUntil = Math.max(quietUntil, deps.now() + ms);
      baseline = true;
    },

    disown(copy) {
      owed.push(copy);
    },

    dispose() {
      generation += 1;
      stopTimerNow();
    },
  };
}

import type { AppRef } from '@shared/hive/tools/clipboard/capture';
import type { ClipboardItem } from '@shared/hive/tools/clipboard/item';
import {
  createClipboardHistory,
  type ClipboardHistory,
  type ClipboardPolicy,
} from '@main/hive/tools/clipboard/history';
import type {
  ClipboardProbe,
  ClipboardStorage,
  ClipboardText,
  Every,
  StorageLoad,
} from '@main/hive/tools/clipboard/ports';

export const SELF_PID = 4242;
export const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
export const HOUR = 3_600_000;

export const notepad: AppRef = { pid: 100, app: 'notepad.exe' };
export const chrome: AppRef = { pid: 200, app: 'chrome.exe' };
export const beekeeper: AppRef = { pid: SELF_PID, app: 'beekeeper.exe' };

/** The clipboard of a PC, which a test fills: who owns it, which formats it has, and a way to change it in the middle of a read. */
export class FakeClipboard implements ClipboardProbe, ClipboardText {
  number: number | null = 1;
  content = '';
  from: AppRef | null = notepad;
  hasExcludedFormat: boolean | null = false;
  /** How many reads fail before one is let through. */
  failures = 0;
  reads = 0;
  writes: string[] = [];
  /** Run in the middle of a read: a copy that is made while the text is being read. */
  duringRead: (() => void) | null = null;
  /** A read waits for this before it answers. */
  gate: Promise<void> | null = null;
  /** A write waits for this before the clipboard holds what was written. */
  writeGate: Promise<void> | null = null;

  /** Somebody copies: the clipboard changes, and so does the number that Windows counts its changes with. */
  copy(text: string, from: AppRef | null = notepad, excluded: boolean | null = false): void {
    this.number = (this.number ?? 0) + 1;
    this.content = text;
    this.from = from;
    this.hasExcludedFormat = excluded;
  }

  sequence = (): number | null => this.number;
  owner = (): AppRef | null => this.from;
  excluded = (): boolean | null => this.hasExcludedFormat;

  async read(): Promise<string> {
    this.reads += 1;
    if (this.gate !== null) await this.gate;
    this.duringRead?.();
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('The clipboard is open in another program.');
    }
    return this.content;
  }

  async write(text: string): Promise<void> {
    this.writes.push(text);
    if (this.writeGate !== null) await this.writeGate;
    this.copy(text, beekeeper);
  }
}

/** The timer of the poll, which a test runs by hand. */
export class FakeEvery {
  started = 0;
  stopped = 0;
  running = false;
  interval: number | null = null;

  every: Every = (ms) => {
    this.started += 1;
    this.running = true;
    this.interval = ms;
    return () => {
      this.stopped += 1;
      this.running = false;
    };
  };
}

export class FakeStorage implements ClipboardStorage {
  loadResult: StorageLoad = { state: 'absent' };
  saved: ClipboardItem[][] = [];
  /** The writes and erases, in the order in which they were asked for. */
  asked: ('save' | 'erase')[] = [];
  erased = 0;
  eraseResult = true;
  loads = 0;
  flushes = 0;
  /** The last write could not be made. */
  writeFailed = false;
  /** A load waits for this before it answers. */
  gate: Promise<void> | null = null;

  async load(): Promise<StorageLoad> {
    this.loads += 1;
    if (this.gate !== null) await this.gate;
    return this.loadResult;
  }

  save(items: readonly ClipboardItem[]): void {
    this.asked.push('save');
    this.saved.push([...items]);
  }

  erase(): Promise<boolean> {
    this.asked.push('erase');
    this.erased += 1;
    return Promise.resolve(this.eraseResult);
  }

  flush(): Promise<boolean> {
    this.flushes += 1;
    return Promise.resolve(!this.writeFailed);
  }

  failed(): boolean {
    return this.writeFailed;
  }
}

export interface HistoryWorld {
  history: ClipboardHistory;
  clipboard: FakeClipboard;
  clock: { now: number };
  policy: ClipboardPolicy;
  flags: { private: boolean };
  timer: FakeEvery;
  storage: FakeStorage | undefined;
  foreground: { current: AppRef | null };
  /** Asking which window is in front waits for this before it answers. */
  foregroundGate: { current: Promise<void> | null };
  signal: AbortSignal;
  /** Copies a text the way a person does, and lets the history look at the clipboard once. */
  copyAndPoll(text: string, from?: AppRef | null, excluded?: boolean | null): Promise<void>;
  /** The first look of a history that was just switched on: it only notes where the clipboard stands. */
  baseline(): Promise<void>;
  /** What the history shows now, in the order it shows it. */
  texts(): string[];
}

export function historyWorld(
  options: { policy?: Partial<ClipboardPolicy>; storage?: boolean; start?: boolean } = {},
): HistoryWorld {
  const clipboard = new FakeClipboard();
  const clock = { now: NOW };
  const policy: ClipboardPolicy = {
    enabled: true,
    keepOnDisk: false,
    readOnly: false,
    rules: [],
    ...options.policy,
  };
  const flags = { private: false };
  const timer = new FakeEvery();
  const storage = options.storage === true ? new FakeStorage() : undefined;
  const foreground: { current: AppRef | null } = { current: notepad };
  const foregroundGate: { current: Promise<void> | null } = { current: null };
  let serial = 0;
  const history = createClipboardHistory({
    probe: clipboard,
    text: clipboard,
    foreground: async () => {
      if (foregroundGate.current !== null) await foregroundGate.current;
      return foreground.current;
    },
    selfPid: SELF_PID,
    policy: () => policy,
    isPrivate: () => flags.private,
    every: timer.every,
    now: () => clock.now,
    newId: () => {
      serial += 1;
      return `id${String(serial)}`;
    },
    ...(storage === undefined ? {} : { storage }),
  });
  const world: HistoryWorld = {
    history,
    clipboard,
    clock,
    policy,
    flags,
    timer,
    storage,
    foreground,
    foregroundGate,
    signal: new AbortController().signal,
    async copyAndPoll(text, from = notepad, excluded = false) {
      clipboard.copy(text, from, excluded);
      await history.poll();
    },
    async baseline() {
      await history.poll();
    },
    texts() {
      const listing = history.list();
      return listing.ok ? listing.value.entries.map((entry) => entry.preview) : [];
    },
  };
  if (options.start !== false) {
    history.refresh();
  }
  return world;
}

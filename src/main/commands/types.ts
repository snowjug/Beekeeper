/**
 * Contracts for the command engine. Everything under src/main/commands, src/main/system
 * and src/main/services (except explicit electron adapters) must stay free of `electron`
 * imports so it can be unit-tested in plain Node: dependencies are injected.
 */
import type {
  Card,
  CardIcon,
  CommandResult,
  ConfirmCard,
  ConversationTurn,
  DefinitionCard,
  HistoryEntry,
  HistoryTask,
  NoteItem,
  TimerCard,
  WeatherCard,
} from '@shared/cards';
import type { TaskStatus } from '@shared/hive/task';
import type { UsageService } from '../hive/extras/usage/ports';
import type { ToolsServices } from '../hive/tools/services';
import type { BrowserPreference } from '../memory/typed';
import type { SystemApi } from '../system/types';

export type { Logger } from '@shared/logger';
import type { Logger } from '@shared/logger';
// What the engine reads of a text (see text.ts) is in the shared folder: the assistant bar reads what it hears the same way.
export type { NormalizedInput } from '@shared/assistant/normalize';
import type { NormalizedInput } from '@shared/assistant/normalize';

export type CommandGroup = 'apps-web' | 'info' | 'productivity' | 'system' | 'assistant';

export interface ParseContext {
  now: Date;
  /** Most recent turn last, at most 5. */
  turns: readonly ConversationTurn[];
  /** The words that these were read from name the user's own things (`lib/thisPc.ts`): no command that sends words out takes them. */
  keepWords?: boolean;
  /** The words were heard by a recognizer: no typo tolerance is given (`text.ts`, `readExactly`). */
  heard?: boolean;
}

export interface CommandMatch<S> {
  slots: S;
  /** 0..1 - how sure the matcher is. Highest score wins, `priority` breaks ties. */
  score: number;
}

/** Read-only settings snapshot visible to commands. */
export interface CommandSettings {
  units: 'metric' | 'imperial';
  weatherLocation: { mode: 'auto' | 'manual'; city: string };
  /** True when Azure OpenAI is configured and usable. */
  aiConfigured: boolean;
  /** Set when Guardian's read-only mode is on: a command that goes on in it leaves out what would change something. */
  readOnly?: true;
}

export interface RunContext {
  now: Date;
  turns: readonly ConversationTurn[];
  settings: CommandSettings;
  services: CommandServices;
  logger: Logger;
  /** Aborted when the user says stop / presses Esc. */
  signal: AbortSignal;
  /**
   * The last word of a step that was allowed, to be asked as the very last thing before it hands something to Windows
   * (an address, a file, a mail draft) or does something on the screen: false says that what was allowed does not hold
   * any more (the program that Windows opens the thing in is another, or read-only mode was switched on), and nothing
   * is done. A run that has none has nothing to hold it to.
   */
  beforeHandoff?: BeforeHandoff;
  /**
   * For an effect that goes on after its last word, in a program that is not Beekeeper (a step on the screen that the
   * engine is doing): asked as it begins, it gives the signal to do it with in place of `signal`, which read-only mode also
   * ends, as a stop ends it, if it is switched on while the effect is under way. The effect is counted as begun: whatever
   * it had done when it was ended stands. A run that has none is not held after its last word.
   */
  holdEffect?: HoldEffect;
  /** Creates a unique card id. */
  newId(): string;
}

/** The last word before something is handed to Windows to be opened, or done on the screen: false means that it is not to be. */
export type BeforeHandoff = () => Promise<boolean>;

/** An effect that is under way, held to read-only mode. */
export interface HeldEffect {
  /** The signal of the task, which read-only mode also ends. */
  signal: AbortSignal;
  /** Whether it was read-only mode that ended it. */
  endedByMode(): boolean;
  /** The effect is over, one way or the other: nothing is watched any more. */
  release(): void;
}

export type HoldEffect = (signal: AbortSignal) => HeldEffect;

export interface CommandModule<S = unknown> {
  /** Stable kebab-case id, e.g. "open-app". */
  readonly id: string;
  /** Number in the product spec (1-29). */
  readonly number: number;
  readonly group: CommandGroup;
  /** Short title shown in the command gallery. */
  readonly title: string;
  readonly icon: CardIcon;
  /** Phrases shown in the gallery; each must be matched by this command. */
  readonly examples: readonly string[];
  /** Tie-breaker when two commands score the same (higher wins). Default 0. */
  readonly priority?: number;
  /**
   * The command takes text that is in quotes letter for letter (a name for files, say). A request that has some, and that the Hindi rewriting changes (which drops the quotes and translates what is
   * in them), is read as it was said when this command matches it, and as it was rewritten when any other does.
   */
  readonly readsQuotedText?: true;
  /**
   * The words of the request, or a part of them, go to a service of the internet (a search, a lookup, a website): the engine never gives this command a search of the user's own things
   * on this PC (`lib/thisPc.ts`).
   */
  readonly sendsWords?: true;
  /**
   * Whether this reading of a request holds words that the person gave as a name and that the rewriting of Hindi would translate (a workspace called काम would become "down"): when the words as they were said are
   * read like this, they are read as they were said. A method, like `run`, so that a command of typed slots is still a command of any slots.
   */
  readsAsSaid?(slots: S): boolean;
  /** Pure function: decide whether the input is for this command and extract slots. */
  match(input: NormalizedInput, ctx: ParseContext): CommandMatch<S> | null;
  run(slots: S, ctx: RunContext): Promise<CommandResult> | CommandResult;
}

/**
 * Type-erased module as stored in registries. Method-style declarations make
 * `CommandModule<{ query: string }>` assignable to this.
 */
export type AnyCommandModule = CommandModule<unknown>;

/** Identity helper that infers the slot type from `match`. */
export function defineCommand<S>(module: CommandModule<S>): CommandModule<S> {
  return module;
}

export interface ParsedIntent {
  command: AnyCommandModule;
  slots: unknown;
  score: number;
  input: NormalizedInput;
}

// ---------------------------------------------------------------------------
// Services injected into commands
// ---------------------------------------------------------------------------

export interface WeatherQuery {
  /** City / place name. Undefined = the user's default location. */
  place?: string;
  units: 'metric' | 'imperial';
}

export type WeatherErrorCode = 'no-network' | 'not-found' | 'bad-response' | 'no-location';

export class WeatherError extends Error {
  constructor(
    readonly code: WeatherErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WeatherError';
  }
}

export interface WeatherService {
  /** Resolves a forecast (7 days) for the place; `focusDay` is set by the caller. */
  forecast(
    query: WeatherQuery,
  ): Promise<Omit<WeatherCard, 'id' | 'createdAt' | 'focusDay' | 'verdict'>>;
}

export interface DictionaryService {
  /** Returns null when the word is unknown. Throws on network failures. */
  define(word: string): Promise<Omit<DefinitionCard, 'id' | 'createdAt'> | null>;
}

export interface NotesService {
  add(text: string): NoteItem;
  /** Newest first. `query` filters case-insensitively. */
  list(query?: string, limit?: number): { notes: NoteItem[]; total: number };
  /**
   * Throws `StoreLockedError` while the file of the notes cannot be read (a program has it open): what `list` gives
   * then is the empty document that stands for it, and "you have no notes" made from that is false. A request that
   * deletes or clears asks this first. A service that has no such file has no such call.
   */
  assertReadable?(): void;
  /** Removes the most recent note and returns it (null when there are none). */
  deleteLast(): NoteItem | null;
  clear(): number;
}

export interface TimerRecord {
  id: string;
  type: TimerCard['timerType'];
  label: string;
  durationMs: number;
  startedAt: number;
  endsAt: number;
  state: TimerCard['state'];
}

export interface TimersService {
  startTimer(options: { durationMs: number; label?: string }): TimerRecord;
  /** Reminder or alarm firing at the absolute time `at` (epoch ms). */
  schedule(options: { at: number; label: string; type: 'reminder' | 'alarm' }): TimerRecord;
  /** Running timers/reminders/alarms, soonest first. */
  list(): TimerRecord[];
  /**
   * Throws `StoreLockedError` while the file of the timers cannot be read (a program has it open): what `list` gives
   * then is the empty document that stands for it, and "you have no timers" made from that is false. A request that
   * cancels asks this first. A service that has no such file has no such call.
   */
  assertReadable?(): void;
  cancel(id: string): boolean;
  cancelAll(): number;
  /**
   * Subscribes to fire events (timer reached zero). `missed` is true when the record became due
   * while the app was not running and is delivered late after a restart/resume.
   * Returns an unsubscribe function.
   */
  onFire(listener: (record: TimerRecord, info: { missed: boolean }) => void): () => void;
}

export interface HistoryService {
  add(entry: Omit<HistoryEntry, 'id'>): HistoryEntry;
  /** Writes how the task that a request started went, or takes it away (`null`). Says whether it was written. */
  noteTask(id: string, task: HistoryTask | null): boolean;
  /** Newest first. */
  list(query?: string, limit?: number): HistoryEntry[];
  /**
   * Throws `StoreLockedError` while the file of the history cannot be read (a program has it open): what `list` gives then is the empty document that stands for it. A service that has no
   * such file has no such call.
   */
  assertReadable?(): void;
  clear(): number;
}

export interface ConfirmRequest {
  action: ConfirmCard['action'];
  title: string;
  detail?: string;
  confirmLabel: string;
  danger: boolean;
  /** When set the confirmed action runs after this many seconds unless cancelled. */
  countdownSeconds?: number;
  /** Executed once the user confirmed (and the countdown elapsed, if any). It is told to stop by the signal: Esc and the stop end it. */
  run: (signal: AbortSignal) => Promise<void>;
  /**
   * What the action says of itself once it has run (how many files were moved): the card takes the place of the confirm card in the bar, in place of "Done". Asked after `run`
   * returned and never when it threw; what it gives is shown as it is, so it carries the words of the action and nothing that a task or a page wrote.
   */
  outcome?: () => Card | undefined;
  /** Called when the request ends without running: the user cancelled it or it expired. */
  onCancel?: (reason: 'cancelled' | 'expired') => void;
}

export interface ConfirmationService {
  /** Registers a pending action and returns the card asking the user to confirm. */
  request(request: ConfirmRequest): ConfirmCard;
}

export interface UiBridge {
  openSettings(
    section?:
      | 'general'
      | 'voice'
      | 'hotkeys'
      | 'circle'
      | 'capture'
      | 'dictation'
      | 'ai'
      | 'privacy'
      | 'updates'
      | 'about',
  ): void;
  /** The dashboard: the settings window on its first page, in full screen (UX-10). */
  openDashboard(): void;
  /** Closes Beekeeper's settings window (the dashboard too). False when it is not open. */
  closeSettings(): boolean;
  openCircleToSearch(): void;
  /** Captures the display under the cursor and opens it in Capture Studio. */
  startCapture(source?: 'hotkey' | 'voice' | 'tray' | 'ui'): void;
  /** Opens Capture Studio for a screenshot that was already saved to disk, taken of `display`. */
  openCaptureStudio(shot: { path: string; width: number; height: number; display?: number }): void;
  /** Starts dictation anywhere (what the dictation hotkey does). */
  startDictation(): void;
  /** Stops TTS playback. */
  stopSpeaking(): void;
  /**
   * Cancels pending confirmations/countdowns and any streaming answer, and everything else that is under way. Returns what was cancelled. `dismissal`: the words were only to close the bar or to quiet it, so what
   * works in the background for the person's own purpose (focus mode keeping windows out of the way) goes on.
   */
  cancelPending(options?: { dismissal?: boolean }): { confirmations: number; streams: number };
  copyToClipboard(text: string): void;
  /** Plain text of the most recent answer card, or null. */
  getLastAnswerText(): string | null;
  /** Opens an http(s) URL in the default browser. Returns false if the URL was rejected. */
  openExternal(url: string): Promise<boolean>;
}

/**
 * What a command may know of the task that Beekeeper is carrying out for the user: where it stands, and nothing else. A
 * command that is asked about it says so in fixed words; it can neither change the task nor read what it is about.
 */
export interface TasksService {
  /**
   * The task that runs, waits for the user or is held; when none does, the one that ended last. Null when there is none,
   * and after the end of a task of a private session, which is not kept.
   */
  current(): TaskStatus | null;
}

export interface CommandServices {
  system: SystemApi;
  weather: WeatherService;
  dictionary: DictionaryService;
  notes: NotesService;
  timers: TimersService;
  history: HistoryService;
  confirm: ConfirmationService;
  ui: UiBridge;
  tasks: TasksService;
  /**
   * What a command may know of the memory: the browser of the user, as the memory says it, and nothing else (no text of it, no way to
   * write to it). Absent where there is no memory: a command then knows nothing of the browser of the user.
   */
  memory?: MemoryService;
  /**
   * The everyday tools of this PC (files, and the others that come): each has a switch in Settings > Tools and its service looks at it. Absent where
   * there are none: a command that needs one says that it is off.
   */
  tools?: ToolsServices;
  /**
   * The counters of how the user's apps and folders are used (ME-05): an app that was opened is counted, and the choices of a question are put in order by use for the user's own request. Absent where
   * there are none: nothing is counted, and every choice keeps its own order.
   */
  usage?: UsageService;
  /** Registered commands, used by the gallery ("what can you do"). */
  listCommands(): readonly AnyCommandModule[];
}

/** What a command may ask of the memory. A read: it writes nothing and counts no use, and what it answers is a name from a fixed list. */
export interface MemoryService {
  browser(): BrowserPreference;
}

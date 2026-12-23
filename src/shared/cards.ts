/**
 * Shared card model: everything the assistant bar can render.
 * Commands (main process) produce cards, the assistant renderer displays them.
 * Types only - no runtime code - so it is safe to import from any process.
 */
import type { TaskView } from './hive/task';

/** Private things that a task may read (a project folder) or hand on (what was copied, pasted into a window): once it has, what it does next is asked about (see `CommandResult.sensitive`). */
export type SensitiveSource = 'project-files' | 'clipboard';

export type CardTone = 'neutral' | 'success' | 'warning' | 'error';

export type CardIcon =
  | 'app'
  | 'web'
  | 'search'
  | 'youtube'
  | 'clock'
  | 'calendar'
  | 'weather'
  | 'battery'
  | 'cpu'
  | 'calculator'
  | 'convert'
  | 'book'
  | 'timer'
  | 'bell'
  | 'alarm'
  | 'note'
  | 'copy'
  | 'volume'
  | 'mute'
  | 'brightness'
  | 'screenshot'
  | 'lock'
  | 'settings'
  | 'trash'
  | 'power'
  | 'restart'
  | 'sleep'
  | 'moon'
  | 'circle'
  | 'sparkle'
  | 'help'
  | 'stop'
  | 'check'
  | 'warning'
  | 'error'
  | 'info'
  | 'mic'
  | 'wifi'
  | 'bluetooth'
  | 'display'
  | 'sound';

/** Buttons rendered at the bottom of a card. */
export type CardAction =
  /** Opens an http(s) URL in the default browser. */
  | { type: 'url'; label: string; url: string }
  /** Submits `text` to the assistant as if the user had typed it. */
  | { type: 'command'; label: string; text: string }
  /** Opens a file or reveals it in Explorer. Main only honours paths inside Beekeeper-owned folders. */
  | { type: 'path'; label: string; path: string; mode: 'open' | 'reveal' };

export interface CardBase {
  /** Unique per card instance. */
  id: string;
  /** Epoch milliseconds. */
  createdAt: number;
  /** Plain text used by the Copy button and by the "copy that" command. */
  copyText?: string;
  /** What the history list says of this card, in place of its own words: a card that says why it did what it did keeps the why out of what is kept. */
  summary?: string;
  /**
   * What a screen reader is told when this card appears, in place of the words of the card: a card that shows what the user copied is not read out the moment it is there (the bar may be on
   * a screen that others can hear or see). The words are still in the card, to be read when the user goes to it.
   */
  announce?: string;
  /**
   * The card shows what the user keeps private (what they copied): it is never the answer that "copy that" copies or "repeat that" says aloud, nor does the answer of a request that has one
   * have any text for them to take. What was the last answer is let go when such a request is answered.
   */
  sensitive?: boolean;
  /** http(s) URL used by the "Open in browser" button. */
  openUrl?: string;
  actions?: CardAction[];
}

export interface TextCard extends CardBase {
  kind: 'text';
  title?: string;
  /** Rendered as Markdown (no raw HTML). */
  markdown: string;
  /** Links are shown as words and cannot be opened: a model wrote the text from words of a file, which may have told it what to write. */
  inertLinks?: boolean;
  /** Small words under the text that Beekeeper wrote itself, never a model: who made it and what was left out. */
  footnote?: string;
  /** `markdown` is shown as it is written, line by line, and not read as Markdown: what is shown is what is copied. */
  plain?: boolean;
}

/** Streaming answer from a language model. `markdown` grows through assistant:stream events. */
export interface AnswerCard extends CardBase {
  kind: 'answer';
  markdown: string;
  streaming: boolean;
  model?: string;
  /** Why another model took over, when one did. */
  notice?: string;
  error?: string;
}

export interface StatusCard extends CardBase {
  kind: 'status';
  tone: CardTone;
  icon: CardIcon;
  title: string;
  detail?: string;
}

export interface TimeCard extends CardBase {
  kind: 'time';
  /** ISO-8601 timestamp the card was computed for. */
  iso: string;
  /** e.g. "3:42 PM" */
  timeText: string;
  /** e.g. "Tuesday, November 10, 2026" */
  dateText: string;
  /** e.g. "Tuesday" */
  weekday: string;
  /** IANA zone, e.g. "Asia/Kolkata" */
  zone: string;
  /** What the user asked for; the UI emphasises it. */
  focus: 'time' | 'date' | 'day';
}

export type WeatherCondition =
  'clear' | 'partly-cloudy' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'thunderstorm';

export interface WeatherDay {
  /** YYYY-MM-DD in the place's local time. */
  date: string;
  /** "Today", "Tomorrow" or a short weekday such as "Wed". */
  label: string;
  condition: WeatherCondition;
  /** Human text, e.g. "Light rain". */
  summary: string;
  tempMax: number;
  tempMin: number;
  /** 0-100 */
  precipChance: number;
}

export interface WeatherCard extends CardBase {
  kind: 'weather';
  /** e.g. "Paris, France" */
  place: string;
  units: 'metric' | 'imperial';
  current: {
    temp: number;
    feelsLike: number;
    condition: WeatherCondition;
    summary: string;
    isDay: boolean;
    humidity: number;
    windSpeed: number;
    windUnit: 'km/h' | 'mph';
  };
  /** Up to 7 days, index 0 is today. */
  days: WeatherDay[];
  /** Index into `days` of the day the user asked about (0 = today, 1 = tomorrow). */
  focusDay: number;
  /** One-line answer to a yes/no question such as "will it rain tomorrow". */
  verdict?: string;
}

export interface BatteryCard extends CardBase {
  kind: 'battery';
  hasBattery: boolean;
  /** 0-100, undefined when there is no battery. */
  percent?: number;
  charging: boolean;
  onAc: boolean;
  minutesRemaining?: number;
}

export interface SystemInfoCard extends CardBase {
  kind: 'sysinfo';
  os: string;
  cpu: { name: string; cores: number; usagePercent: number };
  memory: { totalBytes: number; usedBytes: number; usagePercent: number };
  disk: { drive: string; totalBytes: number; freeBytes: number; usagePercent: number };
  uptimeSeconds: number;
}

export interface CalculationCard extends CardBase {
  kind: 'calc';
  expression: string;
  resultText: string;
  value: number;
}

export interface ConversionCard extends CardBase {
  kind: 'conversion';
  category: 'length' | 'weight' | 'temperature' | 'data';
  fromText: string;
  toText: string;
}

export interface DefinitionCard extends CardBase {
  kind: 'definition';
  word: string;
  phonetic?: string;
  meanings: Array<{
    partOfSpeech: string;
    definitions: Array<{ definition: string; example?: string }>;
    synonyms?: string[];
  }>;
  sourceUrl?: string;
}

export interface TimerCard extends CardBase {
  kind: 'timer';
  timerId: string;
  /** timer = countdown, alarm = clock time, reminder = clock time with text */
  timerType: 'timer' | 'alarm' | 'reminder';
  label: string;
  durationMs: number;
  startedAt: number;
  endsAt: number;
  state: 'running' | 'done' | 'cancelled';
}

export interface NoteItem {
  id: string;
  text: string;
  createdAt: number;
}

export interface NotesCard extends CardBase {
  kind: 'notes';
  title: string;
  notes: NoteItem[];
  total: number;
  query?: string;
}

export interface GalleryCard extends CardBase {
  kind: 'gallery';
  groups: Array<{
    title: string;
    commands: Array<{ title: string; icon: CardIcon; examples: string[] }>;
  }>;
}

export type ConfirmAction =
  | 'shutdown'
  | 'restart'
  | 'sleep'
  | 'empty-recycle-bin'
  | 'force-close'
  /** Files of the user's folders are moved (sorted, or put back where they were); the card says how many. */
  | 'file-changes'
  /** Copies of files are moved to the Recycle Bin; the card says how many. */
  | 'remove-copies'
  /** The words of a document are given to a model in the cloud; the card says which model, which document and how much. */
  | 'send-to-cloud'
  /** What the clipboard history kept is forgotten (all of it, the files too); the card says how many items. */
  | 'clipboard-history'
  /** A workspace is started, or one that is kept is replaced by the windows that are open; the card says which, and what it opens or holds. */
  | 'workspace'
  /** A workspace that is kept is deleted: what Beekeeper kept of the user's own words is forgotten. */
  | 'workspace-delete'
  /** What was copied is pasted into an app that the user named; the card says which window and how much. */
  | 'content-transfer'
  /** A task about the user's own things is started: the card says that the words go to the model that plans tasks. */
  | 'start-task'
  /** The newest note is deleted, asked for aloud; the card says which note. */
  | 'note-delete'
  /** The timers, alarms or reminders that were running when it was asked for aloud are cancelled; the card says how many. */
  | 'timers-cancel'
  /** A step that an agent wants to take; Guardian asks before it runs. */
  | 'agent-action';

/** Asks the user to confirm a risky action. Power actions continue into a countdown card. */
export interface ConfirmCard extends CardBase {
  kind: 'confirm';
  confirmId: string;
  action: ConfirmAction;
  title: string;
  detail?: string;
  confirmLabel: string;
  danger: boolean;
  /** When set, confirming starts a cancellable countdown of this many seconds. */
  countdownSeconds?: number;
}

/** Replaces a ConfirmCard once the user confirmed a power action. */
export interface CountdownCard extends CardBase {
  kind: 'countdown';
  confirmId: string;
  action: ConfirmAction;
  title: string;
  detail?: string;
  startedAt: number;
  endsAt: number;
}

export interface SearchCard extends CardBase {
  kind: 'search';
  engine: 'google' | 'bing' | 'youtube' | 'web';
  query: string;
  url: string;
}

export interface ScreenshotCard extends CardBase {
  kind: 'screenshot';
  /** Absolute path of the saved PNG. */
  path: string;
  width: number;
  height: number;
}

/**
 * A task of the Queen: what she was asked, the steps taken so far and the answer. The main process sends the
 * whole view again at every change (`hive:task`), and the bar swaps it into this card.
 */
export interface TaskCard extends CardBase {
  kind: 'task';
  task: TaskView;
}

export type Card =
  | TextCard
  | AnswerCard
  | StatusCard
  | TimeCard
  | WeatherCard
  | BatteryCard
  | SystemInfoCard
  | CalculationCard
  | ConversionCard
  | DefinitionCard
  | TimerCard
  | NotesCard
  | GalleryCard
  | ConfirmCard
  | CountdownCard
  | SearchCard
  | ScreenshotCard
  | TaskCard;

export type CardKind = Card['kind'];

/** A picture for a language model to look at: a PNG as base64 text. */
export interface Picture {
  mimeType: 'image/png';
  data: string;
}

/** What a command returns to the assistant. */
export interface CommandResult {
  cards: Card[];
  /** Short text read aloud when TTS is enabled. Omit to stay silent. */
  speech?: string;
  /** Hide the bar after this many ms (e.g. after "open notepad"). Ignored when `pin` is true. */
  autoCloseMs?: number;
  /** Keep the bar open even when it loses focus (timers, confirmations, answers). */
  pin?: boolean;
  /** Close the bar immediately. */
  closeNow?: boolean;
  /** Free-form data remembered with this turn for follow-ups ("what about tomorrow?"). */
  context?: Record<string, unknown>;
  /** For a planner and nobody else: what a model should be shown, such as what is on the screen. */
  pictures?: Picture[];
  /**
   * The command could not do what it was asked: its cards say why. A task shows such a step as one that did not work,
   * and nothing else reads it: for what the user says or types themselves the card is all that there is.
   */
  failed?: boolean;
  /** For the timeline of a task: how a step that is done really ended, when "done" alone would mislead. */
  stepNote?: string;
  /**
   * For a planner and nobody else: the step did not end as done, but it may have changed what is on the screen all the same
   * (the engine did not say whether it did it, or what came of it could not be seen). The task is checked before it may end
   * well, as after a step that was done.
   */
  mayHaveActed?: boolean;
  /**
   * For a planner and nobody else: the pictures that come with this result were handed over without their words
   * having been read, so nothing in them was checked for instructions. The task is then treated as one that read an
   * injection: every change asks.
   */
  unscanned?: boolean;
  /**
   * For a planner and nobody else: words that were read from outside and are not shown to the model, only checked for an
   * instruction that was hidden in them (what was hidden in the name of a control, in characters that cannot be seen). They
   * are scanned like the rest of the result, and a finding taints the task.
   */
  scanText?: string;
  /**
   * For a planner and nobody else: what this step read is private (the files of a project folder), and what the task does from now on is asked about, as after text that looked like orders.
   * Which kind it was is one of a closed list: the card of the task and the audit log say it in words of Beekeeper's own.
   */
  sensitive?: SensitiveSource;
  /**
   * This result is kept when the request was stopped, though a stopped request says nothing: it tells of something that
   * the stop could not undo (a picture that is still on the disk), which the user must not be left without.
   */
  keepWhenStopped?: boolean;
}

/** One exchange kept in short-term memory (last 5) for follow-up questions. */
export interface ConversationTurn {
  id: string;
  at: number;
  text: string;
  /** Command id that handled the turn, or null for the AI/web fallback. */
  commandId: string | null;
  /** Slots extracted by the parser. */
  slots?: unknown;
  /** Context returned by the command (see CommandResult.context). */
  context?: Record<string, unknown>;
  /** The row of the history that was made for the request, when one was: deleting the row takes the turn out of the context (ME-03). */
  historyId?: string;
  /** Saved to the history while "Keep the last conversation" was on: it is kept for after a restart (LV-14). */
  keep?: boolean;
  /** Brought back from before a restart: used for 30 minutes after its request, and no longer. */
  restored?: boolean;
}

/** How the task that a saved request started went: a closed word and a number, and no word of the task itself (UX-15). */
export interface HistoryTask {
  state: 'running' | 'done' | 'failed' | 'stopped';
  /** How many steps it took. */
  steps: number;
}

/** Persisted history row (last 200 interactions). */
export interface HistoryEntry {
  id: string;
  at: number;
  text: string;
  source: 'text' | 'voice' | 'circle';
  commandId: string | null;
  /** Short one-line summary of the answer for the history list. */
  summary: string;
  /** Set for a request that started a task. */
  task?: HistoryTask;
}

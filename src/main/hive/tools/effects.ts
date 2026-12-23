/**
 * What a command does to the PC, as the kind of step Guardian would be asked about: the one classification that
 * the Queen's tools and the commands the user says or types both answer to. Read-only mode (GU-10) uses it to let
 * through a command that only looks, and to refuse one that changes something, whoever asks for it.
 */
import type { ActionKind } from '@shared/guardian/actions';

/** `none`: not a step on the PC at all (the emergency stop, the help, reading the last answer again). */
export type CommandKind = ActionKind | 'none';

type Slots = Record<string, unknown>;

function asSlots(slots: unknown): Slots {
  return typeof slots === 'object' && slots !== null ? (slots as Slots) : {};
}

const fixed = (kind: CommandKind) => (): CommandKind => kind;

/** A timer, an alarm or a reminder: listing them reads, setting or cancelling changes. */
const scheduled = (slots: Slots): CommandKind =>
  slots['action'] === 'list' ? 'info.query' : 'timer.set';

const level =
  (changes: ActionKind) =>
  (slots: Slots): CommandKind =>
    slots['action'] === 'get' ? 'system.info' : changes;

const NOTE_KINDS: Readonly<Record<string, ActionKind>> = {
  add: 'note.write',
  list: 'info.query',
  'delete-last': 'note.delete',
  clear: 'note.clear',
};

const POWER_KINDS: Readonly<Record<string, ActionKind>> = {
  sleep: 'power.sleep',
  restart: 'power.restart',
  shutdown: 'power.shutdown',
};

/**
 * The history of the clipboard: looking at it reads; putting an item back on the clipboard and pinning one change what is on the clipboard or what is kept. Deleting what Beekeeper kept is no step on the
 * PC (the Forget buttons of the memory work in every mode as well), so what the user asked to be forgotten can always be.
 */
const CLIPBOARD_HISTORY_KINDS: Readonly<Record<string, CommandKind>> = {
  list: 'clipboard.read',
  recopy: 'clipboard.write',
  pin: 'clipboard.write',
  unpin: 'clipboard.write',
  delete: 'none',
  clear: 'none',
};

/**
 * The workspaces: starting one opens programs, files and pages (as "open" does), and making one of the windows on the screen writes the list; looking at the list and deleting a workspace change nothing on the PC
 * (deleting is the Forget button of the list, and works in every mode), so what the user asked to be forgotten can always be.
 */
const WORKSPACE_KINDS: Readonly<Record<string, CommandKind>> = {
  list: 'none',
  show: 'none',
  delete: 'none',
  start: 'app.open',
  capture: 'note.write',
};

/**
 * Focus mode: starting it and extending it keep windows out of the way, so read-only mode refuses them before they begin; ending it and asking how long is left change nothing on the PC, and the way out
 * is open in every mode (the user is never kept from it).
 */
const FOCUS_KINDS: Readonly<Record<string, CommandKind>> = {
  start: 'window.arrange',
  extend: 'window.arrange',
  end: 'none',
  status: 'none',
};

/**
 * Meetings and the routine of a day (TO-17): noting writes a note, a meeting with a length sets a timer and the button of its summary a reminder; looking changes nothing, and ending a meeting is
 * the way out, open in every mode.
 */
const ROUTINE_KINDS: Readonly<Record<string, CommandKind>> = {
  note: 'note.write',
  action: 'note.write',
  show: 'info.query',
  wrap: 'info.query',
  remind: 'timer.set',
  end: 'none',
};

/** One entry for every command there is; a test fails for a command that has none. */
const KINDS: Readonly<Record<string, (slots: Slots) => CommandKind>> = {
  'open-app': fixed('app.open'),
  'close-app': fixed('app.close'),
  'open-website': fixed('app.open'),
  'web-search': fixed('app.open'),
  youtube: fixed('app.open'),
  'settings-pages': fixed('app.open'),

  weather: (slots) =>
    typeof slots['place'] === 'string' && slots['place'].trim() !== ''
      ? 'info.lookup'
      : 'info.query',
  define: fixed('info.lookup'),
  calculate: fixed('info.query'),
  convert: fixed('info.query'),
  datetime: fixed('info.query'),
  briefing: fixed('info.query'),
  battery: fixed('system.info'),
  'system-info': fixed('system.info'),

  timer: scheduled,
  alarm: scheduled,
  reminder: scheduled,
  // A note that is not one of the four known ways is treated as the worst of them.
  notes: (slots) => NOTE_KINDS[String(slots['action'])] ?? 'note.clear',

  volume: level('system.volume'),
  brightness: level('system.brightness'),
  'dark-mode': fixed('system.theme'),
  lock: fixed('power.lock'),
  power: (slots) => POWER_KINDS[String(slots['action'])] ?? 'power.shutdown',
  'recycle-bin': fixed('trash.empty'),
  // It saves a PNG into Pictures and opens Capture Studio: a change of the disk, so read-only mode refuses it.
  screenshot: fixed('file.write'),

  // It reads the names of the files and folders of the user and writes nothing. What it shows is opened, or shown in File Explorer, only by the next words.
  'search-files': fixed('file.list'),
  'found-file': fixed('app.open'),

  // They move the files of the user (into folders of the same folder, give them other names, and back), after a preview and a click: a change of the disk, so read-only mode refuses them before they show anything.
  'organize-files': fixed('file.move'),
  'rename-files': fixed('file.move'),
  'undo-file-changes': fixed('file.move'),
  // It looks at a folder and suggests how to sort it: it moves nothing.
  'suggest-organization': fixed('file.list'),
  // It looks for copies and shows them; they go to the Recycle Bin only after a click, which read-only mode holds back.
  'find-duplicates': fixed('file.list'),
  // It reads one document that the user names. A model in the cloud gets it only after a click, which read-only mode holds back.
  'summarize-document': fixed('file.read'),
  // It reads what was copied, when asked. A model in the cloud gets it only after a click, which read-only mode holds back.
  'clipboard-writing': fixed('clipboard.read'),
  // It pastes what was copied into another app, after a question: a change of that app, so read-only mode refuses it before it asks.
  'paste-into': fixed('clipboard.paste'),
  // It looks in the places that the user chose and changes nothing; what its buttons ask for is asked again by their commands.
  'search-everything': fixed('file.list'),

  'copy-that': fixed('clipboard.write'),
  // Moving, sizing and minimizing windows, and putting them back: every one changes what is on the screen, so read-only mode refuses them before they begin.
  'arrange-windows': fixed('window.arrange'),
  // Asks the window in front to close, or brings another one to the front.
  'window-control': (slots) => (slots['action'] === 'switch' ? 'app.focus' : 'app.close'),
  // The keys of a keyboard that play, pause and skip.
  media: fixed('input.key'),
  // An action that is not one of the known ways is treated as the worst of them.
  workspace: (slots) => WORKSPACE_KINDS[String(slots['action'])] ?? 'app.open',
  // An action that is not one of the known ways is treated as the worst of them. "Do not disturb" begins nothing (it only tells what focus mode is), so read-only mode lets it be answered.
  focus: (slots) =>
    slots['action'] === 'start' && slots['doNotDisturb'] === true
      ? 'none'
      : (FOCUS_KINDS[String(slots['action'])] ?? 'window.arrange'),
  // An action that is not one of the known ways is treated as the worst of them.
  'clipboard-history': (slots) =>
    CLIPBOARD_HISTORY_KINDS[String(slots['action'])] ?? 'clipboard.write',
  // An action that is not one of the known ways is treated as the worst of them.
  routines: (slots) =>
    slots['action'] === 'start'
      ? typeof slots['durationMs'] === 'number'
        ? 'timer.set'
        : 'none'
      : (ROUTINE_KINDS[String(slots['action'])] ?? 'note.write'),
  dictate: fixed('input.type'),
  'circle-to-search': fixed('screen.capture'),
  // The user must always be able to stop everything, ask for help and turn the switch off again.
  stop: fixed('none'),
  'settings-and-help': fixed('none'),
  repeat: fixed('none'),
  // It only says where a task stands, and the user can ask it while a task runs, in any mode.
  'task-status': fixed('none'),
};

/** The commands this knows. */
export const CLASSIFIED_COMMANDS: readonly string[] = Object.keys(KINDS);

/**
 * The kind of step a command, with the slots it was given, comes to. Null for a command that is not known: the
 * caller must take that as a change.
 */
export function kindOfCommand(commandId: string, slots: unknown): CommandKind | null {
  const kind = Object.hasOwn(KINDS, commandId) ? KINDS[commandId] : undefined;
  return kind === undefined ? null : kind(asSlots(slots));
}

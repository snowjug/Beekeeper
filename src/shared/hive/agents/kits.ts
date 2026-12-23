/**
 * The tools of the Hive, in kits. A role (see `roles.ts`) is given the kits that its job needs and nothing else: a tool that is in no kit is in no role's toolbox (deny by
 * default, and a test fails for a tool that nobody classed), and what a kit may ask of Guardian is a closed list of kinds of step, so that a tool that is later added to a kit
 * cannot ask for more than the kit was given. The Queen is not a role: she keeps every tool that she has, and the kits only say what a bee that she hands a step to may use.
 *
 * The kits are cut by what a tool touches, and not by how it is named: a bee that looks things up on the internet (`web-lookup`) is never given what reads the user's own
 * notes, files or timers (`local-info`), so that what it learns from outside and what it knows of the user are never in the same place. And they are cut by risk, so that a
 * role whose ceiling is lower than what a kit may ask is not shown a tool that Guardian would always refuse.
 *
 * (A "family" is something else: a bundle of tools that another part of the app puts together and hands to the Queen, see `src/main/hive/tools/family.ts`.)
 */
import type { ActionKind } from '../../guardian/actions';

export const TOOL_KITS = [
  'calc',
  'web-lookup',
  'local-info',
  'launch',
  'close',
  'timers',
  'notes',
  'erase',
  'settings',
  'power',
  'mail',
  'screen',
  'look',
  'window',
  'web',
  'memory',
  'doctor',
  'developer',
] as const;
export type ToolKit = (typeof TOOL_KITS)[number];

export interface KitSpec {
  /** The names of the tools, as a model calls them. */
  readonly tools: readonly string[];
  /** Every kind of step that a tool of the kit may ask Guardian for (what a command asks in the course of the step included). */
  readonly kinds: readonly ActionKind[];
  /** What it is, for a person: shown where a role is described. */
  readonly words: string;
}

export const KITS: Readonly<Record<ToolKit, KitSpec>> = {
  calc: {
    tools: ['calculate', 'convert_units', 'get_time'],
    kinds: ['info.query'],
    words: 'sums, units and the time',
  },
  'web-lookup': {
    tools: ['get_weather', 'define_word'],
    kinds: ['info.query', 'info.lookup'],
    words:
      'the weather and the dictionary, which send a place or a word to a service on the internet',
  },
  'local-info': {
    tools: [
      'get_battery',
      'get_system_info',
      'daily_briefing',
      'list_timers',
      'list_notes',
      'find_files',
      'search_files',
    ],
    kinds: ['system.info', 'info.query', 'file.list'],
    words: 'what this PC, the notes, the timers and the folders of documents hold',
  },
  launch: {
    tools: [
      'open_app',
      'open_website',
      'search_web',
      'play_youtube',
      'open_windows_settings',
      'open_file',
    ],
    kinds: ['app.open'],
    words: 'opening apps, sites, settings and files',
  },
  close: {
    tools: ['close_app'],
    kinds: ['app.close', 'app.forceClose'],
    words: 'closing apps',
  },
  timers: {
    tools: ['start_timer', 'set_alarm', 'set_reminder', 'cancel_timers'],
    kinds: ['timer.set'],
    words: 'timers, alarms and reminders',
  },
  notes: {
    tools: ['add_note', 'delete_last_note'],
    kinds: ['note.write', 'note.delete'],
    words: 'writing a note and deleting the latest one',
  },
  erase: {
    tools: ['clear_notes'],
    kinds: ['note.clear'],
    words: 'deleting all the notes',
  },
  settings: {
    tools: ['set_volume', 'set_brightness', 'set_dark_mode'],
    kinds: ['system.info', 'system.volume', 'system.brightness', 'system.theme'],
    words: 'the volume, the brightness and dark mode',
  },
  power: {
    tools: ['lock_pc', 'power', 'empty_recycle_bin'],
    kinds: ['power.lock', 'power.sleep', 'power.restart', 'power.shutdown', 'trash.empty'],
    words: 'locking, sleeping, restarting, shutting down and emptying the Recycle Bin',
  },
  mail: {
    tools: ['compose_email'],
    kinds: ['message.compose'],
    words: 'writing e-mail drafts',
  },
  screen: {
    tools: [
      'click',
      'move_pointer',
      'scroll',
      'drag',
      'type_text',
      'press_keys',
      'wait',
      'point_at',
    ],
    kinds: [
      'task.screen',
      'screen.capture',
      'screen.read',
      'window.list',
      'screen.annotate',
      'task.wait',
      'input.click',
      'input.move',
      'input.scroll',
      'input.drag',
      'input.type',
      'input.key',
      'input.delete',
      'clipboard.paste',
      'message.send',
      'app.close',
    ],
    words: 'looking at the screen and working it',
  },
  look: {
    tools: ['use_screen', 'look_at_screen'],
    kinds: ['task.screen', 'screen.capture', 'screen.read', 'window.list'],
    words: 'looking at the screen',
  },
  window: {
    tools: ['read_window', 'highlight_control', 'wait_for_change'],
    kinds: ['screen.read', 'screen.annotate', 'task.wait', 'window.list'],
    words: 'reading a window and pointing at its controls',
  },
  web: {
    tools: ['fetch_page'],
    kinds: ['net.fetch'],
    words: 'reading the words of a web page at an address that the user is shown whole',
  },
  memory: { tools: [], kinds: [], words: 'what Beekeeper remembers' },
  doctor: {
    tools: ['check_pc'],
    kinds: ['system.inspect'],
    words: 'looking at what runs on the PC and what is wrong with it (the fixes are the Queen’s)',
  },
  developer: {
    tools: ['project_list', 'project_read', 'project_search'],
    kinds: ['file.list', 'file.read'],
    words: 'reading the files of the one project folder that the user chose',
  },
};

/** The tools that the planner answers itself, and that no bee is ever given: it asks the user, and it hands steps to the bees. */
export const PLANNER_TOOLS: readonly string[] = ['ask_user', 'delegate', 'delegate_many'];

/**
 * The tools that the Queen uses and no bee does, because what they change is above what a bee is trusted with: the fix of the PC doctor closes programs (which Guardian rates high),
 * so the bee that found it only says so, and the Queen puts the fix to the user. A tool is in a kit, in this list or in the planner's own: a test fails for one that is in none.
 * The check of the network of the PC doctor changes nothing, but it is the Queen's for now, and so is the test of the internet: that one asks the router to answer and fetches a small
 * page from a Microsoft address (only when the user has the internet checks on), a look on the internet, and a bee that may not use the internet is not given it (the Doctor Bee looks
 * at the PC, and the Queen at the network). The check of the System log (DO-05) is the Queen's too, for now: it reads what the PC recorded of itself, which is more of the PC than the Doctor
 * Bee was given a look at. So is the check of what starts with Windows (DO-08): it reads the startup lists of the registry and the Startup folders, and the fix that goes with it (a later
 * slice) changes a setting that Guardian rates high. And so is the explanation of an error code (DO-10): it reads nothing and changes nothing, a look-up in a table of the program, but the
 * Doctor Bee keeps to the one look at the PC that it was given. The check of the services of Windows (DO-09) is the Queen's as well: it reads the state of a closed table of services and what
 * the Service Control Manager wrote of them in the System log, which is more of the PC than the Doctor Bee was given a look at. And so is the check of what runs in the background (DO-07),
 * which also looks where the files of programs without a window are, in two folders.
 */
export const QUEEN_ONLY_TOOLS: readonly string[] = [
  'apply_fix',
  'check_network',
  'test_internet',
  'check_events',
  'check_startup',
  'check_services',
  'check_crashes',
  'check_background',
  'save_report',
  'explain_error',
  // The tools that change the files of the user (sorting a folder, giving many files other names): a plan, and the doing of it after the user was asked.
  'plan_organize_files',
  'plan_rename_files',
  'apply_file_plan',
  // The tools for focus mode, the workspaces and the windows (TO-10, TO-11, TO-16): what is on the screen and what the user keeps is looked at and changed by the Queen, who puts each change to the user.
  'focus_status',
  'focus_start',
  'list_workspaces',
  'arrange_windows',
  // The tools for what was copied (TO-04, TO-05, TO-18): what the user keeps on the clipboard is private, and putting it anywhere is the Queen's to ask for.
  'list_clipboard_history',
  'copy_clipboard_item',
  'paste_clipboard',
  'rewrite_clipboard',
  // The plug-ins that the user approved (AG-17) ask sites for answers: no bee has them.
  'use_plugin',
  // Changing a file of the project folder (AG-07b) is the Queen's: the Developer Bee reads it and says what to change.
  'project_edit',
  'project_create',
  // And so is running its test command (AG-07c).
  'project_test',
];

/**
 * The tools that the Queen has only while no bee is asked for that has them: what is read from the internet (a page of the web) is read by the bee for it, which knows nothing of the
 * user, and not by the planner, which has the user's request, the notes and the memories. The files of the project folder are read by their bee too: what a cloned repository says is kept in the
 * bee's conversation, and the Queen is given what the bee found, as data. With the bees off the planner has them, as she has every other tool.
 */
export const BEE_FIRST_TOOLS: readonly string[] = [
  'fetch_page',
  'project_list',
  'project_read',
  'project_search',
];

const KIT_OF_TOOL: ReadonlyMap<string, ToolKit> = new Map(
  TOOL_KITS.flatMap((kit) => KITS[kit].tools.map((tool): [string, ToolKit] => [tool, kit])),
);

/** The kit that a tool is in, or null for a tool that is in none (a planner's own tool, or one that nobody classed): such a tool is in no role's toolbox. */
export function kitOfTool(tool: string): ToolKit | null {
  return KIT_OF_TOOL.get(tool) ?? null;
}

/** Every kind of step that the tools of these kits may ask for, each once, in the order of the kits. */
export function kindsOfKits(kits: readonly ToolKit[]): ActionKind[] {
  return [...new Set(kits.flatMap((kit) => KITS[kit].kinds))];
}

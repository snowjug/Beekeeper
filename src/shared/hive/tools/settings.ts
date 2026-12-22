/**
 * The settings of the everyday tools (HiveTools): what the tools of this PC may do for the user. Every switch is off until the user turns it on
 * (Settings > Tools), and each has a default, so that a settings file from before they existed still loads.
 */
import { z } from 'zod';
import { DownloadRuleSchema, MAX_DOWNLOAD_RULES } from './downloadRules';
import { FocusAppsSchema } from './focus/model';

export const ToolsSchema = z.object({
  /** Look for files and folders, and show or open what was found: what reads the names of the files of the user. */
  files: z.boolean().default(false),
  /** Sort, rename and clear up the files of the user's folders, always after a preview and a yes, with the last change that can be put back: what changes the files of the user. */
  fileChanges: z.boolean().default(false),
  /**
   * Find files that hold the same bytes in one of the user's folders and move the copies that the user agrees to into the Recycle Bin. Its own switch, and not the one of sorting: it takes
   * files away.
   */
  duplicates: z.boolean().default(false),
  /**
   * Summarize a document that the user names: its words go to a model on this PC, and to one in the cloud only while `cloudText` is on as well, after a question for each document.
   * Reading what a file says is its own switch, apart from looking at names.
   */
  summaries: z.boolean().default(false),
  /** The places that "search everything" looks in, each switched on by itself: the names of files (with `files`), notes, reminders and timers, past requests, apps, workspaces (with `workspaces`) and, offered by a button, the clipboard history (with `clipboardHistory`). */
  searchFiles: z.boolean().default(false),
  searchNotes: z.boolean().default(false),
  searchReminders: z.boolean().default(false),
  searchHistory: z.boolean().default(false),
  searchApps: z.boolean().default(false),
  searchWorkspaces: z.boolean().default(false),
  searchClipboard: z.boolean().default(false),
  /** List matches under the field of the bar as the person types: commands, pages of Settings, workspaces and apps of this PC (TO-01). */
  palette: z.boolean().default(false),
  /** Also list the names of files there (with `files`): they appear while the person types something else, so they have their own switch. */
  paletteFiles: z.boolean().default(false),
  /** Keep a history of what was copied (never what looks like a secret, and never from a password manager). In memory only, unless `clipboardKeepOnDisk`. */
  clipboardHistory: z.boolean().default(false),
  /** The history of the clipboard is kept over a restart, sealed so that only this user of Windows on this PC can read it. */
  clipboardKeepOnDisk: z.boolean().default(false),
  /** Rewrite, summarize and translate what is on the clipboard. */
  clipboardAi: z.boolean().default(false),
  /** Paste what was copied into an app that the user names (TO-18), after a question each time. */
  transfer: z.boolean().default(false),
  /** Arrange the windows on the screen. */
  windows: z.boolean().default(false),
  /**
   * Workspaces: a name for a few apps, files and web pages that are opened together, each app with the place of the screen that its window goes to. Its own switch, and not the one of
   * `windows`: turning on the arranging of windows is no leave to open programs, files and pages. A workspace puts windows in their places only while `windows` is on as well.
   */
  workspaces: z.boolean().default(false),
  /** Focus mode: a timer, quiet notifications and the windows of the apps that were named kept out of the way. */
  focus: z.boolean().default(false),
  /**
   * The programs whose windows focus mode keeps minimized while it is on (at most ten, by the name of the program as a workspace names one, none twice). Not a switch: they are used only when
   * "Focus mode" is on and the person asks for focus, and only when arranging windows is on as well.
   */
  focusApps: FocusAppsSchema.default([]),
  /** Meetings and the routines of a day, made of what Beekeeper already does. */
  routines: z.boolean().default(false),
  /**
   * The text of a document or of the clipboard may be shown to a model in the cloud, for what the user asked. Off: it is shown only to a model on this PC,
   * and a task that has read such text goes on only with a model on this PC.
   */
  cloudText: z.boolean().default(false),
  /**
   * The user's rules for sorting the Downloads folder, in the order in which they are tried: the first that a file fits sends it to its folder, and a file that fits none is sorted by its
   * kind. Not a switch: they are used only when "Organize files and folders" is on, and only by what the user asks for.
   */
  downloadRules: z.array(DownloadRuleSchema).max(MAX_DOWNLOAD_RULES).default([]),
});

export type ToolsSettings = z.infer<typeof ToolsSchema>;

/** The settings of the tools that are a switch. */
export type ToolsSwitch = {
  [Name in keyof ToolsSettings]: ToolsSettings[Name] extends boolean ? Name : never;
}[keyof ToolsSettings];

/** The names of the switches, for the page of the settings and for the tests: the settings that are on or off, and no other. */
export const TOOLS_SWITCHES: readonly ToolsSwitch[] = Object.entries(ToolsSchema.shape)
  .filter(([, field]) => field instanceof z.ZodDefault && field.unwrap() instanceof z.ZodBoolean)
  .map(([name]) => name as ToolsSwitch);

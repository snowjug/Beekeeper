/**
 * The commands Beekeeper already has, as tools a model may call: each with the arguments it must send, the step
 * Guardian is asked about and the slots its command module expects. This file is the classification of the
 * commands: a command that is not here as a tool is listed in `EXCLUDED_COMMANDS` with the reason, and a test
 * fails for a command that is in neither.
 */
import { z } from 'zod';
import type { ActionKind } from '@shared/guardian/actions';
import type { ActionTarget } from '@shared/guardian/policy';
import type { GateRequest } from '../../guardian/gate';
import { parseWebsite } from '../../commands/apps-web/domain';
import { findKnownSite } from '../../commands/apps-web/sites';
import { UNITS } from '../../commands/lib/units';
import type { HandedOver } from './ports';
import { defineTool, type HiveTool, type ToolPlan, type ToolUndo } from './types';
import { line, paragraph, plainLine } from './text';
import { brightnessUndo, noteAddedUndo, noteRemovedUndo, timerUndo, volumeUndo } from './undoPlans';

const MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;
const MIN_AHEAD_MS = 5_000;

function request(
  kind: ActionKind,
  summary: string,
  extra: { detail?: string; detailIsWhole?: true; audit?: string; target?: ActionTarget } = {},
): GateRequest {
  return {
    kind,
    summary,
    ...(extra.detail === undefined ? {} : { detail: extra.detail }),
    ...(extra.detailIsWhole === undefined ? {} : { detailIsWhole: extra.detailIsWhole }),
    ...(extra.audit === undefined ? {} : { audit: extra.audit }),
    ...(extra.target === undefined ? {} : { target: extra.target }),
  };
}

function plan(
  command: string,
  slots: unknown,
  gate: GateRequest | null,
  confirmations?: Extract<ToolPlan, { ok: true }>['confirmations'],
  opens?: HandedOver,
  launches?: string,
  closes?: string,
): ToolPlan {
  return {
    ok: true,
    command,
    slots,
    gate,
    ...(confirmations === undefined ? {} : { confirmations }),
    ...(opens === undefined ? {} : { opens }),
    ...(launches === undefined ? {} : { launches }),
    ...(closes === undefined ? {} : { closes }),
  };
}

/** A web address that Windows hands to the browser the user chose for its scheme. */
const inTheBrowser = (scheme: 'http' | 'https'): HandedOver => ({ kind: 'address', scheme });

function refuse(message: string): ToolPlan {
  return { ok: false, message };
}

/** The same step, with how it is put back (see `ToolUndo`): only for a step that changes something that Beekeeper can undo. */
function withUndo(planned: ToolPlan, undo: ToolUndo): ToolPlan {
  return planned.ok ? { ...planned, undo } : planned;
}

/** A moment from the model, as an epoch time, when it is a sensible time ahead of `now`. */
function momentAhead(iso: string, now: Date): number | string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return 'That is not a date and time.';
  if (at < now.getTime() + MIN_AHEAD_MS)
    return 'That time has already passed. Pick a time in the future.';
  if (at > now.getTime() + MAX_AHEAD_MS)
    return 'That is more than a year away. Pick an earlier time.';
  return at;
}

/**
 * A moment as a person reads it on the clock of this PC: the day and the time, with the seconds and the parts of a second when there are some, and the offset from UTC that the clock has at that
 * moment (the two passes of an hour that the clocks repeat differ in it). `exactMoment` says all of the moment, the year too.
 */
function describeWhen(at: number): string {
  const moment = new Date(at);
  const parts = moment.getMilliseconds() !== 0;
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(parts ? { second: '2-digit', fractionalSecondDigits: 3 } : {}),
    ...(!parts && moment.getSeconds() !== 0 ? { second: '2-digit' } : {}),
    timeZoneName: 'longOffset',
  };
  // The spaces of the clock of the locale are all the same space, whatever version of the locale data writes them.
  return moment.toLocaleString('en-US', options).replace(/[\u00a0\u202f]/g, ' ');
}

/** What a request for an alarm or a reminder says of its moment besides the clock: the instant as the tool keeps it, in UTC, to the second (and to the millisecond when it is not a whole second). */
function exactMoment(at: number): string {
  return `Exact time: ${new Date(at).toISOString().replace('.000Z', 'Z')} (UTC)`;
}

function describeSeconds(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} hour${seconds === 3600 ? '' : 's'}`;
  if (seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? '' : 's'}`;
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}

/** What the apps are called to Guardian: the way the user said it, lower case, in one line. */
const appName = line(80);
const when = z.iso.datetime({ offset: true, local: true });

// ---------------------------------------------------------------------------------------------------------------------
// Apps and the web
// ---------------------------------------------------------------------------------------------------------------------

const openApp = defineTool({
  name: 'open_app',
  description:
    'Open an app installed on this PC by its name, for example "notepad", "chrome" or "vs code". Does not open files or web addresses.',
  args: z.object({ name: appName }).strict(),
  plan: ({ name }) => {
    const query = name.toLowerCase().replace(/\s+/g, ' ');
    return plan(
      'open-app',
      { query },
      request('app.open', `Open ${name}`, { target: { app: name } }),
      undefined,
      // With no installed app of that name the command opens the site of that name, which Windows hands to the browser.
      findKnownSite(query) === null ? undefined : inTheBrowser('https'),
      query,
    );
  },
});

const closeApp = defineTool({
  name: 'close_app',
  description:
    'Close an app by its name. It asks the app to close; if the app does not close (it may be asking to save work) Beekeeper asks the user whether to force it.',
  args: z.object({ name: appName }).strict(),
  plan: ({ name }) => {
    const query = name.toLowerCase().replace(/\s+/g, ' ');
    return plan(
      'close-app',
      { query },
      request('app.close', `Close ${name}`, { target: { app: name } }),
      { 'force-close': 'app.forceClose' },
      undefined,
      undefined,
      // What is closed is the processes that the name comes to, and it is those that Guardian is asked about.
      query,
    );
  },
});

const openWebsite = defineTool({
  name: 'open_website',
  description:
    'Open a web address (a site such as "github.com" or a full https address) in the default browser. Only http and https addresses work.',
  args: z
    .object({
      address: line(300).refine(
        (value) => parseWebsite(value) !== null,
        'That is not a web address.',
      ),
    })
    .strict(),
  plan: ({ address }) => {
    const site = parseWebsite(address);
    if (site === null) return refuse('That is not a web address.');
    return plan(
      'open-website',
      { url: site.url, host: site.host },
      request('app.open', `Open ${site.host} in the browser`, { detail: site.url }),
      undefined,
      inTheBrowser(site.url.startsWith('http:') ? 'http' : 'https'),
    );
  },
});

const searchWeb = defineTool({
  name: 'search_web',
  description:
    'Search the web: opens the search results in the default browser. The words searched for are sent to the search engine.',
  args: z.object({ query: plainLine(200), engine: z.enum(['google', 'bing']).optional() }).strict(),
  plan: ({ query, engine }) =>
    plan(
      'web-search',
      { engine: engine ?? 'bing', query },
      request('app.open', `Search the web for "${query}"`),
      undefined,
      inTheBrowser('https'),
    ),
});

const playYoutube = defineTool({
  name: 'play_youtube',
  description: 'Search YouTube for something: opens the results in the default browser.',
  args: z.object({ query: plainLine(200) }).strict(),
  plan: ({ query }) =>
    plan(
      'youtube',
      { query },
      request('app.open', `Search YouTube for "${query}"`),
      undefined,
      inTheBrowser('https'),
    ),
});

const openWindowsSettings = defineTool({
  name: 'open_windows_settings',
  description: 'Open a page of the Windows Settings app: wifi, bluetooth, display or sound.',
  args: z.object({ page: z.enum(['wifi', 'bluetooth', 'display', 'sound']) }).strict(),
  // The pages are those of the Settings app, whatever program hands the address to it: the rules for apps are held to
  // it by its name, which Guardian knows to be the program SystemSettings.
  plan: ({ page }) =>
    plan(
      'settings-pages',
      { page },
      request('app.open', `Open the ${page} settings of Windows`, { target: { app: 'Settings' } }),
    ),
});

// ---------------------------------------------------------------------------------------------------------------------
// Looking things up
// ---------------------------------------------------------------------------------------------------------------------

/** Where the place of a forecast, and the word of a definition, are sent (`services/weather.ts`, `services/dictionary.ts`). */
const WEATHER_HOST = 'open-meteo.com';
const DICTIONARY_HOST = 'dictionaryapi.dev';

const getWeather = defineTool({
  name: 'get_weather',
  description:
    'The weather forecast for a place (the usual place when none is given), for today or one of the next six days.',
  args: z
    .object({
      place: plainLine(80).optional(),
      day: z.number().int().min(0).max(6).optional(),
      question: z.enum(['general', 'rain', 'temperature']).optional(),
    })
    .strict(),
  plan: ({ place, day, question }) =>
    plan(
      'weather',
      {
        ...(place === undefined ? {} : { place: place.toLowerCase() }),
        day: day ?? 0,
        question: question ?? 'general',
      },
      // The place that a model named goes to a service on the internet: a task that was given the memories is asked about it, with the place and
      // where it goes, and the audit log, which is a file on the disk, only says what kind of step it was. The forecast of the usual place sends no
      // word that a model wrote.
      place === undefined
        ? request('info.query', 'Look up the weather')
        : request('info.lookup', `Look up the weather in ${place}`, {
            detail: `The place "${place}" is sent to ${WEATHER_HOST}.`,
            audit: 'Look up the weather on the internet',
          }),
    ),
});

const defineWord = defineTool({
  name: 'define_word',
  description: 'The dictionary definition of an English word.',
  args: z.object({ word: plainLine(60) }).strict(),
  plan: ({ word }) =>
    plan(
      'define',
      { word: word.toLowerCase() },
      request('info.lookup', `Look up "${word}" in the dictionary`, {
        detail: `The word "${word}" is sent to ${DICTIONARY_HOST}.`,
        audit: 'Look up a word in the dictionary on the internet',
      }),
    ),
});

const calculate = defineTool({
  name: 'calculate',
  description:
    'Work out a sum, a percentage or a formula, for example "15% of 2400" or "sqrt(144) + 2^3". Always use this for arithmetic instead of working it out yourself.',
  args: z.object({ expression: line(200) }).strict(),
  plan: ({ expression }) =>
    plan('calculate', { source: expression }, request('info.query', `Calculate ${expression}`)),
});

const UNIT_IDS = UNITS.map((unit) => unit.id) as [string, ...string[]];

const convertUnits = defineTool({
  name: 'convert_units',
  description:
    'Convert a number between units of length, weight, temperature or data size. The units are named by their short id.',
  args: z
    .object({
      value: z.number().finite().min(-1e15).max(1e15),
      from: z.enum(UNIT_IDS),
      to: z.enum(UNIT_IDS),
    })
    .strict(),
  plan: ({ value, from, to }) =>
    plan(
      'convert',
      { value, from, to },
      request('info.query', `Convert ${value} ${from} to ${to}`),
    ),
});

const getTime = defineTool({
  name: 'get_time',
  description:
    "The current time, date or weekday, in a place (this PC's time zone when none is given).",
  args: z
    .object({ focus: z.enum(['time', 'date', 'day']).optional(), place: line(80).optional() })
    .strict(),
  plan: ({ focus, place }) =>
    plan(
      'datetime',
      { focus: focus ?? 'time', ...(place === undefined ? {} : { place }) },
      request(
        'info.query',
        place === undefined ? 'Look up the time' : `Look up the time in ${place}`,
      ),
    ),
});

const getBattery = defineTool({
  name: 'get_battery',
  description: 'The battery level of this PC, or whether it is charging.',
  args: z.object({ focus: z.enum(['level', 'charging']).optional() }).strict(),
  plan: ({ focus }) =>
    plan('battery', { focus: focus ?? 'level' }, request('system.info', 'Read the battery')),
});

const getSystemInfo = defineTool({
  name: 'get_system_info',
  description:
    'How this PC is doing: an overview, the memory, the processor, the disk or the uptime.',
  args: z
    .object({ focus: z.enum(['overview', 'ram', 'cpu', 'disk', 'uptime']).optional() })
    .strict(),
  plan: ({ focus }) =>
    plan(
      'system-info',
      { focus: focus ?? 'overview' },
      request('system.info', 'Read system information'),
    ),
});

const dailyBriefing = defineTool({
  name: 'daily_briefing',
  description:
    'A short briefing: the time, the weather and the timers and reminders that are coming up.',
  args: z.object({}).strict(),
  plan: () => plan('briefing', {}, request('info.query', 'Prepare the daily briefing')),
});

// ---------------------------------------------------------------------------------------------------------------------
// Timers, alarms, reminders and notes
// ---------------------------------------------------------------------------------------------------------------------

const startTimer = defineTool({
  name: 'start_timer',
  description:
    'Start a countdown timer for up to 24 hours. For something later, or at a clock time, use set_reminder or set_alarm.',
  args: z
    .object({ seconds: z.number().int().min(1).max(86_400), label: plainLine(60).optional() })
    .strict(),
  plan: ({ seconds, label }) =>
    withUndo(
      plan(
        'timer',
        {
          action: 'start',
          durationMs: seconds * 1000,
          // The command writes the label with a capital, like the ones it hears.
          ...(label === undefined ? {} : { label: label.charAt(0).toUpperCase() + label.slice(1) }),
        },
        request(
          'timer.set',
          `Start a ${describeSeconds(seconds)} timer${label === undefined ? '' : ` for ${label}`}`,
        ),
      ),
      timerUndo,
    ),
});

const setAlarm = defineTool({
  name: 'set_alarm',
  description:
    'Set an alarm for a date and time, given as ISO 8601 (for example 2026-12-19T07:30:00+05:30). It rings at that time.',
  args: z.object({ at: when, repeating: z.boolean().optional() }).strict(),
  plan: ({ at, repeating }, ctx) => {
    const moment = momentAhead(at, ctx.now);
    if (typeof moment === 'string') return refuse(moment);
    return withUndo(
      plan(
        'alarm',
        { at: moment, ...(repeating === true ? { repeating: true } : {}) },
        request('timer.set', `Set an alarm for ${describeWhen(moment)}`, {
          detail: exactMoment(moment),
        }),
      ),
      timerUndo,
    );
  },
});

const setReminder = defineTool({
  name: 'set_reminder',
  description:
    'Remind the user of something at a date and time, given as ISO 8601 (for example 2026-12-19T09:00:00+05:30).',
  args: z.object({ text: plainLine(200), at: when, repeating: z.boolean().optional() }).strict(),
  plan: ({ text, at, repeating }, ctx) => {
    const moment = momentAhead(at, ctx.now);
    if (typeof moment === 'string') return refuse(moment);
    return withUndo(
      plan(
        'reminder',
        { text, at: moment, ...(repeating === true ? { repeating: true } : {}) },
        request('timer.set', `Remind you "${text}" on ${describeWhen(moment)}`, {
          detail: exactMoment(moment),
        }),
      ),
      timerUndo,
    );
  },
});

const SCHEDULED_COMMANDS = { timer: 'timer', alarm: 'alarm', reminder: 'reminder' } as const;

const listTimers = defineTool({
  name: 'list_timers',
  description: 'List the timers, the alarms or the reminders that are set.',
  args: z.object({ kind: z.enum(['timer', 'alarm', 'reminder']) }).strict(),
  plan: ({ kind }) =>
    plan(SCHEDULED_COMMANDS[kind], { action: 'list' }, request('info.query', `List the ${kind}s`)),
});

const cancelTimers = defineTool({
  name: 'cancel_timers',
  description: 'Cancel the latest timer, alarm or reminder that was set, or all of them.',
  args: z
    .object({
      kind: z.enum(['timer', 'alarm', 'reminder']),
      which: z.enum(['latest', 'all']),
    })
    .strict(),
  plan: ({ kind, which }) =>
    plan(
      SCHEDULED_COMMANDS[kind],
      { action: 'cancel', target: { kind: which } },
      request(
        'timer.set',
        which === 'all' ? `Cancel all the ${kind}s` : `Cancel the latest ${kind}`,
      ),
    ),
});

const addNote = defineTool({
  name: 'add_note',
  description:
    'Save a note for the user, a few lines of text at most, so that they can find it later.',
  args: z.object({ text: paragraph(1000) }).strict(),
  plan: ({ text }) =>
    withUndo(
      plan(
        'notes',
        { action: 'add', text },
        // The text of the note is all of what the step does: the question shows it whole, or does not ask (the gate).
        request('note.write', 'Save a note', { detail: text, detailIsWhole: true }),
      ),
      noteAddedUndo,
    ),
});

const listNotes = defineTool({
  name: 'list_notes',
  description: 'List the saved notes, or only those that contain some words.',
  args: z.object({ query: line(80).optional() }).strict(),
  plan: ({ query }) =>
    plan(
      'notes',
      { action: 'list', ...(query === undefined ? {} : { query }) },
      request('info.query', 'List the notes'),
    ),
});

const deleteLastNote = defineTool({
  name: 'delete_last_note',
  description: 'Delete the most recent note.',
  args: z.object({}).strict(),
  plan: () =>
    withUndo(
      plan('notes', { action: 'delete-last' }, request('note.delete', 'Delete the latest note')),
      noteRemovedUndo,
    ),
});

const clearNotes = defineTool({
  name: 'clear_notes',
  description: 'Delete every note. This cannot be undone.',
  args: z.object({}).strict(),
  // Guardian asks first, so the command is told that the question has been answered.
  plan: () =>
    plan('notes', { action: 'clear', confirmed: true }, request('note.clear', 'Delete all notes')),
});

// ---------------------------------------------------------------------------------------------------------------------
// The PC
// ---------------------------------------------------------------------------------------------------------------------

const DEFAULT_STEP = 10;

const levelShape = {
  percent: z.number().int().min(0).max(100).optional(),
  amount: z.number().int().min(1).max(100).optional(),
};

type LevelArgs = {
  action: 'set' | 'up' | 'down' | 'get' | 'mute' | 'unmute';
  percent?: number | undefined;
  amount?: number | undefined;
};

function levelSlots(args: LevelArgs): object | null {
  switch (args.action) {
    case 'set':
      return args.percent === undefined ? null : { action: 'set', percent: args.percent };
    case 'up':
    case 'down':
      return { action: 'step', direction: args.action, amount: args.amount ?? DEFAULT_STEP };
    case 'get':
      return { action: 'get' };
    case 'mute':
    case 'unmute':
      return { action: args.action };
  }
}

const setVolume = defineTool({
  name: 'set_volume',
  description:
    'Change or read the speaker volume: set it to a percentage, turn it up or down (by 10 unless an amount is given), mute, unmute or just read it.',
  args: z
    .object({ action: z.enum(['set', 'up', 'down', 'mute', 'unmute', 'get']), ...levelShape })
    .strict(),
  plan: (args) => {
    const slots = levelSlots(args);
    if (slots === null) return refuse('To set the volume, say the percentage to set it to.');
    return args.action === 'get'
      ? plan('volume', slots, request('system.info', 'Read the volume'))
      : withUndo(plan('volume', slots, request('system.volume', 'Change the volume')), volumeUndo);
  },
});

const setBrightness = defineTool({
  name: 'set_brightness',
  description:
    'Change or read the screen brightness: set it to a percentage, raise or lower it (by 10 unless an amount is given) or just read it.',
  args: z.object({ action: z.enum(['set', 'up', 'down', 'get']), ...levelShape }).strict(),
  plan: (args) => {
    const slots = levelSlots(args);
    if (slots === null) return refuse('To set the brightness, say the percentage to set it to.');
    return args.action === 'get'
      ? plan('brightness', slots, request('system.info', 'Read the brightness'))
      : withUndo(
          plan('brightness', slots, request('system.brightness', 'Change the brightness')),
          brightnessUndo,
        );
  },
});

const setDarkMode = defineTool({
  name: 'set_dark_mode',
  description: 'Switch Windows to dark mode or light mode, or switch between them.',
  args: z.object({ mode: z.enum(['dark', 'light', 'toggle']) }).strict(),
  plan: ({ mode }) =>
    plan(
      'dark-mode',
      { mode },
      request(
        'system.theme',
        mode === 'toggle' ? 'Switch between light and dark mode' : `Switch to ${mode} mode`,
      ),
    ),
});

const lockPc = defineTool({
  name: 'lock_pc',
  description: 'Lock the PC, so that the user has to sign in again to use it.',
  args: z.object({}).strict(),
  plan: () => plan('lock', {}, request('power.lock', 'Lock the PC')),
});

const power = defineTool({
  name: 'power',
  description:
    'Put the PC to sleep, restart it or shut it down. The user is always asked first and has ten seconds to cancel.',
  args: z.object({ action: z.enum(['sleep', 'restart', 'shutdown']) }).strict(),
  // The command asks for confirmation itself: that question is the one put to Guardian.
  plan: ({ action }) =>
    plan('power', { action }, null, {
      sleep: 'power.sleep',
      restart: 'power.restart',
      shutdown: 'power.shutdown',
    }),
});

const emptyRecycleBin = defineTool({
  name: 'empty_recycle_bin',
  description:
    'Empty the Recycle Bin. This deletes its files for good, so the user is always asked first.',
  args: z.object({}).strict(),
  plan: () => plan('recycle-bin', {}, null, { 'empty-recycle-bin': 'trash.empty' }),
});

/** The commands that are tools, in the order of the product spec. */
export const COMMAND_TOOLS: readonly HiveTool[] = [
  openApp,
  closeApp,
  openWebsite,
  searchWeb,
  playYoutube,
  openWindowsSettings,
  getWeather,
  defineWord,
  calculate,
  convertUnits,
  getTime,
  getBattery,
  getSystemInfo,
  dailyBriefing,
  startTimer,
  setAlarm,
  setReminder,
  listTimers,
  cancelTimers,
  addNote,
  listNotes,
  deleteLastNote,
  clearNotes,
  setVolume,
  setBrightness,
  setDarkMode,
  lockPc,
  power,
  emptyRecycleBin,
] as readonly HiveTool[];

/** Commands a model must not call, and why. A command is a tool or is listed here: never neither. */
export const EXCLUDED_COMMANDS: Readonly<Record<string, string>> = {
  stop: 'The emergency stop belongs to the user: a model must never be able to call it, or to stop it.',
  repeat:
    'It reads the last answer aloud, which only means something in the conversation with the user.',
  'task-status':
    'It tells the user how a task goes, which a task has no need to ask about itself and has no way to say aloud.',
  'copy-that':
    'It copies the last answer on screen, which a task does not have. A clipboard tool will come with the file tools.',
  dictate:
    "It starts the microphone for the user to speak, which a task cannot do on the user's behalf.",
  'circle-to-search': 'It opens an overlay for the user to draw on, which needs the user.',
  'settings-and-help': "The user opens Beekeeper's own settings and help; a task has no reason to.",
  screenshot:
    'It takes a picture of the whole screen without looking at which windows are in it, so it could capture a program that is never touched. A task sees the screen only through the screen tools, which keep those programs out of every picture.',
  'search-files':
    'Its tool is search_files, which takes the same request as arguments and asks Guardian for its own step, in words that the code writes from the request: the phrases of the bar are for the user.',
  'found-file':
    'It opens what the last search showed, by its number, which only means something in the conversation with the user: a task opens a file with open_file, by the path that the search gave it.',
  'organize-files':
    'It makes a plan from the words of the user, shows it and moves the files after a click of the user on a card of the bar. Its tools are plan_organize_files and apply_file_plan: the first plans and changes nothing, the second asks Guardian, with a question written from the stored plan, and applies that plan once; the phrases of the bar are for the user.',
  'undo-file-changes':
    'It puts back the last change of files, which only the user asks for, with a click on a card of the bar: no tool of a model undoes a change.',
  'rename-files':
    'It reads the steps from the words of the user, shows the new names and gives them to the files after a click of the user on a card of the bar. Its tools are plan_rename_files and apply_file_plan, which take the steps as arguments that a schema holds to a closed set, in place of the words of the bar.',
  'suggest-organization':
    'It looks at a folder of the user and puts the ways to sort it on buttons of the bar for the user to press: a task compares the ways itself by planning each with plan_organize_files, which changes nothing, and the phrases of the bar are for the user.',
  'find-duplicates':
    'It looks for files that hold the same bytes, lists every copy that it would remove and moves them to the Recycle Bin after a click of the user on a card of the bar: no tool of a model removes a file.',
  'summarize-document':
    'It gives the words of one document of the user to the model that the settings and a click of the user choose, and shows the summary to the user only: a task is not given what a document says this way.',
  'search-everything':
    'It shows the user what their own notes, history and files hold, all at once: a task looks with the tools that ask Guardian for each step.',
  'clipboard-history':
    'It lists what the user copied and puts an item back by the number of the list that the bar showed, with the words of each item on the card. A task has tools of its own (list_clipboard_history, copy_clipboard_item) that are told no word of what was copied.',
  'clipboard-writing':
    'It gives what the user copied to the model that the settings and a click of the user choose, and shows the answer on a card: a task has a tool of its own (rewrite_clipboard) that asks only a model on this PC, puts the result on the clipboard and is told no word of it.',
  'paste-into':
    'It puts what the user copied into another app after a question that shows the text. A task has a tool of its own (paste_clipboard) that always asks, without the text, and is told none of it.',
  'arrange-windows':
    'It works on "this window", which is the one that was in front when the user opened the bar, and it puts the windows back with a word of the user: neither means anything to a model. A task will arrange windows with a tool of its own that names them and asks Guardian for its own step.',
  'window-control':
    'It works on "this window", which is the one that was in front when the user opened the bar, and on a program that the user names in their own words. A task has no such window; it closes an app by its name with close_app.',
  media:
    'It presses the media keys of the keyboard for the user while they listen: a task has nothing to play, pause or skip for them.',
  workspace:
    'It asks the user on a card whether to start, replace or delete a workspace, and what a yes is given to is what that card showed: a model has no such card. A task will not start a workspace in one step either: it will open the apps, files and pages one by one with the tools for them, each step asked of Guardian.',
  focus:
    'It begins and ends a mode that the user asks for in words, with a time, and ending it is a word of the user that no model may say for them. A task will get tools of its own for focus (start, end, ask), each asked of Guardian, and a mode that a task began stays until the user ends it.',
  routines:
    'It holds a meeting of the user in memory, made of their own words, and sets a reminder for an action item only when the user presses its button. A task uses add_note, start_timer, set_reminder and daily_briefing for what it is asked.',
};

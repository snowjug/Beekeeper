/**
 * The closed catalogue of what an agent may ask Beekeeper to do to the computer. Guardian decides per
 * kind, so a kind that is not listed here cannot run at all (the gate refuses it). Adding a kind
 * means adding a row here with its risk and a policy test; the tests fail until you do.
 */

/** Ordered from harmless to never allowed. */
export const RISKS = ['observe', 'low', 'medium', 'high', 'critical', 'forbidden'] as const;
export type Risk = (typeof RISKS)[number];

/** What an agent may look at. Each one has its own switch in Settings > Guardian. */
export const CAPABILITIES = ['screen', 'clipboard', 'files', 'diagnostics'] as const;
export type Capability = (typeof CAPABILITIES)[number];

export interface ActionSpec {
  /**
   * observe: reads, changes nothing. low: trivially undone. medium: changes content you could lose.
   * high: hard to undo or visible to other people. critical: affects the whole PC. forbidden: never.
   */
  readonly risk: Risk;
  /** Observation that needs the matching permission to be on. */
  readonly capability?: Capability;
  /** Short label for the confirmation card and the audit log. */
  readonly label: string;
  /** "system" acts on the PC or on Beekeeper itself, so per-app rules do not apply. Default: "app". */
  readonly scope?: 'app' | 'system';
  /**
   * The step sends words that were written for it (the place of a forecast, a word for the dictionary) to a service on the internet. A look
   * never asks, but once a task is tainted (it read orders on the screen or the web, or it was given the memories) such a step asks first:
   * it is a way to hand out what the task has read.
   */
  readonly network?: boolean;
  /**
   * The step changes nothing on this PC although it is rated above `observe`: it only reads, and it is rated for what it sends (the address of a page may carry words). A role that
   * may take only such steps and looks can work beside others (see `mayRunBeside`).
   */
  readonly changesNothing?: boolean;
}

export const ACTION_CATALOG = {
  'screen.capture': { risk: 'observe', capability: 'screen', label: 'Look at the screen' },
  'screen.read': { risk: 'observe', capability: 'screen', label: 'Read text on the screen' },
  'window.list': { risk: 'observe', capability: 'screen', label: 'List the open windows' },
  'screen.annotate': {
    risk: 'observe',
    label: 'Point at something on the screen',
    scope: 'system',
  },
  'task.wait': { risk: 'observe', label: 'Wait for a moment' },
  'task.screen': {
    risk: 'observe',
    capability: 'screen',
    label: 'Use the screen for this task',
    scope: 'system',
  },
  'system.info': { risk: 'observe', label: 'Read system information', scope: 'system' },
  // What is running and set up on this PC (programs, startup items, services, the network, the error log): more than the
  // figures of `system.info`, so it has a permission of its own, like the screen, the clipboard and the files.
  'system.inspect': {
    risk: 'observe',
    capability: 'diagnostics',
    label: 'Look at what runs on this PC',
    scope: 'system',
  },
  'info.query': {
    risk: 'observe',
    label:
      'Look something up: a sum, a unit, the time, the notes or the weather of the usual place',
    scope: 'system',
  },
  'info.lookup': {
    risk: 'observe',
    label: 'Look something up on the internet: the weather of a place or a word',
    scope: 'system',
    network: true,
  },
  // The text of a web page at an address that a model chose: the address can carry words out (in its path and its query), so it is rated medium and asks at every level, with the
  // whole address in the question, and it is dropped once the memories were given to a model of the request. It changes nothing on the PC.
  'net.fetch': {
    risk: 'medium',
    label: 'Read a web page',
    scope: 'system',
    network: true,
    changesNothing: true,
  },
  // A plug-in that the user approved asks a site for an answer (AG-17): the address carries what a model wrote, so it is rated and asked as a page that is read is.
  'plugin.call': {
    risk: 'medium',
    label: 'Ask a plug-in',
    scope: 'system',
    network: true,
    changesNothing: true,
  },
  'clipboard.read': {
    risk: 'observe',
    capability: 'clipboard',
    label: 'Read the clipboard',
    scope: 'system',
  },
  'file.read': { risk: 'observe', capability: 'files', label: 'Read a file', scope: 'system' },
  'file.list': {
    risk: 'observe',
    capability: 'files',
    label: 'List the files in a folder',
    scope: 'system',
  },

  'app.open': { risk: 'low', label: 'Open an app' },
  'app.focus': { risk: 'low', label: 'Switch to a window' },
  // Where windows are and how big: undone by the user at once from the bar. It carries no permission of its own: a task that arranges windows is asked about each step like any other that changes something.
  'window.arrange': { risk: 'low', label: 'Move, resize or minimize windows' },
  'input.move': { risk: 'low', label: 'Move the pointer' },
  'input.scroll': { risk: 'low', label: 'Scroll' },
  'system.volume': { risk: 'low', label: 'Change the volume', scope: 'system' },
  'system.brightness': { risk: 'low', label: 'Change the brightness', scope: 'system' },
  'system.theme': { risk: 'low', label: 'Switch between light and dark mode', scope: 'system' },
  'timer.set': { risk: 'low', label: 'Set a timer, alarm or reminder', scope: 'system' },
  'note.write': { risk: 'low', label: 'Save a note', scope: 'system' },

  'input.click': { risk: 'medium', label: 'Click' },
  'input.drag': { risk: 'medium', label: 'Drag' },
  'input.type': { risk: 'medium', label: 'Type text' },
  'input.key': { risk: 'medium', label: 'Press keys' },
  // Puts what is on the clipboard into a window, so it needs the clipboard permission as reading it does.
  'clipboard.paste': {
    risk: 'medium',
    capability: 'clipboard',
    label: 'Paste from the clipboard',
  },
  // What a tool of the Queen does with what was copied (TO-04, TO-05, TO-18): a paste into an app that it names always asks, and putting a copy or a rewrite on the clipboard needs the permission of the
  // clipboard as reading it does (`clipboard.write` is what a task that writes words of its own does).
  'clipboard.transfer': {
    risk: 'high',
    capability: 'clipboard',
    label: 'Paste what was copied into an app',
  },
  'clipboard.put': {
    risk: 'medium',
    capability: 'clipboard',
    label: 'Put a copy on the clipboard',
    scope: 'system',
  },
  'clipboard.write': { risk: 'medium', label: 'Copy to the clipboard', scope: 'system' },
  'file.write': { risk: 'medium', label: 'Create or change a file', scope: 'system' },
  'message.compose': { risk: 'medium', label: 'Write a message draft', scope: 'system' },
  'note.delete': { risk: 'medium', label: 'Delete a note', scope: 'system' },

  'app.close': { risk: 'high', label: 'Close an app' },
  'input.delete': { risk: 'high', label: 'Press the Delete key' },
  'file.move': { risk: 'high', label: 'Move or rename a file', scope: 'system' },
  'file.delete': { risk: 'high', label: 'Delete a file', scope: 'system' },
  'message.send': { risk: 'high', label: 'Send a message', scope: 'system' },
  'note.clear': { risk: 'high', label: 'Delete all notes', scope: 'system' },
  'system.setting': { risk: 'high', label: 'Change a Windows setting', scope: 'system' },
  // The command that the user wrote for their project (AG-07c): it runs code with their rights, so it is asked about at every level.
  'code.run': { risk: 'high', label: 'Run a command of your project', scope: 'system' },
  'power.lock': { risk: 'high', label: 'Lock the PC', scope: 'system' },

  'app.forceClose': { risk: 'critical', label: 'Force an app to close' },
  'trash.empty': { risk: 'critical', label: 'Empty the Recycle Bin', scope: 'system' },
  'power.sleep': { risk: 'critical', label: 'Put the PC to sleep', scope: 'system' },
  'power.restart': { risk: 'critical', label: 'Restart the PC', scope: 'system' },
  'power.shutdown': { risk: 'critical', label: 'Shut down the PC', scope: 'system' },

  'credential.enter': { risk: 'forbidden', label: 'Type a password or secret' },
  'privilege.elevate': { risk: 'forbidden', label: 'Run as administrator' },
  'guardian.change': { risk: 'forbidden', label: 'Change Guardian or its audit log' },
} as const satisfies Record<string, ActionSpec>;

export type ActionKind = keyof typeof ACTION_CATALOG;

export const ACTION_KINDS = Object.keys(ACTION_CATALOG) as unknown as readonly [
  ActionKind,
  ...ActionKind[],
];

export function isActionKind(value: unknown): value is ActionKind {
  return typeof value === 'string' && Object.hasOwn(ACTION_CATALOG, value);
}

export function specOf(kind: ActionKind): ActionSpec {
  return ACTION_CATALOG[kind];
}

/** True for kinds that act inside a window of some app, where a per-app rule can apply. */
export function actsInApp(kind: ActionKind): boolean {
  return (ACTION_CATALOG[kind] as ActionSpec).scope !== 'system';
}

/** Whether a step of this kind changes nothing on this PC: a look, or a read that is rated higher for what it sends. */
export function changesNothing(kind: ActionKind): boolean {
  const spec: ActionSpec = ACTION_CATALOG[kind];
  return spec.risk === 'observe' || spec.changesNothing === true;
}

export function riskRank(risk: Risk): number {
  return RISKS.indexOf(risk);
}

/** True when `risk` is at least `floor` on the scale observe < low < medium < high < critical < forbidden. */
export function riskAtLeast(risk: Risk, floor: Risk): boolean {
  return riskRank(risk) >= riskRank(floor);
}

export function maxRisk(a: Risk, b: Risk): Risk {
  return riskRank(a) >= riskRank(b) ? a : b;
}

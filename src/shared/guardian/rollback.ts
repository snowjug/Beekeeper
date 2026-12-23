/**
 * What Beekeeper can put back after a step of an agent, and how: the typed register behind "undo" (GU-18). It is closed, as the
 * catalogue of the kinds of step is: a thing that is not here cannot be recorded, so no tool can promise an undo that nothing
 * carries out. Each entry of it says which steps it undoes, what has to be known to put the thing back (a schema, checked when the
 * entry is made and again when it is read), what the undo is as a step (its risk is that of its kind), and how long it stays good.
 *
 * Every kind of step of the catalogue is also classed here as one that changes nothing that lasts, one that can be undone, or one that
 * cannot, with the words for the user: the card that asks about a step says which of them it is. A test fails for a kind that is not
 * classed, as the policy's tests fail for a kind without a risk.
 */
import { z } from 'zod';
import { changesNothing, specOf, type ActionKind } from './actions';

const percentage = z.number().int().min(0).max(100);
const identifier = z.string().min(1).max(120);
/** An absolute path as the files of the user are named on Windows: a drive or a share, one line, no control character, at most a kilobyte. Device paths (`\\?\`, `\\.\`) are not paths of the user's files. */
const absolutePath = z
  .string()
  .min(3)
  .max(1024)
  .regex(/^(?:[A-Za-z]:[\\/]|\\\\[^\\/?.])/, 'A path starts with a drive or a share.')
  .refine((path) => [...path].every((char) => char.charCodeAt(0) >= 0x20), {
    message: 'A path is one line of plain text.',
  });

const volumeState = z
  .object({
    percent: percentage,
    muted: z.boolean(),
    /** The playback device that the volume was read from: each has its own. */
    device: z.string().min(1).max(300).optional(),
  })
  .strict();

/** What it takes to put each kind of change back: only numbers, ids and paths, never a word of a person that is not needed to undo it. */
export const RollbackDataSchemas = {
  volume: z.object({ before: volumeState, after: volumeState }).strict(),
  brightness: z.object({ before: percentage, after: percentage }).strict(),
  'note-added': z.object({ noteId: identifier }).strict(),
  'note-removed': z.object({ text: z.string().min(1).max(2000) }).strict(),
  'timer-started': z.object({ timerId: identifier }).strict(),
  /**
   * A file moved or renamed, as it stands at its new place: where it was, where it is, and what it is (its size and the time that it was last changed, read
   * after the move). It is put back only while the file at its new place is that one and nothing stands at its old place: a file that was swapped for another,
   * or a place that was taken since, is left as it is.
   */
  'file-moved': z
    .object({
      from: absolutePath,
      to: absolutePath,
      size: z.number().int().min(0),
      modifiedMs: z.number().int().min(0),
    })
    .strict(),
} as const;

export type RollbackDataByKind = {
  [K in keyof typeof RollbackDataSchemas]: z.infer<(typeof RollbackDataSchemas)[K]>;
};

export type RollbackKind = keyof RollbackDataByKind;

export const ROLLBACK_KINDS = Object.keys(RollbackDataSchemas) as unknown as readonly [
  RollbackKind,
  ...RollbackKind[],
];

export function isRollbackKind(value: unknown): value is RollbackKind {
  return typeof value === 'string' && Object.hasOwn(RollbackDataSchemas, value);
}

export interface RollbackSpec<D> {
  /** The kinds of step whose effect this puts back. A step of another kind never records it. */
  readonly undoes: readonly ActionKind[];
  /** What putting it back is, as a step: its risk is the risk of this kind. */
  readonly step: ActionKind;
  /** How long after the step it may still be undone, in milliseconds: the world moves on, and an old change is no longer ours to put back. */
  readonly windowMs: number;
  /** The places on the disk that putting it back touches, which Guardian's protected places are held to again when it is put back. */
  readonly paths?: (data: D) => readonly string[];
  /** What is said of it, in fixed words and the numbers of `data`, and never in words that a model or a page wrote. */
  describe(data: D): string;
  /** The same, for the undo that was done. */
  describeUndo(data: D): string;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const volumeWords = (state: { percent: number; muted: boolean }): string =>
  state.muted ? `muted at ${state.percent}%` : `${state.percent}%`;

export const ROLLBACK_CATALOG: { [K in RollbackKind]: RollbackSpec<RollbackDataByKind[K]> } = {
  volume: {
    undoes: ['system.volume'],
    step: 'system.volume',
    windowMs: HOUR_MS,
    describe: ({ before, after }) =>
      `The volume was changed from ${volumeWords(before)} to ${volumeWords(after)}`,
    describeUndo: ({ before }) => `The volume was put back to ${volumeWords(before)}`,
  },
  brightness: {
    undoes: ['system.brightness'],
    step: 'system.brightness',
    windowMs: HOUR_MS,
    describe: ({ before, after }) => `The brightness was changed from ${before}% to ${after}%`,
    describeUndo: ({ before }) => `The brightness was put back to ${before}%`,
  },
  'note-added': {
    undoes: ['note.write'],
    step: 'note.delete',
    windowMs: DAY_MS,
    describe: () => 'A note was added',
    describeUndo: () => 'The note that was added was removed again',
  },
  'note-removed': {
    undoes: ['note.delete'],
    step: 'note.write',
    windowMs: DAY_MS,
    describe: () => 'A note was removed',
    describeUndo: () => 'The note that was removed was written again',
  },
  'timer-started': {
    undoes: ['timer.set'],
    step: 'timer.set',
    windowMs: DAY_MS,
    describe: () => 'A timer, alarm or reminder was set',
    describeUndo: () => 'The timer, alarm or reminder that was set was cancelled',
  },
  'file-moved': {
    undoes: ['file.move'],
    step: 'file.move',
    windowMs: 7 * DAY_MS,
    paths: ({ from, to }) => [from, to],
    describe: () => 'A file was moved or renamed',
    describeUndo: () => 'The file that was moved was put back where it was',
  },
};

/** The words of what a recorded change was, from its data: checked against the schema of its kind first. Null for data that is not that kind's. */
export function describeRollback(kind: RollbackKind, data: unknown): string | null {
  const parsed = RollbackDataSchemas[kind].safeParse(data);
  if (!parsed.success) return null;
  return (ROLLBACK_CATALOG[kind] as RollbackSpec<unknown>).describe(parsed.data);
}

/** The words of an undo that was done. Null for data that is not that kind's. */
export function describeUndone(kind: RollbackKind, data: unknown): string | null {
  const parsed = RollbackDataSchemas[kind].safeParse(data);
  if (!parsed.success) return null;
  return (ROLLBACK_CATALOG[kind] as RollbackSpec<unknown>).describeUndo(parsed.data);
}

/** The kinds that put back the effect of a step of this kind. */
export function rollbackKindsFor(kind: ActionKind): readonly RollbackKind[] {
  return ROLLBACK_KINDS.filter((candidate) => ROLLBACK_CATALOG[candidate].undoes.includes(kind));
}

/**
 * Where a kind of step stands: it changes nothing that lasts (a look, a mark, a pointer, a scroll, a draft that is only opened),
 * it can be undone by Beekeeper afterwards, or it cannot.
 */
export const UNDO_SUPPORT = ['nothing', 'undoable', 'never'] as const;
export type UndoSupport = (typeof UNDO_SUPPORT)[number];

/**
 * Why a kind of step that changes something that lasts is not undone by Beekeeper: one fixed sentence for each such kind. A test fails
 * for a kind that is not undone and has none, and for a sentence on a kind that is undone or changes nothing that lasts.
 */
export const NOT_UNDONE: Readonly<Partial<Record<ActionKind, string>>> = {
  'app.open': 'It starts a program. Close it again if you do not want it.',
  'input.click':
    'What a click does in a program is up to that program: Beekeeper cannot take it back.',
  'input.drag':
    'What a drag does in a program is up to that program: Beekeeper cannot take it back.',
  'input.type':
    'What is typed into a program is up to that program: Beekeeper cannot take it back.',
  'input.key': 'What a key does in a program is up to that program: Beekeeper cannot take it back.',
  'clipboard.paste':
    'What is pasted into a program is up to that program: Beekeeper cannot take it back.',
  'clipboard.transfer':
    'What is pasted into a program is up to that program: Beekeeper cannot take it back.',
  'clipboard.put': 'What was on the clipboard before is not kept.',
  'clipboard.write': 'What was on the clipboard before is not kept.',
  'file.write': 'The file as it was before is not kept.',
  'window.arrange':
    'The places of the windows as they were are kept by the bar, not by Guardian: say "put my windows back" there.',
  'app.close': 'Open the program again yourself. What was not saved in it may be lost.',
  'input.delete': 'What a program deletes is up to that program: Beekeeper cannot take it back.',
  'file.delete': 'A deleted file is not kept by Beekeeper.',
  'message.send': 'A message that was sent cannot be taken back.',
  'note.clear': 'The notes are removed for good.',
  'system.setting': 'A setting of Windows is not put back by Beekeeper.',
  'code.run': 'What a command did is not kept by Beekeeper.',
  'system.theme': 'The theme as it was is not kept: switch it back yourself.',
  'power.lock': 'Sign in again to get back to your session.',
  'app.forceClose': 'Open the program again yourself. What was not saved in it is lost.',
  'trash.empty': 'What was in the Recycle Bin is gone for good.',
  'power.sleep': 'The PC goes to sleep: wake it yourself.',
  'power.restart': 'The PC restarts: what was open is closed.',
  'power.shutdown': 'The PC shuts down: what was open is closed.',
  'credential.enter': 'It is never done.',
  'privilege.elevate': 'It is never done.',
  'guardian.change': 'It is never done.',
};

/** The kinds that change nothing that lasts, though they are not looks (a mark on the screen, a wait, a draft that is only opened, the pointer, a scroll, a window brought to the front). */
const CHANGES_NOTHING_THAT_LASTS: ReadonlySet<ActionKind> = new Set([
  'screen.annotate',
  'task.wait',
  'app.focus',
  'input.move',
  'input.scroll',
  'message.compose',
]);

export function undoSupportOf(kind: ActionKind): UndoSupport {
  if (changesNothing(kind) || CHANGES_NOTHING_THAT_LASTS.has(kind)) return 'nothing';
  return rollbackKindsFor(kind).length > 0 ? 'undoable' : 'never';
}

/**
 * The one sentence about undoing that the question about a step carries, or null when there is nothing worth saying. A step is said to be
 * undoable only when the tool that asks for it holds what it takes to put it back (`recorded`: it read the state before the step, and
 * the question is asked only then), and never because of its kind: a kind can be set and cancelled by the same step (a timer). A step of
 * a kind that is never undone and that matters (high or critical) says that, and why; a small one, and one that changes nothing that
 * lasts, says nothing.
 */
export function undoSentence(
  kind: ActionKind,
  options: { recorded?: boolean } = {},
): string | null {
  if (options.recorded === true && rollbackKindsFor(kind).length > 0) {
    return 'You can undo this afterwards in Settings > Guardian.';
  }
  if (undoSupportOf(kind) !== 'never') return null;
  const { risk } = specOf(kind);
  if (risk !== 'high' && risk !== 'critical') return null;
  return `This cannot be undone. ${NOT_UNDONE[kind] ?? ''}`.trimEnd();
}

export const ROLLBACK_STATES = [
  'ready',
  'undoing',
  'undone',
  'stale',
  'failed',
  'expired',
] as const;
export type RollbackState = (typeof ROLLBACK_STATES)[number];

/** One line of the list of what can be undone, as the page of the settings and the callers of the registry see it: the words are ours, the data is not shown. */
export interface RollbackView {
  id: string;
  kind: RollbackKind;
  /** Fixed words and numbers: what was changed. */
  label: string;
  /** The task that made the change, when one did. */
  taskId: string | null;
  /** Epoch milliseconds. */
  at: number;
  /** Epoch milliseconds after which it is no longer undone. */
  expiresAt: number;
  state: RollbackState;
  /** For a change that could not be undone (stale or failed): why, in fixed words. */
  note?: string;
}

export const MAX_ROLLBACKS = 50;

/** Why a change was not put back, as a word that the page of the settings and the callers of the register go by. */
export const UNDO_REFUSALS = [
  'unknown',
  'busy',
  'already-undone',
  'expired',
  'read-only',
  'protected',
  'invalid',
  'unavailable',
  'stale',
  'failed',
  'stopped',
] as const;
export type UndoRefusal = (typeof UNDO_REFUSALS)[number];

/** What asking for an undo comes to: the change was put back (and what is said of it), or it was not (and why, in fixed words). */
export type UndoResult =
  | { ok: true; entry: RollbackView; said: string }
  | { ok: false; reason: UndoRefusal; message: string; entry?: RollbackView };

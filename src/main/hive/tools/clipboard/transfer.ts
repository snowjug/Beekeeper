/**
 * Pasting what was copied into a window of an app that the user names (TO-18): "paste what I copied into Notepad", "put clipboard item 2 into Word". A question with what would be pasted and where is asked first,
 * and nothing is touched before the yes. The current copy is not written again (Ctrl+V pastes it as it is); an item of the history is put on the clipboard and left there. The window is found by the exact name of
 * its program, held to `checkPasteTarget` and Guardian's rules at the question and again at the yes, and the keys are sent only while that window is in front and the clipboard holds what was agreed to.
 */
import { checkCopyText, type TextRefusal } from '@shared/hive/tools/clipboard/writing';
import {
  checkPasteTarget,
  isBrowser,
  type PasteRefusal,
} from '@shared/hive/tools/clipboard/transfer';
import { sameProgram } from '@shared/hive/tools/windows/program';
import type { ProbedWindow } from '../../drive/windows';
import { readCurrentCopy, type CopyRefusal } from './currentCopy';
import type { ClipboardHistory } from './history';
import type { ClipboardProbe, ClipboardText } from './ports';

export type TransferSource = { kind: 'current' } | { kind: 'item'; number: number };

/** What came of pressing Ctrl+V: `interrupted` is that the guard said no right before the keys. */
export type PasteOutcome =
  { status: 'ok' } | { status: 'failed'; reason: 'keys-held' | 'refused' | 'interrupted' };

export type TransferRefusal =
  | 'off'
  | CopyRefusal
  | TextRefusal
  | PasteRefusal
  | 'history-off'
  | 'private'
  | 'stale'
  | 'no-item'
  /** The windows of this PC cannot be listed. */
  | 'no-windows'
  | 'not-open'
  | 'minimized'
  /** Guardian says no; `detail` is what it says. */
  | 'denied'
  | 'window-changed'
  /** The program runs as administrator, and Windows drops keys that Beekeeper would send to it. */
  | 'elevated'
  | 'not-activated'
  /** Another window came to the front, or the clipboard changed, before the keys could go. */
  | 'moved'
  | 'keys-held'
  | 'refused'
  | 'write-failed'
  | 'no-record'
  | 'stopped'
  | 'session-ended';

export interface TransferRefused {
  ok: false;
  reason: TransferRefusal;
  detail?: string;
  /** The program that was asked for, or that was found. */
  app?: string;
}

export interface TransferWindows {
  /** The windows that can be seen, the one in front first; null when that cannot be told. */
  visible(signal: AbortSignal): Promise<readonly ProbedWindow[] | null>;
  /** The windows that are not drawn now (minimized, hidden), for saying that a program is minimized. */
  notShown?(
    signal: AbortSignal,
    wanted?: (app: string) => boolean,
  ): Promise<readonly ProbedWindow[] | null>;
  activate(window: ProbedWindow, signal: AbortSignal): Promise<boolean>;
  /** The window in front, read at once. */
  foregroundNow?(): ProbedWindow | null;
  /** The class of a window; null when it cannot be told. */
  classOf(window: ProbedWindow): string | null;
  /** True when Windows would drop keys sent to the window (it runs as administrator). */
  blocksInput(window: ProbedWindow): boolean;
}

export type PasteVerdict =
  { allowed: false; message: string } | { allowed: true; warnings: readonly string[] };

export interface TransferNote {
  phase: 'begin' | 'end';
  app: string;
  chars: number;
  ok?: boolean;
  private?: true;
}

export interface TransferDeps {
  probe: ClipboardProbe;
  text: Pick<ClipboardText, 'read' | 'write'>;
  selfPid: number;
  history?: Pick<ClipboardHistory, 'textOf'>;
  windows: TransferWindows;
  /** Ctrl+V, sent only when `guard` says yes right before it. */
  pasteKeys: (guard: () => boolean) => Promise<PasteOutcome>;
  /** The programs that a name that a person says stands for ("word": winword). */
  programsOfName: (name: string) => readonly string[];
  /** Guardian's rules for a paste into this window, asked at the question and again at the yes. */
  mayPaste: (window: ProbedWindow) => PasteVerdict;
  enabled: () => boolean;
  isPrivate: () => boolean;
  /** False is that the log could not be written, and then nothing is pasted. */
  audit: (note: TransferNote) => boolean;
}

export interface PreparedTransfer {
  source: TransferSource;
  /** The words as they are: of the copy on the clipboard, or of the item. */
  original: string;
  /** The words as they are shown in the question (what no reader sees left out). */
  shown: string;
  /** The number of the clipboard's changes when the current copy was read. */
  sequence: number | null;
  window: ProbedWindow;
  warnings: readonly string[];
  private: boolean;
  session: number;
}

export interface Transferred {
  ok: true;
  app: string;
  chars: number;
  source: TransferSource;
}

export interface ClipboardTransfer {
  unavailable(): 'off' | null;
  prepare(
    app: string,
    source: TransferSource,
    signal: AbortSignal,
  ): Promise<{ ok: true; prepared: PreparedTransfer } | TransferRefused>;
  run(prepared: PreparedTransfer, signal: AbortSignal): Promise<Transferred | TransferRefused>;
  endPrivateSession(): void;
}

export const BROWSER_WARNING =
  'If the cursor is in the address bar of the browser, the text goes to its search suggestions.';

/** A program as it is said to the user: the name of its file, without ".exe". */
export const programOf = (window: ProbedWindow): string =>
  (window.app ?? '').replace(/\.exe$/i, '');

/** Windows writes a line break as two characters; what is read back of a copy may have either. */
const withUnixLines = (text: string): string => text.replace(/\r\n/g, '\n');

const refused = (
  reason: TransferRefusal,
  more: { detail?: string; app?: string } = {},
): TransferRefused => ({ ok: false, reason, ...more });

export function createClipboardTransfer(deps: TransferDeps): ClipboardTransfer {
  /** Which private session is on, counted by their ends. */
  let session = 0;

  async function read(
    source: TransferSource,
  ): Promise<{ ok: true; text: string; sequence: number | null } | TransferRefused> {
    if (source.kind === 'current') return await readCurrentCopy(deps);
    const found = deps.history?.textOf({ number: source.number });
    if (found === undefined) return refused('history-off');
    if (found.ok) return { ok: true, text: found.value, sequence: null };
    if (found.reason === 'off') return refused('history-off');
    if (found.reason === 'private') return refused('private');
    return refused(found.reason === 'stale' ? 'stale' : 'no-item');
  }

  async function find(
    name: string,
    signal: AbortSignal,
  ): Promise<{ ok: true; window: ProbedWindow } | TransferRefused> {
    const wanted = [name, ...deps.programsOfName(name)];
    const isWanted = (app: string | null): boolean =>
      wanted.some((program) => sameProgram(program, app));
    const windows = await deps.windows.visible(signal);
    if (windows === null) return refused('no-windows');
    const window = windows.find((candidate) => isWanted(candidate.app));
    if (window !== undefined) return { ok: true, window };
    const away = await deps.windows.notShown?.(signal, (app) => isWanted(app));
    return refused(
      away !== undefined && away !== null && away.length > 0 ? 'minimized' : 'not-open',
      {
        app: name,
      },
    );
  }

  /** Why nothing is pasted into the window, or the warnings of the question. */
  function hold(window: ProbedWindow, text: string): TransferRefused | readonly string[] {
    const app = programOf(window);
    const why = checkPasteTarget(
      { app: window.app, windowClass: deps.windows.classOf(window), own: window.own },
      text,
    );
    if (why !== null) return refused(why, { app });
    const verdict = deps.mayPaste(window);
    if (!verdict.allowed) return refused('denied', { detail: verdict.message, app });
    return window.app !== null && isBrowser(window.app)
      ? [...verdict.warnings, BROWSER_WARNING]
      : verdict.warnings;
  }

  return {
    unavailable: () => (deps.enabled() ? null : 'off'),

    async prepare(name, source, signal) {
      if (!deps.enabled()) return refused('off');
      const privately = deps.isPrivate();
      const began = session;
      const got = await read(source);
      if (!got.ok) return got;
      const checked = checkCopyText(got.text);
      if ('why' in checked) return refused(checked.why);
      const found = await find(name, signal);
      if (!found.ok) return found;
      const held = hold(found.window, got.text);
      if ('ok' in held) return held;
      return {
        ok: true,
        prepared: {
          source,
          original: got.text,
          shown: checked.text,
          sequence: got.sequence,
          window: found.window,
          warnings: held,
          private: privately,
          session: began,
        },
      };
    },

    async run(prepared, signal) {
      const { source, original, window } = prepared;
      const app = programOf(window);
      if (signal.aborted) return refused('stopped');
      if (!deps.enabled()) return refused('off');
      if (prepared.private && (session !== prepared.session || !deps.isPrivate())) {
        return refused('session-ended');
      }
      const windows = await deps.windows.visible(signal);
      if (windows === null) return refused('no-windows');
      const now = windows.find((candidate) => candidate.id === window.id);
      // A handle that another program has now, and a tab that was switched since, are not the window that was asked about.
      if (now?.pid !== window.pid || now.app !== window.app || now.title !== window.title) {
        return refused('window-changed', { app });
      }
      const held = hold(now, original);
      if ('ok' in held) return held;
      if (source.kind === 'item') {
        const again = await read(source);
        if (!again.ok) return again;
        if (again.text !== original) return refused('no-item');
      } else if (deps.probe.sequence() !== prepared.sequence) {
        return refused('changed');
      }
      if (deps.windows.blocksInput(now)) return refused('elevated', { app });

      const note = (phase: TransferNote['phase'], ok?: boolean): boolean => {
        try {
          return deps.audit({
            phase,
            app,
            chars: original.length,
            ...(ok === undefined ? {} : { ok }),
            ...(prepared.private ? { private: true } : {}),
          });
        } catch {
          return false;
        }
      };
      if (!note('begin')) return refused('no-record');
      const failed = (reason: TransferRefusal): TransferRefused => {
        note('end', false);
        return refused(reason, { app });
      };
      if (!(await deps.windows.activate(now, signal))) {
        return failed(signal.aborted ? 'stopped' : 'not-activated');
      }
      let sequence = prepared.sequence;
      if (source.kind === 'item') {
        try {
          await deps.text.write(original);
        } catch {
          return failed('write-failed');
        }
        // Another program may have copied since the write: the keys go only for a clipboard that holds these words, at a number that did not change while they were read.
        const written = await readCurrentCopy(deps);
        if (!written.ok || withUnixLines(written.text) !== withUnixLines(original)) {
          return failed('moved');
        }
        sequence = written.sequence;
      }
      // What is in front is read again right before the keys: the waits above may have let a tab or a document change (a rule may name its title), or another window take the handle.
      const isAsked = (front: ProbedWindow): boolean =>
        front.id === window.id &&
        front.pid === window.pid &&
        front.app === window.app &&
        front.title === window.title &&
        front.titleCut === window.titleCut;
      const guard = (): boolean => {
        if (signal.aborted || !deps.enabled() || deps.probe.sequence() !== sequence) return false;
        const front = deps.windows.foregroundNow?.() ?? null;
        return front !== null && isAsked(front) && !('ok' in hold(front, original));
      };
      const outcome = await deps.pasteKeys(guard);
      if (outcome.status === 'failed') {
        if (outcome.reason !== 'interrupted') return failed(outcome.reason);
        return failed(signal.aborted ? 'stopped' : 'moved');
      }
      note('end', true);
      return { ok: true, app, chars: original.length, source };
    },

    endPrivateSession() {
      session += 1;
    },
  };
}

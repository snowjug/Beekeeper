/**
 * Pasting what was copied into a window of an app that the user names (TO-18): "paste what I copied into Notepad", "put clipboard item 2 into Word". A question with what would be pasted and where is asked first,
 * and nothing is touched before the yes. The current copy is not written again (Ctrl+V pastes it as it is); an item of the history is put on the clipboard and left there. The window is found by the exact name of
 * its program, held to `checkPasteTarget` and Guardian's rules at the question and again at the yes, and the keys are sent only while that window is in front and the clipboard holds what was agreed to.
 */
import { hasUnseen } from '@shared/guardian/text';
import { checkCopyText, type TextRefusal } from '@shared/hive/tools/clipboard/writing';
import {
  checkCopyFrom,
  checkPasteTarget,
  isBrowser,
  type PasteRefusal,
} from '@shared/hive/tools/clipboard/transfer';
import { sameProgram } from '@shared/hive/tools/windows/program';
import type { ProbedWindow } from '../../drive/windows';
import { readCurrentCopy, type CopyRefusal } from './currentCopy';
import { sameImage, type ClipboardHistory, type OwedCopy } from './history';
import type { ClipboardProbe, ClipboardText } from './ports';

export type TransferSource =
  | { kind: 'current' }
  | { kind: 'item'; number: number }
  /** An item of the history by its id, which a tool names it by. */
  | { kind: 'entry'; id: string }
  /** What is selected in a window: of the app that is named, or of the window that was in front when the bar was opened (null). */
  | { kind: 'selection'; from: string | null };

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
  /** No app was named to copy from, and there is no window that was in front to copy from. */
  | 'no-source'
  /** The window to copy from is a terminal or an editor with one, where Ctrl+C stops what runs. */
  | 'source-terminal'
  | 'source-left-alone'
  /** Ctrl+C was pressed and nothing was copied. */
  | 'nothing-selected'
  /** The only window of the app to paste into is the one that was copied from. */
  | 'same-window'
  /** The text holds characters that a person cannot see, so the question would not show what is pasted. */
  | 'hidden'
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
  /** The history item was put on the clipboard for the keys, and stays there. */
  put?: boolean;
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
  /** The note is of the selection that was copied from the program, not of a paste into it. */
  copy?: true;
  ok?: boolean;
  private?: true;
}

export interface TransferDeps {
  probe: ClipboardProbe;
  text: Pick<ClipboardText, 'read' | 'write'>;
  selfPid: number;
  history?: Pick<ClipboardHistory, 'textOf'> & Partial<Pick<ClipboardHistory, 'hush' | 'disown'>>;
  windows: TransferWindows;
  /** Ctrl+V, sent only when `guard` says yes right before it. */
  pasteKeys: (guard: () => boolean) => Promise<PasteOutcome>;
  /** Ctrl+C, sent only when `guard` says yes right before it. */
  copyKeys: (guard: () => boolean) => Promise<PasteOutcome>;
  /** Holds the bar open while another window is in front, and gives it the keys back when it is let go. */
  holdBar?: () => () => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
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
  /** The program that the selection was copied from. */
  from?: string;
  warnings: readonly string[];
  private: boolean;
  session: number;
}

export interface Transferred {
  ok: true;
  app: string;
  chars: number;
  source: TransferSource;
  /** The program that the selection was copied from. */
  from?: string;
}

export interface ClipboardTransfer {
  unavailable(): 'off' | null;
  /** The window in front is noted for "the selected text", right before the bar takes the keys. */
  noteForeground(): void;
  prepare(
    app: string,
    source: TransferSource,
    signal: AbortSignal,
  ): Promise<{ ok: true; prepared: PreparedTransfer } | TransferRefused>;
  /**
   * A task that asked says whether its leave holds (`allowed`, asked at every step and right before the keys, as it may be taken back while this runs: the bar's paste asks no permission of its own, the
   * person says yes to what they see) and whether it is private by now (`privately`: each note is made without words once it is).
   */
  run(
    prepared: PreparedTransfer,
    signal: AbortSignal,
    task?: { allowed: () => boolean; privately: () => boolean },
  ): Promise<Transferred | TransferRefused>;
  endPrivateSession(): void;
}

export const BROWSER_WARNING =
  'If the cursor is in the address bar of the browser, the text goes to its search suggestions.';

/** A program as it is said to the user: the name of its file, without ".exe". */
export const programOf = (window: ProbedWindow): string =>
  (window.app ?? '').replace(/\.exe$/i, '');

/** Windows writes a line break as two characters; what is read back of a copy may have either. */
const withUnixLines = (text: string): string => text.replace(/\r\n/g, '\n');

/** The same window of the same program with the same title: not a tab that was switched since, nor a handle that another program has now. */
const isSame = (a: ProbedWindow, b: ProbedWindow): boolean =>
  a.id === b.id &&
  a.pid === b.pid &&
  a.app === b.app &&
  a.title === b.title &&
  a.titleCut === b.titleCut;

/** How long the window that was in front when the bar was opened is "this window". */
const NOTED_MS = 10 * 60 * 1000;
/** How long a program has to answer Ctrl+C, how often the clipboard is looked at meanwhile, and how long it is then given to finish writing. */
const COPY_WAIT_MS = 1500;
const COPY_POLL_MS = 50;
const COPY_SETTLE_MS = 100;
/** Some programs put their own focus back a moment after their window comes to the front, and keys sent at once are lost (AutoHotkey waits as long after it brings a window forward). */
const ACTIVATE_SETTLE_MS = 100;
/** How long after Ctrl+C the copy of a program may still land: what the history of the clipboard is told when a private session ends. */
const LATE_COPY_MS = 5_000;
/** How long a program that is busy may take to answer Ctrl+C: what it copies within that time, after a private session has ended, is not recorded. */
const OWED_COPY_MS = 10 * 60 * 1000;

/** The words that are to go: of the clipboard or of an item, or copied from the selection of a window. */
type Taken = { ok: true; text: string; sequence: number | null; window?: ProbedWindow };

/** What a request was made in: whether a private session was on, and which one (counted by their ends). */
type Asked = { private: boolean; session: number };

const refused = (
  reason: TransferRefusal,
  more: { detail?: string; app?: string } = {},
): TransferRefused => ({ ok: false, reason, ...more });

export function createClipboardTransfer(deps: TransferDeps): ClipboardTransfer {
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  /** Which private session is on, counted by their ends. */
  let session = 0;
  /** When Ctrl+C was last pressed. */
  let pressed = -Infinity;
  /** The copies that Ctrl+C asked for and that are not settled, one for each time it was pressed: a later answer settles only its own. */
  let owed: OwedCopy[] = [];
  /** The window that was in front when the bar was last opened, for "the selected text" with no app named. */
  let noted: { window: ProbedWindow; at: number } | null = null;

  async function read(
    source: TransferSource,
  ): Promise<{ ok: true; text: string; sequence: number | null } | TransferRefused> {
    if (source.kind === 'current') return await readCurrentCopy(deps);
    if (source.kind === 'selection') return refused('no-source');
    const found = deps.history?.textOf(
      source.kind === 'item' ? { number: source.number } : { id: source.id },
    );
    if (found === undefined) return refused('history-off');
    if (found.ok) return { ok: true, text: found.value, sequence: null };
    if (found.reason === 'off') return refused('history-off');
    if (found.reason === 'private') return refused('private');
    return refused(found.reason === 'stale' ? 'stale' : 'no-item');
  }

  /** The window on top of those of the app that is named, other than `except`. */
  async function find(
    name: string,
    signal: AbortSignal,
    except?: string,
  ): Promise<{ ok: true; window: ProbedWindow } | TransferRefused> {
    const wanted = [name, ...deps.programsOfName(name)];
    const isWanted = (app: string | null): boolean =>
      wanted.some((program) => sameProgram(program, app));
    const windows = await deps.windows.visible(signal);
    if (windows === null) return refused('no-windows');
    const ofApp = windows.filter((candidate) => isWanted(candidate.app));
    const window = ofApp.find((candidate) => candidate.id !== except);
    if (window !== undefined) return { ok: true, window };
    if (ofApp.length > 0) return refused('same-window', { app: name });
    const away = await deps.windows.notShown?.(signal, (app) => isWanted(app));
    return refused(
      away !== undefined && away !== null && away.length > 0 ? 'minimized' : 'not-open',
      { app: name },
    );
  }

  /** The window that was in front when the bar was opened, as it is now; null when there is none, or it is gone, or that was long ago. */
  async function thisWindow(signal: AbortSignal): Promise<ProbedWindow | null> {
    const before = noted;
    if (before === null || now() - before.at > NOTED_MS) return null;
    const windows = await deps.windows.visible(signal);
    return (
      windows?.find(
        (one) =>
          one.id === before.window.id &&
          one.pid === before.window.pid &&
          one.app === before.window.app,
      ) ?? null
    );
  }

  /** Why Ctrl+C is not pressed in the window, or null. */
  function mayCopyFrom(window: ProbedWindow): TransferRefused | null {
    const app = programOf(window);
    const why = checkCopyFrom({
      app: window.app,
      windowClass: deps.windows.classOf(window),
      own: window.own,
    });
    if (why !== null) {
      return refused(why === 'terminal' ? 'source-terminal' : 'source-left-alone', { app });
    }
    const verdict = deps.mayPaste(window);
    return verdict.allowed ? null : refused('denied', { detail: verdict.message, app });
  }

  /** A private session ended since the request was made, the one that it was made in or one that began after: nothing that it asked is used any more. */
  const over = (asked: Asked): boolean =>
    session !== asked.session || (asked.private && !deps.isPrivate());

  /** False is that the log could not be written. A note of a request that was private at any time has no words. */
  function log(note: TransferNote, asked: Asked): boolean {
    const privately = asked.private || deps.isPrivate() || session !== asked.session;
    try {
      return deps.audit(privately ? { ...note, private: true } : note);
    } catch {
      return false;
    }
  }

  /** What is selected in the window, copied there with Ctrl+C: only the copy of that program, made then, and only when it may be read. */
  async function copyFrom(
    window: ProbedWindow,
    signal: AbortSignal,
    asked: Asked,
  ): Promise<{ ok: true; text: string; sequence: number } | TransferRefused> {
    const app = programOf(window);
    // The module of the clipboard is loaded at its first question, which it cannot answer yet: it is loaded before the changes are counted.
    await deps.probe.ready?.();
    if (signal.aborted) return refused('stopped');
    const release = deps.holdBar?.();
    try {
      if (!(await deps.windows.activate(window, signal))) {
        return refused(signal.aborted ? 'stopped' : 'not-activated', { app });
      }
      await sleep(ACTIVATE_SETTLE_MS);
      // Null in a session in which nothing was copied yet (Windows says 0 then): the copy of these keys is the first change.
      const before = deps.probe.sequence();
      pressed = now();
      let mine: OwedCopy | null = null;
      const outcome = await deps.copyKeys(() => {
        const front = deps.windows.foregroundNow?.() ?? null;
        const go =
          !signal.aborted &&
          !over(asked) &&
          deps.enabled() &&
          front !== null &&
          isSame(front, window) &&
          mayCopyFrom(front) === null;
        // The keys follow a yes at once: from then on the program owes the copy.
        if (go) {
          const until = now() + OWED_COPY_MS;
          mine = { pid: window.pid, app: window.app, before, until };
          owed = [...owed.filter((copy) => copy.until > now()), mine];
        }
        return go;
      });
      if (outcome.status === 'failed') {
        if (outcome.reason !== 'interrupted') return refused(outcome.reason, { app });
        if (signal.aborted) return refused('stopped');
        return over(asked) ? refused('session-ended') : refused('moved', { app });
      }
      // The program answers the keys in its own time.
      for (let waited = 0; deps.probe.sequence() === before; waited += COPY_POLL_MS) {
        if (signal.aborted) return refused('stopped');
        if (over(asked)) return refused('session-ended');
        if (waited >= COPY_WAIT_MS) return refused('nothing-selected', { app });
        await sleep(COPY_POLL_MS);
      }
      await sleep(COPY_SETTLE_MS);
      // A stop, or the end of a private session, while the copy was waited for: it is not read.
      if (signal.aborted) return refused('stopped');
      if (over(asked)) return refused('session-ended');
      const copy = await readCurrentCopy(deps);
      if (!copy.ok) return refused(copy.reason, { app });
      // The copy that came is the one of the program that Ctrl+C was pressed in.
      const owner = deps.probe.owner();
      const itsOwn =
        owner !== null &&
        (owner.pid === window.pid || (window.app !== null && sameImage(window.app, owner.app)));
      if (!itsOwn) return refused('moved', { app });
      // A copy of a private request stays owed until its deadline: another window of the process may have written this one. A plain one is settled by the process of the window.
      const privately = asked.private || deps.isPrivate() || session !== asked.session;
      if (!privately && owner.pid === window.pid) owed = owed.filter((one) => one !== mine);
      return copy;
    } finally {
      release?.();
    }
  }

  /** What is selected in the window of the app that is named, or in the one that was in front when the bar was opened. */
  async function selection(
    from: string | null,
    signal: AbortSignal,
    asked: Asked,
  ): Promise<{ ok: true; text: string; sequence: number; window: ProbedWindow } | TransferRefused> {
    let window: ProbedWindow;
    if (from === null) {
      const found = await thisWindow(signal);
      if (found === null) return refused('no-source');
      window = found;
    } else {
      const found = await find(from, signal);
      if (!found.ok) return found;
      window = found.window;
    }
    const app = programOf(window);
    const held = mayCopyFrom(window);
    if (held !== null) return held;
    if (deps.windows.blocksInput(window)) return refused('elevated', { app });
    if (!log({ phase: 'begin', app, chars: 0, copy: true }, asked)) return refused('no-record');
    const taken = await copyFrom(window, signal, asked);
    const chars = taken.ok ? taken.text.length : 0;
    log({ phase: 'end', app, chars, copy: true, ok: taken.ok }, asked);
    return taken.ok ? { ...taken, window } : taken;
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

    noteForeground() {
      noted = null;
      if (!deps.enabled()) return;
      try {
        const front = deps.windows.foregroundNow?.() ?? null;
        if (front !== null && !front.own) noted = { window: front, at: now() };
      } catch {
        noted = null;
      }
    },

    async prepare(name, source, signal) {
      if (!deps.enabled()) return refused('off');
      const asked: Asked = { private: deps.isPrivate(), session };
      const got: Taken | TransferRefused =
        source.kind === 'selection'
          ? await selection(source.from, signal, asked)
          : await read(source);
      if (!got.ok) return got;
      const checked = checkCopyText(got.text);
      if ('why' in checked) return refused(checked.why);
      // Ctrl+V pastes the characters as they are: a mark that turns the text round or a control character would not be in the question.
      if (hasUnseen(got.text)) return refused('hidden');
      const copiedIn = got.window;
      const found = await find(name, signal, copiedIn?.id);
      if (!found.ok) return found;
      const held = hold(found.window, got.text);
      if ('ok' in held) return held;
      // Stopped, or a private session ended, while the copy was made and the window was looked for: nothing is asked then.
      if (signal.aborted) return refused('stopped');
      if (over(asked)) return refused('session-ended');
      return {
        ok: true,
        prepared: {
          source,
          original: got.text,
          shown: checked.text,
          sequence: got.sequence,
          window: found.window,
          ...(copiedIn === undefined ? {} : { from: programOf(copiedIn) }),
          warnings: held,
          private: asked.private || deps.isPrivate(),
          session: asked.session,
        },
      };
    },

    async run(prepared, signal, task) {
      const { source, original, window } = prepared;
      const app = programOf(window);
      if (signal.aborted) return refused('stopped');
      if (!deps.enabled()) return refused('off');
      const forbidden = (): boolean => task?.allowed() === false;
      if (forbidden()) return refused('denied', { app });
      // A private session that ended (or another that began since) drops what was asked in it, at the yes and right before the keys.
      const sessionOver = (): boolean =>
        prepared.private && (session !== prepared.session || !deps.isPrivate());
      if (sessionOver()) return refused('session-ended');
      const windows = await deps.windows.visible(signal);
      if (windows === null) return refused('no-windows');
      const current = windows.find((candidate) => candidate.id === window.id);
      // A handle that another program has now, and a tab that was switched since, are not the window that was asked about.
      if (current === undefined || !isSame(current, window)) {
        return refused('window-changed', { app });
      }
      const held = hold(current, original);
      if ('ok' in held) return held;
      // An item of the history is put on the clipboard for the keys; a copy or a selection is there already.
      const isItem = source.kind === 'item' || source.kind === 'entry';
      if (isItem) {
        const again = await read(source);
        if (!again.ok) return again;
        if (again.text !== original) return refused('no-item');
      } else if (deps.probe.sequence() !== prepared.sequence) {
        return refused('changed');
      }
      if (deps.windows.blocksInput(current)) return refused('elevated', { app });

      const note = (phase: TransferNote['phase'], ok?: boolean): boolean => {
        try {
          return deps.audit({
            phase,
            app,
            chars: original.length,
            ...(ok === undefined ? {} : { ok }),
            ...(prepared.private || task?.privately() === true ? { private: true } : {}),
          });
        } catch {
          return false;
        }
      };
      if (!note('begin')) return refused('no-record');
      /** Whether the history item was put on the clipboard for the keys: it stays there when they are not sent. */
      let put = false;
      const failed = (reason: TransferRefusal): TransferRefused => {
        note('end', false);
        return { ...refused(reason, { app }), ...(put ? { put } : {}) };
      };
      if (!(await deps.windows.activate(current, signal))) {
        return failed(signal.aborted ? 'stopped' : 'not-activated');
      }
      await sleep(ACTIVATE_SETTLE_MS);
      const isAsked = (front: ProbedWindow): boolean =>
        front.id === window.id &&
        front.pid === window.pid &&
        front.app === window.app &&
        front.title === window.title &&
        front.titleCut === window.titleCut;
      // Why nothing more is done, or null. What is in front is read again each time: the waits may have let a tab or a document change (a rule may name its title), another window take the handle, the
      // person say stop or the private session end.
      const halted = (): TransferRefused | null => {
        if (signal.aborted) return refused('stopped', { app });
        if (forbidden()) return refused('denied', { app });
        if (sessionOver()) return refused('session-ended', { app });
        if (!deps.enabled()) return refused('off', { app });
        const front = deps.windows.foregroundNow?.() ?? null;
        if (front === null || !isAsked(front)) return refused('moved', { app });
        const still = hold(front, original);
        return 'ok' in still ? still : null;
      };
      let sequence = prepared.sequence;
      if (isItem) {
        // The clipboard is not written for a paste that is not to be made, nor with an item that was deleted while the window came forward.
        const again = await read(source);
        if (!again.ok) return failed(again.reason);
        if (again.text !== original) return failed('no-item');
        const why = halted();
        if (why !== null) {
          note('end', false);
          return why;
        }
        try {
          await deps.text.write(original);
        } catch {
          return failed('write-failed');
        }
        put = true;
        // Another program may have copied since the write: the keys go only for a clipboard that holds these words, at a number that did not change while they were read.
        const written = await readCurrentCopy(deps);
        if (!written.ok || withUnixLines(written.text) !== withUnixLines(original)) {
          return failed('moved');
        }
        sequence = written.sequence;
      }
      // Asked once more right before the keys.
      const guard = (): boolean => deps.probe.sequence() === sequence && halted() === null;
      const outcome = await deps.pasteKeys(guard);
      if (outcome.status === 'failed') {
        if (outcome.reason !== 'interrupted') return failed(outcome.reason);
        if (signal.aborted) return failed('stopped');
        if (forbidden()) return failed('denied');
        return failed(sessionOver() ? 'session-ended' : 'moved');
      }
      note('end', true);
      return {
        ok: true,
        app,
        chars: original.length,
        source,
        ...(prepared.from === undefined ? {} : { from: prepared.from }),
      };
    },

    endPrivateSession() {
      session += 1;
      // A copy that was asked for a moment ago may land only now, when the history records again: it records nothing for a while, and never a copy that is still owed.
      if (now() - pressed < LATE_COPY_MS) deps.history?.hush?.(LATE_COPY_MS);
      for (const copy of owed) deps.history?.disown?.(copy);
      owed = [];
    },
  };
}

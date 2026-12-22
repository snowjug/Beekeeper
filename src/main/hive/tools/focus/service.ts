/**
 * Focus mode (TO-16): a time that ends by itself, the notices of Beekeeper that arrive by themselves held back while it lasts, and the windows of the programs that were named kept minimized. It is the one
 * place that decides when focus begins and ends, for the bar, the tray, the chip, the settings page and the emergency stop, so that no way in can leave a rule out.
 *
 * Focus keeps no file: it is in memory, quitting ends it, and there is nothing to put back at the next start (a window that was minimized stays minimized, and the person brings it back). It does not switch
 * Windows' own Do Not Disturb on: there is no supported way to, and the words that tell of focus say so.
 *
 * The time is looked at every two seconds by a tick that waits for nothing, so that what keeps the windows (which asks Windows, and may be slow or stuck) can never keep focus from ending: the end is checked against
 * the clock of the PC, which goes on while it sleeps, and against a clock that only goes forward, which does not jump when the time is set back; focus ends when either says that the time is up. The switch and
 * read-only mode are looked at at every tick and when the settings change. Ending is never held back by either.
 *
 * A stop (the Stop buttons, a spoken stop, the double Escape of the screen) stops what focus does on its own, the keeping of the windows, and leaves the rest of the focus as it is: the person did not say that they
 * were done. Esc is not a stop of focus (it closes the bar). Focus that was on while a private session was on says nothing to the PC and leaves nothing in the audit log.
 */
import { failureForLog } from '@shared/failure';
import {
  clampFocusMs,
  DEFAULT_FOCUS_MS,
  MAX_FOCUS_MS,
  MIN_FOCUS_MS,
  pickablePrograms,
} from '@shared/hive/tools/focus/model';
import type { FocusKeeping, FocusProgramsListing } from '@shared/hive/tools/focus/ipc';
import { silentLogger, type Logger } from '@shared/logger';
import type { Hold, Notifier, Released } from '../../../notifier';
import type { MayTouch, WindowArranger, WindowKeeper } from '../windows/service';
import { endedWords, oneMinuteLeftWords, type EndReason } from './notices';

export type { EndReason } from './notices';

/** How often focus looks at the time, the switch and the windows. */
export const TICK_MS = 2_000;
const MINUTE = 60_000;
/** The last minute is told of when the focus is longer than this. */
const WARN_ONLY_ABOVE_MS = 2 * MINUTE;
/** How far the end that was told may be from the end that is before it is told again: a clock that is set moves it by more, and two reads of the clocks a moment apart by less. */
const END_SHIFT_MS = 1_000;

export interface FocusPolicy {
  /** The switch of Settings > Tools. */
  enabled: boolean;
  /** Read-only mode: focus does not begin, and one that is on ends. */
  readOnly: boolean;
  /** The programs whose windows are kept minimized, as the settings hold them now. */
  apps: readonly string[];
}

export type FocusRefusal = 'off' | 'read-only';

/**
 * What is kept out of the way: nothing (no program is named), the arranging of windows is not there, it is being done, the arranging of windows is off, the windows cannot be looked at now, or a stop ended the
 * keeping.
 */
export type Keeping = FocusKeeping;

export interface ActiveFocus {
  active: true;
  startedAt: number;
  endsAt: number;
  apps: readonly string[];
  keeping: Keeping;
}

export type FocusStatus = { active: false } | ActiveFocus;

export interface Ended {
  reason: EndReason;
  /** How long it ran, never more than it was meant to run. */
  ranMs: number;
  /** The notices of Beekeeper that were held back while it lasted. */
  held: Released;
  /** A private session was on while focus was: nothing is made of it for the PC to keep. */
  private: boolean;
}

export type StartOutcome =
  | { ok: true; status: ActiveFocus; restarted: boolean }
  | { ok: false; reason: FocusRefusal | 'short' | 'long' };

export type ExtendOutcome =
  | { ok: true; status: ActiveFocus }
  | { ok: false; reason: FocusRefusal | 'short' | 'long' | 'not-on' };

export interface FocusDeps {
  /** Asked again at every look, so that a switch takes effect at once. */
  policy: () => FocusPolicy;
  /** The clock of the PC (it goes on while the PC sleeps, and may be set back). */
  now: () => number;
  /** A clock that only goes forward (it does not jump when the time is set). Default: `performance.now`. */
  monotonic?: () => number;
  /** Runs something after a time, and gives the way to take it back. */
  schedule: (run: () => void, ms: number) => () => void;
  notifier: Pick<Notifier, 'notify' | 'hold'>;
  /** The arranging of windows, where there is one: it keeps windows out of the way, says whether it is off, and tells which programs have a window. */
  windows?: Pick<WindowArranger, 'keeper' | 'snapshot' | 'unavailable'>;
  /** Whether a private session is on: focus that was on while it was makes no notice of the PC. Default: never. */
  isPrivate?: () => boolean;
  logger?: Logger;
}

export interface Focus {
  /** Why focus cannot begin now, or null. */
  unavailable(): FocusRefusal | null;
  /**
   * Begins focus, or begins it again from now when it is on. The programs that it keeps minimized are the ones that the settings name now, or `apps` instead, when whoever starts it was asked about just those (a
   * task of the Queen: none while arranging windows is off, so that switching it on later minimizes nothing that was not asked about). A task's focus carries `mayTouch`, what Guardian's rules for apps let it
   * minimize.
   */
  start(request: {
    durationMs?: number;
    apps?: readonly string[];
    mayTouch?: MayTouch;
  }): StartOutcome;
  /** Puts the end of focus that is on later by this much. */
  extend(extraMs: number): ExtendOutcome;
  /** Ends focus, whoever asks and whatever the switch and the mode say. Null when it was not on. */
  end(reason: 'user' | 'stop'): Ended | null;
  /**
   * A stop: the keeping of the windows ends, and the rest of the focus goes on. Says whether there was keeping to end (and, for a focus that was on while a private session was on, says no, so that the stop
   * has nothing to write down of it).
   */
  stopKeeping(): boolean;
  status(): FocusStatus;
  /** The programs that have a window, for the picker of Settings: it only looks, whatever the switch of focus and read-only mode say. */
  programs(signal: AbortSignal): Promise<FocusProgramsListing>;
  /** Told of every change of status: a start, an extension, a change of what is kept, an end. */
  onChange(listener: (status: FocusStatus) => void): () => void;
  /** Told of every end, with what it knew. */
  onEnded(listener: (ended: Ended) => void): () => void;
  /** The switch, the mode or the private session may have turned: focus that is not allowed any more ends now. */
  refresh(): void;
  /** The app is quitting: ends focus, with no notice. */
  dispose(): void;
}

interface Session {
  startedAt: number;
  /** The end by the clock of the PC. */
  endsAt: number;
  /** The same moment by the clock that only goes forward. */
  monoStart: number;
  monoEnd: number;
  apps: readonly string[];
  keeping: Keeping;
  keeper: WindowKeeper | undefined;
  /** Ended when the session is: what is under way for it is ended with it. */
  control: AbortController;
  /** Ended when the keeping is: the rest of the session goes on. */
  keeperControl: AbortController;
  /** A look at the windows is under way: no other is begun, and the time is looked at all the same. */
  busy: boolean;
  cancelLook: (() => void) | null;
  warned: boolean;
  /** A private session was on at some time while the session was: it says nothing to the PC. */
  private: boolean;
}

export function createFocus(deps: FocusDeps): Focus {
  const logger = deps.logger ?? silentLogger;
  const monotonic = deps.monotonic ?? ((): number => performance.now());
  const changeListeners = new Set<(status: FocusStatus) => void>();
  const endListeners = new Set<(ended: Ended) => void>();
  let session: Session | null = null;
  let hold: Hold | null = null;
  /** The end that was last told to the listeners: a countdown that is shown counts down to it, so it is told again when the end moves. */
  let toldEnd: number | null = null;

  const refusal = (): FocusRefusal | null => {
    const policy = deps.policy();
    if (!policy.enabled) return 'off';
    return policy.readOnly ? 'read-only' : null;
  };

  /** What is left by the clock that says that less is left: the time is up when either says so. */
  const remaining = (mine: Session): number =>
    Math.min(mine.endsAt - deps.now(), mine.monoEnd - monotonic());

  /** The end as the clock of the PC reads it now: it holds when the time has been set back. */
  const statusOf = (mine: Session): ActiveFocus => ({
    active: true,
    startedAt: mine.startedAt,
    endsAt: deps.now() + Math.max(0, remaining(mine)),
    apps: [...mine.apps],
    keeping: mine.keeping,
  });

  function status(): FocusStatus {
    return session === null ? { active: false } : statusOf(session);
  }

  function emit(): void {
    const now = status();
    toldEnd = now.active ? now.endsAt : null;
    for (const listener of changeListeners) {
      try {
        listener(now);
      } catch (error) {
        logger.warn('A listener of focus failed', failureForLog(error));
      }
    }
  }

  /** A private session that is on, or was on, makes the whole focus private: it is told of at every look and at every change. */
  function notePrivate(mine: Session): void {
    if (!mine.private && deps.isPrivate?.() === true) mine.private = true;
  }

  /** Ends what is under way for a session and what is waiting for it. */
  function wind(mine: Session): void {
    mine.control.abort();
    mine.keeperControl.abort();
    mine.keeper?.end();
    mine.cancelLook?.();
    mine.cancelLook = null;
  }

  function look(mine: Session, ms: number): void {
    mine.cancelLook = deps.schedule(() => {
      tick(mine);
    }, ms);
  }

  function finish(reason: EndReason): Ended | null {
    const mine = session;
    if (mine === null) return null;
    // Before anything is told, the session is over: nothing that is under way for it can change what is on record.
    session = null;
    notePrivate(mine);
    wind(mine);
    const held = hold?.release() ?? { count: 0 };
    hold = null;
    const planned = mine.endsAt - mine.startedAt;
    const lasted = Math.max(deps.now() - mine.startedAt, monotonic() - mine.monoStart);
    const ended: Ended = {
      reason,
      ranMs: Math.max(0, Math.min(planned, lasted)),
      held,
      private: mine.private,
    };
    const words = endedWords({ reason, ranMs: ended.ranMs, held: held.count });
    if (words !== null && !mine.private) deps.notifier.notify({ ...words, kind: 'own' });
    emit();
    for (const listener of endListeners) {
      try {
        listener(ended);
      } catch (error) {
        logger.warn('A listener of the end of focus failed', failureForLog(error));
      }
    }
    return ended;
  }

  /** The keeping of the windows, one look at a time: it asks Windows, and nothing waits for it. */
  async function keep(mine: Session, keeper: WindowKeeper): Promise<void> {
    const outcome = await keeper.tick(mine.keeperControl.signal).catch((error: unknown) => {
      logger.warn('A look at the windows of focus failed', failureForLog(error));
      return null;
    });
    mine.busy = false;
    // It may have ended, or been stopped, while the windows were looked at.
    if (session !== mine || mine.keeping === 'stopped') return;
    if (outcome === null) return;
    const keeping: Keeping = outcome.ok
      ? 'keeping'
      : outcome.reason === 'off'
        ? 'windows-off'
        : outcome.reason === 'cannot-look'
          ? 'cannot-look'
          : mine.keeping;
    if (keeping !== mine.keeping) {
      mine.keeping = keeping;
      emit();
    }
    if (!outcome.ok && outcome.reason === 'read-only') finish('read-only');
  }

  /** One look at the time and the settings. It waits for nothing: what keeps the windows is begun, and goes on by itself. */
  function tick(mine: Session): void {
    mine.cancelLook = null;
    if (session !== mine) return;
    notePrivate(mine);
    const refused = refusal();
    if (refused !== null) {
      finish(refused);
      return;
    }
    const left = remaining(mine);
    if (left <= 0) {
      finish('timer');
      return;
    }
    if (!mine.warned && mine.endsAt - mine.startedAt > WARN_ONLY_ABOVE_MS && left <= MINUTE) {
      mine.warned = true;
      if (!mine.private) deps.notifier.notify({ ...oneMinuteLeftWords(), kind: 'own' });
    }
    // The end as the clock of the PC reads it moves when that clock is set back or forward: what was told of it is told again, so that a countdown that is shown does not count down to an end that is not.
    if (toldEnd !== null && Math.abs(statusOf(mine).endsAt - toldEnd) > END_SHIFT_MS) emit();
    if (mine.keeper !== undefined && mine.keeping !== 'stopped' && !mine.busy) {
      mine.busy = true;
      void keep(mine, mine.keeper);
    }
    look(mine, TICK_MS);
  }

  /** What is kept out of the way as a focus begins: what the arranging of windows says now, so that the card that answers the start does not say that a program is kept minimized while arranging windows is off (it is, by default). */
  function startingKeeping(apps: readonly string[], keeper: WindowKeeper | undefined): Keeping {
    if (apps.length === 0) return 'none';
    if (keeper === undefined) return 'unavailable';
    return deps.windows?.unavailable() === null ? 'keeping' : 'windows-off';
  }

  function start(request: {
    durationMs?: number;
    apps?: readonly string[];
    mayTouch?: MayTouch;
  }): StartOutcome {
    const refused = refusal();
    if (refused !== null) return { ok: false, reason: refused };
    const length = clampFocusMs(request.durationMs ?? DEFAULT_FOCUS_MS);
    if (!length.ok) return { ok: false, reason: length.reason };
    const before = session;
    if (before !== null) wind(before);
    // What was held before a start that begins it again is still held: it is one focus to the person.
    else hold = deps.notifier.hold();
    const apps = [...(request.apps ?? deps.policy().apps)];
    const keeper =
      apps.length > 0 && deps.windows !== undefined
        ? deps.windows.keeper(apps, request.mayTouch)
        : undefined;
    const now = deps.now();
    const mono = monotonic();
    const mine: Session = {
      startedAt: now,
      endsAt: now + length.ms,
      monoStart: mono,
      monoEnd: mono + length.ms,
      apps,
      keeping: startingKeeping(apps, keeper),
      keeper,
      control: new AbortController(),
      keeperControl: new AbortController(),
      busy: false,
      cancelLook: null,
      warned: false,
      // A focus that begins again in a private session is private; one that was private stays so.
      private: before?.private === true,
    };
    notePrivate(mine);
    session = mine;
    look(mine, 0);
    emit();
    return { ok: true, status: statusOf(mine), restarted: before !== null };
  }

  function extend(extraMs: number): ExtendOutcome {
    const refused = refusal();
    if (refused !== null) return { ok: false, reason: refused };
    const mine = session;
    if (mine === null) return { ok: false, reason: 'not-on' };
    if (!Number.isFinite(extraMs) || extraMs < MIN_FOCUS_MS) return { ok: false, reason: 'short' };
    if (mine.endsAt + extraMs - mine.startedAt > MAX_FOCUS_MS) return { ok: false, reason: 'long' };
    mine.endsAt += extraMs;
    mine.monoEnd += extraMs;
    if (remaining(mine) > MINUTE) mine.warned = false;
    emit();
    return { ok: true, status: statusOf(mine) };
  }

  function stopKeeping(): boolean {
    const mine = session;
    if (mine === null || mine.keeper === undefined || mine.keeping === 'stopped') return false;
    notePrivate(mine);
    // A stop that finds nothing being kept (arranging windows is off, the windows cannot be looked at) ends the keeping all the same, so that turning arranging windows on does not bring it back, but has nothing to count.
    const wasKeeping = mine.keeping === 'keeping';
    mine.keeperControl.abort();
    mine.keeper.end();
    mine.keeping = 'stopped';
    emit();
    return wasKeeping && !mine.private;
  }

  async function programs(signal: AbortSignal): Promise<FocusProgramsListing> {
    if (deps.windows === undefined) return { ok: false, reason: 'unavailable' };
    const looked = await deps.windows.snapshot(signal);
    if (!looked.ok) {
      return {
        ok: false,
        reason:
          looked.reason === 'off' || looked.reason === 'read-only' ? 'windows-off' : looked.reason,
      };
    }
    return { ok: true, programs: pickablePrograms(looked.windows.map((window) => window.app)) };
  }

  return {
    unavailable: refusal,
    start,
    extend,
    end: (reason) => finish(reason),
    stopKeeping,
    status,
    programs,
    onChange(listener) {
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
      };
    },
    onEnded(listener) {
      endListeners.add(listener);
      return () => {
        endListeners.delete(listener);
      };
    },
    refresh() {
      const mine = session;
      if (mine !== null) notePrivate(mine);
      const refused = refusal();
      if (refused !== null) finish(refused);
    },
    dispose() {
      finish('quit');
    },
  };
}

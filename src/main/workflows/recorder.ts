/**
 * Watches what the user does while a recording is on (LE-01, LE-02), and says it as the calls of tools that a workflow can hold: the programs that they open (programs that had a window when it began are
 * not noted), in the order in which they were first seen, and then what changed of the volume, the brightness and dark mode between the start and the end. It keeps the names of programs in memory and no
 * title, text or picture; nothing of it is written anywhere.
 */
import { failureForLog } from '@shared/failure';
import { RECORDING_LIMITS, type RecordingView } from '@shared/hive/workflowRecording';
import type { Logger } from '@shared/logger';
import type { RecordedCall } from '../hive/workflows/collect';
import type { ClearTimer, SetTimer } from '../services/timers';
import { opensProgram, type SeenWindow } from './triggerWatch';

export interface SeenSettings {
  readonly volume: { readonly percent: number; readonly muted: boolean } | null;
  /** Null on a PC whose screen brightness Windows cannot set. */
  readonly brightness: number | null;
  readonly theme: 'dark' | 'light' | null;
}

export interface RecorderPorts {
  /** The windows on screen now, or null when they cannot be told. */
  windows: () => Promise<readonly SeenWindow[] | null>;
  /** The windows that are minimised, hidden (one in the tray) or on another desktop now, or null when they cannot be told. */
  putAway: () => Promise<readonly { readonly id: string }[] | null>;
  settings: () => Promise<SeenSettings>;
  /** The name of the installed app that starts this program, or null when none does. */
  appName: (program: string) => Promise<string | null>;
}

export interface RecorderDeps {
  ports: RecorderPorts;
  now: () => number;
  setTimer: SetTimer;
  clearTimer: ClearTimer;
  logger: Logger;
  /** What the page is told of the recording changed. */
  changed: () => void;
  /** The recording ended by itself, after `RECORDING_LIMITS.ms`. */
  timedOut: () => void;
}

/** Programs of Windows that show windows of their own and are no app that is opened. */
const NOT_APPS: ReadonlySet<string> = new Set([
  'applicationframehost.exe',
  'consent.exe',
  'lockapp.exe',
  'searchapp.exe',
  'searchhost.exe',
  'shellexperiencehost.exe',
  'startmenuexperiencehost.exe',
  'systemsettings.exe',
  'textinputhost.exe',
]);

interface Session {
  readonly since: number;
  state: 'recording' | 'ended';
  /** The windows that have been seen, and the programs that had one when the recording began. */
  readonly seen: Set<string>;
  readonly open: ReadonlySet<string>;
  readonly programs: string[];
  readonly before: SeenSettings;
  after: SeenSettings | null;
  look: unknown;
  limit: unknown;
  /** The end, under way or done. */
  ending: Promise<void> | null;
}

export class WorkflowRecorder {
  private session: Session | null = null;
  /** Goes up at each start and discard: a start that was overtaken makes no recording. */
  private turn = 0;

  constructor(private readonly deps: RecorderDeps) {}

  view(): RecordingView | null {
    const { session } = this;
    if (session === null) return null;
    return { state: session.state, since: session.since, apps: session.programs.length };
  }

  /** Begins to watch, in the place of a recording that waits. False when the windows or the settings cannot be read. */
  async start(): Promise<boolean> {
    this.discard();
    const turn = this.turn;
    // Once it is thrown away, as when workflows are switched off meanwhile, nothing more of the PC is read.
    const thrownAway = (): boolean => turn !== this.turn;
    try {
      const windows = await this.deps.ports.windows();
      if (windows === null || thrownAway()) return false;
      // A window that was put away is not one that is opened when it comes back.
      const away = await this.deps.ports.putAway();
      if (away === null || thrownAway()) return false;
      const before = await this.deps.ports.settings();
      if (thrownAway()) return false;
      const session: Session = {
        since: this.deps.now(),
        state: 'recording',
        seen: new Set([...windows, ...away].map((window) => window.id)),
        open: new Set(windows.flatMap((window) => (opensProgram(window) ? [window.app] : []))),
        programs: [],
        before,
        after: null,
        look: null,
        limit: null,
        ending: null,
      };
      this.session = session;
      session.limit = this.deps.setTimer(() => {
        session.limit = null;
        void this.end(session).then(() => {
          if (this.session === session) this.deps.timedOut();
        });
      }, RECORDING_LIMITS.ms);
      this.later(session);
      this.deps.changed();
      return true;
    } catch (error) {
      this.deps.logger.warn('A recording could not begin', failureForLog(error));
      return false;
    }
  }

  /**
   * Stops watching and says what was done, as calls of tools. The recording stays until it is discarded, so that it can be reviewed again. Null when there is none, or it was discarded meanwhile.
   */
  async finish(): Promise<{
    since: number;
    calls: readonly RecordedCall[];
    /** The programs that were opened for which no installed app could be found now. */
    unresolved: number;
  } | null> {
    const { session } = this;
    if (session === null) return null;
    await this.end(session);
    if (this.session !== session || session.after === null) return null;
    const calls: RecordedCall[] = [];
    const call = (tool: string, args: Record<string, unknown>): void => {
      calls.push({ tool, arguments: JSON.stringify(args), status: 'done' });
    };
    let unresolved = 0;
    for (const program of session.programs) {
      let name: string | null = null;
      try {
        name = await this.deps.ports.appName(program);
      } catch (error) {
        this.deps.logger.warn('The app of a program could not be found', failureForLog(error));
      }
      if (name === null) unresolved += 1;
      else call('open_app', { name });
    }
    changesOf(session.before, session.after, call);
    return this.session === session ? { since: session.since, calls, unresolved } : null;
  }

  /** Stops watching; what was noticed waits to be reviewed. */
  async stopWatching(): Promise<void> {
    if (this.session !== null) await this.end(this.session);
  }

  /** Throws the recording away, whether it is watching or waits. */
  discard(): void {
    this.turn += 1;
    const { session } = this;
    if (session === null) return;
    this.session = null;
    this.stopTimers(session);
    this.deps.changed();
  }

  private end(session: Session): Promise<void> {
    session.ending ??= (async () => {
      this.stopTimers(session);
      // One last look, so that a program that was opened right before is noted.
      await this.look(session);
      if (this.session !== session) return;
      let after = session.before;
      try {
        after = await this.deps.ports.settings();
      } catch (error) {
        this.deps.logger.warn('The settings could not be read at the end', failureForLog(error));
      }
      session.after = after;
      session.state = 'ended';
      if (this.session === session) this.deps.changed();
    })();
    return session.ending;
  }

  private stopTimers(session: Session): void {
    if (session.look !== null) this.deps.clearTimer(session.look);
    if (session.limit !== null) this.deps.clearTimer(session.limit);
    session.look = null;
    session.limit = null;
  }

  private later(session: Session): void {
    session.look = this.deps.setTimer(() => {
      session.look = null;
      void this.look(session).then(() => {
        if (this.session === session && session.ending === null) this.later(session);
      });
    }, RECORDING_LIMITS.lookMs);
  }

  private async look(session: Session): Promise<void> {
    let windows: Awaited<ReturnType<RecorderPorts['windows']>> = null;
    try {
      windows = await this.deps.ports.windows();
    } catch (error) {
      this.deps.logger.warn('The windows could not be looked at', failureForLog(error));
    }
    if (this.session !== session || session.state !== 'recording' || windows === null) return;
    let noted = false;
    for (const window of windows) {
      if (session.seen.has(window.id)) continue;
      session.seen.add(window.id);
      if (!opensProgram(window)) continue;
      const { app } = window;
      if (session.open.has(app) || NOT_APPS.has(app)) continue;
      if (session.programs.includes(app) || session.programs.length >= RECORDING_LIMITS.apps) {
        continue;
      }
      session.programs.push(app);
      noted = true;
    }
    if (noted) this.deps.changed();
  }
}

/** What changed of the volume, the brightness and dark mode, as the calls that set them as they were left. */
function changesOf(
  before: SeenSettings,
  after: SeenSettings,
  call: (tool: string, args: Record<string, unknown>) => void,
): void {
  if (before.volume !== null && after.volume !== null) {
    const muted = after.volume.muted !== before.volume.muted;
    const level = after.volume.percent !== before.volume.percent;
    if (muted && !after.volume.muted) call('set_volume', { action: 'unmute' });
    if (level) {
      call('set_volume', { action: 'set', percent: Math.round(after.volume.percent) });
    }
    // A level above zero unmutes, as the volume keys do: what was left muted is muted again.
    if (after.volume.muted && (muted || level)) call('set_volume', { action: 'mute' });
  }
  if (
    before.brightness !== null &&
    after.brightness !== null &&
    after.brightness !== before.brightness
  ) {
    call('set_brightness', { action: 'set', percent: Math.round(after.brightness) });
  }
  if (before.theme !== null && after.theme !== null && after.theme !== before.theme) {
    call('set_dark_mode', { mode: after.theme });
  }
}

/**
 * The screen engine: DeskDive, a program that looks at the screen and moves the pointer, driven over its MCP
 * protocol. It is started when it is first needed, talked to through `RpcClient`, and started again when it dies,
 * unless it keeps dying. Everything it answers is data (see `wire.ts`); none of its own words reach a model or the
 * user, the failures here are told in Beekeeper's words. It does what a task was allowed to do and nothing else:
 * the tools ask Guardian first, and the program has its own checks as well (the user's mouse, a double Escape and a
 * confirmation of its own for a step that looks destructive).
 */
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import type { DesktopAction, EngineState, ScreenView, Shape } from '@shared/hive/drive';
import { DesktopError, type ActResult, type DesktopPort, type ObserveOptions } from './ports';
import { RpcClient, RpcError } from './rpc';
import type { SidecarLauncher, SidecarProcess } from './sidecar';
import { waitUnless } from './waiting';
import {
  blockedFailure,
  generationOfObservation,
  parseActOutcome,
  parseObservation,
  parseSessionState,
  parseSessionStatus,
  parseToolResult,
  toWireAction,
  toWireShapes,
  type Rect,
  type SessionStatus,
  type ToolResult,
} from './wire';

export interface DeskDiveTimeouts {
  /** The handshake, which includes the program starting up. */
  handshakeMs: number;
  observeMs: number;
  actMs: number;
  /** The longest a stop may take to be confirmed before the program is ended instead. */
  stopMs: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface DeskDiveDeps {
  launcher: SidecarLauncher;
  /** Where the program is, or null when it is not installed. Asked at every start, so that an install is found. */
  binary: () => string | null;
  logger: Logger;
  /** The version the program must say it is, when it is pinned. */
  version?: string;
  /** Beekeeper's own version, told to the program. */
  appVersion?: string;
  /**
   * Whether the program may be started at all: the user's switch for the screen engine. Asked at every start, so that
   * switching it off takes effect for a look that is under way too. Default: always.
   */
  allowed?: () => boolean;
  /** Without the program's own bar on the screen. Off: the user sees it, and it asks for its own confirmations. */
  headless?: boolean;
  timeouts?: Partial<DeskDiveTimeouts>;
  /** The biggest picture of the screen a model is shown, and the smallest the engine may give for a check. */
  sizes?: { full?: Size; small?: Size };
  /** Epoch milliseconds. */
  now?: () => number;
  /**
   * Lets go of every key and mouse button that a step of the program may have left pressed: a key or a button that was
   * pressed by an injected event stays pressed until an event lets go of it, and is not tied to the program that pressed it.
   * Called, once the program has gone, only when it was given a step and was ended without having said that it stopped,
   * which is what lets go of them (it did not answer a stop in time, it crashed, it ended in the middle of a step): then
   * nothing else can. May be asynchronous: `terminate()` and the quit of the app wait for it, within the time they have. A
   * failure of it is only logged.
   */
  releaseInput?: () => void | Promise<void>;
}

const DEFAULT_TIMEOUTS: DeskDiveTimeouts = {
  handshakeMs: 15_000,
  observeMs: 15_000,
  actMs: 20_000,
  stopMs: 2_000,
};
const FULL_SIZE: Size = { width: 1280, height: 800 };
const SMALL_SIZE: Size = { width: 320, height: 180 };
/** A picture comes as one line of text, so this is the longest line there may be. */
const MAX_LINE_CHARS = 40_000_000;
/** A program that ends this many times in this long is left alone: it does not work here. */
const CRASH_LIMIT = 3;
const CRASH_WINDOW_MS = 60_000;
const PROTOCOL_VERSION = '2024-11-05';

/** The longest to wait for a program that was ended to be gone, before going on without it. */
const TERMINATE_MS = 3_000;

const WORDS: Readonly<Record<DesktopError['code'], string>> = {
  unavailable: 'The screen engine is not available.',
  paused: 'The screen engine is paused: the user took over.',
  stopped: 'The screen engine was stopped.',
  reviewing: 'The screen engine waits for the user to confirm a step.',
  rejected: 'The screen engine refused that.',
  timeout: 'The screen engine did not answer in time.',
  crashed: 'The screen engine stopped working.',
};

function failure(code: DesktopError['code']): DesktopError {
  return new DesktopError(code, WORDS[code]);
}

/** What the program last said of its session, and which program it was: the state, and the generation that it was in. */
interface Heard {
  client: RpcClient;
  state: EngineState;
  generation: number;
}

/** What a program answered to a call, and which program it was: what is made of the answer is held to that program. */
interface Reply {
  result: ToolResult;
  client: RpcClient;
}

/** What a stop of the engine's own came to: the program that was stopped, and what is known of its session around the stop. */
interface Stopped {
  client: RpcClient;
  /**
   * What the program said of its session when it was asked at the same moment as the stop. It answers a question about
   * itself while a step is running only when that step is over, which the stop brings about: it may say what the session
   * was after the stop and not before it.
   */
  before: SessionStatus | null;
  /** What the program said it was in once it had stopped. */
  after: SessionStatus;
  /** What the program had said last, before the stop was asked. */
  known: Heard | null;
}

/** What a program that was told to end is waiting for, and whether that failed: what it started could not be ended. */
interface Retirement {
  over: Promise<void>;
  failed: boolean;
  /** It is ended again after what it started could not be ended: still not over, though the first end is. */
  again: boolean;
}

export class DeskDiveEngine implements DesktopPort {
  private client: RpcClient | null = null;
  private starting: Promise<RpcClient> | null = null;
  /** The program that is shaking hands: not yet the one in use, but one that letting go must end as well. */
  private beginning: RpcClient | null = null;
  /** Grows each time the program is let go, so that a start that is under way knows it is wanted no more. */
  private generation = 0;
  /** Grows at every stop: a call that was asked for before it is not sent after it, however long it waited. */
  private stops = 0;
  private readonly crashes: number[] = [];
  private readonly counted = new WeakSet<RpcClient>();
  /** The programs that were ended on purpose: what was waiting for them is not told they failed, and is not retried. */
  private readonly letGo = new WeakSet<RpcClient>();
  /**
   * Programs that were told to end, each with what finishes it: the program gone and, when it was given a step and did not
   * say that it stopped, what it held let go of. Removing the file waits for these too, and so does the quit. One that is not
   * over because what it started could not be ended stays here, to be ended again: what is left running holds the file.
   */
  private readonly retiring = new Map<RpcClient, Retirement>();
  /**
   * The programs that were given a step and have not said since that they stopped: a step may have pressed a key or a button,
   * which only a stop lets go of. One of these that is ended without having said so has them let go of by Beekeeper.
   */
  private readonly holding = new WeakSet<RpcClient>();
  /**
   * What was last seen of the screen, and the program that saw it: where it is, for the marks that are drawn in its pixels.
   * A program that is gone, or that another one replaced, has seen nothing for the next one (see `liveBounds`).
   */
  private bounds: { client: RpcClient; rect: Rect } | null = null;
  private shut = false;
  /**
   * The stop that this engine asked for itself (a step that was given up, or one that was late) and has not finished
   * letting the session go on. What the program says of itself while it is under way is not the user's doing.
   */
  private ownStopping: Promise<void> | null = null;
  /**
   * The generation that the program is in while the stop that the engine asked for itself is being applied, and once it
   * has been: the one that the program last said, and one more, until the program says what its own stop made it. A stop,
   * a takeover or a double Escape of somebody else leaves it in another generation, which is how the engine's own stop is
   * told from theirs. Null when it is not known: no stop of its own is under way, or nothing was heard of the session.
   */
  private ownGeneration: number | null = null;
  /**
   * What the program last said of its session, and which program it was. A stop of the engine's own is counted against
   * it, since the program does not always answer a question about itself while a step is running.
   */
  private heard: Heard | null = null;
  /** A number for each program that said anything of its session, in the order they were started: see `interruptions`. */
  private readonly serials = new WeakMap<RpcClient, number>();
  private lastSerial = 0;
  /** Whoever asked for a stop wants the session to stay stopped until somebody resumes it: the engine's own never lets it go on. */
  private stoppedOnPurpose = false;

  constructor(private readonly deps: DeskDiveDeps) {}

  /** Whether there is a program for a stop to reach: one that is running, or one that is still shaking hands. */
  get running(): boolean {
    return this.beginning !== null || this.client?.closed === false;
  }

  /**
   * Whether a program that was ended is not over yet: it is asked to stop on its own time, and until it has gone its file is
   * held, and until what it held down is let go of the quit may not end. Nor is one that is gone and whose tree could not be
   * ended: what it started may run still.
   */
  get ending(): boolean {
    return this.retiring.size > 0;
  }

  /**
   * How many programs were ended and could not be ended to the end, or are being ended again after that: what they started may
   * run still, and holds the file. Not one that is being ended for the first time, which is on its way out (`ending`). A stop
   * reaches them (see `stop`), and counts them.
   */
  get stranded(): number {
    let count = 0;
    for (const { failed, again } of this.retiring.values()) if (failed || again) count += 1;
    return count;
  }

  private get timeouts(): DeskDiveTimeouts {
    return { ...DEFAULT_TIMEOUTS, ...this.deps.timeouts };
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  async observe(signal: AbortSignal, options: ObserveOptions = {}): Promise<ScreenView> {
    const size =
      options.small === true
        ? (this.deps.sizes?.small ?? SMALL_SIZE)
        : (this.deps.sizes?.full ?? FULL_SIZE);
    const { result, client } = await this.call(
      'desktop_observe',
      {
        max_size: [size.width, size.height],
        // Without it the program captures the whole screen, every monitor in one picture.
        ...(options.monitor === undefined ? {} : { monitor_id: options.monitor }),
      },
      signal,
      this.timeouts.observeMs,
    );
    const seen = this.parse(client, () => parseObservation(result));
    // A program that was let go of meanwhile has a successor that has seen nothing: where the screen was is not its news.
    if (this.client === client) this.bounds = { client, rect: seen.bounds };
    return seen.view;
  }

  async act(action: DesktopAction, signal: AbortSignal): Promise<ActResult> {
    const wire = toWireAction(action);
    const { result, client } = await this.call(
      'desktop_act',
      { action: wire },
      signal,
      this.timeouts.actMs,
      { stopIfGivenUp: true },
    );
    const outcome = this.parse(client, () => parseActOutcome(result));
    // The program holds the step for the user to confirm: that is the state it is in, and it is not one to go on from. It is
    // the state of the program that answered: one that was let go of meanwhile says nothing of the one that took its place.
    if (outcome === 'held' && this.heard?.client === client)
      this.heard = { ...this.heard, state: 'reviewing' };
    return outcome === 'held' ? 'held' : 'done';
  }

  async show(shapes: readonly Shape[], signal: AbortSignal): Promise<void> {
    // A box is placed in the pixels of a screen that was seen. It is never seen for this: a picture of the screen is
    // taken by a look, which the user allowed and which is checked again at every step. Without one, the box is refused.
    const seen = this.liveBounds();
    const wire = toWireShapes(shapes, seen?.rect ?? null);
    await this.annotate([], signal);
    if (wire.length > 0) {
      // The program that saw the screen may have ended while the old marks were cleared: the one that replaces it has seen
      // nothing, and does not draw a box in the pixels of a screen that was not its own.
      if (
        shapes.some((shape) => shape.type === 'box') &&
        this.liveBounds()?.client !== seen?.client
      ) {
        throw failure('rejected');
      }
      await this.annotate(wire, signal);
    }
  }

  /**
   * Where the screen was when the program in use looked at it, or null for a program that has not looked, is gone (it ended
   * by itself, or was let go of) or has been replaced: what a program saw is not what the next one has seen.
   */
  private liveBounds(): { client: RpcClient; rect: Rect } | null {
    const held = this.bounds;
    if (held === null) return null;
    if (held.client !== this.client || held.client.closed) {
      this.bounds = null;
      return null;
    }
    return held;
  }

  /**
   * One call of the overlay. A program that answers that it could not do it (a result that says it is an error, which is
   * no failure of the call) has neither cleared nor drawn: it is a refusal, since whoever asked takes the marks to be as
   * it said, and reads the screen, or acts on it, on that.
   */
  private async annotate(
    shapes: Array<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<void> {
    const { result } = await this.call('overlay_annotate', { shapes }, signal, this.timeouts.actMs);
    if (result.isError === true) {
      this.deps.logger.warn('DeskDive answered that it could not change the marks');
      throw failure('rejected');
    }
  }

  async state(signal: AbortSignal): Promise<EngineState> {
    const { result, client } = await this.call(
      'session_status',
      {},
      signal,
      this.timeouts.observeMs,
    );
    return this.parse(client, () => parseSessionState(result));
  }

  async peek(signal: AbortSignal): Promise<EngineState | null> {
    const client = this.client;
    if (client === null || client.closed) return null;
    try {
      const raw = await client.request(
        'tools/call',
        { name: 'session_status', arguments: {} },
        { signal, timeoutMs: this.timeouts.observeMs },
      );
      const status = parseSessionStatus(parseToolResult(raw));
      // The program that answered is not the one in use any more (it was let go of while the probe was on its way): that
      // is news of nothing, and the session that is in use now is not the one that it talks about.
      if (this.client !== client) return null;
      if (this.ownStopping !== null) return this.whileStopping(status);
      this.hear(client, status.state, status.generation);
      return status.state;
    } catch {
      // A probe that fails is not news: the next real call finds out what is wrong, and counts it.
      return null;
    }
  }

  /**
   * What a probe is told while a stop of the engine's own is under way. The program is stopped for a moment then, and that
   * is not the user's doing, so it is not news. But a takeover is never the engine's own doing, and a stop that leaves the
   * program in another generation than the engine's own stop does is somebody else's: both are told at once, since a
   * double Escape is the emergency stop and is not held back until the engine is done.
   */
  private whileStopping(status: SessionStatus): EngineState | null {
    if (status.state === 'paused') return 'paused';
    if (status.state !== 'stopped') return null;
    const own = this.ownGeneration;
    return own !== null && status.generation !== null && status.generation !== own
      ? 'stopped'
      : null;
  }

  /**
   * Takes note of what the program said of its session. What it said without a generation cannot be counted against. A
   * program that is not the one in use any more (let go of, or replaced) says nothing of the session that is in use: its
   * successor has a session of its own, and a late answer of the one before must not replace what the successor said.
   */
  private hear(client: RpcClient, state: EngineState, generation: number | null): void {
    if (this.client !== client) return;
    this.heard = generation === null ? null : { client, state, generation };
  }

  /**
   * Which stop or takeover the session is in, by the program that is running and the generation that it said it was in:
   * the program counts one more at every stop, takeover and double Escape, and none at a resume, so the same value twice
   * means that the user did none of these between, whatever the state is. A program that is started later is another one.
   */
  interruptions(): string | null {
    return this.interruption()?.mark ?? null;
  }

  /** The stop or takeover that the session is in (see `interruptions`), and the program whose session it is. */
  private interruption(): { client: RpcClient; mark: string } | null {
    const heard = this.heard;
    if (heard === null || heard.client.closed || this.letGo.has(heard.client)) return null;
    return { client: heard.client, mark: this.markOf(heard.client, heard.generation) };
  }

  /** The mark of a generation that a program was in: which program it was (they are numbered as they are started), and it. */
  private markOf(client: RpcClient, generation: number): string {
    let serial = this.serials.get(client);
    if (serial === undefined) {
      this.lastSerial += 1;
      serial = this.lastSerial;
      this.serials.set(client, serial);
    }
    return `${serial}.${generation}`;
  }

  /**
   * The mark that the program's own answer to a resume tells: the generation that the session was in when it went on, in the
   * program that answered. Null when the answer does not tell it (it leaves the generation out, or is not understood). It is
   * the answer to the resume that tells, and never what was heard before it or meanwhile: a look at the session that was
   * answered while the resume was on its way says the stop as it was then.
   */
  private answeredIn(client: RpcClient, result: ToolResult): string | null {
    try {
      const { generation } = parseSessionStatus(result);
      return generation === null ? null : this.markOf(client, generation);
    } catch {
      return null;
    }
  }

  /** What a reply tells of the session: the generation of the look, or the state and generation of a reply about the session. */
  private listen(client: RpcClient, tool: string, result: ToolResult): void {
    if (tool === 'desktop_observe') {
      // A look is not taken in a session that is paused or stopped: it was going on when the look was taken.
      this.hear(client, 'ready', generationOfObservation(result));
      return;
    }
    if (tool !== 'session_status' && tool !== 'session_resume') return;
    try {
      const status = parseSessionStatus(result);
      this.hear(client, status.state, status.generation);
    } catch {
      // What is not understood is not heard: the call that asked for it reads it as well, and fails.
    }
  }

  async resume(signal: AbortSignal, only?: string): Promise<void> {
    // What is asked of one stop or takeover is for the session of the program that is in it, and for no other program's: it is
    // sent to that program, and to none that takes its place.
    let owner: RpcClient | undefined;
    if (only !== undefined) {
      // What was to be undone is the stop or takeover that was asked about, and no other: one that came since is the
      // user's, and is not sent over.
      const now = this.interruption();
      if (now === null) throw failure('unavailable');
      if (now.mark !== only) throw failure('stopped');
      owner = now.client;
    }
    // The stop is to be undone: the engine's own may let the session go on again from now.
    this.stoppedOnPurpose = false;
    // A stop that is asked for from here on is not undone by this resume, however late the program gets to it.
    const asked = this.stops;
    const { result: answer, client } = await this.call(
      'session_resume',
      {},
      signal,
      this.timeouts.observeMs,
      { endIfGivenUp: true, ...(owner === undefined ? {} : { boundTo: owner }) },
    );
    // The program that answered is not the one in use any more (it was let go of, or replaced, while the resume was on its
    // way): its session is not the one that is in use, and what it says of it is no news of that one. Nothing that follows
    // may be done for it: a stop is the stop of the program that is in use, and that one was not asked to go on.
    if (this.client !== client) throw failure('unavailable');
    // The program may have applied the resume after a stop that came while it was on its way (what was sent is not taken back):
    // the session is put back, whatever the answer says of it.
    if (this.stops !== asked) {
      await this.stop();
      throw failure('stopped');
    }
    // A program that says that it did not go on has not gone on.
    if (answer.isError === true) {
      this.deps.logger.warn('DeskDive answered that it did not go on');
      throw failure('rejected');
    }
    // Going on changes no generation. Another one means that the user stopped or took over the session while the program
    // was asked, and it has gone on over that: it is put back, as it would be by a stop that was asked for. A program whose
    // answer does not say which generation it went on in cannot be told from that, and is put back as well.
    if (only !== undefined && this.answeredIn(client, answer) !== only) {
      await this.stop();
      throw failure('stopped');
    }
    // And the session is going on, as the answer says: one that says that it is still stopped, taken over or held for a review
    // is not.
    const state = this.parse(client, () => parseSessionState(answer));
    if (state !== 'ready' && state !== 'running') throw failure(state);
  }

  /**
   * Stops what the program does and lets go of every key and button. Never throws, and starts nothing. A program that
   * does not say, in so many words, that the session is over is not trusted to have stopped: it is ended. Whoever asks
   * for this stop wants the session to stay stopped until somebody resumes it.
   */
  async stop(): Promise<void> {
    // Whatever was asked for before this moment and is not sent yet is not sent now: a stop is not to be undone by
    // a resume or a step that was only waiting for its turn, however long it waited.
    this.stops += 1;
    this.stoppedOnPurpose = true;
    const halting = this.halt(false);
    // What could not be ended to the end is ended again behind this stop, which is not held for it and does not depend on it:
    // the program that runs is asked to stop first, and the answer of the end that is tried again goes to the state of the
    // engine (see `stranded`), to the log, and to the next stop.
    try {
      this.endAgain();
    } catch (error) {
      this.deps.logger.warn('What DeskDive started could not be ended again', failureForLog(error));
    }
    await halting;
  }

  /**
   * The stop itself. Says which program it stopped, and what is known of its session around the stop (`probe`: the state
   * and generation are also asked, at the same moment, without keeping the stop waiting), or null when nothing was
   * stopped: nothing ran, or the program was ended instead.
   */
  private async halt(probe: boolean): Promise<Stopped | null> {
    // A program that is still shaking hands is not let to become the program of anybody: the stop is for it as well.
    if (this.beginning !== null) {
      this.letGoOfAll();
      return null;
    }
    const client = this.client;
    if (client === null || client.closed) return null;
    // What the program said last is taken before the stop goes: a question asked now may be answered only once it is over.
    const known = this.heard?.client === client ? this.heard : null;
    if (probe) this.ownGeneration = known === null ? null : known.generation + 1;
    const before = probe ? this.askedOfItself(client) : Promise.resolve(null);
    try {
      const raw = await client.request(
        'tools/call',
        { name: 'session_stop', arguments: {} },
        { timeoutMs: this.timeouts.stopMs },
      );
      const answer = parseToolResult(raw);
      const after = answer.isError === true ? null : parseSessionStatus(answer);
      if (after === null || after.state !== 'stopped') {
        throw new Error('The program did not say that the session was over.');
      }
      // It said that it stopped, and a program that stops lets go of every key and button.
      this.holding.delete(client);
      return { client, before: await before, after, known };
    } catch (error) {
      this.deps.logger.warn(
        'DeskDive did not confirm the stop, so it was ended',
        failureForLog(error),
      );
      this.drop(client);
      return null;
    }
  }

  /**
   * The state and generation of the session as the program says it, asked at once, for the stop of the engine's own to be
   * judged by; null when it does not say.
   */
  private askedOfItself(client: RpcClient): Promise<SessionStatus | null> {
    return client
      .request(
        'tools/call',
        { name: 'session_status', arguments: {} },
        { timeoutMs: this.timeouts.stopMs },
      )
      .then((raw) => parseSessionStatus(parseToolResult(raw)))
      .catch(() => null);
  }

  /**
   * Whether the stop that the engine asked for was the only thing that stopped the session. The program counts a
   * generation more at every stop, takeover and double Escape, so a session that was going on and is one generation on
   * was stopped by nobody else. What the generation was before the stop is what the program said when it was asked, if it
   * answered before the stop was applied, or else (it answers only when the step that is running is over, which the stop
   * brings about, and then says what the stop made of the session) what it said last before that.
   */
  private stoppedAlone({ before, after, known }: Stopped): boolean {
    if (after.generation === null) return false;
    if (before !== null && before.generation !== null && before.generation < after.generation) {
      return (
        (before.state === 'ready' || before.state === 'running') &&
        after.generation === before.generation + 1
      );
    }
    return (
      known !== null &&
      (known.state === 'ready' || known.state === 'running') &&
      after.generation === known.generation + 1
    );
  }

  /**
   * A stop that is the engine's own doing: a step that was given up, or one that was late. It is the stop of the program
   * that had the step (`client`) and of none other: one that was let go of meanwhile was asked to stop by that, and the
   * program that took its place has no step of it. The session is let go on as soon as the program has confirmed it, so
   * that nothing that reads the state of the program afterwards takes the stop for the user's, which would stop everything,
   * and so that the task can go on. But only a session that this stop alone stopped (see `stoppedAlone`). Whatever else
   * came between (the user took over, or pressed Escape twice, while the stop was being applied) is theirs, and is not
   * undone: the session stays stopped, and the watch for a takeover tells it.
   */
  private stopOwn(client: RpcClient): void {
    // A stop that somebody asks for after this moment is not undone by this one, though they resumed again meanwhile.
    const asked = this.stops;
    // It does not count as a stop for what is asked meanwhile: that waits for it (see `call`) and goes on after it, and is
    // superseded only by a stop that somebody asked for.
    const run = async (): Promise<void> => {
      if (this.client !== client) return;
      const stopped = await this.halt(true);
      if (stopped !== null && this.stoppedAlone(stopped)) {
        await this.goOn(stopped.client, stopped.after, asked);
      }
    };
    const mine: Promise<void> = (
      this.ownStopping === null ? run() : this.ownStopping.then(run)
    ).finally(() => {
      if (this.ownStopping === mine) this.ownStopping = null;
    });
    this.ownStopping = mine;
  }

  private async goOn(client: RpcClient, stopped: SessionStatus, asked: number): Promise<void> {
    // Looked at as the request goes, with nothing in between: a stop that was asked for after the engine's own was decided
    // on is the user's, and is not undone by it even if they went on again themselves.
    if (this.stoppedOnPurpose || this.stops !== asked || this.letGo.has(client)) return;
    try {
      const raw = await client.request(
        'tools/call',
        { name: 'session_resume', arguments: {} },
        { timeoutMs: this.timeouts.stopMs },
      );
      const answer = parseToolResult(raw);
      if (answer.isError === true) throw new Error('The program did not go on.');
      const status = parseSessionStatus(answer);
      // Going on changes no generation. A different one was brought by a stop or a double Escape of the user that came
      // after the engine's stop was confirmed, and the program has gone on over it: it is put back.
      if (status.generation !== stopped.generation) {
        this.hear(client, status.state, status.generation);
        this.deps.logger.warn(
          'The screen engine was stopped by somebody else while it went on again, so it was stopped again',
        );
        await this.halt(false);
        return;
      }
      // The same generation and still not going on (it says that it is stopped, taken over or held for a review) is a
      // resume that did not happen: it is not heard as one, and the program is ended like one that cannot be let go on.
      if (status.state !== 'ready' && status.state !== 'running') {
        throw new Error('The program did not go on.');
      }
      this.hear(client, status.state, status.generation);
    } catch (error) {
      // A program that cannot be let go on is not left stopped for whoever reads its state to take for the user's doing:
      // it is ended, and a new one is started at the next look.
      this.deps.logger.warn(
        'DeskDive did not go on after a stop of the engine, so it was ended',
        failureForLog(error),
      );
      this.drop(client);
    }
  }

  /** For the quit of the app: ends the program, and nothing starts it again. */
  shutdown(): void {
    this.shut = true;
    this.release();
  }

  /** Ends the program for now, once it has been asked to stop (see `retire`). It is started again when it is next asked for. */
  release(): void {
    this.letGoOfAll();
  }

  /**
   * Ends the program and waits until it is over, for what needs its file free (removing it) and for the quit of the app: a
   * program that was asked to end is not gone yet, and the keys and buttons that it left pressed are let go of once it is. It
   * does not wait for ever: one that stays is a failure, because the file of a program that runs cannot be deleted, and
   * whoever asked must not go on as if it were gone.
   */
  async terminate(timeoutMs: number = TERMINATE_MS): Promise<void> {
    this.letGoOfAll();
    // What was ended and could not be ended to the end is not over because it was asked for before: what it started may run
    // still, and holds its file. It is ended again, and whoever asks is told, as the first time, when that cannot be done.
    this.endAgain();
    // Also what was ended a moment ago and is not over yet: its file is just as held.
    const waiting = [...this.retiring.values()].map(({ over }) => over);
    if (waiting.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), timeoutMs);
    });
    try {
      const outcome = await Promise.race([
        Promise.all(waiting).then(() => 'gone' as const),
        patience,
      ]);
      if (outcome === 'late') throw new Error('The screen engine did not end in time.');
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Ends every program there is, the one in use and the one that is starting, and tells what is starting that it is
   * not wanted any more. What was waiting for them is not held against the program, and not tried again. The one in use
   * is asked to stop first (see `retire`); the one that is starting has done nothing yet.
   */
  private letGoOfAll(): void {
    this.generation += 1;
    const client = this.client;
    const beginning = this.beginning;
    this.client = null;
    this.beginning = null;
    // The next call starts a program of its own, not the one that was shaking hands for the call that is gone.
    this.starting = null;
    // A program that starts afresh has seen nothing: where the screen was is not known until it looks.
    this.bounds = null;
    for (const one of [client, beginning]) {
      if (one === null) continue;
      this.counted.add(one);
      this.letGo.add(one);
      this.retire(one, one === client);
    }
  }

  /**
   * Ends a program, and remembers it until it is over: until it has really gone its file cannot be deleted, and until what it
   * held down is let go of the app may not quit. Windows ends a program at once, and nothing of it can run after that: a key
   * or a button that it holds down stays down. So one that shook hands is asked to stop first, which lets go of every one, and
   * is ended when it has said that it did, or when the time for a stop is over. Not one that is gone, one that is known to be
   * stopped already, and not one that is ended because it failed (`drop`): that one did not confirm a stop, or cannot. One
   * that was given a step and did not say that it stopped, whichever way it ended, has what it held let go of by Beekeeper
   * once it is gone.
   */
  private retire(client: RpcClient, stopFirst = false): void {
    // A program that said that it is stopped let go of every key and button, whatever it was given before.
    if (this.knownStopped(client)) this.holding.delete(client);
    // A program that fails is retired more than once: what finishes it is one thing, and is begun once. One whose end failed
    // (what it started could not be ended) is waited for anew, as it is ended again below.
    const known = this.retiring.get(client);
    if (known === undefined) this.awaitEnd(client, false);
    else if (known.failed) this.awaitEnd(client, true);
    if (stopFirst && !client.closed && !this.knownStopped(client)) void this.stopThenClose(client);
    else client.close();
  }

  /**
   * Ends again each program whose end failed (what it started could not be ended): once for each, and not while that is under
   * way, so that a stop that comes meanwhile does not begin a second one. What each of them answers is told to whoever waits for
   * it (`terminate`), to the log, and to the next request to end it.
   */
  private endAgain(): void {
    for (const [client, { failed }] of [...this.retiring]) if (failed) this.retire(client);
  }

  /**
   * Waits for the end of a program, and remembers it until then. An end that fails stays remembered, and is not taken for done:
   * the next request to end the program finds it there. One that is ended again says so when it is done at last.
   */
  private awaitEnd(client: RpcClient, again: boolean): void {
    const retirement: Retirement = { over: this.untilOver(client), failed: false, again };
    this.retiring.set(client, retirement);
    // Whoever waits for it is told if it failed (`terminate`), and the log was (`untilOver`): it is not an unhandled one.
    retirement.over.then(
      () => {
        this.retiring.delete(client);
        if (again) this.deps.logger.info('What DeskDive started has been ended now');
      },
      () => {
        retirement.failed = true;
      },
    );
  }

  /**
   * Settles when the program is gone, what it held down is let go of, and what it started has been ended. It fails when what
   * it started could not be ended, which whoever waits for the end is told: its file may be held by it, and what is left
   * running is not a program that is gone.
   */
  private async untilOver(client: RpcClient): Promise<void> {
    await client.gone;
    // What it held down is let go of as soon as it is gone, whatever it started is still doing.
    const [, tree] = await Promise.allSettled([this.letGoOfInput(client), client.finished]);
    if (tree.status === 'rejected') {
      this.deps.logger.warn(
        'What DeskDive started could not be ended, so it may still be running',
        failureForLog(tree.reason),
      );
      throw new Error('The screen engine could not end everything that it started.');
    }
  }

  private knownStopped(client: RpcClient): boolean {
    return this.heard?.client === client && this.heard.state === 'stopped';
  }

  private async stopThenClose(client: RpcClient): Promise<void> {
    try {
      const raw = await client.request(
        'tools/call',
        { name: 'session_stop', arguments: {} },
        { timeoutMs: this.timeouts.stopMs },
      );
      if (saidThatItStopped(raw)) this.holding.delete(client);
    } catch {
      // It did not say that it stopped, in time or at all: it is ended all the same, as one that does not confirm a stop is.
    }
    client.close();
  }

  /**
   * A program that is gone, was given a step and did not say since that it stopped may have left a key or a button
   * pressed: Beekeeper lets go of them, once, as the program cannot. Settles when that is done, or has failed (which is told
   * to the log and is not a failure of this).
   */
  private async letGoOfInput(client: RpcClient): Promise<void> {
    if (!this.holding.delete(client)) return;
    const release = this.deps.releaseInput;
    if (release === undefined) return;
    this.deps.logger.warn(
      'DeskDive ended without having let go of the keys and buttons of its steps, so they are let go of',
    );
    try {
      await release();
    } catch (error) {
      this.deps.logger.warn('The keys and buttons could not be let go of', failureForLog(error));
    }
  }

  // -------------------------------------------------------------------------------------------------------------------

  /** What a program sent that makes no sense is held to that program, and to no other: its successor may be healthy. */
  private parse<T>(client: RpcClient, read: () => T): T {
    try {
      return read();
    } catch (error) {
      if (error instanceof DesktopError && error.code === 'crashed') {
        // What the program sent makes no sense: it is not trusted again until it is started afresh.
        this.deps.logger.warn(
          'DeskDive sent something that was not understood',
          failureForLog(error),
        );
        this.crashed(client);
      }
      throw error;
    }
  }

  private async call(
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    timeoutMs: number,
    options: { stopIfGivenUp?: boolean; endIfGivenUp?: boolean; boundTo?: RpcClient } = {},
  ): Promise<Reply> {
    // What was asked for before a stop is not sent after it: a resume that waited for the engine's own stop to be over
    // and was asked before the user's stop came in the meantime is not sent either, so the counter is taken first.
    const asked = this.stops;
    // A stop of the engine's own is under way: what is asked now comes after it, when the session has gone on, and is not
    // refused by a session that is stopped for a moment. Another one may follow the first: it waits until none is left.
    while (this.ownStopping !== null && !signal.aborted) {
      await waitUnless(this.ownStopping, signal);
    }
    // What is asked of the session of one program (`boundTo`) is not sent to another, which has a session of its own, and no
    // other is started for it: the program may have ended, or been let go of, while this waited for its turn, and `ensure`
    // would start one that is not the program that was asked about.
    const { boundTo } = options;
    if (boundTo !== undefined && (this.client !== boundTo || boundTo.closed)) {
      throw failure('unavailable');
    }
    const client = await this.ensure(signal);
    // A stop came while this call waited for its turn (or for the program to start): it is not sent after the stop.
    if (asked !== this.stops) throw failure('stopped');
    // A request of a signal that is aborted already is not sent, so there is nothing of it to stop.
    const sent = !signal.aborted;
    try {
      // A step may press a key or a button, which the program holds until it lets go of it.
      if (sent && tool === 'desktop_act') this.holding.add(client);
      const raw = await client.request(
        'tools/call',
        { name: tool, arguments: args },
        { signal, timeoutMs },
      );
      const result = this.parse(client, () => parseToolResult(raw));
      this.listen(client, tool, result);
      return { result, client };
    } catch (error) {
      const failed = this.failureOf(error, client);
      // A step that was given up (the task was cancelled) or is late (the program did not answer in time) may still happen, and
      // a reply that nobody waits for any more does not take it back: only a stop does, and it is the stop of this program.
      if (
        options.stopIfGivenUp === true &&
        sent &&
        (failed.code === 'timeout' || (failed.code === 'stopped' && signal.aborted))
      ) {
        this.stopOwn(client);
      }
      // A request whose answer is not heard (the task gave up on it, or the program did not answer in time) may still be
      // done, late, over a stop that came meanwhile, and nothing that was sent is taken back. For a resume that is not
      // risked: the program is ended, and a new one is started at the next look.
      if (
        options.endIfGivenUp === true &&
        sent &&
        (failed.code === 'stopped' || failed.code === 'timeout')
      ) {
        this.deps.logger.warn('A resume that was sent was given up, so DeskDive was ended');
        this.drop(client);
      }
      throw failed;
    }
  }

  private failureOf(error: unknown, client: RpcClient): DesktopError {
    if (error instanceof DesktopError) return error;
    if (error instanceof RpcError) {
      switch (error.kind) {
        case 'timeout':
          return failure('timeout');
        case 'aborted':
          return failure('stopped');
        case 'closed':
        case 'protocol':
          // Ended on purpose (switched off, removed, the quit of the app): it did not fail, and a look is not tried
          // again, which would start it afresh.
          if (this.letGo.has(client)) return failure('unavailable');
          this.crashed(client);
          return failure('crashed');
        case 'error': {
          const blocked = error.code === -32001 ? blockedFailure(error.data) : null;
          if (blocked !== null) return failure(blocked);
          // What the program says is its own: a name or a text that a task is about may be in it, and the log stays on the disk.
          this.deps.logger.warn('DeskDive refused a request', failureForLog(error));
          return failure('rejected');
        }
      }
    }
    this.deps.logger.error('DeskDive failed in a way that was not expected', failureForLog(error));
    return failure('crashed');
  }

  private ensure(signal: AbortSignal): Promise<RpcClient> {
    if (this.shut) return Promise.reject(failure('unavailable'));
    if (signal.aborted) return Promise.reject(failure('stopped'));
    const current = this.client;
    if (current !== null && !current.closed) return Promise.resolve(current);
    if (current !== null) this.crashed(current);
    if (this.starting === null) {
      const starting = this.start().finally(() => {
        // A start that was let go may have been replaced by one of a later call: only its own is forgotten.
        if (this.starting === starting) this.starting = null;
      });
      this.starting = starting;
    }
    return this.starting;
  }

  private async start(): Promise<RpcClient> {
    if (this.deps.allowed?.() === false) throw failure('unavailable');
    const binary = this.deps.binary();
    if (binary === null) throw failure('unavailable');
    const since = this.now() - CRASH_WINDOW_MS;
    if (this.crashes.filter((at) => at > since).length >= CRASH_LIMIT) {
      this.deps.logger.warn('DeskDive keeps stopping, so it is not started again for now');
      throw failure('unavailable');
    }

    const generation = this.generation;
    const args = this.deps.headless === true ? ['mcp', '--headless'] : ['mcp'];
    let proc: SidecarProcess;
    try {
      proc = this.deps.launcher.start(binary, args);
    } catch (error) {
      this.deps.logger.warn('DeskDive could not be started', failureForLog(error));
      throw failure('unavailable');
    }
    const client = new RpcClient(proc, {
      timeoutMs: this.timeouts.observeMs,
      maxLineChars: MAX_LINE_CHARS,
      logger: this.deps.logger,
    });
    this.beginning = client;
    try {
      const reply = await client.request(
        'initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'beekeeper', version: this.deps.appVersion ?? '0' },
        },
        { timeoutMs: this.timeouts.handshakeMs },
      );
      this.check(reply);
      client.notify('notifications/initialized');
    } catch (error) {
      if (this.beginning === client) this.beginning = null;
      this.deps.logger.warn('DeskDive could not be started', failureForLog(error));
      this.crashed(client);
      this.retire(client);
      throw failure('unavailable');
    }
    if (this.beginning === client) this.beginning = null;
    // Let go of, or the app quit, while it shook hands: it is ended now, and is not the program of anybody.
    if (generation !== this.generation || this.shut) {
      this.counted.add(client);
      this.letGo.add(client);
      this.retire(client);
      throw failure('unavailable');
    }
    this.client = client;
    // A program that has just started has a session of its own: nothing of an earlier stop is in it.
    this.stoppedOnPurpose = false;
    return client;
  }

  /** Only the program that was meant, at the version that was pinned. */
  private check(reply: unknown): void {
    const info = (reply as { serverInfo?: { name?: unknown; version?: unknown } } | null)
      ?.serverInfo;
    if (info?.name !== 'deskdive') throw new Error('The program is not DeskDive.');
    const { version } = this.deps;
    if (version !== undefined && info.version !== version) {
      throw new Error(`The program is version ${String(info.version)}, not ${version}.`);
    }
  }

  private crashed(client: RpcClient): void {
    this.drop(client);
    if (this.counted.has(client)) return;
    this.counted.add(client);
    this.crashes.push(this.now());
  }

  private drop(client: RpcClient): void {
    if (this.client === client) {
      this.client = null;
      // What it saw of the screen goes with it: the program that replaces it has seen nothing.
      this.bounds = null;
    }
    this.retire(client);
  }
}

/** Whether a program's answer to a stop says that the session is stopped, which is what lets go of every key and button. */
function saidThatItStopped(raw: unknown): boolean {
  try {
    const answer = parseToolResult(raw);
    return answer.isError !== true && parseSessionStatus(answer).state === 'stopped';
  } catch {
    return false;
  }
}

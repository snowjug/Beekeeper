/**
 * The screen engine: DeskDive, a program that looks at the screen and moves the pointer, driven over its MCP
 * protocol. It is started when it is first needed, talked to through `RpcClient`, and started again when it dies,
 * unless it keeps dying. Everything it answers is data (see `wire.ts`); none of its own words reach a model or the
 * user, the failures here are told in Beekeeper's words. It does what a task was allowed to do and nothing else:
 * the tools ask Guardian first, and the program has its own checks as well (the user's mouse, a double Escape and a
 * confirmation of its own for a step that looks destructive).
 */
import type { Logger } from '@shared/logger';
import type { DesktopAction, EngineState, ScreenView, Shape } from '@shared/hive/drive';
import { DesktopError, type ActResult, type DesktopPort, type ObserveOptions } from './ports';
import { RpcClient, RpcError } from './rpc';
import type { SidecarLauncher, SidecarProcess } from './sidecar';
import { waitUnless } from './waiting';
import {
  blockedFailure,
  parseActOutcome,
  parseObservation,
  parseSessionState,
  parseToolResult,
  toWireAction,
  toWireShapes,
  type Rect,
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
  /** Programs that were told to end and have not said that they are gone: removing the file waits for these too. */
  private readonly retiring = new Set<RpcClient>();
  /** What was last seen of the screen: where it is, for the marks that are drawn in its pixels. */
  private bounds: Rect | null = null;
  private shut = false;
  /**
   * The stop that this engine asked for itself (a step that was given up, or one that was late) and has not finished
   * letting the session go on. What the program says of itself while it is under way is not the user's doing.
   */
  private ownStopping: Promise<void> | null = null;
  /** Whoever asked for a stop wants the session to stay stopped until somebody resumes it: the engine's own never lets it go on. */
  private stoppedOnPurpose = false;

  constructor(private readonly deps: DeskDiveDeps) {}

  /** Whether there is a program for a stop to reach: one that is running, or one that is still shaking hands. */
  get running(): boolean {
    return this.beginning !== null || this.client?.closed === false;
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
    const result = await this.call(
      'desktop_observe',
      {
        max_size: [size.width, size.height],
        // Without it the program captures the whole screen, every monitor in one picture.
        ...(options.monitor === undefined ? {} : { monitor_id: options.monitor }),
      },
      signal,
      this.timeouts.observeMs,
    );
    const seen = this.parse(() => parseObservation(result));
    this.bounds = seen.bounds;
    return seen.view;
  }

  async act(action: DesktopAction, signal: AbortSignal): Promise<ActResult> {
    const wire = toWireAction(action);
    try {
      const result = await this.call('desktop_act', { action: wire }, signal, this.timeouts.actMs, {
        stopIfGivenUp: true,
      });
      return this.parse(() => parseActOutcome(result)) === 'held' ? 'held' : 'done';
    } catch (error) {
      // A step that is late may still happen: nothing may be left running that nobody waits for.
      if (error instanceof DesktopError && error.code === 'timeout') this.stopOwn();
      throw error;
    }
  }

  async show(shapes: readonly Shape[], signal: AbortSignal): Promise<void> {
    // A box is placed in the pixels of a screen that was seen. It is never seen for this: a picture of the screen is
    // taken by a look, which the user allowed and which is checked again at every step. Without one, the box is refused.
    const wire = toWireShapes(shapes, this.bounds);
    await this.annotate([], signal);
    if (wire.length > 0) await this.annotate(wire, signal);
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
    const result = await this.call('overlay_annotate', { shapes }, signal, this.timeouts.actMs);
    if (result.isError === true) {
      this.deps.logger.warn('DeskDive answered that it could not change the marks');
      throw failure('rejected');
    }
  }

  async state(signal: AbortSignal): Promise<EngineState> {
    const result = await this.call('session_status', {}, signal, this.timeouts.observeMs);
    return this.parse(() => parseSessionState(result));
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
      const state = parseSessionState(parseToolResult(raw));
      // A stop that the engine asked for itself is under way: the program is stopped for a moment, and that is not the
      // user's doing, so it is not told as news.
      return this.ownStopping === null ? state : null;
    } catch {
      // A probe that fails is not news: the next real call finds out what is wrong, and counts it.
      return null;
    }
  }

  async resume(signal: AbortSignal): Promise<void> {
    // The stop is to be undone: the engine's own may let the session go on again from now.
    this.stoppedOnPurpose = false;
    await this.call('session_resume', {}, signal, this.timeouts.observeMs);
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
    await this.halt(false);
  }

  /**
   * The stop itself. Says which program it stopped, and the state that the session was in when it was asked (`probe`:
   * that is asked at the same moment and answered first, without keeping the stop waiting), or null when nothing was
   * stopped: nothing ran, or the program was ended instead.
   */
  private async halt(
    probe: boolean,
  ): Promise<{ client: RpcClient; before: EngineState | null } | null> {
    // A program that is still shaking hands is not let to become the program of anybody: the stop is for it as well.
    if (this.beginning !== null) {
      this.letGoOfAll();
      return null;
    }
    const client = this.client;
    if (client === null || client.closed) return null;
    const before = probe ? this.stateOf(client) : Promise.resolve(null);
    try {
      const raw = await client.request(
        'tools/call',
        { name: 'session_stop', arguments: {} },
        { timeoutMs: this.timeouts.stopMs },
      );
      const answer = parseToolResult(raw);
      if (answer.isError === true || parseSessionState(answer) !== 'stopped') {
        throw new Error('The program did not say that the session was over.');
      }
      return { client, before: await before };
    } catch (error) {
      this.deps.logger.warn('DeskDive did not confirm the stop, so it was ended', describe(error));
      this.drop(client);
      return null;
    }
  }

  /** The state of the session as the program says it, asked at once; null when it does not say. */
  private stateOf(client: RpcClient): Promise<EngineState | null> {
    return client
      .request(
        'tools/call',
        { name: 'session_status', arguments: {} },
        { timeoutMs: this.timeouts.stopMs },
      )
      .then((raw) => parseSessionState(parseToolResult(raw)))
      .catch(() => null);
  }

  /**
   * A stop that is the engine's own doing: a step that was given up, or one that was late. The session is let go on as
   * soon as the program has confirmed it, so that nothing that reads the state of the program afterwards takes the stop
   * for the user's, which would stop everything, and so that the task can go on. Not when the session was not going on
   * when it was stopped (the user stopped it or took over, and the engine has not been told yet), and not when somebody
   * asked for a stop meanwhile: the stop of a user is never undone by this one.
   */
  private stopOwn(): void {
    // It does not count as a stop for what is asked meanwhile: that waits for it (see `call`) and goes on after it, and is
    // superseded only by a stop that somebody asked for.
    const run = async (): Promise<void> => {
      const stopped = await this.halt(true);
      if (stopped === null) return;
      if (stopped.before === 'ready' || stopped.before === 'running')
        await this.goOn(stopped.client);
    };
    const mine: Promise<void> = (
      this.ownStopping === null ? run() : this.ownStopping.then(run)
    ).finally(() => {
      if (this.ownStopping === mine) this.ownStopping = null;
    });
    this.ownStopping = mine;
  }

  private async goOn(client: RpcClient): Promise<void> {
    if (this.stoppedOnPurpose) return;
    try {
      const raw = await client.request(
        'tools/call',
        { name: 'session_resume', arguments: {} },
        { timeoutMs: this.timeouts.stopMs },
      );
      if (parseToolResult(raw).isError === true) throw new Error('The program did not go on.');
    } catch (error) {
      // A program that cannot be let go on is not left stopped for whoever reads its state to take for the user's doing:
      // it is ended, and a new one is started at the next look.
      this.deps.logger.warn(
        'DeskDive did not go on after a stop of the engine, so it was ended',
        describe(error),
      );
      this.drop(client);
    }
  }

  /** For the quit of the app: ends the program, and nothing starts it again. */
  shutdown(): void {
    this.shut = true;
    this.release();
  }

  /** Ends the program for now. It is started again when it is next asked for. */
  release(): void {
    this.letGoOfAll();
  }

  /**
   * Ends the program and waits until it is gone, for what needs its file free (removing it): a program that was
   * asked to end is not gone yet. It does not wait for ever: one that stays is a failure, because the file of a
   * program that runs cannot be deleted, and whoever asked must not go on as if it were gone.
   */
  async terminate(timeoutMs: number = TERMINATE_MS): Promise<void> {
    this.letGoOfAll();
    // Also what was ended a moment ago and has not gone yet: its file is just as held.
    const waiting = [...this.retiring];
    if (waiting.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), timeoutMs);
    });
    try {
      const outcome = await Promise.race([
        Promise.all(waiting.map((client) => client.gone)).then(() => 'gone' as const),
        patience,
      ]);
      if (outcome === 'late') throw new Error('The screen engine did not end in time.');
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Ends every program there is, the one in use and the one that is starting, and tells what is starting that it is
   * not wanted any more. What was waiting for them is not held against the program, and not tried again.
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
      this.retire(one);
    }
  }

  /** Ends a program, and remembers it until it has really gone: until then its file cannot be deleted. */
  private retire(client: RpcClient): void {
    this.retiring.add(client);
    void client.gone.then(() => this.retiring.delete(client));
    client.close();
  }

  // -------------------------------------------------------------------------------------------------------------------

  private parse<T>(read: () => T): T {
    try {
      return read();
    } catch (error) {
      if (error instanceof DesktopError && error.code === 'crashed') {
        // What the program sent makes no sense: it is not trusted again until it is started afresh.
        this.deps.logger.warn('DeskDive sent something that was not understood', error.message);
        const client = this.client;
        if (client !== null) this.crashed(client);
      }
      throw error;
    }
  }

  private async call(
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    timeoutMs: number,
    options: { stopIfGivenUp?: boolean } = {},
  ): Promise<ToolResult> {
    // What was asked for before a stop is not sent after it: a resume that waited for the engine's own stop to be over
    // and was asked before the user's stop came in the meantime is not sent either, so the counter is taken first.
    const asked = this.stops;
    // A stop of the engine's own is under way: what is asked now comes after it, when the session has gone on, and is not
    // refused by a session that is stopped for a moment. Another one may follow the first: it waits until none is left.
    while (this.ownStopping !== null && !signal.aborted) {
      await waitUnless(this.ownStopping, signal);
    }
    const client = await this.ensure(signal);
    // A stop came while this call waited for its turn (or for the program to start): it is not sent after the stop.
    if (asked !== this.stops) throw failure('stopped');
    // A request of a signal that is aborted already is not sent, so there is nothing of it to stop.
    const sent = !signal.aborted;
    try {
      const raw = await client.request(
        'tools/call',
        { name: tool, arguments: args },
        { signal, timeoutMs },
      );
      return this.parse(() => parseToolResult(raw));
    } catch (error) {
      const failed = this.failureOf(error, client);
      // The task gave up on a step that is under way (it was cancelled): the program has the step, and a reply that
      // nobody waits for any more does not take it back. Only a stop does.
      if (options.stopIfGivenUp === true && sent && failed.code === 'stopped' && signal.aborted) {
        this.stopOwn();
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
          this.deps.logger.warn('DeskDive refused a request', error.code, error.message);
          return failure('rejected');
        }
      }
    }
    this.deps.logger.error('DeskDive failed in a way that was not expected', describe(error));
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
      this.deps.logger.warn('DeskDive could not be started', describe(error));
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
      this.deps.logger.warn('DeskDive could not be started', describe(error));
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
    if (this.client === client) this.client = null;
    this.retire(client);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 200) : 'unknown';
}

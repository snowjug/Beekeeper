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
  private readonly crashes: number[] = [];
  private readonly counted = new WeakSet<RpcClient>();
  /** What was last seen of the screen: where it is, for the marks that are drawn in its pixels. */
  private bounds: Rect | null = null;
  private shut = false;

  constructor(private readonly deps: DeskDiveDeps) {}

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
      if (error instanceof DesktopError && error.code === 'timeout') void this.stop();
      throw error;
    }
  }

  async show(shapes: readonly Shape[], signal: AbortSignal): Promise<void> {
    if (this.bounds === null && shapes.some((shape) => shape.type === 'box')) {
      await this.observe(signal, { small: true });
    }
    const wire = toWireShapes(shapes, this.bounds);
    await this.call('overlay_annotate', { shapes: [] }, signal, this.timeouts.actMs);
    if (wire.length > 0) {
      await this.call('overlay_annotate', { shapes: wire }, signal, this.timeouts.actMs);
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
      return parseSessionState(parseToolResult(raw));
    } catch {
      // A probe that fails is not news: the next real call finds out what is wrong, and counts it.
      return null;
    }
  }

  async resume(signal: AbortSignal): Promise<void> {
    await this.call('session_resume', {}, signal, this.timeouts.observeMs);
  }

  /**
   * Stops what the program does and lets go of every key and button. Never throws, and starts nothing. A program that
   * does not say, in so many words, that the session is over is not trusted to have stopped: it is ended.
   */
  async stop(): Promise<void> {
    const client = this.client;
    if (client === null || client.closed) return;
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
    } catch (error) {
      this.deps.logger.warn('DeskDive did not confirm the stop, so it was ended', describe(error));
      this.drop(client);
    }
  }

  /** For the quit of the app: ends the program, and nothing starts it again. */
  shutdown(): void {
    this.shut = true;
    this.release();
  }

  /** Ends the program for now, as removing its file needs. It is started again when it is next asked for. */
  release(): void {
    const client = this.client;
    this.client = null;
    // A program that starts afresh has seen nothing: where the screen was is not known until it looks.
    this.bounds = null;
    if (client === null) return;
    // Ending it on purpose is not the program failing: a call that was waiting is not held against it.
    this.counted.add(client);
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
    const client = await this.ensure(signal);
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
        void this.stop();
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
    this.starting ??= this.start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async start(): Promise<RpcClient> {
    const binary = this.deps.binary();
    if (binary === null) throw failure('unavailable');
    const since = this.now() - CRASH_WINDOW_MS;
    if (this.crashes.filter((at) => at > since).length >= CRASH_LIMIT) {
      this.deps.logger.warn('DeskDive keeps stopping, so it is not started again for now');
      throw failure('unavailable');
    }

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
      this.deps.logger.warn('DeskDive could not be started', describe(error));
      this.crashed(client);
      client.close();
      throw failure('unavailable');
    }
    this.client = client;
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
    client.close();
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 200) : 'unknown';
}

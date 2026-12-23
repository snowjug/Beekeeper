/**
 * A small JSON-RPC 2.0 client over a pipe of lines: one message per line, a reply matched to its request by id.
 * It knows nothing of the screen. What comes back from the program is data: it is read with care (a line that is
 * not JSON, a reply for nobody, a line of a size no reply has are all dealt with, none is trusted) and never copied
 * into a log or a message for a model.
 */
import type { Logger } from '@shared/logger';
import type { SidecarProcess } from './sidecar';

export type RpcFailureKind =
  /** The program answered with an error. */
  | 'error'
  /** It did not answer in time. */
  | 'timeout'
  /** The caller no longer wanted the answer (a stop). */
  | 'aborted'
  /** The program is gone, or the pipe to it is. */
  | 'closed'
  /** What the program wrote is not JSON-RPC. */
  | 'protocol';

export class RpcError extends Error {
  readonly kind: RpcFailureKind;
  readonly code: number | undefined;
  readonly data: unknown;

  constructor(kind: RpcFailureKind, message: string, code?: number, data?: unknown) {
    super(message);
    this.name = 'RpcError';
    this.kind = kind;
    this.code = code;
    this.data = data;
  }
}

export interface RpcClientOptions {
  /** The longest a reply may take, unless the call says otherwise. */
  timeoutMs: number;
  /** A line longer than this is no reply of this program: it is ended. */
  maxLineChars: number;
  logger: Logger;
}

export interface RequestOptions {
  /** The caller no longer wants the answer when this is aborted. */
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface Pending {
  resolve(result: unknown): void;
  reject(error: RpcError): void;
  cleanup(): void;
}

const MAX_LOGGED_CHARS = 200;

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_LOGGED_CHARS ? `${flat.slice(0, MAX_LOGGED_CHARS - 1)}\u2026` : flat;
}

export class RpcClient {
  private nextId = 1;
  private buffer = '';
  private reason: string | null = null;
  private readonly pending = new Map<number, Pending>();
  /** Settles when the program has really ended, which is later than it being asked to: ending it takes a moment. */
  readonly gone: Promise<void>;
  /** What the program was asked to end besides itself (what it started): done once it has been, failed when it could not be. */
  private teardown: Promise<void> = Promise.resolve();

  constructor(
    private readonly proc: SidecarProcess,
    private readonly options: RpcClientOptions,
  ) {
    proc.onOutput((text) => this.receive(text));
    // What the program writes to its error output can name a window or a control: the log is told how much, never what.
    proc.onLog((text) =>
      options.logger.debug(`DeskDive wrote ${text.length} characters to its error output`),
    );
    proc.onExit((reason) => this.end(reason, 'closed'));
    this.gone = new Promise<void>((resolve) => proc.onExit(() => resolve()));
  }

  get closed(): boolean {
    return this.reason !== null;
  }

  /** Why the program is gone, or null while it is not. */
  get closedReason(): string | null {
    return this.reason;
  }

  /**
   * Settles when the program is gone and what it started has been ended too, which can take longer than the program (`gone`
   * is the program alone). It rejects when what it started could not be ended.
   */
  get finished(): Promise<void> {
    return this.gone.then(() => this.teardown);
  }

  request(method: string, params?: unknown, options: RequestOptions = {}): Promise<unknown> {
    if (this.reason !== null) return Promise.reject(this.goneError());
    const { signal } = options;
    if (signal?.aborted === true) {
      return Promise.reject(new RpcError('aborted', 'The request was stopped before it was sent.'));
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        cleanup();
        reject(new RpcError('timeout', `${method} did not answer in time.`));
      }, options.timeoutMs ?? this.options.timeoutMs);
      const onAbort = (): void => {
        this.pending.delete(id);
        cleanup();
        reject(new RpcError('aborted', `${method} was stopped.`));
      };
      const cleanup = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, { resolve, reject, cleanup });
      try {
        this.send({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
      } catch {
        this.pending.delete(id);
        cleanup();
        this.end('the pipe to it closed', 'closed');
        reject(this.goneError());
      }
    });
  }

  /** A message that is not answered. Nothing happens once the program is gone. */
  notify(method: string, params?: unknown): void {
    if (this.reason !== null) return;
    try {
      this.send({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
    } catch {
      this.end('the pipe to it closed', 'closed');
    }
  }

  /** Ends the program and fails what waits for it. */
  close(): void {
    this.end('it was closed by Beekeeper', 'closed');
    this.kill();
  }

  /** Has the program ended, and remembers what that asks of the system besides it: `finished` tells when it is done. */
  private kill(): void {
    // An end that is asked for again is the answer of the last time that it was: what failed before is waited for, and is not
    // held against it, so that what could not be ended can be ended later.
    this.teardown = Promise.all([this.teardown.catch(() => undefined), this.proc.kill()]).then(
      () => undefined,
    );
    // Whoever waits for `finished` is told of a failure; nobody else is troubled by it.
    this.teardown.catch(() => undefined);
  }

  private send(message: unknown): void {
    this.proc.write(`${JSON.stringify(message)}\n`);
  }

  private goneError(): RpcError {
    return new RpcError('closed', `The program is gone (${this.reason ?? 'closed'}).`);
  }

  private end(reason: string, kind: 'closed' | 'protocol'): void {
    if (this.reason !== null) return;
    this.reason = reason;
    this.buffer = '';
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const entry of waiting) {
      entry.cleanup();
      entry.reject(
        kind === 'protocol'
          ? new RpcError(
              'protocol',
              `The program wrote something that is not JSON-RPC (${reason}).`,
            )
          : new RpcError('closed', `The program is gone (${reason}).`),
      );
    }
  }

  private tooLong(): void {
    this.options.logger.warn('DeskDive wrote a line longer than any reply, so it was ended');
    this.end('it wrote a line that is too long', 'protocol');
    this.kill();
  }

  private receive(text: string): void {
    if (this.reason !== null) return;
    this.buffer += text;
    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline === -1) break;
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > this.options.maxLineChars) return this.tooLong();
      this.handle(line);
      if (this.reason !== null) return;
    }
    if (this.buffer.length > this.options.maxLineChars) this.tooLong();
  }

  private handle(line: string): void {
    if (line.trim() === '') return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.options.logger.debug('DeskDive wrote a line that is not JSON');
      return;
    }
    if (typeof message !== 'object' || message === null || Array.isArray(message)) return;
    const record = message as Record<string, unknown>;
    // A request or a notification of the program: this client answers nothing and asks for nothing.
    if (typeof record['method'] === 'string') return;
    const id = record['id'];
    if (typeof id !== 'number') return;
    const entry = this.pending.get(id);
    if (entry === undefined) return;
    this.pending.delete(id);
    entry.cleanup();

    const failure = record['error'];
    if (typeof failure === 'object' && failure !== null) {
      const { code, message: text, data } = failure as Record<string, unknown>;
      entry.reject(
        new RpcError(
          'error',
          typeof text === 'string' ? clip(text) : 'The program refused.',
          typeof code === 'number' ? code : undefined,
          data,
        ),
      );
    } else if ('result' in record) {
      entry.resolve(record['result']);
    } else {
      entry.reject(new RpcError('protocol', 'The reply had neither a result nor an error.'));
    }
  }
}

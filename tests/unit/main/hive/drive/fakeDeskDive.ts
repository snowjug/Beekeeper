import type { SidecarLauncher } from '@main/hive/drive/sidecar';
import { FakeSidecar } from './fakeSidecar';

/** A one-pixel PNG: it is a picture as far as anything that reads the first bytes can tell. */
export const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export type FakeState =
  'ready' | 'listening' | 'running' | 'paused' | 'editing' | 'reviewing' | 'terminated';

const BLOCKED: ReadonlySet<FakeState> = new Set(['paused', 'editing', 'reviewing', 'terminated']);

interface Call {
  tool: string;
  args: Record<string, unknown>;
}

/** What the program says back: a connection, or the same kept back for a while. */
type Speaker = Pick<FakeSidecar, 'reply' | 'fail'>;

/**
 * DeskDive's side of the conversation, as far as Beekeeper meets it, written after the program's own source
 * (src/mcp.rs): the same shapes of replies, the same refusals while a session is paused, held for a review or
 * stopped, and `session_stop` answered at once. The tests of the engine talk to this instead of to a program.
 */
export class FakeDeskDive {
  state: FakeState = 'ready';
  /**
   * Grows at every interrupt of the session (a stop, a takeover, a double Escape) and never at a resume: the real
   * program does the same (`interrupt` in its control module), and Beekeeper tells its own stop from the user's by it.
   */
  generation = 1;
  /** The program does not say which generation it is in (another version of it, or a reply that is not as it should be). */
  omitGeneration = false;
  /**
   * How session_resume is answered: with the status of the session, as the program does, or with something that is not one;
   * 'error' is a result that says that it did not go on, and 'refused' is a refusal of the request itself (a protocol error).
   */
  resumeAnswer: 'status' | 'garbled' | 'stopped' | 'error' | 'refused' = 'status';
  /**
   * As the real program does: a status that is asked while a step runs is answered only when that step is over, which a stop
   * (or a takeover) brings about, and then with the state that the session is in by then.
   */
  statusWaitsForStep = false;
  name = 'deskdive';
  version = '0.3.0';
  png = TINY_PNG;
  width = 1280;
  height = 720;
  bounds = { x: 0, y: 0, width: 1920, height: 1080 };
  activeWindow: unknown = { id: '0x1', title: 'Untitled - Notepad', app: 'notepad', bounds: null };
  /** What the next desktop_act answers instead of doing it, once. */
  nextAct: 'reviewing' | 'failed' | 'nack' | null = null;
  /** Replaces the next picture's description and picture with this, as it is. */
  nextObserve: { text: string; image?: { data: string } } | null = null;
  /** The next picture is refused with this error. */
  nextRefusal: { code: number; message: string } | null = null;
  /** Tools whose requests are refused, as a protocol error, with this text whatever the state is. */
  readonly refusals = new Map<string, string>();
  /** The handshake is refused as a protocol error with this text. */
  initializeRefusal: string | null = null;
  /** How session_stop is answered: as the program does, or in a way that does not confirm that it stopped. */
  stopAnswer: 'confirmed' | 'nothing' | 'error' | 'still-running' = 'confirmed';
  /** How the next overlay_annotate calls are answered, one each; it is done when nothing is left to say otherwise. */
  readonly overlayAnswers: Array<'executed' | 'error'> = [];
  /** Tools that never answer. */
  readonly silent = new Set<string>();
  /** Tools whose answers are kept back (the program has done what was asked, the reply is on its way) until `releaseHeld()`. */
  readonly hold = new Set<string>();
  /** Tools that the program has been sent and has not got to yet: they are done, and answered, at `releaseDeferred()`. */
  readonly defer = new Set<string>();
  readonly calls: Call[] = [];
  initializes = 0;
  initialized = 0;
  private observations = 0;
  private held: Array<() => void> = [];
  private deferred: Array<() => void> = [];
  /** A step that the program was given and does not answer is running until something interrupts the session. */
  private stepRunning = false;
  private waitingStatus: Array<() => void> = [];

  attach(proc: FakeSidecar): void {
    proc.onMessage = (message) => this.handle(proc, message);
  }

  called(tool: string): Call[] {
    return this.calls.filter((call) => call.tool === tool);
  }

  /** Delivers the answers that were kept back. */
  releaseHeld(): void {
    for (const send of this.held.splice(0)) send();
  }

  /** The program gets to what it was sent while it was busy: it is done now, and answered. */
  releaseDeferred(): void {
    for (const run of this.deferred.splice(0)) run();
  }

  /** The user touches the mouse or the keyboard while a step is running: the program pauses itself. */
  userTakesOver(): void {
    this.interrupt('paused');
  }

  /** The user presses Escape twice: the program stops itself, in whatever state it was. */
  userStops(): void {
    this.interrupt('terminated');
  }

  private interrupt(state: FakeState): void {
    this.state = state;
    this.generation += 1;
    this.stepRunning = false;
    for (const answer of this.waitingStatus.splice(0)) answer();
  }

  private status() {
    return {
      state: this.state,
      session_id: 'session-1',
      generation_id: this.omitGeneration ? undefined : this.generation,
      scene_revision: this.generation - 1,
      observation_id: this.observations === 0 ? null : this.observations,
      next_seq: this.calls.length + 1,
      review_id: this.state === 'reviewing' ? 3 : null,
    };
  }

  private handle(proc: FakeSidecar, message: Record<string, unknown>): void {
    const id = message['id'];
    const method = message['method'];
    if (method === 'notifications/initialized') this.initialized += 1;
    if (typeof id !== 'number') return;
    if (method === 'initialize') {
      this.initializes += 1;
      if (this.initializeRefusal !== null) {
        proc.fail(id, -32000, this.initializeRefusal);
        return;
      }
      proc.reply(id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: this.name, version: this.version },
      });
      return;
    }
    if (method !== 'tools/call') {
      proc.fail(id, -32601, 'Method not found');
      return;
    }
    const params = (message['params'] ?? {}) as {
      name?: string;
      arguments?: Record<string, unknown>;
    };
    const tool = params.name ?? '';
    this.calls.push({ tool, args: params.arguments ?? {} });
    if (tool === 'desktop_act' && this.silent.has(tool)) this.stepRunning = true;
    if (tool === 'session_status' && this.statusWaitsForStep && this.stepRunning) {
      this.waitingStatus.push(() => this.answer(proc, id, tool));
      return;
    }
    if (this.silent.has(tool)) return;
    if (this.defer.has(tool)) {
      this.deferred.push(() => this.answer(proc, id, tool));
      return;
    }
    if (this.hold.has(tool)) {
      this.answer(
        {
          reply: (replyId, result) => this.held.push(() => proc.reply(replyId, result)),
          fail: (failId, code, text, data) =>
            this.held.push(() => proc.fail(failId, code, text, data)),
        },
        id,
        tool,
      );
      return;
    }
    this.answer(proc, id, tool);
  }

  private blocked(proc: Speaker, id: number): boolean {
    if (!BLOCKED.has(this.state)) return false;
    proc.fail(id, -32001, `Action blocked: the session is ${this.state}`, { state: this.state });
    return true;
  }

  private answer(proc: Speaker, id: number, tool: string): void {
    const refusal = this.refusals.get(tool);
    if (refusal !== undefined) {
      proc.fail(id, -32000, refusal);
      return;
    }
    switch (tool) {
      case 'session_status':
        proc.reply(id, this.result(this.status()));
        return;
      case 'session_stop':
        switch (this.stopAnswer) {
          case 'nothing':
            proc.reply(id, null);
            return;
          case 'error':
            proc.reply(id, this.result({ error: 'not now' }, true));
            return;
          case 'still-running':
            this.state = 'running';
            proc.reply(id, this.result(this.status()));
            return;
          case 'confirmed':
            this.interrupt('terminated');
            proc.reply(id, this.result(this.status()));
            return;
        }
        return;
      case 'session_resume':
        if (this.resumeAnswer === 'refused') {
          // The request itself is turned down, as a protocol error: the program has answered, and did nothing.
          proc.fail(id, -32602, 'Cannot resume');
          return;
        }
        if (this.resumeAnswer === 'error') {
          // The program could not go on: the session stays as it is, and the answer says that it is an error.
          proc.reply(id, this.result(this.status(), true));
          return;
        }
        if (this.resumeAnswer === 'stopped') {
          // It answers, and the session is stopped still.
          this.state = 'terminated';
          proc.reply(id, this.result(this.status()));
          return;
        }
        if (this.state !== 'running') this.state = 'ready';
        proc.reply(
          id,
          this.result(this.resumeAnswer === 'garbled' ? { resumed: true } : this.status()),
        );
        return;
      case 'desktop_observe': {
        if (this.blocked(proc, id)) return;
        if (this.nextRefusal !== null) {
          const refusal = this.nextRefusal;
          this.nextRefusal = null;
          proc.fail(id, refusal.code, refusal.message);
          return;
        }
        this.observations += 1;
        const meta = {
          observation_id: this.observations,
          envelope: {
            session_id: 'session-1',
            generation_id: this.omitGeneration ? undefined : this.generation,
            command_id: `mcp-${this.observations}`,
          },
          bounds: this.bounds,
          monitors: [{ id: 'screen', bounds: this.bounds, scale_factor: 1, primary: true }],
          active_window: this.activeWindow,
          pointer: null,
          width: this.width,
          height: this.height,
        };
        const taken = this.nextObserve;
        this.nextObserve = null;
        proc.reply(id, {
          content: [
            { type: 'text', text: taken === null ? JSON.stringify(meta) : taken.text },
            { type: 'image', mimeType: 'image/png', data: taken?.image?.data ?? this.png },
          ],
          isError: false,
        });
        return;
      }
      case 'desktop_act': {
        if (this.blocked(proc, id)) return;
        const outcome = this.nextAct;
        this.nextAct = null;
        if (outcome === 'reviewing') {
          this.state = 'reviewing';
          proc.reply(id, this.result({ status: 'reviewing', review_id: 3, reason: 'Destructive' }));
        } else if (outcome === 'failed') {
          proc.reply(
            id,
            this.result({ status: 'failed', reason: 'Could not click C:\\secret\\path' }, true),
          );
        } else if (outcome === 'nack') {
          proc.reply(
            id,
            this.result(
              { status: 'nack', reason: 'stale', current_generation: 1, current_revision: 0 },
              true,
            ),
          );
        } else {
          this.state = 'running';
          proc.reply(
            id,
            this.result({ status: 'executed', observation_id: this.observations, timings: {} }),
          );
        }
        return;
      }
      case 'overlay_annotate':
        if (this.blocked(proc, id)) return;
        if (this.overlayAnswers.shift() === 'error') {
          // A tool that could not do what it was asked answers with a result that says so, and not with a protocol error.
          proc.reply(
            id,
            this.result({ status: 'failed', reason: 'The overlay is not available' }, true),
          );
          return;
        }
        proc.reply(id, this.result({ status: 'executed', observation_id: this.observations }));
        return;
      default:
        proc.fail(id, -32602, 'Unknown tool');
    }
  }

  private result(data: unknown, failed = false) {
    return {
      content: [{ type: 'text', text: JSON.stringify(data) }],
      structuredContent: data,
      isError: failed,
    };
  }
}

export class FakeLauncher implements SidecarLauncher {
  readonly started: Array<{ binary: string; args: readonly string[]; proc: FakeSidecar }> = [];
  /** The next programs started end at once with this reason, as one that cannot start does. */
  failToStart: string | null = null;

  /** The next programs started never answer, as one that hangs at the start. */
  mute = false;

  /** The next programs started take their time to end once they are killed, as a real one does. */
  slowToGo = false;

  /** The next programs started are these, one each, in turn, instead of `deskdive`: each has a session of its own. */
  readonly replacements: FakeDeskDive[] = [];

  constructor(readonly deskdive: FakeDeskDive) {}

  start(binary: string, args: readonly string[]): FakeSidecar {
    const proc = new FakeSidecar();
    proc.exitOnKill = !this.slowToGo;
    this.started.push({ binary, args, proc });
    if (this.failToStart !== null) {
      proc.exit(this.failToStart);
      return proc;
    }
    if (!this.mute) (this.replacements.shift() ?? this.deskdive).attach(proc);
    return proc;
  }

  /** The program that was started last. */
  get last(): FakeSidecar {
    const item = this.started.at(-1);
    if (item === undefined) throw new Error('no program was started');
    return item.proc;
  }
}

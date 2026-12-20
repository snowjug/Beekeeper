/**
 * Watching for a user who takes over. The screen engine pauses itself the moment the user moves the mouse or presses
 * a key (that is the safety: nothing more is injected), and stops itself when the user presses Escape twice. It has
 * no way to say so; it only answers when it is asked. So while a task works the screen the engine is asked, a few
 * times a second, what state it is in, and what the user did is told to whoever must react: the task is paused, or
 * everything is stopped. Asking never starts the engine, and an answer that does not come is no news.
 */
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import type { EngineState } from '@shared/hive/drive';

/** The user took the mouse or keyboard (the engine paused itself), or stopped the engine. */
export type Takeover = 'paused' | 'stopped';

export interface TakeoverWatchDeps {
  /** What state the engine is in, without starting it; null when it is not running or does not answer. */
  peek: (signal: AbortSignal) => Promise<EngineState | null>;
  /** The user took over while the task worked the screen. Called once per takeover. */
  react: (taskId: string, what: Takeover) => void;
  logger: Logger;
  /** How long between two questions to the engine. */
  intervalMs?: number;
}

const DEFAULT_INTERVAL_MS = 250;

interface Watched {
  taskId: string;
  timer: ReturnType<typeof setTimeout> | null;
  abort: AbortController;
  /** What the user was last said to have done: it is not said twice, and is forgotten when the engine goes on. */
  told: Takeover | null;
  /** Grows each time the engine is let go on: a probe that was sent before saw the engine as it was. */
  epoch: number;
}

export class TakeoverWatch {
  private current: Watched | null = null;

  constructor(private readonly deps: TakeoverWatchDeps) {}

  /** A task has begun to work the screen. Only one task runs at a time: this is the one that is watched. */
  begin(taskId: string): void {
    if (this.current?.taskId === taskId) return;
    this.end();
    const watched: Watched = {
      taskId,
      timer: null,
      abort: new AbortController(),
      told: null,
      epoch: 0,
    };
    this.current = watched;
    this.schedule(watched);
  }

  /** The task is over (or everything is: no id). A watch for another task is left alone. */
  end(taskId?: string): void {
    const watched = this.current;
    if (watched === null || (taskId !== undefined && watched.taskId !== taskId)) return;
    this.current = null;
    if (watched.timer !== null) clearTimeout(watched.timer);
    watched.abort.abort();
  }

  isWatching(taskId: string): boolean {
    return this.current?.taskId === taskId;
  }

  /**
   * The user let the task go on and the engine did. What was told of a takeover is old news from now on, so that a
   * second takeover is told even when no poll saw the engine go on in between, and so is what a probe that was under
   * way saw.
   */
  resumed(taskId: string): void {
    const watched = this.current;
    if (watched === null || watched.taskId !== taskId) return;
    watched.told = null;
    watched.epoch += 1;
  }

  /** A tool met a takeover (a step that was refused because the user took over): said at once, not at the next poll. */
  seen(taskId: string, what: Takeover): void {
    const watched = this.current;
    if (watched === null || watched.taskId !== taskId) return;
    this.tell(watched, what);
  }

  private schedule(watched: Watched): void {
    watched.timer = setTimeout(() => {
      void this.poll(watched);
    }, this.deps.intervalMs ?? DEFAULT_INTERVAL_MS);
  }

  private async poll(watched: Watched): Promise<void> {
    watched.timer = null;
    const epoch = watched.epoch;
    let state: EngineState | null;
    try {
      state = await this.deps.peek(watched.abort.signal);
    } catch {
      state = null;
    }
    if (this.current !== watched) return;
    // The engine went on while the probe was under way: what it saw is what the engine was.
    if (watched.epoch === epoch) {
      if (state === 'paused') this.tell(watched, 'paused');
      else if (state === 'stopped') this.tell(watched, 'stopped');
      else if (state !== null) watched.told = null;
    }
    if (this.current === watched) this.schedule(watched);
  }

  private tell(watched: Watched, what: Takeover): void {
    if (watched.told === what) return;
    watched.told = what;
    try {
      this.deps.react(watched.taskId, what);
    } catch (error) {
      this.deps.logger.warn('Something that reacts to a takeover failed', failureForLog(error));
    }
    // After a stop there is nothing left to watch: the task is about to end.
    if (what === 'stopped') this.end(watched.taskId);
  }
}

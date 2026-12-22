/**
 * A world for the tests of focus mode (TO-16): a clock that a test moves, the real notifier over a notice that is only written down, and the real windows service over a PC that a test sets up, so that
 * what focus asks of the windows is what the windows service does with it.
 */
import type { ProbedWindow } from '@main/hive/drive/windows';
import { createFocus, type Focus, type FocusPolicy } from '@main/hive/tools/focus/service';
import { createNotifier, type Notifier } from '@main/notifier';
import { NOW, windowsWorld, type WindowsWorld } from '../windows/support';

export const MINUTE = 60_000;

/** Something that was due at a time of the clock that only goes forward, run by the clock when that time comes. */
interface Task {
  at: number;
  run: () => void;
}

/**
 * The two clocks of a PC: the one that tells the time (`now`: it goes on while the PC sleeps, and may be set back) and the one that only goes forward (`mono`: what timers are made of). Moving the time on moves
 * both; `jump` sets the clock that tells the time alone, as a sleep (forwards) or a change of the time (backwards) does.
 */
export class FakeClock {
  now = NOW;
  mono = 0;
  private tasks = new Set<Task>();

  readonly monotonic = (): number => this.mono;

  readonly schedule = (run: () => void, ms: number): (() => void) => {
    const task: Task = { at: this.mono + ms, run };
    this.tasks.add(task);
    return () => {
      this.tasks.delete(task);
    };
  };

  /** How many things are waiting for their time. */
  pending(): number {
    return this.tasks.size;
  }

  /** Sets the clock that tells the time forward or back, and nothing else: the PC slept, or the time was set. */
  jump(ms: number): void {
    this.now += ms;
  }

  /** Lets what is under way finish: the answers of the PC are promises. */
  async settle(): Promise<void> {
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  }

  /** Moves the time on, running what falls due in the order of its time, and lets each finish before the next. */
  async advance(ms: number): Promise<void> {
    const until = this.mono + ms;
    for (;;) {
      const due = [...this.tasks].filter((task) => task.at <= until).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      this.tasks.delete(due);
      this.now += Math.max(0, due.at - this.mono);
      this.mono = Math.max(this.mono, due.at);
      due.run();
      await this.settle();
    }
    this.now += until - this.mono;
    this.mono = until;
  }
}

export interface Shown {
  title: string;
  body: string;
}

export interface FocusWorld {
  focus: Focus;
  clock: FakeClock;
  notifier: Notifier;
  /** The notices that were shown. */
  shown: Shown[];
  policy: FocusPolicy;
  /** Whether a private session is on. */
  privateSession: { on: boolean };
  /** The windows of the PC; undefined when the arranging of windows is not there. */
  windows: WindowsWorld | undefined;
  signal: AbortSignal;
}

export function focusWorld(
  options: {
    windows?: readonly ProbedWindow[] | false;
    policy?: Partial<FocusPolicy>;
    windowsOff?: boolean;
  } = {},
): FocusWorld {
  const clock = new FakeClock();
  const shown: Shown[] = [];
  const notifier = createNotifier({
    supported: () => true,
    show: ({ title, body }) => {
      shown.push({ title, body });
    },
  });
  const windows =
    options.windows === false || options.windows === undefined
      ? undefined
      : windowsWorld(options.windows, {
          hideMinimized: true,
          policy: { enabled: options.windowsOff !== true },
        });
  const policy: FocusPolicy = { enabled: true, readOnly: false, apps: [], ...options.policy };
  const privateSession = { on: false };
  const focus = createFocus({
    policy: () => policy,
    now: () => clock.now,
    monotonic: clock.monotonic,
    schedule: clock.schedule,
    notifier,
    isPrivate: () => privateSession.on,
    ...(windows === undefined ? {} : { windows: windows.arranger }),
  });
  return {
    focus,
    clock,
    notifier,
    shown,
    policy,
    privateSession,
    windows,
    signal: new AbortController().signal,
  };
}

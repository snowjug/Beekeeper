/**
 * How tasks ended (ME-04): a listener of the Queen's tasks that keeps what a task came to, and nothing that it was about. It looks at every view of a task, because the view of the
 * end has forgotten some of what happened (the question that was asked, the screen that was used): what shows is latched while it shows. The ticket is taken at the first view of a task,
 * which is when it is admitted: a private session that began and ended, a switch that was turned, or a forget that was asked for while the task ran, makes the record stale and it is
 * not made, whatever the task came to say of itself (the task's own word for being private is taint, and says nothing of a session that overlapped it).
 *
 * What is kept is a record of numbers, flags and names of tools that the toolbox knows (`canonicalNames`): never the request, an answer, a model's name, a warning, a name that a model wrote.
 */
import { failureForLog } from '@shared/failure';
import { isTaskFinished, type TaskView } from '@shared/hive/task';
import {
  LEARNED_LIMITS,
  OutcomeSchema,
  type Outcome,
  type OutcomeResult,
} from '@shared/hive/extras/learned';
import type { Logger } from '@shared/logger';
import type { TaskViewInfo } from '../../queen/manager';
import { ASK_TOOL, canonicalNames, isPlannerTool, isScreenKind, kindOfTool } from './names';

export interface OutcomeRecorderDeps {
  /** Keeps an outcome, if the ticket is still good. It resolves whatever came of it: a refusal is not an error. */
  record: (outcome: Outcome, ticket: number) => Promise<unknown>;
  /** What is taken when a task is admitted: the epoch of what is learned. */
  ticket: () => number;
  /** The names of the tools that the toolbox has, whether they are offered now or not: a step that a bee took is of a tool that the Queen is not offered, and the tools of the screen are put away when the task is over. */
  toolNames: () => readonly string[];
  logger: Logger;
  now?: () => number;
}

/** What is known of a task that has not ended. */
interface Latch {
  ticket: number;
  asked: boolean;
  screen: boolean;
}

/** How many tasks are watched at once, and how many ended ones are remembered to be kept once: far more than the one task at a time that there is. */
const WATCHED = 16;
const REMEMBERED = 128;

const RESULTS: Readonly<Record<string, OutcomeResult>> = {
  succeeded: 'succeeded',
  failed: 'failed',
  cancelled: 'cancelled',
};

export class OutcomeRecorder {
  private readonly latches = new Map<string, Latch>();
  private readonly ended = new Set<string>();

  constructor(private readonly deps: OutcomeRecorderDeps) {}

  /** The listener of `TaskManager.onChange`. It never throws. */
  readonly onTask = (view: TaskView, info: TaskViewInfo): void => {
    try {
      this.see(view, info);
    } catch (error) {
      this.deps.logger.warn(
        'A task could not be looked at for what it came to',
        failureForLog(error),
      );
    }
  };

  private see(view: TaskView, info: TaskViewInfo): void {
    if (this.ended.has(view.id)) return;
    let latch = this.latches.get(view.id);
    if (latch === undefined) {
      latch = { ticket: this.deps.ticket(), asked: false, screen: false };
      this.latches.set(view.id, latch);
      while (this.latches.size > WATCHED) {
        const oldest = this.latches.keys().next();
        if (oldest.done === true) break;
        this.latches.delete(oldest.value);
      }
    }
    if (view.question !== undefined) latch.asked = true;
    if (view.usingScreen === true) latch.screen = true;
    if (!isTaskFinished(view.state)) return;

    // A task is kept once: a view of the end that is told again changes nothing.
    this.latches.delete(view.id);
    this.ended.add(view.id);
    while (this.ended.size > REMEMBERED) {
      const oldest = this.ended.values().next();
      if (oldest.done === true) break;
      this.ended.delete(oldest.value);
    }
    // A private task is not kept, as it is kept in no list of the finished tasks.
    if (info.isPrivate) return;
    const outcome = this.outcomeOf(view, latch);
    if (outcome === null) return;
    this.deps.record(outcome, latch.ticket).catch((error: unknown) => {
      this.deps.logger.warn('How a task ended could not be kept', failureForLog(error));
    });
  }

  private outcomeOf(view: TaskView, latch: Latch): Outcome | null {
    const result = RESULTS[view.state];
    if (result === undefined) return null;
    const names = canonicalNames(this.deps.toolNames());
    const tried: string[] = [];
    const done: string[] = [];
    let problems = 0;
    let asked = latch.asked;
    for (const step of view.steps) {
      if (step.state !== 'done') problems += 1;
      const name = names.get(step.tool);
      if (name === undefined) continue;
      if (name === ASK_TOOL) asked = true;
      if (isPlannerTool(name)) continue;
      if (!tried.includes(name)) tried.push(name);
      if (step.state === 'done' && !done.includes(name)) done.push(name);
    }
    const kinds: string[] = [];
    for (const name of tried) {
      const kind = kindOfTool(name);
      if (kind !== null && !kinds.includes(kind)) kinds.push(kind);
    }
    const now = this.deps.now?.() ?? Date.now();
    const seconds = Math.round(((view.endedAt ?? now) - view.startedAt) / 1000);
    const outcome: Outcome = {
      id: view.id,
      at: Math.max(0, Math.round(view.endedAt ?? now)),
      result,
      kinds: kinds.slice(0, LEARNED_LIMITS.kinds),
      tools: done.slice(0, LEARNED_LIMITS.tools),
      steps: Math.min(99, view.steps.length),
      problems: Math.min(99, problems),
      asked,
      screen: latch.screen || kinds.some(isScreenKind),
      bees: Math.min(9, view.agents?.length ?? 0),
      seconds: Math.max(0, Math.min(3600, seconds)),
    };
    // What is kept is what the file reads: a record that is not one is not made.
    return OutcomeSchema.safeParse(outcome).success ? outcome : null;
  }
}

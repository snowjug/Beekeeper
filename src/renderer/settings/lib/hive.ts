/**
 * The words and the choices of the page of the Hive in Settings (AG-15, AG-16, UX-11), as pure functions: how long something took, what the models were asked and what that came to, which bees a task has and
 * which steps are shown for the one that was chosen. Nothing here reads the page or the main process.
 */
import type { LiveAgent, LiveStep, LiveTask, PublicLiveTask } from '@shared/hive/activity';
import { CUSTOM_ID, type CustomBee } from '@shared/hive/agents/custom';
import type { RoleStats } from '@shared/hive/monitor';
import type { AgentState, AgentUsage, StepState, TaskState } from '@shared/hive/task';
import { pluralize } from './format';
import { formatUsd } from './routing';

/** What the state of a task is called. */
export const TASK_WORDS: Readonly<Record<TaskState, string>> = {
  running: 'Working',
  paused: 'Paused',
  succeeded: 'Done',
  failed: "Couldn't finish",
  cancelled: 'Stopped',
};

/** What the state of a bee, or of the Queen, is called. */
export type CellState = AgentState | 'paused';

export const CELL_WORDS: Readonly<Record<CellState, string>> = {
  working: 'Working',
  paused: 'Paused',
  done: 'Done',
  failed: 'Did not finish',
  stopped: 'Stopped',
};

/** What the state of a step is called. */
export const STEP_WORDS: Readonly<Record<StepState, string>> = {
  running: 'Working',
  done: 'Done',
  refused: 'Not allowed',
  denied: 'Not allowed',
  declined: 'You said no',
  stopped: 'Stopped',
  failed: 'Did not work',
};

/**
 * What a role is called in the figures of the history: the fixed words for the Queen and the built-in bees, and, for a bee that the user made, the name that it has in their settings now, said as the
 * cards say it (the record keeps no name, only the id, so that nothing of what the user wrote is in it). A bee whose id is not among theirs any more was removed.
 */
export function roleName(
  stats: Pick<RoleStats, 'role' | 'name'>,
  bees: ReadonlyArray<Pick<CustomBee, 'id' | 'name'>>,
): string {
  if (!CUSTOM_ID.test(stats.role)) return stats.name;
  const mine = bees.find((bee) => bee.id === stats.role);
  return mine === undefined ? 'A bee that was removed' : `${mine.name} (custom bee)`;
}

const NONE = '—';

/** "4 s", "1 min 05 s" and "1 h 2 min": how long it took, as a whole number of seconds; a dash for what is not known. */
export function durationText(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return NONE;
  if (ms < 1000) return 'under 1 s';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
  const hours = Math.floor(minutes / 60);
  const left = minutes % 60;
  return left === 0 ? `${hours} h` : `${hours} h ${left} min`;
}

/** "+4s", "+1m 05s": when a step came, counted from the start of the task, as the card in the bar says it. */
export function offsetText(from: number, at: number): string {
  const seconds = Math.max(0, Math.round((at - from) / 1000));
  if (seconds < 60) return `+${seconds}s`;
  return `+${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

const count = (value: number): string => value.toLocaleString('en-US');

const asked = (usage: AgentUsage | undefined): usage is AgentUsage =>
  usage !== undefined && usage.requests > 0;

/** The tokens that went in and came out, in all; a dash when no model was asked. */
export function tokensText(usage: AgentUsage | undefined): string {
  return asked(usage) ? count(usage.inputTokens + usage.outputTokens) : NONE;
}

/** What the requests cost, as an estimate at the prices that were entered, and what could not be priced; a dash when no model was asked. */
export function costText(usage: AgentUsage | undefined): string {
  if (!asked(usage)) return NONE;
  if (usage.unpricedRequests >= usage.requests) return 'no price';
  const estimate = usage.costUsd > 0 ? `about ${formatUsd(usage.costUsd)}` : formatUsd(0);
  return usage.unpricedRequests > 0
    ? `${estimate}, not counting ${pluralize(usage.unpricedRequests, 'request')} with no price`
    : estimate;
}

/** What the models were asked, in a sentence. */
export function usageText(usage: AgentUsage | undefined): string {
  if (!asked(usage)) return 'No model was asked';
  const money =
    usage.unpricedRequests >= usage.requests ? 'no price entered, so no estimate' : costText(usage);
  return `${pluralize(usage.requests, 'request')}, ${count(usage.inputTokens + usage.outputTokens)} tokens, ${money}`;
}

/** The Queen, or one of her bees: a cell of the hive. */
export interface AgentCell {
  /** `QUEEN_CELL`, or the id of the bee ("scout-1"). */
  id: string;
  name: string;
  state: CellState;
  /** How many steps it took. */
  steps: number;
  usage?: AgentUsage;
  /** How long it took, when it is over. */
  ms?: number;
}

export const QUEEN_CELL = 'queen';

const QUEEN_STATE: Readonly<Record<TaskState, CellState>> = {
  running: 'working',
  paused: 'paused',
  succeeded: 'done',
  failed: 'failed',
  cancelled: 'stopped',
};

/** "Scout Bee 2" when a task has two scouts, and "Scout Bee" when it has one. */
function nameOf(agent: LiveAgent, all: readonly LiveAgent[]): string {
  if (all.filter((other) => other.role === agent.role).length < 2) return agent.name;
  const number = /(\d+)$/.exec(agent.id)?.[1];
  return number === undefined ? agent.name : `${agent.name} ${number}`;
}

/**
 * The cells of the hive of a task: the Queen first, with the steps that no bee took (the task's own count less the bees', so that it holds when only the newest steps are held), and then each bee in
 * the order that it was asked.
 */
export function agentCells(task: PublicLiveTask): AgentCell[] {
  const taken = task.agents.reduce((sum, agent) => sum + agent.steps, 0);
  const queen: AgentCell = {
    id: QUEEN_CELL,
    name: 'Queen',
    state: QUEEN_STATE[task.state],
    steps: Math.max(0, task.stepCount - taken),
    ...(task.usage === undefined ? {} : { usage: task.usage }),
  };
  const bees = task.agents.map((agent): AgentCell => ({
    id: agent.id,
    name: nameOf(agent, task.agents),
    state: agent.state,
    steps: agent.steps,
    ...(agent.usage === undefined ? {} : { usage: agent.usage }),
    ...(agent.endedAt === undefined ? {} : { ms: Math.max(0, agent.endedAt - agent.startedAt) }),
  }));
  return [queen, ...bees];
}

/** The steps that are shown: all of them, those of the Queen (that no bee took), or those of one bee. */
export function stepsOf(task: PublicLiveTask, agent: string | null): LiveStep[] {
  if (agent === null) return task.steps;
  if (agent === QUEEN_CELL) return task.steps.filter((step) => step.agent === undefined);
  return task.steps.filter((step) => step.agent === agent);
}

/**
 * Which of the tasks is shown, by its place in the list (-1 when there is none): the one that was chosen, if it is still there, else the first that is under way, else the newest. A private task
 * has no id to choose it by, and is shown only as that it is there.
 */
export function pickTask(tasks: readonly LiveTask[], chosen: string | null): number {
  if (tasks.length === 0) return -1;
  if (chosen !== null) {
    const found = tasks.findIndex((task) => !task.private && task.id === chosen);
    if (found >= 0) return found;
  }
  const running = tasks.findIndex((task) => task.state === 'running' || task.state === 'paused');
  return running >= 0 ? running : 0;
}

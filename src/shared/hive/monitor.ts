/**
 * What is kept of the tasks of the Queen, and what is made of it (AG-15, AG-16): a record of each task that is over, in numbers and the closed words of the states, and the figures of how each
 * of the roles did. A record holds no word of its task: not what was asked, what was said, what a step did or what a tool was called, so that the history is never a second copy of what a task held,
 * and what it tells (that a bee was asked, for how long, how it ended, what it cost) is all that it tells. A record is made by `recordOf` and checked through a strict schema, and nothing that is not one is made.
 */
import { z } from 'zod';
import { CUSTOM_ID } from './agents/custom';
import { BUILTIN_ROLES, ROLE_IDS } from './agents/roles';
import {
  AGENT_STATES,
  isTaskFinished,
  STEP_STATES,
  type AgentUsage,
  type StepState,
  type TaskView,
} from './task';

/** What the Queen herself is called among the roles. */
export const QUEEN = 'queen' as const;
/** The Queen, a built-in bee, or a bee that the user made (by its id). */
export type StatsRole = string;

/** How many records the history keeps: the newest. */
export const MAX_RECORDS = 200;
/** The most bees that a record holds (a task hands six parts at most). */
export const MAX_RECORD_AGENTS = 12;

/** More than any one task can come to, by a wide margin: what is above is not a record of one. */
const MAX_COUNT = 1_000_000;
const MAX_TOKENS = 1_000_000_000;
const MAX_COST_USD = 1_000_000;
/** About four hundred years, in milliseconds: what stands for a time in a record is below it. */
const MAX_TIME = 13_000_000_000_000;
const MAX_MS = 31 * 24 * 3_600_000;

const count = z.number().int().min(0).max(MAX_COUNT);

export const UsageSchema = z
  .object({
    requests: count,
    inputTokens: z.number().int().min(0).max(MAX_TOKENS),
    outputTokens: z.number().int().min(0).max(MAX_TOKENS),
    costUsd: z.number().min(0).max(MAX_COST_USD),
    unpricedRequests: count,
  })
  .strict();

const AgentRecordSchema = z
  .object({
    // A built-in bee, or one that the user made (a b and five letters or digits: an id and no word of theirs).
    role: z.union([z.enum(ROLE_IDS), z.string().regex(CUSTOM_ID)]),
    state: z.enum(AGENT_STATES),
    steps: count,
    ms: z.number().int().min(0).max(MAX_MS),
    usage: UsageSchema.optional(),
  })
  .strict();

const StepStatesSchema = z
  .object(Object.fromEntries(STEP_STATES.map((state) => [state, count.optional()])))
  .strict();

export const TASK_RECORD_STATES = ['succeeded', 'failed', 'cancelled'] as const;

export const TaskHistoryRecordSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
    startedAt: z.number().int().min(0).max(MAX_TIME),
    endedAt: z.number().int().min(0).max(MAX_TIME),
    state: z.enum(TASK_RECORD_STATES),
    steps: count,
    stepStates: StepStatesSchema,
    queen: z.object({ steps: count, usage: UsageSchema.optional() }).strict(),
    agents: z.array(AgentRecordSchema).max(MAX_RECORD_AGENTS),
  })
  .strict()
  .refine((record) => record.endedAt >= record.startedAt);

export type TaskHistoryRecord = z.infer<typeof TaskHistoryRecordSchema>;

export const emptyUsage = (): AgentUsage => ({
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  unpricedRequests: 0,
});

/** Dollars to a picodollar, as the meter keeps them (`src/shared/ai/usage.ts`): a sum of many small costs does not drift, and comes to what Settings > AI says of the same requests. */
const dollars = (value: number): number =>
  Math.round(value * 1_000_000_000_000) / 1_000_000_000_000;

/** What two counts of usage come to, as a new one: nothing is shared with either. */
export function addUsage(a: AgentUsage | undefined, b: AgentUsage | undefined): AgentUsage {
  const first = a ?? emptyUsage();
  const second = b ?? emptyUsage();
  return {
    requests: first.requests + second.requests,
    inputTokens: first.inputTokens + second.inputTokens,
    outputTokens: first.outputTokens + second.outputTokens,
    costUsd: dollars(first.costUsd + second.costUsd),
    unpricedRequests: first.unpricedRequests + second.unpricedRequests,
  };
}

const whole = (value: number, most: number): number =>
  Number.isFinite(value) ? Math.min(most, Math.max(0, Math.trunc(value))) : 0;

function usageOf(usage: AgentUsage | undefined): { usage: AgentUsage } | Record<string, never> {
  if (usage === undefined) return {};
  return {
    usage: {
      requests: whole(usage.requests, MAX_COUNT),
      inputTokens: whole(usage.inputTokens, MAX_TOKENS),
      outputTokens: whole(usage.outputTokens, MAX_TOKENS),
      costUsd: Number.isFinite(usage.costUsd)
        ? dollars(Math.min(MAX_COST_USD, Math.max(0, usage.costUsd)))
        : 0,
      unpricedRequests: whole(usage.unpricedRequests, MAX_COUNT),
    },
  };
}

/**
 * The record of a task that is over, made of its last view, or null for one that is not over. It is numbers and the closed words of the states: the steps of the Queen are those that no bee took, the time
 * of a bee is from its beginning to its end (to the end of the task when it has none), and what is not a record of a task (it does not read back) is not made.
 */
export function recordOf(view: TaskView): TaskHistoryRecord | null {
  if (!isTaskFinished(view.state) || view.endedAt === undefined) return null;
  const endedAt = view.endedAt;
  const stepStates: Partial<Record<StepState, number>> = {};
  for (const step of view.steps) stepStates[step.state] = (stepStates[step.state] ?? 0) + 1;
  const record = {
    id: view.id,
    startedAt: view.startedAt,
    endedAt,
    state: view.state,
    steps: view.steps.length,
    stepStates,
    queen: {
      steps: view.steps.filter((step) => step.agent === undefined).length,
      ...usageOf(view.usage),
    },
    agents: (view.agents ?? []).slice(0, MAX_RECORD_AGENTS).map((agent) => ({
      role: agent.role,
      state: agent.state,
      steps: whole(agent.steps, MAX_COUNT),
      ms: whole((agent.endedAt ?? endedAt) - agent.startedAt, MAX_MS),
      ...usageOf(agent.usage),
    })),
  };
  const parsed = TaskHistoryRecordSchema.safeParse(record);
  return parsed.success ? parsed.data : null;
}

/** How one role did over the records: the Queen over every task, a bee over every part that it took. */
export interface RoleStats {
  role: StatsRole;
  /** What it is called: fixed words of ours. */
  name: string;
  /** How many tasks (the Queen) or parts (a bee) there were. */
  tasks: number;
  succeeded: number;
  failed: number;
  /** Stopped or cancelled before the end. */
  stopped: number;
  steps: number;
  /** The time that they took, in milliseconds. */
  totalMs: number;
  usage: AgentUsage;
}

/** What a bee is called in the figures: fixed words for the Queen and the built-in bees, and for a bee that the user made (its name is theirs, and is not kept here: the page names it from the settings). */
const nameOf = (role: StatsRole): string =>
  role === QUEEN
    ? 'Queen'
    : (BUILTIN_ROLES.find((candidate) => candidate.id === role)?.name ?? 'A bee of your own');

const fresh = (role: StatsRole): RoleStats => ({
  role,
  name: nameOf(role),
  tasks: 0,
  succeeded: 0,
  failed: 0,
  stopped: 0,
  steps: 0,
  totalMs: 0,
  usage: emptyUsage(),
});

/** The figures of every role that took a part: the Queen first, and the bees in the order of the roles. */
export function statsOf(records: readonly TaskHistoryRecord[]): RoleStats[] {
  const byRole = new Map<StatsRole, RoleStats>();
  const of = (role: StatsRole): RoleStats => {
    const found = byRole.get(role);
    if (found !== undefined) return found;
    const made = fresh(role);
    byRole.set(role, made);
    return made;
  };
  for (const record of records) {
    const queen = of(QUEEN);
    queen.tasks += 1;
    if (record.state === 'succeeded') queen.succeeded += 1;
    else if (record.state === 'failed') queen.failed += 1;
    else queen.stopped += 1;
    queen.steps += record.queen.steps;
    queen.totalMs += record.endedAt - record.startedAt;
    queen.usage = addUsage(queen.usage, record.queen.usage);
    for (const agent of record.agents) {
      const bee = of(agent.role);
      bee.tasks += 1;
      if (agent.state === 'done') bee.succeeded += 1;
      else if (agent.state === 'failed') bee.failed += 1;
      else bee.stopped += 1;
      bee.steps += agent.steps;
      bee.totalMs += agent.ms;
      bee.usage = addUsage(bee.usage, agent.usage);
    }
  }
  // The Queen, the built-in bees in their order, and then every other that took a part (the bees of the user, one that was removed since too) by id.
  const known: StatsRole[] = [QUEEN, ...ROLE_IDS];
  const others = [...byRole.keys()].filter((role) => !known.includes(role)).sort();
  const order: StatsRole[] = [...known, ...others];
  return order.flatMap((role) => {
    const found = byRole.get(role);
    return found === undefined ? [] : [found];
  });
}

/** What share of the tasks or parts went well, or null when there were none. */
export function successRate(stats: Pick<RoleStats, 'tasks' | 'succeeded'>): number | null {
  return stats.tasks === 0 ? null : stats.succeeded / stats.tasks;
}

/** How long a task or a part took, on the average, in milliseconds, or null when there were none. */
export function averageMs(stats: Pick<RoleStats, 'tasks' | 'totalMs'>): number | null {
  return stats.tasks === 0 ? null : stats.totalMs / stats.tasks;
}

/** The newest records, once each (the newest of a repeated id), no more than `max`, newest first. */
export function keepNewest(
  records: readonly TaskHistoryRecord[],
  max: number = MAX_RECORDS,
): TaskHistoryRecord[] {
  const newest = new Map<string, TaskHistoryRecord>();
  for (const record of records) {
    const known = newest.get(record.id);
    if (known === undefined || record.endedAt > known.endedAt) newest.set(record.id, record);
  }
  return [...newest.values()].sort((a, b) => b.endedAt - a.endedAt).slice(0, max);
}

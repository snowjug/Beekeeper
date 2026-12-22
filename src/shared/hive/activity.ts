/**
 * What the page of the monitor (Settings > Hive) is told (AG-15, AG-16, UX-11): the tasks that run or ran lately, the figures of how each role did, and whether the history is being kept. Everything
 * that is sent is named here and copied field by field (`liveOf`), never spread from a view: a task that is private is no more than that it exists and how it stands, and a task that is not is the
 * words that its card already shows, its steps, its bees and what they used. What a model said, what the user is asked, the answer and the detail of a step are for the card in the bar, and are not sent.
 */
import { singleLine } from '../guardian/text';
import type { AgentId } from './agents/roles';
import type { RoleStats, TaskHistoryRecord } from './monitor';
import type { AgentState, AgentUsage, StepState, TaskState, TaskView } from './task';

/** How many of the newest steps of a task are sent. */
export const MAX_LIVE_STEPS = 100;
export const MAX_LIVE_INSTRUCTION_CHARS = 300;
/** How many of the newest records are sent apart from the figures, which are of all of them. */
export const RECENT_RECORDS = 20;

export interface LiveStep {
  id: string;
  /** What was called, in words: "set volume". */
  tool: string;
  summary: string;
  state: StepState;
  at: number;
  /** The bee that took the step, when it was not the Queen's own. */
  agent?: string;
}

export interface LiveAgent {
  id: string;
  role: AgentId;
  name: string;
  state: AgentState;
  startedAt: number;
  endedAt?: number;
  steps: number;
  usage?: AgentUsage;
}

/** A task that is private: it is there, and stands where it stands, and that is all. */
export interface PrivateLiveTask {
  private: true;
  id: 'private';
  state: TaskState;
}

export interface PublicLiveTask {
  private: false;
  id: string;
  instruction: string;
  state: TaskState;
  startedAt: number;
  endedAt?: number;
  model?: string;
  usingScreen?: true;
  /** How many steps the task took in all: `steps` holds the newest `MAX_LIVE_STEPS` of them. */
  stepCount: number;
  steps: LiveStep[];
  agents: LiveAgent[];
  /** What the Queen's own planner asked of the models. */
  usage?: AgentUsage;
}

export type LiveTask = PrivateLiveTask | PublicLiveTask;

/** What the page is told: a snapshot, with a number that grows, so that an older one that arrives late is not taken for the newer. */
export interface ActivitySnapshot {
  revision: number;
  /** The history is being kept: the switch is on and no private session is. */
  recording: boolean;
  /** A private session is on. */
  private: boolean;
  /** The task that runs, if one does, and the ones that ended lately, newest first. */
  tasks: LiveTask[];
  /** The newest records of the history. */
  recent: TaskHistoryRecord[];
  /** How each role did over every record that is kept. */
  roles: RoleStats[];
  /** How many records are kept. */
  kept: number;
}

const usageCopy = (usage: AgentUsage): AgentUsage => ({
  requests: usage.requests,
  inputTokens: usage.inputTokens,
  outputTokens: usage.outputTokens,
  costUsd: usage.costUsd,
  unpricedRequests: usage.unpricedRequests,
});

/**
 * The words of a step that asked the user a question (`ask_user`, in the words of the tool): its line holds the question that the model wrote, which is for the card in the bar and is not sent (it is
 * not in the view that is sent either), so the step is told as no more than that it asked.
 */
const ASKED_TOOL = 'ask user';
const ASKED_LINE = 'Asked you a question';

/** What the monitor is told of a task: see the head of this file. */
export function liveOf(view: TaskView, isPrivate: boolean): LiveTask {
  if (isPrivate) return { private: true, id: 'private', state: view.state };
  const steps = view.steps.slice(-MAX_LIVE_STEPS).map((step): LiveStep => ({
    id: step.id,
    tool: step.tool,
    summary: step.tool === ASKED_TOOL ? ASKED_LINE : step.summary,
    state: step.state,
    at: step.at,
    ...(step.agent === undefined ? {} : { agent: step.agent }),
  }));
  const agents = (view.agents ?? []).map((agent): LiveAgent => ({
    id: agent.id,
    role: agent.role,
    name: agent.name,
    state: agent.state,
    startedAt: agent.startedAt,
    ...(agent.endedAt === undefined ? {} : { endedAt: agent.endedAt }),
    steps: agent.steps,
    ...(agent.usage === undefined ? {} : { usage: usageCopy(agent.usage) }),
  }));
  return {
    private: false,
    id: view.id,
    instruction: singleLine(view.instruction, MAX_LIVE_INSTRUCTION_CHARS),
    state: view.state,
    startedAt: view.startedAt,
    ...(view.endedAt === undefined ? {} : { endedAt: view.endedAt }),
    ...(view.model === undefined ? {} : { model: view.model }),
    ...(view.usingScreen === true ? { usingScreen: true as const } : {}),
    stepCount: view.steps.length,
    steps,
    agents,
    ...(view.usage === undefined ? {} : { usage: usageCopy(view.usage) }),
  };
}

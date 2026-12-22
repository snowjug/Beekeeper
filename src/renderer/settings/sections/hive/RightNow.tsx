import { useState } from 'react';
import type { LiveStep, LiveTask, PublicLiveTask } from '@shared/hive/activity';
import { addUsage } from '@shared/hive/monitor';
import type { StepState, TaskState } from '@shared/hive/task';
import { Icon, type IconName } from '@renderer/components/Icon';
import { SettingRow, SettingsGroup, StatusPill, type PillTone } from '@renderer/components/forms';
import { formatWhen } from '../../lib/audit';
import {
  agentCells,
  CELL_WORDS,
  durationText,
  offsetText,
  pickTask,
  STEP_WORDS,
  stepsOf,
  TASK_WORDS,
  tokensText,
  usageText,
  type AgentCell,
  type CellState,
} from '../../lib/hive';

const ASKED = 'Models asked by the Queen and her bees';

/** The mark of a state, which is never the only sign of it: the words are there for those who do not see it. The pulse is a motion-safe class, so a system that asks for less motion gets a still dot. */
const MARKS: Readonly<Record<Exclude<CellState, 'working'>, { icon: IconName; tone: string }>> = {
  paused: { icon: 'pause', tone: 'text-fg-muted' },
  done: { icon: 'check', tone: 'text-success' },
  failed: { icon: 'warning', tone: 'text-danger' },
  stopped: { icon: 'stop', tone: 'text-fg-muted' },
};

function Pulse() {
  return (
    <span aria-hidden className="flex h-4 w-4 shrink-0 items-center justify-center">
      <span className="h-2 w-2 rounded-full bg-accent motion-safe:animate-pulse" />
    </span>
  );
}

function CellMark({ state }: { state: CellState }) {
  if (state === 'working') return <Pulse />;
  const { icon, tone } = MARKS[state];
  return (
    <span aria-hidden className={`flex h-4 w-4 shrink-0 items-center justify-center ${tone}`}>
      <Icon name={icon} size={13} />
    </span>
  );
}

const STEP_MARKS: Readonly<
  Record<Exclude<StepState, 'running'>, { icon: IconName; tone: string }>
> = {
  done: { icon: 'check', tone: 'text-success' },
  refused: { icon: 'shield', tone: 'text-warning-text' },
  denied: { icon: 'shield', tone: 'text-warning-text' },
  declined: { icon: 'close', tone: 'text-fg-muted' },
  stopped: { icon: 'stop', tone: 'text-fg-muted' },
  failed: { icon: 'warning', tone: 'text-danger' },
};

function StepMark({ state }: { state: StepState }) {
  if (state === 'running') return <Pulse />;
  const { icon, tone } = STEP_MARKS[state];
  return (
    <span aria-hidden className={`flex h-4 w-4 items-center justify-center ${tone}`}>
      <Icon name={icon} size={13} />
    </span>
  );
}

const TASK_PILLS: Readonly<Record<TaskState, { tone: PillTone; icon: IconName }>> = {
  running: { tone: 'info', icon: 'sparkle' },
  paused: { tone: 'neutral', icon: 'pause' },
  succeeded: { tone: 'success', icon: 'check' },
  failed: { tone: 'danger', icon: 'warning' },
  cancelled: { tone: 'neutral', icon: 'stop' },
};

export function TaskPill({ state }: { state: TaskState }) {
  const { tone, icon } = TASK_PILLS[state];
  return (
    <StatusPill tone={tone} icon={icon}>
      {TASK_WORDS[state]}
    </StatusPill>
  );
}

/** What a screen reader is told when the task stands somewhere else: the state, and nothing for each step or for the time that passes. */
const TOLD: Readonly<Record<TaskState, string>> = {
  running: 'The task is working',
  paused: 'The task is paused',
  succeeded: 'The task is done',
  failed: 'The task could not finish',
  cancelled: 'The task was stopped',
};

const when = (at: number): string => formatWhen(new Date(at).toISOString());

const CELL =
  'flex w-full min-w-0 flex-col gap-0.5 rounded-control px-2.5 py-1.5 text-left text-[12.5px] text-fg transition-colors hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[color:var(--bk-focus)] aria-pressed:bg-accent/15 aria-pressed:ring-1 aria-pressed:ring-accent/60';

function Cell({
  cell,
  chosen,
  onChoose,
}: {
  cell: AgentCell;
  chosen: boolean;
  onChoose: () => void;
}) {
  const tokens = tokensText(cell.usage);
  return (
    <li className="min-w-0">
      <button type="button" aria-pressed={chosen} className={CELL} onClick={onChoose}>
        <span className="flex min-w-0 items-center gap-1.5">
          <CellMark state={cell.state} />
          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{cell.name}</span>
          <span className="sr-only">: {CELL_WORDS[cell.state]}, </span>
        </span>
        <span className="text-fg-muted tabular-nums">
          {cell.steps} {cell.steps === 1 ? 'step' : 'steps'}
          {cell.ms === undefined ? '' : `, ${durationText(cell.ms)}`}
          {tokens === '—' ? '' : `, ${tokens} tokens`}
        </span>
      </button>
    </li>
  );
}

function Steps({
  task,
  cells,
  agent,
}: {
  task: PublicLiveTask;
  cells: readonly AgentCell[];
  agent: string | null;
}) {
  const shown = stepsOf(task, agent);
  const nameOf = (step: LiveStep): string | undefined =>
    step.agent === undefined ? undefined : cells.find((cell) => cell.id === step.agent)?.name;
  const cut = task.stepCount > task.steps.length;
  return (
    <div className="flex flex-col gap-1.5">
      {cut ? (
        <p className="text-[12px] text-fg-muted">
          Showing the newest {task.steps.length} of {task.stepCount} steps
        </p>
      ) : null}
      {shown.length === 0 ? (
        <p className="text-[12.5px] text-fg-muted">
          {agent === null ? 'No step yet.' : 'This agent has taken no step yet.'}
        </p>
      ) : (
        <ol aria-label="Steps" className="flex flex-col gap-1">
          {shown.map((step) => {
            const bee = nameOf(step);
            return (
              <li
                key={step.id}
                className="flex items-start gap-2 text-[12.5px] leading-[18px] text-fg"
              >
                <span className="w-14 shrink-0 text-fg-muted tabular-nums">
                  {offsetText(task.startedAt, step.at)}
                </span>
                <StepMark state={step.state} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {bee === undefined ? null : (
                    <span className="mr-1.5 rounded-control bg-raised px-1.5 py-0.5 text-[11.5px] font-medium">
                      {bee}
                    </span>
                  )}
                  {step.summary}
                  <span className="sr-only">: {STEP_WORDS[step.state]}</span>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** One task: how it stands, its bees as the cells of a hive that can be chosen, and the steps of the agent that is. */
function TaskDetail({ task, onInteract }: { task: PublicLiveTask; onInteract: () => void }) {
  const cells = agentCells(task);
  const [pick, setPick] = useState<{ task: string; agent: string } | null>(null);
  // What was chosen belongs to its task, and to a bee that is still there.
  const agent =
    pick !== null && pick.task === task.id && cells.some((cell) => cell.id === pick.agent)
      ? pick.agent
      : null;
  const choose = (next: string | null): void => {
    onInteract();
    setPick(next === null ? null : { task: task.id, agent: next });
  };
  const total = task.agents.reduce(
    (sum, bee) => addUsage(sum, bee.usage),
    addUsage(task.usage, undefined),
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="min-w-0">
        <p className="text-[14px] leading-5 font-medium text-fg [overflow-wrap:anywhere]">
          {task.instruction}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-fg-muted">
          <TaskPill state={task.state} />
          <span>
            {task.endedAt === undefined
              ? `Started ${when(task.startedAt)}`
              : `Took ${durationText(task.endedAt - task.startedAt)}`}
          </span>
          {task.model === undefined ? null : (
            <span className="min-w-0 [overflow-wrap:anywhere]">Model: {task.model}</span>
          )}
          {task.usingScreen === true ? <span>Using the screen</span> : null}
        </p>
        <p role="status" aria-label="Task status" className="sr-only">
          {TOLD[task.state]}
        </p>
      </div>
      <ul aria-label="Agents of this task" className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        <li className="min-w-0">
          <button
            type="button"
            aria-pressed={agent === null}
            className={`${CELL} justify-center font-medium`}
            onClick={() => choose(null)}
          >
            All agents
          </button>
        </li>
        {cells.map((cell) => (
          <Cell
            key={cell.id}
            cell={cell}
            chosen={agent === cell.id}
            onChoose={() => choose(cell.id === agent ? null : cell.id)}
          />
        ))}
      </ul>
      <Steps task={task} cells={cells} agent={agent} />
      <p className="text-[12.5px] text-fg-muted">
        {total.requests === 0
          ? 'No model was asked by the Queen or her bees.'
          : `${ASKED}: ${usageText(total)}`}
      </p>
    </div>
  );
}

function PrivateTask({ state }: { state: TaskState }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="flex flex-wrap items-center gap-2 text-[14px] font-medium text-fg">
        A private task
        <TaskPill state={state} />
      </p>
      <p className="text-[12.5px] text-fg-muted">Nothing of a private task is shown or kept.</p>
    </div>
  );
}

function TaskLine({
  task,
  chosen,
  onChoose,
}: {
  task: LiveTask;
  chosen: boolean;
  onChoose: () => void;
}) {
  if (task.private) {
    return (
      <li className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-[12.5px] text-fg">
        A private task
        <TaskPill state={task.state} />
      </li>
    );
  }
  return (
    <li>
      <button type="button" aria-pressed={chosen} className={`${CELL} gap-1`} onClick={onChoose}>
        <span className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{task.instruction}</span>
          <TaskPill state={task.state} />
        </span>
        <span className="text-fg-muted">
          {task.endedAt === undefined
            ? `Started ${when(task.startedAt)}`
            : `Took ${durationText(task.endedAt - task.startedAt)}`}
        </span>
      </button>
    </li>
  );
}

/**
 * What the Hive does right now (AG-15, UX-11): the task that runs, or the one that ended last, its bees as the cells of a hive, and the steps of the one that is chosen. Everything that it shows is what the
 * main process sent (`ActivitySnapshot`), and a private task is only that it is there.
 */
export function RightNowGroup({ tasks }: { tasks: readonly LiveTask[] }) {
  // What the user chose stays chosen (the page does not move to another task by itself once they have looked at one); until then it follows the task that runs.
  const [chosen, setChosen] = useState<string | null>(null);
  const at = pickTask(tasks, chosen);
  const task = at >= 0 ? tasks[at] : undefined;
  return (
    <SettingsGroup
      title="Right now"
      footer="The checks that Guardian Bee makes of a step are not counted here; Settings > AI has what the month cost in all."
    >
      {task === undefined ? (
        <SettingRow
          label="No task is running"
          description="When you give Beekeeper a task, its bees show here while they work, and the task stays here for a while after it ends."
        />
      ) : (
        <div className="flex flex-col gap-3 px-4 py-3">
          {tasks.length > 1 ? (
            <ul aria-label="Tasks" className="flex flex-col gap-1">
              {tasks.map((one, index) => (
                <TaskLine
                  key={one.private ? `private-${index}` : one.id}
                  task={one}
                  chosen={index === at}
                  onChoose={() => setChosen(one.private ? null : one.id)}
                />
              ))}
            </ul>
          ) : null}
          {task.private ? (
            <PrivateTask state={task.state} />
          ) : (
            <TaskDetail task={task} onInteract={() => setChosen(task.id)} />
          )}
        </div>
      )}
    </SettingsGroup>
  );
}

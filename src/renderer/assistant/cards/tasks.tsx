import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { TaskCard } from '@shared/cards';
import {
  isTaskFinished,
  MAX_AMENDMENT_CHARS,
  MAX_ANSWER_CHARS,
  type AgentState,
  type AgentView,
  type StepState,
  type TaskState,
  type TaskView,
} from '@shared/hive/task';
import type { WorkflowSaveTaskRefusal } from '@shared/hive/workflowPage';
import { Button, IconButton } from '@renderer/components/Button';
import { Icon, type IconName } from '@renderer/components/Icon';
import { useController } from '../context';
import { Markdown } from '../Markdown';
import { useAssistantStore } from '../store';
import { CardShell } from './CardShell';

const HEADLINE: Record<TaskState, string> = {
  running: 'Working',
  paused: 'Paused',
  succeeded: 'Done',
  failed: "Couldn't finish",
  cancelled: 'Stopped',
};

const HEADER_ICON: Record<TaskState, IconName> = {
  running: 'sparkle',
  paused: 'pause',
  succeeded: 'check',
  failed: 'warning',
  cancelled: 'stop',
};

/** What a step's state is called, for people who do not see its icon. */
const STEP_WORDS: Record<StepState, string> = {
  running: 'Working',
  done: 'Done',
  refused: 'Not allowed',
  denied: 'Not allowed',
  declined: 'You said no',
  stopped: 'Stopped',
  failed: 'Did not work',
};

const STEP_ICON: Record<Exclude<StepState, 'running'>, { icon: IconName; tone: string }> = {
  done: { icon: 'check', tone: 'text-success' },
  refused: { icon: 'shield', tone: 'text-warning-text' },
  denied: { icon: 'shield', tone: 'text-warning-text' },
  declined: { icon: 'close', tone: 'text-fg-muted' },
  stopped: { icon: 'stop', tone: 'text-fg-muted' },
  failed: { icon: 'warning', tone: 'text-danger' },
};

/** "+4s", "+1m 05s": when something happened, counted from the start of the task. */
export function elapsedText(from: number, at: number): string {
  const seconds = Math.max(0, Math.round((at - from) / 1000));
  if (seconds < 60) return `+${seconds}s`;
  return `+${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

/** The bee that took a step, by its name, when the step was not the Queen's own. */
function beeOf(task: TaskView, agent: string | undefined): AgentView | undefined {
  return agent === undefined ? undefined : task.agents?.find((bee) => bee.id === agent);
}

/** The one line that says what is going on right now. */
export function statusLine(task: TaskView): string {
  if (isTaskFinished(task.state)) return '';
  // The newest step that runs: while a bee takes a part, the Queen's line that handed it over runs as well, and it is the bee's step that is going on.
  const running = task.steps.findLast((step) => step.state === 'running');
  if (task.question !== undefined) return 'Waiting for your answer';
  if (task.state === 'paused') {
    return running === undefined ? 'Paused. Nothing is running.' : 'Pausing after this step...';
  }
  if (running === undefined) return 'Thinking...';
  // A step that a bee takes says which bee takes it.
  const bee = beeOf(task, running.agent);
  return bee === undefined ? running.summary : `${bee.name}: ${running.summary}`;
}

/** What the state of a bee is called, for people who do not see its mark. */
const AGENT_WORDS: Record<AgentState, string> = {
  working: 'Working',
  done: 'Done',
  failed: 'Did not finish',
  stopped: 'Stopped',
};

function BeeMark({ state }: { state: AgentState }) {
  if (state === 'working') {
    return (
      <span aria-hidden className="flex h-4 w-4 items-center justify-center">
        <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
      </span>
    );
  }
  const { icon, tone } =
    state === 'done'
      ? ({ icon: 'check', tone: 'text-success' } as const)
      : state === 'failed'
        ? ({ icon: 'warning', tone: 'text-danger' } as const)
        : ({ icon: 'stop', tone: 'text-fg-muted' } as const);
  return (
    <span aria-hidden className={`flex h-4 w-4 items-center justify-center ${tone}`}>
      <Icon name={icon} size={13} />
    </span>
  );
}

/** The bees that took a part of the task, in the order that they were asked, and where each stands: fixed words and numbers, never what a bee was asked or said. */
function Bees({ task }: { task: TaskView }) {
  if (task.agents === undefined || task.agents.length === 0) return null;
  return (
    <ul aria-label="Bees" className="mt-2 flex flex-wrap gap-1.5">
      {task.agents.map((bee) => (
        <li
          key={bee.id}
          className="inline-flex items-center gap-1.5 rounded-control bg-raised px-2.5 py-1 text-[12.5px] text-fg"
        >
          <BeeMark state={bee.state} />
          <span className="font-medium">{bee.name}</span>
          <span className="sr-only">: {AGENT_WORDS[bee.state]}, </span>
          <span className="text-fg-muted tabular-nums">
            {bee.steps} {bee.steps === 1 ? 'step' : 'steps'}
          </span>
        </li>
      ))}
    </ul>
  );
}

function StepMark({ state }: { state: StepState }) {
  if (state === 'running') {
    return (
      <span aria-hidden className="flex h-4 w-4 items-center justify-center">
        <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
      </span>
    );
  }
  const { icon, tone } = STEP_ICON[state];
  return (
    <span aria-hidden className={`flex h-4 w-4 items-center justify-center ${tone}`}>
      <Icon name={icon} size={14} />
    </span>
  );
}

/** The steps taken so far, oldest first, written by Beekeeper and never by a model. */
function Timeline({ task }: { task: TaskView }) {
  const [open, setOpen] = useState(false);
  if (task.steps.length === 0) return null;
  return (
    <div className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="inline-flex items-center gap-1 rounded-control text-[12.5px] font-medium text-fg-muted hover:text-fg"
      >
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={14} />
        {open ? 'Hide steps' : `Show steps (${task.steps.length})`}
      </button>
      {open ? (
        <ol aria-label="Steps" className="mt-1.5 space-y-1.5">
          {task.steps.map((step) => {
            const bee = beeOf(task, step.agent);
            return (
              <li key={step.id} className="flex items-start gap-2 text-[13px] text-fg">
                <StepMark state={step.state} />
                <span className="min-w-0 flex-1 break-words" data-selectable="true">
                  <span className="sr-only">{STEP_WORDS[step.state]}: </span>
                  {bee === undefined ? null : (
                    <span className="mr-1.5 rounded-control bg-raised px-1.5 py-0.5 text-[11.5px] font-medium text-fg-muted">
                      {bee.name}
                    </span>
                  )}
                  {step.summary}
                  {step.detail === undefined ? null : (
                    <span className="mt-0.5 block text-[12px] text-fg-muted [overflow-wrap:anywhere]">
                      {step.detail}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-[12px] text-fg-faint tabular-nums">
                  {elapsedText(task.startedAt, step.at)}
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}

/** A question of the Queen that only the user can answer: an address, a choice. */
function Question({
  taskId,
  questionId,
  question,
}: {
  taskId: string;
  questionId: number;
  question: string;
}) {
  const controller = useController();
  const field = useRef<HTMLInputElement>(null);
  const [answer, setAnswer] = useState('');
  // One answer for a question, whatever is pressed after it: the form is new for the next question (see the key of the card).
  const [sent, setSent] = useState(false);
  // The voice loop listens for the answer to this question: the next words that it hears are that answer.
  const listening = useAssistantStore(
    (state) => state.answering?.taskId === taskId && state.answering.questionId === questionId,
  );

  useEffect(() => {
    field.current?.focus();
  }, []);

  const reply = (text: string | null): void => {
    if (sent) return;
    setSent(true);
    // An answer that the task did not take (it said so with a notice) can be sent again.
    void controller.answerTask(taskId, questionId, text).then((taken) => {
      if (!taken) setSent(false);
    });
  };

  const send = (event: FormEvent): void => {
    event.preventDefault();
    const text = answer.trim();
    if (text !== '') reply(text);
  };

  return (
    <form onSubmit={send} className="mt-3 rounded-control bg-raised px-3 py-2.5">
      <label
        className="block text-[14px] font-semibold text-fg [overflow-wrap:anywhere]"
        htmlFor={`answer-${taskId}`}
      >
        {question}
      </label>
      <div className="mt-2 flex gap-2">
        <input
          id={`answer-${taskId}`}
          ref={field}
          value={answer}
          maxLength={MAX_ANSWER_CHARS}
          readOnly={sent}
          onChange={(event) => setAnswer(event.target.value)}
          autoComplete="off"
          className="h-9 min-w-0 flex-1 rounded-control border border-line bg-surface px-3 text-sm text-fg placeholder:text-fg-faint focus:border-accent"
          placeholder="Type your answer"
        />
        <Button type="submit" size="sm" variant="primary" disabled={sent || answer.trim() === ''}>
          Send
        </Button>
        <Button size="sm" variant="secondary" disabled={sent} onClick={() => reply(null)}>
          Skip
        </Button>
      </div>
      <Button
        className="mt-2"
        size="sm"
        variant={listening ? 'primary' : 'secondary'}
        icon={listening ? 'stop' : 'mic'}
        aria-pressed={listening}
        disabled={sent}
        onClick={() => void controller.answerByVoice(taskId, questionId)}
      >
        {listening ? 'Done speaking' : 'Answer by voice'}
      </Button>
    </form>
  );
}

/**
 * What the card says of a task that was not kept as a workflow, for each answer of the closed list. Nothing is said when the user did not go on in the window of Windows: they pressed Cancel and know it.
 * None of it repeats a word that the task or a failure wrote.
 */
export const KEEP_WORDS: Readonly<Record<WorkflowSaveTaskRefusal, string | null>> = {
  off: 'Workflows are off, so the task was not kept. Turn them on in Settings > Workflows.',
  private: 'A private session is on, so the task was not kept.',
  busy: 'A window that asks you something is open already, so the task was not kept.',
  'no-task': 'This task can no longer be kept as a workflow.',
  nothing: 'Nothing that this task did can be in a workflow.',
  'not-runnable': 'This task would not run as a workflow, so it was not kept.',
  'too-long': 'This workflow is too long to confirm in the windows of Windows, so it was not kept.',
  declined: null,
  changed: 'What you were asked about is not what is there any more, so the task was not kept.',
  full: 'You have as many workflows as Beekeeper keeps. Delete one in Settings > Workflows, and then keep the task again.',
  unreadable: 'The file of your workflows cannot be read right now, so the task was not kept.',
  'needs-repair':
    'Some records in the file of your workflows could not be read, and keeping the task would lose them, so it was not kept. Settings > Workflows can repair the list.',
  failed: 'The task could not be written to your disk, so it was not kept.',
  unknown: 'It is not known whether the task was kept. Look in Settings > Workflows.',
  unavailable: 'Something went wrong, so the task was not kept.',
};

/**
 * Keeps a task that went well as a workflow. The card only names itself: the main process makes the draft from what it kept of the task, shows every step in a window of Windows and keeps it only when the
 * user confirms there, so this card says that the window is waiting, and afterwards whether it was kept. It has the button only for a task that the main process says can be kept (`saveable`).
 */
function KeepAsWorkflow({ taskId }: { taskId: string }) {
  const controller = useController();
  const [waiting, setWaiting] = useState(false);
  const [kept, setKept] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [back, setBack] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  // The window of Windows had the focus while it was open: it goes back to the button once the card has drawn it enabled again (a disabled button cannot take it).
  useEffect(() => {
    if (!back) return;
    const target = button.current;
    if (target !== null && !target.disabled) target.focus();
    setBack(false);
  }, [back]);

  const keep = async (): Promise<void> => {
    setWaiting(true);
    setSaid(null);
    try {
      const answer = await controller.keepTask(taskId);
      if (answer.ok) setKept(true);
      else setSaid(KEEP_WORDS[answer.reason]);
    } finally {
      setWaiting(false);
      setBack(true);
    }
  };

  return (
    <div className="mt-2.5 flex flex-col gap-1.5">
      {kept ? null : (
        <div className="flex">
          <Button
            ref={button}
            size="sm"
            variant="ghost"
            icon="bolt"
            disabled={waiting}
            onClick={() => void keep()}
          >
            Keep as a workflow
          </Button>
        </div>
      )}
      {waiting ? (
        <p role="status" className="text-[12px] text-fg-muted">
          Waiting for you in the window of Windows that shows the steps.
        </p>
      ) : null}
      {kept ? (
        <p role="status" className="text-[12.5px] text-fg-muted">
          Kept as a workflow. You find it in Settings &gt; Workflows.
        </p>
      ) : null}
      {said === null || waiting ? null : (
        <p role="status" className="text-[12.5px] text-fg-muted">
          {said}
        </p>
      )}
    </div>
  );
}

/** Adds to the request while the task runs; the Queen reads it before her next move. */
function ChangeRequest({ taskId }: { taskId: string }) {
  const controller = useController();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');

  if (!open) {
    return (
      <IconButton size="sm" icon="edit" label="Change the request" onClick={() => setOpen(true)} />
    );
  }

  const send = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const change = text.trim();
    if (change === '') return;
    if (await controller.amendTask(taskId, change)) {
      setText('');
      setOpen(false);
    }
  };

  return (
    <form onSubmit={(event) => void send(event)} className="flex w-full gap-2">
      <input
        aria-label="Change the request"
        value={text}
        maxLength={MAX_AMENDMENT_CHARS}
        onChange={(event) => setText(event.target.value)}
        autoComplete="off"
        // eslint-disable-next-line jsx-a11y/no-autofocus -- the user just asked to type here
        autoFocus
        className="h-9 min-w-0 flex-1 rounded-control border border-line bg-surface px-3 text-sm text-fg placeholder:text-fg-faint focus:border-accent"
        placeholder="For example: send it to Sam instead"
      />
      <Button type="submit" size="sm" variant="primary" disabled={text.trim() === ''}>
        Add
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
        Close
      </Button>
    </form>
  );
}

/** A task of the Queen: what she was asked, how it is going, and what the user can do about it. */
export function TaskCardView({ card, index }: { card: TaskCard; index: number }) {
  const controller = useController();
  const { task } = card;
  const finished = isTaskFinished(task.state);
  const paused = task.state === 'paused';
  const status = statusLine(task);

  return (
    <CardShell
      card={card}
      index={index}
      icon={HEADER_ICON[task.state]}
      title={`Task - ${HEADLINE[task.state]}`}
      shown={
        <>
          <span className="sr-only">Task -</span> {HEADLINE[task.state]}
        </>
      }
      headerExtra={
        finished ? null : (
          <>
            <IconButton
              size="sm"
              icon={paused ? 'play' : 'pause'}
              label={paused ? 'Resume' : 'Pause'}
              onClick={() => void controller.controlTask(task.id, paused ? 'resume' : 'pause')}
            />
            <IconButton
              size="sm"
              icon="stop"
              label="Cancel"
              onClick={() => void controller.controlTask(task.id, 'cancel')}
            />
          </>
        )
      }
    >
      <p
        className="line-clamp-2 text-[13px] text-fg-muted [overflow-wrap:anywhere]"
        data-selectable="true"
      >
        “{task.instruction}”
      </p>
      {status === '' ? null : (
        <p
          role="status"
          className="mt-1.5 flex items-center gap-2 text-[14px] font-medium text-fg [overflow-wrap:anywhere]"
        >
          {task.state === 'running' && task.question === undefined ? (
            <span aria-hidden className="h-2 w-2 animate-pulse rounded-full bg-accent" />
          ) : null}
          {status}
        </p>
      )}
      <Bees task={task} />
      {task.said === undefined || task.said.length === 0 || finished ? null : (
        // What the Queen said with her calls: text from a model, shown as text. The bar announces the newest of it.
        <div className="mt-2 space-y-1.5 border-l-2 border-accent/60 pl-3">
          {task.said.map((words, index) => (
            <p
              key={`${index}-${words}`}
              className="text-[13.5px] leading-snug text-fg [overflow-wrap:anywhere]"
              data-selectable="true"
            >
              {words}
            </p>
          ))}
        </div>
      )}
      {task.warning === undefined ? null : (
        <p
          role="alert"
          className="mt-2 rounded-control bg-warning/15 px-3 py-2 text-[12.5px] text-warning-text [overflow-wrap:anywhere]"
        >
          {task.warning}
        </p>
      )}
      {task.notice === undefined ? null : (
        <p className="mt-1.5 text-[12px] text-fg-faint [overflow-wrap:anywhere]">{task.notice}</p>
      )}
      {task.told === undefined ? null : (
        <p className="mt-1.5 text-[12px] text-fg-muted">
          Told the model which program was in front: {task.told}.
        </p>
      )}
      {task.usingScreen === true && !finished ? (
        <p className="mt-1.5 flex items-center gap-1.5 text-[12px] text-warning-text">
          <Icon name="screenshot" size={14} />
          Using your screen. Press Esc twice to stop it.
        </p>
      ) : null}
      {finished && task.lookedAtScreen === true ? (
        <p className="mt-1.5 flex items-center gap-1.5 text-[12px] text-fg-muted">
          <Icon name="screenshot" size={14} />
          This task looked at your screen.
        </p>
      ) : null}
      {task.question === undefined || task.questionId === undefined ? null : (
        // A new question is a new form: what was typed for the one before is not its answer.
        <Question
          key={task.questionId}
          taskId={task.id}
          questionId={task.questionId}
          question={task.question}
        />
      )}
      <Timeline task={task} />
      {finished && task.answer !== undefined && task.answer !== '' ? (
        <div className="mt-2.5" aria-live="polite">
          <Markdown text={task.answer} />
        </div>
      ) : null}
      {finished ? null : (
        <div className="mt-2.5 flex flex-wrap gap-2">
          <ChangeRequest taskId={task.id} />
        </div>
      )}
      {finished && task.saveable === true ? <KeepAsWorkflow taskId={task.id} /> : null}
      {task.model === undefined ? null : (
        <p className="mt-2 text-right text-[11px] text-fg-faint [overflow-wrap:anywhere]">
          {task.model}
        </p>
      )}
    </CardShell>
  );
}

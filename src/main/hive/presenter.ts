import { isTaskFinished, type TaskView } from '@shared/hive/task';
import type { TaskManager } from './queen/manager';

export interface TaskPresenterDeps {
  manager: Pick<TaskManager, 'onChange'>;
  /** Sends the whole view of a task to the bar. */
  send: (view: TaskView) => void;
  isBarVisible: () => boolean;
  /** Tells the user something while the bar is away; clicking it brings the bar back. `question`: a task waits on an answer, which the person must know of. */
  notify: (message: { title: string; body: string; question?: true }) => void;
}

const BODY_CHARS = 140;

/**
 * What the notification of a private task says. A notification stays in the Windows Notification Center after a private session is over, and the bar promises that nothing that is asked in one is kept: it
 * says that there is something, and where, and none of the words of the task (its question, its answer, its request).
 */
const PRIVATE_QUESTION = 'Open the bar to answer.';
const PRIVATE_END = 'Open the bar to see what it did.';

function brief(text: string): string {
  const flat = [...text.replace(/\s+/g, ' ')]
    .filter((character) => character.charCodeAt(0) >= 0x20 && character.charCodeAt(0) !== 0x7f)
    .join('')
    .trim();
  return flat.length > BODY_CHARS ? `${flat.slice(0, BODY_CHARS - 1)}\u2026` : flat;
}

const ENDED_TITLES = {
  succeeded: 'Task finished',
  failed: "Beekeeper couldn't finish the task",
  cancelled: 'Task stopped',
} as const;

/**
 * Keeps the bar up to date about the task that runs, and speaks up when the user is not looking: a question that
 * waits for an answer, or the end of the task, once each, as a notification that does not take the keyboard away
 * from what the user is typing. A private task is told in words that say nothing of it. Returns the way to stop.
 */
export function presentTasks(deps: TaskPresenterDeps): () => void {
  const asked = new Set<string>();
  const told = new Set<string>();

  return deps.manager.onChange((view, info) => {
    deps.send(view);
    const visible = deps.isBarVisible();

    if (view.question !== undefined) {
      if (visible) return;
      const key = `${view.id}\u0000${view.question}`;
      if (asked.has(key)) return;
      asked.add(key);
      deps.notify({
        title: 'Beekeeper has a question',
        body: info.isPrivate ? PRIVATE_QUESTION : brief(view.question),
        question: true,
      });
      return;
    }
    if (isTaskFinished(view.state) && !told.has(view.id)) {
      // Also an end that the bar showed: a finished task can be sent again (`captureChanged`), and that is no news.
      told.add(view.id);
      if (visible) return;
      const state = view.state as keyof typeof ENDED_TITLES;
      deps.notify({
        title: ENDED_TITLES[state],
        body: info.isPrivate ? PRIVATE_END : brief(view.answer ?? view.instruction),
      });
    }
  });
}

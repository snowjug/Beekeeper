import { isTaskFinished, type TaskView } from '@shared/hive/task';
import type { TaskManager } from './queen/manager';

export interface TaskPresenterDeps {
  manager: Pick<TaskManager, 'onChange'>;
  /** Sends the whole view of a task to the bar. */
  send: (view: TaskView) => void;
  isBarVisible: () => boolean;
  /** Tells the user something while the bar is away; clicking it brings the bar back. */
  notify: (message: { title: string; body: string }) => void;
}

const BODY_CHARS = 140;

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
 * from what the user is typing. Returns the way to stop.
 */
export function presentTasks(deps: TaskPresenterDeps): () => void {
  const asked = new Set<string>();
  const told = new Set<string>();

  return deps.manager.onChange((view) => {
    deps.send(view);
    if (deps.isBarVisible()) return;

    if (view.question !== undefined) {
      const key = `${view.id}\u0000${view.question}`;
      if (asked.has(key)) return;
      asked.add(key);
      deps.notify({ title: 'Beekeeper has a question', body: brief(view.question) });
      return;
    }
    if (isTaskFinished(view.state) && !told.has(view.id)) {
      told.add(view.id);
      const state = view.state as keyof typeof ENDED_TITLES;
      deps.notify({
        title: ENDED_TITLES[state],
        body: brief(view.answer ?? view.instruction),
      });
    }
  });
}

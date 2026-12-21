/**
 * How the steps of the tools that change something that Beekeeper can put back are put back (see `ToolUndo`): what each one reads before the step, and the receipt
 * that it makes of the step after it. A receipt is made only when it can be told what the step did: a step that changed nothing, or whose change cannot be told apart
 * from another one made at the same time (a note that someone else added meanwhile), has none, and the question about the step does not say that it can be undone.
 */
import type { CommandServices, TimerRecord } from '../../commands/types';
import type { ToolUndo } from './types';

/** What the volume is, as the system layer tells it (the layer itself is not imported here: nothing of the hive reaches an adapter). */
type VolumeState = Awaited<ReturnType<CommandServices['system']['getVolume']>>;

/** The newest note as the notes service tells it: a note is told apart from another by its id. */
function newestNote(services: CommandServices): { id: string; text: string } | null {
  const [newest] = services.notes.list(undefined, 1).notes;
  return newest === undefined ? null : { id: newest.id, text: newest.text };
}

const whole = (state: VolumeState): { percent: number; muted: boolean } => ({
  percent: Math.round(state.percent),
  muted: state.muted,
});

export const volumeUndo: ToolUndo<VolumeState> = {
  before: (services) => services.system.getVolume(),
  receipt: async (before, services) => {
    const after = await services.system.getVolume();
    const was = whole(before);
    const now = whole(after);
    if (was.percent === now.percent && was.muted === now.muted) return null;
    return { kind: 'volume', data: { before: was, after: now } };
  },
};

export const brightnessUndo: ToolUndo<number> = {
  // A display that has no software brightness (a desktop monitor) gives none: there is nothing to put back.
  before: (services) => services.system.getBrightness(),
  receipt: async (before, services) => {
    const after = await services.system.getBrightness();
    if (after === null || Math.round(after) === Math.round(before)) return null;
    return { kind: 'brightness', data: { before: Math.round(before), after: Math.round(after) } };
  },
};

/** A timer, an alarm or a reminder that was set: the one that is new in the list is the one that this step set. */
export const timerUndo: ToolUndo<ReadonlySet<string>> = {
  before: (services) => Promise.resolve(new Set(services.timers.list().map((timer) => timer.id))),
  receipt: (before, services) => {
    const added = services.timers.list().filter((timer: TimerRecord) => !before.has(timer.id));
    const [only] = added;
    // More than one (or none) cannot be told apart from what else was set at the same moment: nothing is promised.
    return Promise.resolve(
      added.length === 1 && only !== undefined
        ? { kind: 'timer-started', data: { timerId: only.id } }
        : null,
    );
  },
};

export const noteAddedUndo: ToolUndo<{ newest: string | null }> = {
  before: (services) => Promise.resolve({ newest: newestNote(services)?.id ?? null }),
  receipt: (before, services) => {
    const newest = newestNote(services);
    return Promise.resolve(
      newest === null || newest.id === before.newest
        ? null
        : { kind: 'note-added', data: { noteId: newest.id } },
    );
  },
};

export const noteRemovedUndo: ToolUndo<{ id: string; text: string }> = {
  // With no note there is nothing for the step to remove.
  before: (services) => Promise.resolve(newestNote(services)),
  receipt: (before, services) => {
    const newest = newestNote(services);
    return Promise.resolve(
      newest?.id === before.id ? null : { kind: 'note-removed', data: { text: before.text } },
    );
  },
};

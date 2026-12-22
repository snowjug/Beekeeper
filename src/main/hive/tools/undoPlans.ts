/**
 * How the steps of the tools that change something that Beekeeper can put back are put back (see `ToolUndo`): what each one reads before the step, and the receipt
 * that it makes of the step after it. A receipt is made only when it can be told what the step did: a step that changed nothing, or whose change cannot be told apart
 * from another one made at the same time (two timers that were set together), has none, and the question about the step does not say that it can be undone. What a step
 * did to the notes is told by its own calls (`watch`): the note that its call wrote or took away is the one that the call returned, whatever other notes came or went
 * while the question waited and the step ran.
 */
import type { NoteItem } from '@shared/cards';
import type { CommandServices, TimerRecord } from '../../commands/types';
import type { ToolUndo } from './types';

/** What the volume is, as the system layer tells it (the layer itself is not imported here: nothing of the hive reaches an adapter). */
type VolumeState = Awaited<ReturnType<CommandServices['system']['getVolume']>>;

/** The services as a step is given them, with each note that its own calls wrote or took away told to `seen`: nothing else of them changes, and what a call does is what it did. */
function noting(
  services: CommandServices,
  seen: { wrote?: (note: NoteItem) => void; took?: (note: NoteItem) => void },
): CommandServices {
  const { notes } = services;
  return {
    ...services,
    notes: {
      add: (text) => {
        const note = notes.add(text);
        seen.wrote?.(note);
        return note;
      },
      list: (query, limit) => notes.list(query, limit),
      deleteLast: () => {
        const note = notes.deleteLast();
        if (note !== null) seen.took?.(note);
        return note;
      },
      clear: () => notes.clear(),
    },
  };
}

const whole = (state: VolumeState): VolumeState => ({
  percent: Math.round(state.percent),
  muted: state.muted,
  ...(state.device === undefined ? {} : { device: state.device }),
});

export const volumeUndo: ToolUndo<VolumeState> = {
  before: (services) => services.system.getVolume(),
  receipt: async (before, services) => {
    const after = await services.system.getVolume();
    const was = whole(before);
    const now = whole(after);
    // Another device became the default while the step ran: what it did cannot be told.
    if (was.device !== now.device) return null;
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

/** The note that a step wrote: the one that its own call returned. A step that wrote none, or more than one (which one note cannot be put back for), leaves nothing. */
export const noteAddedUndo: ToolUndo<{ wrote: NoteItem[] }> = {
  before: () => Promise.resolve({ wrote: [] }),
  watch: (before, services) =>
    noting(services, {
      wrote: (note) => {
        before.wrote.push(note);
      },
    }),
  receipt: (before) => {
    const [only, ...more] = before.wrote;
    return Promise.resolve(
      only === undefined || more.length > 0
        ? null
        : { kind: 'note-added', data: { noteId: only.id } },
    );
  },
};

/** The note that a step took away: the one that its own call returned, and not the one that was the newest when the step was asked about. */
export const noteRemovedUndo: ToolUndo<{ took: NoteItem[] }> = {
  // With no note there is nothing for the step to remove.
  before: (services) =>
    Promise.resolve(services.notes.list(undefined, 1).total === 0 ? null : { took: [] }),
  watch: (before, services) =>
    noting(services, {
      took: (note) => {
        before.took.push(note);
      },
    }),
  receipt: (before) => {
    const [only, ...more] = before.took;
    return Promise.resolve(
      only === undefined || more.length > 0
        ? null
        : { kind: 'note-removed', data: { text: only.text } },
    );
  },
};
